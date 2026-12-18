// Multi-user Phase 1, steps 1.7 + 1.8: attach req.scope
// ({uid, householdId} or null) to recipe / meal-plan / MCP requests, and —
// when AUTH_REQUIRED is on (step 1.8, see ./authFlag.js) — enforce auth.
//
// Flag OFF (default; merging 1.8 changes nothing): exactly the 1.7
// behavior. Anonymous and invalid-token requests continue with scope=null
// (legacy unscoped behavior, dual-read). The one rejection is an
// authenticated request naming a household (X-Household-Id) the user is
// not a member of -> 404, so household existence is not leaked. Scope
// lookup failures fail open to legacy.
//
// Flag ON (enforcement):
// - Anonymous / invalid token -> 401 (API: {status,msg,code}; MCP:
//   JSON-RPC error, HTTP 401). Exception, per design doc §4: MCP
//   discovery (initialize, tools/list, ping, notifications, list
//   methods) stays reachable anonymously so clients can show setup
//   guidance; every tool call / resource read requires auth.
// - Authenticated member -> scoped exactly as in 1.7 (cross-household
//   ids stay 404 in the services; non-member X-Household-Id stays 404).
// - Authenticated with no household yet -> bootstrap creates a solo
//   household on the spot, then the request proceeds scoped to it (an
//   empty rack, not a lockout). Still no household after bootstrap ->
//   403 NO_HOUSEHOLD.
// - Scope/bootstrap lookup failures fail CLOSED (500), never legacy:
//   under enforcement a resolver error must not reopen the rack.
// Dual-read (untagged legacy docs visible to members) is unchanged in
// 1.8; removing it is step 1.9.
const { NotFoundError } = require("../Services/errors");
const { isAuthRequired } = require("./authFlag");

const SCOPED_PREFIXES = ["/api/recipes", "/api/mealplan", "/mcp"];

const isScopedPath = (path) =>
  typeof path === "string" &&
  SCOPED_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));

const isMcpPath = (path) => path === "/mcp" || (typeof path === "string" && path.startsWith("/mcp/"));

// MCP methods that reveal no data and stay anonymous under enforcement
// (design doc §4 recommendation). Everything else — tools/call,
// resources/read, prompts/get, unknown methods — requires auth.
const MCP_DISCOVERY_METHODS = new Set([
  "initialize",
  "ping",
  "tools/list",
  "resources/list",
  "resources/templates/list",
  "prompts/list",
  "notifications/initialized",
  "notifications/cancelled",
]);

const mcpMethods = (body) => {
  const messages = Array.isArray(body) ? body : [body];
  return messages.map((m) => (m && typeof m.method === "string" ? m.method : null));
};

// True only if every message in the (possibly batched) body is discovery.
const isMcpDiscoveryRequest = (body) => {
  const methods = mcpMethods(body);
  return methods.length > 0 && methods.every((m) => m !== null && MCP_DISCOVERY_METHODS.has(m));
};

const mcpRequestId = (body) => {
  const first = Array.isArray(body) ? body[0] : body;
  return first && (typeof first.id === "string" || typeof first.id === "number") ? first.id : null;
};

const AUTH_REQUIRED_MSG =
  "Authentication required. Sign in and send a Firebase ID token as 'Authorization: Bearer <token>'.";

const createHouseholdScopeMiddleware = ({
  resolveScope,
  verifyBearerToken,
  bootstrapUser,
  logger,
  isEnforced,
} = {}) => {
  const resolve =
    resolveScope ||
    ((args) => require("../Services/HouseholdScope").resolveScope(args));
  const verify =
    verifyBearerToken ||
    ((header) => require("../Services/Users").verifyBearerToken(header));
  const bootstrap =
    bootstrapUser ||
    ((identity) => require("../Services/Users").bootstrapUser(identity));
  const enforced = isEnforced || (() => isAuthRequired());
  const log = logger || console;

  const reject = (req, res, path, status, code, msg) => {
    try {
      log.info("auth_enforcement_rejected", { route: path, status, code });
    } catch {}
    if (status === 401 && typeof res.set === "function") {
      res.set("WWW-Authenticate", "Bearer");
    }
    if (isMcpPath(path)) {
      return res.status(status).send({
        jsonrpc: "2.0",
        error: { code: status === 401 ? -32001 : -32603, message: msg },
        id: mcpRequestId(req.body),
      });
    }
    return res.status(status).send({ status: "Failed", msg, code });
  };

  return async (req, res, next) => {
    req.scope = null;
    const path = req.path || (req.url || "").split("?")[0];
    if (!isScopedPath(path)) return next();
    // CORS preflight is answered by the cors middleware before this runs;
    // never gate it here either (it carries no credentials or data).
    if (req.method === "OPTIONS") return next();

    const enforce = enforced();

    // Identity normally attached by the 1.3 observation middleware;
    // verify here too so scoping/enforcement still work if observation
    // logging is disabled by its env flag.
    let user = req.user || null;
    if (!user && req.headers && req.headers.authorization) {
      try {
        const identity = await verify(req.headers.authorization);
        user = {
          uid: identity.uid,
          email: identity.email || null,
          name: identity.name || null,
          picture: identity.picture || null,
        };
        req.user = user;
      } catch {
        user = null; // invalid/expired token == anonymous
      }
    }

    if (!user) {
      if (!enforce) return next(); // 1.7 legacy anonymous behavior
      if (isMcpPath(path) && req.method === "POST" && isMcpDiscoveryRequest(req.body)) {
        return next(); // §4: discovery open, tool calls gated
      }
      return reject(req, res, path, 401, "AUTH_REQUIRED", AUTH_REQUIRED_MSG);
    }

    const requestedHouseholdId =
      (req.headers && req.headers["x-household-id"]) || null;

    try {
      req.scope = await resolve({ user, requestedHouseholdId });
    } catch (error) {
      if (error instanceof NotFoundError) {
        return res.status(404).send({ status: "Failed", msg: "Household not found" });
      }
      try {
        log.warn("household_scope_failed", {
          message: error && error.message ? String(error.message).slice(0, 200) : "unknown",
          enforced: enforce,
        });
      } catch {}
      if (!enforce) {
        // 1.7 fail-open to legacy during the dual-read transition.
        req.scope = null;
        return next();
      }
      // 1.8 fail-closed: a resolver error must not reopen the rack.
      return reject(
        req, res, path, 500, "SCOPE_RESOLUTION_FAILED",
        "Could not resolve your household. Please try again."
      );
    }

    if (req.scope || !enforce) return next();

    // Enforced + authenticated + no household: bootstrap a solo household
    // (new signed-in user, or memberships all removed) instead of locking
    // them out, then re-resolve.
    try {
      await bootstrap(user);
      req.scope = await resolve({ user, requestedHouseholdId: null });
    } catch (error) {
      try {
        log.warn("household_bootstrap_failed", {
          message: error && error.message ? String(error.message).slice(0, 200) : "unknown",
        });
      } catch {}
      return reject(
        req, res, path, 500, "BOOTSTRAP_FAILED",
        "Could not set up your household. Please try again."
      );
    }
    if (!req.scope) {
      return reject(
        req, res, path, 403, "NO_HOUSEHOLD",
        "Your account is not a member of any household yet."
      );
    }
    return next();
  };
};

module.exports = {
  createHouseholdScopeMiddleware,
  isScopedPath,
  isMcpDiscoveryRequest,
  MCP_DISCOVERY_METHODS,
};
