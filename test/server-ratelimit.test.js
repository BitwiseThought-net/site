"use strict";
// The throttle on wrong API tokens: 10 wrong tokens per client IP per minute, then 429 for further wrong tokens.
// A CORRECT token is never throttled (review finding F11), and only wrong ones are counted.
// The counting itself is lib/rate-limit.js (test/rate-limit.test.js); this file tests how the endpoints use it.
// TRUST_PROXY=1 lets each test pretend to be a different client through X-Forwarded-For,
// the way the app sees visitors behind one reverse proxy.

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("../testlib/start-server");
const { client } = require("../testlib/client");

const TOKEN = "fedcba9876543210".repeat(3);
const ENDPOINT = "/api/mind";
const BACKGROUND_ENDPOINT = "/api/background";
const BODY = { url: "https://example.com/a.png", expiry: "30s" };
const FAILURE_LIMIT = 10;

let srv, c;
before(async () => {
  srv = await startServer({ API_TOKEN: TOKEN, TRUST_PROXY: "1" });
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
    assert.equal(srv.background().length, 0);
  });

  it("is one allowance across both endpoints, so splitting guesses between them gains nothing", async () => {
    const ip = "10.3.3.3";
    const wrongOn = (path) => c.postJson(path, BODY, { token: "wrong-token", headers: from(ip) });
    for (let i = 0; i < 5; i++) assert.equal((await wrongOn(ENDPOINT)).status, 401);
    for (let i = 0; i < 5; i++) assert.equal((await wrongOn(BACKGROUND_ENDPOINT)).status, 401);
    assert.equal((await wrongOn(ENDPOINT)).status, 429, "10 failures in total were used up");
    assert.equal((await wrongOn(BACKGROUND_ENDPOINT)).status, 429, "on either endpoint");
  });

  // Review finding F11 (fixed): the throttle used to run before the token was checked, so a blocked address was
  // locked out even with the right token. Behind a proxy that does not forward client addresses every visitor
  // shares one address, so strangers could lock the owner out.
  it("still accepts the correct token from a throttled address", async () => {
    assert.equal((await right("10.1.1.1")).status, 201);
  });

  it("accepts the correct token from a throttled address on either endpoint", async () => {
    const ip = "10.4.4.4";
    for (let i = 0; i < FAILURE_LIMIT; i++) await wrong(ip);
    assert.equal((await wrong(ip)).status, 429, "this address is throttled");
    for (const path of [ENDPOINT, BACKGROUND_ENDPOINT]) {
      const res = await c.postJson(path, BODY, { token: TOKEN, headers: from(ip) });
      assert.equal(res.status, 201, path);
    }
  });

  it("does not count correct tokens: any number of them leaves the full allowance of wrong ones", async () => {
    const ip = "10.5.5.5";
    for (let i = 0; i < 25; i++) assert.equal((await right(ip)).status, 201);
    for (let i = 0; i < FAILURE_LIMIT; i++) assert.equal((await wrong(ip)).status, 401, `wrong attempt ${i + 1}`);
    assert.equal((await wrong(ip)).status, 429);
  });

  it("a flood of wrong tokens from a shared address cannot lock the owner out", async () => {
    // The situation behind finding F11: everyone appears to come from one address.
    const shared = "10.6.6.6";
    for (let i = 0; i < FAILURE_LIMIT * 3; i++) await wrong(shared);
    assert.equal((await right(shared)).status, 201, "the owner still gets in");
    assert.equal((await wrong(shared)).status, 429, "while the strangers keep being refused");
  });

  it("a missing or malformed Authorization header counts as a wrong attempt", async () => {
    const ip = "10.7.7.7";
    const attempts = [
      ...Array.from({ length: 4 }, () => c.postJson(ENDPOINT, BODY, { headers: from(ip) })), // no token at all
      ...Array.from({ length: 3 }, () => c.postJson(ENDPOINT, BODY, { headers: { ...from(ip), Authorization: "Basic abc" } })),
      ...Array.from({ length: 3 }, () => c.postJson(ENDPOINT, BODY, { headers: { ...from(ip), Authorization: "Bearer" } })),
    ];
    for (const res of await Promise.all(attempts)) assert.equal(res.status, 401);
    assert.equal((await wrong(ip)).status, 429, "all 10 were counted");
  });

  it("tells a throttled client how long to wait, in real seconds", async () => {
    const ip = "10.8.8.8";
    for (let i = 0; i < FAILURE_LIMIT; i++) await wrong(ip);
    const res = await wrong(ip);
    assert.equal(res.status, 429);
    const wait = Number(res.headers.get("retry-after"));
    assert.ok(wait >= 55 && wait <= 60, `was ${wait}`);
  });
});
