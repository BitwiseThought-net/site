"use strict";
// The "mind" table used to be called "logo_overrides". On startup the old table is renamed when the new
// one does not exist yet, so existing records follow the rename instead of being left behind
// (lib/migrate.js, called from server.js).

const { describe, it, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const { startServer, DB_NAME } = require("../testlib/start-server");
const { client } = require("../testlib/client");
const memoryMongo = require("../testlib/memory-mongo");
const { renameTable, LEGACY_MIND_TABLE } = require("../lib/migrate");

const future = (ms = 3600 * 1000) => new Date(Date.now() + ms);
const OLD_DOCS = () => [
  { _id: "old1", url: "https://example.com/first.png", expiry: future(), createdAt: new Date(), source: "api" },
  { _id: "old2", url: "https://example.com/second.png", expiry: future(), createdAt: new Date(), title: "Kept" },
];
const seedLegacy = (mongo) => {
  mongo.rows(DB_NAME, LEGACY_MIND_TABLE).push(...OLD_DOCS());
  mongo.indexes.push({ db: DB_NAME, collection: LEGACY_MIND_TABLE, keys: { expiry: 1 }, options: {} });
};

let srv;
afterEach(async () => { if (srv) await srv.stop(); srv = null; });

describe("an existing logo_overrides table", () => {
  it("is renamed to mind at startup, and says so", async () => {
    srv = await startServer({}, { seed: seedLegacy });
    assert.ok(srv.logs.some((l) => l.includes('Renamed the "logo_overrides" table to "mind"')), srv.logs.join("\n"));
    assert.equal(srv.rows("logo_overrides").length, 0, "nothing is left under the old name");
  });

  it("keeps every record exactly as it was (same ids, same fields)", async () => {
    srv = await startServer({}, { seed: seedLegacy });
    assert.deepEqual(srv.records().map((d) => d._id), ["old1", "old2"]);
    assert.deepEqual(srv.records(), OLD_DOCS().map((d) => ({ ...d, expiry: srv.records().find((r) => r._id === d._id).expiry, createdAt: srv.records().find((r) => r._id === d._id).createdAt })));
    assert.equal(srv.records()[1].title, "Kept");
  });

  it("moves its index with it, so nothing is left pointing at the old name", async () => {
    srv = await startServer({}, { seed: seedLegacy });
    assert.equal(memoryMongo.indexes.filter((i) => i.collection === "logo_overrides").length, 0);
    assert.ok(memoryMongo.indexes.some((i) => i.collection === "mind" && i.keys.expiry === 1));
  });

  it("is what the page shows afterwards: the old records are the mind records", async () => {
    srv = await startServer({}, { seed: seedLegacy });
    const answer = await (await client(srv.base).get("/api/logo")).json();
    assert.equal(answer.active, true);
    assert.equal(answer.url, "https://example.com/second.png", "the newest unexpired record");
    assert.equal(answer.title, "Kept");
  });

  it("and the background table stays empty: the old records never become backgrounds", async () => {
    srv = await startServer({}, { seed: seedLegacy });
    assert.equal(srv.background().length, 0);
    assert.ok(!("background" in (await (await client(srv.base).get("/api/logo")).json())));
  });
});

describe("when there is nothing to rename", () => {
  it("a fresh database starts quietly: no message, no empty old table", async () => {
    srv = await startServer();
    assert.ok(!srv.logs.some((l) => /Renamed the|logo_overrides/.test(l)), srv.logs.join("\n"));
    assert.equal(srv.rows("logo_overrides").length, 0);
  });

  it("a database that already has a mind table and no old table is left alone", async () => {
    srv = await startServer({}, { seed: (m) => m.rows(DB_NAME, "mind").push({ _id: "m1", url: "https://example.com/m.png", expiry: future() }) });
    assert.ok(!srv.logs.some((l) => /Renamed the/.test(l)));
    assert.deepEqual(srv.records().map((d) => d._id), ["m1"]);
  });
});

describe("when both tables exist", () => {
  it("warns, changes nothing, and keeps reading only the mind table", async () => {
    srv = await startServer({}, {
      seed: (m) => {
        seedLegacy(m);
        m.rows(DB_NAME, "mind").push({ _id: "m1", url: "https://example.com/current.png", expiry: future() });
      },
    });
    assert.ok(srv.logs.some((l) => l.startsWith("warn:") && /Both the old "logo_overrides" table and the new "mind" table exist/.test(l)), srv.logs.join("\n"));
    assert.equal(srv.rows("logo_overrides").length, 2, "the old table is untouched");
    assert.deepEqual(srv.records().map((d) => d._id), ["m1"], "and nothing was merged");
    assert.equal((await (await client(srv.base).get("/api/logo")).json()).url, "https://example.com/current.png");
  });
});

describe("with MONGO_COLLECTION set to a custom name", () => {
  it("renames nothing: only the default name is a rename of the old one", async () => {
    srv = await startServer({ MONGO_COLLECTION: "custom_mind" }, { seed: seedLegacy });
    assert.ok(!srv.logs.some((l) => /Renamed the/.test(l)));
    assert.equal(srv.rows("logo_overrides").length, 2, "the old table is untouched");
    assert.equal(srv.rows("custom_mind").length, 0);
  });

  it("and the page and the records API use the custom table", async () => {
    srv = await startServer({ MONGO_COLLECTION: "custom_mind", API_TOKEN: "c".repeat(40) });
    const c = client(srv.base);
    assert.equal((await c.postJson("/api/mind", { url: "https://example.com/a.png", expiry: "1h" }, { token: "c".repeat(40) })).status, 201);
    assert.equal(srv.rows("custom_mind").length, 1);
    assert.equal(srv.records().length, 0, "the default table is not used");
    assert.equal((await (await c.get("/api/logo")).json()).url, "https://example.com/a.png");
  });
});

describe("MONGO_BACKGROUND_COLLECTION", () => {
  it("names the background table", async () => {
    srv = await startServer({ MONGO_BACKGROUND_COLLECTION: "walls", API_TOKEN: "w".repeat(40) });
    const c = client(srv.base);
    await c.postJson("/api/background", { url: "https://example.com/wall.png", expiry: "1h" }, { token: "w".repeat(40) });
    assert.equal(srv.rows("walls").length, 1);
    assert.equal(srv.background().length, 0);
    assert.equal((await (await c.get("/api/logo")).json()).background.url, "https://example.com/wall.png");
  });
});

describe("when the rename cannot be done", () => {
  it("a refused rename is reported as an error, and the site still starts", async () => {
    srv = await startServer({ STUB_MONGO_FAIL_RENAME: "1" }, { seed: seedLegacy });
    assert.ok(srv.logs.some((l) => l.startsWith("error:") && /Could not rename the "logo_overrides" table to "mind"/.test(l)), srv.logs.join("\n"));
    assert.equal(srv.rows("logo_overrides").length, 2, "nothing was lost");
    assert.equal((await client(srv.base).get("/api/logo")).status, 200);
  });

  it("not being able to list tables is a warning, and the site still starts", async () => {
    srv = await startServer({ STUB_MONGO_FAIL_LIST: "1" }, { seed: seedLegacy });
    assert.ok(srv.logs.some((l) => l.startsWith("warn:") && /Could not check whether the old "logo_overrides" table exists/.test(l)), srv.logs.join("\n"));
    assert.equal((await client(srv.base).get("/api/logo")).status, 200);
  });
});

describe("renameTable", () => {
  // The failure switches stay in process.env after a server test that used them: clear them first.
  beforeEach(() => { for (const key of ["STUB_MONGO_FAIL_RENAME", "STUB_MONGO_FAIL_LIST"]) delete process.env[key]; });
  const out = () => { const lines = []; return { lines, log: (m) => lines.push(`log: ${m}`), warn: (m) => lines.push(`warn: ${m}`), error: (m) => lines.push(`error: ${m}`) }; };
  const db = () => { memoryMongo.install(); memoryMongo.reset(); return new memoryMongo.MongoClient("mongodb://stub").db(DB_NAME); };

  it("says what happened: none, renamed, both, failed, unchecked", async () => {
    const d = db();
    assert.equal(await renameTable(d, "a", "b", out()), "none");
    memoryMongo.rows(DB_NAME, "a").push({ _id: 1 });
    assert.equal(await renameTable(d, "a", "b", out()), "renamed");
    memoryMongo.rows(DB_NAME, "a").push({ _id: 2 });
    assert.equal(await renameTable(d, "a", "b", out()), "both");
    process.env.STUB_MONGO_FAIL_RENAME = "1";
    memoryMongo.rows(DB_NAME, "c").push({ _id: 3 });
    assert.equal(await renameTable(d, "c", "z", out()), "failed");
    delete process.env.STUB_MONGO_FAIL_RENAME;
    process.env.STUB_MONGO_FAIL_LIST = "1";
    assert.equal(await renameTable(d, "c", "z", out()), "unchecked");
    delete process.env.STUB_MONGO_FAIL_LIST;
  });

  it("is safe to run again: after a rename there is nothing left to do", async () => {
    const d = db();
    memoryMongo.rows(DB_NAME, "a").push({ _id: 1 });
    assert.equal(await renameTable(d, "a", "b", out()), "renamed");
    assert.equal(await renameTable(d, "a", "b", out()), "none");
    assert.equal(await renameTable(d, "a", "b", out()), "none");
    assert.deepEqual(memoryMongo.rows(DB_NAME, "b"), [{ _id: 1 }]);
  });

  it("reports to the console by default", async () => {
    const d = db();
    memoryMongo.rows(DB_NAME, "a").push({ _id: 1 });
    const seen = [];
    const original = console.log;
    console.log = (m) => seen.push(m);
    try { await renameTable(d, "a", "b"); } finally { console.log = original; }
    assert.ok(seen.some((m) => /Renamed the "a" table to "b"/.test(m)));
  });
});
