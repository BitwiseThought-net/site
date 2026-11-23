# SECURITY_REVIEW.md

Security review of `bitwisethought-site`, written for an LLM or developer who will implement the fixes. Reviewed 2026-11-16 from the source in the project zip (static review plus two small local tests, noted below).

## 1. Project summary

- Stack: Node 20 (alpine), Express 4, MongoDB 7, Docker Compose.
- Files reviewed: `server.js`, `seed.js`, `public/index.html`, `Dockerfile`, `docker-compose.yml`, `package.json`, `.dockerignore`, `add-record.sh`, `test-teapot.sh`, `README.md`.
- Behaviour: a static logo page. On load, the browser calls `GET /api/logo`. The server reads the newest document (`sort _id desc, limit 1`) from MongoDB collection `logo_overrides`, checks `expiry` against the server clock, and returns `{active, url, expiry}`. If active, the browser loads `url` into an `<img>` inside the logo. Records are written only by the owner via `seed.js` / `add-record.sh` (run with `docker compose exec`).

## 2. Threat model and owner decisions

- Primary goal: the webapp must not expose or endanger the owner's **server**.
- **Decided by owner (do not "fix"):** the visitor's browser loading a remote image URL is acceptable. Do not remove support for external image URLs and do not proxy the images through the server. Tracking or IP exposure of visitors to the image host is accepted.
- Trust boundary: data in MongoDB is trusted only because nobody else can write to it. Several fixes below exist to keep that true or to limit damage if it stops being true.

## 3. Verified safe (no change needed)

- **No SSRF.** The server never fetches the stored URL. It only returns it as a string. Do not add server-side fetching of the image (validation, thumbnails, proxying) without a full SSRF design (allowlist, DNS pinning, private-range blocking).
- **No XSS sink.** The URL is assigned only to `img.src`. There is no `innerHTML`, `eval`, or inline event handler fed by data. `javascript:`, `data:`, `file:` and `ftp:` URLs are rejected by `safeUrl()` (tested).
- **No NoSQL injection.** The query is `find().sort({_id:-1}).limit(1)` and takes no request input.
- **Static serving is safe.** `express.static` blocks path traversal and ignores dotfiles. There is no directory listing.
- **Dependencies:** `npm audit --omit=dev` reported 0 vulnerabilities on 2026-11-16 (express 4.22.3, mongodb 6.22.0, serve-static 1.16.3, send 0.19.2).
- **Container basics:** the app runs as non-root (`USER node`). Mongo is not published to the host. The Dockerfile copies explicit files only, so `.env` and `.git` are not copied.
- **Fail-safe behaviour:** DB errors, malformed or expired records, and image load failures all fall back to the default logo.

## 4. Findings

Severity is relative to server exposure. Each finding gives a location, the problem, a fix, and how to verify.

### F1 (medium): no lockfile, floating dependency versions

- Location: `Dockerfile`, `package.json`. There is no `package-lock.json` in the project.
- Problem: `npm install` resolves the newest versions inside the `^` ranges at every build. A compromised release would be pulled in automatically.
- Fix: generate and commit `package-lock.json` (`npm install --package-lock-only`). Change the Dockerfile:

```dockerfile
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
```

- Optional: pin the base images by digest (`node:20-alpine@sha256:...`, `mongo:7@sha256:...`).
- Verify: `docker compose build` succeeds. `npm ci` fails if the lockfile and `package.json` disagree.

### F2 (medium): unauthenticated endpoint causes a DB query on every request

- Location: `server.js`, `app.get("/api/logo")`. The response is `no-store` and queries MongoDB each time.
- Problem: anyone can multiply requests into MongoDB queries. The pool is capped at 10, so a flood causes latency and failures.
- Fix: cache the latest document for a few seconds in memory. **Keep the expiry check outside the cache** so it still runs against the current time on every request.

```js
let cache = { at: 0, doc: null };
async function latestDoc() {
  if (Date.now() - cache.at < 5000) return cache.doc;
  cache.doc = await client.db(DB_NAME).collection(COLLECTION)
    .find().sort({ _id: -1 }).limit(1).next();
  cache.at = Date.now();
  return cache.doc;
}
```

  Use `latestDoc()` in the handler in place of the inline query. In the `catch` path keep returning `{active:false}`.
- Also: rate-limit at the reverse proxy (see F3). Optionally add `express-rate-limit` if no proxy is used.
- Verify: with a 5s TTL, repeated requests within the window log or produce only one DB query. A record that expires is reported inactive on the next request even while its document is cached.

### F3 (medium): no TLS, no security headers, no CSP

- Location: `server.js` (no header middleware), `public/index.html` (inline `<script>` and `<style>`), compose (plain HTTP on 8181).
- Problems: Express sends `X-Powered-By`. There is no CSP, `nosniff`, or referrer policy. TLS is not handled by the app.
- Fix, step 1: move the inline `<script>` to `public/app.js` and the inline `<style>` to `public/style.css`, and reference them from `index.html`. This is required for a strict CSP.
- Fix, step 2: add middleware in `server.js` before the routes and static handler:

```js
app.disable("x-powered-by");
app.use((req, res, next) => {
  res.set({
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' https:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer"
  });
  next();
});
```

- `img-src 'self' https:` preserves the accepted behaviour (remote HTTPS images) while blocking `http:` and `data:` images. The CSS mask (`url(img/bits.png)`) is same-origin. Confirm in a browser that the logo and the masked image still render.
- Fix, step 3: terminate TLS in a reverse proxy (Caddy or nginx) and apply request rate limits there. Add HSTS at the proxy.
- Verify: `curl -I` shows the headers and no `X-Powered-By`. The browser console shows no CSP violations on a normal page load or when a record with an HTTPS image is active.

