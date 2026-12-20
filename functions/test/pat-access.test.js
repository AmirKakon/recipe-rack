// Mocked tests for Phase 2 step 2.3 (PAT acceptance on MCP + REST with
// scope enforcement on calls) and step 2.4 (scope-based tool-list
// filtering, at the end). No production writes, no Firebase: ID-token
// verification is stubbed, Firestore is an in-memory fake, and tokens are
// minted through the real ApiTokens service against the fake.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createApiTokenService, hashToken } = require("../Routes/Services/ApiTokens");
const { createScopeResolver } = require("../Routes/Services/HouseholdScope");
const { createRecipeService } = require("../Routes/Services/Recipes");
const { createMealPlanService } = require("../Routes/Services/MealPlan");
const {
  createAuthObservationMiddleware,
} = require("../Routes/Middleware/authObservation");
const {
  createHouseholdScopeMiddleware,
} = require("../Routes/Middleware/householdScope");
const {
  MCP_TOOL_ACCESS,
  REST_ACCESS,
  visibleMcpToolNames,
  requiredScope,
} = require("../Routes/Middleware/patAccess");
const { buildServer, loadSdk } = require("../Routes/Controllers/Mcp");
const {
  createApiTokenHandlers,
} = require("../Routes/Controllers/ApiTokens/handlers");

// In-memory Firestore stand-in: doc get/set/update, collection get, and
// where(field,"==",value).limit(n) for the ApiTokens hash lookup.
const fakeDb = () => {
  const store = new Map();
  let counter = 0;
  const snap = (collection, id) => ({
    id,
    exists: store.has(`${collection}/${id}`),
    data: () => structuredClone(store.get(`${collection}/${id}`)),
  });
  const docRef = (collection, id) => ({
    id: id || `auto-${++counter}`,
    collection,
    get path() { return `${collection}/${this.id}`; },
    async get() { return snap(collection, this.id); },
    async set(data) { store.set(this.path, structuredClone(data)); },
    async update(data) {
      if (!store.has(this.path)) throw new Error(`No document to update: ${this.path}`);
      store.set(this.path, { ...store.get(this.path), ...structuredClone(data) });
    },
    async delete() { store.delete(this.path); },
  });
  const query = (collection, filters, limitCount) => ({
    where: (field, op, value) => {
      assert.equal(op, "==", "fake only supports == queries");
      return query(collection, [...filters, [field, value]], limitCount);
    },
    limit: (n) => query(collection, filters, n),
    async get() {
      const docs = [];
      for (const [path, data] of store.entries()) {
        if (!path.startsWith(`${collection}/`)) continue;
        if (!filters.every(([field, value]) => data[field] === value)) continue;
        docs.push(snap(collection, path.slice(collection.length + 1)));
        if (limitCount && docs.length >= limitCount) break;
      }
      return { docs, empty: docs.length === 0, size: docs.length };
    },
  });
  return {
    store,
    seed: (collection, id, data) => store.set(`${collection}/${id}`, structuredClone(data)),
    collection: (name) => ({
      doc: (id) => docRef(name, id),
      where: (field, op, value) => query(name, [], null).where(field, op, value),
      async get() {
        const docs = [...store.keys()]
          .filter((k) => k.startsWith(`${name}/`))
          .map((k) => snap(name, k.slice(name.length + 1)));
        return { empty: docs.length === 0, docs };
      },
      async add(data) {
        const ref = docRef(name);
        store.set(ref.path, structuredClone(data));
        return ref;
      },
    }),
  };
};

const quiet = { info: () => {}, warn: () => {}, error: () => {} };

// Stubbed Firebase ID-token verification: only "user-amir" is a session;
// a rr_pat_ bearer fails exactly like verifyIdToken would reject it.
const verifyBearerToken = async (header) => {
  if (header === "Bearer user-amir") {
    return { uid: "uid-amir", email: "amir@example.com", name: "Amir", provider: "google.com" };
  }
  throw new Error("Invalid or expired ID token");
};

const NOW = Date.parse("2026-12-20T00:00:00.000Z");

