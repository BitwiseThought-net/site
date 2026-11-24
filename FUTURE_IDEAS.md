# Future ideas (not implemented)

Written for an LLM or developer who may later implement these. Each idea is self-contained: what the
code does today, what is proposed, constraints to respect, and how to verify. Nothing here is a
commitment; the owner explicitly chose **not** to build idea 1 for now ("no polling").

Related document: `SECURITY_REVIEW.md` (read section 2, "Threat model and owner decisions", before changing anything here).
Note: that review describes records as written only by the owner via the CLI scripts. Since then two network write
paths were added (the token-protected `POST <API_ENDPOINT>` and the auto-generated secret-path Plex webhook); re-check the threat
model if you extend either.

---

## Idea 1: Live updates while the page is open (polling), plus Plex stop/pause handling

### Why it is being considered

The page is meant to show "what's on my mind". With the Plex webhook (the auto-generated secret path, see `endpoints/hooks/plex/plex.js`), a
thumbnail is shown for the remaining runtime of whatever is playing. Today the page only notices a
change at certain moments, so:

- Stopping an episode early does not clear the thumbnail (the Plex `media.stop` event is ignored).
- Starting a different episode while one is showing is not reflected until the first one's expiry.
- A record added while the plain bits-lines logo is showing is not seen until the page is reloaded.

### Current behaviour (accurate as of this document)

`public/index.html`, inline `<script>` (names below are the real identifiers; if `SECURITY_REVIEW.md` F3 has been
implemented, the same code lives in `public/app.js`):

- `refresh()` fetches `GET /api/logo` (`cache: "no-store"`). A `run` counter makes stale responses
  harmless. On `{active:false}` it calls `showDefault()`; on `{active:true,url,expiry}` it loads the
  image into `#thought-img` (decode before swapping), sets `shown = {url, expiryMs}` and calls
  `scheduleRefresh(expiryMs)`.
- `scheduleRefresh()` sets one `setTimeout` for just after the expiry (server clock via the `Date`
  response header, `skewMs`; +250 ms plus up to 1 s jitter; `lateChecks` back-off up to 60 s if the
  server still says "active" after its own expiry; hard cap `MAX_WAIT_MS` = 1 hour).
- Re-checks also happen on page load, on `visibilitychange` (only if the shown image has expired),
  and on `pageshow` with `persisted`.
- **When the default logo is showing, nothing is scheduled: no polling at all.**

Server (`endpoints/logo.js`, loaded by `server.js` through `lib/endpoints.js`): `GET /api/logo` runs one query per
request (`expiry > now`, plus string-typed expiries checked in code, sorted by `_id` descending; index on `expiry`) and
answers `Cache-Control: no-store`. **The record shown is the newest record that has not expired**: expired and
unusable (bad URL) records are skipped, so an older, longer-lived record resurfaces when a newer one expires, and the
default logo appears only when every record has expired. Records are `{url, expiry, ...}`
where `url` is an http(s) URL or a site path such as `/thumb/<32 hex>`. The Plex handler ignores every
event except `media.play` and `media.resume` and always answers 200 for ignored events.

### Proposal

#### A. Client polling (the main change)

Make the existing timer loop wake up at most every `POLL_MS` (suggest 30 000) instead of only at
expiry, and keep it running while the default logo is showing.

Minimal shape of the change in `public/index.html`:

1. Add `const POLL_MS = 30 * 1000;` next to `MAX_WAIT_MS` (it replaces the 1-hour cap as the maximum
   wait).
2. In `scheduleRefresh(expiryMs)`: compute `wait` as today, then `Math.min(wait, POLL_MS + jitter)`.
3. When the result is `{active:false}`, instead of just `showDefault()`, also schedule the next poll:
   `timer = setTimeout(refresh, POLL_MS + Math.random() * 5000)`. (Today `showDefault()` ends the
   loop.)
4. On fetch failure keep the existing behaviour (keep a still-valid image, else default) but also
   re-schedule a poll with back-off (e.g. 30 s, 60 s, 120 s ... capped at 5 min) so a brief outage
   does not stop updates for good.
5. Pause polling while the tab is hidden: in the existing `visibilitychange` handler, clear the timer
   when `document.visibilityState === "hidden"` and call `refresh()` when it becomes visible again
   (not only when the shown image has expired, as now).
6. Because `refresh()` only reloads the image when `data.url !== shown.url`, polling an unchanged
   record costs one tiny JSON request and no image download. Keep that property.

Cost model: N open tabs x 2 requests/minute. Each request is one indexed single-document read.

#### B. Server-side cache for `/api/logo` (needed if polling is added)

Add a short in-memory cache (1 to 2 seconds) of the latest-record lookup in `endpoints/logo.js`, with in-flight
de-duplication, so many tabs polling do not each hit MongoDB. Keep `Cache-Control: no-store` on the
response. Always evaluate expiry per request against the current time (cache the document, not the
`active` verdict). Invalidate the cache inside the two write paths (`endpoints/records.js`,
`endpoints/hooks/plex/plex.js`, and any record expiry update) so new records appear immediately. Endpoint files are isolated from each other, so
share the cache through a small module in `lib/` (or a hook on `ctx`) rather than by requiring one endpoint from another.

#### C. Plex `media.stop` (and optionally `media.pause`)

