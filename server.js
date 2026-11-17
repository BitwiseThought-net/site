// Serves the logo page, a JSON endpoint that reads the latest MongoDB record,
// and a token-protected REST endpoint for adding records (its path is set in .env).
const express = require("express");
const crypto = require("crypto");
const path = require("path");
const { MongoClient } = require("mongodb");
const { parseDuration, parseExpiry, normalizeUrl } = require("./lib/record");

const PORT = process.env.PORT || 8181;
const MONGO_URI = process.env.MONGO_URI || "mongodb://localhost:27017";
const DB_NAME = process.env.MONGO_DB || "bitwisethought";
const COLLECTION = process.env.MONGO_COLLECTION || "logo_overrides";

// --- API configuration (from the container's .env file) ----------------------------------------
const API_ENDPOINT = (process.env.API_ENDPOINT || "/api/records").trim();
const API_TOKEN = (process.env.API_TOKEN || "").trim();
const DEFAULT_EXPIRY = (process.env.DEFAULT_EXPIRY || "24h").trim();
const MIN_TOKEN_LENGTH = 32;
const API_ENABLED = API_TOKEN.length >= MIN_TOKEN_LENGTH;

// The endpoint path comes from .env. Allow only plain path characters, so nothing in it can be
// read as an Express route pattern (* : ? ( ) etc.), and keep it clear of the page's own routes.
function endpointProblem(p) {
  if (!/^\/[A-Za-z0-9._~\/-]+$/.test(p)) return "must start with / and use only letters, digits and . _ ~ - /";
  if (p.length > 100) return "is too long (max 100 characters)";
  if (p.includes("//") || p.split("/").some((seg) => seg === "." || seg === "..")) return 'must not contain "//", "." or ".." segments';
  if (p.replace(/\/+$/, "").toLowerCase() === "/api/logo") return "must not be /api/logo (used by the page)";
  return null;
}
const endpointError = endpointProblem(API_ENDPOINT);
if (endpointError) {
  console.error(`API_ENDPOINT "${API_ENDPOINT}" ${endpointError}.`);
  process.exit(1);
}

const defaultExpiryMs = parseDuration(DEFAULT_EXPIRY);
if (!defaultExpiryMs) {
  console.error(`DEFAULT_EXPIRY "${DEFAULT_EXPIRY}" is not a valid duration (use e.g. 30s, 5m, 2h, 1h30m).`);
  process.exit(1);
}
if (!API_ENABLED) {
  console.warn(`API_TOKEN is missing or shorter than ${MIN_TOKEN_LENGTH} characters: POST ${API_ENDPOINT} is disabled.`);
}
const sha256 = (value) => crypto.createHash("sha256").update(value).digest();
const TOKEN_HASH = sha256(API_TOKEN);

// Fail fast if MongoDB is unreachable (the default is 30s, which would pile up hung requests).
const client = new MongoClient(MONGO_URI, { serverSelectionTimeoutMS: 3000, maxPoolSize: 10 });
const app = express();
app.disable("x-powered-by");
if (process.env.TRUST_PROXY) {
  // Set when running behind a reverse proxy so rate limiting sees the real client IP.
  const v = process.env.TRUST_PROXY.trim();
  app.set("trust proxy", /^\d+$/.test(v) ? Number(v) : v);
}

// Only http(s) URLs or site-relative paths (e.g. /test/teapot.png) are ever handed to the browser.
// Same rule as seed.js and the POST endpoint (lib/record.js): rejects whitespace/control characters,
// backslashes, "//host" and embedded credentials.
function safeUrl(value) {
  try {
    const str = normalizeUrl(value);
    return str.startsWith("/") ? str : new URL(str).href;
  } catch {
    return null;
  }
}

const records = () => client.db(DB_NAME).collection(COLLECTION);

// --- Reading: what should the page show? -------------------------------------------------------
app.get("/api/logo", async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    // "Latest record" = newest _id (ObjectIds increase over time).
    const doc = await records().find().sort({ _id: -1 }).limit(1).next();

    const expiry = doc && new Date(doc.expiry);
    const url = doc && safeUrl(doc.url);
    const active = Boolean(url) && expiry instanceof Date && !isNaN(expiry) && expiry > new Date();

    // Expiry is checked here, on the server clock, not the visitor's.
    res.json(active ? { active: true, url, expiry: expiry.toISOString() } : { active: false });
  } catch (err) {
    console.error("Mongo lookup failed:", err.message);
    // Fail safe: show the standard logo.
    res.json({ active: false });
  }
});

// --- Writing: POST <API_ENDPOINT> (default /api/records) ----------------------------------------
// Failed-login throttle: 10 bad tokens per minute per IP, then 429 until the window passes.
const FAIL_LIMIT = 10;
const FAIL_WINDOW_MS = 60 * 1000;
const failures = new Map(); // ip -> { count, resetAt }
setInterval(() => {
  const now = Date.now();
  for (const [ip, e] of failures) if (e.resetAt <= now) failures.delete(ip);
}, FAIL_WINDOW_MS).unref();

