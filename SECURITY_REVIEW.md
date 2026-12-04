# SECURITY_REVIEW.md

Security review of `bitwisethought-site`, written for an LLM or developer who will implement the fixes. This is the third review and replaces the earlier ones: every earlier finding keeps its ID (F1 to F16) and now carries its current status.

> **Keep this file out of a public repository until the open findings are fixed.** It describes unfixed weaknesses in enough detail to exploit them. Either fix the open items first, move this file to a private location, or publish a trimmed version that lists only resolved items.

## 0. Read this first: the one urgent item

**F17 (high): `docker-compose.yml` starts a MongoDB web console (`compooss`) on host port 6969, on every network interface, with no login that its documentation mentions.** Anyone who can reach that port can browse, edit and delete the whole database, including any secret a hook stores there. Check from another machine whether `http://<your-server>:6969` answers. If it does, stop the service now (`docker compose stop compooss`), then follow section 6, F17. Everything else in this document can wait for a normal work session.

## 1. Review history

| # | Date | Source reviewed | Method |
|---|------|-----------------|--------|
| 1 | 2026-11-16 | `bitwisethought-site.zip` (logo page, CLI scripts only) | Static review, two small local tests |
| 2 | 2026-11-18 | `site-main` archive, commit `5ca5b2a` (38 files) | Static review, secret and PII scan, `npm audit`, dynamic tests of `server.js` against an in-memory MongoDB |
| 3 | 2026-11-18 | `site-main` archive, commit `3e691b1` (34 files, no `.git` directory) | Static review of every file, including the new endpoint loader and `docker-compose.yml`; secret and PII scan; image metadata check; `npm audit`; a 310-test suite run against the real server code with MongoDB replaced by an in-memory stand-in (see `test/`); URL probes; public documentation of the `compooss` image |

Hook-specific findings (F9, F10, F11 part 2, F14, F16 and the F18 trigger) are kept in each hook's own `SECURITY_REVIEW.md` inside its folder under `endpoints/hooks/`, so they move or disappear with the hook; this file covers the site as a whole. What changed since review 2: the server was split into an endpoint loader (`lib/endpoints.js`) plus one file per endpoint under `endpoints/`; `GET /api/logo` now shows the newest record that has **not expired** (older live records show again) and returns a hover `title`; hook code lives in one folder per hook under `endpoints/hooks/`; the compose service was renamed `bitwisethought-net`; and a `compooss` service was added. Findings F17 to F19 are new.

## 2. Project summary

- Stack: Node 20 (alpine), Express 4, MongoDB 7, Docker Compose. Runtime dependencies: `express`, `mongodb`, `multer`.
- `server.js` (84 lines) does only generic work: settings, static files, the database connection, error handling. It hands the `endpoints/` folder to `lib/endpoints.js`, which `require`s every `*.js` file in it (subfolders included, names starting with `_` or `.` skipped, `*.js.disabled` listed but not loaded). Each file exports `register(router, ctx)` and optionally `enabled(ctx)`. A file that fails is reported and skipped; one that claims an already-served method and path is refused; `ctx.fatal()` stops the server.
- Endpoints in the repository:
  - `endpoints/logo.js`: `GET /api/logo`. Returns `{active, url, expiry, title?}` for the newest unexpired record with a safe URL; otherwise `{active:false}`. The page loads `url` into an `<img>` and shows `title` as a hover label (`textContent`, never HTML).
  - `endpoints/mind.js` and `endpoints/background.js`: `POST <API_ENDPOINT>` (default `/api/mind`) and `POST <API_BACKGROUND_ENDPOINT>` (default `/api/background`), both implemented in `lib/record-api.js`: bearer token (`API_TOKEN`, 32+ characters; 503 while unset), JSON body of at most 4 KB with only `url`, `expiry` and `title`. The two share one token and one failed-attempt throttle, so a second endpoint does not widen the guessing budget.
  - `endpoints/hooks/<name>/`: one folder per hook (webhooks and other integrations) with its code, `README.md`, `.env.example`, tests and, where relevant, its own `SECURITY_REVIEW.md` and `FUTURE_IDEAS.md`. Hooks add routes of their own and may store their own secrets and collections; read the hook's folder for what it does.