### F4 (low): MongoDB has no authentication

- Location: `docker-compose.yml`, `mongo` service and `MONGO_URI`.
- Problem: it is reachable only on the compose network today, but any compromised container, or a later port mapping such as `"27017:27017"`, gives full DB access. Tampering with the DB is how an attacker would change which image visitors load.
- Fix: set `MONGO_INITDB_ROOT_USERNAME` and `MONGO_INITDB_ROOT_PASSWORD` from an env file that is not committed. Create an app user with only `readWrite` on database `bitwisethought`, and put its credentials in `MONGO_URI` for the `app` service.
- Caveats: the `MONGO_INITDB_*` variables only apply when the data volume is first initialised. For an existing `mongo-data` volume, create the user manually with `mongosh`. `seed.js` runs inside the app container and needs `readWrite`, which this user has. Keep any host port binding on `127.0.0.1` only.
- Verify: an unauthenticated `mongosh` connection cannot read the data. The app still serves `/api/logo` and `add-record.sh` still inserts.

### F5 (low): container and port hardening

- Location: `docker-compose.yml`, `app` service.
- Fix:

```yaml
app:
  read_only: true
  cap_drop: [ALL]
  security_opt: ["no-new-privileges:true"]
  ports:
    - "127.0.0.1:8181:8181"   # only the reverse proxy is public
```

- The app does not write to disk. If something needs a writable path, add `tmpfs: [/tmp]`.
- Docker-published ports bypass `ufw` and similar host firewalls, so bind to `127.0.0.1` when a reverse proxy sits in front.
- Verify: the app starts and serves pages. `docker compose exec bitwisethought-net touch /x` fails.

### F6 (informational): `safeUrl()` can be bypassed

- Location: `server.js`, `safeUrl()`.
- Problem: the regex `^\/(?!\/)[^\\]*$` only checks that the second character is not `/`. The input `"/\t/evil.com/x.png"` (also `\n` and `\r`) passes. Browsers strip tabs and newlines, so it resolves to `https://evil.com/x.png`. Tested with the WHATWG URL parser. Impact is nil under the current threat model, because external HTTPS URLs are already allowed. It still means the function does not do what its comment says. `seed.js` is stricter (`[^\\\s]`) and the two should match.
- Additional gaps: `http:` URLs are allowed, which causes mixed content on an HTTPS site. URLs with embedded credentials (`https://user:pass@host`) are accepted.
- Fix: replace with the following, and make `seed.js` use the same rule:

```js
function safeUrl(value) {
  const str = String(value);
  if (/[\u0000-\u0020\u007f\\]/.test(str)) return null;   // control chars, whitespace, backslash
  if (/^\/(?!\/)/.test(str)) return str;                  // site-relative path
  try {
    const u = new URL(str);
    return u.protocol === "https:" && !u.username && !u.password ? u.href : null;
  } catch { return null; }
}
```

- If `http:` must still be allowed, drop the protocol restriction to `http:` or `https:`.
- Verify: `/test/teapot.png` accepted. `//evil.com/x.png`, `/\t/evil.com/x.png`, `/\n/evil.com/x.png`, `javascript:alert(1)`, `data:...` and `https://u:p@evil.com/x.png` all rejected. `https://example.com/a.png` accepted.

### F7 (informational): test and admin material in the production image

- Location: `public/test/teapot.png`, `test-teapot.sh`, `add-record.sh`, `seed.js`, `apk add bash` in the Dockerfile.
- Problem: the teapot image is publicly reachable, and admin tooling plus bash are present in the runtime image. Anyone with code execution in the container already has DB access, so this is not a new capability. It is extra surface.
- Fix (optional): exclude `public/test/` and `test-teapot.sh` from production builds. If the scripts are converted to `sh`, `apk add bash` can be removed. `add-record.sh` and `seed.js` can stay if `docker compose exec bitwisethought-net ./add-record.sh` remains the workflow.

### F8 (privacy only): Referer leaks to the image host

- Location: `public/index.html` script (becomes `public/app.js` after F3).
- Fix: set `thoughtImg.referrerPolicy = "no-referrer";` before assigning `thoughtImg.src`. The `Referrer-Policy` header in F3 also covers it.

## 5. Suggested order of work

1. F1 (lockfile and `npm ci`).
2. F6 (`safeUrl`, shared by `server.js` and `seed.js`).
3. F3 (move inline code to files, headers, CSP), then F8.
4. F2 (response caching).
5. F4 and F5 (compose hardening, Mongo auth).
6. F7 (optional cleanup).

## 6. Out of scope

- Host OS, firewall, reverse proxy and TLS configuration (not in the project).
- Backups and Mongo data retention.
- Who has access to `docker compose exec` on the host. That access equals the ability to write any record.
- Penetration testing of a running deployment.

## 7. Notes for an LLM making these changes

- Preserve the fail-safe default (`{active:false}` on any error) and the server-clock expiry check.
- Preserve support for external HTTPS image URLs (owner decision, see section 2).
- Do not introduce server-side requests to user- or DB-controlled URLs.
- Keep `server.js` and `seed.js` URL validation identical.
- After changes, run the app with Docker Compose, load `/`, add a record with `./add-record.sh <https-url> 30s`, and confirm the image appears and then reverts after expiry.
