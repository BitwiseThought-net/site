"use strict";
// Startup settings that switch things off or that are ignored with a warning: a too-short API token and a
// malformed PUBLIC_URL. (A hook's own settings are tested in its folder.)

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("../testlib/start-server");
const { client } = require("../testlib/client");

let srv, c;
before(async () => {
  srv = await startServer({
    API_TOKEN: "too-short-to-be-safe",
    PUBLIC_URL: "bitwisethought.net/not-an-origin",
  });
  c = client(srv.base);
});
after(() => srv.stop());

describe("record APIs with a token under 32 characters", () => {
  it("stay disabled and say so at startup", () => {
    assert.ok(srv.logs.some((l) => /Mind API: POST \/api\/mind \(disabled until API_TOKEN is set \(at least 32 characters\)\)/.test(l)), srv.logs.join("\n"));
    assert.ok(srv.logs.some((l) => /Background API: POST \/api\/background \(disabled until API_TOKEN is set \(at least 32 characters\)\)/.test(l)), srv.logs.join("\n"));
  });

  it("answer 503 for every request, even one carrying that very token", async () => {
    for (const path of ["/api/mind", "/api/background"]) {
      for (const token of ["too-short-to-be-safe", "anything", undefined]) {
        const res = await c.postJson(path, { url: "https://example.com/a.png" }, { token });
        assert.equal(res.status, 503, path);
        assert.match((await res.json()).error, /API_TOKEN/);
      }
    }
    assert.equal(srv.records().length, 0);
    assert.equal(srv.background().length, 0);
  });
});

describe("PUBLIC_URL", () => {
  it("ignores a value that is not a plain origin, and says so in a warning", () => {
    const warning = srv.logs.find((l) => l.startsWith("warn:") && l.includes("PUBLIC_URL"));
    assert.ok(warning, srv.logs.join("\n"));
    assert.match(warning, /not-an-origin/);
  });
});
