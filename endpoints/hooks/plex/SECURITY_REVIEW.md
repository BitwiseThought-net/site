# SECURITY_REVIEW.md: Plex hook

Security findings that concern **only this hook** (`plex.js` and its tests, in this folder). Findings about the site as a
whole, including the ones that touch this hook indirectly, are in the project's own `SECURITY_REVIEW.md`; finding numbers
are shared between the two files (F9, F10, F11 part 2, F14, F16, F18 appear here; the rest there). This file moves with
the folder: delete the folder and these findings go with it.

> **Keep this file out of a public repository until the open findings are fixed.** It describes unfixed weaknesses in
> enough detail to exploit them.

Reviewed 2026-11-18 against commit `3e691b1` (static review of `plex.js`, the 10 test files in its `test/` folder, and 280+
tests run against the real server code with MongoDB replaced by an in-memory stand-in).

## Summary

| ID | Severity | Status | Title |
|----|----------|--------|-------|
| F9 | medium if the webhook URL leaks | open | Webhook uploads can fill the server's disk |
| F10 | low (accepted by owner) | open | The webhook secret appears in logs and in plaintext in MongoDB |
| F11 part 2 | low | open | The webhook cap counts ignored events, so they can starve real plays |
| F18 | low | open | A broken percent-encoding in `/thumb/<id>` gives a 500 and a log line |
| F14 | info | open | Uploaded image checks are shallow (magic bytes only) |
| F16 | info (by design) | open | The public page reveals what is playing, with its title |

No critical issue was found in this hook. What it does and how it is configured is in `README.md` next to this file.

## Owner decisions that apply here (do not "fix")

- The webhook URL is printed in the container log at startup and by the `show` command (F10 describes the residual risk).
- Thumbnails are uploaded to the server and stored in MongoDB; the server never fetches an image from a URL it was given.

## Findings

### F9 (medium if the Plex URL leaks, open): webhook uploads can fill the server's disk

- Location: `plex.js`: `fileSize: 2 MB`, global cap 30 requests per minute, thumbnails kept 7 days (`THUMB_TTL_SECONDS`).
- Problem: anyone who learns the webhook URL (F10 below; and F17 in the site-wide review, a database console that can read the stored secret) can store up to 30 images of 2 MB per minute, about 86 GB per day, and nothing is deleted until each image is 7 days old. A full disk would take down MongoDB and the rest of the host. The attacker controls everything the handler checks (`event: "media.play"`, `owner: true`, a JPEG or PNG header).
- Fix (combine): lower `fileSize` to what real posters need (usually well under 1 MB); shorten the thumbnail TTL (for example 1 day) and cap the stored count by deleting the oldest beyond a limit:

```js
const KEEP = 50;
const old = await thumbs().find({}, { projection: { _id: 1 } }).sort({ createdAt: -1 }).skip(KEEP).toArray();
if (old.length) await thumbs().deleteMany({ _id: { $in: old.map((d) => d._id) } });
```

  lower the accepted-write budget (see F11 part 2 below) to about 10 per minute; add a TTL on the records themselves (`createdAt`, for example 30 days; use `createdAt`, not `expiry`, and note that a very old record with a far-future expiry would also go). Optionally monitor free disk space on the Mongo volume.
- Verify: posting 100 valid events in a minute leaves at most `KEEP` thumbnails and no more than the new budget is accepted.

### F10 (low, accepted by owner): the Plex webhook secret appears in logs and in plaintext in MongoDB

- Location: `plex.js` (prints `Plex webhook URL (keep it secret): ...` at every start), reverse-proxy access logs (the path is part of the URL), MongoDB collection `settings`.
- Improved: the endpoint loader's own startup summary and its conflict messages never print the secret (hex runs of 16 or more characters are replaced). Test: "prints the secret webhook path only in the one line the owner asked for" (`test/startup.test.js`).
- Residual risk: anywhere the container or proxy log is copied (log shippers, support bundles, pasted bug reports) now contains a write credential, and a database reader (site-wide F4 and F17) can read it. Impact of a leak is limited to adding images to the page and F9, not code execution.
- Options that keep the owner's behaviour: keep logs private and on the host; have the proxy mask or not log the `/hooks/plex/` path; print the full URL only when it is first created and otherwise hint at the `show` command (`node endpoints/hooks/plex/plex.js show`); rotate periodically with the `rotate` command. Never paste log output containing `/hooks/plex/<hex>` into issues or the repo.

