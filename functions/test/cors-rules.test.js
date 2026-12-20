// Mocked tests for Phase 1 step 1.9(a)+(b): deny-all Firestore rules
// (static assertions — no emulator, no production) and split CORS
// (REST allowlist, MCP permissive). The cors package is exercised with
// mock req/res objects; nothing touches the network or Firebase.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const cors = require("cors");
const {
  isAllowedApiOrigin,
  apiCorsOptions,
  mcpCorsOptions,
} = require("../cors-config");

const APP_ORIGIN = "https://studio--recipe-rack-ighp8.us-central1.hosted.app";

test("api origin allowlist: app origins and localhost only", () => {
  assert.equal(isAllowedApiOrigin(APP_ORIGIN), true);
  assert.equal(
    isAllowedApiOrigin("https://recipe-rack-ighp8.firebaseapp.com"),
    true
  );
  assert.equal(isAllowedApiOrigin("https://recipe-rack-ighp8.web.app"), true);
  assert.equal(isAllowedApiOrigin("http://localhost:9002"), true);
  assert.equal(isAllowedApiOrigin("http://localhost"), true);
  assert.equal(isAllowedApiOrigin("http://127.0.0.1:3000"), true);
  // Non-browser clients send no Origin; auth (1.8) still applies.
  assert.equal(isAllowedApiOrigin(undefined), true);
  assert.equal(isAllowedApiOrigin(null), true);

  assert.equal(isAllowedApiOrigin("https://evil.example.com"), false);
  // Lookalikes must not pass: suffix/prefix tricks and scheme downgrade.
  assert.equal(
    isAllowedApiOrigin("https://studio--recipe-rack-ighp8.us-central1.hosted.app.evil.com"),
    false
  );
  assert.equal(
    isAllowedApiOrigin("http://studio--recipe-rack-ighp8.us-central1.hosted.app"),
    false
  );
  assert.equal(isAllowedApiOrigin("https://localhost:9002"), false);
  assert.equal(isAllowedApiOrigin("http://localhost.evil.com"), false);
});

// Run the cors middleware against a mock request; resolves with the
// headers it set (lowercased) once it calls next() or ends the response.
const runCors = (options, { method = "GET", origin, requestHeaders } = {}) =>
  new Promise((resolve, reject) => {
    const headers = {};
    const req = {
      method,
      headers: {
        ...(origin ? { origin } : {}),
        ...(requestHeaders
          ? { "access-control-request-headers": requestHeaders }
          : {}),
        ...(method === "OPTIONS"
          ? { "access-control-request-method": "POST" }
          : {}),
      },
    };
    const res = {
      statusCode: 200,
      setHeader: (name, value) => {
        headers[name.toLowerCase()] = value;
      },
      getHeader: (name) => headers[name.toLowerCase()],
      end: () => resolve({ headers, statusCode: res.statusCode }),
    };
    cors(options)(req, res, (err) =>
      err ? reject(err) : resolve({ headers, statusCode: res.statusCode })
    );
  });

test("api CORS: allowed origin is reflected, disallowed gets no ACAO", async () => {
  const ok = await runCors(apiCorsOptions, { origin: APP_ORIGIN });
  assert.equal(ok.headers["access-control-allow-origin"], APP_ORIGIN);

  const blocked = await runCors(apiCorsOptions, {
    origin: "https://evil.example.com",
  });
  assert.equal(blocked.headers["access-control-allow-origin"], undefined);
});

test("api CORS preflight allows Authorization + X-Household-Id", async () => {
  const pre = await runCors(apiCorsOptions, {
    method: "OPTIONS",
    origin: APP_ORIGIN,
    requestHeaders: "authorization,x-household-id,content-type",
  });
  assert.equal(pre.headers["access-control-allow-origin"], APP_ORIGIN);
  const allowed = pre.headers["access-control-allow-headers"].toLowerCase();
  assert.match(allowed, /authorization/);
  assert.match(allowed, /x-household-id/);
  assert.match(pre.headers["access-control-allow-methods"], /PATCH/);
  assert.match(pre.headers["access-control-allow-methods"], /DELETE/);
});

test("api CORS preflight from a random origin is not approved", async () => {
  const pre = await runCors(apiCorsOptions, {
    method: "OPTIONS",
    origin: "https://evil.example.com",
    requestHeaders: "authorization",
  });
  assert.equal(pre.headers["access-control-allow-origin"], undefined);
});

test("mcp CORS stays permissive for arbitrary browser hosts", async () => {
  const res = await runCors(mcpCorsOptions, {
    origin: "https://some-mcp-host.example.com",
  });
  assert.equal(
    res.headers["access-control-allow-origin"],
    "https://some-mcp-host.example.com"
  );
  const pre = await runCors(mcpCorsOptions, {
    method: "OPTIONS",
    origin: "https://some-mcp-host.example.com",
    requestHeaders: "authorization,mcp-session-id,mcp-protocol-version",
  });
  const allowed = pre.headers["access-control-allow-headers"].toLowerCase();
  assert.match(allowed, /authorization/);
  assert.match(allowed, /mcp-session-id/);
});

test("firestore.rules is deny-all for clients", () => {
  const rules = fs.readFileSync(
    path.join(__dirname, "..", "..", "firestore.rules"),
    "utf8"
  );
  assert.match(rules, /rules_version = '2';/);
  assert.match(rules, /match \/\{document=\*\*\} \{\s*allow read, write: if false;/);
  // The expired starter rule must be gone, and no permissive allow remains.
  assert.doesNotMatch(rules, /timestamp\.date\(2025, 6, 28\)/);
  const allows = rules.match(/allow [^;]+;/g) || [];
  assert.deepEqual(allows, ["allow read, write: if false;"]);
});

test("firebase.json wires the rules file (deploy target exists)", () => {
  const config = JSON.parse(
    fs.readFileSync(path.join(__dirname, "..", "..", "firebase.json"), "utf8")
  );
  assert.equal(config.firestore.rules, "firestore.rules");
});
