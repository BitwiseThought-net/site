"use strict";
// Startup settings that switch things off or that are ignored with a warning: a too-short API token and a
// malformed PUBLIC_URL. (The Plex settings are tested in endpoints/hooks/plex/settings.test.js.)

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("../testlib/start-server");
const { client } = require("../testlib/client");

let srv, c;
before(async () => {
  srv = await startServer({
    API_TOKEN: "too-short-to-be-safe",
    PUBLIC_URL: "bitwisethought.net/not-an-origin",
    PLEX_WEBHOOK: "off",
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

describe("PUBLIC_URL", () => {
  it("ignores a value that is not a plain origin, and says so in a warning", () => {
    const warning = srv.logs.find((l) => l.startsWith("warn:") && l.includes("PUBLIC_URL"));
    assert.ok(warning, srv.logs.join("\n"));
    assert.match(warning, /not-an-origin/);
  });
});
