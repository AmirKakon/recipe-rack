// Scales free-text ingredient quantities like "2 cups", "1 1/2 tsp", "¼ cup", "350-400g", "75g (5 Tbsp)".

const COMMON_FRACTIONS: [number, string][] = [
  [1 / 8, '1/8'],
  [1 / 4, '1/4'],
  [1 / 3, '1/3'],
  [3 / 8, '3/8'],
  [1 / 2, '1/2'],
  [5 / 8, '5/8'],
  [2 / 3, '2/3'],
  [3 / 4, '3/4'],
  [7 / 8, '7/8'],
];

const UNICODE_FRACTIONS: Record<string, string> = {
  '½': '1/2', '⅓': '1/3', '⅔': '2/3', '¼': '1/4', '¾': '3/4', '⅕': '1/5', '⅖': '2/5', '⅗': '3/5', '⅘': '4/5',
  '⅙': '1/6', '⅚': '5/6', '⅛': '1/8', '⅜': '3/8', '⅝': '5/8', '⅞': '7/8',
};

const AMOUNT = String.raw`\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:\.\d+)?`;
const LEADING_AMOUNT = new RegExp(
  String.raw`^(\s*(?:~|about|approx\.?|approximately)?\s*)(${AMOUNT})(?:(\s*(?:-|–|to)\s*)(${AMOUNT}))?(.*)$`,
  'is'
);
const AMOUNT_TOKEN = new RegExp(AMOUNT, 'g');
// A parenthetical after one of these is an equivalent measure ("75g (5 Tbsp)") and scales too;
// after a bare count it is usually a package size ("1 (400ml)") and must stay as is.
const MEASUREMENT_UNIT = /^\s*(?:g|grams?|kg|kilos?|mg|ml|l|liters?|litres?|oz|ounces?|lbs?|pounds?|cups?|c|tbsps?|tablespoons?|tsps?|teaspoons?|t)\b/i;
// Metric amounts read naturally as decimals ("2.5ml"), not cooking fractions ("2 1/2ml").
const METRIC_UNIT = /^\s*(?:g|grams?|kg|kilos?|mg|ml|l|liters?|litres?)\b/i;

/** Formats a number using common cooking fractions where close enough (decimals for metric). */
const formatQuantityNumber = (value: number, useDecimal = false): string => {
  if (!isFinite(value)) return '';
  if (useDecimal) return String(Math.round(value * 100) / 100);
  const rounded = Math.round(value * 1000) / 1000;
  const whole = Math.floor(rounded);
  const frac = rounded - whole;

  if (frac < 0.02) return String(whole);

  let fracLabel = '';
  let best = 0.03;
  for (const [val, label] of COMMON_FRACTIONS) {
    const diff = Math.abs(frac - val);
    if (diff < best) {
      best = diff;
      fracLabel = label;
    }
  }

  if (fracLabel) return whole > 0 ? `${whole} ${fracLabel}` : fracLabel;
  return String(Math.round(rounded * 100) / 100);
};

const parseAmount = (amount: string): number => {
  const mixed = amount.match(/^(\d+)\s+(\d+)\/(\d+)$/);
  if (mixed) return parseInt(mixed[1], 10) + parseInt(mixed[2], 10) / parseInt(mixed[3], 10);
  const frac = amount.match(/^(\d+)\/(\d+)$/);
  if (frac) return parseInt(frac[1], 10) / parseInt(frac[2], 10);
  return parseFloat(amount);
};

const scaleAmount = (amount: string, factor: number, unitText: string): string =>
  formatQuantityNumber(parseAmount(amount) * factor, METRIC_UNIT.test(unitText));

// "1½" / "1 ½" → "1 1/2", "¼" → "1/4", and the fraction slash "⁄" → "/".
const normalizeFractions = (text: string): string =>
  text
    .replace(/⁄/g, '/')
    .replace(/(\d)?\s*([½⅓⅔¼¾⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞])/g, (_, whole: string | undefined, symbol: string) =>
      whole ? `${whole} ${UNICODE_FRACTIONS[symbol]}` : UNICODE_FRACTIONS[symbol]
    );

/**
 * Multiplies the amount in a quantity string by `factor`, keeping units and wording.
 * Handles integers, decimals, fractions (typed or Unicode), mixed numbers, ranges
 * ("2-3", "2 to 3"), approximations ("~2", "about 15"), and equivalent measures in
 * parentheses. Returns the string unchanged when it has no leading amount ("to taste").
 */
export const scaleQuantity = (quantity: string, factor: number): string => {
  if (!quantity || factor === 1) return quantity;

  const match = normalizeFractions(quantity).match(LEADING_AMOUNT);
  if (!match) return quantity;

  const [, prefix, from, rangeSeparator, to, rest] = match;
  const scaledRest = MEASUREMENT_UNIT.test(rest)
    ? rest.replace(/\(([^)]*)\)/g, (_, inner: string) =>
        `(${inner.replace(AMOUNT_TOKEN, (n: string, offset: number) => scaleAmount(n, factor, inner.slice(offset + n.length)))})`
      )
    : rest;
  const range = to ? `${rangeSeparator}${scaleAmount(to, factor, rest)}` : '';
  return `${prefix}${scaleAmount(from, factor, rest)}${range}${scaledRest}`;
};

export const SCALE_FACTORS: { value: number; label: string }[] = [
  { value: 0.5, label: '½×' },
  { value: 1, label: '1×' },
  { value: 2, label: '2×' },
  { value: 3, label: '3×' },
];
