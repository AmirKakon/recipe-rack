// Mocked tests for Phase 1 step 1.6 backfill migration
// (no production writes, no Firebase).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  parseArgs,
  runBackfill,
} = require("../scripts/backfill-household");

// In-memory Firestore stand-in: collection get, doc get/set/update, batch.
// Merge-set deep-merges nested maps and update() replaces fields exactly,
// mirroring real Firestore (lessons from PR #19/#21).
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

const fakeDb = (seed = {}) => {
  const store = new Map(Object.entries(structuredClone(seed)));
  let writes = 0;
  const docRef = (collection, id) => ({
    id,
    path: `${collection}/${id}`,
    async get() {
      return {
        id,
        exists: store.has(this.path),
        data: () => structuredClone(store.get(this.path)),
      };
    },
    async set(data, options) {
      writes += 1;
      if (options && options.merge && store.has(this.path)) {
        store.set(this.path, deepMerge(store.get(this.path), data));
      } else {
        store.set(this.path, structuredClone(data));
      }
    },
    async update(data) {
      writes += 1;
      if (!store.has(this.path)) throw new Error(`No document to update: ${this.path}`);
      store.set(this.path, { ...store.get(this.path), ...structuredClone(data) });
    },
  });
  return {
    store,
    get writes() {
      return writes;
    },
    collection: (name) => ({
      doc: (id) => docRef(name, id),
      async get() {
        const docs = [...store.entries()]
          .filter(([path]) => path.startsWith(`${name}/`))
          .map(([path, data]) => ({
            id: path.slice(name.length + 1),
            data: () => structuredClone(data),
          }));
        return { docs };
      },
    }),
    batch: () => {
      const ops = [];
      return {
        update: (ref, data) => ops.push(() => ref.update(data)),
        set: (ref, data, options) => ops.push(() => ref.set(data, options)),
        commit: async () => {
          for (const op of ops) await op();
        },
      };
    },
  };
};

const seed = () => ({
  "households/hh-1": {
    name: "Kakon family",
    createdBy: "uid-owner",
    members: {
      "uid-owner": { role: "owner", joinedAt: 1 },
      "uid-editor": { role: "editor", joinedAt: 2 },
    },
  },
  "recipes/r1": { title: "One" },
  "recipes/r2": { title: "Two", householdId: "hh-1", createdBy: "uid-editor" },
  "recipes/r3": { title: "Three", createdBy: "uid-editor" },
  "mealPlans/default": { entries: [{ date: "2026-12-20", recipeId: "r1" }] },
});

const quiet = () => {};
const base = { householdId: "hh-1", ownerUid: "uid-owner", log: quiet };

test("parseArgs: dry-run default, apply explicit, ids required", () => {
  assert.equal(parseArgs(["--household-id", "h", "--owner-uid", "u"]).apply, false);
  assert.equal(
    parseArgs(["--household-id", "h", "--owner-uid", "u", "--apply"]).apply,
    true
  );
  assert.throws(() => parseArgs(["--owner-uid", "u", "--apply"]), /household-id/);
  assert.throws(() => parseArgs(["--household-id", "h"]), /owner-uid/);
  assert.throws(
    () => parseArgs(["--household-id", "h", "--owner-uid", "u", "--bogus"]),
    /Unknown argument/
  );
});

test("dry-run reports counts and writes nothing", async () => {
  const db = fakeDb(seed());
  const report = await runBackfill(db, { ...base, apply: false });
  assert.equal(report.mode, "dry-run");
  assert.deepEqual(report.recipes, {
    total: 3,
    alreadyTagged: 1,
    toTag: 2,
    missingCreatedBy: 1,
    conflicts: [],
  });
  assert.equal(report.mealPlan.action, "copy");
  assert.equal(report.mealPlan.legacyEntries, 1);
  assert.equal(db.writes, 0);
  assert.equal(db.store.has("mealPlans/hh-1"), false);
});

test("apply tags only missing, preserves createdBy, copies meal plan", async () => {
  const db = fakeDb(seed());
  const report = await runBackfill(db, { ...base, apply: true });
  assert.equal(db.store.get("recipes/r1").householdId, "hh-1");
  assert.equal(db.store.get("recipes/r1").createdBy, "uid-owner");
  assert.equal(db.store.get("recipes/r3").householdId, "hh-1");
  assert.equal(db.store.get("recipes/r3").createdBy, "uid-editor"); // untouched
  assert.equal(db.store.get("recipes/r2").createdBy, "uid-editor"); // untouched
  assert.deepEqual(db.store.get("mealPlans/hh-1"), db.store.get("mealPlans/default"));
  assert.equal(report.verified.recipesTagged, 3);
  assert.equal(report.verified.recipesUntagged, 0);
  assert.equal(report.verified.mealPlanMatchesLegacy, true);
});

test("apply is idempotent: second run writes nothing", async () => {
  const db = fakeDb(seed());
  await runBackfill(db, { ...base, apply: true });
  const writesAfterFirst = db.writes;
  const report = await runBackfill(db, { ...base, apply: true });
  assert.equal(report.recipes.toTag, 0);
  assert.equal(report.mealPlan.action, "skip-identical");
  assert.equal(report.written, 0);
  assert.equal(db.writes, writesAfterFirst);
});

test("conflicting householdId aborts before any write", async () => {
  const data = seed();
  data["recipes/r9"] = { title: "Other", householdId: "hh-other" };
  const db = fakeDb(data);
  await assert.rejects(runBackfill(db, { ...base, apply: true }), /Conflicts found/);
  assert.equal(db.writes, 0);
  assert.equal(db.store.get("recipes/r1").householdId, undefined);
});

test("existing different meal plan target is a conflict, never overwritten", async () => {
  const data = seed();
  data["mealPlans/hh-1"] = { entries: [{ date: "2026-12-21", recipeId: "r2" }] };
  const db = fakeDb(data);
  await assert.rejects(runBackfill(db, { ...base, apply: true }), /Conflicts found/);
  assert.equal(db.writes, 0);
});

test("unknown household or non-owner aborts before any write", async () => {
  const db = fakeDb(seed());
  await assert.rejects(
    runBackfill(db, { ...base, householdId: "hh-nope", apply: true }),
    /No household document/
  );
  await assert.rejects(
    runBackfill(db, { ...base, ownerUid: "uid-editor", apply: true }),
    /not the owner/
  );
  assert.equal(db.writes, 0);
});

test("batched writes respect batchSize", async () => {
  const data = seed();
  for (let i = 0; i < 10; i += 1) data[`recipes/bulk-${i}`] = { title: `Bulk ${i}` };
  const db = fakeDb(data);
  const report = await runBackfill(db, { ...base, apply: true, batchSize: 3 });
  assert.equal(report.verified.recipesTagged, 13);
  assert.equal(report.verified.recipesUntagged, 0);
});
