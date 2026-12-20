// Multi-user Phase 2, step 2.1 (docs/multi-user-design.md §4, §11):
// MCP personal access tokens (PATs) — model + service layer. Issuance
// UI/endpoints landed in step 2.2; tokens authenticate on the scoped
// data surfaces (recipes/meal-plan/MCP) since step 2.3 — see
// Routes/Middleware/patAccess.js. Token management stays ID-token-only.
//
// Token model: `apiTokens/{id}` with a random document id and
// { uid, name, scopes, tokenHash, createdAt, expiresAt, lastUsedAt,
// revokedAt }. The plaintext token (`rr_pat_<32 random bytes>`) is
// returned exactly once at mint time; only its SHA-256 hash is stored.
// The hash lives in a field rather than as the document id (unlike
// household invites) so token lists can hand the UI a stable id for
// revocation without ever exposing the hash. Resolve looks the token
// up by hash; revocation sets `revokedAt` and takes effect on the next
// resolve (checked per request, stateless server).
//
// Note: Phase 1 step 1.8 enforcement is already live, so anonymous MCP
// tool calls already return 401. Phase 2 restores practical MCP access
// via PATs; it does not close an open endpoint.
const crypto = require("crypto");
const { NotFoundError, ValidationError } = require("../errors");

const TOKEN_PREFIX = "rr_pat_";
const TOKEN_RANDOM_BYTES = 32;
const DEFAULT_TOKEN_DAYS = 365; // §4: optional expiry, default 1 year
const MAX_TOKEN_DAYS = 365;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_TOKEN_LENGTH = 200;

const SCOPES = Object.freeze({ READ: "read", WRITE: "write" });
const KNOWN_SCOPES = Object.freeze([SCOPES.READ, SCOPES.WRITE]);

const hashToken = (token) =>
  crypto.createHash("sha256").update(String(token)).digest("hex");

const generateToken = () =>
  TOKEN_PREFIX + crypto.randomBytes(TOKEN_RANDOM_BYTES).toString("base64url");

// Generic on purpose: never reveal whether a token existed, whose it
// was, or why it failed (unknown vs expired vs revoked).
const invalidToken = () =>
  new ValidationError("Invalid or expired API token.");

// Validate + normalize scopes: non-empty array of known scopes,
// de-duplicated, in canonical read-then-write order. Stored as given
// (no implicit expansion); `hasScope` defines the implication.
const validateScopes = (scopes) => {
  if (!Array.isArray(scopes) || scopes.length === 0) {
    throw new ValidationError(
      `Token scopes must include at least one of: ${KNOWN_SCOPES.join(", ")}.`
    );
  }
  for (const scope of scopes) {
    if (!KNOWN_SCOPES.includes(scope)) {
      throw new ValidationError(
        `Unknown token scope "${scope}". Known scopes: ${KNOWN_SCOPES.join(", ")}.`
      );
    }
  }
  return KNOWN_SCOPES.filter((scope) => scopes.includes(scope));
};

// Scope check for step 2.4 enforcement: `write` implies `read` (a token
// that may change recipes may also list them); `read` never implies
// `write`.
const hasScope = (scopes, required) => {
  if (!Array.isArray(scopes)) return false;
  if (scopes.includes(required)) return true;
  return required === SCOPES.READ && scopes.includes(SCOPES.WRITE);
};

// What list/mint responses may show: never the plaintext (shown once,
// separately, at mint) and never the hash.
const publicToken = (id, token) => ({
  id,
  name: token.name,
  scopes: [...(token.scopes || [])],
  createdAt: token.createdAt,
  expiresAt: token.expiresAt ?? null,
  lastUsedAt: token.lastUsedAt ?? null,
  revokedAt: token.revokedAt ?? null,
});

