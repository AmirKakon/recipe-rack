// Multi-user Phase 1, step 1.8 (docs/multi-user-design.md §11): the
// enforcement flag.
//
// AUTH_REQUIRED is read per request from the environment so the deployed
// value is whatever functions/.env set at deploy time (Firebase CLI loads
// functions/.env into the function's env vars; see functions/.env).
// Default OFF: merging the 1.8 code changes nothing until the flag is
// flipped to "true" in functions/.env and functions redeploy (the Cloud
// Build trigger on master does that automatically). Rollback is flipping
// it back to "false" the same way. Only "true"/"1" (any case) enforce;
// anything else — unset, "false", typos — stays in 1.7 log-only/scoped
// mode, so a bad value can never accidentally lock the family out.
const isAuthRequired = (env = process.env) => {
  const value = env && env.AUTH_REQUIRED;
  return typeof value === "string" && ["true", "1"].includes(value.trim().toLowerCase());
};

module.exports = { isAuthRequired };
