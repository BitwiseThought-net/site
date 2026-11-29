"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { parseDuration, parseExpiry, normalizeUrl, cleanTitle, normalizeTitle, MAX_TITLE } = require("../lib/record");

const HOUR = 3600 * 1000;

test("parseDuration", async (t) => {
  await t.test("reads h, m and s units, alone or combined", () => {
    assert.equal(parseDuration("30s"), 30 * 1000);
    assert.equal(parseDuration("5m"), 5 * 60 * 1000);
    assert.equal(parseDuration("2h"), 2 * HOUR);
    assert.equal(parseDuration("1h30m"), 90 * 60 * 1000);
    assert.equal(parseDuration("1h30m15s"), (3600 + 1800 + 15) * 1000);
    assert.equal(parseDuration("90s"), 90 * 1000);
  });

  await t.test("ignores case and surrounding whitespace", () => {
    assert.equal(parseDuration("  2H30M "), 2.5 * HOUR);
  });

  await t.test("returns 0 for a zero duration (callers decide that is an error)", () => {
    assert.equal(parseDuration("0s"), 0);
  });

  await t.test("returns null for things that are not durations", () => {
    for (const bad of ["", "   ", "abc", "30", "5x", "1.5h", "-5m", "30s5m", "m5", "2026-12-01"]) {
      assert.equal(parseDuration(bad), null, `${JSON.stringify(bad)} should not parse`);
    }
  });

  await t.test("a bare number means hours only when allowBareHours is set", () => {
    assert.equal(parseDuration("24"), null);
    assert.equal(parseDuration("24", { allowBareHours: true }), 24 * HOUR);
    assert.equal(parseDuration("1.5", { allowBareHours: true }), 1.5 * HOUR);
  });
});

test("parseExpiry", async (t) => {
  const now = Date.UTC(2026, 10, 18, 12, 0, 0);

  await t.test("a duration is counted from now", () => {
    assert.equal(parseExpiry("30s", now).getTime(), now + 30 * 1000);
    assert.equal(parseExpiry("2h", now).getTime(), now + 2 * HOUR);
  });

  await t.test("an ISO datetime with Z or an offset is used as given", () => {
    assert.equal(parseExpiry("2026-12-01T18:30:00Z", now).toISOString(), "2026-12-01T18:30:00.000Z");
    assert.equal(parseExpiry("2026-12-01T18:30:00-08:00", now).toISOString(), "2026-12-02T02:30:00.000Z");
    assert.equal(parseExpiry("2026-12-01T18:30:00+0200", now).toISOString(), "2026-12-01T16:30:00.000Z");
  });

  await t.test("requireTimezone rejects a datetime or date with no timezone", () => {
    assert.throws(() => parseExpiry("2026-12-01T18:30:00", now, { requireTimezone: true }), /timezone/);
    assert.throws(() => parseExpiry("2026-12-01", now, { requireTimezone: true }), /timezone/);
  });

  await t.test("without requireTimezone a date or local datetime is accepted", () => {
    assert.ok(parseExpiry("2026-12-01", now) instanceof Date);
    assert.ok(parseExpiry("2026-12-01T18:30:00", now) instanceof Date);
  });

  await t.test("a zero duration is rejected", () => {
    assert.throws(() => parseExpiry("0s", now), /greater than zero/);
  });

  await t.test("an absurdly large duration is rejected instead of producing an invalid date", () => {
    assert.throws(() => parseExpiry("999999999999999h", now), /too large/);
  });

  await t.test("text that is neither a duration nor a date is rejected with a hint", () => {
    assert.throws(() => parseExpiry("tomorrow", now), /could not understand expiry "tomorrow"/);
    assert.throws(() => parseExpiry("", now), /could not understand/);
  });

  await t.test("a date-shaped but impossible value is rejected", () => {
    assert.throws(() => parseExpiry("2026-13-45T00:00:00Z", now), /could not understand/);
  });

  await t.test("allowBareHours is passed through to the duration parser", () => {
    assert.equal(parseExpiry("24", now, { allowBareHours: true }).getTime(), now + 24 * HOUR);
    assert.throws(() => parseExpiry("24", now), /could not understand/);
  });
});

