"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { ensureWebhookPath, rotateWebhookPath, generatePath, VALID_PATH: VALID } = require("../endpoints/hooks/plex").helpers;
const memoryMongo = require("../testlib/memory-mongo");

const fakeDb = () => new (memoryMongo.MongoClient)("mongodb://stub").db("test");
const stored = () => memoryMongo.rows("test", "settings").find((d) => d._id === "plex_webhook");

test.beforeEach(() => memoryMongo.reset());

test("generatePath makes a /hooks/plex/<32 hex> path with 128 random bits", () => {
  const a = generatePath();
  assert.match(a, VALID);
  assert.match(a, /^\/hooks\/plex\/[0-9a-f]{32}$/);
  const many = new Set(Array.from({ length: 200 }, generatePath));
  assert.equal(many.size, 200, "paths must not repeat");
});

test("VALID accepts only the exact path shape", () => {
  const hex = "0123456789abcdef0123456789abcdef";
  assert.ok(VALID.test(`/hooks/plex/${hex}`));
  for (const bad of [
    "", "/hooks/plex/", `/hooks/plex/${hex}0`, `/hooks/plex/${hex.slice(1)}`, `/hooks/plex/${hex.toUpperCase()}`,
    `/hooks/plex/${hex}/`, `hooks/plex/${hex}`, `/hooks/plex/${hex}\n`, "/hooks/plex/../../etc/passwd", "/hooks/plex/short",
  ]) {
    assert.ok(!VALID.test(bad), JSON.stringify(bad));
  }
});

test("ensureWebhookPath creates and stores a path on first use", async () => {
  const db = fakeDb();
  const path = await ensureWebhookPath(db);
  assert.match(path, VALID);
  assert.equal(stored().path, path);
  assert.ok(stored().createdAt instanceof Date);
});

test("ensureWebhookPath returns the same path on later calls (it survives restarts)", async () => {
  const db = fakeDb();
  const first = await ensureWebhookPath(db);
  assert.equal(await ensureWebhookPath(db), first);
  assert.equal(await ensureWebhookPath(fakeDb()), first);
  assert.equal(memoryMongo.rows("test", "settings").length, 1);
});

test("ensureWebhookPath replaces a damaged stored value instead of running with a weak path", async () => {
  memoryMongo.rows("test", "settings").push({ _id: "plex_webhook", path: "/hooks/plex/abc" });
  const path = await ensureWebhookPath(fakeDb());
  assert.match(path, VALID);
  assert.notEqual(path, "/hooks/plex/abc");
  assert.equal(stored().path, path);
});

test("ensureWebhookPath replaces a value of the wrong type", async () => {
  memoryMongo.rows("test", "settings").push({ _id: "plex_webhook", path: { $gt: "" } });
  assert.match(await ensureWebhookPath(fakeDb()), VALID);
});

test("rotateWebhookPath stores a new path and the old one stops being current", async () => {
  const db = fakeDb();
  const before = await ensureWebhookPath(db);
  const after = await rotateWebhookPath(db);
  assert.match(after, VALID);
  assert.notEqual(after, before);
  assert.equal(stored().path, after);
  assert.ok(stored().rotatedAt instanceof Date);
  assert.equal(await ensureWebhookPath(db), after);
});

test("rotateWebhookPath works even before a path was ever created", async () => {
  const path = await rotateWebhookPath(fakeDb());
  assert.match(path, VALID);
  assert.equal(stored().path, path);
});
