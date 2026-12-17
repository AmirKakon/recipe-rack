// Mocked tests for Phase 1 step 1.5 invites + member management
// (no production writes, no Firebase).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createUserService, ROLES } = require("../Routes/Services/Users");
const {
  createHouseholdService,
  hashInviteCode,
} = require("../Routes/Services/Households");
const {
  NotFoundError,
  ForbiddenError,
  ValidationError,
} = require("../Routes/Services/errors");


// Real Firestore set(..., {merge:true}) deep-merges nested maps: omitting a
// key from a nested map does NOT delete it. The fake must mirror that or
// removal-by-omission bugs pass tests and fail in production.
const deepMerge = (target, source) => {
  const out = { ...target };
  for (const [k, v] of Object.entries(source)) {
    out[k] =
      v && typeof v === "object" && !Array.isArray(v) &&
      out[k] && typeof out[k] === "object" && !Array.isArray(out[k])
        ? deepMerge(out[k], v)
        : structuredClone(v);
  }
  return out;
};

// Minimal in-memory Firestore stand-in with doc get + transactions.
const fakeDb = () => {
  const store = new Map();
  let counter = 0;
  const docRef = (collection, id) => ({
    id: id || `auto-${++counter}`,
    collection,
    get path() {
      return `${collection}/${this.id}`;
    },
    async get() { return {
      id: this.id,
      exists: store.has(this.path),
      data: () => structuredClone(store.get(this.path)),
    }; },
    async update(data) {
      if (!store.has(this.path)) throw new Error(`No document to update: ${this.path}`);
      store.set(this.path, { ...store.get(this.path), ...structuredClone(data) });
    },
    async set(data, options) {
      if (options && options.merge && store.has(this.path)) {
        store.set(this.path, deepMerge(store.get(this.path), data));
      } else {
        store.set(this.path, structuredClone(data));
      }
    },
  });
  const db = {
    store,
    collection: (name) => ({ doc: (id) => docRef(name, id) }),
    runTransaction: async (fn) => {
      // Mirror real Firestore: all transaction reads must happen before
      // any writes, otherwise the SDK throws at runtime.
      let wrote = false;
      const tx = {
        get: async (ref) => {
          if (wrote) {
            throw new Error(
              "Firestore transactions require all reads to be executed before all writes."
            );
          }
          return {
            id: ref.id,
            exists: store.has(ref.path),
            data: () => structuredClone(store.get(ref.path)),
          };
        },
        update: (ref, data) => {
          wrote = true;
          if (!store.has(ref.path)) throw new Error(`No document to update: ${ref.path}`);
          store.set(ref.path, { ...store.get(ref.path), ...structuredClone(data) });
        },
        set: (ref, data, options) => {
          wrote = true;
          if (options && options.merge && store.has(ref.path)) {
            store.set(ref.path, deepMerge(store.get(ref.path), data));
          } else {
            store.set(ref.path, structuredClone(data));
          }
        },
      };
      return fn(tx);
    },
  };
  return db;
};

const NOW = Date.parse("2026-12-17T00:00:00.000Z");

const setup = async () => {
  const db = fakeDb();
  let clock = NOW;
  let codeCounter = 0;
  const users = createUserService({ db, now: () => "2026-12-17T00:00:00.000Z" });
  const households = createHouseholdService({
    db,
    now: () => "2026-12-17T00:00:00.000Z",
    nowMs: () => clock,
    randomCode: () => `test-code-${++codeCounter}-0123456789abcdef`,
    bootstrapUser: users.bootstrapUser,
  });
  const amir = { uid: "uid-amir", email: "amir@example.com", name: "Amir Kakon" };
  const wife = { uid: "uid-wife", email: "wife@example.com", name: "Wife Kakon" };
  const stranger = { uid: "uid-stranger", email: "s@example.com", name: "Stranger" };
  const boot = await users.bootstrapUser(amir);
  return {
    db,
    users,
    households,
    amir,
    wife,
    stranger,
    householdId: boot.household.id,
    advanceDays: (d) => {
      clock += d * 24 * 60 * 60 * 1000;
    },
  };
};