const setup = async () => {
  const db = fakeDb();
  db.seed("households", "hh-family", { name: "Family", members: { "uid-amir": { role: "owner" } } });
  db.seed("households", "hh-solo", { name: "Solo", members: { "uid-amir": { role: "owner" } } });
  db.seed("households", "hh-other", { name: "Other", members: { "uid-stranger": { role: "owner" } } });
  // Default is the solo household; family is the second membership (§9.7).
  db.seed("users", "uid-amir", { householdIds: ["hh-solo", "hh-family"], defaultHouseholdId: "hh-solo" });
  db.seed("recipes", "r-family", { title: "Family Soup", householdId: "hh-family", ingredients: [], instructions: [] });
  db.seed("recipes", "r-solo", { title: "Solo Salad", householdId: "hh-solo", ingredients: [], instructions: [] });
  db.seed("recipes", "r-other", { title: "Other Stew", householdId: "hh-other", ingredients: [], instructions: [] });
  db.seed("mealPlans", "default", { entries: [] });

  let tokenCounter = 0;
  const tokens = createApiTokenService({
    db,
    nowMs: () => NOW,
    randomToken: () => `rr_pat_${String(++tokenCounter).padStart(43, "0")}`,
  });
  const read = await tokens.mintToken("uid-amir", { name: "reader", scopes: ["read"] });
  const write = await tokens.mintToken("uid-amir", { name: "writer", scopes: ["read", "write"] });
  const revoked = await tokens.mintToken("uid-amir", { name: "revoked", scopes: ["write"] });
  await tokens.revokeToken("uid-amir", revoked.id);
  const expired = await tokens.mintToken("uid-amir", { name: "expired", scopes: ["write"], expiresInDays: 1 });
  // Age the expired token past its expiry in the store.
  const expiredDoc = db.store.get(`apiTokens/${expired.id}`);
  db.store.set(`apiTokens/${expired.id}`, { ...expiredDoc, expiresAt: new Date(NOW - 1000).toISOString() });
  const homeless = await tokens.mintToken("uid-homeless", { name: "homeless", scopes: ["write"] });

  const resolver = createScopeResolver({ db });
  const mealPlan = createMealPlanService({ db, logger: quiet });
  const recipes = createRecipeService({ db, logger: quiet, mealPlanService: mealPlan });

  const logs = [];
  const logger = {
    info: (event, data) => logs.push({ event, data }),
    warn: (event, data) => logs.push({ event, data }),
    error: () => {},
  };
  // Production order: observation (identity) -> household scope/enforce.
  const chain = (enforced = true, overrides = {}) => {
    const observe = createAuthObservationMiddleware({
      verifyBearerToken,
      resolvePatToken: tokens.resolveToken,
      logger,
    });
    const scope = createHouseholdScopeMiddleware({
      resolveScope: resolver.resolveScope,
      verifyBearerToken,
      resolvePatToken: tokens.resolveToken,
      bootstrapUser: async () => { throw new Error("bootstrap must not run for PATs"); },
      logger: quiet,
      isEnforced: () => enforced,
      ...overrides,
    });
    return async (req, res, next) => observe(req, res, () => scope(req, res, next));
  };
  return { db, tokens, read, write, revoked, expired, homeless, recipes, logs, chain };
};

const run = async (mw, req) => {
  let status = null;
  let body = null;
  let nexted = false;
  const headers = {};
  const res = {
    status: (s) => { status = s; return res; },
    send: (b) => { body = b; return res; },
    set: (k, v) => { headers[k] = v; return res; },
  };
  const request = { method: "GET", headers: {}, ...req };
  await mw(request, res, () => { nexted = true; });
  return { status, body, nexted, scope: request.scope, user: request.user, headers, request };
};

const mcpCall = (name) => ({
  method: "POST",
  path: "/mcp",
  body: { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name, arguments: {} } },
});
const bearer = (token) => ({ authorization: `Bearer ${token}` });

