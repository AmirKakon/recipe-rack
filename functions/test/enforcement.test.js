// Mocked tests for Phase 1 step 1.8 auth enforcement (AUTH_REQUIRED flag).
// No production writes, no Firebase: token verification is stubbed and
// Firestore is an in-memory fake (same faithful semantics as scoping tests).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createScopeResolver } = require("../Routes/Services/HouseholdScope");
const { createRecipeService } = require("../Routes/Services/Recipes");
const { createMealPlanService } = require("../Routes/Services/MealPlan");
const { createUserService } = require("../Routes/Services/Users");
const {
  createHouseholdScopeMiddleware,
  isMcpDiscoveryRequest,
} = require("../Routes/Middleware/householdScope");
const { isAuthRequired } = require("../Routes/Middleware/authFlag");

const deepMerge = (target, source) => {
  const out = { ...target };
  for (const [k, v] of Object.entries(source)) {
    out[k] =
      v && typeof v === "object" && !Array.isArray(v) &&
      out[k] && typeof out[k] === "object" && !Array.isArray(out[k])
        ? deepMerge(out[k], v)
        : structuredClone(v);
  }
  return out;
};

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
    async update(data) {
      if (!store.has(this.path)) throw new Error(`No document to update: ${this.path}`);
      store.set(this.path, { ...store.get(this.path), ...structuredClone(data) });
    },
    async set(data, options) {
      if (options && options.merge && store.has(this.path)) {
        store.set(this.path, deepMerge(store.get(this.path), data));
      } else {
        store.set(this.path, structuredClone(data));
      }
    },
    async delete() { store.delete(this.path); },
  });
  return {
    store,
    seed: (collection, id, data) => store.set(`${collection}/${id}`, structuredClone(data)),
    collection: (name) => ({
      doc: (id) => docRef(name, id),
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
    runTransaction: async (fn) => {
      let wrote = false;
      const tx = {
        get: async (ref) => {
          if (wrote) throw new Error("Firestore transactions require all reads to be executed before all writes.");
          return snap(ref.collection, ref.id);
        },
        set: (ref, data, options) => {
          wrote = true;
          if (options && options.merge && store.has(ref.path)) {
            store.set(ref.path, deepMerge(store.get(ref.path), data));
          } else {
            store.set(ref.path, structuredClone(data));
          }
        },
        update: (ref, data) => {
          wrote = true;
          if (!store.has(ref.path)) throw new Error(`No document to update: ${ref.path}`);
          store.set(ref.path, { ...store.get(ref.path), ...structuredClone(data) });
        },
      };
      return fn(tx);
    },
  };
};

const quiet = { info: () => {}, warn: () => {}, error: () => {} };

const IDENTITIES = {
  "Bearer user-amir": { uid: "uid-amir", email: "amir@example.com", name: "Amir" },
  "Bearer user-new": { uid: "uid-new", email: "new@example.com", name: "New User" },
  "Bearer user-removed": { uid: "uid-removed", email: "gone@example.com", name: "Gone" },
};
const verify = async (header) => {
  const identity = IDENTITIES[header];
  if (!identity) throw new Error("Invalid or expired ID token");
  return identity;
};

const setup = () => {
  const db = fakeDb();
  db.seed("households", "hh-family", { name: "Family", members: { "uid-amir": { role: "owner" } } });
  db.seed("households", "hh-other", { name: "Other", members: { "uid-stranger": { role: "owner" } } });
  db.seed("users", "uid-amir", { householdIds: ["hh-family"], defaultHouseholdId: "hh-family" });
  // Existing user removed from their only household (stale pointers).
  db.seed("users", "uid-removed", { householdIds: ["hh-other"], defaultHouseholdId: "hh-other" });
  db.seed("recipes", "r-family", { title: "Family Soup", householdId: "hh-family", ingredients: [], instructions: [] });
  db.seed("recipes", "r-other", { title: "Other Stew", householdId: "hh-other", ingredients: [], instructions: [] });
  db.seed("recipes", "r-legacy", { title: "Legacy Cake", ingredients: [], instructions: [] });
  db.seed("mealPlans", "default", { entries: [] });
  const resolver = createScopeResolver({ db });
  const users = createUserService({ db, now: () => "2026-12-18T00:00:00.000Z" });
  const mealPlan = createMealPlanService({ db, logger: quiet });
  const recipes = createRecipeService({ db, logger: quiet, mealPlanService: mealPlan });
  const middleware = (enforced, overrides = {}) =>
    createHouseholdScopeMiddleware({
      resolveScope: resolver.resolveScope,
      verifyBearerToken: verify,
      bootstrapUser: users.bootstrapUser,
      logger: quiet,
      isEnforced: () => enforced,
      ...overrides,
    });
  return { db, resolver, users, recipes, mealPlan, middleware };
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
  return { status, body, nexted, scope: request.scope, headers };
};

test("flag parsing: only true/1 enforce, everything else is 1.7 mode", () => {
  assert.equal(isAuthRequired({}), false);
  assert.equal(isAuthRequired({ AUTH_REQUIRED: "false" }), false);
  assert.equal(isAuthRequired({ AUTH_REQUIRED: "yes" }), false);
  assert.equal(isAuthRequired({ AUTH_REQUIRED: "true" }), true);
  assert.equal(isAuthRequired({ AUTH_REQUIRED: " TRUE " }), true);
  assert.equal(isAuthRequired({ AUTH_REQUIRED: "1" }), true);
});

test("flag OFF is exactly 1.7: anonymous + invalid token pass legacy, member scoped", async () => {
  const { middleware } = setup();
  const mw = middleware(false);
  const anon = await run(mw, { path: "/api/recipes/getAll" });
  assert.equal(anon.nexted, true);
  assert.equal(anon.scope, null);
  const invalid = await run(mw, {
    path: "/api/mealplan",
    headers: { authorization: "Bearer invalid" },
  });
  assert.equal(invalid.nexted, true);
  assert.equal(invalid.scope, null);
  const mcpAnon = await run(mw, {
    method: "POST", path: "/mcp",
    body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_recipes" } },
  });
  assert.equal(mcpAnon.nexted, true);
  const member = await run(mw, {
    path: "/api/recipes/getAll",
    headers: { authorization: "Bearer user-amir" },
  });
  assert.deepEqual(member.scope, { uid: "uid-amir", householdId: "hh-family" });
  // Authenticated but no household yet: legacy, no bootstrap side effect.
  const noHousehold = await run(mw, {
    path: "/api/recipes/getAll",
    headers: { authorization: "Bearer user-new" },
  });
  assert.equal(noHousehold.nexted, true);
  assert.equal(noHousehold.scope, null);
});

test("flag ON: anonymous/invalid API requests get 401 AUTH_REQUIRED", async () => {
  const { middleware } = setup();
  const mw = middleware(true);
  for (const req of [
    { path: "/api/recipes/getAll" },
    { method: "POST", path: "/api/recipes/create" },
    { path: "/api/mealplan" },
    { path: "/api/recipes/getAll", headers: { authorization: "Bearer invalid" } },
    { path: "/api/recipes/getAll", headers: { authorization: "Basic abc" } },
  ]) {
    const r = await run(mw, req);
    assert.equal(r.status, 401, JSON.stringify(req));
    assert.equal(r.nexted, false);
    assert.equal(r.body.code, "AUTH_REQUIRED");
    assert.equal(r.headers["WWW-Authenticate"], "Bearer");
  }
  // Preflight and unscoped/public paths are never gated here.
  assert.equal((await run(mw, { method: "OPTIONS", path: "/api/recipes/getAll" })).nexted, true);
  assert.equal((await run(mw, { path: "/api/auth/status" })).nexted, true);
  assert.equal((await run(mw, { method: "POST", path: "/api/me/bootstrap" })).nexted, true);
  assert.equal((await run(mw, { method: "POST", path: "/api/invites/redeem" })).nexted, true);
});

test("flag ON: member proceeds scoped; cross-household stays 404", async () => {
  const { middleware, recipes } = setup();
  const mw = middleware(true);
  const member = await run(mw, {
    path: "/api/recipes/getAll",
    headers: { authorization: "Bearer user-amir" },
  });
  assert.equal(member.nexted, true);
  assert.deepEqual(member.scope, { uid: "uid-amir", householdId: "hh-family" });
  // Scoped list: family + untagged dual-read, never the other household.
  const list = await recipes.getAllRecipes(member.scope);
  assert.deepEqual(list.recipes.map((r) => r.id).sort(), ["r-family", "r-legacy"]);
  // Non-member X-Household-Id header: 404 in both flag states.
  for (const enforced of [true, false]) {
    const r = await run(middleware(enforced), {
      path: "/api/recipes/getAll",
      headers: { authorization: "Bearer user-amir", "x-household-id": "hh-other" },
    });
    assert.equal(r.status, 404);
    assert.equal(r.nexted, false);
  }
});

test("flag ON: MCP tool calls require auth, discovery stays open (§4)", async () => {
  const { middleware } = setup();
  const mw = middleware(true);
  const call = await run(mw, {
    method: "POST", path: "/mcp",
    body: { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "list_recipes", arguments: {} } },
  });
  assert.equal(call.status, 401);
  assert.equal(call.nexted, false);
  assert.equal(call.body.jsonrpc, "2.0");
  assert.equal(call.body.id, 7);
  assert.match(call.body.error.message, /Authentication required/);

  for (const method of ["initialize", "tools/list", "ping", "notifications/initialized"]) {
    const r = await run(mw, {
      method: "POST", path: "/mcp",
      body: { jsonrpc: "2.0", id: 1, method, params: {} },
    });
    assert.equal(r.nexted, true, method);
    assert.equal(r.scope, null);
  }
  // A batch smuggling a tool call among discovery messages is gated.
  const batch = await run(mw, {
    method: "POST", path: "/mcp",
    body: [
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "delete_recipe" } },
    ],
  });
  assert.equal(batch.status, 401);
  // resources/read (UI page) and unknown methods are gated too.
  for (const method of ["resources/read", "prompts/get", "whatever"]) {
    const r = await run(mw, { method: "POST", path: "/mcp", body: { jsonrpc: "2.0", id: 1, method } });
    assert.equal(r.status, 401, method);
  }
  assert.equal(isMcpDiscoveryRequest({ method: "tools/list" }), true);
  assert.equal(isMcpDiscoveryRequest(null), false);
  assert.equal(isMcpDiscoveryRequest([]), false);

  // Authenticated MCP call proceeds scoped.
  const memberCall = await run(mw, {
    method: "POST", path: "/mcp",
    headers: { authorization: "Bearer user-amir" },
    body: { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_recipes" } },
  });
  assert.equal(memberCall.nexted, true);
  assert.deepEqual(memberCall.scope, { uid: "uid-amir", householdId: "hh-family" });
});

