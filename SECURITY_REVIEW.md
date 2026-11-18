# SECURITY_REVIEW.md

Security review of `bitwisethought-site`, written for an LLM or developer who will implement the fixes.

> **Keep this file out of a public repository until the open findings are fixed.** It describes unfixed weaknesses in enough detail to exploit them. Either fix the open items first, move this file to a private location, or publish a trimmed version that lists only resolved items.

## 0. Review history

| # | Date | Source reviewed | Method |
|---|------|-----------------|--------|
| 1 | 2026-11-16 | `bitwisethought-site.zip` (logo page, CLI scripts only) | Static review, two small local tests |
| 2 | 2026-11-18 | `site-main` archive (embedded commit id `5ca5b2a`; 38 files, no `.git` directory) | Static review of all files, secret/PII scan, PNG metadata inspection, `npm audit`, URL-validator tests, and dynamic tests of the real `server.js` against an in-memory MongoDB stub |

Review 2 covers what was added since review 1: a token-protected records API (`POST <API_ENDPOINT>`), a Plex "now playing" webhook with image upload (`multer`), `/thumb/<id>`, shared validation in `lib/record.js`, a GitHub Actions workflow, and several helper scripts. It also answers the question "is it safe to make the repository public?" (section 4).

## 1. Project summary

- Stack: Node 20 (alpine), Express 4, MongoDB 7, Docker Compose. Dependencies: `express`, `mongodb`, `multer`.
- Behaviour: a static logo page. On load, the browser calls `GET /api/logo`. The server reads the newest document (`sort _id desc, limit 1`) from collection `logo_overrides`, checks `expiry` against the server clock, and returns `{active, url, expiry}`. If active, the browser loads `url` into an `<img>` inside the logo.
- Three ways records get written (this changed since review 1):
  1. CLI: `seed.js` / `scripts/add-record.sh`, run with `docker compose exec`.
  2. `POST <API_ENDPOINT>` (default `/api/records`), protected by a bearer token (`API_TOKEN`, 32+ characters). Disabled (503) while the token is unset.
  3. Plex webhook `POST /hooks/plex/<32 hex>`. The random path is the only credential. It accepts a multipart upload (JSON payload plus a JPEG or PNG thumbnail up to 2 MB), stores the image in MongoDB collection `plex_thumbs`, and serves it publicly at `/thumb/<32 hex>`.
- Secrets in use: `API_TOKEN` (from `.env`), the Plex webhook path (generated on first start, stored in MongoDB collection `settings`, printed to the container log).

## 2. Threat model and owner decisions

- Primary goal: the webapp must not expose or endanger the owner's **server**.
- **Decided by owner (do not "fix"):**
  - The visitor's browser loading a remote image URL is acceptable. Do not remove support for external image URLs and do not proxy remote images through the server. Tracking or IP exposure of visitors to the image host is accepted.
  - The Plex webhook URL is printed in the container log at startup and by `npm run plex-url` (stated in `FUTURE_IDEAS.md`). F10 describes the residual risk and options that keep this behaviour.
  - No polling (see `FUTURE_IDEAS.md`).
- Trust boundaries (changed since review 1): MongoDB contents are no longer written only by the owner. Anyone holding the API token or the Plex webhook URL can add records. Both are bearer secrets, so their exposure surface (logs, backups, repository history, shell history) matters.

## 3. Summary of status

