// Inserts a record. Usage: node seed.js <image-url> [expiry]
//   expiry = a duration from now:   30s | 5m | 2h | 1h30m | 1h30m15s   (a bare number means hours)
//          | a datetime:            2026-12-01T18:30:00Z | 2026-12-01T18:30:00-08:00
// Default expiry is 24h. A datetime with no timezone is read as the container's time (UTC).
// Set DRY_RUN=1 to print the record without writing it.

const MONGO_URI = process.env.MONGO_URI || "mongodb://localhost:27017";
const DB_NAME = process.env.MONGO_DB || "bitwisethought";
const COLLECTION = process.env.MONGO_COLLECTION || "logo_overrides";

function fail(msg) {
  console.error("Error: " + msg);
  process.exit(1);
}

function parseExpiry(input, now) {
  const text = String(input).trim();
  // Duration: bare number = hours, otherwise any of h/m/s in that order.
  if (/^\d+(\.\d+)?$/.test(text)) return new Date(now + Number(text) * 3600000);
  const d = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i.exec(text);
  if (d && text !== "") {
    const secs = Number(d[1] || 0) * 3600 + Number(d[2] || 0) * 60 + Number(d[3] || 0);
    if (secs <= 0) fail("duration must be greater than zero");
    return new Date(now + secs * 1000);
  }
  // Otherwise it must be a real datetime.
  const when = new Date(text);
  if (isNaN(when)) fail(`could not understand expiry "${input}" (try 30s, 5m, 2h, 1h30m or 2026-12-01T18:30:00Z)`);
  return when;
}

(async () => {
  const [url, expiryArg = "24h"] = process.argv.slice(2);
  if (!url) fail("usage: node seed.js <image-url> [30s | 5m | 2h | 1h30m | datetime]");
  // Same rule the server applies: absolute http(s) URL, or a site-relative path.
  if (!/^https?:\/\/\S+$/i.test(url) && !/^\/(?!\/)[^\\\s]*$/.test(url)) {
    fail(`url must start with http:// or https:// (or be a site path like /test/teapot.png): ${url}`);
  }

  const now = Date.now();
  const expiry = parseExpiry(expiryArg, now);
  const record = { url, expiry };
  const secs = Math.round((expiry - now) / 1000);
  const note = secs > 0 ? `expires in ${secs}s` : "WARNING: expiry is already in the past";

  if (process.env.DRY_RUN) {
    console.log("(dry run) would insert", JSON.stringify(record), `- ${note}`);
    return;
  }

  const { MongoClient } = require("mongodb");
  const client = new MongoClient(MONGO_URI);
  await client.connect();
  const r = await client.db(DB_NAME).collection(COLLECTION).insertOne(record);
  console.log(`Inserted ${r.insertedId} -> ${url}`);
  console.log(`Expiry ${expiry.toISOString()} (${note})`);
  await client.close();
})().catch((e) => fail(e.message));
