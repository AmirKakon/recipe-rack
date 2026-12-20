'use client';

// MCP personal access token management client (Phase 2 step 2.2).
// Endpoints require a signed-in session (Firebase ID token, attached by
// apiFetch); a PAT itself can never manage tokens. Tokens cannot be
// used as credentials yet — that is step 2.3.
import { apiFetch } from '@/lib/api-fetch';
import { RECIPE_API_BASE_URL } from '@/lib/recipes-api';

export type ApiTokenScope = 'read' | 'write';

export interface ApiToken {
  id: string;
  name: string;
  scopes: ApiTokenScope[];
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

/** Mint response: the only place the plaintext token ever appears. */
export interface MintedApiToken extends ApiToken {
  token: string;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await apiFetch(`${RECIPE_API_BASE_URL}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body || body.status !== 'Success') {
    throw new Error((body && body.msg) || `Request failed (${res.status})`);
  }
  return body.data as T;
}

export function listApiTokens() {
  return request<{ tokens: ApiToken[] }>('/api/me/tokens');
}

/** Creates a token. The plaintext is returned only here, once. */
export function createApiToken(input: {
  name: string;
  scopes: ApiTokenScope[];
  expiresInDays: number | null;
}) {
  return request<MintedApiToken>('/api/me/tokens', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function revokeApiToken(tokenId: string) {
  return request<{ revoked: boolean; alreadyRevoked: boolean }>(
    `/api/me/tokens/${encodeURIComponent(tokenId)}`,
    { method: 'DELETE' }
  );
}
