"use strict";
// Plex "now playing" webhook: the endpoint itself. Everything Plex lives in this folder (endpoints/hooks/plex/):
// this file is the whole feature, and the test/ folder beside it holds its tests (the loader skips it).
//
//   POST <generated secret path>   Plex posts media.play / media.resume here (multipart: a "payload"
//                                  field with JSON + the thumbnail as a file, thumb.jpg). The image is
//                                  stored in MongoDB and a normal {url, expiry} record is written.
//   GET  /thumb/<random id>        serves a stored thumbnail (public by its 128-bit random id).
//
// The secret path is generated on first start, stored in MongoDB (collection "settings") and printed
// to the container log on every start; Plex cannot send an Authorization header, so the random path is
// the credential. Settings (.env): PLEX_WEBHOOK=off disables it, PLEX_ACCOUNT limits whose plays show,
// PUBLIC_URL makes the logged URL complete.
//
// Command line (same file; works only while this file is enabled):
//   docker compose exec bitwisethought-net node endpoints/hooks/plex/plex.js show      print the webhook URL
//   docker compose exec bitwisethought-net node endpoints/hooks/plex/plex.js rotate    replace it (then restart the app)
//   (shortcuts:  npm run plex-url   /   npm run plex-rotate)
//
// To switch this feature off without touching any other file: rename this file to plex.js.disabled, or
// rename the whole folder to _plex (names starting with "_" are ignored by the loader).

const crypto = require("crypto");
const { createWindowLimiter } = require("../../../lib/rate-limit");

// --- Helpers (pure, no I/O) ---------------------------------------------------------------------------

const PLAY_EVENTS = new Set(["media.play", "media.resume"]);
const MIN_SHOW_MS = 10 * 1000; // never show for less than this
const MAX_SHOW_MS = 12 * 60 * 60 * 1000; // never show for more than this, whatever Plex reports
const THUMB_TTL_SECONDS = 7 * 24 * 3600; // uploaded thumbnails are deleted after a week

// Two budgets, per minute, in total (the webhook has one sender, Plex), as a backstop in case the secret path
// ever leaks (review finding F11 part 2). Keeping them apart is the point: ignored events must never use up
// the room that real plays need.
//   intake  every request that reaches the webhook, before its body is read: generous, it only stops floods
//   writes  only a play that is about to be stored: the strict one
const INTAKE_BUDGET = 120;
const WRITE_BUDGET = 30;

// Identify the image by its first bytes. The client's Content-Type and filename are never trusted.
function sniffImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  return null;
}

// Only the server owner's plays, or (if PLEX_ACCOUNT is set) that account's plays.
function accountAllowed(payload, plexAccount) {
  if (plexAccount) {
    const title = payload && payload.Account && payload.Account.title;
    return typeof title === "string" && title.trim().toLowerCase() === plexAccount.trim().toLowerCase();
  }
  return Boolean(payload) && payload.owner === true;
}

// How long to show the thumbnail: the time left in the item (duration - viewOffset), clamped to
// [10 s, 12 h]. If Plex gave no usable duration, use the fallback (DEFAULT_EXPIRY).
function showForMs(payload, fallbackMs) {
  const md = (payload && payload.Metadata) || {};
  const duration = Number(md.duration);
  if (!Number.isFinite(duration) || duration <= 0) return fallbackMs;
  const offset = Number(md.viewOffset);
  const remaining = duration - (Number.isFinite(offset) && offset > 0 ? offset : 0);
  return Math.min(Math.max(remaining, MIN_SHOW_MS), MAX_SHOW_MS);
}

// A short human label for logs and the stored record, e.g. "The Real Ghostbusters - Ghosts Я Us".
function describe(payload) {
  const md = (payload && payload.Metadata) || {};
  const parts = [md.grandparentTitle, md.title].filter((p) => typeof p === "string" && p.trim());
  return parts.join(" - ").replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 200);
}

// --- The secret webhook path ------------------------------------------------------------------------

const SETTINGS_COLLECTION = "settings";
const SETTINGS_ID = "plex_webhook";
const PATH_PREFIX = "/hooks/plex/";
const VALID_PATH = /^\/hooks\/plex\/[0-9a-f]{32}$/;
const generatePath = () => PATH_PREFIX + crypto.randomBytes(16).toString("hex"); // 128 random bits

