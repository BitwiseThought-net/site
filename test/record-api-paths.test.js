"use strict";
// Each record endpoint has its own path setting in .env: API_ENDPOINT (mind, default /api/mind) and
// API_BACKGROUND_ENDPOINT (background, default /api/background). The two do not affect each other.

const { describe, it, after } = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("../testlib/start-server");
const { client } = require("../testlib/client");

const TOKEN = "q".repeat(40);
const BODY = { url: "https://example.com/a.png", expiry: "1h" };
const post = (c, path) => c.postJson(path, BODY, { token: TOKEN });

describe("API_BACKGROUND_ENDPOINT", () => {
  let srv;
  after(() => srv.stop());

  it("moves the background endpoint, and leaves the mind endpoint where it was", async () => {
    srv = await startServer({ API_TOKEN: TOKEN, API_BACKGROUND_ENDPOINT: "/v2/wall" });
    const c = client(srv.base);
    assert.ok(srv.logs.some((l) => l.includes("Background API: POST /v2/wall (enabled)")), srv.logs.join("\n"));
    assert.equal((await post(c, "/v2/wall")).status, 201);
    assert.equal(srv.background().length, 1);
    assert.equal((await post(c, "/api/background")).status, 404, "the default path is no longer used");
    assert.equal((await post(c, "/api/mind")).status, 201);
    assert.equal(srv.records().length, 1);
  });
});

describe("API_ENDPOINT", () => {
  let srv;
  after(() => srv.stop());

  it("moves the mind endpoint, and leaves the background endpoint where it was", async () => {
    srv = await startServer({ API_TOKEN: TOKEN, API_ENDPOINT: "/v1/add-record" });
    const c = client(srv.base);
    assert.ok(srv.logs.some((l) => l.includes("Mind API: POST /v1/add-record (enabled)")), srv.logs.join("\n"));
    assert.equal((await post(c, "/v1/add-record")).status, 201);
    assert.equal((await post(c, "/api/mind")).status, 404, "the default path is no longer used");
    assert.equal((await post(c, "/api/records")).status, 404, "nor is the old path from before the rename");
    assert.equal((await post(c, "/api/background")).status, 201);
  });
});

describe("both settings on the same path", () => {
  let srv;
  after(() => srv.stop());

  it("starts anyway: the endpoint file that loads first keeps the path and the other is refused, with a reason", async () => {
    srv = await startServer({ API_TOKEN: TOKEN, API_ENDPOINT: "/x/same", API_BACKGROUND_ENDPOINT: "/x/same" });
    const c = client(srv.base);
    const text = srv.logs.join("\n");
    assert.match(text, /loaded {3}background\.js/);
    assert.ok(srv.logs.some((l) => /^error: {3}failed {3}mind\.js - route conflict: POST \/x\/same is already served by background\.js$/.test(l)), text);
    assert.equal((await post(c, "/x/same")).status, 201);
    assert.equal(srv.background().length, 1);
    assert.equal(srv.records().length, 0);
    assert.equal((await c.get("/api/logo")).status, 200, "and the page still works");
  });
});