function secondsBlocked(ip) {
  const e = failures.get(ip);
  return e && e.resetAt > Date.now() && e.count >= FAIL_LIMIT ? Math.ceil((e.resetAt - Date.now()) / 1000) : 0;
}
function recordFailure(ip) {
  const now = Date.now();
  let e = failures.get(ip);
  if (!e || e.resetAt <= now) {
    if (failures.size >= 10000) failures.clear(); // bound memory under a distributed attack
    e = { count: 0, resetAt: now + FAIL_WINDOW_MS };
    failures.set(ip, e);
  }
  e.count++;
}

function tokenMatches(candidate) {
  // Hash first so both sides are 32 bytes, then compare in constant time.
  return crypto.timingSafeEqual(sha256(candidate), TOKEN_HASH);
}

function requireToken(req, res, next) {
  res.set("Cache-Control", "no-store");
  if (!API_ENABLED) {
    return res.status(503).json({ error: `API disabled: set API_TOKEN (at least ${MIN_TOKEN_LENGTH} characters) in .env` });
  }
  const wait = secondsBlocked(req.ip);
  if (wait) {
    res.set("Retry-After", String(wait));
    return res.status(429).json({ error: "Too many failed attempts; try again later" });
  }
  // The token is only accepted in the Authorization header, never in the URL (URLs get logged).
  const m = /^Bearer\s+(\S+)$/i.exec(req.get("authorization") || "");
  if (!m || !tokenMatches(m[1])) {
    recordFailure(req.ip);
    res.set("WWW-Authenticate", 'Bearer realm="records"');
    return res.status(401).json({ error: "Missing or invalid token" });
  }
  next();
}

const ALLOWED_FIELDS = new Set(["url", "expiry"]);

app.post(
  API_ENDPOINT,
  requireToken, // runs first, so unauthenticated callers never get their body parsed
  (req, res, next) =>
    req.is("application/json") ? next() : res.status(415).json({ error: "Content-Type must be application/json" }),
  express.json({ limit: "4kb" }),
  async (req, res) => {
    const body = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return res.status(400).json({ error: "Body must be a JSON object like {\"url\": \"https://...\", \"expiry\": \"30s\"}" });
    }
    // Strict on purpose: a typo such as "expires" must not silently fall back to the default expiry.
    const unknown = Object.keys(body).filter((k) => !ALLOWED_FIELDS.has(k));
    if (unknown.length) {
      return res.status(400).json({ error: `Unknown field(s): ${unknown.join(", ")}. Allowed: url, expiry` });
    }

    let url, expiry;
    const now = Date.now();
    const usedDefault = body.expiry === undefined || body.expiry === null;
    try {
      url = normalizeUrl(body.url);
      if (usedDefault) {
        expiry = new Date(now + defaultExpiryMs);
      } else {
        if (typeof body.expiry !== "string") throw new Error("expiry must be a string: a duration (30s, 5m, 2h, 1h30m) or an ISO datetime");
        expiry = parseExpiry(body.expiry, now, { requireTimezone: true });
        if (expiry.getTime() <= now) throw new Error("expiry must be in the future");
      }
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }

    try {
      const doc = { url, expiry, createdAt: new Date(now) };
      const r = await records().insertOne(doc);
      console.log(`Record ${r.insertedId} added via API, expires ${expiry.toISOString()}`);
      res.status(201).json({
        id: String(r.insertedId),
        url,
        expiry: expiry.toISOString(),
        usedDefaultExpiry: usedDefault,
      });
    } catch (err) {
      console.error("Mongo insert failed:", err.message);
      res.status(503).json({ error: "Database unavailable" });
    }
  }
);

// --- Static files ------------------------------------------------------------------------------
// Cached for a day so repeat visits don't revalidate every image (the HTML itself is always
// revalidated). /api/* is never cached.
app.use(
  express.static(path.join(__dirname, "public"), {
    maxAge: "1d",
    setHeaders(res, file) {
      if (file.endsWith(".html")) res.setHeader("Cache-Control", "no-cache");
    },
  })
);

// JSON errors for the API (bad JSON, oversized body); never leak internals.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err.type === "entity.too.large") return res.status(413).json({ error: "Body too large (max 4 KB)" });
  if (err.type === "entity.parse.failed") return res.status(400).json({ error: "Body is not valid JSON" });
  console.error("Unhandled error:", err.message);
  res.status(500).json({ error: "Internal error" });
});

client
  .connect()
  .then(() => app.listen(PORT, () => {
    console.log(`Listening on http://localhost:${PORT}`);
    console.log(`Records API: POST ${API_ENDPOINT} (${API_ENABLED ? "enabled" : "disabled until API_TOKEN is set"})`);
  }))
  .catch((err) => {
    console.error("Could not connect to MongoDB:", err.message);
    process.exit(1);
  });
