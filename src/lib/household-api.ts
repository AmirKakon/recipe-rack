'use client';

// Household/invite API client (Phase 1 step 1.5). All endpoints require
// sign-in; apiFetch attaches the ID token when signed in.
import { apiFetch } from '@/lib/api-fetch';
import { RECIPE_API_BASE_URL } from '@/lib/recipes-api';

export interface HouseholdMember {
  uid: string;
  role: 'owner' | 'editor';
  joinedAt: string | null;
  displayName: string | null;
  email: string | null;
  photoURL: string | null;
}

export interface Household {
  id: string;
  name: string;
  createdBy: string;
  role: 'owner' | 'editor';
  members: HouseholdMember[];
}

export interface ActiveInvite {
  createdAt: string;
  expiresAt: string;
  createdBy: string;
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

export function listMyHouseholds() {
  return request<{ households: Household[]; defaultHouseholdId: string | null }>(
    '/api/me/households'
  );
}

export function renameHousehold(householdId: string, name: string) {
  return request<Household>(`/api/households/${householdId}`, {
    method: 'PATCH',
    body: JSON.stringify({ name }),
  });
}

export function getActiveInvite(householdId: string) {
  return request<{ invite: ActiveInvite | null }>(`/api/households/${householdId}/invites`);
}

/** Creates/regenerates the invite link. The code is returned only here, once. */
export function createInvite(householdId: string) {
  return request<{ code: string; expiresAt: string; householdId: string }>(
    `/api/households/${householdId}/invites`,
    { method: 'POST', body: JSON.stringify({}) }
  );
}

export function revokeInvite(householdId: string) {
  return request<{ revoked: boolean }>(`/api/households/${householdId}/invites`, {
    method: 'DELETE',
  });
}

export function redeemInvite(code: string) {
  return request<{ household: Household; role: string; alreadyMember: boolean }>(
    '/api/invites/redeem',
    { method: 'POST', body: JSON.stringify({ code }) }
  );
}

export function removeMember(householdId: string, memberUid: string) {
  return request<{ removed: string }>(
    `/api/households/${householdId}/members/${memberUid}`,
    { method: 'DELETE' }
  );
}

export function leaveHousehold(householdId: string) {
  return request<{ left: string }>(`/api/households/${householdId}/leave`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}
