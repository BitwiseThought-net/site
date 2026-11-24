"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
// The Plex helpers are exported (as `helpers`) from the endpoint file itself; requiring it from a test
// does not run the command line part, which only runs when the file is started directly.
const plex = require("../endpoints/hooks/plex").helpers;
const { fakePng, fakeJpeg } = require("../testlib/client");

const MIN_SHOW_MS = 10 * 1000;           // MIN_SHOW_MS in endpoints/hooks/plex.js
const MAX_SHOW_MS = 12 * 3600 * 1000;    // MAX_SHOW_MS in endpoints/hooks/plex.js

test("sniffImage identifies images by their first bytes", async (t) => {
  await t.test("recognises JPEG and PNG", () => {
    assert.equal(plex.sniffImage(fakeJpeg()), "image/jpeg");
    assert.equal(plex.sniffImage(fakePng()), "image/png");
  });

  await t.test("rejects other formats and plain text", () => {
    assert.equal(plex.sniffImage(Buffer.from("GIF89a" + "x".repeat(20))), null);
    assert.equal(plex.sniffImage(Buffer.from("<html><script>alert(1)</script></html>")), null);
    assert.equal(plex.sniffImage(Buffer.from("RIFF....WEBPVP8 " + "x".repeat(20))), null);
    assert.equal(plex.sniffImage(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")), null);
  });

  await t.test("rejects buffers shorter than 12 bytes, too short to be an image", () => {
    assert.equal(plex.sniffImage(Buffer.from([0xff, 0xd8, 0xff])), null);
    assert.equal(plex.sniffImage(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(8)])), null);
    assert.equal(plex.sniffImage(Buffer.alloc(0)), null);
    assert.equal(plex.sniffImage(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(9)])), "image/jpeg");
  });

  await t.test("rejects things that are not buffers", () => {
    for (const bad of [null, undefined, "string", 42, {}, new Uint8Array(20)]) {
      assert.equal(plex.sniffImage(bad), null);
    }
  });

  await t.test("a PNG signature that is only partly right is rejected", () => {
    const almost = Buffer.from(fakePng());
    almost[7] = 0x0b;
    assert.equal(plex.sniffImage(almost), null);
  });
});

test("accountAllowed", async (t) => {
  await t.test("by default only the server owner's plays are allowed", () => {
    assert.equal(plex.accountAllowed({ owner: true }, ""), true);
    assert.equal(plex.accountAllowed({ owner: false }, ""), false);
    assert.equal(plex.accountAllowed({}, ""), false);
    assert.equal(plex.accountAllowed({ owner: "true" }, ""), false);
    assert.equal(plex.accountAllowed(null, ""), false);
    assert.equal(plex.accountAllowed(undefined, ""), false);
  });

  await t.test("with PLEX_ACCOUNT set, only that account is allowed (case-insensitive)", () => {
    assert.equal(plex.accountAllowed({ Account: { title: "Alice" } }, "alice"), true);
    assert.equal(plex.accountAllowed({ Account: { title: " ALICE " } }, "Alice "), true);
    assert.equal(plex.accountAllowed({ Account: { title: "Bob" } }, "alice"), false);
  });

  await t.test("with PLEX_ACCOUNT set, the owner flag no longer matters", () => {
    assert.equal(plex.accountAllowed({ owner: true, Account: { title: "Bob" } }, "alice"), false);
  });

  await t.test("with PLEX_ACCOUNT set, a missing or odd account title is refused", () => {
    assert.equal(plex.accountAllowed({}, "alice"), false);
    assert.equal(plex.accountAllowed({ Account: {} }, "alice"), false);
    assert.equal(plex.accountAllowed({ Account: { title: 7 } }, "alice"), false);
    assert.equal(plex.accountAllowed(null, "alice"), false);
  });
});

test("showForMs: how long a thumbnail stays up", async (t) => {
  const fallback = 24 * 3600 * 1000;
  const md = (duration, viewOffset) => ({ Metadata: { duration, viewOffset } });

  await t.test("is the time left in the item (duration - viewOffset)", () => {
    assert.equal(plex.showForMs(md(600000, 0), fallback), 600000);
    assert.equal(plex.showForMs(md(600000, 100000), fallback), 500000);
  });

  await t.test("treats a missing, zero or negative viewOffset as the start", () => {
    assert.equal(plex.showForMs(md(600000), fallback), 600000);
    assert.equal(plex.showForMs(md(600000, -5), fallback), 600000);
    assert.equal(plex.showForMs(md(600000, "junk"), fallback), 600000);
  });

  await t.test("never shows for less than 10 seconds", () => {
    assert.equal(plex.showForMs(md(600000, 599000), fallback), MIN_SHOW_MS);
    assert.equal(plex.showForMs(md(600000, 700000), fallback), MIN_SHOW_MS);
  });

  await t.test("never shows for more than 12 hours, whatever Plex reports", () => {
    assert.equal(plex.showForMs(md(48 * 3600 * 1000, 0), fallback), MAX_SHOW_MS);
    assert.equal(MAX_SHOW_MS, 12 * 3600 * 1000);
  });

  await t.test("uses the fallback when there is no usable duration", () => {
    for (const payload of [null, undefined, {}, { Metadata: {} }, md(0, 0), md(-1, 0), md("junk", 0), md(Infinity, 0), md(NaN, 0)]) {
      assert.equal(plex.showForMs(payload, fallback), fallback, JSON.stringify(payload));
    }
  });
});

test("describe: label for logs and the stored record", async (t) => {
  await t.test("joins the show and episode titles", () => {
    assert.equal(plex.describe({ Metadata: { grandparentTitle: "The Show", title: "Pilot" } }), "The Show - Pilot");
  });

  await t.test("works with only one title, or none", () => {
    assert.equal(plex.describe({ Metadata: { title: "A Movie" } }), "A Movie");
    assert.equal(plex.describe({ Metadata: { grandparentTitle: "Only Show" } }), "Only Show");
    assert.equal(plex.describe({ Metadata: {} }), "");
    assert.equal(plex.describe({}), "");
    assert.equal(plex.describe(null), "");
  });

  await t.test("ignores blank and non-string titles", () => {
    assert.equal(plex.describe({ Metadata: { grandparentTitle: "  ", title: "Real" } }), "Real");
    assert.equal(plex.describe({ Metadata: { grandparentTitle: 5, title: { a: 1 } } }), "");
  });

  await t.test("replaces control characters so they cannot break log lines", () => {
    const label = plex.describe({ Metadata: { title: "line1\nline2\r\u0000\u001b[31mred" } });
    assert.doesNotMatch(label, /[\u0000-\u001f\u007f]/);
    assert.match(label, /line1 line2/);
  });

  await t.test("keeps non-ASCII titles and cuts the label to 200 characters", () => {
    assert.equal(plex.describe({ Metadata: { grandparentTitle: "The Real Ghostbusters", title: "Ghosts Я Us" } }), "The Real Ghostbusters - Ghosts Я Us");
    assert.equal(plex.describe({ Metadata: { title: "x".repeat(500) } }).length, 200);
  });
});