test("owner creates invite; only the hash is stored, code shown once", async () => {
  const { db, households, amir, householdId } = await setup();
  const { code, expiresAt } = await households.createInvite(amir.uid, householdId);
  assert.ok(code.length >= 20);
  assert.equal(expiresAt, "2026-12-24T00:00:00.000Z"); // default 7 days
  const stored = db.store.get(`householdInvites/${hashInviteCode(code)}`);
  assert.ok(stored, "invite stored under its hash");
  assert.equal(JSON.stringify([...db.store.values()]).includes(code), false);
  const { invite } = await households.getActiveInvite(amir.uid, householdId);
  assert.equal(invite.expiresAt, expiresAt);
  assert.equal(invite.code, undefined, "metadata never includes the code");
});

test("redeem joins as editor, keeps solo household, sets default", async () => {
  const { db, users, households, amir, wife, householdId } = await setup();
  await users.bootstrapUser(wife); // wife already has a solo household
  const { code } = await households.createInvite(amir.uid, householdId);
  const result = await households.redeemInvite(wife, code);
  assert.equal(result.alreadyMember, false);
  assert.equal(result.role, ROLES.EDITOR);
  assert.equal(result.household.id, householdId);
  const wifeDoc = db.store.get(`users/${wife.uid}`);
  assert.equal(wifeDoc.householdIds.length, 2, "solo household kept");
  assert.equal(wifeDoc.defaultHouseholdId, householdId);
});

test("brand-new user redeeming an invite is bootstrapped then joined", async () => {
  const { db, households, amir, wife, householdId } = await setup();
  const { code } = await households.createInvite(amir.uid, householdId);
  const result = await households.redeemInvite(wife, code);
  assert.equal(result.role, ROLES.EDITOR);
  assert.ok(db.store.has(`users/${wife.uid}`), "user doc created by bootstrap");
});

test("redeem is idempotent for existing members", async () => {
  const { households, amir, wife, householdId } = await setup();
  const { code } = await households.createInvite(amir.uid, householdId);
  await households.redeemInvite(wife, code);
  const again = await households.redeemInvite(wife, code);
  assert.equal(again.alreadyMember, true);
  const ownerAgain = await households.redeemInvite(amir, code);
  assert.equal(ownerAgain.alreadyMember, true);
  assert.equal(ownerAgain.role, ROLES.OWNER);
});

test("invalid, revoked, expired, and regenerated-away codes are rejected generically", async () => {
  const { households, amir, wife, householdId, advanceDays } = await setup();
  await assert.rejects(() => households.redeemInvite(wife, "nope"), ValidationError);

  const first = await households.createInvite(amir.uid, householdId);
  const second = await households.createInvite(amir.uid, householdId); // regenerate
  await assert.rejects(() => households.redeemInvite(wife, first.code), /invalid or has expired/);

  await households.revokeInvite(amir.uid, householdId);
  await assert.rejects(() => households.redeemInvite(wife, second.code), /invalid or has expired/);

  const third = await households.createInvite(amir.uid, householdId);
  advanceDays(8);
  await assert.rejects(() => households.redeemInvite(wife, third.code), /invalid or has expired/);
  const { invite } = await households.getActiveInvite(amir.uid, householdId);
  assert.equal(invite, null, "expired invite reports as none");
});

test("only the owner manages invites, rename, and members", async () => {
  const { households, amir, wife, householdId } = await setup();
  const { code } = await households.createInvite(amir.uid, householdId);
  await households.redeemInvite(wife, code);
  await assert.rejects(() => households.createInvite(wife.uid, householdId), ForbiddenError);
  await assert.rejects(() => households.revokeInvite(wife.uid, householdId), ForbiddenError);
  await assert.rejects(() => households.getActiveInvite(wife.uid, householdId), ForbiddenError);
  await assert.rejects(
    () => households.renameHousehold(wife.uid, householdId, "Nope"),
    ForbiddenError
  );
  await assert.rejects(
    () => households.removeMember(wife.uid, householdId, amir.uid),
    ForbiddenError
  );
});

