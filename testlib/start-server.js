"use strict";
// Starts the real server.js inside the test process, against the in-memory MongoDB stand-in.
// server.js reads its settings once at load time, so each test file starts it once with its own
// environment (node --test runs every test file in its own process). No app code is changed.

const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const memoryMongo = require("./memory-mongo");

const SERVER_JS = path.join(__dirname, "..", "server.js");
const DB_NAME = "bitwisethought";
const RECORDS = "logo_overrides";
const THUMBS = "plex_thumbs";
const SETTINGS = "settings";

// Every variable server.js reads, so a developer's own shell settings can't leak into the tests.
const CONFIG_KEYS = [
  "PORT", "MONGO_URI", "MONGO_DB", "MONGO_COLLECTION", "API_ENDPOINT", "API_TOKEN", "DEFAULT_EXPIRY",
  "PUBLIC_URL", "PLEX_WEBHOOK", "PLEX_ACCOUNT", "PLEX_WEBHOOK_PATH", "TRUST_PROXY",
  "STUB_MONGO_FAIL_INDEX", "STUB_MONGO_FAIL_CONNECT",
];

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param {Record<string, string | undefined>} env settings for this run (undefined = leave unset)
 * @returns {Promise<{base: string, logs: string[], mongo: object, records: () => object[],
 *   thumbs: () => object[], settings: () => object[], webhookPath: () => string,
 *   addRecord: (doc: object) => Promise<object>, clearData: () => void, stop: () => Promise<void>}>}
 */
async function startServer(env = {}) {
  for (const key of CONFIG_KEYS) delete process.env[key];
  const port = await freePort();
  const settings = { PORT: String(port), MONGO_URI: "mongodb://stub:27017", ...env };
  for (const [key, value] of Object.entries(settings)) {
    if (value !== undefined) process.env[key] = value;
  }

  memoryMongo.install();
  memoryMongo.reset();

  // Keep the server's console output out of the test report, but keep it for assertions.
  const logs = [];
  const saved = {};
  for (const method of ["log", "warn", "error"]) {
    saved[method] = console[method];
    console[method] = (...args) => logs.push(`${method}: ${args.join(" ")}`);
  }

  // server.js does not export its http.Server, so capture it as express creates it.
  let server = null;
  const originalCreateServer = http.createServer;
  http.createServer = function (...args) {
    server = originalCreateServer.apply(this, args);
    return server;
  };

  const base = `http://127.0.0.1:${port}`;
  try {
    require(SERVER_JS);
    const deadline = Date.now() + 5000;
    for (;;) {
      try {
        const res = await fetch(`${base}/api/logo`);
        if (res.status === 200) break;
      } catch { /* not listening yet */ }
      if (Date.now() > deadline) throw new Error("server did not start:\n" + logs.join("\n"));
      await sleep(20);
    }
  } finally {
    http.createServer = originalCreateServer;
  }

  const rows = (name) => memoryMongo.rows(DB_NAME, name);
  return {
    base,
    logs,
    mongo: memoryMongo,
    records: () => rows(RECORDS),
    thumbs: () => rows(THUMBS),
    settings: () => rows(SETTINGS),
    /** Insert a record directly (bypassing the API), e.g. one that is already expired. */
    addRecord: (doc) => new memoryMongo.MongoClient("mongodb://stub").db(DB_NAME).collection(RECORDS).insertOne(doc),
    /** Forget records and thumbnails between tests; keeps the generated webhook secret. */
    clearData() {
      rows(RECORDS).length = 0;
      rows(THUMBS).length = 0;
      memoryMongo.setDown(false);
    },
    /** The generated secret path, e.g. /hooks/plex/<32 hex> (undefined when the webhook is off). */
    webhookPath: () => {
      const doc = rows(SETTINGS).find((d) => d._id === "plex_webhook");
      return doc && doc.path;
    },
    async stop() {
      if (server) {
        if (server.closeAllConnections) server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
      for (const [method, fn] of Object.entries(saved)) console[method] = fn;
    },
  };
}

module.exports = { startServer, DB_NAME, RECORDS, THUMBS, SETTINGS };
