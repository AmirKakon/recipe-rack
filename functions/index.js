const { app, functions, logger } = require("./setup");
const {
  createAuthObservationMiddleware,
} = require("./Routes/Middleware/authObservation");

// Phase 1 step 1.3: log-only auth observation on API + MCP routes.
// Fail-open, never rejects (enforcement is step 1.8).
app.use(createAuthObservationMiddleware({ logger }));

// app routes
require("./Routes/Controllers/Recipes");
require("./Routes/Controllers/MealPlan");
require("./Routes/Controllers/Users");
require("./Routes/Controllers/Households");
require("./Routes/Controllers/Mcp");

// Export the main app
exports.app = functions.https.onRequest(app);
