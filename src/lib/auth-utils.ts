// Pure helpers for optional sign-in (Phase 1 step 1.4). Kept dependency-free
// so they can be unit-tested with plain `node --test`.

/** localStorage key for the persisted recipe list, scoped per user. */
export function persistedRecipesKey(
  uid: string | null | undefined,
  householdId?: string | null
): string {
  // Step 1.7: cache is scoped to user + active household so switching
  // households never shows another household's cached list.
  return `recipe-rack:recipes:v2:${uid ?? 'anon'}${householdId ? `:${householdId}` : ''}`;
}

/** localStorage key remembering the active household per user. */
export function activeHouseholdStorageKey(uid: string): string {
  return `recipe-rack:active-household:${uid}`;
}

/**
 * Which household is active: the stored choice if still a member, else the
 * account default, else the first membership, else null.
 */
export function resolveActiveHouseholdId(
  householdIds: readonly string[],
  defaultHouseholdId: string | null | undefined,
  storedHouseholdId: string | null | undefined
): string | null {
  if (storedHouseholdId && householdIds.includes(storedHouseholdId)) return storedHouseholdId;
  if (defaultHouseholdId && householdIds.includes(defaultHouseholdId)) return defaultHouseholdId;
  return householdIds[0] ?? null;
}

/** Legacy (pre-auth) persisted-recipes key; only ever read for signed-out use. */
export const LEGACY_PERSISTED_RECIPES_KEY = 'recipe-rack:recipes:v1';

/** Shopping-list localStorage key, scoped per user. */
export function shoppingListKey(
  uid: string | null | undefined,
  householdId?: string | null
): string {
  return `recipe-rack-shopping-list:${uid ?? 'anon'}${householdId ? `:${householdId}` : ''}`;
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

/** Firebase-hosted auth handler domain (cross-origin from the app). */
export const DEFAULT_FIREBASE_AUTH_DOMAIN = 'recipe-rack-ighp8.firebaseapp.com';

/**
 * Which authDomain to hand Firebase Auth.
 *
 * In production the app is served from its App Hosting domain and
 * NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN is set to that same domain, with
 * next.config.ts rewriting /__/auth/* to the Firebase handler. Same-origin
 * auth is required on iOS Safari / in-app browsers (WhatsApp etc.), where
 * storage partitioning breaks the cross-domain redirect flow with
 * "missing initial state".
 *
 * On localhost there is no same-origin handler to proxy to (and the
 * configured production domain would bounce dev sign-ins to prod), so local
 * dev keeps the default firebaseapp.com handler, which is in the project's
 * authorized domains.
 */
export function resolveAuthDomain(
  configured: string | undefined | null,
  hostname: string | undefined | null
): string {
  const host = (hostname ?? '').toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') {
    return DEFAULT_FIREBASE_AUTH_DOMAIN;
  }
  return configured?.trim() || DEFAULT_FIREBASE_AUTH_DOMAIN;
}

/**
 * Popup sign-in is preferred (same window, no redirect state to lose).
 * Only fall back to redirect when a popup genuinely cannot open.
 * popup-closed-by-user / cancelled-popup-request mean the user aborted —
 * silently starting a full-page redirect then is what stranded invitees
 * on the Firebase error page, so those must surface as errors instead.
 */
export function shouldFallbackToRedirect(errorCode: string | undefined | null): boolean {
  return (
    errorCode === 'auth/popup-blocked' ||
    errorCode === 'auth/operation-not-supported-in-this-environment'
  );
}

/**
 * Bootstrap should run once per uid per session; a failed attempt is not
 * recorded, so it retries on the next sign-in / page load.
 */
export function shouldBootstrap(uid: string | null, bootstrappedUids: ReadonlySet<string>): boolean {
  return !!uid && !bootstrappedUids.has(uid);
}
