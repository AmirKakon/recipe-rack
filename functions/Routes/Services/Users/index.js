// Multi-user Phase 1, step 1.2 (docs/multi-user-design.md §3, §11):
// user/household data model + idempotent bootstrap. Additive only —
// nothing here is enforced on existing routes yet (that is steps 1.3/1.8).
const { NotFoundError, ValidationError } = require("../errors");

// Phase 1 roles (viewer deferred by decision 2026-12-17, design doc §9.8).
const ROLES = Object.freeze({ OWNER: "owner", EDITOR: "editor" });

// --- Membership helpers (pure; used by later scoping steps) ---

const memberRole = (household, uid) => {
  if (!household || !uid || !household.members) return null;
  const member = household.members[uid];
  return member && typeof member.role === "string" ? member.role : null;
};

const isMember = (household, uid) => memberRole(household, uid) !== null;

const canManageHousehold = (household, uid) => memberRole(household, uid) === ROLES.OWNER;

// Cross-household access is a 404, not 403, to avoid leaking existence (§3.1).
const assertMember = (household, uid) => {
  if (!isMember(household, uid)) throw new NotFoundError("Household not found");
  return memberRole(household, uid);
};

// --- Bootstrap ---

const defaultHouseholdName = (displayName) => {
  const first = typeof displayName === "string" ? displayName.trim().split(/\s+/)[0] : "";
  return first ? `${first}'s household` : "My household";
};

// deps: { db, now } — now() returns a timestamp value stored as-is
// (Firestore Timestamp in production, anything comparable in tests).
const createUserService = ({ db, now }) => {
  if (!db) throw new Error("createUserService requires a db");
  const stamp = typeof now === "function" ? now : () => new Date().toISOString();

  // Idempotently create users/{uid} + a solo household on first sign-in.
  // Safe to call on every sign-in: existing users are returned unchanged
  // (profile fields refreshed if the identity provider reports new values).
  // Step 1.8: an existing user with NO household membership at all (e.g.
  // removed from their only household) is healed with a fresh solo
  // household, so enforcement can never lock a signed-in user out of the
  // app entirely — they land on an empty rack of their own instead.
  const bootstrapUser = async (identity) => {
    const { uid, email, name, picture } = identity || {};
    if (!uid || typeof uid !== "string") {
      throw new ValidationError("Authenticated user id is required");
    }

    const userRef = db.collection("users").doc(uid);

    return db.runTransaction(async (tx) => {
      const userSnap = await tx.get(userRef);

      if (userSnap.exists) {
        const user = userSnap.data();
        // All transaction reads before any writes (Firestore requirement):
        // read every household the user claims before any write, so the
        // no-membership heal below never writes-then-reads.
        const candidateIds = [
          user.defaultHouseholdId,
          ...(Array.isArray(user.householdIds) ? user.householdIds : []),
        ].filter((id, i, all) => id && all.indexOf(id) === i);
        let household = null;
        for (const householdId of candidateIds) {
          const householdSnap = await tx.get(
            db.collection("households").doc(householdId)
          );
          if (householdSnap.exists && isMember(householdSnap.data(), uid)) {
            household = { id: householdSnap.id, ...householdSnap.data() };
            break;
          }
        }
        const profilePatch = {};
        if (name && name !== user.displayName) profilePatch.displayName = name;
        if (email && email !== user.email) profilePatch.email = email;
        if (picture && picture !== user.photoURL) profilePatch.photoURL = picture;
        if (!household) {
          // No membership anywhere: heal with a solo household (1.8).
          const householdRef = db.collection("households").doc();
          const createdAt = stamp();
          const solo = {
            name: defaultHouseholdName(name || user.displayName),
            createdBy: uid,
            createdAt,
            members: { [uid]: { role: ROLES.OWNER, joinedAt: createdAt } },
          };
          const householdIds = [
            ...(Array.isArray(user.householdIds) ? user.householdIds : []),
            householdRef.id,
          ];
          tx.set(householdRef, solo);
          tx.set(
            userRef,
            { ...profilePatch, householdIds, defaultHouseholdId: householdRef.id },
            { merge: true }
          );
          Object.assign(user, profilePatch, {
            householdIds,
            defaultHouseholdId: householdRef.id,
          });
          return {
            user: { uid, ...user },
            household: { id: householdRef.id, ...solo },
            created: false,
            healed: true,
          };
        }
        if (Object.keys(profilePatch).length > 0) {
          tx.set(userRef, profilePatch, { merge: true });
          Object.assign(user, profilePatch);
        }
        return { user: { uid, ...user }, household, created: false };
      }

      const householdRef = db.collection("households").doc();
      const createdAt = stamp();
      const household = {
        name: defaultHouseholdName(name),
        createdBy: uid,
        createdAt,
        members: { [uid]: { role: ROLES.OWNER, joinedAt: createdAt } },
      };
      const user = {
        displayName: name || null,
        email: email || null,
        photoURL: picture || null,
        createdAt,
        householdIds: [householdRef.id],
        defaultHouseholdId: householdRef.id,
        settings: {},
      };
      tx.set(householdRef, household);
      tx.set(userRef, user);
      return {
        user: { uid, ...user },
        household: { id: householdRef.id, ...household },
        created: true,
      };
    });
  };

  return { bootstrapUser };
};

// --- Production wiring (lazy, so importing this module in tests or before
// Firebase Auth is enabled in the console has no side effects) ---

let defaultService = null;
const getDefaultService = () => {
  if (!defaultService) {
    const { db, Timestamp } = require("../../../setup");
    defaultService = createUserService({ db, now: () => Timestamp.now() });
  }
  return defaultService;
};

const bootstrapUser = (identity) => getDefaultService().bootstrapUser(identity);

// Verify a Firebase ID token from an Authorization header. Throws
// ValidationError (mapped to 400/401 by the controller) on any problem,
// including Auth not being enabled yet in the console — existing open
// routes never call this, so they are unaffected either way.
const verifyBearerToken = async (authorizationHeader, verifyIdToken) => {
  const match =
    typeof authorizationHeader === "string" &&
    authorizationHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) throw new ValidationError("Missing Bearer ID token");
  const verify =
    verifyIdToken ||
    ((token) => require("firebase-admin/auth").getAuth().verifyIdToken(token));
  let decoded;
  try {
    decoded = await verify(match[1].trim());
  } catch (error) {
    throw new ValidationError("Invalid or expired ID token");
  }
  if (!decoded || !decoded.uid) throw new ValidationError("Invalid ID token");
  return {
    uid: decoded.uid,
    email: decoded.email || null,
    name: decoded.name || null,
    picture: decoded.picture || null,
    provider:
      (decoded.firebase && decoded.firebase.sign_in_provider) || null,
  };
};

module.exports = {
  ROLES,
  memberRole,
  isMember,
  canManageHousehold,
  assertMember,
  defaultHouseholdName,
  createUserService,
  bootstrapUser,
  verifyBearerToken,
};
