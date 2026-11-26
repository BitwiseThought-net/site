"use strict";
// Dynamic endpoint loader. server.js points it at a folder; it never needs to know the files in it.
//
//   - Every "*.js" file in the folder (and its subfolders) is an endpoint.
//   - Drop a file in to add an endpoint; delete it to remove it; rename it to anything that does not
//     end in ".js" (e.g. "example.js.disabled") to disable it. Names starting with "_" or "." are ignored
//     (use "_helpers.js" for shared code that is not an endpoint), and so is a whole folder whose name
//     starts with "_" (rename "example" to "_example" to switch off everything in it).
//   - Tests are never endpoints: "*.test.js" files are skipped, and so is everything inside a folder named
//     "test", "tests" or "__tests__", so an endpoint's tests can sit in its own folder
//     (endpoints/hooks/example/example.js with endpoints/hooks/example/test/*.test.js beside it).
//   - Files load in alphabetical order of their relative path (prefix with 10-, 20- ... to control it).
//
// An endpoint file exports:
//   register(router, ctx)   required. May be async. Add routes to `router` (an express.Router).
//   enabled(ctx)            optional. Return false, or a string explaining why, to switch it off.
//
// A failing endpoint is reported and skipped; the site and the other endpoints keep running. To stop
// the whole server instead (for a configuration mistake), throw ctx.fatal("message") from register().

const fs = require("fs");
const path = require("path");
const express = require("express");

const TEST_FOLDERS = new Set(["test", "tests", "__tests__"]);

// All files below `dir` as relative paths with "/" separators, sorted; skips "." and "_" names and "*.test.js".
function walk(dir, rel = "") {
  const out = [];
  for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name.startsWith("_") || entry.name === "node_modules") continue;
    if (entry.name.endsWith(".test.js")) continue; // tests that live beside their endpoint
    if (entry.isDirectory() && TEST_FOLDERS.has(entry.name)) continue; // ... or in a test folder of their own
    const r = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...walk(dir, r));
    else if (entry.isFile()) out.push(r);
  }
  return out.sort();
}

function discover(dir) {
  if (!fs.existsSync(dir)) return [];
  return walk(dir).flatMap((rel) => {
    if (rel.endsWith(".disabled")) return [{ rel, kind: "disabled-file" }];
    if (rel.endsWith(".js")) return [{ rel, kind: "endpoint" }];
    return []; // anything else (README.md, .bak, .txt ...) is not an endpoint
  });
}

const redact = (s) => String(s).replace(/[0-9a-f]{16,}/gi, "…"); // never print secret path segments

function routesOf(router) {
  const found = [];
  for (const layer of router.stack) {
    if (!layer.route) continue;
    for (const method of Object.keys(layer.route.methods)) {
      const p = String(layer.route.path).replace(/\/+$/, "").toLowerCase() || "/";
      found.push(`${method.toUpperCase()} ${p}`);
    }
  }
  return found;
}

async function loadEndpoints({ dir, router, ctx, log = console }) {
  const results = [];
  const claimed = new Map(); // "METHOD /path" -> file that owns it

  for (const { rel, kind } of discover(dir)) {
    if (kind === "disabled-file") {
      results.push({ rel, status: "disabled", reason: "renamed to .disabled" });
      continue;
    }

    let mod;
    try {
      mod = require(path.join(dir, rel));
    } catch (err) {
      results.push({ rel, status: "failed", reason: `could not load: ${err.message.split("\n")[0]}` });
      continue;
    }
    if (!mod || typeof mod.register !== "function") {
      results.push({ rel, status: "failed", reason: "does not export register(router, ctx)" });
      continue;
    }

    try {
      if (typeof mod.enabled === "function") {
        const verdict = await mod.enabled(ctx);
        if (verdict === false || typeof verdict === "string") {
          results.push({ rel, status: "disabled", reason: typeof verdict === "string" ? verdict : "enabled() returned false" });
          continue;
        }
      }

      // Each endpoint gets its own router, mounted only if register() succeeds and nothing clashes,
      // so a half-registered endpoint never leaves stray routes behind.
      const own = express.Router();
      await mod.register(own, ctx);

      const routes = routesOf(own);
      const clash = routes.find((key) => claimed.has(key));
      if (clash) {
        results.push({ rel, status: "failed", reason: `route conflict: ${redact(clash)} is already served by ${claimed.get(clash)}` });
        continue;
      }
      routes.forEach((key) => claimed.set(key, rel));
      router.use(own);
      results.push({ rel, status: "loaded", routes: routes.length });
    } catch (err) {
      if (err && err.fatal) throw new Error(`${rel}: ${err.message}`); // configuration mistake: stop the server
      results.push({ rel, status: "failed", reason: err && err.message ? err.message : String(err) });
    }
  }

  const folder = path.basename(dir);
  if (!results.length) log.log(`Endpoints (${folder}/): none found`);
  else {
    log.log(`Endpoints (${folder}/):`);
    for (const r of results) {
      const detail = r.status === "loaded" ? `(${r.routes} route${r.routes === 1 ? "" : "s"})` : `- ${r.reason}`;
      (r.status === "failed" ? log.error : log.log)(`  ${r.status.padEnd(8)} ${r.rel} ${detail}`);
    }
  }
  return results;
}

module.exports = { loadEndpoints, discover };