test("cross-household access is 404, not 403", async () => {
  const { users, households, stranger, householdId } = await setup();
  await users.bootstrapUser(stranger);
  await assert.rejects(() => households.createInvite(stranger.uid, householdId), NotFoundError);
  await assert.rejects(
    () => households.renameHousehold(stranger.uid, householdId, "Nope"),
    NotFoundError
  );
  await assert.rejects(() => households.leaveHousehold(stranger.uid, householdId), NotFoundError);
  await assert.rejects(
    () => households.createInvite(stranger.uid, "does-not-exist"),
    NotFoundError
  );
});

test("rename works for owner and validates input", async () => {
  const { households, amir, householdId } = await setup();
  const renamed = await households.renameHousehold(amir.uid, householdId, "  Kakon family ");
  assert.equal(renamed.name, "Kakon family");
  await assert.rejects(() => households.renameHousehold(amir.uid, householdId, "  "), ValidationError);
  await assert.rejects(
    () => households.renameHousehold(amir.uid, householdId, "x".repeat(81)),
    ValidationError
  );
});

test("listMyHouseholds resolves member profiles, default first", async () => {
  const { households, amir, wife, householdId } = await setup();
  const { code } = await households.createInvite(amir.uid, householdId);
  await households.redeemInvite(wife, code);
  const { households: mine, defaultHouseholdId } = await households.listMyHouseholds(wife.uid);
  assert.equal(defaultHouseholdId, householdId);
  assert.equal(mine[0].id, householdId);
  assert.equal(mine[0].role, ROLES.EDITOR);
  const amirMember = mine[0].members.find((m) => m.uid === amir.uid);
  assert.equal(amirMember.displayName, "Amir Kakon");
  assert.equal(amirMember.role, ROLES.OWNER);
});

test("owner removes editor; editor can leave; owner cannot leave or be removed", async () => {
  const { db, households, amir, wife, householdId } = await setup();
  const { code } = await households.createInvite(amir.uid, householdId);
  await households.redeemInvite(wife, code);

  await assert.rejects(
    () => households.removeMember(amir.uid, householdId, amir.uid),
    ValidationError
  );
  await assert.rejects(() => households.leaveHousehold(amir.uid, householdId), ValidationError);

  await households.removeMember(amir.uid, householdId, wife.uid);
  assert.equal(db.store.get(`households/${householdId}`).members[wife.uid], undefined);
  assert.equal(db.store.get(`users/${wife.uid}`).householdIds.includes(householdId), false);
  assert.notEqual(db.store.get(`users/${wife.uid}`).defaultHouseholdId, householdId);

  // Rejoin, then leave voluntarily.
  await households.redeemInvite(wife, code);
  await households.leaveHousehold(wife.uid, householdId);
  assert.equal(db.store.get(`households/${householdId}`).members[wife.uid], undefined);
});

test("regression: removed member disappears from owner's members list", async () => {
  // Firestore set(..., {merge:true}) deep-merges nested maps, so writing a
  // members map without the removed uid did not delete them from
  // household.members — the UI toasted "removed" but the person was still
  // listed after refresh, while their user doc was already detached.
  const { db, households, amir, wife, householdId } = await setup();
  const { code } = await households.createInvite(amir.uid, householdId);
  await households.redeemInvite(wife, code);
  await households.removeMember(amir.uid, householdId, wife.uid);
  const { households: mine } = await households.listMyHouseholds(amir.uid);
  const view = mine.find((h) => h.id === householdId);
  assert.equal(view.members.some((m) => m.uid === wife.uid), false);
  assert.equal(db.store.get(`users/${wife.uid}`).householdIds.includes(householdId), false);
  // Removing again (e.g. cleaning up a pre-fix half-removal) is a clean 404
  // once actually gone; a half-removed member still in the map can simply
  // be removed again after this fix deploys.
  await assert.rejects(
    () => households.removeMember(amir.uid, householdId, wife.uid),
    NotFoundError
  );
});
