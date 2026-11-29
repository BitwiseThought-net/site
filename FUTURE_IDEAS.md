# Future ideas (not implemented)

Written for an LLM or developer who may later implement these. Each idea is self-contained: what the
code does today, what is proposed, constraints to respect, and how to verify. Nothing here is a
commitment; the owner explicitly chose **not** to build idea 1 for now ("no polling").

Related document: `SECURITY_REVIEW.md` (read section 2, "Threat model and owner decisions", before changing anything here).
Note: that review describes records as written only by the owner via the CLI scripts. Since then two network write
paths were added (the token-protected `POST <API_ENDPOINT>` and the hooks under `endpoints/hooks/`, each with its own
folder and its own notes); re-check the threat model if you extend either.

---

## Idea 1: Live updates while the page is open (polling)

### Why it is being considered

The page is meant to show "what's on my mind". Records can arrive from the API, the command line and the hooks. Today
the page only notices a change at certain moments, so:

- A newer record added while another is showing is not reflected until the first one's expiry.
- A record added while the plain bits-lines logo is showing is not seen until the page is reloaded.
- A record that is expired early (a hook may do that when something stops) is not noticed until its old expiry.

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
where `url` is an http(s) URL or a site path such as `/media/abc.png`.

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
`active` verdict). Invalidate the cache inside every path that writes or expires a record (`endpoints/mind.js`, `endpoints/background.js` and any hook that
writes records; the page's answer now comes from two tables, so cache each table's newest usable record) so new records appear immediately. Endpoint files are isolated from each other, so share the cache
through a small module in `lib/` (or a function on `ctx`) rather than by requiring one endpoint from another, and
make that function part of what `endpoints/README.md` tells hook authors.

### Constraints to respect

- Keep the fail-safe: any error or expired/missing record must end at the normal bits-lines logo.
- Do not make the server fetch, proxy or process remote images (owner decision in `SECURITY_REVIEW.md`).
  Hooks may store images that are *uploaded to* the server; that is their own business.
- Do not log secrets. A hook may print its own secret URL where its README says so (the owner asked for that); never
  print one anywhere else (request logs, error messages).
- Keep one shared URL rule (`lib/record.js` `normalizeUrl`) for the API, `seed.js`, every hook that writes records
  and the page's read path.
- Nothing here may name a hook: hook-specific ideas live in that hook's own folder.
- Stay compatible with the strict CSP proposed in `SECURITY_REVIEW.md` F3 (`script-src 'self'`, `connect-src 'self'`,
  `img-src 'self' https:`): no inline handlers, no third-party scripts, no cross-origin requests.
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
  in-memory store (patch `Module._load`), post records with real timers,
  and assert on `#thought`, `#bits` and `#thought-img` plus a marker set on `window` to prove no page
  reload happened.
- **Acceptance:** with polling on, adding a record makes its image appear within ~30 s on an already-open page;
  expiring it early returns the bits lines within ~30 s; 100 idle tabs produce about 200 requests/minute and at most
  about 60 MongoDB reads/minute thanks to the cache.

### Risks and trade-offs

- Constant background traffic from every open tab (small, but non-zero), and more load if the site is
  ever public and popular. The server cache and visibility pause are the mitigations.
- Slightly higher complexity in the page script (more timers); keep the `run` counter discipline so a
  slow response can never overwrite a newer one.

### Status

Deferred by the owner. Hook-specific ideas that become more useful with polling are kept in the hooks' own
`FUTURE_IDEAS.md` files.
