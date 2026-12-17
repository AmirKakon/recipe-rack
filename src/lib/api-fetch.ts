'use client';

// Token-attaching fetch wrapper for the functions API (Phase 1 step 1.4).
// The AuthProvider registers an ID-token provider when a user is signed in;
// signed out (or if token retrieval fails) requests go out exactly as before,
// with no Authorization header. Sign-in is optional and nothing is gated.

type IdTokenProvider = () => Promise<string | null>;

let idTokenProvider: IdTokenProvider | null = null;

export function setIdTokenProvider(provider: IdTokenProvider | null) {
  idTokenProvider = provider;
}

export async function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  let token: string | null = null;
  try {
    token = idTokenProvider ? await idTokenProvider() : null;
  } catch {
    token = null; // fail open: never block an API call on auth plumbing
  }
  if (!token) return fetch(input, init);
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  return fetch(input, { ...init, headers });
}
