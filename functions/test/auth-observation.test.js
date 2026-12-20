// Mocked tests for Phase 1 step 1.3 log-only auth middleware.
// No production writes, no Firebase: token verification is stubbed.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  createAuthObservationMiddleware,
  isObservedPath,
} = require("../Routes/Middleware/authObservation");

const captureLogger = () => {
  const entries = [];
  return {
    entries,
    info: (msg, data) => entries.push({ level: "info", msg, data }),
    warn: (msg, data) => entries.push({ level: "warn", msg, data }),
  };
};

// Run middleware + a downstream handler; return what downstream saw/sent.
const run = async (middleware, req) => {
  const res = {
    statusCode: null,
    body: null,
    status(code) { this.statusCode = code; return this; },
    send(body) { this.body = body; return this; },
  };
  let nextCalls = 0;
  await middleware(req, res, () => {
    nextCalls += 1;
    res.status(200).send({ status: "Success", data: "unchanged" });
  });
  return { req, res, nextCalls };
};

const verifyGood = async (header) => {
  if (header !== "Bearer good") throw new Error("Invalid or expired ID token");
  return { uid: "uid-amir", email: "amir@example.com", provider: "google.com" };
};

test("valid token attaches identity and logs authenticated", async () => {
  const logger = captureLogger();
  const mw = createAuthObservationMiddleware({ verifyBearerToken: verifyGood, logger });
  const { req, res, nextCalls } = await run(mw, {
    method: "GET", path: "/api/recipes/getAll",
    headers: { authorization: "Bearer good" },
  });
  assert.equal(nextCalls, 1);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(req.user, { uid: "uid-amir", authType: "id-token", scopes: null, tokenId: null, email: "amir@example.com", name: null, picture: null, provider: "google.com" });
  assert.equal(logger.entries.length, 1);
  assert.equal(logger.entries[0].msg, "auth_observation");
  assert.equal(logger.entries[0].data.authState, "authenticated");
  assert.equal(logger.entries[0].data.uid, "uid-amir");
  assert.equal(logger.entries[0].data.provider, "google.com");
  // No token or email in logs.
  assert.ok(!JSON.stringify(logger.entries).includes("good"));
  assert.ok(!JSON.stringify(logger.entries).includes("amir@example.com"));
});

test("missing token proceeds anonymous, response unchanged", async () => {
  const logger = captureLogger();
  const mw = createAuthObservationMiddleware({ verifyBearerToken: verifyGood, logger });
  const { req, res, nextCalls } = await run(mw, {
    method: "GET", path: "/api/recipes/getAll", headers: {},
  });
  assert.equal(nextCalls, 1);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { status: "Success", data: "unchanged" });
  assert.equal(req.user, undefined);
  assert.equal(logger.entries[0].data.authState, "anonymous");
});

test("invalid/expired token proceeds, never 401", async () => {
  const logger = captureLogger();
  const mw = createAuthObservationMiddleware({ verifyBearerToken: verifyGood, logger });
  const { req, res, nextCalls } = await run(mw, {
    method: "POST", path: "/api/recipes/create",
    headers: { authorization: "Bearer expired" },
  });
  assert.equal(nextCalls, 1);
  assert.equal(res.statusCode, 200);
  assert.equal(req.user, undefined);
  assert.equal(logger.entries[0].data.authState, "invalid_token");
});

test("verifier throwing unexpectedly still proceeds (fail-open)", async () => {
  const logger = captureLogger();
  const mw = createAuthObservationMiddleware({
    verifyBearerToken: async () => { throw new Error("auth service down"); },
    logger,
  });
  const { res, nextCalls } = await run(mw, {
    method: "GET", path: "/api/mealplan",
    headers: { authorization: "Bearer whatever" },
  });
  assert.equal(nextCalls, 1);
  assert.equal(res.statusCode, 200);
});

test("logger throwing still proceeds (fail-open)", async () => {
  const mw = createAuthObservationMiddleware({
    verifyBearerToken: verifyGood,
    logger: { info: () => { throw new Error("log sink down"); }, warn: () => {} },
  });
  const { res, nextCalls } = await run(mw, {
    method: "GET", path: "/api/recipes/getAll", headers: {},
  });
  assert.equal(nextCalls, 1);
  assert.equal(res.statusCode, 200);
});

test("MCP requests log tool name without body contents", async () => {
  const logger = captureLogger();
  const mw = createAuthObservationMiddleware({ verifyBearerToken: verifyGood, logger });
  await run(mw, {
    method: "POST", path: "/mcp", headers: {},
    body: { method: "tools/call", params: { name: "list_recipes", arguments: { secret: "nope" } } },
  });
  assert.equal(logger.entries[0].data.route, "/mcp");
  assert.equal(logger.entries[0].data.mcpTool, "list_recipes");
  assert.ok(!JSON.stringify(logger.entries).includes("nope"));
});

test("bootstrap path is skipped (keeps its own 401 contract)", async () => {
  const logger = captureLogger();
  let verifyCalls = 0;
  const mw = createAuthObservationMiddleware({
    verifyBearerToken: async () => { verifyCalls += 1; return { uid: "u" }; },
    logger,
  });
  const { nextCalls } = await run(mw, {
    method: "POST", path: "/api/me/bootstrap", headers: {},
  });
  assert.equal(nextCalls, 1);
  assert.equal(verifyCalls, 0);
  assert.equal(logger.entries.length, 0);
  assert.equal(isObservedPath("/api/me/bootstrap"), false);
  assert.equal(isObservedPath("/api/auth/status"), false);
  assert.equal(isObservedPath("/api/recipes/getAll"), true);
  assert.equal(isObservedPath("/mcp"), true);
  assert.equal(isObservedPath("/"), false);
});

test("disabled flag skips observation entirely", async () => {
  const logger = captureLogger();
  const mw = createAuthObservationMiddleware({
    verifyBearerToken: verifyGood, logger, isEnabled: () => false,
  });
  const { req, res, nextCalls } = await run(mw, {
    method: "GET", path: "/api/recipes/getAll",
    headers: { authorization: "Bearer good" },
  });
  assert.equal(nextCalls, 1);
  assert.equal(res.statusCode, 200);
  assert.equal(req.user, undefined);
  assert.equal(logger.entries.length, 0);
});
