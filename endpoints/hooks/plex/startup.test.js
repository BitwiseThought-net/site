"use strict";
// What the Plex endpoint does when the server starts: the secret webhook path, what is logged, and the
// database index it creates.

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("../../../testlib/start-server");

const HEX32 = /[0-9a-f]{32}/;

let srv;
before(async () => { srv = await startServer({ PUBLIC_URL: "https://site.example" }); });
after(() => srv.stop());

describe("Plex endpoint at startup", () => {
  it("generates a random webhook path, stores it, and logs the full URL", () => {
    const path = srv.webhookPath();
    assert.match(path, /^\/hooks\/plex\/[0-9a-f]{32}$/);
    const line = srv.logs.find((l) => l.includes("Plex webhook URL"));
    assert.ok(line, "the webhook URL is printed at startup (owner decision)");
    assert.ok(line.endsWith(`https://site.example${path}`), line);
  });

  it("is listed as loaded, with its two routes (the webhook and /thumb)", () => {
    assert.ok(srv.logs.some((l) => /loaded {3}hooks\/plex\/plex\.js \(2 routes\)/.test(l)), srv.logs.join("\n"));
  });

  it("prints the secret webhook path only in the one line the owner asked for", () => {
    const secret = srv.webhookPath().match(HEX32)[0];
    const withSecret = srv.logs.filter((l) => l.includes(secret));
    assert.equal(withSecret.length, 1, withSecret.join("\n"));
    assert.match(withSecret[0], /Plex webhook URL \(keep it secret\)/);
  });

  it("keeps the same path across restarts (it lives in the database, not in memory)", () => {
    const stored = srv.settings().filter((d) => d._id === "plex_webhook");
    assert.equal(stored.length, 1);
    assert.equal(stored[0].path, srv.webhookPath());
  });

  it("creates the thumbnail index: images expire from the database after 7 days", () => {
    const indexes = srv.mongo.indexes.filter((i) => i.collection === "plex_thumbs");
    assert.deepEqual(indexes.map((i) => [i.keys, i.options]), [[{ createdAt: 1 }, { expireAfterSeconds: 7 * 24 * 3600 }]]);
  });
});
