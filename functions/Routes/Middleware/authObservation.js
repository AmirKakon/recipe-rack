// Multi-user Phase 1, step 1.3 (docs/multi-user-design.md §11):
// auth middleware in LOG-ONLY mode.
//
// Observes identity on API + MCP routes and logs it, but NEVER rejects:
// missing/invalid/expired tokens and any middleware error simply continue
// the request exactly as before (fail-open, zero 401s introduced).
// Enforcement is step 1.8 (householdScope middleware, AUTH_REQUIRED
// flag); data scoping is step 1.7. This middleware stays log-only either
// way — it only attaches identity for the scope/enforcement middleware.
// The bootstrap
// endpoint (step 1.2) is skipped — it has its own 401 contract and
// verifies the token itself.
//
// Disable observation logging with AUTH_OBSERVATION_ENABLED=false
// (checked per request, so the flag can be flipped without a code change
// where the platform allows env updates). Default: enabled.

const OBSERVED_PREFIXES = ["/api/", "/mcp"];
// Bootstrap has its own 401 contract; auth/status is a public flag read
// on every web page load (1.8) — logging it would drown the signal.
const SKIP_PATHS = new Set(["/api/me/bootstrap", "/api/auth/status"]);

const isObservedPath = (path) =>
  typeof path === "string" &&
  !SKIP_PATHS.has(path) &&
  OBSERVED_PREFIXES.some((prefix) => path === prefix.replace(/\/$/, "") || path.startsWith(prefix));

const hasBearerToken = (authorizationHeader) =>
  typeof authorizationHeader === "string" && /^Bearer\s+\S+/i.test(authorizationHeader);

// MCP tool name for tools/call requests, without logging the request body.
const mcpToolName = (req) => {
  const body = req && req.body;
  if (!body || body.method !== "tools/call") return null;
  const name = body.params && body.params.name;
  return typeof name === "string" ? name.slice(0, 100) : null;
};

const createAuthObservationMiddleware = ({ verifyBearerToken, logger, isEnabled } = {}) => {
  const verify =
    verifyBearerToken ||
    ((header) => require("../Services/Users").verifyBearerToken(header));
  const log = logger || console;
  const enabled =
    isEnabled ||
    (() => process.env.AUTH_OBSERVATION_ENABLED !== "false" &&
           process.env.AUTH_OBSERVATION_ENABLED !== "0");

  return async (req, res, next) => {
    try {
      const path = req.path || (req.url || "").split("?")[0];
      if (!enabled() || !isObservedPath(path)) return next();

      const observation = {
        authState: "anonymous",
        method: req.method || null,
        route: path,
        mcpTool: mcpToolName(req),
      };

      if (hasBearerToken(req.headers && req.headers.authorization)) {
        try {
          const identity = await verify(req.headers.authorization);
          req.user = {
            uid: identity.uid,
            email: identity.email || null,
            // name/picture ride along for the 1.8 bootstrap-on-enforce
            // path; they are never logged (see observation below).
            name: identity.name || null,
            picture: identity.picture || null,
            provider: identity.provider || null,
          };
          observation.authState = "authenticated";
          observation.uid = identity.uid;
          observation.provider = identity.provider || null;
        } catch (error) {
          // Invalid/expired token: log and continue as anonymous.
          observation.authState = "invalid_token";
        }
      }

      req.authObservation = observation;
      // Structured log: uid + provider only — never tokens or emails.
      log.info("auth_observation", observation);
    } catch (error) {
      // Fail-open: observation must never break a request.
      try {
        log.warn("auth_observation_failed", {
          message: error && error.message ? String(error.message).slice(0, 200) : "unknown",
        });
      } catch (_) {
        // Even logging failure must not break the request.
      }
    }
    return next();
  };
};

module.exports = { createAuthObservationMiddleware, isObservedPath, mcpToolName };
