"use strict";
// The title the server sends with the page (endpoints/preview.js), which link previews read.

const { it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("../testlib/start-server");
const { client } = require("../testlib/client");

const T0 = Date.parse("2026-01-01T00:00:00Z");

let srv, c;
before(async () => {
  srv = await startServer();
  c = client(srv.base);
});
after(() => srv.stop());
beforeEach(() => srv.clearData());

const titles = async (query = "") => {
  const html = await (await c.get(`/${query}`)).text();
  return [html.match(/<title>([^<]*)<\/title>/)[1], html.match(/<meta property="og:title" content="([^"]*)">/)[1]];
};
const record = (title) => ({ url: "/test/teapot.png", title, createdAt: new Date(T0), expiry: new Date(T0 + 1000) });
const both = (title) => [title, title];

it("names what was on the mind at t", async () => {
  await srv.addRecord(record("The Transformers - The Ultimate Doom: Search (2)"));
  assert.deepEqual(await titles(`?t=${T0}`), both("BitwiseThought - The Transformers - The Ultimate Doom: Search (2)"));
});

it("is the site name alone by default, for a bad t, and for a record without a title", async () => {
  await srv.addRecord(record("Expired"));
  for (const query of ["", `?t=${T0 + 2000}`, "?t=abc"]) assert.deepEqual(await titles(query), both("BitwiseThought"), query);
  srv.clearData();
  await srv.addRecord(record(undefined));
  await srv.addBackground(record("Wallpaper"));
  assert.deepEqual(await titles(`?t=${T0}`), both("BitwiseThought"));
});

it("is escaped", async () => {
  await srv.addRecord(record(`</title><script>"x"</script> & $' $&`));
  assert.deepEqual(await titles(`?t=${T0}`), both("BitwiseThought - &lt;/title&gt;&lt;script&gt;&quot;x&quot;&lt;/script&gt; &amp; $' $&amp;"));
});
