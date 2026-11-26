"use strict";
// Small fetch helpers so the tests read as "what the caller sends" and "what comes back".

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
  };
}

module.exports = { client };
