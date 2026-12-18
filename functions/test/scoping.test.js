// Mocked tests for Phase 1 step 1.7 household scoping + dual-read
// (no production writes, no Firebase).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createScopeResolver } = require("../Routes/Services/HouseholdScope");
const { createRecipeService } = require("../Routes/Services/Recipes");
const { createMealPlanService } = require("../Routes/Services/MealPlan");
const { createHouseholdScopeMiddleware } = require("../Routes/Middleware/householdScope");
const { NotFoundError } = require("../Routes/Services/errors");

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

const setup = () => {
  const db = fakeDb();
  db.seed("households", "hh-family", { name: "Family", members: { "uid-amir": { role: "owner" }, "uid-wife": { role: "editor" } } });
  db.seed("households", "hh-solo", { name: "Amir's household", members: { "uid-amir": { role: "owner" } } });
  db.seed("households", "hh-other", { name: "Other", members: { "uid-stranger": { role: "owner" } } });
  db.seed("users", "uid-amir", { householdIds: ["hh-solo", "hh-family"], defaultHouseholdId: "hh-family" });
  db.seed("users", "uid-stranger", { householdIds: ["hh-other"], defaultHouseholdId: "hh-other" });
  db.seed("recipes", "r-family", { title: "Family Soup", householdId: "hh-family", createdBy: "uid-amir", ingredients: [], instructions: [] });
  db.seed("recipes", "r-other", { title: "Other Stew", householdId: "hh-other", createdBy: "uid-stranger", ingredients: [], instructions: [] });
  db.seed("recipes", "r-legacy", { title: "Legacy Cake", ingredients: [], instructions: [] });
  db.seed("mealPlans", "default", { entries: [{ date: "2999-01-03", mealType: "dinner", recipeId: "r-family" }] });
  const mealPlan = createMealPlanService({ db, logger: quiet });
  const recipes = createRecipeService({ db, logger: quiet, mealPlanService: mealPlan });
  const resolver = createScopeResolver({ db });
  return { db, mealPlan, recipes, resolver };
};

const familyScope = { uid: "uid-amir", householdId: "hh-family" };

test("scope resolution: default household, header switch, non-member 404, anonymous null", async () => {
  const { resolver } = setup();
  assert.deepEqual(await resolver.resolveScope({ user: { uid: "uid-amir" } }), familyScope);
  assert.deepEqual(
    await resolver.resolveScope({ user: { uid: "uid-amir" }, requestedHouseholdId: "hh-solo" }),
    { uid: "uid-amir", householdId: "hh-solo" }
  );
  await assert.rejects(
    resolver.resolveScope({ user: { uid: "uid-amir" }, requestedHouseholdId: "hh-other" }),
    NotFoundError
  );
  await assert.rejects(
    resolver.resolveScope({ user: { uid: "uid-amir" }, requestedHouseholdId: "hh-missing" }),
    NotFoundError
  );
  assert.equal(await resolver.resolveScope({ user: null, requestedHouseholdId: "hh-family" }), null);
  assert.equal(await resolver.resolveScope({ user: { uid: "uid-new" } }), null); // bootstrap pending -> legacy
});

test("scoped list excludes other household, includes untagged legacy; anonymous unchanged", async () => {
  const { recipes } = setup();
  const scoped = await recipes.getAllRecipes(familyScope);
  assert.deepEqual(scoped.recipes.map((r) => r.id).sort(), ["r-family", "r-legacy"]);
  const anon = await recipes.getAllRecipes(null);
  assert.deepEqual(anon.recipes.map((r) => r.id).sort(), ["r-family", "r-legacy", "r-other"]);
});

test("cross-household get/update/delete are 404 for members; anonymous still works", async () => {
  const { recipes, db } = setup();
  await assert.rejects(recipes.getRecipe("r-other", familyScope), NotFoundError);
  await assert.rejects(recipes.updateRecipe({ id: "r-other", title: "Hijack" }, familyScope), NotFoundError);
  await assert.rejects(recipes.deleteRecipe("r-other", familyScope), NotFoundError);
  assert.equal(db.store.get("recipes/r-other").title, "Other Stew");
  assert.equal((await recipes.getRecipe("r-other", null)).title, "Other Stew");
  assert.equal((await recipes.getRecipe("r-legacy", familyScope)).title, "Legacy Cake");
});

