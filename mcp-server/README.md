# Recipe Rack MCP Server

An [MCP](https://modelcontextprotocol.io) server that exposes your Recipe Rack
collection and weekly meal plan as tools, so Claude (Desktop or Code) can read
and manage your recipes conversationally — e.g. *"add my grandmother's kugel"*,
*"what pareve desserts do I have?"*, or *"plan chicken for Tuesday dinner"*.

It talks to the existing Recipe Rack Cloud Functions REST API. The API
requires authentication, so the server uses a **personal access token
(PAT)** that you mint in the web app (see Setup) — it acts as you, scoped
to your household.

In hosts that support [MCP Apps](https://mcpui.dev/), every tool also renders
an interactive view (one page, `ui/recipe-card.html`, dispatching on the
result shape); other hosts get the same JSON text as before.

## Tools

| Tool | Description |
|------|-------------|
| `list_recipes` | List all recipes (id, title, kosher category, cuisines, favorite). MCP Apps: tappable recipe grid. |
| `search_recipes` | Filter recipes by text query, kosher category, and/or favorites only. MCP Apps: tappable recipe grid. |
| `get_recipe` | Get one recipe with full details (incl. rating, notes, nutrition). MCP Apps: interactive recipe card (with a favorite toggle). |
| `create_recipe` | Add a new recipe, incl. rating, notes, nutrition and favorite (cuisine tags auto-normalized to Title Case). MCP Apps: shows the new recipe card. |
| `update_recipe` | **Partial** update: send only the fields to change (e.g. just `isFavorite: true` or a `rating`); everything else is kept. Send `null` to clear a field (rating, notes, photo…). MCP Apps: shows the updated recipe card. |
| `delete_recipe` | Delete a recipe. MCP Apps: confirmation card. |
| `get_meal_plan` | Read the meal plan from this week onward (or from a `from` date), with recipe titles and entry ids. Past weeks are kept but not returned. MCP Apps: meal-plan board. |
| `add_meal_plan_entry` | Plan a recipe for a date and meal (`breakfast` / `lunch` / `dinner`). MCP Apps: updated meal-plan board. |
| `update_meal_plan_entry` | Move a planned meal to another day, meal or recipe, by entry id. MCP Apps: updated meal-plan board. |
| `delete_meal_plan_entry` | Remove one planned meal, by entry id. MCP Apps: updated meal-plan board. |
| `set_meal_plan` | Replace the plan from this week onward (or from `from`). Earlier weeks are history and are never changed. MCP Apps: updated meal-plan board. |
| `suggest_recipes` | AI: suggest up to 3 kosher-friendly recipes for a request. MCP Apps: suggestion cards. |
| `classify_kosher` | AI: classify ingredients as meat / dairy / pareve. MCP Apps: result card. |
| `generate_shopping_list` | AI: consolidated, aisle-grouped shopping list from recipe ids. MCP Apps: checklist. |
| `import_recipe_from_url` | AI: extract a recipe from a web page (prefers the page's schema.org recipe data) or a public TikTok link (from its caption). Returns it unsaved — save with `create_recipe`. MCP Apps: preview recipe card. |

## Setup

```bash
cd mcp-server
npm install
```

1. **Mint a personal access token.** Open the Recipe Rack web app, sign in,
   and go to the avatar menu → **AI assistants**. Create a token and copy
   it — it is shown only once. Choose **read-only** if the assistant should
   never change anything, or **read + write** to let it manage recipes and
   the meal plan. You can revoke a token there at any time; revocation
   takes effect immediately.
2. **Give it to the server** as the `RECIPE_RACK_PAT` environment variable
   (see the client configs below). Treat it like a password: anyone with
   the token can act as you within its scopes until it expires or is
   revoked.

Environment variables:

- `RECIPE_RACK_PAT` — required for the data tools. Without it the server
  still starts (so `tools/list` works), but data-tool calls return setup
  instructions instead of data.
- `RECIPE_RACK_HOUSEHOLD_ID` — optional; selects a household other than
  your default (you must be a member). Unset = your default household.
- `RECIPE_RACK_API_URL` — optional; defaults to the production API.
- `GEMINI_API_KEY` (or `GOOGLE_API_KEY`) — required only for the **AI
  tools** (`suggest_recipes`, `classify_kosher`, `generate_shopping_list`,
  `import_recipe_from_url`), which run on your own Gemini key. Note
  `suggest_recipes` and `generate_shopping_list` also read your recipes,
  so they need the PAT too; `classify_kosher` and `import_recipe_from_url`
  touch no Recipe Rack data (import returns the recipe unsaved).

Scopes are enforced by the API, not by this server: a read-only token sees
all tools listed here, but write calls are rejected with an explanation.
(The hosted endpoint additionally hides write tools from read-only tokens.)

## Configure in Claude Code

```bash
claude mcp add recipe-rack -e RECIPE_RACK_PAT=rr_pat_... -e GEMINI_API_KEY=your_key -- node /absolute/path/to/recipe-rack/mcp-server/index.js
```

(Omit `-e GEMINI_API_KEY=...` if you only need the non-AI data tools. Add
`-e RECIPE_RACK_HOUSEHOLD_ID=...` to target a non-default household.)

## Configure in Claude Desktop

Add to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "recipe-rack": {
      "command": "node",
      "args": ["/absolute/path/to/recipe-rack/mcp-server/index.js"],
      "env": { "RECIPE_RACK_PAT": "rr_pat_...", "GEMINI_API_KEY": "your_key" }
    }
  }
}
```

## Notes

- The server communicates over stdio (standard for local MCP servers).
- **Behind a TLS-intercepting corporate proxy?** If HTTPS calls fail with a
  self-signed-certificate error, point Node at your corporate root CA via
  `NODE_EXTRA_CA_CERTS=/path/to/corp-root-ca.pem` in the server's `env`
  (do **not** disable TLS verification).

## Hosted HTTP endpoint (no local process needed)

Besides this local stdio server, the backend now hosts an MCP server over
**Streamable HTTP** at:

```
https://us-central1-recipe-rack-ighp8.cloudfunctions.net/app/mcp
```

It's stateless (serverless) and exposes the same recipe and meal-plan tools
(`list_recipes`, `search_recipes`, `get_recipe`, `create_recipe`,
`update_recipe`, `delete_recipe`, `get_meal_plan`, `add_meal_plan_entry`,
`update_meal_plan_entry`, `delete_meal_plan_entry`, `set_meal_plan`).
Recipe tools have the same fields, partial-update behaviour and MCP Apps UI
as the local server (the UI page is duplicated under
`functions/Routes/Controllers/Mcp/ui/` — keep the two copies in sync).
The AI tools (`suggest_recipes`, `classify_kosher`, `generate_shopping_list`,
`import_recipe_from_url`) remain on this local stdio server since they need a Gemini key.

Connect from any Streamable-HTTP MCP client, sending your PAT (minted as
above) as a bearer token:

- **MCP Inspector / Postman:** transport `Streamable HTTP`, URL above,
  header `Authorization: Bearer rr_pat_...`.
- **Claude Code:** `claude mcp add --transport http recipe-rack https://us-central1-recipe-rack-ighp8.cloudfunctions.net/app/mcp --header "Authorization: Bearer rr_pat_..."`
- **Claude Desktop:** add it as a custom connector (URL above) with the
  same `Authorization` header if your client supports custom headers;
  otherwise use the local stdio server above.

Optional header `X-Household-Id: <householdId>` selects a household other
than your default (you must be a member). Tool discovery (`tools/list`)
works without a token so clients can show setup guidance, but every tool
call requires one; a read-only token only sees the read tools listed.
Revoke tokens any time in the web app (avatar menu → **AI assistants**).
