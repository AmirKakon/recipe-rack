// Multi-user Phase 1, step 1.7 (docs/multi-user-design.md §3.1, §11):
// resolve the active household for a request.
//
// A scope is { uid, householdId } for an authenticated member, or null for
// anonymous/legacy requests (dual-read transition: anonymous maps to the
// legacy unscoped behavior exactly as before; enforcement is step 1.8).
// Household correlation is ID-based everywhere — never by name.
const { NotFoundError } = require("../errors");
const { isMember } = require("../Users");

const createScopeResolver = ({ db }) => {
  if (!db) throw new Error("createScopeResolver requires a db");

  const loadHousehold = async (householdId) => {
    if (!householdId || typeof householdId !== "string") return null;
    const snap = await db.collection("households").doc(householdId).get();
    return snap.exists ? { id: snap.id, ...snap.data() } : null;
  };

  // user: { uid } | null (from verified ID token). requestedHouseholdId:
  // X-Household-Id header value, if the client sent one.
  // - Anonymous -> null (legacy), header ignored.
  // - Authenticated + header: member -> that household; non-member ->
  //   NotFoundError (404, not 403, so existence is not leaked).
  // - Authenticated, no header: default household if still a member, else
  //   first membership, else null (bootstrap pending / no household yet ->
  //   legacy behavior rather than an empty rack during transition).
  const resolveScope = async ({ user, requestedHouseholdId } = {}) => {
    const uid = user && typeof user.uid === "string" ? user.uid : null;
    if (!uid) return null;

    if (requestedHouseholdId) {
      const household = await loadHousehold(requestedHouseholdId);
      if (!household || !isMember(household, uid)) {
        throw new NotFoundError("Household not found");
      }
      return { uid, householdId: household.id };
    }

    const userSnap = await db.collection("users").doc(uid).get();
    if (!userSnap.exists) return null;
    const userDoc = userSnap.data() || {};
    const candidates = [
      userDoc.defaultHouseholdId,
      ...(Array.isArray(userDoc.householdIds) ? userDoc.householdIds : []),
    ].filter((id, i, all) => id && all.indexOf(id) === i);

    for (const householdId of candidates) {
      const household = await loadHousehold(householdId);
      if (household && isMember(household, uid)) {
        return { uid, householdId: household.id };
      }
    }
    return null;
  };

  return { resolveScope };
};

// Production wiring (lazy: importing in tests has no side effects).
let defaultResolver = null;
const resolveScope = (args) => {
  if (!defaultResolver) {
    const { db } = require("../../../setup");
    defaultResolver = createScopeResolver({ db });
  }
  return defaultResolver.resolveScope(args);
};

// Recipe visibility under a scope (dual-read): scoped members see their
// household's recipes plus untagged legacy docs; other households' recipes
// are invisible. Anonymous (null scope) sees everything, as today.
const isRecipeVisible = (recipe, scope) =>
  !scope || !recipe || !recipe.householdId || recipe.householdId === scope.householdId;

module.exports = { createScopeResolver, resolveScope, isRecipeVisible };
