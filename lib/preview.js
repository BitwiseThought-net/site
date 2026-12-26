"use strict";
// Draws the page's picture on the server, for link previews. The geometry mirrors the CSS in
// public/index.html: change one and change the other.

const http = require("node:http");
const https = require("node:https");
const dns = require("node:dns");
const net = require("node:net");
const path = require("node:path");
const sharp = require("sharp");

const WIDTH = 1200;
const HEIGHT = 630;
const SIZE = 600; // the square stage, centred on the card
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_PIXELS = 40e6;
const TIMEOUT_MS = 5000;

// ---- Fetching -------------------------------------------------------------------------------------------
// The server must not be talked into reading its own network, so only public addresses are allowed.
const blocked4 = new net.BlockList();
for (const [ip, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3]]) {
  blocked4.addSubnet(ip, bits);
}
const global6 = new net.BlockList();
global6.addSubnet("2000::", 3, "ipv6");
const tunnel6 = new net.BlockList(); // Teredo and 6to4 carry an IPv4 address inside
tunnel6.addSubnet("2001::", 32, "ipv6");
tunnel6.addSubnet("2002::", 16, "ipv6");

function isPublicAddress(address) {
  if (net.isIPv4(address)) return !blocked4.check(address);
  return net.isIPv6(address) && global6.check(address, "ipv6") && !tunnel6.check(address, "ipv6");
}

// DNS lookup that refuses private answers. The connection uses exactly the address that was checked.
function publicLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (err, list) => {
    if (err) return callback(err);
    if (!list.length || !list.every((a) => isPublicAddress(a.address))) return callback(new Error("address is not public"));
    if (options.all) return callback(null, list);
    callback(null, list[0].address, list[0].family);
  });
}

// Downloads `url`. With `local`, the address is this app itself, so no address check and no redirects.
function download(url, { local = false, redirects = 3, signal = AbortSignal.timeout(TIMEOUT_MS) } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("not an http(s) address");
    const host = u.hostname.replace(/^\[|\]$/g, "");
    // An address written as numbers never goes through lookup, so it is checked here.
    if (!local && net.isIP(host) && !isPublicAddress(host)) throw new Error("address is not public");
    const request = (u.protocol === "https:" ? https : http).get(
      u,
      { signal, headers: { "User-Agent": "BitwiseThought-preview/1.0 (+https://bitwisethought.net)" }, ...(local ? {} : { lookup: publicLookup }) },
      (res) => {
        const { statusCode, headers } = res;
        if (!local && statusCode >= 300 && statusCode < 400 && headers.location && redirects > 0) {
          res.resume();
          return resolve(download(new URL(headers.location, u).href, { redirects: redirects - 1, signal }));
        }
        if (statusCode !== 200) {
          res.resume();
          return reject(new Error(`HTTP ${statusCode}`));
        }
        const chunks = [];
        let size = 0;
        res.on("data", (chunk) => {
          size += chunk.length;
          if (size > MAX_BYTES) return request.destroy(new Error("image is too large"));
          chunks.push(chunk);
        });
        res.on("end", () => resolve(Buffer.concat(chunks)));
        res.on("error", reject);
      }
    );
    request.on("error", reject);
  });
}

// ---- Drawing --------------------------------------------------------------------------------------------
const CLEAR = { r: 0, g: 0, b: 0, alpha: 0 };
const BLACK = { r: 0, g: 0, b: 0, alpha: 1 };
const canvas = (width, height, background) => sharp({ create: { width, height, channels: 4, background } });
const asset = (name) =>
  sharp(path.join(__dirname, "..", "public", "img", `${name}.png`)).resize(SIZE, SIZE).ensureAlpha().png().toBuffer();

// An image covering a width x height frame (object-fit: cover), centred at (x, y) of the stage, tilted by
// `angle` degrees clockwise, and clipped to the shape of `mask`. All positions are fractions of the stage.
async function clipped(bytes, mask, { x, y, width, height, angle = 0 }) {
  let frame = await sharp(bytes, { limitInputPixels: MAX_PIXELS })
    .autoOrient()
    .resize(Math.round(width * SIZE), Math.round(height * SIZE), { fit: "cover" })
    .ensureAlpha()
    .png()
    .toBuffer();
  if (angle) frame = await sharp(frame).rotate(angle, { background: CLEAR }).png().toBuffer();
  const meta = await sharp(frame).metadata();
  return canvas(SIZE, SIZE, CLEAR)
    .composite([
      { input: frame, left: Math.round(x * SIZE - meta.width / 2), top: Math.round(y * SIZE - meta.height / 2) },
      { input: mask, blend: "dest-in" },
    ])
    .png()
    .toBuffer();
}

/** The PNG card. `mind` and `background` are image bytes, or null for that layer's default look. */
async function render({ mind = null, background = null } = {}) {
  const [disc, bits, head, border] = await Promise.all(["black-circle", "bits", "head", "border"].map(asset));
  const layers = [disc];
  if (background) layers.push(await clipped(background, disc, { x: 0.5, y: 0.5, width: 0.675, height: 0.675 }));
  layers.push(await canvas(SIZE, SIZE, BLACK).composite([{ input: bits, blend: "dest-in" }]).png().toBuffer());
  layers.push(mind ? await clipped(mind, bits, { x: 0.5233, y: 0.3664, width: 0.382, height: 0.2607, angle: 16 }) : bits);
  layers.push(head, border);
  const left = (WIDTH - SIZE) / 2;
  const top = (HEIGHT - SIZE) / 2;
  return canvas(WIDTH, HEIGHT, BLACK).composite(layers.map((input) => ({ input, left, top }))).png().toBuffer();
}

module.exports = { render, download, isPublicAddress, publicLookup, WIDTH, HEIGHT };
