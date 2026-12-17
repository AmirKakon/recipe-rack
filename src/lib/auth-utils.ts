// Pure helpers for optional sign-in (Phase 1 step 1.4). Kept dependency-free
// so they can be unit-tested with plain `node --test`.

/** localStorage key for the persisted recipe list, scoped per user. */
export function persistedRecipesKey(uid: string | null | undefined): string {
  return `recipe-rack:recipes:v2:${uid ?? 'anon'}`;
}

/** Legacy (pre-auth) persisted-recipes key; only ever read for signed-out use. */
export const LEGACY_PERSISTED_RECIPES_KEY = 'recipe-rack:recipes:v1';

/** Shopping-list localStorage key, scoped per user. */
export function shoppingListKey(uid: string | null | undefined): string {
  return `recipe-rack-shopping-list:${uid ?? 'anon'}`;
}

export const LEGACY_SHOPPING_LIST_KEY = 'recipe-rack-shopping-list';

/**
 * Whether an auth-state change crosses an identity boundary (sign-in,
 * sign-out, or account switch) and therefore must clear in-memory caches so
 * one user's data never shows under another identity.
 * `undefined` = auth state not known yet (initial load): not a transition.
 */
export function isIdentityTransition(
  previousUid: string | null | undefined,
  nextUid: string | null | undefined
): boolean {
  if (previousUid === undefined || nextUid === undefined) return false;
  return previousUid !== nextUid;
}

/**
 * Bootstrap should run once per uid per session; a failed attempt is not
 * recorded, so it retries on the next sign-in / page load.
 */
export function shouldBootstrap(uid: string | null, bootstrappedUids: ReadonlySet<string>): boolean {
  return !!uid && !bootstrappedUids.has(uid);
}
