"use strict";
// Starts the real server.js inside the test process, against the in-memory MongoDB stand-in.
// server.js reads its settings once at load time, so each test file starts it once with its own
// environment (node --test runs every test file in its own process). No app code is changed.
//
// This helper knows nothing about any particular hook. A hook's tests wrap it (see a hook folder's
// _testkit.js) to add what they need: extra settings to clean, extra collections to inspect.

const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const memoryMongo = require("./memory-mongo");

const SERVER_JS = path.join(__dirname, "..", "server.js");
const DB_NAME = "bitwisethought";
// The two tables the page reads. (The mind table used to be called "logo_overrides".)
const RECORDS = "mind"; // what the tests call "records": the records for the brain
const BACKGROUND = "background";

// Every variable server.js and the core endpoints read, so a developer's own shell settings can't leak
// into the tests. A hook's tests pass the names of its own settings as `cleanEnv`.
const CONFIG_KEYS = [
  "PORT", "MONGO_URI", "MONGO_DB", "MONGO_COLLECTION", "MONGO_BACKGROUND_COLLECTION", "API_ENDPOINT",
  "API_BACKGROUND_ENDPOINT", "API_TOKEN", "DEFAULT_EXPIRY", "PUBLIC_URL", "TRUST_PROXY",
  "STUB_MONGO_FAIL_INDEX", "STUB_MONGO_FAIL_CONNECT", "STUB_MONGO_FAIL_RENAME", "STUB_MONGO_FAIL_LIST", "STUB_MONGO_FAIL_FIND",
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

// Node caches what require() loads, so a second startServer() in the same process would find server.js
// already loaded and start nothing. Forgetting the server's own code (server.js, lib/ and endpoints/, but not
// tests, test helpers or node_modules) makes every start a fresh one, with fresh module state such as the
// failed-token throttle. A process that starts only one server, as most test files do, behaves as before.
function forgetServerModules() {
  const root = path.join(__dirname, "..") + path.sep;
  for (const file of Object.keys(require.cache)) {
    if (!file.startsWith(root)) continue;
    const rel = file.slice(root.length).split(path.sep).join("/");
    const isServerCode = rel === "server.js" || rel.startsWith("lib/") || rel.startsWith("endpoints/");
    const isTestCode = rel.includes("/test/") || /\.test\.js$/.test(rel) || path.basename(rel).startsWith("_");
    if (isServerCode && !isTestCode) delete require.cache[file];
  }
}

/**
 * @param {Record<string, string | undefined>} env settings for this run (undefined = leave unset)
 * @param {{cleanEnv?: string[], seed?: (mongo: object) => void}} [options] cleanEnv: extra environment variable
 *   names to clear before starting; seed: runs after the database is emptied and BEFORE the server starts,
 *   to put old data in place (for example a table that is about to be renamed)
 * @returns {Promise<{base: string, logs: string[], mongo: object, records: () => object[], background: () => object[],
 *   rows: (collection: string) => object[], addRecord: (doc: object) => Promise<object>,
 *   addBackground: (doc: object) => Promise<object>,
 *   clearData: (...collections: string[]) => void, stop: () => Promise<void>}>}
 */
async function startServer(env = {}, { cleanEnv = [], seed } = {}) {
  for (const key of [...CONFIG_KEYS, ...cleanEnv]) delete process.env[key];
  const port = await freePort();
  const settings = { PORT: String(port), MONGO_URI: "mongodb://stub:27017", ...env };
  for (const [key, value] of Object.entries(settings)) {
    if (value !== undefined) process.env[key] = value;
  }

  memoryMongo.install();
  memoryMongo.reset();
  if (seed) seed(memoryMongo);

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
    forgetServerModules();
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
    /** The live array behind the mind table (the records for the brain). */
    records: () => rows(RECORDS),
    /** The live array behind the background table. */
    background: () => rows(BACKGROUND),
    /** The live array behind any collection, e.g. a hook's own collection. */
    rows,
    /** Insert a record directly (bypassing the API), e.g. one that is already expired. */
    addRecord: (doc) => new memoryMongo.MongoClient("mongodb://stub").db(DB_NAME).collection(RECORDS).insertOne(doc),
    /** Insert a background record directly (bypassing the API). */
    addBackground: (doc) => new memoryMongo.MongoClient("mongodb://stub").db(DB_NAME).collection(BACKGROUND).insertOne(doc),
    /** Forget both tables (and any other named collections) between tests; keeps everything else, such as a hook's generated secret. */
    clearData(...collections) {
      rows(RECORDS).length = 0;
      rows(BACKGROUND).length = 0;
      for (const name of collections) rows(name).length = 0;
      memoryMongo.setDown(false);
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

module.exports = { startServer, DB_NAME, RECORDS, BACKGROUND };
