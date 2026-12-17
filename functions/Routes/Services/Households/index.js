// Multi-user Phase 1, step 1.5 (docs/multi-user-design.md §3.2, §9.3, §11):
// household invites + member management. Additive only — nothing is scoped
// or enforced on existing routes yet (that is steps 1.7/1.8); auth is
// required only on these new household/invite endpoints.
//
// Invite model: one active shareable invite link per household. The code is
// high-entropy, shown once at creation, and stored only as its SHA-256 hash
// (the hash is the invite doc id). Regenerating revokes the previous code;
// invites expire (default 7 days) and can be revoked by the owner. Anyone
// with a valid link who signs in joins as editor — shareable per the §9.3
// decision, so not single-use; expiry + revoke bound the exposure.
const crypto = require("crypto");
const { NotFoundError, ValidationError, ForbiddenError } = require("../errors");
const { ROLES, memberRole, assertMember } = require("../Users");

const DEFAULT_INVITE_DAYS = 7;
const MAX_INVITE_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

const hashInviteCode = (code) =>
  crypto.createHash("sha256").update(String(code)).digest("hex");

const generateInviteCode = () => crypto.randomBytes(32).toString("base64url");

// Generic on purpose: never reveal whether a code existed, which household
// it pointed at, or why it failed.
const invalidInvite = () =>
  new ValidationError("This invite link is invalid or has expired.");

const publicHousehold = (id, household, uid) => ({
  id,
  name: household.name,
  createdBy: household.createdBy,
  createdAt: household.createdAt,
  role: memberRole(household, uid),
  members: Object.entries(household.members || {}).map(([memberUid, m]) => ({
    uid: memberUid,
    role: m.role,
    joinedAt: m.joinedAt,
  })),
});