| ID | Severity | Status | Title |
|----|----------|--------|-------|
| F1 | medium | open | No lockfile; `npm install` floats dependency versions |
| F2 | medium | open | Public endpoints query MongoDB on every request, no cache |
| F3 | medium | open (partly done) | No CSP or security headers, inline script/style, no TLS in the bundle. `X-Powered-By` is now disabled |
| F4 | medium (was low) | open, worse | MongoDB has no authentication and is now published on `127.0.0.1:27018`; README says otherwise |
| F5 | low | open | Container and port hardening |
| F6 | info | **fixed, verified** | `safeUrl()` bypass via tab/newline |
| F7 | info | open | Test and personal helper material in the repo and image |
| F8 | privacy | open | `Referer` leaks to the image host |
| F9 | medium if the Plex URL leaks | new | Webhook uploads can fill the server's disk |
| F10 | low (accepted by owner) | new | Plex webhook secret appears in logs and in plaintext in MongoDB |
| F11 | low | new | Rate limiters: valid token is throttled too; webhook cap counts ignored events |
| F12 | low (medium once public) | new | GitHub Actions workflow: script injection via branch name, broad token permissions |
| F13 | low | new | `.gitignore` is too narrow for a public repository |
| F14 | info | new | Uploaded image checks are shallow (magic bytes only) |
| F15 | info | new | `http:` and private-network image URLs are accepted |
| F16 | info (by design) | new | The public page reveals what is currently playing in Plex |

No critical or high-severity issue was found. The repository snapshot contains no secrets or personal data (section 4).

## 4. Is it safe to make the repository public?

### 4.1 Result for the snapshot reviewed

**No credentials, tokens, keys or personal data were found in the 38 files reviewed.** Details:

