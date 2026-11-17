# Bitwise Thought logo page

## Run with Docker
    docker compose up -d --build          # http://localhost:8181  (APP_PORT=9000 to change)
    docker compose exec app ./test-image.sh          # teapot replaces the bits for 15 seconds
    docker compose exec app ./add-record.sh "https://example.com/pic.png" 30s   # show any image for 30s
    docker compose logs -f app
    docker compose down                   # add -v to also delete the database volume

Runs the app plus a MongoDB 7 container (data kept in the `mongo-data` volume; Mongo is not
exposed to the host unless you uncomment the `ports` block). To use an external MongoDB instead,
remove the `mongo` service and `depends_on`, and set `MONGO_URI` on the app.

## Run without Docker
    npm install
    MONGO_URI="mongodb://localhost:27017" npm start      # http://localhost:8181

Env vars: MONGO_URI, MONGO_DB (bitwisethought), MONGO_COLLECTION (logo_overrides), PORT (8181), plus the
records-API settings in `.env` (API_ENDPOINT, API_TOKEN, DEFAULT_EXPIRY, TRUST_PROXY; see below).

## Record format (latest `_id` wins)
    { "url": "https://example.com/bits.png", "expiry": ISODate("2026-12-01T00:00:00Z") }

`expiry` may be a BSON Date or an ISO-8601 string. Test with:
    node seed.js https://example.com/bits.png 24h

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
| `TRUST_PROXY`    | *(unset)*       | number of reverse proxies in front of the app (e.g. `1`), so rate limiting sees real client IPs |
| `APP_PORT`       | `8181`          | host port (read by docker compose) |

## REST API: `POST <API_ENDPOINT>`
Adds a record from anywhere (scripts, shortcuts, other services). The newest record is what the page shows.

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

## Adding records from the command line: `add-record.sh <url> <expiry>`
Run inside the container: `docker compose exec app ./add-record.sh "<image-url>" <expiry>`
- `<expiry>` is a duration from the moment you run it: `30s`, `5m`, `2h`, `1h30m`, `1h30m15s`
- or a datetime: `2026-12-01T18:30:00Z` or `2026-12-01T18:30:00-08:00` (no timezone = UTC)

Example: the page shows this image for 30 seconds, then reverts to the normal logo by itself (see "Auto-refresh at expiry" below):

    docker compose exec app ./add-record.sh "https://thumb.wikimedia.org/wikipedia/commons/thumb/5/5f/Utah_teapot_simple_2.png/1920px-Utah_teapot_simple_2.png" 30s

The record is stored as `{ url, expiry }` with `expiry` as a BSON Date. The newest record always wins.
Quote the URL so the shell doesn't mangle `&` or `?`. `DRY_RUN=1` previews a record without writing it.

## Test image
`public/test/teapot.png` (a Utah teapot, unrotated) is served at
`/test/teapot.png`. Records may use a site-relative path like that as well as a full http(s) URL.
Load or reload the page to see a newly added record.

## Auto-refresh at expiry
While an image is showing, the page schedules a re-check for the moment it expires, then switches back
to the normal logo, or straight to a newer record if one has been added. No full page reload, no flash.
- Timing follows the **server's** clock (from the response's `Date` header), so a visitor with a wrong
  clock still sees the change at the right moment. A small random delay (about 0.25 to 1.25 s) stops
  many open tabs from hitting the server at the same instant.
- It re-checks when a sleeping or background tab becomes visible again, and when a page is restored
  from the back/forward cache.
- A still-valid image stays up if the server can't be reached briefly; an expired one is removed.
- Very long expiries are re-checked hourly (browsers can't schedule a timer beyond ~25 days).
- A newly added record is picked up at the next load, or when the current image expires. The page does not
  poll while showing the normal logo.

## Notes
- The browser never talks to MongoDB; /api/logo does, and checks expiry on the server clock.
- The standard logo is shown if the record is expired, missing, malformed, the DB is down,
  or the remote image fails to load.
- Layers were exported from the XCF at 1600px. "Bits1.9 Big" and "Fog" are hidden in the XCF
  and not used. "BGMask" (black outside the circle) is omitted since the page is black.
- Caching: static files are cached by browsers for a day (the HTML and `/api/logo` are never cached),
  so if you replace an image under `public/`, rename it or hard-refresh to see the change.
- MongoDB is capped at a 0.25 GB cache in `docker-compose.yml`; raise it if you store much more data.
