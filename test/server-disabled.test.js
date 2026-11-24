"use strict";
// Startup settings that switch things off or that are ignored with a warning:
// a too-short API token, a malformed PUBLIC_URL, the retired PLEX_WEBHOOK_PATH, and PLEX_ACCOUNT.

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("../testlib/start-server");
const { client, fakePng, playPayload } = require("../testlib/client");

let srv, c;
before(async () => {
  srv = await startServer({
    API_TOKEN: "too-short-to-be-safe",
    PUBLIC_URL: "bitwisethought.net/not-an-origin",
    PLEX_WEBHOOK_PATH: "/hooks/plex/old-style-path",
    PLEX_ACCOUNT: "Alice",
  });
  c = client(srv.base);
});
after(() => srv.stop());

describe("records API with a token under 32 characters", () => {
  it("stays disabled and says so at startup", () => {
    assert.ok(srv.logs.some((l) => /Records API: POST \/api\/records \(disabled until API_TOKEN is set \(at least 32 characters\)\)/.test(l)), srv.logs.join("\n"));
  });

  it("answers 503 for every request, even one carrying that very token", async () => {
    for (const token of ["too-short-to-be-safe", "anything", undefined]) {
      const res = await c.postJson("/api/records", { url: "https://example.com/a.png" }, { token });
      assert.equal(res.status, 503);
      assert.match((await res.json()).error, /API_TOKEN/);
    }
    assert.equal(srv.records().length, 0);
  });
});

describe("other startup settings", () => {
  it("ignores a PUBLIC_URL that is not a plain origin, with a warning, and prints a placeholder host", () => {
    assert.ok(srv.logs.some((l) => l.startsWith("warn:") && l.includes("PUBLIC_URL")));
    assert.ok(srv.logs.some((l) => l.includes("https://<your-site>/hooks/plex/")));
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
