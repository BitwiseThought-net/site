"use strict";
// Test helpers for this hook's tests only (the loader ignores names starting with "_", and .dockerignore keeps
// this file out of the Docker image). They wrap the shared helpers in testlib/, which know nothing about hooks.
//
//   startPlexServer(env)  start the whole server with this hook's settings cleaned first; the result also has
//                         webhookPath(), thumbs() and settings()
//   plexClient(base)      the shared fetch client plus postPlex(), which sends what Plex sends
//   fakePng(), fakeJpeg() a few bytes that start like a real image (the server only checks the first bytes)
//   playPayload()         a Plex-shaped payload for a play event

const { startServer } = require("../../../testlib/start-server");
const { client } = require("../../../testlib/client");

// Every setting this hook reads, so a developer's own shell settings can't leak into its tests.
const PLEX_ENV_KEYS = ["PLEX_WEBHOOK", "PLEX_ACCOUNT", "PLEX_WEBHOOK_PATH"];

const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const fakePng = (extra = 64) => Buffer.concat([PNG_MAGIC, Buffer.alloc(extra, 1)]);
const fakeJpeg = (extra = 64) => Buffer.concat([JPEG_MAGIC, Buffer.alloc(extra, 2)]);

async function startPlexServer(env = {}) {
  const srv = await startServer(env, { cleanEnv: PLEX_ENV_KEYS });
  const clearBase = srv.clearData;
  return Object.assign(srv, {
    thumbs: () => srv.rows("plex_thumbs"),
    settings: () => srv.rows("settings"),
    /** The generated secret path, e.g. /hooks/plex/<32 hex> (undefined when the webhook is off). */
    webhookPath: () => {
      const doc = srv.rows("settings").find((d) => d._id === "plex_webhook");
      return doc && doc.path;
    },
    /** Forget records and thumbnails between tests; keeps the generated webhook secret. */
    clearData: () => clearBase("plex_thumbs"),
  });
}

function plexClient(base) {
  return {
    ...client(base),
    /** POST what Plex sends: multipart/form-data with a JSON `payload` field and a thumbnail file. */
    postPlex(path, payload, thumb, { thumbField = "thumb", payloadAsFile = false, headers = {} } = {}) {
      const form = new FormData();
      const json = typeof payload === "string" ? payload : JSON.stringify(payload);
      if (payload !== undefined) {
        if (payloadAsFile) form.append("payload", new Blob([json], { type: "application/json" }), "payload.json");
        else form.append("payload", json);
      }
      if (thumb) form.append(thumbField, new Blob([thumb], { type: "image/jpeg" }), "thumb.jpg");
      return fetch(base + path, { method: "POST", body: form, headers });
    },
  };
}

/** A Plex-shaped payload for a play event; override any field. */
function playPayload(overrides = {}) {
  return {
    event: "media.play",
    owner: true,
    Account: { title: "owner" },
    Metadata: { title: "Ghosts", grandparentTitle: "The Show", duration: 600000, viewOffset: 0 },
    ...overrides,
  };
}

module.exports = { startPlexServer, plexClient, fakePng, fakeJpeg, playPayload, PNG_MAGIC, JPEG_MAGIC, PLEX_ENV_KEYS };