| Check | Result |
|-------|--------|
| Secret patterns (AWS, GitHub, Slack and OpenAI-style keys, JWTs, private-key blocks, credentialed connection strings, 32+ char hex strings, `password/secret/token/api_key = value`) across all text files | No matches |
| `.env` or other credential files (`.env*`, `*.pem`, `*.key`, `*.p12`, `id_rsa*`, `*.sqlite`, `*.bak`) | Only `.env.example`, whose `API_TOKEN=` is empty |
| Emails, phone numbers, IP addresses, home-directory paths | None. Only `127.0.0.1` (compose), `example.com` placeholders, `wikimedia.org` (public test image) and `bitwisethought.net` (the site's own public domain) appear |
| PNG metadata (`public/img/*.png`, `public/test/teapot.png`) | Only structural chunks (IHDR, PLTE, tRNS, IDAT, IEND). No text, EXIF, GPS, author or software tags |
| Personal names or account names in code or docs | None |
| Hidden files | `.dockerignore`, `.env.example`, `.gitignore`, `.github/workflows/auto-pr.yml`; all reviewed |

### 4.2 What this review could not check (do these before going public)

1. **Git history.** The archive has no `.git` directory, so old commits, deleted files, other branches and tags were not reviewed. Making a repo public exposes all of them. A secret that was committed once and later deleted is still public. Scan the full history, for example:

```sh
# run from a full clone (git clone --mirror gives every branch and tag)
gitleaks detect --source . --log-opts="--all" -v
trufflehog git file://. --only-verified
git log --all --diff-filter=A --name-only --format= | grep -Ei '(^|/)\.env|\.pem$|\.key$|secret|token|id_rsa|\.sqlite$|\.bak$'
git log --all -p -S'API_TOKEN=' -- . ':!.env.example' | grep -E '^[+-]API_TOKEN=.+'
git log --all -p -S'/hooks/plex/' | grep -E '/hooks/plex/[0-9a-f]{32}'
```

2. **Everything on GitHub outside the code.** Issues, pull requests and their comments, wiki, releases, release assets, packages, and old GitHub Actions run logs become visible when a repo is made public. Skim these for pasted tokens, webhook URLs, server addresses or logs.
3. **If anything secret was ever committed or pasted**, rotate it before going public: change `API_TOKEN` in `.env` and run `docker compose up -d`; run `docker compose exec app npm run plex-rotate` then `docker compose restart app`, and update the URL in Plex. Rotating both is cheap and is reasonable insurance either way. History rewriting does not undo exposure once a repo has been public.
4. **The real `.env` and the live MongoDB data** were not provided and not reviewed.

### 4.3 What publishing the code changes

- The code, the default `API_ENDPOINT` (`/api/records`), the Plex path format (`/hooks/plex/<32 hex>`) and the thumbnail route are public knowledge. That is acceptable: the protection is the token and the 128-bit random path, not obscurity (the code says so too). It does mean the rate-limiter and resource-exhaustion findings (F2, F9, F11) are easier to target, so fix those first.
- `README.md` and `.env.example` contain the real domain `bitwisethought.net`. That is the public site address, so it is not a leak. Remove it if you want the repo decoupled from the domain.
- This review file and `FUTURE_IDEAS.md`: see the notice at the top. `FUTURE_IDEAS.md` is fine to publish.
- `scripts/h_*.sh` and `scripts/clean_dl.sh` are personal helpers (`clean_dl.sh` runs `rm ~/Downloads/*.zip`). They hold no secrets, but a stranger copying `clean_dl.sh` could delete files. Move them out of the repo (F7).

### 4.4 Checklist before switching the repository to public

- [ ] Full-history secret scan is clean (4.2 step 1).
- [ ] Issues, PRs, wiki, releases and Actions logs skimmed (4.2 step 2).
- [ ] F13 done (`.gitignore`), F12 done (workflow), F7 done (helper scripts).
- [ ] This `SECURITY_REVIEW.md` removed from the public tree or reduced to resolved items.
- [ ] GitHub settings: enable secret scanning and push protection, Dependabot alerts and security updates, and private vulnerability reporting; protect `main` (require pull requests, block force pushes); set the default workflow token permission to read-only; require approval for workflows from outside contributors; two-factor authentication on the owner account.
- [ ] Optional: add a `SECURITY.md` saying how to report vulnerabilities, and a `LICENSE` (without one, others have no permission to reuse the code).

## 5. Verified safe (no change needed)

Confirmed by reading the code and, where noted, by testing the real `server.js` with MongoDB stubbed in memory.

- **No SSRF.** The server never fetches a URL from a record, a request or a Plex payload. It returns URL strings and stores uploaded files only. Do not add server-side fetching of images without a full SSRF design.
- **No XSS sink.** Page code assigns the URL to `img.src` only; no `innerHTML`, `eval` or inline handlers fed by data. `javascript:`, `data:`, `file:` and `ftp:` URLs are rejected.
- **No NoSQL injection.** The `/api/logo` query takes no input. API and webhook values go through `JSON.parse` and typed checks; `/thumb/:id` must match `^[0-9a-f]{32}$` before it reaches a query. A `__proto__` body was rejected (400).
- **URL validation is now strict and shared** (`lib/record.js`, used by the API, `seed.js` and `safeUrl()`). Tested: `//evil.com`, `/\t/evil.com`, `/\n/evil.com`, backslashes, whitespace, `javascript:`, `data:`, `file:`, `ftp:` and URLs with credentials are all rejected.
- **API authentication is sound.** Token is accepted only in the `Authorization` header, compared in constant time (SHA-256 then `timingSafeEqual`), checked before the body is parsed, 4 KB body limit, strict field allow-list, JSON content-type required. Tested: no token 401, wrong token 401, `text/plain` 415, 5 KB body 413, unknown field 400.
- **Webhook is well bounded.** Wrong path (GET or POST) is 404. Content type must be multipart (415 otherwise). Non-image thumbnail 400. A 3 MB thumbnail 413. Images are identified by magic bytes, never by client headers, and served as `image/png` or `image/jpeg` with `X-Content-Type-Options: nosniff` (tested, including a JPEG-magic file containing `<script>`: served as `image/jpeg` with `nosniff`, so it is not executable).
- **Static serving is safe.** Tested: `/.env`, `/server.js`, `/package.json`, `/lib/record.js`, `/..%2fserver.js`, `/%2e%2e/server.js` and `/img/../server.js` all return 404; only the contents of `public/` are served.
- **Dependencies:** `npm audit --omit=dev` found 0 vulnerabilities on 2026-11-18 (express 4.22.3, mongodb 6.22.0, multer 2.5.0, busboy 1.6.0, serve-static 1.16.3, send 0.19.2, body-parser 1.20.9, qs 6.16.2).
- **`X-Powered-By` is disabled** (tested: header absent).
- **Container basics:** app runs as non-root (`USER node`); the Dockerfile copies named files only, and `.dockerignore` excludes `.env`, `.env.*` and `.git`, so secrets are not baked into the image.
- **Fail-safe behaviour:** DB errors, expired or malformed records and image load failures all fall back to the default logo. Errors return generic JSON; internals are not leaked.
- **Config validation:** `API_ENDPOINT` is restricted to plain path characters, so it cannot be an Express route pattern; `PUBLIC_URL` is validated.

## 6. Findings

Severity is relative to server exposure. Each finding gives status, location, problem, fix and how to verify. Code snippets are suggestions: only the `safeUrl`/`normalizeUrl` behaviour and the observations marked "tested" were actually run.

### F1 (medium, open): no lockfile; `npm install` floats dependency versions

- Location: `Dockerfile`, `package.json`. Still no `package-lock.json`. A third dependency (`multer`) was added since review 1.
- Problem: every build resolves the newest version inside each `^` range, so a compromised release would be pulled in automatically. Install scripts also run.
- Fix: commit `package-lock.json` (`npm install --package-lock-only`) and change the Dockerfile to:

```dockerfile
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
```

- Optional: pin base images by digest (`node:20-alpine@sha256:...`, `mongo:7@sha256:...`) and let Dependabot propose updates.
- Verify: `docker compose build` succeeds; `npm ci` fails if the lockfile and `package.json` disagree.

### F2 (medium, open): public endpoints query MongoDB on every request

- Location: `server.js`, `GET /api/logo` and `GET /thumb/:id`.
- Problem: both are unauthenticated and uncached on the server (`/api/logo` is `no-store`). Tested: 20 requests for random but well-formed thumbnail ids caused 20 database lookups. A flood is multiplied into database load (pool max 10).
- Fix: cache the latest record for a few seconds in memory. **Cache the document, not the `active` verdict**, so expiry is still evaluated against the current time on every request. Invalidate the cache in the two write paths so new records appear immediately. De-duplicate in-flight lookups.

```js
let cache = { at: 0, doc: null, inflight: null };
async function latestDoc() {
  if (Date.now() - cache.at < 2000) return cache.doc;
  cache.inflight ||= records().find().sort({ _id: -1 }).limit(1).next()
    .then((d) => { cache = { at: Date.now(), doc: d, inflight: null }; return d; })
    .catch((e) => { cache.inflight = null; throw e; });
  return cache.inflight;
}
const invalidateLatest = () => { cache = { at: 0, doc: null, inflight: null }; };
```

  Call `invalidateLatest()` after each `records().insertOne(...)`. For `/thumb/:id`, ids are immutable, so a small LRU keyed by id (or simply the existing `Cache-Control: public, max-age=86400, immutable` served through the reverse proxy's cache) avoids repeat lookups.
- Also rate-limit per IP at the reverse proxy.
- Verify: 100 rapid requests produce about one database read per cache window; a record that expires is reported inactive on the next request even while its document is cached.

### F3 (medium, open, partly done): no CSP or security headers; inline script and style; no TLS in the bundle

- Location: `server.js` (no header middleware), `public/index.html` (inline `<script>` and `<style>`), compose (plain HTTP on `8181`).
- Done: `app.disable("x-powered-by")` (tested).
- Still open (tested on `GET /`): no `Content-Security-Policy`, `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`/`frame-ancestors` or `Strict-Transport-Security`.
- Fix, step 1: move the inline script to `public/app.js` and the inline style to `public/style.css`. This is required for a strict CSP.
- Fix, step 2: add before the routes and static handler:

```js
app.use((req, res, next) => {
  res.set({
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' https:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer"
  });
  next();
});
```

- `img-src 'self' https:` keeps the accepted behaviour (remote HTTPS images, same-origin `/thumb/<id>`, the CSS mask `img/bits.png`) and blocks `http:` and `data:` images. This also caps the damage from a tampered record (F15). Check in a browser that the logo, the masked brain image and a Plex thumbnail still render with no CSP violations in the console.
- Fix, step 3: terminate TLS in a reverse proxy (Caddy or nginx) and add HSTS there. This matters more now: the bearer token travels on every API call and the Plex webhook secret is in the URL, so both are readable on the wire over plain HTTP.
- Verify: `curl -I https://<site>/` shows the headers; browser console is clean.

### F4 (medium, open, worse than in review 1): MongoDB has no authentication and is published on the host

- Location: `docker-compose.yml`, `mongo` service: `ports: ["127.0.0.1:27018:27017"]`, no credentials. `README.md` line 10 still says Mongo "is not exposed to the host unless you uncomment the `ports` block" (stale).
- Problem: review 1 found Mongo reachable only on the compose network. It is now reachable by any local user or process on the host, and by anything that can reach `127.0.0.1` (for example an SSH tunnel, or another service with SSRF). It now also holds the Plex webhook secret (`settings`), so read access gives the attacker a write credential, and write access lets them change which image the site shows. Port 27018 on loopback is not reachable from the internet; this is a defense-in-depth gap, not a remote hole.
- Fix: (a) remove the `ports` block unless you need it, and update the README to match; (b) enable authentication: set `MONGO_INITDB_ROOT_USERNAME` and `MONGO_INITDB_ROOT_PASSWORD` from an uncommitted env file, create an app user with `readWrite` on `bitwisethought` only, and put it in `MONGO_URI` for the `app` service. These variables only apply when the data volume is first initialised; for an existing `mongo-data` volume, create the user manually with `mongosh`. Keep any host port binding on `127.0.0.1`.
- Verify: unauthenticated `mongosh` cannot read data; app, `add-record.sh` and the webhook still work.

### F5 (low, open): container and port hardening

- Location: `docker-compose.yml`, `app` service. The app port is still `"${APP_PORT:-8181}:8181"`, which binds all interfaces, and the image allows writes and keeps all Linux capabilities.
- Fix:

```yaml
app:
  read_only: true
  cap_drop: [ALL]
  security_opt: ["no-new-privileges:true"]
  ports:
    - "127.0.0.1:8181:8181"   # only the reverse proxy is public
```

- The app does not write to disk. If something needs a writable path, add `tmpfs: [/tmp]`. Docker-published ports bypass `ufw` and similar host firewalls, so bind to `127.0.0.1` when a proxy is in front.
- Note: `API_TOKEN` is passed as a container environment variable, so anyone with Docker access on the host can read it with `docker inspect`. Treat Docker access as admin access.
- Verify: app starts and serves pages; `docker compose exec app touch /x` fails.

### F6 (informational, FIXED and verified): `safeUrl()` bypass

- Review 1 found that `/\t/evil.com/x.png` passed the old regex and resolved to `https://evil.com/x.png` in browsers.
- Now: `lib/record.js` `normalizeUrl()` rejects all whitespace, control characters and backslashes, protocol-relative `//` URLs, non-http(s) schemes and embedded credentials, and the server, `seed.js` and the API share it. Tested with 18 inputs (see section 5). Still accepted by design: `http:` URLs (F15).

### F7 (informational, open): test and personal material in the repo and image

- Location: `public/test/teapot.png` (publicly served, 280 KB), `scripts/test-image.sh` and bash in the image (`apk add bash`), and personal helpers `scripts/h_*.sh` and `scripts/clean_dl.sh` in the repo.
- Problem: extra surface in the production image, and personal workflow scripts that do not belong in a public repo (`clean_dl.sh` deletes `~/Downloads/*.zip`; `h_update.sh` assumes a local path layout).
- Fix: move `h_*.sh` and `clean_dl.sh` out of the repo (or into an ignored `local/` folder). Optionally exclude `public/test/` from production builds, and convert the scripts to `sh` so `apk add bash` can go. Keep `add-record.sh` and `seed.js` if `docker compose exec app ./add-record.sh` remains the workflow.

### F8 (privacy only, open): `Referer` leaks to the image host

- Location: `public/index.html` script. Fix: `thoughtImg.referrerPolicy = "no-referrer";` before setting `src`; the `Referrer-Policy` header in F3 covers it too.

### F9 (medium if the Plex URL leaks, new): webhook uploads can fill the server's disk

- Location: `server.js` `mountPlex()`: `fileSize: 2 MB`, global cap 30 accepted requests per minute, thumbnails kept 7 days (`THUMB_TTL_SECONDS`).
- Problem: anyone who learns the webhook URL (see F10) can store up to 30 images of 2 MB per minute, about 86 GB per day, and the TTL index does not start deleting until each image is 7 days old. This can fill the disk, which would take down MongoDB and everything else on the host. The attacker's payload only needs `event: "media.play"`, `owner: true` and a JPEG or PNG, all of which they control. Tested: a valid-shaped play event with a 64-byte PNG was accepted (201).
- Fix (combine):
  - Lower `fileSize` to what real Plex posters need (check your actual sizes; posters are usually well under 1 MB).
  - Shorten the thumbnail TTL (for example 1 day) and cap the stored count, deleting the oldest beyond the cap:

```js
const KEEP = 50;
const old = await thumbs().find({}, { projection: { _id: 1 } }).sort({ createdAt: -1 }).skip(KEEP).toArray();
if (old.length) await thumbs().deleteMany({ _id: { $in: old.map((d) => d._id) } });
```

  - Lower the accepted-write budget (see F11) to about 10 per minute.
  - Add a TTL on the records themselves (`createdAt`, for example 30 days) so `logo_overrides` does not grow without bound. Use `createdAt`, not `expiry`: deleting by `expiry` could make an older record the "latest" again, whereas deleting oldest-first by `createdAt` cannot. Caveat: a very old record with a far-future `expiry` would also be deleted.
  - Optionally set a disk quota or monitor free space on the Mongo volume.
- Verify: posting 100 valid events in a minute leaves at most `KEEP` thumbnails and no more than the new budget is accepted.

### F10 (low, accepted by owner): the Plex webhook secret appears in logs and in plaintext in MongoDB

- Location: `server.js` (prints `Plex webhook URL (keep it secret): ...` at every start), `lib/plex-secret.js` (stored in collection `settings`), reverse-proxy access logs (the path is part of the URL).
- Problem: anywhere the container log or proxy access log is copied (log shippers, support bundles, pasted bug reports, CI output) now contains a write credential. The README already warns about this. Owner decision: keep printing it (section 2). Impact of a leak is limited to adding images to the page and the F9 disk-fill, not code execution.
- Options that keep the owner's behaviour: (a) keep as is and ensure container and proxy logs stay private and are not shipped off-host; (b) have the proxy mask or not log the `/hooks/plex/` path; (c) print the full URL only when it is first created and otherwise log a hint to run `npm run plex-url`; (d) rotate periodically with `npm run plex-rotate`.
- Never paste log output containing `/hooks/plex/<hex>` into issues or the repo.

### F11 (low, new): rate limiters can lock out the owner or starve real events

Two parts, both observed in tests.

1. **A valid token is throttled too.** `requireToken()` checks the per-IP failure counter before the token. Tested: after 10 wrong tokens, the correct token from the same IP also gets 429. Behind a reverse proxy without `TRUST_PROXY`, every client shares the proxy's IP, so any visitor sending 10 bad requests a minute locks the owner out of the API. With `TRUST_PROXY=true` (instead of a hop count such as `1`) clients could spoof `X-Forwarded-For`. Tested: with `TRUST_PROXY` unset, a spoofed header is ignored (still 429). Fix: accept a correct token first; throttle only wrong guesses (a 32+ character token cannot be guessed, so this loses nothing):

```js
const m = /^Bearer\s+(\S+)$/i.exec(req.get("authorization") || "");
if (m && tokenMatches(m[1])) return next();   // a correct token is never throttled
const wait = secondsBlocked(req.ip);
if (wait) { res.set("Retry-After", String(wait)); return res.status(429).json({ error: "Too many failed attempts; try again later" }); }
recordFailure(req.ip);
res.set("WWW-Authenticate", 'Bearer realm="records"');
return res.status(401).json({ error: "Missing or invalid token" });
```

   Also document that `TRUST_PROXY` must be the exact number of proxies (for example `1`), never `true`.
2. **The webhook cap counts every request, including ignored events.** `overBudget()` runs before the body is read, so pause, stop, scrobble, rating and `library.new` events all use the 30-per-minute budget. Tested: after 40 quick `media.pause` posts (15 returned 429), a genuine `media.play` was refused with 429. A bulk library import can send many `library.new` events in a minute and starve play events. Fix: use two budgets, a generous one before parsing (for example 120 per minute) and a strict one only for events that write (for example 10 per minute, applied after the event type and account checks).

### F12 (low now, medium once the repo is public, new): GitHub Actions workflow

- Location: `.github/workflows/auto-pr.yml`.
- Problem 1, script injection: `${{ github.ref_name }}` is pasted directly into the `run:` shell script. Git branch names may contain `$`, `(`, `)`, `;`, `"`, backticks, `|` and `&` (but not spaces, so `${IFS}` is used instead), so a crafted branch name can run commands in the job, with a token that has `contents: write` and `pull-requests: write`. Exploiting it requires permission to push a branch to the repository, so risk is low for a private repo with one owner. It matters if you ever add collaborators, or if a collaborator account is compromised.
- Problem 2, permissions: `contents: write` is broader than needed to open a pull request. Problem 3: `actions/checkout@v5` is pinned to a movable tag.
- Fix: pass the value through an environment variable, reduce permissions, and pin actions to a commit SHA:

```yaml
permissions:
  contents: read
  pull-requests: write

steps:
  - uses: actions/checkout@<full-commit-sha>   # v5
    with:
      persist-credentials: false
  - name: Create Pull Request if not exists
    env:
      GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
      GH_REPO: ${{ github.repository }}
      BRANCH: ${{ github.ref_name }}
    run: |
      pr_list=$(gh pr list --head "$BRANCH" --json number --jq '.[].number')
      if [ -z "$pr_list" ]; then
        gh pr create --title "Auto-PR: $BRANCH" \
          --body "Automated PR created from push to branch: $BRANCH" \
          --base main --head "$BRANCH"
      fi
```

- Verify: push a branch whose name contains `$(id)` and confirm the job treats it as text.

### F13 (low, new): `.gitignore` is too narrow for a public repository

- Location: `.gitignore` contains only `.env`, `node_modules/`, `*.zip`. `.dockerignore` already excludes `.env.*`, but `.gitignore` does not, so `.env.local`, `.env.production`, `.env.bak` and similar would be committed.
- Fix:

```gitignore
.env
.env.*
!.env.example
node_modules/
*.zip
*.pem
*.key
*.p12
*.log
*.bak
*.sqlite
mongo-data/
local/
```

- Also add a pre-commit secret check (for example `gitleaks protect --staged`) and enable GitHub push protection (section 4.4).

### F14 (informational, new): uploaded image checks are shallow

- Location: `lib/plex.js` `sniffImage()` checks only the first bytes (3 bytes for JPEG, 8 for PNG).
- Observation: a file that starts with JPEG magic but is not a valid image is accepted (tested: 201) but is served as `image/jpeg` with `nosniff`, so it cannot run as script. The remaining risk is a decompression bomb: a small PNG that declares huge dimensions can freeze a visitor's browser tab. The server never decodes images, so the server is not affected. It requires the webhook secret.
- Fix (optional): read the dimensions from the header and reject large images. For PNG, width and height are big-endian 32-bit values at byte offsets 16 and 20; for JPEG, walk the markers to the first `SOF0`/`SOF2` segment. A limit such as 4096 by 4096 is plenty for a poster. Do not add an image-decoding library on the server just for this.

### F15 (informational, new): `http:` and private-network image URLs are accepted

- Location: `lib/record.js`. Tested: `http://169.254.169.254/latest` is accepted. Because the browser, not the server, loads the image, this cannot reach the server's own network. It does let a record make each visitor's browser send a GET request to an address on the visitor's own network (blind), and `http:` images cause mixed-content blocking or downgrade on an HTTPS page. Within the owner's decision about remote images, this is low impact; it needs write access to records.
- Fix (optional): allow `https:` only, and rely on the CSP from F3 (`img-src 'self' https:`). Blocking private IP ranges in the validator is possible but easy to bypass with DNS names, so prefer the CSP and `https:`-only.

### F16 (informational, by design): the public page reveals what is playing

- With the Plex webhook enabled, the home page shows the thumbnail of what you are currently watching, to every visitor, and `/thumb/<id>` is public (the id is unguessable but is returned to the page). Titles are stored in `logo_overrides` (`title`) but are not returned by `/api/logo`. This is the feature working as intended; just confirm you are comfortable with strangers seeing it, and use `PLEX_ACCOUNT` or `PLEX_WEBHOOK=off` if not.

## 7. Suggested order of work

Before making the repository public:

1. Section 4.2: scan full git history, skim issues/PRs/Actions logs, rotate `API_TOKEN` and the Plex path as insurance.
2. F13 (`.gitignore`), F12 (workflow), F7 (move helper scripts), and remove or trim this file from the public tree.
3. Turn on the GitHub settings in 4.4.

Then, for the running server (these do not block publishing, but publishing makes them easier to target):

4. F9 and F11 (disk fill and rate limiters), F2 (caching).
5. F1 (lockfile and `npm ci`).
6. F3 (move inline code to files, CSP and headers, TLS at the proxy), then F8.
7. F4 and F5 (Mongo authentication, remove the Mongo port, container hardening).
8. F14, F15 (optional hardening).

## 8. Out of scope

- Host OS, firewall, reverse proxy and TLS configuration (none are in the project).
- The real `.env`, the live database contents, and backups.
- Git history and GitHub-hosted content (section 4.2).
- Who has `docker compose exec` or Docker access on the host. That access equals the ability to write any record and read `API_TOKEN`.
- Penetration testing of a live deployment, and the Plex server itself.

## 9. Notes for an LLM making these changes

- Preserve the fail-safe default (`{active:false}` on any error) and the server-clock expiry check.
- Preserve support for external image URLs and same-origin `/thumb/<id>` images (owner decision, section 2). Do not add server-side requests to user- or DB-controlled URLs.
- Keep one shared URL rule (`lib/record.js` `normalizeUrl`) for the API, `seed.js`, the Plex handler and the page read path.
- Wrap async Express handlers with the existing `safe(...)` helper.
- Never log the API token. The Plex webhook URL may be printed only where the owner has asked for it (startup log and `npm run plex-url`).
- A CSP change must be tested in a browser (logo, masked brain image, Plex thumbnail). Update `FUTURE_IDEAS.md` if the script moves to `public/app.js`.
- Update `README.md` when behaviour changes (for example the Mongo `ports` note in F4).
- After changes: run `docker compose up -d --build`, load `/`, add a record with `docker compose exec app ./add-record.sh "<https-url>" 30s`, confirm the image appears and then reverts after expiry, and post a test webhook to confirm `/thumb/<id>` loads.
