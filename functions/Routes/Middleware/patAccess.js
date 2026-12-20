// Multi-user Phase 2, step 2.3 (docs/multi-user-design.md §4, §11):
// personal access token (PAT) acceptance on the scoped data surfaces.
//
// A PAT (`rr_pat_…`, minted in step 2.2) is accepted ONLY where household
// scoping already applies — /api/recipes, /api/mealplan, /mcp tool calls.
// It never authenticates household management, invites, members,
// bootstrap, or token management: those controllers verify a Firebase ID
// token themselves and ignore req.user, and the observation middleware
// does not even resolve a PAT outside the scoped prefixes (see
// authObservation.js), so a leaked token cannot widen its own access.
//
// Household selection (§9.7, decided 2026-12-20): the token owner's
// default household, or another household they belong to via the existing
// X-Household-Id header (MCP clients set it next to Authorization).
// Membership is validated by the scope resolver; non-member -> 404.
//
// Scope enforcement is on calls from day one: a read-scope PAT cannot
// invoke write operations. Step 2.4 adds tool-LIST filtering on top
// (visibleMcpToolNames below): write tools are not even registered for
// a read-scope PAT, so its tools/list shows only what it may call.
// The read/write classification lives here, in one explicit table, so
// adding a tool or route without classifying it fails closed (unknown
// MCP tools/methods and unknown scoped REST routes require `write`,
// and an unclassified tool is hidden from every PAT's list).
const { TOKEN_PREFIX, hasScope } = require("../Services/ApiTokens");

// Surfaces where household scoping (and therefore PATs) apply. Kept in
// sync with householdScope.js, which imports these.
const SCOPED_PREFIXES = ["/api/recipes", "/api/mealplan", "/mcp"];

const isScopedPath = (path) =>
  typeof path === "string" &&
  SCOPED_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));

const isMcpPath = (path) =>
  path === "/mcp" || (typeof path === "string" && path.startsWith("/mcp/"));

// --- Read/write classification (the one explicit table) ---

// All 11 hosted MCP tools. `write` implies `read` (ApiTokens.hasScope).
const MCP_TOOL_ACCESS = Object.freeze({
  list_recipes: "read",
  search_recipes: "read",
  get_recipe: "read",
  get_meal_plan: "read",
  create_recipe: "write",
  update_recipe: "write",
  delete_recipe: "write",
  set_meal_plan: "write",
  add_meal_plan_entry: "write",
  update_meal_plan_entry: "write",
  delete_meal_plan_entry: "write",
});

// Scoped REST routes. Patterns are anchored; `:param` segments match one
// path segment. uploadImage is a write: it stores a file.
const REST_ACCESS = Object.freeze([
  { method: "GET", pattern: /^\/api\/recipes\/getAll$/, access: "read" },
  { method: "GET", pattern: /^\/api\/recipes\/get\/[^/]+$/, access: "read" },
  { method: "POST", pattern: /^\/api\/recipes\/create$/, access: "write" },
  { method: "POST", pattern: /^\/api\/recipes\/uploadImage$/, access: "write" },
  { method: "PUT", pattern: /^\/api\/recipes\/update\/[^/]+$/, access: "write" },
  { method: "DELETE", pattern: /^\/api\/recipes\/delete\/[^/]+$/, access: "write" },
  { method: "GET", pattern: /^\/api\/mealplan$/, access: "read" },
  { method: "PUT", pattern: /^\/api\/mealplan$/, access: "write" },
  { method: "POST", pattern: /^\/api\/mealplan\/entries$/, access: "write" },
  { method: "PUT", pattern: /^\/api\/mealplan\/entries\/[^/]+$/, access: "write" },
  { method: "DELETE", pattern: /^\/api\/mealplan\/entries\/[^/]+$/, access: "write" },
]);

// MCP methods that reveal no data (discovery; mirrors householdScope's
// anonymous-under-enforcement set) need no scope at all. Step 2.4
// filters the tools/list RESULT per identity (below); the method
// itself stays anonymous-reachable for setup guidance (§4).
const MCP_NO_SCOPE_METHODS = new Set([
  "initialize",
  "ping",
  "tools/list",
  "resources/list",
  "resources/templates/list",
  "prompts/list",
  "notifications/initialized",
  "notifications/cancelled",
]);

// Non-tool MCP methods that only read (UI resource page, prompts).
const MCP_READ_METHODS = new Set(["resources/read", "prompts/get"]);

const strongerScope = (a, b) => (a === "write" || b === "write" ? "write" : a || b);

