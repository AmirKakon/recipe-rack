// Deploy-trigger test (2026-12-17): comment-only change verifying that merges to master touching functions/** auto-deploy via the Cloud Build trigger deploy-functions-master.
const fs = require("fs");
const path = require("path");
const { app, logger } = require("../../../setup");
const RecipeService = require("../../Services/Recipes");
const MealPlanService = require("../../Services/MealPlan");
const { visibleMcpToolNames } = require("../../Middleware/patAccess");

// --- Tag normalization (kept in sync with the web app's src/lib/tags.ts) ---
const SMALL_WORDS = new Set(["and", "or", "of", "the", "with", "in", "a", "an", "to", "for", "on"]);
const capitalizeWord = (word) =>
  word
    .split("-")
    .map((part) => {
      if (/^[A-Z]{2,4}$/.test(part)) return part;
      const lower = part.toLowerCase();
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join("-");
const normalizeTag = (raw) => {
  const text = (raw || "").trim().replace(/\s+/g, " ");
  if (!text) return "";
  return text
    .split(" ")
    .map((w, i) => (i > 0 && SMALL_WORDS.has(w.toLowerCase()) ? w.toLowerCase() : capitalizeWord(w)))
    .join(" ");
};
const normalizeTags = (tags) => {
  const seen = new Set();
  const out = [];
  for (const raw of tags || []) {
    const t = normalizeTag(raw);
    const key = t.toLowerCase();
    if (t && !seen.has(key)) {
      seen.add(key);
      out.push(t);
    }
  }
  return out;
};

const textResult = (data) => ({
  content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }],
});

// Same text result as before (the fallback for hosts without MCP Apps), plus
// structuredContent that the UI page renders. `kind` tells the page which view to show.
const uiResult = (data, structuredContent) => ({ ...textResult(data), structuredContent });

// The SDK is ESM-only; load it lazily (and once) from this CommonJS module.
let sdkPromise;
const loadSdk = () =>
  (sdkPromise ||= (async () => {
    const [{ McpServer }, { StreamableHTTPServerTransport }, zodMod, appsServer] = await Promise.all([
      import("@modelcontextprotocol/sdk/server/mcp.js"),
      import("@modelcontextprotocol/sdk/server/streamableHttp.js"),
      import("zod"),
      import("@modelcontextprotocol/ext-apps/server"),
    ]);
    const { registerAppTool, registerAppResource, RESOURCE_MIME_TYPE } = appsServer;
    return { McpServer, StreamableHTTPServerTransport, z: zodMod.z, registerAppTool, registerAppResource, RESOURCE_MIME_TYPE };
  })());

const RECIPE_CARD_URI = "ui://recipe-rack/recipe-card";

// The card page inlines the ext-apps browser bundle (it exposes the App class as a global) so it needs no network access.
let recipeCardHtml;
const loadRecipeCardHtml = () => {
  if (recipeCardHtml) return recipeCardHtml;
  const bundle = fs.readFileSync(require.resolve("@modelcontextprotocol/ext-apps/app-with-deps"), "utf8");
  const exportClause = /export\s*\{[^}]*\b(\w+) as App\b[^}]*\}\s*;?\s*$/;
  const match = bundle.match(exportClause);
  if (!match) throw new Error("Unrecognized ext-apps bundle format; cannot build the Recipe Rack UI page.");
  const script = bundle.replace(exportClause, `window.__McpApp=${match[1]};`).replaceAll("</script", "<\\/script");
  const page = fs.readFileSync(path.join(__dirname, "ui", "recipe-card.html"), "utf8");
  recipeCardHtml = page.replace("/*APP_BUNDLE*/", () => script);
  return recipeCardHtml;
};

