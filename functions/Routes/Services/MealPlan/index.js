const { NotFoundError, ConflictError, ValidationError } = require("../errors");
const { entryId, validateEntry, currentWeekStart, isDateKey, sortEntries } = require("./rules");
const { isRecipeVisible } = require("../HouseholdScope");

const COLLECTION = "mealPlans";
const LEGACY_DOC_ID = "default"; // Pre-multi-user shared family meal plan.
const RECIPES = "recipes";

// Phase 1 step 1.7: meal plans are household-scoped with dual-read.
// scope = { uid, householdId } | null (anonymous/legacy).
// - Member: read/write mealPlans/{householdId}; if that doc does not exist
//   yet, reads fall back to mealPlans/default and the first write seeds the
//   household doc from default's entries (so nothing appears to vanish).
// - Anonymous: mealPlans/default exactly as before. `default` is never
//   deleted here (that is step 1.9, after a quiet period).
const createMealPlanService = ({ db, logger } = {}) => {
  if (!db) throw new Error("createMealPlanService requires a db");
  const log = logger || console;

  const legacyRef = () => db.collection(COLLECTION).doc(LEGACY_DOC_ID);
  const planRef = (scope) =>
    scope && scope.householdId
      ? db.collection(COLLECTION).doc(scope.householdId)
      : legacyRef();

  const readEntries = (snapshot) => {
    const data = snapshot.exists ? snapshot.data() || {} : {};
    return Array.isArray(data.entries) ? data.entries : [];
  };

  const withIds = (entries) => entries.map((entry) => ({ ...entry, id: entryId(entry) }));

  const assertRecipeExists = async (recipeId, scope) => {
    const snapshot = await db.collection(RECIPES).doc(recipeId).get();
    // Cross-household recipes are 404 for members (existence not leaked);
    // a genuinely missing recipe keeps the historical validation error.
    if (snapshot.exists && !isRecipeVisible(snapshot.data(), scope)) {
      throw new NotFoundError(`No recipe found with id: ${recipeId}`);
    }
    if (!snapshot.exists) throw new ValidationError(`No recipe found with id: ${recipeId}`);
  };

  // Effective entries for a scope. `get` is (ref) => Promise<snapshot> so
  // transaction reads stay ordered before writes (PR #19 lesson).
  const readEffectiveEntries = async (get, scope) => {
    const snapshot = await get(planRef(scope));
    if (snapshot.exists || !scope) return readEntries(snapshot);
    const legacy = await get(legacyRef());
    if (legacy.exists) {
      try {
        log.info("dual_read_fallback", { kind: "mealPlan", householdId: scope.householdId });
      } catch {}
    }
    return readEntries(legacy);
  };

  const mutatePlan = (mutate, scope) =>
    db.runTransaction(async (transaction) => {
      const existing = await readEffectiveEntries((ref) => transaction.get(ref), scope);
      const { entries, result } = mutate(existing);
      transaction.set(planRef(scope), { entries });
      return result;
    });

  const getMealPlan = async ({ from } = {}, scope = null) => {
    const start = from ?? currentWeekStart();
    const all = await readEffectiveEntries((ref) => ref.get(), scope);
    const entries = all.filter((entry) => isDateKey(entry.date) && entry.date >= start);
    return { from: start, entries: withIds(sortEntries(entries)) };
  };

  const setMealPlan = async (entries, from = currentWeekStart(), scope = null) => {
    if (!Array.isArray(entries)) throw new ValidationError("entries must be an array.");
    const incoming = entries.map(validateEntry);
    const earlier = incoming.find((entry) => entry.date < from);
    if (earlier) throw new ValidationError(`Entries before ${from} are history and cannot be changed (${earlier.date}).`);
    await Promise.all([...new Set(incoming.map((entry) => entry.recipeId))].map((id) => assertRecipeExists(id, scope)));
    return mutatePlan((existing) => {
      const ids = new Set();
      const fresh = incoming.filter((entry) => {
        const id = entryId(entry);
        if (ids.has(id)) return false;
        ids.add(id);
        return true;
      });
      return { entries: [...existing.filter((entry) => entry.date < from), ...fresh], result: true };
    }, scope);
  };

  const addMealPlanEntry = async (input, scope = null) => {
    const entry = validateEntry(input);
    await assertRecipeExists(entry.recipeId, scope);
    const id = entryId(entry);
    return mutatePlan((existing) => {
      if (existing.some((current) => entryId(current) === id)) {
        throw new ConflictError("That recipe is already planned for this meal.");
      }
      return { entries: [...existing, entry], result: { ...entry, id } };
    }, scope);
  };

  const updateMealPlanEntry = async (id, changes, scope = null) => {
    if (changes.recipeId !== undefined) await assertRecipeExists(changes.recipeId, scope);
    return mutatePlan((existing) => {
      const index = existing.findIndex((entry) => entryId(entry) === id);
      if (index === -1) throw new NotFoundError(`No meal plan entry with id: ${id}`);
      const updated = validateEntry({ ...existing[index], ...changes });
      const updatedId = entryId(updated);
      const clash = existing.some((entry, i) => i !== index && entryId(entry) === updatedId);
      if (clash) throw new ConflictError("That recipe is already planned for this meal.");
      const next = existing.map((entry, i) => (i === index ? updated : entry));
      return { entries: next, result: { ...updated, id: updatedId } };
    }, scope);
  };

  const deleteMealPlanEntry = async (id, scope = null) =>
    mutatePlan((existing) => {
      const remaining = existing.filter((entry) => entryId(entry) !== id);
      if (remaining.length === existing.length) throw new NotFoundError(`No meal plan entry with id: ${id}`);
      return { entries: remaining, result: { deleted: true, id } };
    }, scope);

  const removeRecipeFromPlan = async (recipeId, scope = null) =>
    mutatePlan((existing) => {
      const remaining = existing.filter((entry) => entry.recipeId !== recipeId);
      return { entries: remaining, result: remaining.length !== existing.length };
    }, scope);

  return { getMealPlan, setMealPlan, addMealPlanEntry, updateMealPlanEntry, deleteMealPlanEntry, removeRecipeFromPlan };
};

// Production wiring (lazy: importing in tests has no side effects).
let defaultService = null;
const getDefaultService = () => {
  if (!defaultService) {
    const { db, logger } = require("../../../setup");
    defaultService = createMealPlanService({ db, logger });
  }
  return defaultService;
};
const delegate = (name) => (...args) => getDefaultService()[name](...args);

module.exports = {
  createMealPlanService,
  getMealPlan: delegate("getMealPlan"),
  setMealPlan: delegate("setMealPlan"),
  addMealPlanEntry: delegate("addMealPlanEntry"),
  updateMealPlanEntry: delegate("updateMealPlanEntry"),
  deleteMealPlanEntry: delegate("deleteMealPlanEntry"),
  removeRecipeFromPlan: delegate("removeRecipeFromPlan"),
};