// Returns the stored path, creating (and storing) one on the very first call. Safe if several
// instances start at once: $setOnInsert means only the first insert wins, and everyone reads it back.
async function ensureWebhookPath(db) {
  const col = db.collection(SETTINGS_COLLECTION);
  const existing = await col.findOne({ _id: SETTINGS_ID });
  if (existing && VALID_PATH.test(String(existing.path))) return existing.path;

  if (existing) {
    // A damaged value (edited by hand): replace it rather than run with a weak path.
    await col.updateOne({ _id: SETTINGS_ID }, { $set: { path: generatePath(), createdAt: new Date() } });
  } else {
    await col.updateOne({ _id: SETTINGS_ID }, { $setOnInsert: { path: generatePath(), createdAt: new Date() } }, { upsert: true });
  }
  const stored = await col.findOne({ _id: SETTINGS_ID });
  if (!stored || !VALID_PATH.test(String(stored.path))) throw new Error("could not store the Plex webhook path");
  return stored.path;
}

// Replaces the path (use if it has leaked). The running app picks it up after a restart.
async function rotateWebhookPath(db) {
  const path = generatePath();
  await db.collection(SETTINGS_COLLECTION).updateOne(
    { _id: SETTINGS_ID },
    { $set: { path, rotatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } },
    { upsert: true }
  );
  return path;
}

// --- The endpoint ---------------------------------------------------------------------------------------

module.exports = {
  // Switch the whole endpoint off from .env (or rename this file to plex.js.disabled).
  enabled() {
    return /^(0|false|off|no|disabled)$/i.test((process.env.PLEX_WEBHOOK || "on").trim()) ? "PLEX_WEBHOOK=off" : true;
  },

  async register(router, ctx) {
    const multer = require("multer"); // loaded here so the CLI below does not need it
    const { safe, jsonErrorHandler } = ctx.util;
    const PLEX_ACCOUNT = (process.env.PLEX_ACCOUNT || "").trim();
    const thumbs = () => ctx.collection("plex_thumbs");

    if (process.env.PLEX_WEBHOOK_PATH) {
      console.warn("PLEX_WEBHOOK_PATH is no longer used: the webhook path is now generated automatically. Remove it from .env.");
    }

    const webhookPath = await ensureWebhookPath(ctx.db);

    const upload = multer({
      storage: multer.memoryStorage(),
      limits: { fileSize: 2 * 1024 * 1024, files: 2, fields: 8, fieldSize: 1024 * 1024, parts: 12 },
    }).any();

    const intake = createWindowLimiter({ limit: INTAKE_BUDGET, windowMs: 60 * 1000, maxKeys: 1 });
    const writes = createWindowLimiter({ limit: WRITE_BUDGET, windowMs: 60 * 1000, maxKeys: 1 });
    const ALL = "all"; // one sender, so one key
    const tooMany = (res, wait) => {
      res.set("Retry-After", String(wait));
      return res.status(429).json({ error: "Too many webhooks" });
    };

    router.post(
      webhookPath,
      (req, res, next) => {
        res.set("Cache-Control", "no-store");
        if (!req.is("multipart/form-data")) return res.status(415).json({ error: "Expected multipart/form-data" });
        const wait = intake.take(ALL);
        if (wait) return tooMany(res, wait);
        next();
      },
      upload,
      safe(async (req, res) => {
        const files = req.files || [];
        const payloadFile = files.find((f) => f.fieldname === "payload");
        const thumbFile = files.find((f) => f.fieldname === "thumb") || files.find((f) => f !== payloadFile);

        let payload;
        try {
          payload = JSON.parse(req.body.payload !== undefined ? req.body.payload : payloadFile ? payloadFile.buffer.toString("utf8") : "");
        } catch {
          return res.status(400).json({ error: "payload is missing or is not valid JSON" });
        }
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
          return res.status(400).json({ error: "payload must be a JSON object" });
        }

        // Plex sends many event types; only "started or resumed playing" puts a thumbnail up.
        // Always answer 200 for events we deliberately skip, so Plex never treats them as failures.
        const event = typeof payload.event === "string" ? payload.event.slice(0, 40) : "";
        const skip = (reason) => {
          console.log(`Plex webhook ignored (${reason})`);
          return res.status(200).json({ ignored: reason });
        };
        if (!PLAY_EVENTS.has(event)) return skip(`event ${event || "unknown"}`);
        if (!accountAllowed(payload, PLEX_ACCOUNT)) return skip("other account");
        if (!thumbFile) return skip("no thumbnail attached");

        const contentType = sniffImage(thumbFile.buffer); // judged by content, never by the client's headers
        if (!contentType) return res.status(400).json({ error: "thumbnail is not a JPEG or PNG image" });

        // Only here, once the play is about to be stored: events that were ignored, other accounts' plays and
        // plays that were refused above never use the write budget.
        const wait = writes.take(ALL);
        if (wait) return tooMany(res, wait);

        const now = Date.now();
        const expiry = new Date(now + showForMs(payload, ctx.config.defaultExpiryMs));
        const id = crypto.randomBytes(16).toString("hex");
        const url = `/thumb/${id}`;
        const title = describe(payload);

        try {
          await thumbs().insertOne({ _id: id, data: thumbFile.buffer, contentType, createdAt: new Date(now) });
          const r = await ctx.mind().insertOne({ url, expiry, createdAt: new Date(now), source: "plex", title });
          console.log(`Plex ${event}: "${title}" -> record ${r.insertedId}, shown until ${expiry.toISOString()}`);
          res.status(201).json({ id: String(r.insertedId), url, expiry: expiry.toISOString(), title });
        } catch (err) {
          console.error("Plex webhook insert failed:", err.message);
          thumbs().deleteOne({ _id: id }).catch(() => {});
          res.status(503).json({ error: "Database unavailable" });
        }
      })
    );

    // The stored thumbnails, public by (128-bit random) id so the page can show them.
    router.get("/thumb/:id", async (req, res) => {
      if (!/^[0-9a-f]{32}$/.test(req.params.id)) return res.status(404).end();
      try {
        const doc = await thumbs().findOne({ _id: req.params.id });
        if (!doc) return res.status(404).end();
        const buf = Buffer.isBuffer(doc.data) ? doc.data : Buffer.from(doc.data.buffer);
        res.set({
          "Content-Type": doc.contentType === "image/png" ? "image/png" : "image/jpeg",
          "Content-Length": String(buf.length),
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "public, max-age=86400, immutable",
        });
        res.end(buf);
      } catch (err) {
        console.error("Thumbnail lookup failed:", err.message);
        res.status(503).end();
      }
    });

    // Upload problems (too big, too many parts, malformed body) answer as JSON.
    router.use((err, req, res, next) => {
      if (res.headersSent) return next(err);
      if (err instanceof multer.MulterError) {
        return res.status(err.code === "LIMIT_FILE_SIZE" ? 413 : 400).json({ error: `Upload rejected (${err.code})` });
      }
      if (/^(Malformed part header|Unexpected end of (form|multipart data)|Multipart: Boundary not found)/i.test(err.message || "")) {
        return res.status(400).json({ error: "Malformed multipart body" });
      }
      jsonErrorHandler(err, req, res, next);
    });

    try {
      await thumbs().createIndex({ createdAt: 1 }, { expireAfterSeconds: THUMB_TTL_SECONDS });
    } catch (err) {
      console.warn("Could not create the thumbnail expiry index:", err.message);
    }
    // Printed on every start so it is always findable:  docker compose logs bitwisethought-net | grep "Plex webhook"
    console.log(`Plex webhook URL (keep it secret): ${ctx.config.publicUrl || "https://<your-site>"}${webhookPath}`);
  },

  // Exposed for tests and for anyone extending this file.
  helpers: { sniffImage, accountAllowed, showForMs, describe, ensureWebhookPath, rotateWebhookPath, generatePath, VALID_PATH },
};

