import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  persistedRecipesKey,
  shoppingListKey,
  isIdentityTransition,
  shouldBootstrap,
  resolveAuthDomain,
  resolveActiveHouseholdId,
  activeHouseholdStorageKey,
  shouldFallbackToRedirect,
  DEFAULT_FIREBASE_AUTH_DOMAIN,
} from './auth-utils.ts';

test('persisted recipe cache is keyed per user', () => {
  assert.equal(persistedRecipesKey(null), 'recipe-rack:recipes:v2:anon');
  assert.equal(persistedRecipesKey(undefined), 'recipe-rack:recipes:v2:anon');
  assert.equal(persistedRecipesKey('uid-a'), 'recipe-rack:recipes:v2:uid-a');
  assert.notEqual(persistedRecipesKey('uid-a'), persistedRecipesKey('uid-b'));
});

test('shopping list cache is keyed per user', () => {
  assert.equal(shoppingListKey(null), 'recipe-rack-shopping-list:anon');
  assert.notEqual(shoppingListKey('uid-a'), shoppingListKey('uid-b'));
});

test('identity transitions clear caches; initial unknown state does not', () => {
  assert.equal(isIdentityTransition(undefined, null), false);
  assert.equal(isIdentityTransition(undefined, 'uid-a'), false);
  assert.equal(isIdentityTransition(null, null), false);
  assert.equal(isIdentityTransition('uid-a', 'uid-a'), false);
  assert.equal(isIdentityTransition(null, 'uid-a'), true); // sign-in
  assert.equal(isIdentityTransition('uid-a', null), true); // sign-out
  assert.equal(isIdentityTransition('uid-a', 'uid-b'), true); // account switch
});

test('bootstrap runs once per uid per session', () => {
  const done = new Set<string>();
  assert.equal(shouldBootstrap(null, done), false);
  assert.equal(shouldBootstrap('uid-a', done), true);
  done.add('uid-a');
  assert.equal(shouldBootstrap('uid-a', done), false);
  assert.equal(shouldBootstrap('uid-b', done), true);
});

test('authDomain is same-origin in prod, firebaseapp.com on localhost', () => {
  const prod = 'studio--recipe-rack-ighp8.us-central1.hosted.app';
  assert.equal(resolveAuthDomain(prod, prod), prod);
  assert.equal(resolveAuthDomain(prod, 'localhost'), DEFAULT_FIREBASE_AUTH_DOMAIN);
  assert.equal(resolveAuthDomain(prod, '127.0.0.1'), DEFAULT_FIREBASE_AUTH_DOMAIN);
  assert.equal(resolveAuthDomain(prod, '[::1]'), DEFAULT_FIREBASE_AUTH_DOMAIN);
  assert.equal(resolveAuthDomain(undefined, prod), DEFAULT_FIREBASE_AUTH_DOMAIN);
  assert.equal(resolveAuthDomain('  ', prod), DEFAULT_FIREBASE_AUTH_DOMAIN);
  assert.equal(resolveAuthDomain(undefined, undefined), DEFAULT_FIREBASE_AUTH_DOMAIN);
});

test('redirect fallback only when popup cannot open, not on user abort', () => {
  assert.equal(shouldFallbackToRedirect('auth/popup-blocked'), true);
  assert.equal(
    shouldFallbackToRedirect('auth/operation-not-supported-in-this-environment'),
    true
  );
  assert.equal(shouldFallbackToRedirect('auth/popup-closed-by-user'), false);
  assert.equal(shouldFallbackToRedirect('auth/cancelled-popup-request'), false);
  assert.equal(shouldFallbackToRedirect('auth/network-request-failed'), false);
  assert.equal(shouldFallbackToRedirect(undefined), false);
});

import { inviteCodeFromSearch, buildInviteLink } from './invite-utils.ts';

