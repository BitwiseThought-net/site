"use strict";
// If the database user may not create indexes, the Plex endpoint must still work: the thumbnail index only
// expires old images, and the endpoint says so in the log.

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("../../../testlib/start-server");
const { client, fakePng, playPayload } = require("../../../testlib/client");

let srv, c;
before(async () => {
  srv = await startServer({ STUB_MONGO_FAIL_INDEX: "1" });
  c = client(srv.base);
});
after(() => srv.stop());

describe("when the thumbnail index cannot be created", () => {
  it("warns and keeps going", () => {
    const warnings = srv.logs.filter((l) => l.startsWith("warn:"));
    assert.ok(warnings.some((l) => /Could not create the thumbnail expiry index/.test(l)), warnings.join("\n"));
    assert.ok(srv.logs.some((l) => /loaded {3}hooks\/plex\/plex\.js/.test(l)));
  });

  it("still accepts a play and serves its thumbnail", async () => {
    const res = await c.postPlex(srv.webhookPath(), playPayload(), fakePng());
    assert.equal(res.status, 201);
    const { url } = await res.json();
    assert.equal((await c.get(url)).status, 200);
  });
});
