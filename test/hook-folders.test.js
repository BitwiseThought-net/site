"use strict";
// The promises about endpoints/hooks/:
//
//   1. Nothing outside a hook's folder mentions the hook (by name or by requiring its code).
//   2. Removing any hook folder does not break the project: the rest of the tests still pass.
//   3. Adding a hook is just dropping its folder in: a brand-new hook folder works with no other change.
//
// Promises 2 and 3 are proved on temporary copies of the project, running the project's own tests there
// (a child `node --test`), so they cover whatever hooks exist now and any added later.

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const IS_CHILD = Boolean(process.env.HOOK_FOLDERS_CHILD); // true inside the copies made below; they skip the slow checks

const SKIP_DIRS = new Set(["node_modules", ".git", "coverage"]);
const SKIP_FILES = new Set([".env", "package-lock.json", "junit.xml"]);
const BINARY = /\.(png|jpe?g|gif|webp|ico|zip|gz|pdf)$/i;

function listHooks(root) {
  const dir = path.join(root, "endpoints", "hooks");
  if (!fs.existsSync(dir)) return []; // git does not keep empty folders, so "no hooks" often means "no hooks/ folder"
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !/^[._]/.test(e.name))
    .map((e) => e.name);
}

/** Every file under `root` as a "/"-separated relative path, skipping dependencies, reports and a developer's .env. */
function* walk(root, rel = "") {
  for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) yield* walk(root, r); }
    else if (e.isFile() && !SKIP_FILES.has(e.name)) yield r;
  }
}

/** Places outside `endpoints/hooks/<name>/` that mention the hook: in a file's path or in its text. */
function findMentions(root, name) {
  // The name must not be the tail of a longer word ("tripod" does not mention a hook called "pod").
  const pattern = new RegExp(`(?<![a-z])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i");
  const inside = `endpoints/hooks/${name}/`;
  const found = [];
  for (const rel of walk(root)) {
    if (rel.startsWith(inside)) continue;
    if (pattern.test(rel)) found.push(`${rel} (file name)`);
    if (BINARY.test(rel)) continue;
    const lines = fs.readFileSync(path.join(root, rel), "utf8").split("\n");
    lines.forEach((line, i) => { if (pattern.test(line)) found.push(`${rel}:${i + 1}`); });
  }
  return found;
}

/** Relative require("./x") / require("../x") targets in a JavaScript file, resolved to absolute paths. */
function relativeRequires(file) {
  const text = fs.readFileSync(file, "utf8");
  const targets = [];
  for (const m of text.matchAll(/require\(\s*["'](\.{1,2}(?:\/[^"']*)?)["']\s*\)/g)) targets.push(path.resolve(path.dirname(file), m[1]));
  return targets;
}

const within = (target, dir) => target === dir || target.startsWith(dir + path.sep);

/** Files that a copy of the project must not carry over. */
const copyFilter = (src) => !SKIP_DIRS.has(path.basename(src)) && !SKIP_FILES.has(path.basename(src));

function makeCopy(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `bwt-${label}-`));
  fs.cpSync(ROOT, dir, { recursive: true, filter: copyFilter });
  fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(dir, "node_modules"), "junction");
  return dir;
}

/** Run the project's own tests inside a copy. Output is returned for the failure message. */
function runSuite(dir) {
  const env = { ...process.env, HOOK_FOLDERS_CHILD: "1" };
  delete env.NODE_V8_COVERAGE; // do not mix the copy's coverage into the real run
  delete env.NODE_TEST_CONTEXT; // set by the outer test runner; left in, the copy's runner would think it is a sub-test and run nothing
  delete env.RUN_PENDING;      // judge the copy by the same rules as a normal run
  const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap"], { cwd: dir, env, encoding: "utf8", timeout: 240000, maxBuffer: 64 * 1024 * 1024 });
  const out = (r.stdout || "") + (r.stderr || "");
  const count = (key) => {
    const m = new RegExp(`^# ${key} (\\d+)`, "m").exec(out);
    if (!m) throw new Error(`the copy's test run printed no "# ${key}" line, so it did not run:\n${out.slice(-1500)}`);
    return Number(m[1]);
  };
  return { status: r.status, out, tests: count("tests"), pass: count("pass"), fail: count("fail"), skipped: count("skipped") };
}

