"use strict";
// If the database user may not create indexes, the site must still start and work: the indexes only make
// lookups faster and expire old thumbnails, and each endpoint says so in the log.

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("../testlib/start-server");
const { client, fakePng, playPayload } = require("../testlib/client");

let srv, c;
before(async () => {
  srv = await startServer({ STUB_MONGO_FAIL_INDEX: "1", API_TOKEN: "i".repeat(40) });
  c = client(srv.base);
});
after(() => srv.stop());

describe("when indexes cannot be created", () => {
  it("warns about each one and keeps going", () => {
    const warnings = srv.logs.filter((l) => l.startsWith("warn:"));
    assert.ok(warnings.some((l) => /Could not create the records expiry index/.test(l)), warnings.join("\n"));
    assert.ok(warnings.some((l) => /Could not create the thumbnail expiry index/.test(l)), warnings.join("\n"));
  });

  it("still loads every endpoint", () => {
    const text = srv.logs.join("\n");
    assert.match(text, /loaded {3}logo\.js/);
    assert.match(text, /loaded {3}records\.js/);
    assert.match(text, /loaded {3}hooks\/plex\.js/);
  });

  it("still answers /api/logo and accepts a Plex play", async () => {
    assert.deepEqual(await (await c.get("/api/logo")).json(), { active: false });
    const res = await c.postPlex(srv.webhookPath(), playPayload(), fakePng());
    assert.equal(res.status, 201);
    assert.equal((await (await c.get("/api/logo")).json()).active, true);
  });
});