- Records are also written by `seed.js` and `scripts/add-record.sh` (`docker compose exec`).
- Secrets: `API_TOKEN` (`.env`). Hooks may generate and store secrets of their own (documented in their folders).
- Compose services: `mongo` (published on `127.0.0.1:27018`, no login), `compooss` (a MongoDB web console, published on `0.0.0.0:6969`), and the app `bitwisethought-net` (published on `0.0.0.0:${APP_PORT:-8181}`).

## 3. Threat model and owner decisions

- Primary goal: the webapp must not expose or endanger the owner's **server**.
- **Decided by owner (do not "fix"):**
  - The visitor's browser loading a remote image URL is acceptable. Do not remove support for external image URLs and do not proxy remote images through the server. Tracking or IP exposure of visitors to the image host is accepted.
  - A hook may print its own secret URL in the log where its README says so (the owner asked for that); the hook's review describes the residual risk.
  - No polling (see `FUTURE_IDEAS.md`).
  - Endpoints are loaded automatically from the `endpoints/` folder (the design of `lib/endpoints.js`). F19 describes what that means for who may write to the folder.
- Trust boundaries: anyone holding the API token or a hook's secret URL can add records, and anyone who can reach the database can change what the site shows and read any secrets stored there. Anyone who can write a `.js` file into `endpoints/` can run code with full database access.

## 4. Summary of status

| ID | Severity | Status | Title |
|----|----------|--------|-------|
| F17 | **high** | **new, open** | `compooss` MongoDB web console published on all interfaces, unpinned `:latest` image |
| F1 | medium | open | No lockfile; `npm install` floats dependency versions |
| F2 | medium | open (improved) | Public endpoints query MongoDB on every request, no cache |
| F3 | medium | open (partly done) | No CSP or security headers, inline script/style, no TLS in the bundle. `X-Powered-By` is disabled |
| F4 | medium | open | MongoDB has no authentication; published on `127.0.0.1:27018`; README says otherwise |
| F5 | low | open | Container and port hardening |
| F11 | low | **fixed, verified** | The wrong-token throttle also blocked a valid token (part 2, the hook's request cap, is in the hook's review) |
| F12 | low now, medium once public | open | `auto-pr.yml`: script injection through the branch name, unpinned action, broad permissions |
| F13 | low | open | `.gitignore` is too narrow for a public repository |
| F18 | low | **new, open** | A broken percent-encoding in a route parameter gives a 500 and a log line |
| F6 | info | **fixed, verified** | `safeUrl()` bypass via tab or newline |
| F7 | info | open | Test and personal helper material in the repo and image |
| F8 | privacy | open | `Referer` leaks to the image host |
| F15 | info | open | `http:` and private-network image URLs are accepted |
| F19 | info | **new** | The endpoint loader runs any `.js` file in `endpoints/` with full database access |

Findings that concern a single hook (F9, F10, F11 part 2, F14, F16, and the trigger for F18) are in that hook's own `SECURITY_REVIEW.md`; run `ls endpoints/hooks/*/SECURITY_REVIEW.md` to find them.

No critical issue was found. Apart from F17, nothing found is exploitable without a stolen secret or access to the host, and the repository contains no secrets or personal data (section 5).

## 5. Is it safe to make the repository public?

### 5.1 Result for the snapshot reviewed

**No credentials, tokens, keys or personal data were found in the 34 files reviewed.**

