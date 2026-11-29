// Inserts a record into the "mind" table. Usage: node seed.js <image-url> [expiry]
//   expiry = a duration from now:   30s | 5m | 2h | 1h30m | 1h30m15s   (a bare number means hours)
//          | a datetime:            2026-12-01T18:30:00Z | 2026-12-01T18:30:00-08:00
// Default expiry is 24h. A datetime with no timezone is read as the container's time (UTC).
// Set DRY_RUN=1 to print the record without writing it.
const { parseExpiry, normalizeUrl } = require("./lib/record");

const MONGO_URI = process.env.MONGO_URI || "mongodb://localhost:27017";
const DB_NAME = process.env.MONGO_DB || "bitwisethought";
const COLLECTION = process.env.MONGO_COLLECTION || "mind";

function fail(msg) {
  console.error("Error: " + msg);
  process.exit(1);
}

(async () => {
  const [urlArg, expiryArg = "24h"] = process.argv.slice(2);
  if (!urlArg) fail("usage: node seed.js <image-url> [30s | 5m | 2h | 1h30m | datetime]");

  const now = Date.now();
  const url = normalizeUrl(urlArg);
  const expiry = parseExpiry(expiryArg, now, { allowBareHours: true });
  const record = { url, expiry, createdAt: new Date(now) };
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
