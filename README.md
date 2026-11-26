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
| `endpoints/hooks/<name>/` | one folder per hook (a webhook or other integration): its code (`<name>.js`), `README.md`, `.env.example` for its settings, and its tests. Whatever folders are there are loaded; see "Hooks" below |

**Add** an endpoint: drop a `*.js` file into `endpoints/` (subfolders are fine). A hook gets a folder of its own under
`endpoints/hooks/`, named after it (`endpoints/hooks/<name>/<name>.js`), with its tests in a `test/` folder inside it and a README beside
it; tests (`*.test.js` and anything in a `test/` folder), test helpers and docs are never loaded as endpoints and are kept out of the Docker image.
**Remove** it: delete the file (or, for a hook, its whole folder). **Disable** it: rename it so it no longer ends in
`.js`, for example `example.js` to `example.js.disabled` (any other ending such as `.bak` or `.txt` also works, and
`.disabled` files are listed at startup so you can see them). Rename it back to enable it again. Names starting with
`_` or `.` are ignored, so `_helpers.js` can hold shared code, and renaming a folder to `_<name>` switches off
everything in it. Files load in alphabetical order (prefix `10-`, `20-` to control it).

The startup log lists what was found:

    Endpoints (endpoints/):
      loaded   hooks/<name>/<name>.js (2 routes)
      loaded   logo.js (1 route)
      loaded   records.js (1 route)

A file that fails to load, throws while registering, or claims a route another file already serves is reported
(`failed ... - reason`) and skipped; the site and the other endpoints keep running. A file can also switch itself
off from `.env` (each hook documents its own switch). With Docker the folder is copied into the image, so
adding, removing or renaming a file needs `docker compose up -d --build` (or bind-mount `./endpoints` into `/app/endpoints`
and `docker compose restart bitwisethought-net`). See `endpoints/README.md` for how to write an endpoint file.

## Record format, and which record the page shows
    { "url": "https://example.com/bits.png", "expiry": ISODate("2026-12-01T00:00:00Z") }

`expiry` may be a BSON Date or an ISO-8601 string. Test with:
    node seed.js https://example.com/bits.png 24h

**The page shows the newest record that has not expired.** Expired records are skipped, so records stack up like
layers: push an image with a 24 hour expiry, then push another with a 30 minute expiry, and the page shows the second;
when its record expires the first image shows again (it is still unexpired), and only when every record
has expired do you get the normal bits-lines logo. A newer record always takes priority over an older one while it
is live, whether it expires sooner or later. Records whose URL fails validation are skipped as well, never allowed
to hide an older good one. (If you want to cancel an image early, set that record's `expiry` to a past date.)

**Hover label.** Moving the mouse over the visible brain shows the record's `title` in a small label. The default
bits-lines logo never has one, and neither does a record without a title. A hook that writes records can set a title;
records added through the API or `add-record.sh` do not carry a title at the moment, so they show no label. Only the visible brain counts: not the head, the circle, or the part of the brain tucked under the head.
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
| `API_ENDPOINT`   | `/api/records`  | path of the POST endpoint. Letters, digits and `. _ ~ - /` only; may not be `/`. An invalid value stops the server at startup with a clear message. |
| `API_TOKEN`      | *(empty)*       | secret bearer token, at least 32 characters (`openssl rand -hex 32`). The endpoint is disabled (503) until it is set. |
| `DEFAULT_EXPIRY` | `24h`           | expiry used when a request has none: `30s`, `5m`, `2h`, `1h30m` |
| `PUBLIC_URL`     | *(unset)*       | your site's address, e.g. `https://bitwisethought.net`; hooks use it to print complete URLs |
| `TRUST_PROXY`    | *(unset)*       | number of reverse proxies in front of the app (e.g. `1`), so rate limiting sees real client IPs |
| `APP_PORT`       | `8181`          | host port (read by docker compose) |

Each hook reads its own settings too. They are listed in the hook's folder (`endpoints/hooks/<name>/.env.example`, explained in its `README.md`); copy the lines you want into this `.env`.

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

## Hooks: `endpoints/hooks/<name>/`
A hook is a self-contained folder: its code, a `README.md` (what it does, how to set it up, its security notes), a
`.env.example` (its settings), its tests, and optionally its own `SECURITY_REVIEW.md` and `FUTURE_IDEAS.md`. **Read the
`README.md` in a hook's folder for everything about it.** Nothing outside the folder refers to it:

- **See what is installed:** `ls endpoints/hooks/`, or the startup log (`Endpoints (endpoints/):`).
- **Remove a hook:** delete its folder. The site, the other endpoints and the rest of the tests keep working.
- **Add a hook:** drop its folder into `endpoints/hooks/`, copy any settings you want from its `.env.example` into
  `.env`, and rebuild (`docker compose up -d --build`). No other file changes.
- **Write a hook:** see `endpoints/README.md`.

`test/hook-folders.test.js` checks all three promises on every test run: it removes each hook folder from a copy of
the project and runs the other tests, it drops a new hook folder into a copy and checks the site serves it, and it
checks that no file outside a hook's folder mentions the hook by name.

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
    npm test                # runs everything with Node's built-in test runner (under a minute: a few tests run the suite on temporary copies of the project)
    npm run coverage        # same, plus a coverage table and an HTML report in coverage/index.html

No database or network is needed: the tests run the real `server.js`, `seed.js`, `lib/` and `endpoints/` against
a small in-memory stand-in for MongoDB (`testlib/memory-mongo.js`). Run one file with
`node --test test/server.test.js` (or one hook's tests: `node --test endpoints/hooks/<name>/test/*.test.js`). Needs Node 20.19 or newer for the coverage tool (c8).

- `test/record.test.js`, `http.test.js`: the URL, expiry and HTTP helper rules.
- `test/endpoints-loader.test.js`: how `lib/endpoints.js` finds, disables, isolates and reports endpoint files.
- `test/server*.test.js`: the page, `GET /api/logo` and the records API, started with different settings (API off,
  no proxy, behind a proxy, index failure).
- `test/config.test.js`, `test/cli.test.js`: startup checks, the command-line helpers and the `package.json` scripts.
- `test/hook-folders.test.js`: the hook promises above (removing one, adding one, no outside mentions).
- `endpoints/hooks/<name>/test/*.test.js`: everything about one hook, in a `test/` folder inside the hook's own folder. They
  run with the rest through `npm test`.
- `test/repo-hygiene.test.js`: no secrets in the repository, what the Docker image copies, `docker-compose.yml`
  and the GitHub workflows.
- Tests for findings in `SECURITY_REVIEW.md` that are not fixed yet are skipped by default.
  `RUN_PENDING=1 npm test` runs them (they fail until the finding is fixed); once fixed, remove
  `pending(...)` from the test so it always runs.

When you add a hook, give it a folder with its tests in a `test/` folder inside it (`test/repo-hygiene.test.js` checks that
every hook folder has its endpoint, tests and README); `testlib/start-server.js` starts the whole server with whatever
settings a test needs, and a hook can wrap it in its own `_testkit.js` for helpers specific to it.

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
