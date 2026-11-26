# Plex hook: future ideas (not implemented)

Written for an LLM or developer who may later implement these. Each idea is self-contained: what the code does
today, what is proposed, constraints to respect, and how to verify. Nothing here is a commitment. This file concerns
only this hook; site-wide ideas are in the project's own `FUTURE_IDEAS.md`, and findings are in `SECURITY_REVIEW.md`
in this folder.

---

## Idea: `media.stop` (and optionally `media.pause`) handling

### Why it is being considered

With this hook, a thumbnail is shown for the remaining runtime of whatever is playing. Today:

- Stopping an episode early does not clear the thumbnail (the Plex `media.stop` event is ignored).
- Starting a different episode while one is showing is shown at once (a new play is the newest unexpired record), but
  an already-open page only notices at the next check; the site-wide polling idea would fix that.

### Current behaviour (accurate as of this document)

`plex.js` in this folder accepts only `media.play` and `media.resume` (`PLAY_EVENTS` is the allow-list) and always
answers 200 for ignored events. Each accepted play stores the thumbnail (`plex_thumbs`) and writes a record
`{url: "/thumb/<32 hex>", expiry, title, source: "plex", createdAt}`. The page shows the newest record that has not
expired, so an older, longer-lived record resurfaces when the play's record expires.

### Proposal

- `media.stop`: **expire the record that play created**, i.e. `updateOne({_id: <that record>}, {$set: {expiry: new Date()}})`.
  Do NOT insert an already-expired "clearing" record: because the page shows the newest *unexpired* record, an
  expired tombstone would hide nothing and an older live record would keep showing. Expiring this hook's record itself
  is the correct clear: the page then falls back to the next newest unexpired record (for example an image the owner
  pushed earlier) or the bits lines. Find the record by storing `Metadata.ratingKey`, `Player.uuid` and the thumbnail id
  on every record this hook writes (today only `source: "plex"` and `title` are stored). Add `media.stop` to the
  accepted events and give it its own branch in the webhook handler; it needs no thumbnail.
- **Ordering hazard:** Plex webhooks can arrive late, out of order or be retried. Because the stop targets the record
  created for that exact play (match `source: "plex"`, `ratingKey` and `Player.uuid`, newest unexpired match), a
  delayed `media.stop` for episode A cannot touch episode B's record. If no matching unexpired record exists, do
  nothing and answer 200.
- `media.pause`: choices are (a) ignore, as now; (b) shorten that play's record to a grace period (for example a
  `PLEX_PAUSE_GRACE=15m` setting) with `$set: {expiry: now + grace}`; `media.resume` then writes a new record using
  `duration - viewOffset`. Option (a) is simplest.
- Several players at once (`Player.uuid` differs): each play has its own record, the newest unexpired one is shown,
  and stopping one falls back to the other. Document this in the README.
- Any new setting goes in this folder's `.env.example` and README, nowhere else.

### Constraints to respect

- Keep the fail-safe: any error or expired/missing record must end at the normal bits-lines logo.
- Do not make the server fetch, proxy or process remote images (owner decision in the site's `SECURITY_REVIEW.md`).
  Thumbnails are *uploaded to* the server and are the only stored images.
- Do not log secrets. The one deliberate exception is the webhook URL: the owner wants it printed at startup and by the
  `show` command (both in `plex.js`); never print it anywhere else (request logs, error messages).
- Keep one shared URL rule (`lib/record.js` `normalizeUrl`) for records.
- Stay compatible with the strict CSP proposed in the site's `SECURITY_REVIEW.md` F3: thumbnails are same-origin
  (`/thumb/<id>`), so they already fit.
- Express 4: wrap async handlers with `ctx.util.safe(...)`.
- Keep everything about this hook inside this folder (code, settings, docs, tests); `test/hook-folders.test.js` fails
  if another file mentions it.

### How to verify

- **Plex:** a multipart POST with a `payload` field (JSON) and a file part `thumb` (`thumb.jpg`, `image/jpeg`)
  reproduces what Plex sends (see `_testkit.js`: `plexClient().postPlex`, `playPayload`); the real payload fields used are
  `event`, `owner`, `Account.title`, `Player.uuid`, `Metadata.duration`, `Metadata.viewOffset`, `Metadata.ratingKey`,
  `Metadata.title`, `Metadata.grandparentTitle`.
- **Tests to add** in this folder: a stop expires only the matching play's record; a late stop for an older episode
  leaves the newer thumbnail alone; a stop with no matching record answers 200 and changes nothing; two players at once.
- **Acceptance (together with site-wide polling):** stopping an episode returns the bits lines within about 30 s on an
  already-open page.

### Risks and trade-offs

- Without the ordering guard, stop events can clear the wrong thing.
- Storing more identifiers per record (`ratingKey`, `Player.uuid`) widens what the database holds about viewing habits;
  keep them out of `GET /api/logo` responses.

### Status

Deferred. This idea can be built without site-wide polling (a stop would then take effect on the next page load or at
the old expiry), but it is much more useful together with it.
