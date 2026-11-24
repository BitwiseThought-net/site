"use strict";
// Defaults: no TRUST_PROXY, Plex webhook off. Checks that client-supplied X-Forwarded-For
// headers are ignored (so they cannot be used to dodge the throttle) and that the Plex routes
// do not exist when the webhook is off.

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("../testlib/start-server");
const { client, fakePng, playPayload } = require("../testlib/client");

const TOKEN = "abcdef0123456789".repeat(3);
let srv, c;
before(async () => {
  srv = await startServer({ API_TOKEN: TOKEN, PLEX_WEBHOOK: "off" });
  c = client(srv.base);
});
after(() => srv.stop());

describe("with the Plex webhook switched off", () => {
  it("lists the endpoint as disabled at startup and creates no secret", () => {
    assert.ok(srv.logs.some((l) => /disabled {1,}hooks\/plex\.js - PLEX_WEBHOOK=off/.test(l)), srv.logs.join("\n"));
    assert.equal(srv.webhookPath(), undefined);
    assert.equal(srv.settings().length, 0);
    assert.equal(srv.mongo.indexes.filter((i) => i.collection === "plex_thumbs").length, 0, "no thumbnail index either");
  });

  it("still serves the other endpoints", () => {
    assert.ok(srv.logs.some((l) => /loaded {3}logo\.js/.test(l)));
    assert.ok(srv.logs.some((l) => /loaded {3}records\.js/.test(l)));
  });

  it("has no webhook or thumbnail routes", async () => {
    const hex = "0123456789abcdef".repeat(2);
    assert.equal((await c.postPlex(`/hooks/plex/${hex}`, playPayload(), fakePng())).status, 404);
    assert.equal((await c.get(`/thumb/${hex}`)).status, 404);
  });
});

describe("without TRUST_PROXY", () => {
  it("ignores X-Forwarded-For, so spoofed addresses cannot reset the failure count", async () => {
    const attempt = (spoofed) => c.postJson("/api/records", { url: "https://example.com/a.png" }, {
      token: "wrong-token", headers: { "X-Forwarded-For": spoofed },
    });
    for (let i = 0; i < 10; i++) assert.equal((await attempt(`198.51.100.${i}`)).status, 401);
    assert.equal((await attempt("203.0.113.77")).status, 429, "a fresh spoofed address must not get a fresh allowance");
  });
});
