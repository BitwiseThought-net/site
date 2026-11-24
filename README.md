# Bitwise Thought logo page

[![Tests](https://github.com/BitwiseThought-net/site/actions/workflows/tests-node.yml/badge.svg)](https://github.com/BitwiseThought-net/site/actions/workflows/tests-node.yml)
[![Coverage](https://raw.githubusercontent.com/BitwiseThought-net/site/refs/heads/main/badges/coverage-badge.svg)](https://github.com/BitwiseThought-net/site/actions/workflows/tests-node.yml)
[![Tests Passing](https://raw.githubusercontent.com/BitwiseThought-net/site/refs/heads/main/badges/tests-badge.svg)](https://github.com/BitwiseThought-net/site/actions/workflows/tests-node.yml)

## Run with Docker
    docker compose up -d --build          # http://localhost:8181  (APP_PORT=9000 to change)
    docker compose exec bitwisethought-net ./test-image.sh          # teapot replaces the bits for 15 seconds
    docker compose exec bitwisethought-net ./add-record.sh "https://example.com/pic.png" 30s   # show any image for 30s
    docker compose logs -f bitwisethought-net
    docker compose down                   # add -v to also delete the database volume

Runs the app plus a MongoDB 7 container (data kept in the `mongo-data` volume; Mongo is not
exposed to the host unless you uncomment the `ports` block). To use an external MongoDB instead,
remove the `mongo` service and `depends_on`, and set `MONGO_URI` on the app.

## Run without Docker
    npm install
    MONGO_URI="mongodb://localhost:27017" npm start      # http://localhost:8181

Env vars: MONGO_URI, MONGO_DB (bitwisethought), MONGO_COLLECTION (logo_overrides), PORT (8181), plus the
records-API settings in `.env` (API_ENDPOINT, API_TOKEN, DEFAULT_EXPIRY, TRUST_PROXY; see below).

## Endpoints: one file each, loaded automatically
`server.js` only does the generic work (settings, static files, the database connection, error handling). Every
endpoint lives in its own file under `endpoints/`, and `server.js` never names them: it hands the folder to
`lib/endpoints.js`, which loads whatever it finds.

| file | endpoint |
|------|----------|
| `endpoints/logo.js` | `GET /api/logo`, what the page should show right now |
| `endpoints/records.js` | `POST <API_ENDPOINT>`, add a record with a bearer token |
| `endpoints/hooks/plex/plex.js` | the Plex webhook, `GET /thumb/<id>`, the generated secret path and the `plex-url` / `plex-rotate` command line, all in that one file; the folder also holds its tests and a README |

**Add** an endpoint: drop a `*.js` file into `endpoints/` (subfolders are fine). A webhook gets a folder of its own under
`endpoints/hooks/`, named after it (`endpoints/hooks/plex/plex.js`), with its `*.test.js` files and a README beside it;
`*.test.js` files are never loaded as endpoints and are kept out of the Docker image.
**Remove** it: delete the file. **Disable** it: rename it so it no longer ends in `.js`, for example
`plex.js` to `plex.js.disabled` (any other ending such as `.bak` or `.txt` also works, and `.disabled` files are
listed at startup so you can see them). Rename it back to enable it again. Names starting with `_` or `.` are ignored,
so `_helpers.js` can hold shared code, and renaming a folder to `_plex` switches off everything in it. Files load in alphabetical order (prefix `10-`, `20-` to control it).

The startup log lists what was found:

    Endpoints (endpoints/):
      disabled hooks/plex/plex.js.disabled - renamed to .disabled
      loaded   logo.js (1 route)
      loaded   records.js (1 route)

A file that fails to load, throws while registering, or claims a route another file already serves is reported
(`failed ... - reason`) and skipped; the site and the other endpoints keep running. A file can also switch itself
off from `.env` (`PLEX_WEBHOOK=off` does this for Plex). With Docker the folder is copied into the image, so
adding, removing or renaming a file needs `docker compose up -d --build` (or bind-mount `./endpoints` into `/app/endpoints`
and `docker compose restart bitwisethought-net`). See `endpoints/README.md` for how to write an endpoint file.

## Record format, and which record the page shows
    { "url": "https://example.com/bits.png", "expiry": ISODate("2026-12-01T00:00:00Z") }

`expiry` may be a BSON Date or an ISO-8601 string. Test with:
    node seed.js https://example.com/bits.png 24h

**The page shows the newest record that has not expired.** Expired records are skipped, so records stack up like
layers: push an image with a 24 hour expiry, then let Plex start a show (25 minutes), and the page shows the show;
when the show's record expires the image you pushed shows again (it is still unexpired), and only when every record
has expired do you get the normal bits-lines logo. A newer record always takes priority over an older one while it
is live, whether it expires sooner or later. Records whose URL fails validation are skipped as well, never allowed
to hide an older good one. (If you want to cancel an image early, set that record's `expiry` to a past date.)

**Hover label.** Moving the mouse over the visible brain shows the record's `title` in a small label. The default
bits-lines logo never has one, and neither does a record without a title. Plex records get a title automatically
("Show - Episode"); records added through the API or `add-record.sh` do not carry a title at the moment, so they show
no label. Only the visible brain counts: not the head, the circle, or the part of the brain tucked under the head.
Touch screens have no hover, so they get no label (screen readers get the title through the logo's `aria-label`). The
server cleans titles (control and text-direction characters become spaces, 200 characters at most) and the page
shows them as plain text, never as HTML.

## How the image is shown ("what's on my mind")
Any image works, at any size or aspect ratio. The page scales it to completely cover the brain
(object-fit: cover, centred), tilts it 16 degrees clockwise like the original digit rows, and clips
it to the brain's own shape. The scaling box is the brain cutout's bounding box measured along the
tilted axes, plus a small margin, so the image's outer edge can never show inside the brain: a
short, wide image is scaled up until it covers the brain's height and the extra width is cropped,
and a tall image likewise. Whatever is cropped or overflows is hidden under the white head layer.
Transparent areas inside an image (e.g. PNG backgrounds) still show black, as they are image content.
To show the whole image instead (with possible empty bands), change `cover` to `contain` in
`public/index.html`.

## Settings in `.env`
Copy the template once, then edit it (`.env` is git-ignored and never copied into the image):

    cp .env.example .env
    docker compose up -d          # re-run after any change to .env

| variable         | default         | meaning |
|------------------|-----------------|---------|
| `API_ENDPOINT`   | `/api/records`  | path of the POST endpoint. Letters, digits and `. _ ~ - /` only; may not be `/` or `/api/logo`. An invalid value stops the server at startup with a clear message. |
| `API_TOKEN`      | *(empty)*       | secret bearer token, at least 32 characters (`openssl rand -hex 32`). The endpoint is disabled (503) until it is set. |
| `DEFAULT_EXPIRY` | `24h`           | expiry used when a request has none: `30s`, `5m`, `2h`, `1h30m` |
| `PLEX_WEBHOOK`   | `on`            | `off` disables the Plex webhook. Its secret URL needs no setup: the app generates it (see below) |
| `PUBLIC_URL`     | *(unset)*       | your site's address, e.g. `https://bitwisethought.net`, so the logged Plex URL is complete |
| `PLEX_ACCOUNT`   | *(owner only)*  | show only this Plex account's plays (case-insensitive name) |
| `TRUST_PROXY`    | *(unset)*       | number of reverse proxies in front of the app (e.g. `1`), so rate limiting sees real client IPs |
| `APP_PORT`       | `8181`          | host port (read by docker compose) |

## REST API: `POST <API_ENDPOINT>`
Adds a record from anywhere (scripts, shortcuts, other services). The page shows the newest record that has not expired (see above).

    curl -X POST http://localhost:8181/api/records \
      -H "Authorization: Bearer $API_TOKEN" \
      -H "Content-Type: application/json" \
      -d '{"url": "https://example.com/pic.png", "expiry": "30s"}'

(Use whatever path you set in `API_ENDPOINT`; any other path, including the old default, returns 404.)

| field    | required | meaning |
|----------|----------|---------|
| `url`    | yes | `http(s)` image URL, or a site path such as `/test/teapot.png` |
| `expiry` | no  | a duration from now (`30s`, `5m`, `2h`, `1h30m15s`) **or** an ISO datetime with a timezone (`2026-12-01T18:30:00Z`, `...-08:00`). Omitted = `DEFAULT_EXPIRY`. |

Unknown fields are rejected (so a typo like `expires` can't silently use the default).

**Responses:** `201` `{"id", "url", "expiry", "usedDefaultExpiry"}` | `400` invalid input (message says why) |
`401` missing/wrong token | `413` body over 4 KB | `415` not `application/json` |
`429` too many failed attempts (10 per minute per IP; `Retry-After` is sent) | `503` API disabled or database down.

**Security notes**
- The token is only accepted in the `Authorization` header (never the URL), is compared in constant time, and is never logged.
- The endpoint path is *not* a secret to rely on: the token is the protection. A non-default path just cuts scanner noise.
- **Use HTTPS.** The container speaks plain HTTP, so anyone on the network path can read the token. Put it behind a
  TLS reverse proxy and set `TRUST_PROXY=1`. On localhost this doesn't matter.
- To rotate the token, change `API_TOKEN` in `.env` and run `docker compose up -d`.
- No CORS headers are sent, so pages on other sites can't call it; use it from servers, scripts or curl.
- URLs are validated by one shared rule (`lib/record.js`) used by the API, `seed.js` and the page's read path.

## Plex "now playing" webhook
Shows the thumbnail of what you are watching in the brain, for the time left in the episode or movie.
Requires **Plex Pass** (webhooks) and the site reachable from your Plex server, ideally over HTTPS.

**Setup: there is nothing to generate or configure.**
1. `docker compose up -d --build`. On first start the app creates a random secret webhook URL, stores it in
   MongoDB (so it survives restarts and rebuilds) and prints it in the container log:

       docker compose logs bitwisethought-net | grep "Plex webhook"
       Plex webhook URL (keep it secret): https://bitwisethought.net/hooks/plex/<32 random hex characters>

   Set `PUBLIC_URL=https://bitwisethought.net` in `.env` so the logged URL is complete (otherwise it shows
   `https://<your-site>/hooks/plex/...`; just substitute your address).
2. In Plex (web app): *Settings > Webhooks > Add Webhook*, and paste that URL.

**Finding or replacing the URL later**

    docker compose exec bitwisethought-net npm run plex-url        # print the current URL (creates one if missing)
    docker compose exec bitwisethought-net npm run plex-rotate     # generate a new one, e.g. if it leaked
    docker compose restart bitwisethought-net                      # needed after a rotate; then update Plex with the new URL

(If `npm run` is unavailable, `docker compose exec bitwisethought-net node endpoints/hooks/plex/plex.js show` does the same.)
`docker compose down -v` deletes the database volume, and with it the URL; a new one is generated next start.

**What it does**
- Plex sends `multipart/form-data`: a `payload` field (JSON) and the thumbnail as a file (`thumb.jpg`).
- Only `media.play` and `media.resume` act; every other event (pause, stop, scrobble, library.new ...) is
  acknowledged with 200 and ignored. Plays by other accounts are ignored (default: owner only; or set
  `PLEX_ACCOUNT`).
- The image is checked by its content (JPEG or PNG, up to 2 MB; the filename and Content-Type are not trusted),
  stored in MongoDB (collection `plex_thumbs`, deleted automatically after 7 days) and served at
  `/thumb/<random id>`.
- A normal record `{url: "/thumb/<id>", expiry}` is then written, so the page works exactly as for any other image.
- Shown for `duration - viewOffset` (time left), at least 10 seconds and at most 12 hours. If Plex sends no
  duration, `DEFAULT_EXPIRY` is used.
- A new play takes priority over any older record while it is live. When it expires, the page falls back to the
  next newest unexpired record (for example an image you pushed with a longer expiry), or to the bits lines if there
  is none. An already-open page notices at the current image's expiry or on the next load (there is deliberately no
  polling; see `FUTURE_IDEAS.md`).
- `PLEX_WEBHOOK=off` removes the webhook and `/thumb/` routes entirely and generates nothing.

**Security notes**
- The random path is the credential (128 bits; Plex cannot send a token). Anyone who has the URL can post
  thumbnails, so keep it private and serve the site over HTTPS. It appears in the container log by design, and in
  reverse-proxy access logs, so treat those logs as sensitive. Rotate it if it leaks.
- A wrong or missing path is a plain 404, and the webhook is capped at 30 requests per minute in total as a backstop.
- The server never fetches anything from Plex or from the thumbnail's metadata paths; it only stores the uploaded file.
- `/thumb/<id>` is public (the page needs it) but unguessable (128-bit random id).

## Adding records from the command line: `add-record.sh <url> <expiry>`
Run inside the container: `docker compose exec bitwisethought-net ./add-record.sh "<image-url>" <expiry>`
- `<expiry>` is a duration from the moment you run it: `30s`, `5m`, `2h`, `1h30m`, `1h30m15s`
- or a datetime: `2026-12-01T18:30:00Z` or `2026-12-01T18:30:00-08:00` (no timezone = UTC)

Example: the page shows this image for 30 seconds, then reverts to the normal logo by itself (see "Auto-refresh at expiry" below):

    docker compose exec bitwisethought-net ./add-record.sh "https://thumb.wikimedia.org/wikipedia/commons/thumb/5/5f/Utah_teapot_simple_2.png/1920px-Utah_teapot_simple_2.png" 30s

The record is stored as `{ url, expiry }` with `expiry` as a BSON Date. The newest unexpired record is shown.
Quote the URL so the shell doesn't mangle `&` or `?`. `DRY_RUN=1` previews a record without writing it.

## Test image
`public/test/teapot.png` (a Utah teapot, unrotated) is served at
`/test/teapot.png`. Records may use a site-relative path like that as well as a full http(s) URL.
Load or reload the page to see a newly added record.

## Auto-refresh at expiry
While an image is showing, the page schedules a re-check for the moment it expires, then switches back
to whichever record is now the newest unexpired one (an older image that is still live, or a newly added record), or to the normal logo if all have expired. No full page reload, no flash.
- Timing follows the **server's** clock (from the response's `Date` header), so a visitor with a wrong
  clock still sees the change at the right moment. A small random delay (about 0.25 to 1.25 s) stops
  many open tabs from hitting the server at the same instant.
- It re-checks when a sleeping or background tab becomes visible again, and when a page is restored
  from the back/forward cache.
- A still-valid image stays up if the server can't be reached briefly; an expired one is removed.
- Very long expiries are re-checked hourly (browsers can't schedule a timer beyond ~25 days).
- A newly added record is picked up at the next load, or when the current image expires. The page does not
  poll while showing the normal logo.

## Tests

    npm ci                  # once; installs the dev tools (the Docker image does not include them)
    npm test                # runs everything with Node's built-in test runner (about 10 seconds)
    npm run coverage        # same, plus a coverage table and an HTML report in coverage/index.html

No database or network is needed: the tests run the real `server.js`, `seed.js`, `lib/` and `endpoints/` against
a small in-memory stand-in for MongoDB (`testlib/memory-mongo.js`). Run one file with
`node --test test/server.test.js` or `node --test endpoints/hooks/plex/webhook.test.js`. Needs Node 20.19 or newer for the coverage tool (c8).

- `test/record.test.js`, `http.test.js`: the URL, expiry and HTTP helper rules.
- `test/endpoints-loader.test.js`: how `lib/endpoints.js` finds, disables, isolates and reports endpoint files.
- `test/server*.test.js`: the page, `GET /api/logo` and the records API, started with different settings (API off,
  no proxy, behind a proxy, index failure).
- `test/config.test.js`, `test/cli.test.js`: startup checks, the command-line helpers and the `package.json` scripts.
- `endpoints/hooks/plex/*.test.js`: everything about the Plex hook (helpers, secret path, webhook and `/thumb`, settings,
  startup, disabled mode, request cap, command line), next to the code it tests. Each hook keeps its tests in its own folder.
- `test/repo-hygiene.test.js`: no secrets in the repository, what the Docker image copies, `docker-compose.yml`
  and the GitHub workflows.
- Tests for findings in `SECURITY_REVIEW.md` that are not fixed yet are skipped by default.
  `RUN_PENDING=1 npm test` runs them (they fail until the finding is fixed); once fixed, remove
  `pending(...)` from the test so it always runs.

When you add a hook, give it a folder with its `*.test.js` files beside it (`test/repo-hygiene.test.js` checks that
every hook folder has its endpoint, tests and README); `testlib/start-server.js` starts the whole server with whatever
settings a test needs.

GitHub Actions (`.github/workflows/tests-node.yml`) runs the tests with coverage on every pull
request and on pushes to `main`, posts the results, and updates the badges at the top of this
file by committing `badges/tests-badge.svg` and `badges/coverage-badge.svg` to the pull request branch
(`scripts/make-badges.js`). The inline script in `public/index.html` is not covered yet.

## Notes
- The browser never talks to MongoDB; /api/logo does, and checks expiry on the server clock.
- The standard logo is shown if the record is expired, missing, malformed, the DB is down,
  or the remote image fails to load.
- Layers were exported from the XCF at 1600px. "Bits1.9 Big" and "Fog" are hidden in the XCF
  and not used. "BGMask" (black outside the circle) is omitted since the page is black.
- Caching: static files are cached by browsers for a day (the HTML and `/api/logo` are never cached),
  so if you replace an image under `public/`, rename it or hard-refresh to see the change.
- MongoDB is capped at a 0.25 GB cache in `docker-compose.yml`; raise it if you store much more data.
