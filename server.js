// Serves the logo page and a tiny JSON API that reads the latest MongoDB record.
const express = require("express");
const path = require("path");
const { MongoClient } = require("mongodb");

const PORT = process.env.PORT || 8181;
const MONGO_URI = process.env.MONGO_URI || "mongodb://localhost:27017";
const DB_NAME = process.env.MONGO_DB || "bitwisethought";
const COLLECTION = process.env.MONGO_COLLECTION || "logo_overrides";

// Fail fast if MongoDB is unreachable (the default is 30s, which would pile up hung requests).
const client = new MongoClient(MONGO_URI, { serverSelectionTimeoutMS: 3000, maxPoolSize: 10 });
const app = express();

// Only http(s) URLs or site-relative paths (e.g. /test/teapot.png) are ever handed to the browser.
function safeUrl(value) {
  const str = String(value);
  if (/^\/(?!\/)[^\\]*$/.test(str)) return str;
  try {
    const u = new URL(String(value));
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}

app.get("/api/logo", async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    // "Latest record" = newest _id (ObjectIds increase over time).
    const doc = await client
      .db(DB_NAME)
      .collection(COLLECTION)
      .find()
      .sort({ _id: -1 })
      .limit(1)
      .next();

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

// Static files: cached for a day so repeat visits don't revalidate every image (the HTML itself is
// always revalidated). /api/logo is never cached; it is the only thing that changes.
app.use(
  express.static(path.join(__dirname, "public"), {
    maxAge: "1d",
    setHeaders(res, file) {
      if (file.endsWith(".html")) res.setHeader("Cache-Control", "no-cache");
    },
  })
);

client
  .connect()
  .then(() => app.listen(PORT, () => console.log(`Listening on http://localhost:${PORT}`)))
  .catch((err) => {
    console.error("Could not connect to MongoDB:", err.message);
    process.exit(1);
  });
