const { app, logger } = require("../../../setup");
const UserService = require("../../Services/Users");
const ApiTokenService = require("../../Services/ApiTokens");
const { createApiTokenHandlers } = require("./handlers");

// Phase 2 step 2.2: token-management endpoints (see ./handlers.js for
// the ID-token-only security requirement — a PAT must never manage
// tokens). Production wiring only; logic lives in handlers.js so it is
// unit-testable without Firebase.
const handlers = createApiTokenHandlers({
  verifyBearerToken: (header) => UserService.verifyBearerToken(header),
  tokenService: ApiTokenService,
  logger,
});

app.post("/api/me/tokens", handlers.create);
app.get("/api/me/tokens", handlers.list);
app.delete("/api/me/tokens/:id", handlers.revoke);