test("normalizeUrl", async (t) => {
  await t.test("accepts http and https URLs and site-relative paths", () => {
    assert.equal(normalizeUrl("https://example.com/a.png"), "https://example.com/a.png");
    assert.equal(normalizeUrl("http://example.com/a.png?x=1&y=2"), "http://example.com/a.png?x=1&y=2");
    assert.equal(normalizeUrl("/test/teapot.png"), "/test/teapot.png");
    assert.equal(normalizeUrl("/media/0123456789abcdef0123456789abcdef"), "/media/0123456789abcdef0123456789abcdef");
  });

  await t.test("accepts an upper-case scheme", () => {
    assert.equal(normalizeUrl("HTTPS://EXAMPLE.com/a.png"), "HTTPS://EXAMPLE.com/a.png");
  });

  await t.test("trims surrounding whitespace", () => {
    assert.equal(normalizeUrl("  /x.png \n"), "/x.png");
  });

  await t.test("requires a non-empty string", () => {
    assert.throws(() => normalizeUrl(undefined), /url is required/);
    assert.throws(() => normalizeUrl(null), /url is required/);
    assert.throws(() => normalizeUrl(""), /url is required/);
    assert.throws(() => normalizeUrl("   "), /url is required/);
    for (const notString of [123, true, {}, [], ["https://a.b/c.png"]]) {
      assert.throws(() => normalizeUrl(notString), /must be a string/);
    }
  });

  await t.test("rejects URLs longer than 2048 characters", () => {
    assert.throws(() => normalizeUrl("https://example.com/" + "a".repeat(2048)), /too long/);
    assert.equal(normalizeUrl("/" + "a".repeat(2047)).length, 2048);
  });

  // Regression tests for review finding F6: browsers delete tabs and newlines inside a URL, so
  // "/\t/evil.com" would have become "//evil.com" (a different site).
  await t.test("rejects whitespace, control characters and backslashes anywhere in the URL", () => {
    for (const bad of [
      "/\t/evil.com/x.png", "/\n/evil.com/x.png", "/\r/evil.com/x.png", "/ /evil.com",
      "/a b.png", "https://example.com/a b.png", "/\\evil.com/x.png", "https://example.com\\@evil.com",
      "/x\u0000.png", "/x\u007f.png", "/x\u000b.png",
    ]) {
      assert.throws(() => normalizeUrl(bad), /spaces, control characters or backslashes/, JSON.stringify(bad));
    }
  });

  await t.test("rejects protocol-relative URLs", () => {
    assert.throws(() => normalizeUrl("//evil.com/x.png"), /protocol-relative/);
    assert.throws(() => normalizeUrl("///evil.com/x.png"), /protocol-relative/);
  });

  await t.test("rejects schemes other than http and https", () => {
    for (const bad of ["javascript:alert(1)", "data:image/svg+xml,<svg/>", "file:///etc/passwd", "ftp://example.com/a.png", "blob:https://example.com/x"]) {
      assert.throws(() => normalizeUrl(bad), /http or https|absolute http/, bad);
    }
  });

  await t.test("rejects text that is not a URL", () => {
    for (const bad of ["example.com/a.png", "not a url", "images/a.png", "https://", "http://"]) {
      assert.throws(() => normalizeUrl(bad), /absolute http\(s\) URL|spaces/, bad);
    }
  });

  await t.test("accepts odd spellings that the URL parser reads as an ordinary external http(s) URL", () => {
    // These are stored as typed; the server's safeUrl() hands the browser the canonical form.
    // They point at an external host, which is allowed anyway, so this is not a bypass.
    assert.equal(normalizeUrl("https:evil.example/x.png"), "https:evil.example/x.png");
    assert.equal(new URL("https:evil.example/x.png").href, "https://evil.example/x.png");
    assert.equal(new URL(normalizeUrl("http:///x.example/a.png")).host, "x.example");
  });

  await t.test("rejects URLs with embedded credentials", () => {
    assert.throws(() => normalizeUrl("https://user:pass@example.com/a.png"), /credentials/);
    assert.throws(() => normalizeUrl("https://user@example.com/a.png"), /credentials/);
  });

  await t.test("keeps a percent-encoded path as is (it is not decoded into something else)", () => {
    assert.equal(normalizeUrl("/%09/evil.com"), "/%09/evil.com");
    assert.equal(new URL(normalizeUrl("/%09/evil.com"), "https://site.example").host, "site.example");
  });
});

test("cleanTitle: what is shown when hovering (reading, never throws)", async (t) => {
  await t.test("passes ordinary text through, including non-ASCII", () => {
    assert.equal(cleanTitle("The Real Ghostbusters - Ghosts Я Us"), "The Real Ghostbusters - Ghosts Я Us");
  });

  await t.test("turns control characters and text-direction overrides into spaces, and collapses whitespace", () => {
    assert.equal(cleanTitle("  a\u0000b\u0007c\n\n d\t e "), "a b c d e");
    assert.equal(cleanTitle("abc\u202edef\u2066ghi\u200fjkl"), "abc def ghi jkl");
  });

  await t.test("cuts a long title to 200 characters", () => {
    assert.equal(cleanTitle("x".repeat(500)), "x".repeat(MAX_TITLE));
    assert.equal(MAX_TITLE, 200);
  });

  await t.test("gives an empty string for anything that is not text, or is blank", () => {
    for (const bad of [undefined, null, 12345, {}, [], true, "", "   \n\t "]) assert.equal(cleanTitle(bad), "");
  });

  await t.test("leaves markup alone: it is data, and the page shows it as plain text", () => {
    assert.equal(cleanTitle("<b>bold</b> & <img src=x>"), "<b>bold</b> & <img src=x>");
  });
});

test("normalizeTitle: a title someone sends (writing)", async (t) => {
  await t.test("absent or null means no title", () => {
    assert.equal(normalizeTitle(undefined), "");
    assert.equal(normalizeTitle(null), "");
  });

  await t.test("a blank title means no title", () => {
    assert.equal(normalizeTitle(""), "");
    assert.equal(normalizeTitle("  \n\t "), "");
  });

  await t.test("is tidied the same way as when read", () => {
    assert.equal(normalizeTitle("  spaced   out\n title \u202e"), "spaced out title");
  });

  await t.test("accepts exactly 200 characters, and refuses 201 instead of cutting it", () => {
    assert.equal(normalizeTitle("y".repeat(200)), "y".repeat(200));
    assert.throws(() => normalizeTitle("y".repeat(201)), /title is too long \(max 200 characters\)/);
  });

  await t.test("measures the length after tidying, so padding does not count against it", () => {
    assert.equal(normalizeTitle("   " + "z".repeat(200) + "   \n"), "z".repeat(200));
  });

  await t.test("refuses anything that is not text", () => {
    for (const bad of [12345, true, {}, [], ["a"]]) assert.throws(() => normalizeTitle(bad), /title must be a string/);
  });
});
