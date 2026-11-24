"use strict";
// The records API may be put on any path, including one that another endpoint already uses with a
// different method: the loader only refuses two endpoints that claim the same METHOD and path.

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("../testlib/start-server");
const { client } = require("../testlib/client");

const TOKEN = "p".repeat(40);
let srv, c;
before(async () => {
  srv = await startServer({ API_TOKEN: TOKEN, API_ENDPOINT: "/api/logo", PLEX_WEBHOOK: "off" });
  c = client(srv.base);
});
after(() => srv.stop());

describe("API_ENDPOINT=/api/logo", () => {
  it("starts, because POST /api/logo and GET /api/logo are different routes", () => {
    assert.ok(srv.logs.some((l) => /loaded {3}records\.js/.test(l)), srv.logs.join("\n"));
    assert.ok(!srv.logs.some((l) => l.startsWith("error:")), "no endpoint failed");
  });

  it("POST adds a record and GET still answers with what the page should show", async () => {
    const post = await c.postJson("/api/logo", { url: "https://example.com/a.png", expiry: "1h" }, { token: TOKEN });
    assert.equal(post.status, 201);
    const get = await (await c.get("/api/logo")).json();
    assert.equal(get.active, true);
    assert.equal(get.url, "https://example.com/a.png");
  });
});