test("classification table covers all 11 hosted tools and the scoped REST routes", () => {
  assert.deepEqual(Object.keys(MCP_TOOL_ACCESS).sort(), [
    "add_meal_plan_entry", "create_recipe", "delete_meal_plan_entry",
    "delete_recipe", "get_meal_plan", "get_recipe", "list_recipes",
    "search_recipes", "set_meal_plan", "update_meal_plan_entry",
    "update_recipe",
  ]);
  assert.equal(REST_ACCESS.length, 11);
  // Unknown tool/method/route fails closed as write.
  assert.equal(requiredScope({ method: "POST", path: "/mcp", body: { method: "tools/call", params: { name: "future_tool" } } }), "write");
  assert.equal(requiredScope({ method: "POST", path: "/mcp", body: { method: "future/method" } }), "write");
  assert.equal(requiredScope({ method: "GET", path: "/api/recipes/future" }), "write");
  // Discovery needs no scope; resources/read is read.
  assert.equal(requiredScope({ method: "POST", path: "/mcp", body: { method: "tools/list" } }), null);
  assert.equal(requiredScope({ method: "POST", path: "/mcp", body: { method: "resources/read" } }), "read");
  // Batch takes the strongest scope.
  assert.equal(requiredScope({ method: "POST", path: "/mcp", body: [
    { method: "tools/list" },
    { method: "tools/call", params: { name: "delete_recipe" } },
  ] }), "write");
});

test("read PAT: MCP + REST reads succeed, scoped to the default household", async () => {
  const { chain, read, recipes } = await setup();
  const mw = chain();
  const mcp = await run(mw, { ...mcpCall("list_recipes"), headers: bearer(read.token) });
  assert.equal(mcp.nexted, true);
  assert.deepEqual(mcp.scope, { uid: "uid-amir", householdId: "hh-solo" });
  assert.equal(mcp.user.authType, "pat");
  assert.deepEqual(mcp.user.scopes, ["read"]);
  const list = await recipes.getAllRecipes(mcp.scope);
  assert.deepEqual(list.recipes.map((r) => r.id), ["r-solo"]);

  const rest = await run(mw, { path: "/api/recipes/getAll", headers: bearer(read.token) });
  assert.equal(rest.nexted, true);
  assert.deepEqual(rest.scope, { uid: "uid-amir", householdId: "hh-solo" });
  const plan = await run(mw, { path: "/api/mealplan", headers: bearer(read.token) });
  assert.equal(plan.nexted, true);
});

test("§9.7: X-Household-Id selects a member household; non-member is 404", async () => {
  const { chain, read, recipes } = await setup();
  const mw = chain();
  const family = await run(mw, {
    ...mcpCall("list_recipes"),
    headers: { ...bearer(read.token), "x-household-id": "hh-family" },
  });
  assert.equal(family.nexted, true);
  assert.deepEqual(family.scope, { uid: "uid-amir", householdId: "hh-family" });
  const list = await recipes.getAllRecipes(family.scope);
  assert.deepEqual(list.recipes.map((r) => r.id), ["r-family"]);

  const other = await run(mw, {
    path: "/api/recipes/getAll",
    headers: { ...bearer(read.token), "x-household-id": "hh-other" },
  });
  assert.equal(other.status, 404);
  assert.equal(other.nexted, false);
});

test("read PAT cannot write: MCP and REST reject 403 naming the write scope", async () => {
  const { chain, read } = await setup();
  const mw = chain();
  for (const tool of ["create_recipe", "update_recipe", "delete_recipe", "set_meal_plan", "add_meal_plan_entry", "update_meal_plan_entry", "delete_meal_plan_entry"]) {
    const r = await run(mw, { ...mcpCall(tool), headers: bearer(read.token) });
    assert.equal(r.status, 403, tool);
    assert.equal(r.nexted, false, tool);
    assert.equal(r.body.id, 5);
    assert.match(r.body.error.message, /'write' scope/);
  }
  for (const req of [
    { method: "POST", path: "/api/recipes/create" },
    { method: "POST", path: "/api/recipes/uploadImage" },
    { method: "PUT", path: "/api/recipes/update/r-solo" },
    { method: "DELETE", path: "/api/recipes/delete/r-solo" },
    { method: "PUT", path: "/api/mealplan" },
    { method: "POST", path: "/api/mealplan/entries" },
    { method: "PUT", path: "/api/mealplan/entries/e1" },
    { method: "DELETE", path: "/api/mealplan/entries/e1" },
  ]) {
    const r = await run(mw, { ...req, headers: bearer(read.token) });
    assert.equal(r.status, 403, `${req.method} ${req.path}`);
    assert.equal(r.body.code, "INSUFFICIENT_SCOPE");
    assert.match(r.body.msg, /'write' scope/);
  }
  // Discovery with a read PAT still works (list filtering is 2.4).
  const discovery = await run(mw, {
    method: "POST", path: "/mcp", headers: bearer(read.token),
    body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
  });
  assert.equal(discovery.nexted, true);
});

