const { app, logger } = require("../../../setup");
const HouseholdService = require("../../Services/Households");
const UserService = require("../../Services/Users");
const { sendServiceError } = require("../../Services/errors");

// Phase 1 step 1.5: household invites + member management. These are the
// first routes (besides bootstrap) that require a token; existing API/MCP
// behavior is unchanged until enforcement in step 1.8.

// Serialize Firestore Timestamps (and Dates) to ISO strings for JSON.
const serialize = (value) => {
  if (value && typeof value.toDate === "function") return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(serialize);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, serialize(v)]));
  }
  return value;
};

// Auth failures are 401; service errors keep their own mapping
// (404 cross-household, 403 non-owner, 400 validation).
const withAuth = (handler, fallbackMessage) => async (req, res) => {
  let identity;
  try {
    identity = await UserService.verifyBearerToken(req.headers.authorization);
  } catch (error) {
    return res.status(401).send({ status: "Failed", msg: error.message });
  }
  try {
    const data = await handler(identity, req);
    return res.status(200).send({ status: "Success", data: serialize(data) });
  } catch (error) {
    return sendServiceError(res, error, fallbackMessage, logger);
  }
};

app.get(
  "/api/me/households",
  withAuth((identity) => HouseholdService.listMyHouseholds(identity.uid), "Error listing households")
);

app.patch(
  "/api/households/:id",
  withAuth(
    (identity, req) =>
      HouseholdService.renameHousehold(identity.uid, req.params.id, req.body && req.body.name),
    "Error renaming household"
  )
);

app.get(
  "/api/households/:id/invites",
  withAuth(
    (identity, req) => HouseholdService.getActiveInvite(identity.uid, req.params.id),
    "Error getting invite"
  )
);

app.post(
  "/api/households/:id/invites",
  withAuth(
    (identity, req) =>
      HouseholdService.createInvite(identity.uid, req.params.id, {
        expiresInDays: req.body && req.body.expiresInDays,
      }),
    "Error creating invite"
  )
);

app.delete(
  "/api/households/:id/invites",
  withAuth(
    (identity, req) => HouseholdService.revokeInvite(identity.uid, req.params.id),
    "Error revoking invite"
  )
);

app.post(
  "/api/invites/redeem",
  withAuth(
    (identity, req) => HouseholdService.redeemInvite(identity, req.body && req.body.code),
    "Error redeeming invite"
  )
);

app.delete(
  "/api/households/:id/members/:uid",
  withAuth(
    (identity, req) =>
      HouseholdService.removeMember(identity.uid, req.params.id, req.params.uid),
    "Error removing member"
  )
);

app.post(
  "/api/households/:id/leave",
  withAuth(
    (identity, req) => HouseholdService.leaveHousehold(identity.uid, req.params.id),
    "Error leaving household"
  )
);