// deps: { db, now, nowMs, randomCode, bootstrapUser }
// - now() returns a timestamp stored as-is (Firestore Timestamp in prod).
// - nowMs() returns epoch millis for invite expiry checks.
// - bootstrapUser(identity) from the Users service, used so a brand-new
//   user redeeming an invite gets their user doc created in the same flow.
const createHouseholdService = ({ db, now, nowMs, randomCode, bootstrapUser }) => {
  if (!db) throw new Error("createHouseholdService requires a db");
  const stamp = typeof now === "function" ? now : () => new Date().toISOString();
  const millis = typeof nowMs === "function" ? nowMs : () => Date.now();
  const newCode = typeof randomCode === "function" ? randomCode : generateInviteCode;

  const householdRef = (id) => db.collection("households").doc(id);
  const userRef = (uid) => db.collection("users").doc(uid);
  const inviteRef = (codeHash) => db.collection("householdInvites").doc(codeHash);

  const getHouseholdOr404 = async (householdId, uid) => {
    if (!householdId || typeof householdId !== "string") {
      throw new NotFoundError("Household not found");
    }
    const snap = await householdRef(householdId).get();
    if (!snap.exists) throw new NotFoundError("Household not found");
    const household = snap.data();
    // Cross-household access is a 404, not 403 (§3.1).
    assertMember(household, uid);
    return household;
  };

  const assertOwner = (household, uid) => {
    if (memberRole(household, uid) !== ROLES.OWNER) {
      throw new ForbiddenError("Only the household owner can do that.");
    }
  };

  // Households the user belongs to, with member profiles resolved.
  const listMyHouseholds = async (uid) => {
    const userSnap = await userRef(uid).get();
    if (!userSnap.exists) return { households: [], defaultHouseholdId: null };
    const user = userSnap.data();
    const households = [];
    for (const householdId of user.householdIds || []) {
      const snap = await householdRef(householdId).get();
      if (!snap.exists) continue;
      const household = snap.data();
      if (!memberRole(household, uid)) continue;
      const view = publicHousehold(householdId, household, uid);
      for (const member of view.members) {
        const memberSnap = await userRef(member.uid).get();
        const profile = memberSnap.exists ? memberSnap.data() : {};
        member.displayName = profile.displayName || null;
        member.email = profile.email || null;
        member.photoURL = profile.photoURL || null;
      }
      households.push(view);
    }
    // Default household first.
    households.sort((a, b) =>
      a.id === user.defaultHouseholdId ? -1 : b.id === user.defaultHouseholdId ? 1 : 0
    );
    return { households, defaultHouseholdId: user.defaultHouseholdId || null };
  };

  const renameHousehold = async (uid, householdId, name) => {
    const trimmed = typeof name === "string" ? name.trim() : "";
    if (!trimmed || trimmed.length > 80) {
      throw new ValidationError("Household name must be 1-80 characters.");
    }
    const household = await getHouseholdOr404(householdId, uid);
    assertOwner(household, uid);
    await householdRef(householdId).set({ name: trimmed }, { merge: true });
    return publicHousehold(householdId, { ...household, name: trimmed }, uid);
  };

  // Create (or regenerate) the household's invite link. Owner-only.
  // Returns the plaintext code exactly once; only its hash is stored.
  const createInvite = async (uid, householdId, { expiresInDays } = {}) => {
    const household = await getHouseholdOr404(householdId, uid);
    assertOwner(household, uid);
    const days =
      Number.isFinite(expiresInDays) && expiresInDays > 0
        ? Math.min(Math.floor(expiresInDays), MAX_INVITE_DAYS)
        : DEFAULT_INVITE_DAYS;
    const code = newCode();
    const codeHash = hashInviteCode(code);
    const createdMs = millis();
    const invite = {
      householdId,
      createdBy: uid,
      createdAt: new Date(createdMs).toISOString(),
      expiresAt: new Date(createdMs + days * DAY_MS).toISOString(),
      revokedAt: null,
    };
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(householdRef(householdId));
      const current = snap.exists ? snap.data() : {};
      if (current.activeInviteHash && current.activeInviteHash !== codeHash) {
        tx.set(
          inviteRef(current.activeInviteHash),
          { revokedAt: new Date(createdMs).toISOString() },
          { merge: true }
        );
      }
      tx.set(inviteRef(codeHash), invite);
      tx.set(householdRef(householdId), { activeInviteHash: codeHash }, { merge: true });
    });
    return { code, expiresAt: invite.expiresAt, householdId };
  };

  // Active invite metadata for the owner (never the code — it is hashed).
  const getActiveInvite = async (uid, householdId) => {
    const household = await getHouseholdOr404(householdId, uid);
    assertOwner(household, uid);
    if (!household.activeInviteHash) return { invite: null };
    const snap = await inviteRef(household.activeInviteHash).get();
    if (!snap.exists) return { invite: null };
    const invite = snap.data();
    const active = !invite.revokedAt && Date.parse(invite.expiresAt) > millis();
    return {
      invite: active
        ? { createdAt: invite.createdAt, expiresAt: invite.expiresAt, createdBy: invite.createdBy }
        : null,
    };
  };

  const revokeInvite = async (uid, householdId) => {
    const household = await getHouseholdOr404(householdId, uid);
    assertOwner(household, uid);
    if (household.activeInviteHash) {
      await db.runTransaction(async (tx) => {
        tx.set(
          inviteRef(household.activeInviteHash),
          { revokedAt: new Date(millis()).toISOString() },
          { merge: true }
        );
        tx.set(householdRef(householdId), { activeInviteHash: null }, { merge: true });
      });
    }
    return { revoked: true };
  };

  // Redeem an invite code: join the household as editor. Idempotent for
  // existing members. A user who already bootstrapped a solo household
  // keeps it (least destructive); the joined household becomes their
  // default, since that is the shared rack they were invited to.
  const redeemInvite = async (identity, code) => {
    if (!identity || !identity.uid) throw new ValidationError("Sign-in required.");
    if (!code || typeof code !== "string" || code.length > 200) throw invalidInvite();
    // New users arriving via an invite link get their user doc first.
    if (bootstrapUser) await bootstrapUser(identity);
    const codeHash = hashInviteCode(code.trim());

    return db.runTransaction(async (tx) => {
      const inviteSnap = await tx.get(inviteRef(codeHash));
      if (!inviteSnap.exists) throw invalidInvite();
      const invite = inviteSnap.data();
      if (invite.revokedAt || Date.parse(invite.expiresAt) <= millis()) {
        throw invalidInvite();
      }
      const householdSnap = await tx.get(householdRef(invite.householdId));
      if (!householdSnap.exists) throw invalidInvite();
      const household = householdSnap.data();
      const userSnap = await tx.get(userRef(identity.uid));
      if (!userSnap.exists) throw invalidInvite();
      const user = userSnap.data();

      const existingRole = memberRole(household, identity.uid);
      if (existingRole) {
        return {
          household: publicHousehold(invite.householdId, household, identity.uid),
          role: existingRole,
          alreadyMember: true,
        };
      }

      const joinedAt = stamp();
      const members = {
        ...(household.members || {}),
        [identity.uid]: { role: ROLES.EDITOR, joinedAt },
      };
      // update() replaces the members map wholesale. set(..., {merge:true})
      // deep-merges nested maps in Firestore, so it can add a member but
      // can never remove one by omission (the remove-member bug).
      tx.update(householdRef(invite.householdId), { members });
      const householdIds = Array.from(
        new Set([...(user.householdIds || []), invite.householdId])
      );
      tx.update(userRef(identity.uid), {
        householdIds,
        defaultHouseholdId: invite.householdId,
      });
      return {
        household: publicHousehold(
          invite.householdId,
          { ...household, members },
          identity.uid
        ),
        role: ROLES.EDITOR,
        alreadyMember: false,
      };
    });
  };

  // Remove a member and detach their user doc in one transaction.
  // Firestore requires every transaction read before any write, so both
  // docs are read first and only then written (reading the user doc after
  // writing the household doc threw at runtime — the remove-member 500).
  const removeMembership = async (memberUid, householdId) => {
    await db.runTransaction(async (tx) => {
      const householdSnap = await tx.get(householdRef(householdId));
      const userSnap = await tx.get(userRef(memberUid));

      const members = { ...((householdSnap.data() || {}).members || {}) };
      delete members[memberUid];
      // update(), not set(..., {merge:true}): Firestore merge deep-merges
      // nested maps, so the omitted member key survived the merge and the
      // person stayed in household.members (and thus in the members list)
      // even though their user doc was detached. update replaces the
      // members field exactly.
      if (householdSnap.exists) {
        tx.update(householdRef(householdId), { members });
      }

      if (userSnap.exists) {
        const user = userSnap.data();
        const householdIds = (user.householdIds || []).filter(
          (id) => id !== householdId
        );
        const patch = { householdIds };
        if (user.defaultHouseholdId === householdId) {
          patch.defaultHouseholdId = householdIds[0] || null;
        }
        tx.update(userRef(memberUid), patch);
      }
    });
  };

  // Owner removes an editor. Owners cannot be removed (ownership transfer
  // is a later step); the owner cannot remove themselves here.
  const removeMember = async (uid, householdId, memberUid) => {
    const household = await getHouseholdOr404(householdId, uid);
    assertOwner(household, uid);
    const targetRole = memberRole(household, memberUid);
    if (!targetRole) throw new NotFoundError("Member not found");
    if (targetRole === ROLES.OWNER) {
      throw new ValidationError("The household owner cannot be removed.");
    }
    await removeMembership(memberUid, householdId);
    return { removed: memberUid };
  };

  // An editor leaves voluntarily. The owner leaving is blocked until
  // ownership transfer exists, so a household is never ownerless.
  const leaveHousehold = async (uid, householdId) => {
    const household = await getHouseholdOr404(householdId, uid);
    if (memberRole(household, uid) === ROLES.OWNER) {
      throw new ValidationError(
        "The owner cannot leave their household yet. Remove members or keep the household."
      );
    }
    await removeMembership(uid, householdId);
    return { left: householdId };
  };

  return {
    listMyHouseholds,
    renameHousehold,
    createInvite,
    getActiveInvite,
    revokeInvite,
    redeemInvite,
    removeMember,
    leaveHousehold,
  };
};

// --- Production wiring (lazy, no side effects on import) ---

let defaultService = null;
const getDefaultService = () => {
  if (!defaultService) {
    const { db, Timestamp } = require("../../../setup");
    const { bootstrapUser } = require("../Users");
    defaultService = createHouseholdService({
      db,
      now: () => Timestamp.now(),
      bootstrapUser,
    });
  }
  return defaultService;
};

const delegate = (method) => (...args) => getDefaultService()[method](...args);

module.exports = {
  DEFAULT_INVITE_DAYS,
  MAX_INVITE_DAYS,
  hashInviteCode,
  generateInviteCode,
  createHouseholdService,
  listMyHouseholds: delegate("listMyHouseholds"),
  renameHousehold: delegate("renameHousehold"),
  createInvite: delegate("createInvite"),
  getActiveInvite: delegate("getActiveInvite"),
  revokeInvite: delegate("revokeInvite"),
  redeemInvite: delegate("redeemInvite"),
  removeMember: delegate("removeMember"),
  leaveHousehold: delegate("leaveHousehold"),
};
