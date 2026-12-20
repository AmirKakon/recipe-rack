/**
 * Recipe Rack REST API client for the local stdio MCP server.
 *
 * Phase 2 step 2.5 (docs/multi-user-design.md §4, §11): the API requires
 * auth since Phase 1 enforcement (1.8), so every call carries a personal
 * access token (PAT) minted in the web app. The token comes from the
 * RECIPE_RACK_PAT environment variable and is never logged or echoed in
 * errors. RECIPE_RACK_HOUSEHOLD_ID optionally selects a non-default
 * household via the X-Household-Id header (membership-checked server-side).
 */

// Read/write classification of this server's tools. The hosted endpoint's
// copy lives in functions/Routes/Middleware/patAccess.js — keep the shared
// 11 in sync (same duplicated-by-design precedent as the MCP UI page).
// Local-only AI tools: suggest_recipes / generate_shopping_list read recipes
// via the API; classify_kosher / import_recipe_from_url touch no Recipe Rack
// data (import returns unsaved; saving goes through create_recipe). They run
// on the user's own Gemini key, so this classification is UX/documentation —
// the security boundary is server-side scope enforcement on the REST API.
export const TOOL_ACCESS = Object.freeze({
  list_recipes: 'read',
  search_recipes: 'read',
  get_recipe: 'read',
  get_meal_plan: 'read',
  suggest_recipes: 'read',
  classify_kosher: 'read',
  generate_shopping_list: 'read',
  import_recipe_from_url: 'read',
  create_recipe: 'write',
  update_recipe: 'write',
  delete_recipe: 'write',
  add_meal_plan_entry: 'write',
  update_meal_plan_entry: 'write',
  delete_meal_plan_entry: 'write',
  set_meal_plan: 'write',
});

export const SETUP_INSTRUCTIONS = [
  'Recipe Rack needs a personal access token (PAT). To set one up:',
  '1. Open the Recipe Rack web app, sign in, and go to the avatar menu → "AI assistants".',
  '2. Create a token (read-only, or read + write if the assistant should change recipes/meal plans) and copy it — it is shown only once.',
  '3. Set it as the RECIPE_RACK_PAT environment variable in this MCP server\'s config, e.g.:',
  '   claude mcp add recipe-rack -e RECIPE_RACK_PAT=rr_pat_... -- node /absolute/path/to/recipe-rack/mcp-server/index.js',
  'Optional: RECIPE_RACK_HOUSEHOLD_ID selects a household other than your default.',
].join('\n');

const redact = (text, pat) =>
  pat && typeof text === 'string' ? text.split(pat).join('[redacted]') : text;

export function createApiClient({ baseUrl, pat, householdId, fetchImpl = fetch } = {}) {
  const token = typeof pat === 'string' ? pat.trim() : '';
  const household = typeof householdId === 'string' ? householdId.trim() : '';

  // Startup warning text (stderr in index.js), or null when configured.
  // The server still starts without a PAT: tools/list works and data-tool
  // calls return SETUP_INSTRUCTIONS, which MCP hosts surface far better
  // than a process that exits before connecting.
  const configWarning = !token
    ? `RECIPE_RACK_PAT is not set — data tools will return setup instructions.\n${SETUP_INSTRUCTIONS}`
    : !token.startsWith('rr_pat_')
      ? 'RECIPE_RACK_PAT does not look like a Recipe Rack personal access token (expected it to start with "rr_pat_"). Data tools will return setup instructions.'
      : null;

  async function api(path, options = {}) {
    if (!token || !token.startsWith('rr_pat_')) {
      throw new Error(SETUP_INSTRUCTIONS);
    }
    const res = await fetchImpl(`${baseUrl}${path}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        ...(household ? { 'X-Household-Id': household } : {}),
        ...(options.headers || {}),
      },
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      let code = null;
      try {
        code = JSON.parse(body)?.code || null;
      } catch {
        // Non-JSON error body; fall through to the generic message.
      }
      if (res.status === 401) {
        throw new Error(
          'Recipe Rack rejected the personal access token (it may be expired, revoked, or mistyped). ' +
            'Mint a new one in the web app (avatar menu → "AI assistants") and update RECIPE_RACK_PAT in this MCP server\'s config.'
        );
      }
      if (res.status === 403 && code === 'INSUFFICIENT_SCOPE') {
        throw new Error(
          'This personal access token is read-only, so it cannot make changes. ' +
            'Mint a read + write token in the web app (avatar menu → "AI assistants") and update RECIPE_RACK_PAT if this assistant should modify recipes or the meal plan.'
        );
      }
      if (res.status === 404 && household) {
        throw new Error(
          `${options.method || 'GET'} ${path} failed: 404 — if RECIPE_RACK_HOUSEHOLD_ID is set, check that it is a household you belong to (or unset it to use your default household).`
        );
      }
      throw new Error(
        redact(
          `${options.method || 'GET'} ${path} failed: ${res.status} ${res.statusText}${body ? ` — ${body}` : ''}`,
          token
        )
      );
    }
    return res.json();
  }

  return { api, configWarning };
}
