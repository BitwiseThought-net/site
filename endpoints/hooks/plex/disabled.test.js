"use strict";
// PLEX_WEBHOOK=off: the endpoint is listed as disabled and leaves no trace, and the rest of the site is unaffected.

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("../../../testlib/start-server");
const { client, fakePng, playPayload } = require("../../../testlib/client");

let srv, c;
before(async () => {
  srv = await startServer({ PLEX_WEBHOOK: "off", API_TOKEN: "d".repeat(40) });
  c = client(srv.base);
});
after(() => srv.stop());

describe("with the Plex webhook switched off", () => {
  it("lists the endpoint as disabled at startup and creates no secret", () => {
    assert.ok(srv.logs.some((l) => /disabled {1,}hooks\/plex\/plex\.js - PLEX_WEBHOOK=off/.test(l)), srv.logs.join("\n"));
    assert.equal(srv.webhookPath(), undefined);
    assert.equal(srv.settings().length, 0);
    assert.equal(srv.mongo.indexes.filter((i) => i.collection === "plex_thumbs").length, 0, "no thumbnail index either");
  });

  it("still serves the other endpoints", async () => {
    assert.ok(srv.logs.some((l) => /loaded {3}logo\.js/.test(l)));
    assert.ok(srv.logs.some((l) => /loaded {3}records\.js/.test(l)));
    assert.equal((await c.get("/api/logo")).status, 200);
  });

  it("has no webhook or thumbnail routes", async () => {
    const hex = "0123456789abcdef".repeat(2);
    assert.equal((await c.postPlex(`/hooks/plex/${hex}`, playPayload(), fakePng())).status, 404);
    assert.equal((await c.get(`/thumb/${hex}`)).status, 404);
  });
});
