// Normalizes free-text ingredient quantities so every client (web app, MCP, AI scans)
// stores one consistent format: ASCII fractions, digits instead of number words,
// one spelling per unit, and lowercase descriptive amounts ("pinch", "to taste").

const UNICODE_FRACTIONS = {
  "½": "1/2", "⅓": "1/3", "⅔": "2/3", "¼": "1/4", "¾": "3/4", "⅕": "1/5", "⅖": "2/5", "⅗": "3/5", "⅘": "4/5",
  "⅙": "1/6", "⅚": "5/6", "⅛": "1/8", "⅜": "3/8", "⅝": "5/8", "⅞": "7/8",
};

// Leading number words, longest phrases first so "half an" wins over "half".
const NUMBER_WORDS = [
  [/^(?:a\s+)?half(?:\s+(?:an?|of\s+an?|of))?(?=\s|$)/i, "1/2"],
  [/^(?:a\s+)?quarter(?:\s+(?:of\s+)?an?|\s+of)?(?=\s|$)/i, "1/4"],
  [/^(?:a\s+)?dozen(?=\s|$)/i, "12"],
  [/^one(?=\s|$)/i, "1"], [/^two(?=\s|$)/i, "2"], [/^three(?=\s|$)/i, "3"], [/^four(?=\s|$)/i, "4"],
  [/^five(?=\s|$)/i, "5"], [/^six(?=\s|$)/i, "6"], [/^seven(?=\s|$)/i, "7"], [/^eight(?=\s|$)/i, "8"],
  [/^nine(?=\s|$)/i, "9"], [/^ten(?=\s|$)/i, "10"], [/^eleven(?=\s|$)/i, "11"], [/^twelve(?=\s|$)/i, "12"],
  [/^חצי(?=\s|$)/, "1/2"], [/^רבע(?=\s|$)/, "1/4"], [/^(?:אחד|אחת)(?=\s|$)/, "1"],
  [/^(?:שתיים|שתי|שניים|שני)(?=\s|$)/, "2"], [/^(?:שלושה|שלושת|שלוש)(?=\s|$)/, "3"],
  [/^(?:ארבעה|ארבעת|ארבע)(?=\s|$)/, "4"], [/^(?:חמישה|חמשת|חמש)(?=\s|$)/, "5"],
];

// Case matters only for the single letters: "T" is a tablespoon, "t" a teaspoon.
const CASE_SENSITIVE_UNITS = { T: "tbsp", "T.": "tbsp", t: "tsp", "t.": "tsp" };
const UNITS = {
  tbsp: ["tbsp", "tbsps", "tbs", "tb", "tablespoon", "tablespoons"],
  tsp: ["tsp", "tsps", "ts", "teaspoon", "teaspoons"],
  cup: ["cup", "cups", "c", "c."],
  g: ["g", "gr", "gram", "grams"],
  kg: ["kg", "kgs", "kilo", "kilos", "kilogram", "kilograms"],
  mg: ["mg"],
  ml: ["ml", "mls", "milliliter", "milliliters", "millilitre", "millilitres"],
  L: ["l", "lt", "liter", "liters", "litre", "litres"],
  lb: ["lb", "lbs", "pound", "pounds"],
  oz: ["oz", "ounce", "ounces"],
};
const UNIT_LOOKUP = Object.fromEntries(
  Object.entries(UNITS).flatMap(([canonical, spellings]) => spellings.map((s) => [s, canonical]))
);
const ATTACHED_UNITS = new Set(["g", "kg", "mg", "ml"]);

const AMOUNT = String.raw`\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:\.\d+)?`;
const LEADING = new RegExp(
  String.raw`^((?:~|about|approx\.?|approximately)?\s*)(${AMOUNT})((?:\s*(?:-|–|to)\s*)(?:${AMOUNT}))?(\s*)([A-Za-z.]+)?(\(s\))?(?=$|[\s,(])(.*)$`,
  "is"
);

const parseAmount = (amount) => {
  const mixed = amount.match(/^(\d+)\s+(\d+)\/(\d+)$/);
  if (mixed) return Number(mixed[1]) + Number(mixed[2]) / Number(mixed[3]);
  const fraction = amount.match(/^(\d+)\/(\d+)$/);
  if (fraction) return Number(fraction[1]) / Number(fraction[2]);
  return parseFloat(amount);
};

const normalizeFractions = (text) =>
  text
    .replace(/⁄/g, "/")
    .replace(/(\d)?\s*([½⅓⅔¼¾⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞])/g, (_, whole, symbol) =>
      whole ? `${whole} ${UNICODE_FRACTIONS[symbol]}` : UNICODE_FRACTIONS[symbol]
    );

const replaceLeadingNumberWord = (text) => {
  const entry = NUMBER_WORDS.find(([pattern]) => pattern.test(text));
  const replaced = entry ? text.replace(entry[0], entry[1]) : text;
  return replaced.replace(/^(\d+)\s+and\s+a\s+half(?=\s|$)/i, "$1 1/2");
};

const canonicalUnit = (unit, amount, range) => {
  const canonical = CASE_SENSITIVE_UNITS[unit] || UNIT_LOOKUP[unit.toLowerCase()];
  if (!canonical) return null;
  if (canonical !== "cup") return canonical;
  const largest = parseAmount((range || "").replace(/^\s*(?:-|–|to)\s*/i, "") || amount);
  return largest > 1 ? "cups" : "cup";
};

const normalizeQuantity = (quantity) => {
  if (typeof quantity !== "string") return quantity;
  const text = replaceLeadingNumberWord(normalizeFractions(quantity.replace(/\s+/g, " ").trim()));

  const match = text.match(LEADING);
  if (!match) {
    // Purely descriptive amounts ("Pinch", "to Taste", "SPLASH") read best in lowercase; Hebrew is unaffected.
    return /[a-z]/i.test(text) ? text.toLowerCase() : text;
  }

  const [, prefix, amount, range = "", spacing, unit = "", plural = "", rest] = match;
  const unitText = unit ? canonicalUnit(unit, amount, range) : null;
  const words = unitText ? rest : `${unit}${plural}${rest}`;
  const trailing = (words === words.toUpperCase() ? words.toLowerCase() : words).replace(
    /\(([^)]*)\)/g,
    (_, inner) => `(${normalizeQuantity(inner)})`
  );
  const lead = `${prefix.toLowerCase()}${amount}${range}`;

  if (unitText) {
    const separator = ATTACHED_UNITS.has(unitText) && !`${amount}${range}`.includes("/") ? "" : " ";
    return `${lead}${separator}${unitText}${trailing}`;
  }
  return `${lead}${spacing}${trailing}`;
};

const normalizeIngredients = (ingredients) =>
  Array.isArray(ingredients)
    ? ingredients.map((ingredient) =>
        ingredient && typeof ingredient === "object"
          ? { ...ingredient, quantity: normalizeQuantity(ingredient.quantity) }
          : ingredient
      )
    : ingredients;

module.exports = { normalizeQuantity, normalizeIngredients };
