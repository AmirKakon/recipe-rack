import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  persistedRecipesKey,
  shoppingListKey,
  isIdentityTransition,
  shouldBootstrap,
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