test("create stamps household + creator and strips client-supplied ownership", async () => {
  const { recipes, db } = setup();
  const { recipeId } = await recipes.createRecipe(
    { title: "New", ingredients: [], instructions: [], householdId: "hh-other", createdBy: "uid-stranger" },
    familyScope
  );
  assert.equal(db.store.get(`recipes/${recipeId}`).householdId, "hh-family");
  assert.equal(db.store.get(`recipes/${recipeId}`).createdBy, "uid-amir");
  const anon = await recipes.createRecipe(
    { title: "Anon", ingredients: [], instructions: [], householdId: "hh-family" },
    null
  );
  assert.equal(db.store.get(`recipes/${anon.recipeId}`).householdId, undefined);
});

test("updating untagged legacy recipe adopts it; ownership fields immutable", async () => {
  const { recipes, db } = setup();
  await recipes.updateRecipe({ id: "r-legacy", isFavorite: true, householdId: "hh-other" }, familyScope);
  assert.equal(db.store.get("recipes/r-legacy").householdId, "hh-family");
  assert.equal(db.store.get("recipes/r-legacy").createdBy, "uid-amir");
  await recipes.updateRecipe({ id: "r-family", householdId: "hh-other", createdBy: "x" }, familyScope);
  assert.equal(db.store.get("recipes/r-family").householdId, "hh-family");
});

test("meal plan dual-read: member falls back to default, first write seeds household doc", async () => {
  const { mealPlan, db } = setup();
  const read = await mealPlan.getMealPlan({ from: "2999-01-01" }, familyScope);
  assert.equal(read.entries.length, 1);
  assert.equal(db.store.has("mealPlans/hh-family"), false);
  await mealPlan.addMealPlanEntry({ date: "2999-01-04", mealType: "lunch", recipeId: "r-legacy" }, familyScope);
  assert.equal(db.store.get("mealPlans/hh-family").entries.length, 2); // seeded + new
  assert.equal(db.store.get("mealPlans/default").entries.length, 1); // legacy untouched
  const anon = await mealPlan.getMealPlan({ from: "2999-01-01" }, null);
  assert.equal(anon.entries.length, 1);
});

test("meal plan rejects other household's recipe with 404 for members", async () => {
  const { mealPlan } = setup();
  await assert.rejects(
    mealPlan.addMealPlanEntry({ date: "2999-01-05", mealType: "dinner", recipeId: "r-other" }, familyScope),
    NotFoundError
  );
});

test("scope middleware: non-member header 404, anonymous passes legacy, member scoped", async () => {
  const { resolver } = setup();
  const mw = createHouseholdScopeMiddleware({
    resolveScope: resolver.resolveScope,
    verifyBearerToken: async () => ({ uid: "uid-amir" }),
    logger: quiet,
  });
  const run = async (req) => {
    let status = null; let nexted = false;
    const res = { status: (s) => { status = s; return { send: () => {} }; } };
    await mw(req, res, () => { nexted = true; });
    return { status, nexted, scope: req.scope };
  };
  const bad = await run({ path: "/api/recipes/getAll", headers: { authorization: "Bearer x", "x-household-id": "hh-other" } });
  assert.equal(bad.status, 404);
  assert.equal(bad.nexted, false);
  const anon = await run({ path: "/api/recipes/getAll", headers: {} });
  assert.equal(anon.nexted, true);
  assert.equal(anon.scope, null);
  const member = await run({ path: "/mcp", headers: { authorization: "Bearer x" } });
  assert.deepEqual(member.scope, familyScope);
  const unscoped = await run({ path: "/api/me/households", headers: { authorization: "Bearer x", "x-household-id": "hh-other" } });
  assert.equal(unscoped.nexted, true);
});
