'use client';

// Token-attaching fetch wrapper for the functions API (Phase 1 step 1.4).
// The AuthProvider registers an ID-token provider when a user is signed in;
// signed out (or if token retrieval fails) requests go out exactly as before,
// with no Authorization header. Whether sign-in is required is the server's AUTH_REQUIRED flag (step 1.8).

type IdTokenProvider = () => Promise<string | null>;

let idTokenProvider: IdTokenProvider | null = null;

export function setIdTokenProvider(provider: IdTokenProvider | null) {
  idTokenProvider = provider;
}

// Step 1.7: active household selection. AuthProvider registers the current
// household id; apiFetch sends it as X-Household-Id alongside the ID token
// so the server scopes recipes/meal plan to that household. Signed out, no
// header is sent and the legacy unscoped behavior applies.
let activeHouseholdId: string | null = null;

export function setActiveHouseholdId(householdId: string | null) {
  activeHouseholdId = householdId;
}

// Step 1.8: enforcement discovery. AuthProvider fetches /api/auth/status
// on load; this listener is the backstop — if any API call comes back
// 401 AUTH_REQUIRED (flag flipped while the page was open, or the status
// fetch failed), the provider flips the web gate to the sign-in prompt
// instead of leaving a broken empty rack.
let authRequiredListener: (() => void) | null = null;

export function setAuthRequiredListener(listener: (() => void) | null) {
  authRequiredListener = listener;
}

async function noteAuthRequired(response: Response): Promise<Response> {
  if (response.status === 401 && authRequiredListener) {
    try {
      const body = await response.clone().json();
      if (body?.code === 'AUTH_REQUIRED') authRequiredListener();
    } catch {
      // Non-JSON 401 (other endpoints): not an enforcement signal.
    }
  }
  return response;
}

export async function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  let token: string | null = null;
  try {
    token = idTokenProvider ? await idTokenProvider() : null;
  } catch {
    token = null; // fail open: never block an API call on auth plumbing
  }
  if (!token) return noteAuthRequired(await fetch(input, init));
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (activeHouseholdId) headers.set('X-Household-Id', activeHouseholdId);
  return noteAuthRequired(await fetch(input, { ...init, headers }));
}
