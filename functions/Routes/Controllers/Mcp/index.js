const fs = require("fs");
const path = require("path");
const { app, logger } = require("../../../setup");
const RecipeService = require("../../Services/Recipes");
const MealPlanService = require("../../Services/MealPlan");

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
  if (!match) throw new Error("Unrecognized ext-apps bundle format; cannot build the recipe card page.");
  const script = bundle.replace(exportClause, `window.__McpApp=${match[1]};`).replaceAll("</script", "<\\/script");
  const page = fs.readFileSync(path.join(__dirname, "ui", "recipe-card.html"), "utf8");
  recipeCardHtml = page.replace("/*APP_BUNDLE*/", () => script);
  return recipeCardHtml;
};

function buildServer({ McpServer, z, registerAppTool, registerAppResource, RESOURCE_MIME_TYPE }) {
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

  server.registerTool(
    "list_recipes",
    { description: "List all recipes (id, title, kosher category, cuisines, favorite)." },
    async () => {
      const { recipes } = await RecipeService.getAllRecipes();
      return textResult({ count: recipes.length, recipes: recipes.map(summarize) });
    }
  );

  server.registerTool(
    "search_recipes",
    {
      description: "Search recipes by text query (title/cuisine), kosher category, and/or favorites.",
      inputSchema: {
        query: z.string().optional(),
        kosherCategory: kosherCategory.optional(),
        favoritesOnly: z.boolean().optional(),
      },
    },
    async ({ query, kosherCategory, favoritesOnly }) => {
      const { recipes } = await RecipeService.getAllRecipes();
      const q = (query || "").toLowerCase();
      const filtered = recipes.filter((r) => {
        const cuisines = Array.isArray(r.cuisines) ? r.cuisines : [];
        const matchesQuery = !q || r.title.toLowerCase().includes(q) || cuisines.some((t) => t.toLowerCase().includes(q));
        const matchesKosher = !kosherCategory || r.kosherCategory === kosherCategory;
        const matchesFavorite = !favoritesOnly || !!r.isFavorite;
        return matchesQuery && matchesKosher && matchesFavorite;
      });
      return textResult({ count: filtered.length, recipes: filtered.map(summarize) });
    }
  );

  registerAppResource(
    server,
    "Recipe card",
    RECIPE_CARD_URI,
    { description: "Interactive recipe card.", mimeType: RESOURCE_MIME_TYPE },
    async () => ({ contents: [{ uri: RECIPE_CARD_URI, mimeType: RESOURCE_MIME_TYPE, text: loadRecipeCardHtml() }] })
  );

  registerAppTool(
    server,
    "get_recipe",
    {
      description: "Get a single recipe with full details. Shows an interactive recipe card in hosts that support MCP Apps.",
      inputSchema: { id: z.string() },
      _meta: { ui: { resourceUri: RECIPE_CARD_URI } },
    },
    async ({ id }) => {
      const recipe = await RecipeService.getRecipe(id);
      return { ...textResult(recipe), structuredContent: recipe };
    }
  );

  server.registerTool(
    "create_recipe",
    {
      description: "Create a new recipe. Cuisine tags are normalized to Title Case.",
      inputSchema: {
        title: z.string(),
        ingredients: z.array(ingredient).min(1),
        instructions: z.array(z.string()).min(1),
        ...recipeFields(false),
      },
    },
    async (args) => {
      const data = { isFavorite: false, ...args, cuisines: normalizeTags(args.cuisines || []), createdAt: Date.now() };
      const { recipeId } = await RecipeService.createRecipe(data);
      return textResult({ created: true, id: recipeId });
    }
  );

  server.registerTool(
    "update_recipe",
    {
      description:
        "Partially update a recipe: send only the fields to change (e.g. just isFavorite or rating); " +
        "everything else is kept. Send null to clear a field. Cuisine tags are normalized.",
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
      await RecipeService.updateRecipe({ id, ...changes });
      return textResult({ updated: true, id, changedFields: Object.keys(changes) });
    }
  );

  server.registerTool(
    "delete_recipe",
    {
      description: "Delete a recipe by id, along with its photo and any meal-plan entries that use it.",
      inputSchema: { id: z.string() },
    },
    async ({ id }) => {
      await RecipeService.deleteRecipe(id);
      return textResult({ deleted: true, id });
    }
  );

  const withRecipeTitles = async (entries) => {
    const { recipes } = await RecipeService.getAllRecipes();
    const titleById = new Map(recipes.map((r) => [r.id, r.title]));
    return entries.map((e) => ({ ...e, recipeTitle: titleById.get(e.recipeId) || "(unknown)" }));
  };

  server.registerTool(
    "get_meal_plan",
    {
      description: "Get the weekly meal plan from this week onward (or from `from`), with recipe titles and entry ids.",
      inputSchema: { from: z.string().optional().describe("YYYY-MM-DD. Defaults to the start of this week (Sunday).") },
    },
    async ({ from }) => {
      const plan = await MealPlanService.getMealPlan({ from });
      const entries = await withRecipeTitles(plan.entries);
      return textResult({ from: plan.from, count: entries.length, entries });
    }
  );

  server.registerTool(
    "add_meal_plan_entry",
    { description: "Plan a recipe for a day and meal.", inputSchema: mealSlot },
    async (args) => {
      const entry = await MealPlanService.addMealPlanEntry(args);
      return textResult({ created: true, entry });
    }
  );

  server.registerTool(
    "update_meal_plan_entry",
    {
      description: "Change a planned meal's day, meal, or recipe. Send only the fields to change.",
      inputSchema: {
        id: planEntryId,
        date: mealSlot.date.optional(),
        mealType: mealSlot.mealType.optional(),
        recipeId: mealSlot.recipeId.optional(),
      },
    },
    async ({ id, ...changes }) => {
      const entry = await MealPlanService.updateMealPlanEntry(id, changes);
      return textResult({ updated: true, entry });
    }
  );

  server.registerTool(
    "delete_meal_plan_entry",
    { description: "Remove a planned meal from the meal plan.", inputSchema: { id: planEntryId } },
    async ({ id }) => {
      await MealPlanService.deleteMealPlanEntry(id);
      return textResult({ deleted: true, id });
    }
  );

  server.registerTool(
    "set_meal_plan",
    {
      description:
        "Replace the meal plan from this week onward (or from `from`) with the provided entries. " +
        "Earlier weeks are history and are not changed.",
      inputSchema: {
        from: z.string().optional().describe("YYYY-MM-DD. Defaults to the start of this week (Sunday)."),
        entries: z.array(z.object(mealSlot)),
      },
    },
    async ({ entries, from }) => {
      await MealPlanService.setMealPlan(entries, from);
      return textResult({ saved: true, count: entries.length });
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
    const server = buildServer(sdk);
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

module.exports = { app };