function failedLines(out) {
  return out.split("\n").filter((l) => /^\s*not ok /.test(l)).slice(0, 15).join("\n");
}

// ---------------------------------------------------------------------------------------------------

describe("promise 1: nothing outside a hook's folder mentions the hook", () => {
  const hooks = listHooks(ROOT);

  for (const name of hooks) {
    it(`no file outside endpoints/hooks/${name}/ names it, in its path or its text`, () => {
      assert.deepEqual(findMentions(ROOT, name), [], `move these into endpoints/hooks/${name}/ or describe hooks generically`);
    });

    it(`nothing outside endpoints/hooks/${name}/ requires code from inside it`, () => {
      const dir = path.join(ROOT, "endpoints", "hooks", name);
      const problems = [];
      for (const rel of walk(ROOT)) {
        if (!rel.endsWith(".js") || rel.startsWith(`endpoints/hooks/${name}/`)) continue;
        const file = path.join(ROOT, rel);
        for (const target of relativeRequires(file)) if (within(target, dir)) problems.push(`${rel} requires ${path.relative(ROOT, target)}`);
      }
      assert.deepEqual(problems, []);
    });

    it(`endpoints/hooks/${name}/ uses only its own files, lib/ and (for tests) testlib/`, () => {
      const dir = path.join(ROOT, "endpoints", "hooks", name);
      const problems = [];
      for (const rel of walk(ROOT)) {
        if (!rel.startsWith(`endpoints/hooks/${name}/`) || !rel.endsWith(".js")) continue;
        const isTestCode = /\.test\.js$|\/_testkit\.js$|\/test\//.test(rel);
        const allowed = [dir, path.join(ROOT, "lib"), ...(isTestCode ? [path.join(ROOT, "testlib")] : [])];
        for (const target of relativeRequires(path.join(ROOT, rel))) {
          if (!allowed.some((a) => within(target, a))) problems.push(`${rel} requires ${path.relative(ROOT, target)}`);
        }
      }
      assert.deepEqual(problems, [], "a hook may use only its own folder, lib/ and, in tests, testlib/ (never another endpoint)");
    });
  }

  it("package.json has no script that points into a hook folder", () => {
    const scripts = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).scripts;
    for (const [name, cmd] of Object.entries(scripts)) assert.doesNotMatch(cmd, /endpoints\/hooks\//, `npm run ${name}`);
  });
});

