// Multi-user Phase 1, step 1.7: attach req.scope ({uid, householdId} or
// null) to recipe / meal-plan / MCP requests.
//
// Still NO enforcement: anonymous and invalid-token requests continue with
// scope=null (legacy unscoped behavior). The one new rejection is an
// authenticated request naming a household (X-Household-Id) the user is
// not a member of -> 404, so household existence is not leaked.
const { NotFoundError } = require("../Services/errors");

const SCOPED_PREFIXES = ["/api/recipes", "/api/mealplan", "/mcp"];

const isScopedPath = (path) =>
  typeof path === "string" &&
  SCOPED_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));

const createHouseholdScopeMiddleware = ({ resolveScope, verifyBearerToken, logger } = {}) => {
  const resolve =
    resolveScope ||
    ((args) => require("../Services/HouseholdScope").resolveScope(args));
  const verify =
    verifyBearerToken ||
    ((header) => require("../Services/Users").verifyBearerToken(header));
  const log = logger || console;

  return async (req, res, next) => {
    req.scope = null;
    try {
      const path = req.path || (req.url || "").split("?")[0];
      if (!isScopedPath(path)) return next();

      // Identity normally attached by the 1.3 observation middleware;
      // verify here too so scoping still works if observation logging is
      // disabled by its env flag. Invalid token -> anonymous (fail-open).
      let user = req.user || null;
      if (!user && req.headers && req.headers.authorization) {
        try {
          const identity = await verify(req.headers.authorization);
          user = { uid: identity.uid };
          req.user = user;
        } catch {
          user = null;
        }
      }
      if (!user) return next();

      const requestedHouseholdId =
        (req.headers && req.headers["x-household-id"]) || null;
      req.scope = await resolve({ user, requestedHouseholdId });
    } catch (error) {
      if (error instanceof NotFoundError) {
        return res.status(404).send({ status: "Failed", msg: "Household not found" });
      }
      // Fail-open to legacy during the dual-read transition: a scoping
      // lookup failure must not take the rack down (1.8 revisits this).
      try {
        log.warn("household_scope_failed", {
          message: error && error.message ? String(error.message).slice(0, 200) : "unknown",
        });
      } catch {}
      req.scope = null;
    }
    return next();
  };
};

module.exports = { createHouseholdScopeMiddleware, isScopedPath };