// --- Command line --------------------------------------------------------------------------------------
// Only runs when this file is started directly (node endpoints/hooks/plex/plex.js show|rotate), never when the
// server loads it. stdout carries only the URL; hints go to stderr.
if (require.main === module) {
  (async () => {
    const cmd = process.argv[2] || "show";
    if (cmd !== "show" && cmd !== "rotate") {
      console.error("Usage: node endpoints/hooks/plex/plex.js [show|rotate]");
      process.exit(2);
    }
    const { MongoClient } = require("mongodb");
    const { parsePublicUrl } = require("../../../lib/http");
    const publicUrl = parsePublicUrl(process.env.PUBLIC_URL).url;

    const client = new MongoClient(process.env.MONGO_URI || "mongodb://localhost:27017", { serverSelectionTimeoutMS: 5000 });
    await client.connect();
    const db = client.db(process.env.MONGO_DB || "bitwisethought");
    const webhookPath = cmd === "rotate" ? await rotateWebhookPath(db) : await ensureWebhookPath(db);
    console.log(`${publicUrl || "https://<your-site>"}${webhookPath}`);
    if (!publicUrl) console.error("(Set PUBLIC_URL in .env, e.g. https://bitwisethought.net, to print the full address.)");
    if (cmd === "rotate") {
      console.error("New path stored. Restart the app to start using it:  docker compose restart bitwisethought-net");
      console.error("Then update the URL in Plex (Settings > Webhooks). The old URL stops working after the restart.");
    }
    await client.close();
  })().catch((e) => {
    console.error("Error: " + e.message);
    process.exit(1);
  });
}