describe("the checks used above really detect what they claim to", () => {
  function tempTree(files) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bwt-scan-"));
    for (const [rel, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), text);
    }
    return dir;
  }

  it("findMentions finds text, file names and settings names, in any case, but not look-alike words", () => {
    const dir = tempTree({
      "endpoints/hooks/gizmo/gizmo.js": "// the gizmo hook may say its own name",
      "README.md": "ok line\nSee the Gizmo docs\nnothing here",
      "package.json": '{"scripts": {"gizmo-url": "node x"}}',
      ".env.example": "GIZMO_MODE=on",
      "test/server-gizmo.test.js": "// a test named after it",
      "docs/notes.md": "an isogizmo and a multigizmo are different words, but a degizmo is too",
    });
    try {
      const found = findMentions(dir, "gizmo");
      assert.deepEqual(found.sort(), [".env.example:1", "README.md:2", "package.json:1", "test/server-gizmo.test.js (file name)"].sort());
      assert.deepEqual(findMentions(dir, "zzz-not-a-hook"), []);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it("relativeRequires resolves relative requires and ignores packages", () => {
    const dir = tempTree({ "a/b/x.js": 'const p = require("express");\nconst q = require("./y");\nconst r = require("../../lib/z");\nconst s = require("node:fs");' });
    try {
      const got = relativeRequires(path.join(dir, "a/b/x.js")).map((t) => path.relative(dir, t).split(path.sep).join("/"));
      assert.deepEqual(got, ["a/b/y", "lib/z"]);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it("listHooks sees hook folders, skips _ and . names, and copes with no hooks/ folder at all", () => {
    const dir = tempTree({ "endpoints/hooks/a/a.js": "", "endpoints/hooks/_off/o.js": "", "endpoints/hooks/.git/x": "", "endpoints/hooks/loose.js": "" });
    try {
      assert.deepEqual(listHooks(dir), ["a"]);
      fs.rmSync(path.join(dir, "endpoints", "hooks"), { recursive: true });
      assert.deepEqual(listHooks(dir), []);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("promise 2: removing a hook folder does not break the project", { skip: IS_CHILD && "already inside a copy" }, () => {
  const hooks = listHooks(ROOT);

  it("there is at least one hook to try this on (otherwise promise 3 is the only check)", { skip: hooks.length > 0 ? false : "no hooks installed" }, () => {
    assert.ok(hooks.length > 0);
  });

  for (const name of hooks) {
    it(`a copy of the project without endpoints/hooks/${name}/ passes the rest of the tests, and no hook folder left behind is damaged`, () => {
      const dir = makeCopy("without");
      try {
        fs.rmSync(path.join(dir, "endpoints", "hooks", name), { recursive: true });
        const hooksDir = path.join(dir, "endpoints", "hooks");
        if (fs.readdirSync(hooksDir).length === 0) fs.rmdirSync(hooksDir); // git would not keep the empty folder
        assert.ok(!fs.existsSync(path.join(hooksDir, name)));

        const result = runSuite(dir);
        assert.equal(result.status, 0, `exit ${result.status}\n${failedLines(result.out)}\n${result.out.slice(-1500)}`);
        assert.equal(result.fail, 0, failedLines(result.out));
        assert.ok(result.pass > 150, `only ${result.pass} tests passed in the copy`);
      } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    });
  }

  it("a copy with the whole endpoints/hooks/ folder gone still serves the logo (nothing in the core expects hooks)", () => {
    const dir = makeCopy("nohooks");
    try {
      fs.rmSync(path.join(dir, "endpoints", "hooks"), { recursive: true, force: true });
      const result = runSuite(dir);
      assert.equal(result.status, 0, `exit ${result.status}\n${failedLines(result.out)}\n${result.out.slice(-1500)}`);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("promise 3: adding a hook is just dropping its folder in", { skip: IS_CHILD && "already inside a copy" }, () => {
  // A brand-new hook, written the way endpoints/README.md tells authors to write one. Its name is assembled here
  // so that this file never spells it out (no file outside a hook's folder may name the hook) and so that it cannot
  // collide with a real hook. Nothing outside its folder is touched.
  const NAME = ["zz", "demo"].join("");
  const UP = NAME.toUpperCase();

  const files = {
    [`${NAME}.js`]: `"use strict";
// A throwaway hook used by test/hook-folders.test.js.
module.exports = {
  enabled() { return process.env.${UP}_MODE === "off" ? "${UP}_MODE=off" : true; },
  register(router, ctx) {
    const greeting = process.env.${UP}_GREETING || "pong";
    router.get("/hooks/${NAME}/ping", (req, res) => res.json({ greeting }));
    router.get("/hooks/${NAME}/items/:id", ctx.util.safe(async (req, res) => {
      const item = await ctx.collection("${NAME}_items").findOne({ _id: req.params.id });
      if (!item) return res.status(404).json({ error: "no such item" });
      res.json(item);
    }));
  },
};
`,
    "README.md": "# Throwaway hook\n\nUsed only by the test that checks hooks can be dropped in.\n",
    ".env.example": `# Settings for the throwaway hook\n${UP}_GREETING=pong\n# ${UP}_MODE=off\n`,
    [`test/${NAME}.test.js`]: `"use strict";
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("../../../../testlib/start-server");
const { client } = require("../../../../testlib/client");

let srv, c;
before(async () => {
  srv = await startServer({ ${UP}_GREETING: "hello from the new hook" }, { cleanEnv: ["${UP}_GREETING", "${UP}_MODE"] });
  c = client(srv.base);
});
after(() => srv.stop());

describe("${NAME} hook", () => {
  it("is listed at startup with its two routes", () => {
    assert.ok(srv.logs.some((l) => /loaded {3}hooks\\/${NAME}\\/${NAME}\\.js \\(2 routes\\)/.test(l)), srv.logs.join("\\n"));
  });
  it("serves its route, using its own setting", async () => {
    const res = await c.get("/hooks/${NAME}/ping");
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { greeting: "hello from the new hook" });
  });
  it("reaches its own collection through ctx", async () => {
    srv.rows("${NAME}_items").push({ _id: "a1", label: "first" });
    assert.deepEqual(await (await c.get("/hooks/${NAME}/items/a1")).json(), { _id: "a1", label: "first" });
    assert.equal((await c.get("/hooks/${NAME}/items/nope")).status, 404);
  });
  it("leaves the core endpoints alone", async () => {
    assert.deepEqual(await (await c.get("/api/logo")).json(), { active: false });
  });
});
`,
  };

  it("a copy of the project with a new hook folder dropped in serves it, and the whole suite (its own tests, the layout, secrets and name checks included) passes", () => {
    const dir = makeCopy("with");
    try {
      const hookDir = path.join(dir, "endpoints", "hooks", NAME);
      fs.mkdirSync(hookDir, { recursive: true });
      for (const [rel, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(hookDir, rel)), { recursive: true });
        fs.writeFileSync(path.join(hookDir, rel), text);
      }

      const result = runSuite(dir);
      assert.equal(result.status, 0, `exit ${result.status}\n${failedLines(result.out)}\n${result.out.slice(-1500)}`);
      assert.equal(result.fail, 0, failedLines(result.out));
      assert.match(result.out, new RegExp(`${NAME} hook`), "the new hook's own tests ran");
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it("the new hook's tests, docs and example settings stay out of the Docker image like every other hook's", () => {
    // The image gets what .dockerignore leaves: this is the same rule test/repo-hygiene.test.js applies to real files.
    const ignore = fs.readFileSync(path.join(ROOT, ".dockerignore"), "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
    for (const pattern of ["endpoints/**/*.test.js", "endpoints/**/test/**", "endpoints/**/_testkit.js", "endpoints/**/*.md", "endpoints/**/.env.example"]) {
      assert.ok(ignore.includes(pattern), `.dockerignore lacks ${pattern}`);
    }
  });

  it("a hook that is switched off by its own setting is listed as disabled and does not stop anything else", () => {
    const dir = makeCopy("off");
    try {
      const hookDir = path.join(dir, "endpoints", "hooks", NAME);
      fs.mkdirSync(hookDir, { recursive: true });
      fs.writeFileSync(path.join(hookDir, `${NAME}.js`), files[`${NAME}.js`]);
      const env = { ...process.env, [`${UP}_MODE`]: "off", PORT: "0", MONGO_URI: "mongodb://stub", HOOK_FOLDERS_CHILD: "1" };
      delete env.NODE_V8_COVERAGE;
      delete env.NODE_TEST_CONTEXT;
      // Starts the real server.js from the copy against the in-memory database. The preload makes SIGTERM exit
      // cleanly, and a 1.5 s timer ends the run.
      const script = `setTimeout(() => process.kill(process.pid, "SIGTERM"), 1500);\nrequire(${JSON.stringify(path.join(dir, "server.js"))});`;
      const r = spawnSync(process.execPath, ["-r", path.join(dir, "testlib", "preload-mongo-stub.js"), "-e", script], { cwd: dir, env, encoding: "utf8", timeout: 20000 });
      const out = (r.stdout || "") + (r.stderr || "");
      assert.match(out, new RegExp(`disabled {1,}hooks/${NAME}/${NAME}\\.js - ${UP}_MODE=off`), out);
      assert.match(out, /loaded {3}logo\.js/, out);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
