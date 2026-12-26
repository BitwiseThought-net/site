"use strict";
// Link previews (endpoints/preview.js): the server draws what the page would show.

const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const sharp = require("sharp");
const { startServer } = require("../testlib/start-server");
const { client } = require("../testlib/client");
const { download, isPublicAddress } = require("../lib/preview");

const T0 = Date.parse("2026-01-01T00:00:00Z");

let srv, c;
before(async () => {
  srv = await startServer();
  c = client(srv.base);
});
after(() => srv.stop());
beforeEach(() => srv.clearData());

const preview = async (query = "") => {
  const res = await c.get(`/preview.png${query}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "image/png");
  return Buffer.from(await res.arrayBuffer());
};
const teapot = { url: "/test/teapot.png", createdAt: new Date(T0), expiry: new Date(T0 + 1000) };

describe("the preview picture", () => {
  it("is a 1200x630 card", async () => {
    const meta = await sharp(await preview()).metadata();
    assert.deepEqual([meta.width, meta.height], [1200, 630]);
  });

  it("shows the record that was live at t, in the brain or in the background", async () => {
    const plain = await preview(`?t=${T0}`);
    await srv.addRecord(teapot);
    const mind = await preview(`?t=${T0}`);
    assert.ok(!mind.equals(plain));
    assert.ok((await preview(`?t=${T0 + 2000}`)).equals(plain), "expired by then");
    srv.clearData();
    await srv.addBackground(teapot);
    const background = await preview(`?t=${T0}`);
    assert.ok(!background.equals(plain) && !background.equals(mind));
  });

  it("falls back to the default look for an image that cannot be loaded, and for a bad t", async () => {
    const plain = await preview(`?t=${T0}`);
    await srv.addRecord({ ...teapot, url: "/test/missing.png" });
    assert.ok((await preview(`?t=${T0}`)).equals(plain));
    assert.ok((await preview("?t=abc")).equals(plain));
  });
});

describe("the page's og:image", () => {
  const image = async (query) => (await (await c.get(`/${query}`)).text()).match(/<meta property="og:image" content="([^"]*)">/)[1];

  it("carries the link's t", async () => {
    assert.equal(await image(`?t=${T0}`), `https://bitwisethought.net/preview.png?t=${T0}`);
    assert.equal(await image(`index.html?t=${T0}`), `https://bitwisethought.net/preview.png?t=${T0}`);
  });

  it("carries the time of the visit without one, and never echoes other text", async () => {
    const before = Date.now();
    assert.ok(Number(new URL(await image("")).searchParams.get("t")) >= before);
    assert.equal(await image("?t=%22%3E%3Cscript%3E"), "https://bitwisethought.net/preview.png?t=invalid");
  });
});

describe("the server only downloads from public addresses", () => {
  it("tells public from private", () => {
    for (const ip of ["8.8.8.8", "2606:4700::1111"]) assert.ok(isPublicAddress(ip), ip);
    for (const ip of ["127.0.0.1", "10.0.0.1", "172.18.0.2", "192.168.1.1", "169.254.169.254", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "2002:7f00:1::"]) {
      assert.ok(!isPublicAddress(ip), ip);
    }
  });

  it("refuses a private address written as numbers or as a name", async () => {
    for (const url of [`${srv.base}/test/teapot.png`, "http://[::1]/x.png", "http://localhost/x.png", "http://2130706433/x.png"]) {
      await assert.rejects(download(url), /not public/, url);
    }
  });
});
