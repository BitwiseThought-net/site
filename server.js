// Generic web server: serves the page, loads every endpoint found in ./endpoints (see lib/endpoints.js),
// and handles errors. It deliberately knows nothing about individual endpoints: add, remove or disable
// one by dropping a file into (or renaming a file in) the endpoints folder.
const express = require("express");
const path = require("path");
const { MongoClient } = require("mongodb");
const record = require("./lib/record");
const { safe, jsonErrorHandler, parsePublicUrl } = require("./lib/http");
const { loadEndpoints } = require("./lib/endpoints");
const { renameTable, LEGACY_MIND_TABLE } = require("./lib/migrate");

const PORT = process.env.PORT || 8181;
const MONGO_URI = process.env.MONGO_URI || "mongodb://localhost:27017";
const DB_NAME = process.env.MONGO_DB || "bitwisethought";
// The two tables the page reads: "mind" fills the brain, "background" fills the area behind the head.
const DEFAULT_MIND_TABLE = "mind";
const MIND_TABLE = process.env.MONGO_COLLECTION || DEFAULT_MIND_TABLE;
const BACKGROUND_TABLE = process.env.MONGO_BACKGROUND_COLLECTION || "background";

// Settings shared by every endpoint (from the container's .env file).
const DEFAULT_EXPIRY = (process.env.DEFAULT_EXPIRY || "24h").trim();
const defaultExpiryMs = record.parseDuration(DEFAULT_EXPIRY);
if (!defaultExpiryMs) {
  console.error(`DEFAULT_EXPIRY "${DEFAULT_EXPIRY}" is not a valid duration (use e.g. 30s, 5m, 2h, 1h30m).`);
  process.exit(1);
}
const publicUrl = parsePublicUrl(process.env.PUBLIC_URL);
if (publicUrl.warning) console.warn(publicUrl.warning);

// Fail fast if MongoDB is unreachable (the default is 30s, which would pile up hung requests).
const client = new MongoClient(MONGO_URI, { serverSelectionTimeoutMS: 3000, maxPoolSize: 10 });
const app = express();
app.disable("x-powered-by");
if (process.env.TRUST_PROXY) {
  // Set when running behind a reverse proxy so rate limiting sees the real client IP.
  const v = process.env.TRUST_PROXY.trim();
  app.set("trust proxy", /^\d+$/.test(v) ? Number(v) : v);
}

// Endpoint routes are added to this router once the database is connected; mounting it first keeps
// them ahead of the static files and the error handlers below.
const endpointsRouter = express.Router();
app.use(endpointsRouter);

// Static files: cached for a day so repeat visits don't revalidate every image (the HTML itself is
// always revalidated). Endpoint responses set their own cache headers.
app.use(
  express.static(path.join(__dirname, "public"), {
    maxAge: "1d",
    setHeaders(res, file) {
      if (file.endsWith(".html")) res.setHeader("Cache-Control", "no-cache");
    },
  })
);

// Last-resort JSON errors; never leak internals.
app.use(jsonErrorHandler);
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  console.error("Unhandled error:", err && err.message);
  res.status(500).json({ error: "Internal error" });
});

client
  .connect()
  .catch((err) => {
    console.error("Could not connect to MongoDB:", err.message);
    process.exit(1);
  })
  .then(async () => {
    const db = client.db(DB_NAME);
    // The "mind" table used to be called "logo_overrides": carry existing records over (only with the default name).
    if (MIND_TABLE === DEFAULT_MIND_TABLE) await renameTable(db, LEGACY_MIND_TABLE, MIND_TABLE);
    // What every endpoint receives as its second argument. Endpoint files use only this, so they can
    // live at any depth in the folder.
    const ctx = {
      db,
      collection: (name) => db.collection(name),
      mind: () => db.collection(MIND_TABLE), // records for the brain
      background: () => db.collection(BACKGROUND_TABLE), // records for the area behind the head
      config: { defaultExpiry: DEFAULT_EXPIRY, defaultExpiryMs, publicUrl: publicUrl.url },
      util: { ...record, safe, jsonErrorHandler },
      fatal: (message) => Object.assign(new Error(message), { fatal: true }),
    };
    await loadEndpoints({ dir: path.join(__dirname, "endpoints"), router: endpointsRouter, ctx });
  })
  .then(() => app.listen(PORT, () => console.log(`Listening on http://localhost:${PORT}`)))
  .catch((err) => {
    console.error(err.message); // e.g. a configuration mistake an endpoint reported with ctx.fatal()
    process.exit(1);
  });