- `media.stop`: **expire the record that play created**, i.e. `updateOne({_id: <that record>}, {$set: {expiry:
  new Date()}})`. Do NOT insert an already-expired "clearing" record: because the page shows the newest
  *unexpired* record, an expired tombstone would hide nothing and an older live record would keep showing.
  Expiring the Plex record itself is the correct clear: the page then falls back to the next newest unexpired
  record (for example an image the owner pushed earlier) or the bits lines. Find the record by storing
  `Metadata.ratingKey`, `Player.uuid` and the thumbnail id on every Plex-originated record when it is created
  (today only `source: "plex"` and `title` are stored). Add `media.stop` to the accepted events in
  `endpoints/hooks/plex/plex.js` (`PLAY_EVENTS` is the allow-list) and give it its own branch in that file's webhook
  handler; it needs no thumbnail.
- **Ordering hazard:** Plex webhooks can arrive late, out of order or be retried. Because the stop targets the
  record created for that exact play (match `source: "plex"`, `ratingKey` and `Player.uuid`, newest unexpired
  match), a delayed `media.stop` for episode A cannot touch episode B's record. If no matching unexpired record
  exists, do nothing and answer 200.
- `media.pause`: choices are (a) ignore, as now; (b) shorten that play's record to a grace period (e.g.
  `PLEX_PAUSE_GRACE=15m`) with `$set: {expiry: now + grace}`; `media.resume` then writes a new record using
  `duration - viewOffset`. Option (a) is simplest.
- Several players at once (`Player.uuid` differs): each play has its own record, the newest unexpired one is shown,
  and stopping one falls back to the other. Document this.

### Constraints to respect

- Keep the fail-safe: any error or expired/missing record must end at the normal bits-lines logo.
- Do not make the server fetch, proxy or process remote images (owner decision in `SECURITY_REVIEW.md`).
  Plex thumbnails are *uploaded to* the server and are the only stored images.
- Do not log secrets. The one deliberate exception is the Plex webhook URL: the owner wants it printed at startup and
  by `npm run plex-url` (both live in `endpoints/hooks/plex/plex.js`); never print it anywhere else (request logs,
  error messages).
- Keep one shared URL rule (`lib/record.js` `normalizeUrl`) for the API, `seed.js`, the Plex handler
  and the page's read path.
- Stay compatible with the strict CSP proposed in `SECURITY_REVIEW.md` F3 (`script-src 'self'`, `connect-src 'self'`,
  `img-src 'self' https:`): no inline handlers, no third-party scripts, no cross-origin requests. Plex thumbnails are
  same-origin (`/thumb/<id>`), so they already fit.
- Express 4: wrap async handlers with the existing `ctx.util.safe(...)` helper so thrown errors become a JSON
  500 instead of crashing the process.

### Alternatives considered

- **Server-Sent Events** (`GET /api/logo/stream`): near-instant updates and no polling, but long-lived
  connections need reverse-proxy buffering disabled and idle-timeout tuning, and add per-connection
  memory. Prefer polling unless instant updates matter.
- **Full `location.reload()` at expiry or on an interval**: simpler but flashes and re-downloads
  assets. The in-place `refresh()` already avoids this.

### How to verify (what worked when the current behaviour was built)

- **Logic tests without a browser:** run the page's `<script>` in Node `vm` with a fake DOM, a fake
  clock (override `Date`, `setTimeout`, `clearTimeout`) and a scripted `fetch`. Cover: stale responses
  ignored; polling stops while hidden and resumes on visible; no image re-download when the URL is
  unchanged; back-off on errors; no request storm when the server's answer contradicts its own clock.
- **Real browser:** `npm i @sparticuz/chromium puppeteer-core` provides a headless Chromium that runs
  in a plain Linux container. Run the real `server.js` (it loads everything in `endpoints/`) with the `mongodb` module stubbed by an
  in-memory store (patch `Module._load`), post records (or a multipart Plex webhook) with real timers,
  and assert on `#thought`, `#bits` and `#thought-img` plus a marker set on `window` to prove no page
  reload happened.
- **Plex:** a multipart POST with a `payload` field (JSON) and a file part `thumb` (`thumb.jpg`,
  `image/jpeg`) reproduces what Plex sends; the real payload fields used are `event`, `owner`,
  `Account.title`, `Player.uuid`, `Metadata.duration`, `Metadata.viewOffset`, `Metadata.ratingKey`,
  `Metadata.title`, `Metadata.grandparentTitle`.
- **Acceptance:** with polling on, starting an episode makes the thumbnail appear within ~30 s on an
  already-open page; stopping it returns the bits lines within ~30 s; a late `media.stop` for an older
  episode leaves the newer thumbnail alone; 100 idle tabs produce about 200 requests/minute and at
  most about 60 MongoDB reads/minute thanks to the cache.

### Risks and trade-offs

- Constant background traffic from every open tab (small, but non-zero), and more load if the site is
  ever public and popular. The server cache and visibility pause are the mitigations.
- Slightly higher complexity in the page script (more timers); keep the `run` counter discipline so a
  slow response can never overwrite a newer one.
- Without the ordering guard in C, stop events can clear the wrong thing.

### Status

Deferred by the owner. Idea C can be built without A (a stop would then take effect on the next page
load or at the old expiry), but it is much more useful together with A.
