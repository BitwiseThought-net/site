"use strict";
// Pure helpers for the Plex webhook (kept separate from server.js so they are easy to test).

const PLAY_EVENTS = new Set(["media.play", "media.resume"]);
const MIN_SHOW_MS = 10 * 1000;            // never show for less than this
const MAX_SHOW_MS = 12 * 60 * 60 * 1000;  // never show for more than this, whatever Plex reports

// Identify the image by its first bytes. The client's Content-Type and filename are never trusted.
function sniffImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  return null;
}

// Only the server owner's plays, or (if PLEX_ACCOUNT is set) that account's plays.
function accountAllowed(payload, plexAccount) {
  if (plexAccount) {
    const title = payload && payload.Account && payload.Account.title;
    return typeof title === "string" && title.trim().toLowerCase() === plexAccount.trim().toLowerCase();
  }
  return Boolean(payload) && payload.owner === true;
}

// How long to show the thumbnail: the time left in the item (duration - viewOffset), clamped to
// [10 s, 12 h]. If Plex gave no usable duration, use the fallback (DEFAULT_EXPIRY).
function showForMs(payload, fallbackMs) {
  const md = (payload && payload.Metadata) || {};
  const duration = Number(md.duration);
  if (!Number.isFinite(duration) || duration <= 0) return fallbackMs;
  const offset = Number(md.viewOffset);
  const remaining = duration - (Number.isFinite(offset) && offset > 0 ? offset : 0);
  return Math.min(Math.max(remaining, MIN_SHOW_MS), MAX_SHOW_MS);
}

// A short human label for logs and the stored record, e.g. "The Real Ghostbusters - Ghosts Я Us".
function describe(payload) {
  const md = (payload && payload.Metadata) || {};
  const parts = [md.grandparentTitle, md.title].filter((p) => typeof p === "string" && p.trim());
  return parts.join(" - ").replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 200);
}

module.exports = { PLAY_EVENTS, MIN_SHOW_MS, MAX_SHOW_MS, sniffImage, accountAllowed, showForMs, describe };