// Scope a PAT must hold for this request: "read", "write", or null when
// no scope is needed (MCP discovery). Unknown tools/methods/routes fail
// closed as "write" so a future addition can't silently become
// read-token-accessible.
const requiredScopeForMcpBody = (body) => {
  const messages = Array.isArray(body) ? body : [body];
  let required = null;
  for (const message of messages) {
    const method = message && typeof message.method === "string" ? message.method : null;
    if (method === null) {
      required = strongerScope(required, "write");
    } else if (MCP_NO_SCOPE_METHODS.has(method)) {
      // discovery: no scope needed
    } else if (method === "tools/call") {
      const name =
        message.params && typeof message.params.name === "string"
          ? message.params.name
          : null;
      required = strongerScope(required, MCP_TOOL_ACCESS[name] || "write");
    } else if (MCP_READ_METHODS.has(method)) {
      required = strongerScope(required, "read");
    } else {
      required = strongerScope(required, "write");
    }
  }
  return required;
};

// Step 2.4: which MCP tools an identity may SEE in tools/list, keyed
// strictly on the classification table above — no second list.
// - PAT identity: exactly the tools whose required access its scopes
//   satisfy (read PAT -> the 4 read tools; write PAT -> all 11, since
//   write implies read). A tool missing from the table is hidden from
//   every PAT (fail closed, same as call enforcement).
// - Anything else (anonymous, invalid/expired PAT treated as
//   anonymous upstream, ID-token session): null = no filtering, all
//   tools listed. Anonymous listing is deliberate (§4 discovery /
//   setup guidance); tool CALLS still 401 without valid auth, and an
//   invalid PAT gets the anonymous list, never a filtered one that
//   would imply the token works.
const visibleMcpToolNames = (user) => {
  if (!user || user.authType !== "pat") return null;
  return Object.entries(MCP_TOOL_ACCESS)
    .filter(([, access]) => hasScope(user.scopes, access))
    .map(([name]) => name);
};

const requiredScope = ({ method, path, body } = {}) => {
  if (isMcpPath(path)) return requiredScopeForMcpBody(body);
  // Express answers HEAD from GET routes; classify it the same way.
  const verb = method === "HEAD" ? "GET" : method;
  const route = REST_ACCESS.find(
    (entry) => entry.method === verb && entry.pattern.test(path || "")
  );
  return route ? route.access : "write";
};

// --- Bearer identity resolution ---

const bearerToken = (authorizationHeader) => {
  const match =
    typeof authorizationHeader === "string" &&
    authorizationHeader.match(/^Bearer\s+(\S+)\s*$/i);
  return match ? match[1] : null;
};

const isPatToken = (token) =>
  typeof token === "string" && token.startsWith(TOKEN_PREFIX);

const isPatAuthorization = (authorizationHeader) =>
  isPatToken(bearerToken(authorizationHeader));

// Resolve an Authorization header to an identity, distinguishing PAT
// from Firebase ID token. Throws on missing/invalid/expired/revoked
// credentials of either kind (callers treat that as anonymous; under
// enforcement that becomes the same generic 401). The token and its
// hash are never logged or returned.
const createIdentityResolver = ({ verifyBearerToken, resolvePatToken } = {}) => {
  const verifyIdToken =
    verifyBearerToken ||
    ((header) => require("../Services/Users").verifyBearerToken(header));
  const resolvePat =
    resolvePatToken ||
    ((token) => require("../Services/ApiTokens").resolveToken(token));

  return async (authorizationHeader) => {
    const token = bearerToken(authorizationHeader);
    if (!token) throw new Error("Missing Bearer token");
    if (isPatToken(token)) {
      const resolved = await resolvePat(token);
      return {
        uid: resolved.uid,
        authType: "pat",
        scopes: Array.isArray(resolved.scopes) ? [...resolved.scopes] : [],
        tokenId: resolved.tokenId || null,
        // A PAT carries no profile; bootstrap-on-enforce must never run
        // for it (householdScope enforces that).
        email: null,
        name: null,
        picture: null,
        provider: "pat",
      };
    }
    const identity = await verifyIdToken(authorizationHeader);
    return {
      uid: identity.uid,
      authType: "id-token",
      scopes: null,
      tokenId: null,
      email: identity.email || null,
      name: identity.name || null,
      picture: identity.picture || null,
      provider: identity.provider || null,
    };
  };
};

module.exports = {
  SCOPED_PREFIXES,
  isScopedPath,
  isMcpPath,
  MCP_TOOL_ACCESS,
  REST_ACCESS,
  visibleMcpToolNames,
  requiredScope,
  requiredScopeForMcpBody,
  bearerToken,
  isPatToken,
  isPatAuthorization,
  createIdentityResolver,
  hasScope,
};
