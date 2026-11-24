"use strict";
// Defaults: no TRUST_PROXY. Checks that client-supplied X-Forwarded-For headers are ignored, so they
// cannot be used to dodge the throttle on wrong tokens.

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("../testlib/start-server");
const { client } = require("../testlib/client");

const TOKEN = "abcdef0123456789".repeat(3);
let srv, c;
before(async () => {
  srv = await startServer({ API_TOKEN: TOKEN, PLEX_WEBHOOK: "off" });
  c = client(srv.base);
});
after(() => srv.stop());

describe("without TRUST_PROXY", () => {
  it("ignores X-Forwarded-For, so spoofed addresses cannot reset the failure count", async () => {
    const attempt = (spoofed) => c.postJson("/api/records", { url: "https://example.com/a.png" }, {
      token: "wrong-token", headers: { "X-Forwarded-For": spoofed },
    });
    for (let i = 0; i < 10; i++) assert.equal((await attempt(`198.51.100.${i}`)).status, 401);
    assert.equal((await attempt("203.0.113.77")).status, 429, "a fresh spoofed address must not get a fresh allowance");
  });
});
