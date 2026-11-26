"use strict";
// Plex settings in .env: PLEX_ACCOUNT picks whose plays show, the retired PLEX_WEBHOOK_PATH only warns,
// and without a usable PUBLIC_URL the printed webhook URL carries a placeholder host.

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("../../../testlib/start-server");
const { client, fakePng, playPayload } = require("../../../testlib/client");

let srv, c;
before(async () => {
  srv = await startServer({
    PUBLIC_URL: "bitwisethought.net/not-an-origin",
    PLEX_WEBHOOK_PATH: "/hooks/plex/old-style-path",
    PLEX_ACCOUNT: "Alice",
  });
  c = client(srv.base);
});
after(() => srv.stop());

describe("webhook URL and retired settings", () => {
  it("prints a placeholder host when PUBLIC_URL is missing or not a plain origin", () => {
    assert.ok(srv.logs.some((l) => l.includes("https://<your-site>/hooks/plex/")), srv.logs.join("\n"));
  });

  it("warns that PLEX_WEBHOOK_PATH is no longer used, and still generates its own path", () => {
    assert.ok(srv.logs.some((l) => l.startsWith("warn:") && l.includes("PLEX_WEBHOOK_PATH")));
    assert.match(srv.webhookPath(), /^\/hooks\/plex\/[0-9a-f]{32}$/);
  });
});

describe("PLEX_ACCOUNT", () => {
  const send = (payload) => c.postPlex(srv.webhookPath(), payload, fakePng());

  it("accepts the named account even though it is not the server owner", async () => {
    const res = await send(playPayload({ owner: false, Account: { title: "alice" } }));
    assert.equal(res.status, 201);
  });

  it("ignores everyone else, including the server owner", async () => {
    for (const payload of [
      playPayload({ owner: true, Account: { title: "Bob" } }),
      playPayload({ owner: true, Account: undefined }),
    ]) {
      const res = await send(payload);
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { ignored: "other account" });
    }
  });
});
