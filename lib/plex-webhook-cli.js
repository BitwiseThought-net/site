"use strict";
// Prints or rotates the Plex webhook URL.
//   docker compose exec app node lib/plex-webhook-cli.js show      (same as: npm run plex-url)
//   docker compose exec app node lib/plex-webhook-cli.js rotate    (same as: npm run plex-rotate)
// stdout carries only the URL, so it is easy to copy or use in a script; hints go to stderr.

const { MongoClient } = require("mongodb");
const { ensureWebhookPath, rotateWebhookPath } = require("./plex-secret");

const MONGO_URI = process.env.MONGO_URI || "mongodb://localhost:27017";
const DB_NAME = process.env.MONGO_DB || "bitwisethought";
const PUBLIC_URL = (process.env.PUBLIC_URL || "").trim().replace(/\/+$/, "");

(async () => {
  const cmd = process.argv[2] || "show";
  if (cmd !== "show" && cmd !== "rotate") {
    console.error("Usage: node lib/plex-webhook-cli.js [show|rotate]");
    process.exit(2);
  }
  const client = new MongoClient(MONGO_URI, { serverSelectionTimeoutMS: 5000 });
  await client.connect();
  const db = client.db(DB_NAME);
  const path = cmd === "rotate" ? await rotateWebhookPath(db) : await ensureWebhookPath(db);
  console.log(`${PUBLIC_URL || "https://<your-site>"}${path}`);
  if (!PUBLIC_URL) console.error("(Set PUBLIC_URL in .env, e.g. https://bitwisethought.net, to print the full address.)");
  if (cmd === "rotate") {
    console.error("New path stored. Restart the app to start using it:  docker compose restart app");
    console.error("Then update the URL in Plex (Settings > Webhooks). The old URL stops working after the restart.");
  }
  await client.close();
})().catch((e) => {
  console.error("Error: " + e.message);
  process.exit(1);
});
