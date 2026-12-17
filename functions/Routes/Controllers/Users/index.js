const { app, logger } = require("../../../setup");
const UserService = require("../../Services/Users");
const { ValidationError } = require("../../Services/errors");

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

// Phase 1 step 1.2: idempotent bootstrap. Creates users/{uid} + a solo
// household on first authenticated call; returns existing docs after that.
// This is the only route that requires a token so far — existing API/MCP
// behavior is unchanged until steps 1.3 (log-only) and 1.8 (enforce).
app.post("/api/me/bootstrap", async (req, res) => {
  try {
    const identity = await UserService.verifyBearerToken(req.headers.authorization);
    const result = await UserService.bootstrapUser(identity);
    return res.status(200).send({ status: "Success", data: serialize(result) });
  } catch (error) {
    if (error instanceof ValidationError) {
      return res.status(401).send({ status: "Failed", msg: error.message });
    }
    logger.error("Error bootstrapping user", error);
    return res.status(500).send("Error bootstrapping user");
  }
});