| Check | Result |
|-------|--------|
| Secret patterns (AWS, GitHub, Slack and API-key styles, JWTs, private-key blocks, credentialed connection strings, a webhook URL with a 32-hex secret path, `password/secret/token = value`) across all text files | No matches |
| Credential files (`.env*`, `*.pem`, `*.key`, `*.sqlite`, `*.bak`) | Only `.env.example`, whose `API_TOKEN=` is empty |
| Emails, phone numbers, IP addresses, home-directory paths | None. Only `127.0.0.1` (compose) |
| Hostnames in code and docs | `bitwisethought.net` (the site's own public address), `example.com` placeholders, and two public image URLs used by helper scripts (`thumb.wikimedia.org`, `anthropocenemagazine.org`) |
| Images (`public/img/*.png`, `public/test/teapot.png`) | Byte-identical to the versions checked in review 2, which carry only structural PNG chunks (no EXIF, GPS, author or software tags) |
| Names or account names in code or docs | None |

The repository also has a test (`test/repo-hygiene.test.js`) that runs this kind of scan on every `npm test`, so a secret added later fails the build.

### 5.2 What this review could not check (do these before going public)

1. **Git history.** The archive has no `.git` directory (only commit id `3e691b1`), so old commits, deleted files, other branches and tags were not reviewed. Making a repo public exposes all of them. Scan the full history from a full clone:

```sh
gitleaks detect --source . --log-opts="--all" -v
trufflehog git file://. --only-verified
git log --all --diff-filter=A --name-only --format= | grep -Ei '(^|/)\.env|\.pem$|\.key$|secret|token|id_rsa|\.sqlite$|\.bak$'
git log --all -p -S'API_TOKEN=' -- . ':!.env.example' | grep -E '^[+-]API_TOKEN=.+'
git log --all -p -S'/hooks/' | grep -E '/hooks/[a-z0-9_-]+/[0-9a-f]{32}'
```

2. **Everything on GitHub outside the code.** Issues, pull requests and comments, wiki, releases, packages and old GitHub Actions run logs become visible when a repo is made public. Skim them for pasted tokens, webhook URLs, server addresses or logs.
3. **Rotate as insurance.** If anything secret was ever committed or pasted, or if F17 was reachable from the internet, change `API_TOKEN` in `.env` (then `docker compose up -d`) and rotate any secret URL a hook generated (each hook's `README.md` says how), restart the app, and update the URL wherever it is registered. History rewriting does not undo exposure once a repo has been public.
4. **The real `.env` and the live database** were not provided and not reviewed.

### 5.3 What publishing the code changes

- The default `API_ENDPOINT`, the format of a hook's secret path and the endpoint loader become public knowledge. That is acceptable: protection comes from the token and the random paths, not from obscurity. It does mean the throttle and resource findings (F2, F11 and the hook findings about disk use and request caps) are easier to target, so fix those first.
- `README.md` and `.env.example` contain the real domain `bitwisethought.net`. That is the public site address, not a leak.
- This review file: see the notice at the top. `FUTURE_IDEAS.md` and `endpoints/README.md` are fine to publish.
- `scripts/h_*.sh` and `scripts/clean_dl.sh` are personal helpers (`clean_dl.sh` runs `rm ~/Downloads/*.zip`). They hold no secrets, but they do not belong in a public repo (F7).

### 5.4 Checklist before switching the repository to public

- [ ] F17 resolved (the compose file must not publish a database console).
- [ ] Full-history secret scan is clean (5.2 step 1).
- [ ] Issues, PRs, wiki, releases and Actions logs skimmed (5.2 step 2).
- [ ] F12 done (workflow), F13 done (`.gitignore`), F7 done (helper scripts).
- [ ] This `SECURITY_REVIEW.md` removed from the public tree or reduced to resolved items.
- [ ] GitHub settings: secret scanning and push protection, Dependabot alerts and security updates, private vulnerability reporting; protect `main` (require pull requests, block force pushes); default workflow token permission set to read-only; approval required for workflows from outside contributors; two-factor authentication on the owner account.
- [ ] Optional: a `SECURITY.md` saying how to report vulnerabilities, and a `LICENSE`.

## 6. Findings

Severity is relative to server exposure. Each finding gives status, location, problem, fix and how to verify. Where a test exists, it is named: tests for unfixed findings are skipped by default and are run with `RUN_PENDING=1 npm test`; when you fix a finding, delete its `pending("Fnn")` option so the test always runs. Code snippets are suggestions and were not run unless stated.

### F17 (high, NEW): MongoDB web console published on all interfaces

- Location: `docker-compose.yml`, service `compooss`: `image: abdullahmia/compooss:latest`, `ports: ["6969:3000"]`, `depends_on: mongo`. It is not mentioned in `README.md`, `FUTURE_IDEAS.md` or `.env.example`.
- What it is (from its public documentation, not run by this review): "a lightweight MongoDB database client designed to run inside your docker-compose stack during development" (github.com/abdullahmia/compooss, compooss.vercel.app). It connects with a MongoDB connection string entered in its page, can browse and edit documents, delete collections, run aggregation pipelines and open an embedded MongoDB shell. Its documentation describes no login of its own. The image is published by an individual Docker Hub account and the `latest` tag is re-pushed regularly.
- Problem 1, exposure: `"6969:3000"` publishes on every interface. Docker's published ports bypass host firewalls such as `ufw`, so unless something upstream blocks port 6969, anyone who can reach the host can use the console. MongoDB has no authentication (F4), so the console needs no credentials to reach the data either. Impact: read secrets a hook stores in the database (such as its webhook path), change or delete records and anything else stored (the public page then shows what the attacker chooses), drop the database. It does not by itself give code execution on the host.
- Problem 2, supply chain: an unpinned `:latest` image from one individual runs inside the compose network with full access to MongoDB and to the internet. If the image or the publisher's account is compromised, the next `docker compose pull` or `up --build` runs the attacker's code next to your data.
- Fix: it is a development tool, so keep it out of production.
  1. Best: put it behind a profile so it never starts by default: add `profiles: ["dev"]` to the service and start it only when wanted with `docker compose --profile dev up -d`.
  2. At minimum bind it to the local machine and reach it through an SSH tunnel: `ports: ["127.0.0.1:6969:3000"]`.
  3. Pin the image to a version and digest (for example `abdullahmia/compooss:1.20.0@sha256:<digest>`), never `:latest`.
  4. Add MongoDB authentication (F4) so a console on the network is not an open door.
  5. If port 6969 was ever reachable from outside: rotate every secret a hook stores (its README says how), look through the collections (`mind`, `background`, the old `logo_overrides` if it was never renamed, and each hook's own) for entries you did not make, and check the Mongo volume for dropped collections.
- Tests: `test/repo-hygiene.test.js` has "no helper service is published beyond the local machine" and "every image is pinned to a version, not :latest or untagged", both skipped until fixed (`pending("F17")`). A third test already passes and keeps MongoDB itself from being published on all interfaces.
- Verify: from another machine, `curl -m 5 -I http://<server>:6969` fails; `docker compose config` shows the loopback binding or the profile.

### F1 (medium, open): no lockfile; `npm install` floats dependency versions

- Location: `Dockerfile` (`COPY package.json ./` then `npm install --omit=dev`), `package.json`. The repository has no `package-lock.json`.
- Problem: every build resolves the newest version inside each `^` range, so a compromised release would be pulled in automatically, and install scripts run.
- Fix: commit `package-lock.json` (`tests-and-ci.zip` includes one) and change the Dockerfile:

```dockerfile
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
```

- Optional: pin base images by digest (`node:20-alpine@sha256:...`, `mongo:7@sha256:...`) and let Dependabot propose updates.
- Status of dependencies today: `npm audit --omit=dev` reports 0 vulnerabilities (express 4.22.3, mongodb 6.22.0, multer 2.5.0, busboy 1.6.0, serve-static 1.16.3, send 0.19.2, body-parser 1.20.9, qs 6.16.2). The new dev-only test tooling (`c8`) has 4 moderate advisories in its file-matching dependencies; they do not reach the Docker image.
- Verify: `docker compose build` succeeds; `npm ci` fails if the lockfile and `package.json` disagree.

### F2 (medium, open, improved): public endpoints query MongoDB on every request

- Location: `endpoints/logo.js` (`GET /api/logo`), and any other public endpoint that reads the database (a hook's review lists its own).
- Improved since review 2: `/api/logo` now asks only for records that can still be live (`expiry > now`, plus string-typed expiries), uses an `expiry` index, and stops after 500 examined records, so a large pile of expired records is no longer read. (Test: "asks the database for live records only".)
- Still open: both endpoints are unauthenticated and uncached on the server, so a flood of requests is multiplied into database queries (pool maximum 10). The 500-record cap also means 500 or more newer records with unusable URLs hide an older good one; that needs database write access and is informational.
- Fix: cache the latest usable record for a few seconds in memory. **Cache the record, not the `active` verdict**, so expiry is still evaluated against the current time on every request. Invalidate the cache from every path that writes a record (`mind.js`, `background.js` and any hook) through a small shared module in `lib/` or a hook on `ctx` (endpoint files should not require each other). De-duplicate in-flight lookups. `FUTURE_IDEAS.md` describes the same design.

```js
let cache = { at: 0, found: null, inflight: null };
async function cachedNewestUnexpired() {
  if (Date.now() - cache.at < 2000) return cache.found;
  cache.inflight ||= newestUnexpired(new Date())
    .then((found) => { cache = { at: Date.now(), found, inflight: null }; return found; })
    .catch((err) => { cache.inflight = null; throw err; });
  return cache.inflight;
}
```

  After caching, re-check `found.expiry > new Date()` on each request before answering. Also rate-limit at the reverse proxy.
- Test: `test/server-logo.test.js` "answers repeated requests within a second from memory" (skipped, `pending("F2")`).

### F3 (medium, open, partly done): no CSP or security headers; inline script and style; no TLS in the bundle

- Location: `server.js` (no header middleware), `public/index.html` (inline `<script>` and `<style>`, now larger because of the hover label), compose (plain HTTP on 8181).
- Done: `app.disable("x-powered-by")`.
- Still open: no `Content-Security-Policy`, `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`/`frame-ancestors` or `Strict-Transport-Security` on the page.
- Fix, step 1: move the inline script to `public/app.js` and the inline style to `public/style.css`. This is required for a strict CSP. Step 2: add before the endpoint router in `server.js`:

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

- `img-src 'self' https:` keeps the accepted behaviour (remote HTTPS images, same-origin images, the CSS mask) and blocks `http:` and `data:` images. The hover label draws the logo images onto a canvas, but only same-origin images, so it is not affected. Test in a browser that the logo, the brain mask, the hover label and any image a hook serves still render with no CSP violations.
- Step 3: terminate TLS in a reverse proxy (Caddy or nginx) and add HSTS there. The bearer token and any secret URL both travel in plain text over HTTP otherwise.
- Tests: `test/server.test.js` "sends a Content-Security-Policy..." and "sends nosniff and a no-referrer policy" (skipped, `pending("F3")`).

### F4 (medium, open): MongoDB has no authentication and is published on the host

- Location: `docker-compose.yml`, service `mongo`: `ports: ["127.0.0.1:27018:27017"]`, no credentials. `README.md` lines 14 and 15 still say Mongo "is not exposed to the host unless you uncomment the `ports` block" (stale).
- Problem: any local user or process on the host, anything that can reach `127.0.0.1`, and (since F17) the console on port 6969 can read and write the database, including any secrets a hook stores. Port 27018 on loopback is not reachable from the internet; with F17 fixed this is a defense-in-depth gap.
- Fix: (a) remove the `ports` block unless you need it and correct the README; (b) enable authentication: set `MONGO_INITDB_ROOT_USERNAME` and `MONGO_INITDB_ROOT_PASSWORD` from an uncommitted env file, create an app user with `readWrite` on `bitwisethought` only, and use it in `MONGO_URI`. These variables only apply when the data volume is first initialised; for an existing `mongo-data` volume create the user manually with `mongosh`. Keep any host port binding on `127.0.0.1`.
- Test: `test/repo-hygiene.test.js` "MongoDB requires a login" (skipped, `pending("F4")`).

### F9 (medium if a hook's secret URL leaks, open): webhook uploads can fill the server's disk

- Location: `docker-compose.yml`, service `bitwisethought-net`: `ports: ["${APP_PORT:-8181}:8181"]` publishes on all interfaces; the container is writable and keeps all Linux capabilities.
- Fix:

```yaml
bitwisethought-net:
  read_only: true
  cap_drop: [ALL]
  security_opt: ["no-new-privileges:true"]
  ports:
    - "127.0.0.1:8181:8181"   # only the reverse proxy is public
```

  The app does not write to disk; add `tmpfs: [/tmp]` if something needs a writable path. A read-only container also makes F19 safer (code in `endpoints/` cannot be altered from inside). `API_TOKEN` is a container environment variable, so anyone with Docker access can read it with `docker inspect`; treat Docker access as admin access.
- Test: `test/repo-hygiene.test.js` "the app container is read-only, drops capabilities and cannot gain privileges" (skipped, `pending("F5")`).

### F11 (low, FIXED and verified): the wrong-token throttle could lock out the owner

- Review 1 found that `requireToken()` checked the per-IP failure counter before the token, so after 10 wrong tokens even the correct token from that address got 429. Behind a reverse proxy without `TRUST_PROXY`, every client shares the proxy's address, so anyone sending 10 bad requests could lock the owner out of both record endpoints.
- Now: `requireToken()` in `lib/record-api.js` accepts a correct token first and never throttles it. Only wrong (or missing or malformed) tokens are counted; once an address has used up 10 in a minute, further wrong tokens get 429 with the real seconds left in `Retry-After`. One counter covers both record endpoints. The counter is a `createWindowLimiter` from `lib/rate-limit.js`, a factory shared with the hook budgets, with its own tests (`rate-limit.test.js`).
- Consequence to know about: the throttle no longer slows guessing at all (a guess is checked whatever the address has done); it only keeps strangers' wrong guesses from flooding the log. The protection is the token's strength: the app requires 32 characters, and `openssl rand -hex 32` gives 256 bits.
- `TRUST_PROXY` is documented in `README.md` and `.env.example` as the exact number of proxies (for example `1`), never `true`.
- Tests: `server-ratelimit.test.js` (correct token accepted from a throttled address, on either endpoint; correct tokens not counted; a flood from a shared address cannot lock the owner out; missing and malformed tokens count as wrong). Deliberately breaking the order or counting correct tokens makes them fail. Part 2 of F11 (the hook's request cap) is in that hook's own review.


### F12 (low now, medium once the repo is public, open): GitHub Actions `auto-pr.yml`

- Location: `.github/workflows/auto-pr.yml` (unchanged since review 1).
- Problem 1, script injection: `${{ github.ref_name }}` is pasted into the shell script in four places. Git branch names may contain `$`, `(`, `)`, `;`, `"`, backticks, `|` and `&` (but not spaces, so `${IFS}` is used instead), so a crafted branch name can run commands in the job, with a token that has `contents: write` and `pull-requests: write`. Exploiting it requires permission to push a branch, so the risk is low for a private repo with one owner and rises if you add collaborators or one account is compromised.
- Problem 2: `contents: write` is broader than needed to open a pull request. Problem 3: `actions/checkout@v5` is a movable tag.
- Also note: a pull request created with the default `GITHUB_TOKEN` does not start other workflows (a GitHub rule), so the test workflow does not run on the PR that this workflow opens; it runs on the next push to that branch.
- Fix: pass the value through an environment variable, reduce permissions, pin actions to a commit id:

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

- Test: `test/repo-hygiene.test.js` "the auto pull request workflow follows them too" (skipped, `pending("F12")`). The same file already checks that `tests-node.yml` has no expressions in `run:` scripts, pins every action to a commit id and declares permissions.

### F13 (low, open): `.gitignore` is too narrow for a public repository

- Location: `.gitignore` ignores `.env`, `node_modules/`, `*.zip` (and, with the test suite, `coverage/` and `junit.xml`). `.dockerignore` already excludes `.env.*`, but `.gitignore` does not, so `.env.local`, `.env.production`, `.env.bak` and similar would be committed.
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
coverage/
junit.xml
```

  Also enable GitHub push protection (section 5.4) and consider a pre-commit secret check (`gitleaks protect --staged`).
- Test: `test/repo-hygiene.test.js` "also ignores .env.local, .env.production and similar" (skipped, `pending("F13")`).

### F18 (low, open): a broken percent-encoding in a route parameter gives a 500 and a log line

- Location: `server.js`'s last-resort error handler, for any route that has a parameter (the routes live in hooks).
- Problem: a request such as `/<route>/%E0%A4%A` makes Express fail to decode the route parameter before the handler runs,
  and the generic handler answers `500 {"error":"Internal error"}` and logs `Unhandled error: Failed to decode param '...'`.
  Nothing internal leaks (tested), but a client mistake is reported as a server error, and anyone can fill the log with such lines.
- Fix: in `server.js`'s final error handler, answer 400 for errors Express marks as client errors: `const status = err && (err.status || err.statusCode); if (status >= 400 && status < 500) return res.status(status).json({ error: "Bad request" });` and do not log those.
- Tests: each hook that has a route with a parameter tests this in its own folder; the skipped one (`pending("F18")`) turns green when this is fixed.

### F6 (informational, FIXED and verified): `safeUrl()` bypass

- Review 1 found `/\t/evil.com/x.png` passed the old regex and resolved to `https://evil.com/x.png` in browsers.
- Now: `lib/record.js` `normalizeUrl()` rejects whitespace, control characters, backslashes, protocol-relative `//` URLs, non-http(s) schemes and embedded credentials, and `seed.js`, the records API and `endpoints/logo.js` share it. Covered by tests in `record.test.js`, `server-logo.test.js` and `server.test.js` (about 40 inputs). Still accepted by design: `http:` URLs (F15), and spellings the URL parser reads as an ordinary external URL (for example `https:evil.example/x.png`, which `GET /api/logo` hands out in canonical form).

### F7 (informational, open): test and personal material in the repo and image

- Location: `public/test/teapot.png` (publicly served), `scripts/test-image.sh` and bash in the image (`apk add bash`), and personal helpers `scripts/h_*.sh` (now five, including `h_thinking-day.sh`) and `scripts/clean_dl.sh`.
- Problem: extra surface in the production image, and personal workflow scripts that do not belong in a public repo (`clean_dl.sh` deletes `~/Downloads/*.zip`; `h_update.sh` assumes a local path layout; `h_thinking-day.sh` links a third-party image).
- Fix: move the helpers out of the repo (or into an ignored `local/` folder); optionally exclude `public/test/` from production builds and convert the scripts to `sh` so `apk add bash` can go.

### F8 (privacy only, open): `Referer` leaks to the image host

- Location: `public/index.html` script. Fix: `thoughtImg.referrerPolicy = "no-referrer";` before setting `src`; the `Referrer-Policy` header in F3 covers it too.

### F15 (informational, open): `http:` and private-network image URLs are accepted

- Location: `lib/record.js`. `http://169.254.169.254/latest` is accepted. Because the browser, not the server, loads the image, this cannot reach the server's own network. It does let a record make each visitor's browser send a GET request to an address on the visitor's own network (blind), and `http:` images cause mixed-content blocking on an HTTPS page. It needs write access to records.
- Fix (optional): allow `https:` only, and rely on the CSP from F3 (`img-src 'self' https:`).

### F19 (informational, NEW): the endpoint loader runs any `.js` file in `endpoints/` with full database access

- Location: `lib/endpoints.js`, `ctx` in `server.js` (`ctx.db`, `ctx.collection()`, `ctx.mind()`, `ctx.background()`), `README.md` and `endpoints/README.md` (which suggest bind-mounting `./endpoints`).
- What is good: only regular `.js` files are loaded (symbolic links, `_` and `.` names, `node_modules`, `*.disabled` and other extensions are skipped; tested), a failing file cannot take the site down or leave stray routes, route clashes are refused with secrets masked in the message, and only `ctx.fatal()` stops the server. Because the Dockerfile copies `endpoints/` as root and the app runs as `node`, a compromised app process cannot add or change endpoint files in the image.
- What to know: anyone who can write a `.js` file into the folder gets code execution inside the container, with the database connection and all environment variables (including `API_TOKEN`). That is the intended design, so the folder must be as protected as the source code. Specifically: do not bind-mount `./endpoints` into a production container from a location other users can write; prefer rebuilding the image; add `read_only: true` (F5). An endpoint can also add middleware (`router.use(...)`) that applies to every request after it, and the loader's conflict check only compares routes, not middleware. A failed endpoint is skipped, so a security-relevant endpoint that fails to load leaves the site running without it; read the `failed` lines in the startup log after changes.
- Tests: `test/endpoints-loader.test.js` (29 tests) covers file discovery, ignored names and test folders, symlinks, `enabled()`, isolation of failures, route conflicts, fatal errors and the startup summary.
- Test files beside endpoints: the loader never loads `*.test.js` or anything inside a folder named `test`, `tests` or `__tests__`, and `.dockerignore` keeps them out of the image (`endpoints/**/*.test.js`, `endpoints/**/test/**`), so the tests a hook keeps in its own `test/` folder are neither run as endpoints nor shipped. `test/repo-hygiene.test.js` checks both, and that every folder under `endpoints/hooks/` holds its endpoint, its tests and a README.

## 7. Suggested order of work

Right away:

1. F17: stop or profile-gate `compooss`, bind anything left to `127.0.0.1`, pin the image. If it was reachable, rotate every secret a hook stores and inspect the database.

Before making the repository public:

2. Section 5.2: scan full git history, skim issues/PRs/Actions logs.
3. F13 (`.gitignore`), F12 (workflow), F7 (move helper scripts), remove or trim this file from the public tree, and set the GitHub options in 5.4.

For the running server (these do not block publishing, but publishing makes them easier to target):

4. F4 (Mongo authentication, remove the Mongo port, fix the README line), and the findings in each hook's own review (disk use).
5. F1 (lockfile and `npm ci`) and F2 (caching).
6. F3 (move inline code to files, CSP and headers, TLS at the proxy), then F8 and F5.
7. F18, F15 and the informational findings in the hooks' reviews (optional hardening).

## 8. Out of scope

- Host OS, firewall, reverse proxy and TLS configuration (none are in the project).
- The real `.env`, the live database contents, and backups.
- Git history and GitHub-hosted content (section 5.2).
- The `compooss` image itself: its behaviour is described from public documentation only; it was not run or inspected.
- Who has `docker compose exec` or Docker access on the host. That access equals the ability to write any record and read `API_TOKEN`.
- Penetration testing of a live deployment, and the external services the hooks talk to.

## 9. Notes for an LLM making these changes

- Preserve the fail-safe default (`{active:false}` on any error) and the server-clock expiry check.
- Preserve support for external image URLs and same-origin images (owner decision, section 3). Do not add server-side requests to user- or database-controlled URLs.
- Keep one shared URL rule (`lib/record.js` `normalizeUrl`) for the API, `seed.js`, every hook that writes records and the page read path.
- Endpoint files use only `ctx` and `lib/`, never each other. Wrap async handlers with `ctx.util.safe`. Never print secrets in logs or error messages; a hook may print its own secret URL only where the owner has asked for it (its README says where).
- Never log the API token.
- A CSP change must be tested in a browser (logo, brain mask, hover label, and any image a hook serves). Update `FUTURE_IDEAS.md` if the script moves to `public/app.js`.
- Update `README.md` when behaviour changes (for example the Mongo `ports` note in F4 and the missing `compooss` description in F17).
- Each hook has its own folder under `endpoints/hooks/` holding its endpoint, a `test/` folder with its tests, a README and its settings example. Put a hook's tests there, not in the root `test/`; the loader ignores test files and folders and `.dockerignore` keeps them out of the image. Nothing outside a hook's folder may mention the hook by name (`test/hook-folders.test.js` enforces it), so hook-specific findings go in the hook's own `SECURITY_REVIEW.md`.
- Tests: `npm test` must stay green. When you fix a finding that has a skipped test, remove its `pending("Fnn")` so it runs for good; `RUN_PENDING=1 npm test` lists what is still open. The pending tests that fail today are: F2, F3 (2), F4, F5, F12, F13, F17 (2), F18.
- After changes: run `docker compose up -d --build`, load `/`, add a record with `docker compose exec bitwisethought-net ./add-record.sh "<https-url>" 30s`, confirm the image appears and then reverts after expiry, exercise each hook as its README describes, and read the `Endpoints (endpoints/):` lines in the startup log for any `failed`.