test("write PAT can read and write on MCP + REST", async () => {
  const { chain, write } = await setup();
  const mw = chain();
  for (const req of [
    mcpCall("list_recipes"),
    mcpCall("create_recipe"),
    mcpCall("delete_meal_plan_entry"),
    { path: "/api/recipes/getAll" },
    { method: "POST", path: "/api/recipes/create" },
    { method: "DELETE", path: "/api/mealplan/entries/e1" },
  ]) {
    const r = await run(mw, { ...req, headers: bearer(write.token) });
    assert.equal(r.nexted, true, JSON.stringify(req));
    assert.deepEqual(r.scope, { uid: "uid-amir", householdId: "hh-solo" });
  }
});

test("expired / revoked / unknown PAT is anonymous -> generic 401", async () => {
  const { chain, revoked, expired } = await setup();
  const mw = chain();
  for (const token of [revoked.token, expired.token, `rr_pat_${"9".repeat(43)}`]) {
    const rest = await run(mw, { path: "/api/recipes/getAll", headers: bearer(token) });
    assert.equal(rest.status, 401);
    assert.equal(rest.body.code, "AUTH_REQUIRED");
    assert.equal(rest.user, undefined);
    const mcp = await run(mw, { ...mcpCall("list_recipes"), headers: bearer(token) });
    assert.equal(mcp.status, 401);
    assert.match(mcp.body.error.message, /Authentication required/);
    // The token itself never appears in the error.
    assert.ok(!JSON.stringify(mcp.body).includes(token));
    assert.ok(!JSON.stringify(rest.body).includes(token));
  }
});

test("PAT never authenticates management surfaces", async () => {
  const { chain, tokens, write, logs } = await setup();
  const mw = chain();
  // Observation attaches no identity for a PAT outside scoped prefixes,
  // so nothing downstream can mistake it for a session.
  for (const req of [
    { path: "/api/me/tokens" },
    { method: "POST", path: "/api/me/tokens" },
    { method: "DELETE", path: "/api/me/tokens/some-id" },
    { path: "/api/me/households" },
    { method: "PATCH", path: "/api/households/hh-family" },
    { method: "POST", path: "/api/households/hh-family/invites" },
    { method: "DELETE", path: "/api/households/hh-family/members/uid-x" },
    { method: "POST", path: "/api/invites/redeem" },
  ]) {
    const r = await run(mw, { ...req, headers: bearer(write.token) });
    assert.equal(r.user, undefined, `${req.method} ${req.path}`);
    assert.equal(r.scope, null);
  }
  const patLogs = logs.filter((l) => l.data && l.data.authType === "pat");
  assert.ok(patLogs.length > 0);
  assert.ok(patLogs.every((l) => l.data.authState === "pat_out_of_scope"));

  // And the token-management handlers themselves reject a PAT bearer
  // even with a PAT identity sitting in req.user (2.2 guarantee, kept).
  const handlers = createApiTokenHandlers({ verifyBearerToken, tokenService: tokens, logger: quiet });
  for (const handler of [handlers.list, handlers.create, handlers.revoke]) {
    let status = null;
    const res = {
      status: (s) => { status = s; return res; },
      send: () => res,
      set: () => res,
    };
    await handler(
      { headers: bearer(write.token), user: { uid: "uid-amir", authType: "pat" }, body: {}, params: { id: "x" } },
      res
    );
    assert.equal(status, 401);
  }
});

test("PAT with no household fails closed (no bootstrap, no legacy), both flag states", async () => {
  const { chain, homeless, db } = await setup();
  for (const enforced of [true, false]) {
    const r = await run(chain(enforced), {
      path: "/api/recipes/getAll",
      headers: bearer(homeless.token),
    });
    assert.equal(r.status, 403);
    assert.equal(r.body.code, "NO_HOUSEHOLD");
    assert.equal(r.nexted, false);
  }
  // Bootstrap never ran: no user doc was created for the PAT owner.
  assert.equal(db.store.has("users/uid-homeless"), false);
});