test('invite code parsing accepts real codes and rejects junk', () => {
  const code = 'aB3-_x'.repeat(7) + 'a'; // 43-char base64url shape
  assert.equal(inviteCodeFromSearch(`?code=${code}`), code);
  assert.equal(inviteCodeFromSearch(''), null);
  assert.equal(inviteCodeFromSearch('?code=short'), null);
  assert.equal(inviteCodeFromSearch('?code=has%20spaces%20in%20it%20padding'), null);
  assert.equal(inviteCodeFromSearch(`?code=${'x'.repeat(201)}`), null);
});

test('invite link building', () => {
  assert.equal(
    buildInviteLink('https://example.com/', 'abc123'),
    'https://example.com/join?code=abc123'
  );
});

import {
  joinOutcomeNavigation,
  resolveInviteCode,
} from './invite-utils.ts';

test('invite code falls back to pending code when URL lost it', () => {
  const code = 'aB3-_x'.repeat(7) + 'a';
  assert.equal(resolveInviteCode(`?code=${code}`, null), code);
  assert.equal(resolveInviteCode('', code), code); // redirect return, no query
  assert.equal(resolveInviteCode('', null), null);
  assert.equal(resolveInviteCode('', 'junk'), null);
  const other = 'z'.repeat(43);
  assert.equal(resolveInviteCode(`?code=${code}`, other), code); // URL wins
});

test('join success navigates home, error stays for retry', () => {
  assert.equal(joinOutcomeNavigation('joined'), '/');
  assert.equal(joinOutcomeNavigation('already-member'), '/');
  assert.equal(joinOutcomeNavigation('error'), null);
});


test('persisted caches are keyed per user + household (step 1.7)', () => {
  assert.equal(persistedRecipesKey('uid-a', 'hh-1'), 'recipe-rack:recipes:v2:uid-a:hh-1');
  assert.notEqual(persistedRecipesKey('uid-a', 'hh-1'), persistedRecipesKey('uid-a', 'hh-2'));
  assert.equal(shoppingListKey('uid-a', 'hh-1'), 'recipe-rack-shopping-list:uid-a:hh-1');
  assert.equal(activeHouseholdStorageKey('uid-a'), 'recipe-rack:active-household:uid-a');
});

test('active household: stored choice wins, then default, then first', () => {
  assert.equal(resolveActiveHouseholdId(['hh-1', 'hh-2'], 'hh-1', 'hh-2'), 'hh-2');
  assert.equal(resolveActiveHouseholdId(['hh-1', 'hh-2'], 'hh-2', 'hh-gone'), 'hh-2');
  assert.equal(resolveActiveHouseholdId(['hh-1'], null, null), 'hh-1');
  assert.equal(resolveActiveHouseholdId([], 'hh-1', 'hh-1'), null);
});

import { resolveAuthGate } from './auth-utils.ts';

test('sign-in gate: flag off is transparent, flag on prompts signed-out (1.8)', () => {
  // Flag off: signed-out use exactly as in 1.7.
  assert.equal(resolveAuthGate('/', false, false), 'open');
  assert.equal(resolveAuthGate('/recipe/abc', false, false), 'open');
  assert.equal(resolveAuthGate('/planner', false, false), 'open');
  // Flag on: signed-out gets the prompt, including deep links.
  assert.equal(resolveAuthGate('/', false, true), 'sign-in');
  assert.equal(resolveAuthGate('/recipe/abc', false, true), 'sign-in');
  assert.equal(resolveAuthGate('/planner', false, true), 'sign-in');
  // Signed in: always open.
  assert.equal(resolveAuthGate('/', true, true), 'open');
  assert.equal(resolveAuthGate('/', true, null), 'open');
  // Unknown auth or unknown flag signed-out: loading, never a cached flash.
  assert.equal(resolveAuthGate('/', null, true), 'loading');
  assert.equal(resolveAuthGate('/', null, false), 'loading');
  assert.equal(resolveAuthGate('/', false, null), 'loading');
  // Invite shell + household page (own prompt) stay open in both states.
  assert.equal(resolveAuthGate('/join', false, true), 'open');
  assert.equal(resolveAuthGate('/join', false, null), 'open');
  assert.equal(resolveAuthGate('/household', false, true), 'open');
});
