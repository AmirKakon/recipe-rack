// Pure meal-plan rules (no Firestore), so they can be tested without the backend.

const { ValidationError } = require("../errors");

const MEAL_TYPES = ["breakfast", "lunch", "dinner"];
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

const isDateKey = (value) => typeof value === "string" && DATE_KEY.test(value);

// An entry's id is derived from its contents, so clients can address entries without the
// backend storing ids, and an entry keeps its id across reads.
const entryId = ({ date, mealType, recipeId }) => `${date}_${mealType}_${recipeId}`;

const validateEntry = (entry) => {
  if (!entry || typeof entry !== "object") throw new ValidationError("Entry must be an object.");
  const { date, mealType, recipeId } = entry;
  if (!isDateKey(date)) throw new ValidationError("date must be in YYYY-MM-DD format.");
  if (!MEAL_TYPES.includes(mealType)) throw new ValidationError(`mealType must be one of: ${MEAL_TYPES.join(", ")}.`);
  if (typeof recipeId !== "string" || recipeId.trim() === "") throw new ValidationError("recipeId is required.");
  return { date, mealType, recipeId: recipeId.trim() };
};

// The Sunday that starts the week containing `now`, as YYYY-MM-DD in Israel time
// (the family's time zone), so a server running in UTC doesn't roll the week over early.
const currentWeekStart = (now = new Date()) => {
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jerusalem",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const [year, month, day] = today.split("-").map(Number);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return new Date(Date.UTC(year, month - 1, day - weekday)).toISOString().slice(0, 10);
};

const MEAL_ORDER = Object.fromEntries(MEAL_TYPES.map((type, index) => [type, index]));
const sortEntries = (entries) =>
  [...entries].sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      MEAL_ORDER[a.mealType] - MEAL_ORDER[b.mealType] ||
      a.recipeId.localeCompare(b.recipeId)
  );

module.exports = { MEAL_TYPES, isDateKey, entryId, validateEntry, currentWeekStart, sortEntries };