// `user` is the resolved identity from the auth middleware (step 2.4):
// a read-scope PAT gets a server with only the read tools registered,
// so its tools/list matches what it may call. Anonymous/invalid-token
// and ID-token requests register everything (discovery stays open per
// design §4; calls are gated in householdScope). The single UI
// resource is read-only and stays registered for everyone — read
// tools' cards need it.
function buildServer({ McpServer, z, registerAppTool, registerAppResource, RESOURCE_MIME_TYPE }, scope = null, user = null) {
  const visibleTools = visibleMcpToolNames(user);
  const visible = visibleTools === null ? null : new Set(visibleTools);
  const server = new McpServer({ name: "recipe-rack", version: "1.0.0" });
  const ingredient = z.object({ name: z.string(), quantity: z.string().default("") });
  const nutrition = z.object({
    calories: z.string().optional(),
    protein: z.string().optional(),
    carbs: z.string().optional(),
    fat: z.string().optional(),
  });
  const kosherCategory = z.enum(["meat", "dairy", "pareve"]);

  // Recipe fields. On update, `null` clears a field (e.g. remove the rating or the photo).
  const recipeFields = (clearable) => {
    const field = (schema) => (clearable ? schema.nullable().optional() : schema.optional());
    return {
      cuisines: z.array(z.string()).optional(),
      kosherCategory: field(kosherCategory),
      prepTime: field(z.string()),
      cookTime: field(z.string()),
      servingSize: field(z.string()),
      rating: field(z.number().min(1).max(5)),
      notes: field(z.string()),
      nutrition: field(nutrition),
      imageUrl: field(z.string().url()),
      isFavorite: z.boolean().optional(),
    };
  };

  // Same normalization the local server applies, so the UI never sees raw
  // Firestore docs (legacy field shapes, missing fields) in structuredContent.
  // Text results stay as they were for non-Apps hosts.
  const normalizeRecipe = (r) => ({
    id: r.id,
    title: r.title,
    kosherCategory: r.kosherCategory || null,
    cuisines: Array.isArray(r.cuisines) ? r.cuisines : r.cuisine ? [r.cuisine] : [],
    ingredients: r.ingredients || [],
    instructions: Array.isArray(r.instructions) ? r.instructions : r.instructions ? [r.instructions] : [],
    prepTime: r.prepTime || "",
    cookTime: r.cookTime || "",
    servingSize: r.servingSize || "",
    rating: r.rating || null,
    notes: r.notes || "",
    nutrition: r.nutrition || null,
    imageUrl: r.imageUrl || null,
    sourceUrl: r.sourceUrl || null,
    isFavorite: !!r.isFavorite,
  });

  const summarize = (r) => ({
    id: r.id,
    title: r.title,
    kosherCategory: r.kosherCategory || null,
    cuisines: Array.isArray(r.cuisines) ? r.cuisines : [],
    isFavorite: !!r.isFavorite,
  });

  const mealSlot = {
    date: z.string().describe("YYYY-MM-DD"),
    mealType: z.enum(["breakfast", "lunch", "dinner"]),
    recipeId: z.string(),
  };
  const planEntryId = z.string().describe("Entry id from get_meal_plan, e.g. 2026-12-03_dinner_<recipeId>.");

  // Every tool renders in the same UI page; the page dispatches on structuredContent.kind.
  // Step 2.4: tools outside the identity's visible set are not
  // registered at all (read-scope PAT). Call enforcement in
  // householdScope still rejects such calls with 403 before they
  // reach this server, so hiding is presentation, not the guard.
  const registerUiTool = (name, config, handler) => {
    if (visible && !visible.has(name)) return;
    registerAppTool(server, name, { ...config, _meta: { ui: { resourceUri: RECIPE_CARD_URI } } }, handler);
  };

  registerAppResource(
    server,
    "Recipe Rack",
    RECIPE_CARD_URI,
    { description: "Interactive Recipe Rack views (recipe card, recipe list, meal plan, shopping list).", mimeType: RESOURCE_MIME_TYPE },
    async () => ({ contents: [{ uri: RECIPE_CARD_URI, mimeType: RESOURCE_MIME_TYPE, text: loadRecipeCardHtml() }] })
  );

  const withRecipeTitles = async (entries) => {
    const { recipes } = await RecipeService.getAllRecipes(scope);
    const titleById = new Map(recipes.map((r) => [r.id, r.title]));
    return entries.map((e) => ({ ...e, recipeTitle: titleById.get(e.recipeId) || "(unknown)" }));
  };

  // Fetches the plan (with recipe titles) for the meal-plan board. After a
  // mutation the write has already succeeded, so a failed board refresh must not
  // fail the tool: fall back to just the entries we know about.
  const mealPlanBoard = async ({ from, notice, fallbackEntries = [], strict = false } = {}) => {
    try {
      const plan = await MealPlanService.getMealPlan({ from }, scope);
      const entries = await withRecipeTitles(plan.entries);
      // A mutation can target a day before this week; widen the board so it shows.
      const missing = fallbackEntries.filter((e) => e.date && !entries.some((entry) => entry.id === e.id));
      if (!from && missing.length) return mealPlanBoard({ from: missing[0].date, notice, fallbackEntries });
      return { kind: "meal-plan", from: plan.from, count: entries.length, entries, ...(notice ? { notice } : {}) };
    } catch (err) {
      if (strict) throw err;
      return { kind: "meal-plan", count: fallbackEntries.length, entries: fallbackEntries, ...(notice ? { notice } : {}) };
    }
  };

  // Recipe card for create/update: re-read the saved recipe; if that read
  // fails, fall back to what we already know rather than failing the write.
  const recipeCard = async (id, notice, fallback) => {
    try {
      return { kind: "recipe", notice, recipe: normalizeRecipe(await RecipeService.getRecipe(id, scope)) };
    } catch {
      return { kind: "recipe", notice, recipe: normalizeRecipe(fallback) };
    }
  };

  registerUiTool(
    "list_recipes",
    { description: "List all recipes (id, title, kosher category, cuisines, favorite). Shows a tappable recipe grid in hosts that support MCP Apps." },
    async () => {
      const { recipes } = await RecipeService.getAllRecipes(scope);
      const data = { count: recipes.length, recipes: recipes.map(summarize) };
      return uiResult(data, { kind: "recipe-list", ...data });
    }
  );

  registerUiTool(
    "search_recipes",
    {
      description: "Search recipes by text query (title/cuisine), kosher category, and/or favorites. Shows a tappable recipe grid in hosts that support MCP Apps.",
      inputSchema: {
        query: z.string().optional(),
        kosherCategory: kosherCategory.optional(),
        favoritesOnly: z.boolean().optional(),
      },
    },
    async ({ query, kosherCategory, favoritesOnly }) => {
      const { recipes } = await RecipeService.getAllRecipes(scope);
      const q = (query || "").toLowerCase();
      const filtered = recipes.filter((r) => {
        const cuisines = Array.isArray(r.cuisines) ? r.cuisines : [];
        const matchesQuery = !q || r.title.toLowerCase().includes(q) || cuisines.some((t) => t.toLowerCase().includes(q));
        const matchesKosher = !kosherCategory || r.kosherCategory === kosherCategory;
        const matchesFavorite = !favoritesOnly || !!r.isFavorite;
        return matchesQuery && matchesKosher && matchesFavorite;
      });
      const data = { count: filtered.length, recipes: filtered.map(summarize) };
      return uiResult(data, { kind: "recipe-list", ...data });
    }
  );

  registerUiTool(
    "get_recipe",
    {
      description: "Get a single recipe with full details. Shows an interactive recipe card in hosts that support MCP Apps.",
      inputSchema: { id: z.string() },
    },
    async ({ id }) => {
      const recipe = await RecipeService.getRecipe(id, scope);
      return { ...textResult(recipe), structuredContent: normalizeRecipe(recipe) };
    }
  );

  registerUiTool(
    "create_recipe",
    {
      description: "Create a new recipe. Cuisine tags are normalized to Title Case. Shows the new recipe card in hosts that support MCP Apps.",
      inputSchema: {
        title: z.string(),
        ingredients: z.array(ingredient).min(1),
        instructions: z.array(z.string()).min(1),
        ...recipeFields(false),
      },
    },
    async (args) => {
      const data = { isFavorite: false, ...args, cuisines: normalizeTags(args.cuisines || []), createdAt: Date.now() };
      const { recipeId } = await RecipeService.createRecipe(data, scope);
      const card = await recipeCard(recipeId, "Recipe created.", { ...data, id: recipeId });
      return uiResult({ created: true, id: recipeId }, card);
    }
  );

  registerUiTool(
    "update_recipe",
    {
      description:
        "Partially update a recipe: send only the fields to change (e.g. just isFavorite or rating); " +
        "everything else is kept. Send null to clear a field. Cuisine tags are normalized. " +
        "Shows the updated recipe card in hosts that support MCP Apps.",
      inputSchema: {
        id: z.string(),
        title: z.string().min(1).optional(),
        ingredients: z.array(ingredient).min(1).optional(),
        instructions: z.array(z.string()).min(1).optional(),
        ...recipeFields(true),
      },
    },
    async ({ id, cuisines, ...fields }) => {
      const changes = { ...fields, ...(cuisines ? { cuisines: normalizeTags(cuisines) } : {}) };
      if (Object.keys(changes).length === 0) throw new Error("No fields to update were provided.");
      await RecipeService.updateRecipe({ id, ...changes }, scope);
      const card = await recipeCard(id, "Recipe updated.", { id, ...changes });
      return uiResult({ updated: true, id, changedFields: Object.keys(changes) }, card);
    }
  );

  registerUiTool(
    "delete_recipe",
    {
      description: "Delete a recipe by id, along with its photo and any meal-plan entries that use it.",
      inputSchema: { id: z.string() },
    },
    async ({ id }) => {
      // Best-effort title lookup so the confirmation names the recipe, not
      // just its id; a failed lookup must not block the delete.
      let title = "";
      try {
        title = (await RecipeService.getRecipe(id, scope))?.title || "";
      } catch {}
      await RecipeService.deleteRecipe(id, scope);
      const message = title ? `“${title}” was deleted.` : `Recipe ${id} was deleted.`;
      return uiResult({ deleted: true, id }, { kind: "notice", title: "Recipe deleted", message });
    }
  );

  registerUiTool(
    "get_meal_plan",
    {
      description:
        "Get the weekly meal plan from this week onward (or from `from`), with recipe titles and entry ids. " +
        "Shows a meal-plan board in hosts that support MCP Apps.",
      inputSchema: { from: z.string().optional().describe("YYYY-MM-DD. Defaults to the start of this week (Sunday).") },
    },
    async ({ from }) => {
      const board = await mealPlanBoard({ from, strict: true });
      const { kind: _kind, ...data } = board;
      return uiResult(data, board);
    }
  );

  registerUiTool(
    "add_meal_plan_entry",
    { description: "Plan a recipe for a day and meal. Shows the updated meal-plan board in hosts that support MCP Apps.", inputSchema: mealSlot },
    async (args) => {
      const entry = await MealPlanService.addMealPlanEntry(args, scope);
      const board = await mealPlanBoard({ notice: "Meal planned.", fallbackEntries: [entry] });
      return uiResult({ created: true, entry }, board);
    }
  );

  registerUiTool(
    "update_meal_plan_entry",
    {
      description: "Change a planned meal's day, meal, or recipe. Send only the fields to change. Shows the updated meal-plan board in hosts that support MCP Apps.",
      inputSchema: {
        id: planEntryId,
        date: mealSlot.date.optional(),
        mealType: mealSlot.mealType.optional(),
        recipeId: mealSlot.recipeId.optional(),
      },
    },
    async ({ id, ...changes }) => {
      const entry = await MealPlanService.updateMealPlanEntry(id, changes, scope);
      const board = await mealPlanBoard({ notice: "Meal plan updated.", fallbackEntries: [entry] });
      return uiResult({ updated: true, entry }, board);
    }
  );

  registerUiTool(
    "delete_meal_plan_entry",
    { description: "Remove a planned meal from the meal plan. Shows the updated meal-plan board in hosts that support MCP Apps.", inputSchema: { id: planEntryId } },
    async ({ id }) => {
      await MealPlanService.deleteMealPlanEntry(id, scope);
      const board = await mealPlanBoard({ notice: "Planned meal removed." });
      return uiResult({ deleted: true, id }, board);
    }
  );

  registerUiTool(
    "set_meal_plan",
    {
      description:
        "Replace the meal plan from this week onward (or from `from`) with the provided entries. " +
        "Earlier weeks are history and are not changed. Shows the updated meal-plan board in hosts that support MCP Apps.",
      inputSchema: {
        from: z.string().optional().describe("YYYY-MM-DD. Defaults to the start of this week (Sunday)."),
        entries: z.array(z.object(mealSlot)),
      },
    },
    async ({ entries, from }) => {
      await MealPlanService.setMealPlan(entries, from, scope);
      const board = await mealPlanBoard({ from, notice: "Meal plan saved.", fallbackEntries: entries });
      return uiResult({ saved: true, count: entries.length }, board);
    }
  );

  return server;
}

// Stateless Streamable HTTP MCP endpoint (serverless-friendly): a fresh
// server + transport per request.
app.post("/mcp", async (req, res) => {
  try {
    const sdk = await loadSdk();
    const { StreamableHTTPServerTransport } = sdk;
    const server = buildServer(sdk, req.scope || null, req.user || null);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      try {
        transport.close();
        server.close();
      } catch {
        /* ignore */
      }
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    logger.error("MCP request failed", error);
    if (!res.headersSent) {
      res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: String(error?.message || error) }, id: null });
    }
  }
});

// Stateless server: no long-lived GET (SSE) or DELETE sessions.
const methodNotAllowed = (req, res) =>
  res.status(405).json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed (stateless MCP server)." }, id: null });
app.get("/mcp", methodNotAllowed);
app.delete("/mcp", methodNotAllowed);

// buildServer/loadSdk exported for the mocked tool-list tests (2.4).
module.exports = { app, buildServer, loadSdk };