test("flag ON: new signed-in user bootstraps to a solo household, empty rack", async () => {
  const { middleware, recipes, db } = setup();
  const mw = middleware(true);
  const r = await run(mw, {
    path: "/api/recipes/getAll",
    headers: { authorization: "Bearer user-new" },
  });
  assert.equal(r.nexted, true);
  assert.equal(r.scope.uid, "uid-new");
  assert.ok(r.scope.householdId);
  assert.notEqual(r.scope.householdId, "hh-family");
  // User + solo household were created; rack is scoped (dual-read legacy
  // doc only — no family/other recipes leak).
  assert.ok(db.store.has("users/uid-new"));
  const list = await recipes.getAllRecipes(r.scope);
  assert.deepEqual(list.recipes.map((x) => x.id), ["r-legacy"]);
  // Second request reuses the same household (idempotent).
  const again = await run(mw, {
    path: "/api/recipes/getAll",
    headers: { authorization: "Bearer user-new" },
  });
  assert.equal(again.scope.householdId, r.scope.householdId);
});

test("flag ON: user removed from only household is healed, not locked out", async () => {
  const { middleware, db } = setup();
  const r = await run(middleware(true), {
    path: "/api/mealplan",
    headers: { authorization: "Bearer user-removed" },
  });
  assert.equal(r.nexted, true);
  assert.ok(r.scope.householdId);
  assert.notEqual(r.scope.householdId, "hh-other");
  assert.equal(db.store.get("users/uid-removed").defaultHouseholdId, r.scope.householdId);
});

