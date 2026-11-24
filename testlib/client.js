"use strict";
// Small fetch helpers so the tests read as "what the caller sends" and "what comes back".

const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** A few bytes that start like a real PNG or JPEG (the server only looks at the first bytes). */
const fakePng = (extra = 64) => Buffer.concat([PNG_MAGIC, Buffer.alloc(extra, 1)]);
const fakeJpeg = (extra = 64) => Buffer.concat([JPEG_MAGIC, Buffer.alloc(extra, 2)]);

function client(base) {
  return {
    get: (path, headers = {}) => fetch(base + path, { headers }),

    /** POST a JSON body. Pass a string to send it verbatim (for malformed JSON tests). */
    postJson(path, body, { token, headers = {} } = {}) {
      return fetch(base + path, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...headers,
        },
        body: typeof body === "string" ? body : JSON.stringify(body),
      });
    },

    postRaw(path, body, headers = {}) {
      return fetch(base + path, { method: "POST", headers, body });
    },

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

module.exports = { client, fakePng, fakeJpeg, playPayload, PNG_MAGIC, JPEG_MAGIC };
