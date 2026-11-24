"use strict";
// The throttle on wrong API tokens: 10 failures per client IP per minute, then 429.
// TRUST_PROXY=1 lets each test pretend to be a different client through X-Forwarded-For,
// the way the app sees visitors behind one reverse proxy.

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("../testlib/start-server");
const pending = require("../testlib/pending");
const { client } = require("../testlib/client");

const TOKEN = "fedcba9876543210".repeat(3);
const ENDPOINT = "/api/records";
const BODY = { url: "https://example.com/a.png", expiry: "30s" };
const FAILURE_LIMIT = 10;

let srv, c;
before(async () => {
  srv = await startServer({ API_TOKEN: TOKEN, PLEX_WEBHOOK: "off", TRUST_PROXY: "1" });
  c = client(srv.base);
});
after(() => srv.stop());

const from = (ip) => ({ "X-Forwarded-For": ip });
const wrong = (ip) => c.postJson(ENDPOINT, BODY, { token: "wrong-token", headers: from(ip) });
const right = (ip) => c.postJson(ENDPOINT, BODY, { token: TOKEN, headers: from(ip) });

describe("wrong-token throttle", () => {
  it("allows 10 failed attempts, then answers 429 with Retry-After", async () => {
    for (let i = 1; i <= FAILURE_LIMIT; i++) {
      assert.equal((await wrong("10.1.1.1")).status, 401, `attempt ${i}`);
    }
    const blocked = await wrong("10.1.1.1");
    assert.equal(blocked.status, 429);
    const wait = Number(blocked.headers.get("retry-after"));
    assert.ok(wait >= 1 && wait <= 60, `Retry-After ${wait}`);
    assert.match((await blocked.json()).error, /Too many failed attempts/);
  });

  it("counts each client separately, so one blocked client does not block another", async () => {
    assert.equal((await wrong("10.1.1.1")).status, 429, "still blocked");
    assert.equal((await wrong("10.2.2.2")).status, 401, "a different client is not blocked");
    assert.equal((await right("10.2.2.2")).status, 201, "and its correct token works");
  });

  it("a blocked client sending the wrong token gets 429, not another chance to guess", async () => {
    for (let i = 0; i < 3; i++) assert.equal((await wrong("10.1.1.1")).status, 429);
  });

  it("does not store anything for throttled or refused requests", () => {
    assert.equal(srv.records().length, 1, "only the one correct request from 10.2.2.2");
  });

  // Review finding F11: the throttle runs before the token is checked, so a blocked IP is
  // locked out even with the right token. Behind a proxy that does not forward client IPs,
  // every visitor shares one address, so strangers could lock the owner out.
  // Skipped until then; remove pending("F11") when requireToken() accepts a correct token first.
  it("still accepts the correct token from a throttled address", pending("F11"), async () => {
    assert.equal((await right("10.1.1.1")).status, 201);
  });
});