### F11 part 2 (low, open): the webhook cap counts every request, including ignored events

- Location: `plex.js`, `overBudget()`. (Part 1 of F11, the wrong-token throttle on the records API, is in the site-wide review.)
- Problem: `overBudget()` runs before the body is read, so pause, stop, scrobble, rating and `library.new` events all use the
  30-per-minute budget. A bulk library import can send many `library.new` events and starve real play events (tested: after
  a burst of ignored events, a genuine play is refused with 429).
- Fix: two budgets, a generous one before parsing (for example 120 per minute) and a strict one only for events that write
  (for example 10 per minute, applied after the event and account checks). The lower write budget also helps F9.
- Tests: `test/starvation.test.js` (skipped, `pending("F11")`); `test/budget.test.js` covers the cap itself and passes.

### F18 (low, open): a broken percent-encoding in `/thumb/<id>` gives a 500 and a log line

- Location: this hook's route `GET /thumb/:id`; the cause and the fix are in the site's `server.js` (its last-resort error
  handler), described in the site-wide review under F18.
- Problem: `GET /thumb/%E0%A4%A` makes Express fail to decode the route parameter before the handler runs, and the generic
  handler answers `500 {"error":"Internal error"}` and logs `Unhandled error: Failed to decode param '...'`. Nothing internal
  leaks, but a client mistake is reported as a server error, and anyone can fill the log with such lines.
- Tests: `test/webhook.test.js` "answers a broken percent-encoding in a route with a generic JSON error, never internal
  details" passes today; "treats a broken percent-encoding as a bad request, not a server error" is skipped (`pending("F18")`).

### F14 (informational, open): uploaded image checks are shallow

- Location: `plex.js` `sniffImage()` checks only the first bytes (3 for JPEG, 8 for PNG, at least 12 bytes in total).
- Observation: a file that starts with JPEG magic but is not a valid image is accepted but served as `image/jpeg` with `nosniff`, so it cannot run as script (tested, including a `<script>` payload). The remaining risk is a decompression bomb: a small PNG that declares huge dimensions can freeze a visitor's browser tab. The server never decodes images. It needs the webhook secret.
- Fix (optional): read dimensions from the header and reject large images (PNG width and height are big-endian 32-bit values at byte offsets 16 and 20; for JPEG walk the markers to the first `SOF0`/`SOF2`). A limit of 4096 by 4096 is plenty. Do not add an image-decoding library on the server for this.

### F16 (informational, by design, extended): the public page reveals what is playing, with its title

- With the Plex webhook enabled the home page shows the thumbnail of what you are currently watching to every visitor, and `/thumb/<id>` is public (the id is unguessable but is handed to the page). **New since review 2:** the site's `GET /api/logo` now also returns the record's `title` ("Show - Episode"), and the page shows it as a hover label. The server turns control and text-direction characters into spaces, collapses whitespace and caps the title at 200 characters, and the page uses `textContent`, so there is no markup injection (tested, including `<img onerror>` text). Confirm you are comfortable with strangers reading what you watch; `PLEX_ACCOUNT` limits whose plays show and `PLEX_WEBHOOK=off` disables the feature.

## Notes for an LLM making changes here

- Keep everything about this hook inside this folder: code, settings (`.env.example`), docs, tests. `test/hook-folders.test.js`
  fails if any file outside the folder mentions the hook by name, if the folder lacks `plex.js`, `README.md` or a test, or if
  removing the folder breaks the rest of the project.
- Use only `ctx` and `lib/` from the site. Do not log the secret path anywhere except the startup line and the `show` command.
- Tests for findings not fixed yet are skipped by default (`testlib/pending.js`); `RUN_PENDING=1 npm test` runs them. When you fix
  one, remove its `pending("Fnn")` so it always runs. The ones here are F11 (`test/starvation.test.js`) and F18 (`test/webhook.test.js`).
- Keep fewer than 30 requests reaching the webhook in any single test file (the cap answers 429 beyond that).
