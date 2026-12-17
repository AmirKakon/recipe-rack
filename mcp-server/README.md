# Recipe Rack MCP Server

An [MCP](https://modelcontextprotocol.io) server that exposes your Recipe Rack
collection and weekly meal plan as tools, so Claude (Desktop or Code) can read
and manage your recipes conversationally — e.g. *"add my grandmother's kugel"*,
*"what pareve desserts do I have?"*, or *"plan chicken for Tuesday dinner"*.

It talks to the existing Recipe Rack Cloud Functions REST API — no separate
database or credentials required.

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

- By default it targets the production API. Override with the
  `RECIPE_RACK_API_URL` environment variable if needed.
- The **AI tools** (`suggest_recipes`, `classify_kosher`, `generate_shopping_list`, `import_recipe_from_url`)
  require a `GEMINI_API_KEY` (or `GOOGLE_API_KEY`) environment variable. The
  data tools work without it.

## Configure in Claude Code

```bash
claude mcp add recipe-rack -e GEMINI_API_KEY=your_key -- node /absolute/path/to/recipe-rack/mcp-server/index.js
```

(Omit `-e GEMINI_API_KEY=...` if you only need the non-AI data tools.)

## Configure in Claude Desktop

Add to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "recipe-rack": {
      "command": "node",
      "args": ["/absolute/path/to/recipe-rack/mcp-server/index.js"],
      "env": { "GEMINI_API_KEY": "your_key" }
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

Connect from any Streamable-HTTP MCP client:

- **MCP Inspector / Postman:** transport `Streamable HTTP`, URL above.
- **Claude Code:** `claude mcp add --transport http recipe-rack https://us-central1-recipe-rack-ighp8.cloudfunctions.net/app/mcp`
- **Claude Desktop:** add it as a custom connector (URL above).

Note: the endpoint is open (no auth), matching the existing REST API.