// deps: { db, nowMs, randomToken }
// - nowMs() returns epoch millis; all stored timestamps are ISO strings
//   (same convention as household invites, which also compare expiry).
// - randomToken() returns a full plaintext token (injectable for tests).
const createApiTokenService = ({ db, nowMs, randomToken }) => {
  if (!db) throw new Error("createApiTokenService requires a db");
  const millis = typeof nowMs === "function" ? nowMs : () => Date.now();
  const newToken = typeof randomToken === "function" ? randomToken : generateToken;

  const tokensCollection = () => db.collection("apiTokens");
  const tokenRef = (id) => tokensCollection().doc(id);

  const assertUid = (uid) => {
    if (!uid || typeof uid !== "string") {
      throw new ValidationError("Authenticated user id is required");
    }
  };

  // Mint a token for a user. Returns the plaintext exactly once,
  // alongside the public view; only the hash is stored.
  // expiresInDays: undefined = default 1 year, null = no expiry,
  // otherwise a positive number of days (capped at MAX_TOKEN_DAYS).
  const mintToken = async (uid, { name, scopes, expiresInDays } = {}) => {
    assertUid(uid);
    const trimmedName = typeof name === "string" ? name.trim() : "";
    if (!trimmedName || trimmedName.length > 80) {
      throw new ValidationError("Token name must be 1-80 characters.");
    }
    const normalizedScopes = validateScopes(scopes);
    let expiresAt = null;
    if (expiresInDays !== null) {
      const days = expiresInDays === undefined ? DEFAULT_TOKEN_DAYS : expiresInDays;
      if (!Number.isFinite(days) || days <= 0) {
        throw new ValidationError(
          "Token expiry must be a positive number of days, or null for no expiry."
        );
      }
      expiresAt = new Date(
        millis() + Math.min(Math.floor(days), MAX_TOKEN_DAYS) * DAY_MS
      ).toISOString();
    }

    const token = newToken();
    const record = {
      uid,
      name: trimmedName,
      scopes: normalizedScopes,
      tokenHash: hashToken(token),
      createdAt: new Date(millis()).toISOString(),
      expiresAt,
      lastUsedAt: null,
      revokedAt: null,
    };
    const ref = tokenRef();
    await ref.set(record);
    return { token, ...publicToken(ref.id, record) };
  };

  // A user's tokens, newest first, including expired/revoked ones so
  // the settings UI (2.2) can show their status. Never includes the
  // plaintext or the hash.
  const listTokens = async (uid) => {
    assertUid(uid);
    const snapshot = await tokensCollection().where("uid", "==", uid).get();
    const tokens = snapshot.docs.map((doc) => publicToken(doc.id, doc.data()));
    tokens.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    return { tokens };
  };

  // Revoke one of the user's own tokens (set revokedAt). Idempotent:
  // revoking an already-revoked token keeps the original revokedAt.
  // Someone else's token is a 404, not 403, to avoid leaking existence
  // (same convention as cross-household access, §3.1).
  const revokeToken = async (uid, tokenId) => {
    assertUid(uid);
    if (!tokenId || typeof tokenId !== "string") {
      throw new NotFoundError("Token not found");
    }
    const snap = await tokenRef(tokenId).get();
    if (!snap.exists || snap.data().uid !== uid) {
      throw new NotFoundError("Token not found");
    }
    if (snap.data().revokedAt) {
      return { revoked: true, alreadyRevoked: true };
    }
    await tokenRef(tokenId).update({
      revokedAt: new Date(millis()).toISOString(),
    });
    return { revoked: true, alreadyRevoked: false };
  };

  // Resolve a presented plaintext token to { uid, scopes, tokenId }.
  // Unknown, expired, and revoked tokens are all rejected with the same
  // generic error. Step 2.3 wires this into MCP/REST auth (patAccess.js)
  // and maps the rejection to the generic 401.
  const resolveToken = async (token) => {
    const presented = typeof token === "string" ? token.trim() : "";
    if (!presented.startsWith(TOKEN_PREFIX) || presented.length > MAX_TOKEN_LENGTH) {
      throw invalidToken();
    }
    const snapshot = await tokensCollection()
      .where("tokenHash", "==", hashToken(presented))
      .limit(1)
      .get();
    if (snapshot.empty) throw invalidToken();
    const doc = snapshot.docs[0];
    const record = doc.data();
    if (record.revokedAt) throw invalidToken();
    if (record.expiresAt && Date.parse(record.expiresAt) <= millis()) {
      throw invalidToken();
    }
    // lastUsedAt is informational (settings UI); auth must not fail
    // because the metadata write did, so this update is best-effort.
    try {
      await tokenRef(doc.id).update({
        lastUsedAt: new Date(millis()).toISOString(),
      });
    } catch (error) {
      // Intentionally ignored — see above. Never log the token.
    }
    return { uid: record.uid, scopes: [...(record.scopes || [])], tokenId: doc.id };
  };

  return { mintToken, listTokens, revokeToken, resolveToken };
};

// --- Production wiring (lazy, no side effects on import) ---

let defaultService = null;
const getDefaultService = () => {
  if (!defaultService) {
    const { db } = require("../../../setup");
    defaultService = createApiTokenService({ db });
  }
  return defaultService;
};

const delegate = (method) => (...args) => getDefaultService()[method](...args);

module.exports = {
  TOKEN_PREFIX,
  DEFAULT_TOKEN_DAYS,
  MAX_TOKEN_DAYS,
  SCOPES,
  hashToken,
  generateToken,
  validateScopes,
  hasScope,
  createApiTokenService,
  mintToken: delegate("mintToken"),
  listTokens: delegate("listTokens"),
  revokeToken: delegate("revokeToken"),
  resolveToken: delegate("resolveToken"),
};
