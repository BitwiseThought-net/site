"use strict";
// Shared by the REST API (server.js) and the command-line scripts (seed.js).

const UNITS = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i;

// "30s", "5m", "2h", "1h30m15s" -> milliseconds (0 for e.g. "0s"); null if not a duration.
// allowBareHours: treat a plain number such as "24" as hours (CLI only; the API requires units).
function parseDuration(text, { allowBareHours = false } = {}) {
  const t = String(text).trim();
  if (allowBareHours && /^\d+(\.\d+)?$/.test(t)) return Number(t) * 3600000;
  const m = t !== "" && UNITS.exec(t);
  if (!m) return null;
  return (Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0)) * 1000;
}

// A duration from `now`, or an ISO-8601 datetime. Returns a Date; throws Error with a clear message.
// requireTimezone: a datetime must end in Z or an offset like +02:00 (the API insists on this).
function parseExpiry(input, now = Date.now(), { allowBareHours = false, requireTimezone = false } = {}) {
  const text = String(input).trim();
  const hint = `try 30s, 5m, 2h, 1h30m or 2026-12-01T18:30:00Z`;

  const ms = parseDuration(text, { allowBareHours });
  if (ms !== null) {
    if (ms <= 0) throw new Error("duration must be greater than zero");
    const when = new Date(now + ms);
    if (isNaN(when)) throw new Error("duration is too large");
    return when;
  }

  if (!/^\d{4}-\d{2}-\d{2}/.test(text)) throw new Error(`could not understand expiry "${input}" (${hint})`);
  if (requireTimezone && !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)) {
    throw new Error(`datetime must include a timezone, e.g. 2026-12-01T18:30:00Z or 2026-12-01T18:30:00-08:00`);
  }
  const when = new Date(text);
  if (isNaN(when)) throw new Error(`could not understand expiry "${input}" (${hint})`);
  return when;
}

// An absolute http(s) URL or a site path such as /test/teapot.png. Returns the trimmed string.
function normalizeUrl(input) {
  if (input === undefined || input === null) throw new Error("url is required");
  if (typeof input !== "string") throw new Error("url must be a string");
  const s = input.trim();
  if (!s) throw new Error("url is required");
  if (s.length > 2048) throw new Error("url is too long (max 2048 characters)");
  if (/[\u0000-\u001f\u007f\s\\]/.test(s)) throw new Error("url must not contain spaces, control characters or backslashes");
  if (s.startsWith("//")) throw new Error("protocol-relative URLs are not allowed");
  if (s.startsWith("/")) return s;
  let u;
  try {
    u = new URL(s);
  } catch {
    throw new Error("url must be an absolute http(s) URL or a site path like /test/teapot.png");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("url must use http or https");
  if (u.username || u.password) throw new Error("url must not contain credentials");
  return s;
}

module.exports = { parseDuration, parseExpiry, normalizeUrl };
