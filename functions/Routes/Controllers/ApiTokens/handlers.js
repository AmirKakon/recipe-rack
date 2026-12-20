// Multi-user Phase 2, step 2.2 (docs/multi-user-design.md §4, §11):
// token-management endpoints for the "AI assistants" settings page —
// mint / list / revoke the caller's own MCP personal access tokens.
// Since step 2.3 tokens authenticate on the scoped data surfaces
// (recipes/meal-plan/MCP) — but never here.
//
// SECURITY REQUIREMENT — ID TOKEN ONLY: these endpoints must accept
// only a Firebase ID token session, never a PAT. A leaked PAT must not
// be able to mint more tokens or revoke the owner's. That is why the
// handlers verify the Authorization header themselves via
// verifyBearerToken (Firebase verifyIdToken; a `rr_pat_…` bearer fails
// it and gets 401) and deliberately IGNORE req.user: step 2.3 will
// teach the auth middleware to attach a PAT identity to req.user for
// MCP/REST data routes, and that must not widen these endpoints.
// Do not "simplify" this to req.user. Covered by
// test/api-token-endpoints.test.js (PAT bearer + req.user set -> 401).
const { sendServiceError } = require("../../Services/errors");

const createApiTokenHandlers = ({ verifyBearerToken, tokenService, logger } = {}) => {
  if (typeof verifyBearerToken !== "function") {
    throw new Error("createApiTokenHandlers requires verifyBearerToken");
  }
  if (!tokenService) throw new Error("createApiTokenHandlers requires tokenService");
  const log = logger || console;

  // Auth failures are 401; service errors keep their own mapping
  // (400 validation, 404 other user's token). Responses are no-store:
  // the mint response carries the plaintext token, shown exactly once.
  const withIdTokenAuth = (handler, fallbackMessage) => async (req, res) => {
    let identity;
    try {
      identity = await verifyBearerToken(req.headers && req.headers.authorization);
    } catch (error) {
      return res.status(401).send({ status: "Failed", msg: error.message });
    }
    if (typeof res.set === "function") res.set("Cache-Control", "no-store");
    try {
      const data = await handler(identity, req);
      return res.status(200).send({ status: "Success", data });
    } catch (error) {
      return sendServiceError(res, error, fallbackMessage, log);
    }
  };

  // POST /api/me/tokens { name, scopes, expiresInDays? }
  // expiresInDays: omitted = 1 year (service default), null = no expiry.
  // The response is the only place the plaintext token ever appears.
  const create = withIdTokenAuth((identity, req) => {
    const body = req.body || {};
    return tokenService.mintToken(identity.uid, {
      name: body.name,
      scopes: body.scopes,
      expiresInDays: body.expiresInDays,
    });
  }, "Error creating API token");

  // GET /api/me/tokens — own tokens only, never plaintext or hash.
  const list = withIdTokenAuth(
    (identity) => tokenService.listTokens(identity.uid),
    "Error listing API tokens"
  );

  // DELETE /api/me/tokens/:id — own token only; someone else's is 404.
  const revoke = withIdTokenAuth(
    (identity, req) => tokenService.revokeToken(identity.uid, req.params && req.params.id),
    "Error revoking API token"
  );

  return { create, list, revoke };
};

module.exports = { createApiTokenHandlers };
