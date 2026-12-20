// Phase 2.5: local stdio server PAT handling. Mocked fetch only — no
// production calls, no real token.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApiClient, SETUP_INSTRUCTIONS, TOOL_ACCESS } from '../api-client.js';

const PAT = 'rr_pat_testtokenvalue1234567890';
const BASE = 'https://example.test/app';

const mockFetch = (handler) => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return handler(url, options);
  };
  return { calls, fetchImpl };
};

const jsonResponse = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  statusText: '',
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  json: async () => body,
});

test('sends PAT as Bearer token on API calls', async () => {
  const { calls, fetchImpl } = mockFetch(() => jsonResponse(200, { status: 'Success', data: {} }));
  const { api, configWarning } = createApiClient({ baseUrl: BASE, pat: PAT, fetchImpl });
  assert.equal(configWarning, null);
  await api('/api/recipes/getAll');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${BASE}/api/recipes/getAll`);
  assert.equal(calls[0].options.headers.Authorization, `Bearer ${PAT}`);
  assert.equal(calls[0].options.headers['X-Household-Id'], undefined);
});

test('sends X-Household-Id only when a household is configured', async () => {
  const { calls, fetchImpl } = mockFetch(() => jsonResponse(200, { status: 'Success' }));
  const { api } = createApiClient({ baseUrl: BASE, pat: PAT, householdId: 'hh-family', fetchImpl });
  await api('/api/mealplan');
  assert.equal(calls[0].options.headers['X-Household-Id'], 'hh-family');
});

test('missing PAT: warning + setup instructions, no fetch, no stack-trace error', async () => {
  const { calls, fetchImpl } = mockFetch(() => jsonResponse(200, {}));
  const { api, configWarning } = createApiClient({ baseUrl: BASE, pat: undefined, fetchImpl });
  assert.match(configWarning, /RECIPE_RACK_PAT is not set/);
  await assert.rejects(() => api('/api/recipes/getAll'), (err) => {
    assert.equal(err.message, SETUP_INSTRUCTIONS);
    assert.match(err.message, /AI assistants/);
    assert.match(err.message, /RECIPE_RACK_PAT=rr_pat_/);
    return true;
  });
  assert.equal(calls.length, 0);
});

test('malformed PAT: setup instructions, token value never echoed', async () => {
  const { calls, fetchImpl } = mockFetch(() => jsonResponse(200, {}));
  const { api, configWarning } = createApiClient({ baseUrl: BASE, pat: 'not-a-pat-secret', fetchImpl });
  assert.match(configWarning, /does not look like/);
  assert.ok(!configWarning.includes('not-a-pat-secret'));
  await assert.rejects(() => api('/api/recipes/getAll'), /personal access token/);
  assert.equal(calls.length, 0);
});

test('401 from API: friendly rejected/expired/revoked message, token not echoed', async () => {
  const { fetchImpl } = mockFetch(() =>
    jsonResponse(401, { status: 'Failed', msg: 'Authentication required', code: 'AUTH_REQUIRED' })
  );
  const { api } = createApiClient({ baseUrl: BASE, pat: PAT, fetchImpl });
  await assert.rejects(() => api('/api/recipes/getAll'), (err) => {
    assert.match(err.message, /rejected the personal access token/);
    assert.match(err.message, /expired, revoked/);
    assert.match(err.message, /AI assistants/);
    assert.ok(!err.message.includes(PAT));
    return true;
  });
});

test('403 INSUFFICIENT_SCOPE: read-only explanation', async () => {
  const { fetchImpl } = mockFetch(() =>
    jsonResponse(403, { status: 'Failed', msg: 'Insufficient scope', code: 'INSUFFICIENT_SCOPE' })
  );
  const { api } = createApiClient({ baseUrl: BASE, pat: PAT, fetchImpl });
  await assert.rejects(
    () => api('/api/recipes/create', { method: 'POST', body: '{}' }),
    /read-only/
  );
});

test('404 with household configured hints at RECIPE_RACK_HOUSEHOLD_ID', async () => {
  const { fetchImpl } = mockFetch(() => jsonResponse(404, { status: 'Failed', msg: 'Household not found' }));
  const { api } = createApiClient({ baseUrl: BASE, pat: PAT, householdId: 'hh-nope', fetchImpl });
  await assert.rejects(() => api('/api/recipes/getAll'), /RECIPE_RACK_HOUSEHOLD_ID/);
});

test('generic errors keep status/body but redact the token', async () => {
  const { fetchImpl } = mockFetch(() => jsonResponse(500, `boom ${PAT} boom`));
  const { api } = createApiClient({ baseUrl: BASE, pat: PAT, fetchImpl });
  await assert.rejects(() => api('/api/recipes/getAll'), (err) => {
    assert.match(err.message, /500/);
    assert.ok(!err.message.includes(PAT));
    assert.match(err.message, /\[redacted\]/);
    return true;
  });
});

test('tool classification covers all 15 local tools, shared 11 match hosted table', () => {
  const names = Object.keys(TOOL_ACCESS);
  assert.equal(names.length, 15);
  const read = names.filter((n) => TOOL_ACCESS[n] === 'read').sort();
  const write = names.filter((n) => TOOL_ACCESS[n] === 'write').sort();
  assert.deepEqual(write, [
    'add_meal_plan_entry',
    'create_recipe',
    'delete_meal_plan_entry',
    'delete_recipe',
    'set_meal_plan',
    'update_meal_plan_entry',
    'update_recipe',
  ]);
  // Hosted read tools (functions/Routes/Middleware/patAccess.js) + local AI.
  assert.deepEqual(read, [
    'classify_kosher',
    'generate_shopping_list',
    'get_meal_plan',
    'get_recipe',
    'import_recipe_from_url',
    'list_recipes',
    'search_recipes',
    'suggest_recipes',
  ]);
});
