const { db } = require("../../../setup");
const { NotFoundError, ConflictError, ValidationError } = require("../errors");
const { entryId, validateEntry, currentWeekStart, isDateKey, sortEntries } = require("./rules");

const COLLECTION = "mealPlans";
const DOC_ID = "default"; // Single shared family meal plan.
const RECIPES = "recipes";

const planRef = () => db.collection(COLLECTION).doc(DOC_ID);

const readEntries = (snapshot) => {
  const data = snapshot.exists ? snapshot.data() || {} : {};
  return Array.isArray(data.entries) ? data.entries : [];
};

const withIds = (entries) => entries.map((entry) => ({ ...entry, id: entryId(entry) }));

const assertRecipeExists = async (recipeId) => {
  const snapshot = await db.collection(RECIPES).doc(recipeId).get();
  if (!snapshot.exists) throw new ValidationError(`No recipe found with id: ${recipeId}`);
};

// Applies `mutate` to the stored entries inside a transaction, so concurrent edits from the app
// and from AI clients can't overwrite each other. `mutate` returns the new entries and a result.
const mutatePlan = (mutate) =>
  db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(planRef());
    const { entries, result } = mutate(readEntries(snapshot));
    transaction.set(planRef(), { entries });
    return result;
  });

// Entries from this week onward. Past weeks are kept in storage as history but aren't returned
// unless the caller asks for an earlier `from` date.
const getMealPlan = async ({ from } = {}) => {
  const start = from ?? currentWeekStart();
  const snapshot = await planRef().get();
  const entries = readEntries(snapshot).filter((entry) => isDateKey(entry.date) && entry.date >= start);
  return { from: start, entries: withIds(sortEntries(entries)) };
};

// Replaces entries from `from` onward. Earlier entries are history and are left untouched.
const setMealPlan = async (entries, from = currentWeekStart()) => {
  if (!Array.isArray(entries)) throw new ValidationError("entries must be an array.");
  const incoming = entries.map(validateEntry);
  const earlier = incoming.find((entry) => entry.date < from);
  if (earlier) throw new ValidationError(`Entries before ${from} are history and cannot be changed (${earlier.date}).`);
  await Promise.all([...new Set(incoming.map((entry) => entry.recipeId))].map(assertRecipeExists));

  return mutatePlan((existing) => {
    const ids = new Set();
    const fresh = incoming.filter((entry) => {
      const id = entryId(entry);
      if (ids.has(id)) return false;
      ids.add(id);
      return true;
    });
    return { entries: [...existing.filter((entry) => entry.date < from), ...fresh], result: true };
  });
};

const addMealPlanEntry = async (input) => {
  const entry = validateEntry(input);
  await assertRecipeExists(entry.recipeId);
  const id = entryId(entry);
  return mutatePlan((existing) => {
    if (existing.some((current) => entryId(current) === id)) {
      throw new ConflictError("That recipe is already planned for this meal.");
    }
    return { entries: [...existing, entry], result: { ...entry, id } };
  });
};

const updateMealPlanEntry = async (id, changes) => {
  if (changes.recipeId !== undefined) await assertRecipeExists(changes.recipeId);
  return mutatePlan((existing) => {
    const index = existing.findIndex((entry) => entryId(entry) === id);
    if (index === -1) throw new NotFoundError(`No meal plan entry with id: ${id}`);
    const updated = validateEntry({ ...existing[index], ...changes });
    const updatedId = entryId(updated);
    const clash = existing.some((entry, i) => i !== index && entryId(entry) === updatedId);
    if (clash) throw new ConflictError("That recipe is already planned for this meal.");
    const next = existing.map((entry, i) => (i === index ? updated : entry));
    return { entries: next, result: { ...updated, id: updatedId } };
  });
};

const deleteMealPlanEntry = async (id) =>
  mutatePlan((existing) => {
    const remaining = existing.filter((entry) => entryId(entry) !== id);
    if (remaining.length === existing.length) throw new NotFoundError(`No meal plan entry with id: ${id}`);
    return { entries: remaining, result: { deleted: true, id } };
  });

// Called when a recipe is deleted, so the planner never points at a recipe that no longer exists.
const removeRecipeFromPlan = async (recipeId) =>
  mutatePlan((existing) => {
    const remaining = existing.filter((entry) => entry.recipeId !== recipeId);
    return { entries: remaining, result: remaining.length !== existing.length };
  });

module.exports = {
  getMealPlan,
  setMealPlan,
  addMealPlanEntry,
  updateMealPlanEntry,
  deleteMealPlanEntry,
  removeRecipeFromPlan,
};