test("flag ON: still no household after bootstrap -> 403 NO_HOUSEHOLD", async () => {
  const { middleware } = setup();
  const mw = middleware(true, {
    resolveScope: async () => null,
    bootstrapUser: async () => ({}),
  });
  const r = await run(mw, {
    path: "/api/recipes/getAll",
    headers: { authorization: "Bearer user-amir" },
  });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, "NO_HOUSEHOLD");
  assert.equal(r.nexted, false);
});

test("resolver errors: fail-open flag OFF, fail-closed flag ON", async () => {
  const { middleware } = setup();
  const boom = { resolveScope: async () => { throw new Error("firestore down"); } };
  const off = await run(middleware(false, boom), {
    path: "/api/recipes/getAll",
    headers: { authorization: "Bearer user-amir" },
  });
  assert.equal(off.nexted, true);
  assert.equal(off.scope, null);
  const on = await run(middleware(true, boom), {
    path: "/api/recipes/getAll",
    headers: { authorization: "Bearer user-amir" },
  });
  assert.equal(on.status, 500);
  assert.equal(on.body.code, "SCOPE_RESOLUTION_FAILED");
  assert.equal(on.nexted, false);
  const onMcp = await run(middleware(true, boom), {
    method: "POST", path: "/mcp",
    headers: { authorization: "Bearer user-amir" },
    body: { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "list_recipes" } },
  });
  assert.equal(onMcp.status, 500);
  assert.equal(onMcp.body.id, 9);
});

test("bootstrap failure under enforcement is a fail-closed 500", async () => {
  const { middleware } = setup();
  const mw = middleware(true, {
    bootstrapUser: async () => { throw new Error("write failed"); },
  });
  const r = await run(mw, {
    path: "/api/recipes/getAll",
    headers: { authorization: "Bearer user-new" },
  });
  assert.equal(r.status, 500);
  assert.equal(r.body.code, "BOOTSTRAP_FAILED");
  assert.equal(r.nexted, false);
});
