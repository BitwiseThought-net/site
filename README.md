[![Tests](https://github.com/BitwiseThought-net/site/actions/workflows/tests-node.yml/badge.svg)](https://github.com/BitwiseThought-net/site/actions/workflows/tests-node.yml)
[![Secret scan](https://github.com/BitwiseThought-net/site/actions/workflows/secret-scan.yml/badge.svg)](https://github.com/BitwiseThought-net/site/actions/workflows/secret-scan.yml)
[![Coverage](badges/coverage-badge.svg)](https://github.com/BitwiseThought-net/site/actions/workflows/tests-node.yml)
[![Tests Passing](badges/tests-badge.svg)](https://github.com/BitwiseThought-net/site/actions/workflows/tests-node.yml)

# [BitwiseThought.net](https://bitwisethought.net/)
<img width="1464" height="1062" alt="Screenshot 2026-12-04 022836" src="https://github.com/user-attachments/assets/b33ebc8a-2cd8-4e7a-aea2-8ab144cfd692" />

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

Env vars: MONGO_URI, MONGO_DB (bitwisethought), MONGO_COLLECTION (mind), MONGO_BACKGROUND_COLLECTION (background),
PORT (8181), plus the record-API settings in `.env` (API_ENDPOINT, API_BACKGROUND_ENDPOINT, API_TOKEN, DEFAULT_EXPIRY,
TRUST_PROXY; see below).

## Endpoints: one file each, loaded automatically
`server.js` only does the generic work (settings, static files, the database connection, error handling). Every
endpoint lives in its own file under `endpoints/`, and `server.js` never names them: it hands the folder to
`lib/endpoints.js`, which loads whatever it finds.

| file | endpoint |
|------|----------|
| `endpoints/logo.js` | `GET /api/logo`, what the page should show right now |
| `endpoints/preview.js` | `GET /preview.png`, the link-preview picture, and the page itself with its `og:image` |
| `endpoints/mind.js` | `POST <API_ENDPOINT>` (default `/api/mind`), add a record for the brain, with a bearer token |
| `endpoints/background.js` | `POST <API_BACKGROUND_ENDPOINT>` (default `/api/background`), add a record for the area behind the head, with a bearer token |
| `lib/record-api.js` | not an endpoint: the code the two record endpoints share (token check, throttle, validation) |
| `lib/rate-limit.js` | not an endpoint: `createWindowLimiter`, the rate-limiter factory behind the wrong-token throttle and the hook's request budgets |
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
      loaded   background.js (1 route)
      loaded   hooks/<name>/<name>.js (2 routes)
      loaded   logo.js (1 route)
      loaded   mind.js (1 route)

A file that fails to load, throws while registering, or claims a route another file already serves is reported
(`failed ... - reason`) and skipped; the site and the other endpoints keep running. A file can also switch itself
off from `.env` (each hook documents its own switch). With Docker the folder is copied into the image, so
adding, removing or renaming a file needs `docker compose up -d --build` (or bind-mount `./endpoints` into `/app/endpoints`
and `docker compose restart bitwisethought-net`). See `endpoints/README.md` for how to write an endpoint file.

## The picture has two layers: mind and background
Two MongoDB tables feed the page, each filling its own area. They are independent: each has its own records,
its own expiry, and its own default.

| table | fills | default (no live record) | endpoint |
|-------|-------|--------------------------|----------|
| `mind` | the brain, tilted 16 degrees like the digit rows | the bits lines | `POST /api/mind` |
| `background` | the black area inside the white border and outside the white head, **not rotated** | the plain black disc | `POST /api/background` |

Records in both tables look the same:

    { "url": "https://example.com/pic.png", "expiry": ISODate("2026-12-01T00:00:00Z"),
      "createdAt": ISODate(...), "source": "api", "title": "optional hover label" }

`url` and `expiry` are required (the API fills in `createdAt` and `source`, and `title` only when one was sent).
`expiry` may be a BSON Date or an ISO-8601 string. `node seed.js https://example.com/bits.png 24h` adds a record to
the mind table from the command line.

**For each layer the page shows the newest record in its table that has not expired.** Expired records are skipped, so
records stack up like layers: push an image with a 24 hour expiry, then push another with a 30 minute expiry, and the
page shows the second; when its record expires the first image shows again (it is still unexpired), and only when every
record in that table has expired does the layer go back to its default. A newer record always takes priority over an
older one while it is live, whether it expires sooner or later. Records whose URL fails validation are skipped as well,
never allowed to hide an older good one. (To cancel an image early, set that record's `expiry` to a past date.) The two
layers never affect each other: an expired background leaves the brain alone, and the other way round.

**Hover label.** Moving the mouse over the visible brain shows the mind record's `title`; moving it over the visible
background shows the background record's `title`. Each layer has its own title, and a layer with no title (the default
look, or a record sent without one) shows no label. Only the visible areas count: not the head, the white ring, or the
part of the brain tucked under the head. Touch screens have no hover, so they get no label (screen readers get the
titles through the logo's `aria-label`). The server cleans titles (control and text-direction characters become spaces,
200 characters at most) and the page shows them as plain text, never as HTML. A hook that writes records can set a title
too; `add-record.sh` does not.

## Linking to a moment in time: `?t=`
Add `t`, a time in milliseconds since the Unix epoch (UTC), to see the page as it was then:

    https://bitwisethought.net/?t=1798000000000

To get a value: `date +%s%3N` (Linux, now), `Date.now()` (browser console, now), or
`Date.parse("2026-12-20T18:30:00-08:00")` (a chosen moment).

Each layer shows the newest record that had been added by `t` and had not expired at `t`. The page stays on that
moment: it does not refresh. `GET /api/logo?t=...` answers the same way. A time in the future means now; a value
that is not a whole number gets `400` from the API and the default look on the page.

The answer is worked out from the records as they are stored today:

- A deleted record is gone from the past too, and an edited one shows its edited values. Cancelling an image by
  moving its `expiry` into the past also removes it from the history after that new time.
- An image is loaded from its URL now. If it has been removed, that layer shows its default look; if it has been
  replaced, the new picture shows. A hook may also delete the images it
  uploaded after a while (see its README).
- Everyone can use `t`, so every past record and its title stays visible to any visitor.

## Page title
The title is `BitwiseThought - <title of the mind record>`, or just `BitwiseThought` when nothing with a title is on the
mind. It follows `t`, and link previews use it too.

## Link previews
Facebook and other sites do not run the page's script, so the server draws the preview picture:
`GET /preview.png?t=...` shows the same records as the page does for that `t`, and the page's `og:image` tag carries
the link's `t`. Set `PUBLIC_URL` if the site is not at `https://bitwisethought.net`.

To draw it, the server downloads the record's images. It refuses private network addresses, and stops at 10 MB or
5 seconds. An image that cannot be loaded leaves that layer on its default look. Animated images show their first
frame.

## How the images are shown
**Mind ("what's on my mind").** Any image works, at any size or aspect ratio. The page scales it to completely cover
the brain (object-fit: cover, centred), tilts it 16 degrees clockwise like the original digit rows, and clips it to the
brain's own shape. The scaling box is the brain cutout's bounding box measured along the tilted axes, plus a small
margin, so the image's outer edge can never show inside the brain: a short, wide image is scaled up until it covers the
brain's height and the extra width is cropped, and a tall image likewise. Whatever is cropped or overflows is hidden
under the white head layer. Transparent areas inside an image (e.g. PNG backgrounds) show black.

**Background.** Any image works here too, and is **not rotated**. It is scaled to completely cover the black disc's
bounding square (centred, object-fit: cover, so edges may be cropped) and clipped to the disc's own shape, so it can
never spill past the white border. The white head and the white ring are drawn over it. A black layer in the brain's
shape sits between the two, so a transparent mind image shows black in the brain, never the background.

To show a whole image instead of filling its area (with possible empty bands), change `cover` to `contain` in
`public/index.html`.

## Upgrading from the old names
- The mind table was called `logo_overrides`. On startup, if `logo_overrides` exists and `mind` does not, it is renamed
  (records and index move with it, nothing is copied or lost); the log says so. If both exist, the old one is left
  untouched with a warning, and only `mind` is read. A custom `MONGO_COLLECTION` is never renamed.
- The mind endpoint was `POST /api/records`; it is now `POST /api/mind`, and `/api/records` returns 404. If your `.env`
  or scripts set `API_ENDPOINT=/api/records` or call that path, change them (or delete the `.env` line to get the
  default).
- If `docker-compose.yml` pins `MONGO_COLLECTION: logo_overrides`, change it to `mind`; the app then uses and migrates
  to the new name.

## Settings in `.env`
Copy the template once, then edit it (`.env` is git-ignored and never copied into the image):

    cp .env.example .env
    docker compose up -d          # re-run after any change to .env

| variable         | default         | meaning |
|------------------|-----------------|---------|
| `API_ENDPOINT`   | `/api/mind`     | path of the POST endpoint for the mind table. Letters, digits and `. _ ~ - /` only; may not be `/`. An invalid value stops the server at startup with a clear message. |
| `API_BACKGROUND_ENDPOINT` | `/api/background` | path of the POST endpoint for the background table; same rules. Two endpoints on one path is reported as a conflict and the later file is refused. |
| `MONGO_COLLECTION` | `mind`        | name of the mind table (an existing `logo_overrides` is renamed to it on startup, only when this is left at the default) |
| `MONGO_BACKGROUND_COLLECTION` | `background` | name of the background table |
| `API_TOKEN`      | *(empty)*       | secret bearer token, at least 32 characters (`openssl rand -hex 32`). Both endpoints are disabled (503) until it is set. |
| `DEFAULT_EXPIRY` | `24h`           | expiry used when a request has none: `30s`, `5m`, `2h`, `1h30m` |
| `PUBLIC_URL`     | *(unset)*       | your site's address, e.g. `https://bitwisethought.net`; hooks use it to print complete URLs |
| `TRUST_PROXY`    | *(unset)*       | the exact number of reverse proxies in front of the app (e.g. `1`), so the wrong-token throttle sees real client addresses. Never `true`: that would trust a client-supplied `X-Forwarded-For`. |
| `APP_PORT`       | `8181`          | host port (read by docker compose) |

Each hook reads its own settings too. They are listed in the hook's folder (`endpoints/hooks/<name>/.env.example`, explained in its `README.md`); copy the lines you want into this `.env`.

## REST API: `POST /api/mind` and `POST /api/background`
Adds a record from anywhere (scripts, shortcuts, other services). The two endpoints are identical except for the table
they write to (see "The picture has two layers" above); one token works for both.

    # something for the brain
    curl -X POST http://localhost:8181/api/mind \
      -H "Authorization: Bearer $API_TOKEN" \
      -H "Content-Type: application/json" \
      -d '{"url": "https://example.com/pic.png", "expiry": "30s", "title": "What I am looking at"}'

    # something for the area behind the head
    curl -X POST http://localhost:8181/api/background \
      -H "Authorization: Bearer $API_TOKEN" \
      -H "Content-Type: application/json" \
      -d '{"url": "https://example.com/wall.png", "expiry": "2h", "title": "Aurora over Tromso"}'

(Use whatever paths you set in `API_ENDPOINT` and `API_BACKGROUND_ENDPOINT`; any other path returns 404.)

| field    | required | meaning |
|----------|----------|---------|
| `url`    | yes | `http(s)` image URL, or a site path such as `/test/teapot.png` |
| `expiry` | no  | a duration from now (`30s`, `5m`, `2h`, `1h30m15s`) **or** an ISO datetime with a timezone (`2026-12-01T18:30:00Z`, `...-08:00`). Omitted = `DEFAULT_EXPIRY`. |
| `title`  | no  | the hover label for this record: text, at most 200 characters (longer is refused with 400, not cut). Control and text-direction characters become spaces. Omitted, `null` or blank means no title, so no label. |

Unknown fields are rejected (so a typo like `expires` can't silently use the default). Each record is stored with
`url`, `expiry`, `createdAt`, `source: "api"` and, when sent, `title`.

**Responses:** `201` `{"id", "url", "expiry", "usedDefaultExpiry"}` plus `"title"` when one was stored | `400` invalid input
(message says why) | `401` missing/wrong token | `413` body over 4 KB | `415` not `application/json` |
`429` too many wrong tokens from one address (10 per minute, counted across both endpoints together; `Retry-After` is the seconds left) |
`503` API disabled or database down.

**Security notes**
- The token is only accepted in the `Authorization` header (never the URL), is compared in constant time, and is never logged.
- The endpoint paths are *not* secrets to rely on: the token is the protection. A non-default path just cuts scanner noise.
- **Use HTTPS.** The container speaks plain HTTP, so anyone on the network path can read the token. Put it behind a
  TLS reverse proxy and set `TRUST_PROXY=1`. On localhost this doesn't matter.
- **The throttle counts only wrong tokens, and a correct token is never throttled.** The address the app sees is not always the real client (behind a proxy that does not forward client addresses, every visitor shares one), so it must never be able to lock the owner out. The protection against guessing is the token itself: use a long random one (`openssl rand -hex 32`); the throttle only keeps strangers' wrong guesses from flooding the log.
- To rotate the token, change `API_TOKEN` in `.env` and run `docker compose up -d`.
- No CORS headers are sent, so pages on other sites can't call them; use them from servers, scripts or curl.
- URLs are validated by one shared rule (`lib/record.js`) used by both endpoints, `seed.js` and the page's read path.
  The page loads each image directly from its URL; only the link preview downloads it on the server (see "Link previews").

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
