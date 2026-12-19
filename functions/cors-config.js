// Phase 1 step 1.9(b): CORS tightening, split by surface.
//
// REST (/api/*) is called by the web app from known origins only, so it
// gets an allowlist. MCP (/mcp) stays permissive per design §8: MCP
// clients are mostly non-browser (no Origin header) and browser-based
// MCP Apps hosts come from arbitrary origins; tool calls are protected
// by auth enforcement (1.8), not by CORS.
//
// Requests without an Origin header (curl, server-side clients, native
// apps) are always allowed through: CORS is a browser mechanism and
// cannot authenticate anyone — auth does that.
const API_ALLOWED_ORIGINS = new Set([
  // Firebase App Hosting (production web app)
  "https://studio--recipe-rack-ighp8.us-central1.hosted.app",
  // Firebase Hosting defaults for the same project
  "https://recipe-rack-ighp8.firebaseapp.com",
  "https://recipe-rack-ighp8.web.app",
]);

// Local development: any port on loopback, http only.
const LOCALHOST_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

const isAllowedApiOrigin = (origin) => {
  if (!origin) return true; // non-browser client; auth still applies
  return API_ALLOWED_ORIGINS.has(origin) || LOCALHOST_ORIGIN.test(origin);
};

const apiCorsOptions = {
  // Disallowed origins get no Access-Control-Allow-Origin header (the
  // browser then blocks the response/preflight); we deliberately do not
  // throw, so a stray cross-origin request never becomes a 500.
  origin: (origin, callback) => callback(null, isAllowedApiOrigin(origin)),
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Authorization", "Content-Type", "X-Household-Id"],
  maxAge: 86400,
};

const mcpCorsOptions = {
  origin: true,
  methods: ["GET", "POST", "DELETE", "OPTIONS"],
  allowedHeaders: [
    "Authorization",
    "Content-Type",
    "Mcp-Session-Id",
    "MCP-Protocol-Version",
    "Last-Event-ID",
  ],
  exposedHeaders: ["Mcp-Session-Id"],
};

module.exports = {
  API_ALLOWED_ORIGINS,
  isAllowedApiOrigin,
  apiCorsOptions,
  mcpCorsOptions,
};