test("PAT scope enforcement applies even with AUTH_REQUIRED off; resolver errors fail closed for PATs", async () => {
  const { chain, read } = await setup();
  const off = chain(false);
  const writeAttempt = await run(off, {
    method: "POST", path: "/api/recipes/create", headers: bearer(read.token),
  });
  assert.equal(writeAttempt.status, 403);
  assert.equal(writeAttempt.body.code, "INSUFFICIENT_SCOPE");

  const boom = chain(false, {
    resolveScope: async () => { throw new Error("firestore down"); },
  });
  const patBoom = await run(boom, { path: "/api/recipes/getAll", headers: bearer(read.token) });
  assert.equal(patBoom.status, 500);
  assert.equal(patBoom.nexted, false);
  // ID-token behavior is unchanged: flag OFF still fails open to legacy.
  const idBoom = await run(boom, {
    path: "/api/recipes/getAll",
    headers: { authorization: "Bearer user-amir" },
  });
  assert.equal(idBoom.nexted, true);
  assert.equal(idBoom.scope, null);
});

test("ID-token and anonymous behavior unchanged; logs distinguish auth types without secrets", async () => {
  const { chain, read, logs } = await setup();
  const mw = chain();
  const member = await run(mw, {
    method: "POST", path: "/api/recipes/create",
    headers: { authorization: "Bearer user-amir" },
  });
  assert.equal(member.nexted, true);
  assert.equal(member.user.authType, "id-token");
  assert.deepEqual(member.scope, { uid: "uid-amir", householdId: "hh-solo" });

  const anon = await run(mw, { path: "/api/recipes/getAll" });
  assert.equal(anon.status, 401);
  const discovery = await run(mw, {
    method: "POST", path: "/mcp",
    body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
  });
  assert.equal(discovery.nexted, true);
  assert.equal(discovery.scope, null);

  await run(mw, { path: "/api/recipes/getAll", headers: bearer(read.token) });
  const observations = logs.filter((l) => l.event === "auth_observation").map((l) => l.data);
  assert.ok(observations.some((o) => o.authType === "id-token" && o.authState === "authenticated"));
  assert.ok(observations.some((o) => o.authType === "anonymous"));
  const patObs = observations.find((o) => o.authType === "pat" && o.authState === "authenticated");
  assert.ok(patObs);
  assert.deepEqual(patObs.scopes, ["read"]);
  assert.ok(patObs.tokenId);
  // Neither the plaintext token nor its hash is ever logged.
  const logged = JSON.stringify(logs);
  assert.ok(!logged.includes(read.token));
  assert.ok(!logged.includes(hashToken(read.token)));
});

test("householdScope alone (observation disabled) still resolves PATs", async () => {
  const { tokens, read } = await setup();
  // Stub resolver + real token service: proves the fallback identity
  // path (no req.user from observation) handles PATs on its own.
  const mw = createHouseholdScopeMiddleware({
    resolveScope: async ({ user }) => ({ uid: user.uid, householdId: "hh-solo" }),
    verifyBearerToken,
    resolvePatToken: tokens.resolveToken,
    bootstrapUser: async () => { throw new Error("no bootstrap for PATs"); },
    logger: quiet,
    isEnforced: () => true,
  });
  const ok = await run(mw, { path: "/api/recipes/getAll", headers: bearer(read.token) });
  assert.equal(ok.nexted, true);
  assert.equal(ok.user.authType, "pat");
  const denied = await run(mw, {
    method: "DELETE", path: "/api/recipes/delete/r-solo", headers: bearer(read.token),
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.code, "INSUFFICIENT_SCOPE");
});

// --- Step 2.4: scope-based MCP tool-list filtering ---

const ALL_TOOLS = Object.keys(MCP_TOOL_ACCESS).sort();
const READ_TOOLS = ["get_meal_plan", "get_recipe", "list_recipes", "search_recipes"];

// Real tools/list against a server built exactly as the /mcp route
// builds it for this identity (in-memory transport, no network, tool
// handlers never invoked).
const listToolNames = async (user) => {
  const sdk = await loadSdk();
  const server = buildServer(sdk, { uid: "uid-amir", householdId: "hh-solo" }, user);
  const [{ Client }, { InMemoryTransport }] = await Promise.all([
    import("@modelcontextprotocol/sdk/client/index.js"),
    import("@modelcontextprotocol/sdk/inMemory.js"),
  ]);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "tool-list-test", version: "0.0.0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const { tools } = await client.listTools();
    return tools.map((t) => t.name).sort();
  } finally {
    await client.close();
    await server.close();
  }
};

