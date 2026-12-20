const { app, functions, logger } = require("./setup");
const {
  createAuthObservationMiddleware,
} = require("./Routes/Middleware/authObservation");
const {
  createHouseholdScopeMiddleware,
} = require("./Routes/Middleware/householdScope");

// Phase 1 step 1.3: log-only auth observation on API + MCP routes.
// Fail-open, never rejects (enforcement is step 1.8, below).
app.use(createAuthObservationMiddleware({ logger }));

// Phase 1 steps 1.7 + 1.8: household scoping with dual-read, plus auth
// enforcement behind the AUTH_REQUIRED env flag (functions/.env, default
// off — merging changes nothing). Flag off: anonymous stays legacy.
// Flag on: anonymous/invalid -> 401 on recipes/meal-plan/MCP tool calls,
// members scoped as in 1.7, no-household users bootstrapped to a solo
// household. Non-member X-Household-Id is a 404 in both states.
app.use(createHouseholdScopeMiddleware({ logger }));

// app routes
require("./Routes/Controllers/Recipes");
require("./Routes/Controllers/MealPlan");
require("./Routes/Controllers/Users");
require("./Routes/Controllers/Households");
// Phase 2 steps 2.2 + 2.3: PAT management endpoints (ID-token session
// only, even now that PATs authenticate on the scoped data surfaces
// above via the middleware).
require("./Routes/Controllers/ApiTokens");
require("./Routes/Controllers/Mcp");

// Export the main app
exports.app = functions.https.onRequest(app);