const toolsListReq = (headers = {}) => ({
  method: "POST", path: "/mcp", headers,
  body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
});

test("2.4 visibleMcpToolNames keys strictly on the classification table", () => {
  assert.equal(visibleMcpToolNames(null), null); // anonymous: unfiltered
  assert.equal(visibleMcpToolNames({ authType: "id-token", scopes: null }), null);
  assert.deepEqual(
    visibleMcpToolNames({ authType: "pat", scopes: ["read"] }).sort(), READ_TOOLS);
  assert.deepEqual(
    visibleMcpToolNames({ authType: "pat", scopes: ["write"] }).sort(), ALL_TOOLS);
  assert.deepEqual(
    visibleMcpToolNames({ authType: "pat", scopes: ["read", "write"] }).sort(), ALL_TOOLS);
  assert.deepEqual(visibleMcpToolNames({ authType: "pat", scopes: [] }), []);
});

test("2.4 tools/list per identity: read PAT sees read tools only, others see all", async () => {
  const { chain, read, write, revoked, expired } = await setup();
  const mw = chain();

  // Anonymous discovery: reachable, full list (setup guidance, §4).
  const anon = await run(mw, toolsListReq());
  assert.equal(anon.nexted, true);
  assert.deepEqual(await listToolNames(anon.user || null), ALL_TOOLS);

  // Invalid/expired/revoked PAT == anonymous for listing (never a
  // filtered list implying the token works); calls still 401.
  for (const bad of [revoked, expired]) {
    const res = await run(mw, toolsListReq(bearer(bad.token)));
    assert.equal(res.nexted, true);
    assert.equal(res.user, undefined);
    assert.deepEqual(await listToolNames(res.user || null), ALL_TOOLS);
    const call = await run(mw, { ...mcpCall("list_recipes"), headers: bearer(bad.token) });
    assert.equal(call.status, 401);
  }
  const unknown = await run(mw, toolsListReq(bearer("rr_pat_unknownunknownunknownunknownunknown000")));
  assert.equal(unknown.nexted, true);
  assert.deepEqual(await listToolNames(unknown.user || null), ALL_TOOLS);

  // Read PAT: exactly the 4 read tools; write CALL still 403 (2.3).
  const readList = await run(mw, toolsListReq(bearer(read.token)));
  assert.equal(readList.nexted, true);
  assert.equal(readList.user.authType, "pat");
  assert.deepEqual(await listToolNames(readList.user), READ_TOOLS);
  const readWriteCall = await run(mw, { ...mcpCall("create_recipe"), headers: bearer(read.token) });
  assert.equal(readWriteCall.status, 403);
  assert.equal(readWriteCall.body.error.code, -32003);

  // Write PAT: all 11 (no over-filtering).
  const writeList = await run(mw, toolsListReq(bearer(write.token)));
  assert.equal(writeList.nexted, true);
  assert.deepEqual(await listToolNames(writeList.user), ALL_TOOLS);

  // ID-token session: all 11, unchanged.
  const memberList = await run(mw, toolsListReq({ authorization: "Bearer user-amir" }));
  assert.equal(memberList.nexted, true);
  assert.equal(memberList.user.authType, "id-token");
  assert.deepEqual(await listToolNames(memberList.user), ALL_TOOLS);
});

test("2.4 discovery methods stay anonymous-reachable under enforcement", async () => {
  const { chain } = await setup();
  const mw = chain();
  for (const method of ["initialize", "tools/list", "resources/list", "prompts/list", "ping"]) {
    const res = await run(mw, {
      method: "POST", path: "/mcp",
      body: { jsonrpc: "2.0", id: 1, method },
    });
    assert.equal(res.nexted, true, `${method} should stay anonymous-reachable`);
  }
});
