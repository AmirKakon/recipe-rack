// Mocked tests for Phase 1 step 1.2 (no production writes, no Firebase).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  ROLES,
  memberRole,
  isMember,
  canManageHousehold,
  assertMember,
  defaultHouseholdName,
  createUserService,
  verifyBearerToken,
} = require("../Routes/Services/Users");
const { NotFoundError, ValidationError } = require("../Routes/Services/errors");

// Minimal in-memory Firestore stand-in: collection().doc([id]), tx.get/set.
const fakeDb = () => {
  const store = new Map(); // "collection/id" -> data
  let counter = 0;
  const docRef = (collection, id) => ({
    id: id || `auto-${++counter}`,
    collection,
    get path() {
      return `${collection}/${this.id}`;
    },
  });
  const db = {
    store,
    collection: (name) => ({ doc: (id) => docRef(name, id) }),
    runTransaction: async (fn) => {
      // Mirror real Firestore: reads must precede writes in a transaction.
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
        set: (ref, data, options) => {
          wrote = true;
          if (options && options.merge && store.has(ref.path)) {
            store.set(ref.path, { ...store.get(ref.path), ...structuredClone(data) });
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

const service = (db) => createUserService({ db, now: () => "2026-12-17T00:00:00.000Z" });

test("bootstrap creates user + solo household on first sign-in", async () => {
  const db = fakeDb();
  const result = await service(db).bootstrapUser({
    uid: "uid-amir",
    email: "amir@example.com",
    name: "Amir Kakon",
    picture: "https://example.com/p.jpg",
  });
  assert.equal(result.created, true);
  assert.equal(result.user.uid, "uid-amir");
  assert.equal(result.user.displayName, "Amir Kakon");
  assert.equal(result.household.name, "Amir's household");
  assert.equal(result.household.createdBy, "uid-amir");
  assert.equal(result.household.members["uid-amir"].role, ROLES.OWNER);
  assert.deepEqual(result.user.householdIds, [result.household.id]);
  assert.equal(result.user.defaultHouseholdId, result.household.id);
  assert.equal(db.store.size, 2);
});

test("bootstrap is idempotent and refreshes profile fields", async () => {
  const db = fakeDb();
  const svc = service(db);
  const first = await svc.bootstrapUser({ uid: "u1", name: "Amir", email: "a@x.com" });
  const second = await svc.bootstrapUser({ uid: "u1", name: "Amir K", email: "a@x.com" });
  assert.equal(second.created, false);
  assert.equal(second.household.id, first.household.id);
  assert.equal(second.user.displayName, "Amir K");
  assert.equal(db.store.size, 2, "no duplicate user/household docs");
});

test("bootstrap without a uid is rejected", async () => {
  const svc = service(fakeDb());
  await assert.rejects(() => svc.bootstrapUser({}), ValidationError);
  await assert.rejects(() => svc.bootstrapUser(null), ValidationError);
});

test("membership helpers", () => {
  const household = {
    members: {
      owner1: { role: "owner", joinedAt: "t" },
      editor1: { role: "editor", joinedAt: "t" },
    },
  };
  assert.equal(memberRole(household, "owner1"), "owner");
  assert.equal(memberRole(household, "stranger"), null);
  assert.equal(memberRole(null, "owner1"), null);
  assert.equal(isMember(household, "editor1"), true);
  assert.equal(isMember(household, "stranger"), false);
  assert.equal(canManageHousehold(household, "owner1"), true);
  assert.equal(canManageHousehold(household, "editor1"), false);
  assert.equal(assertMember(household, "editor1"), "editor");
  assert.throws(() => assertMember(household, "stranger"), NotFoundError);
});

test("default household name", () => {
  assert.equal(defaultHouseholdName("Amir Kakon"), "Amir's household");
  assert.equal(defaultHouseholdName(""), "My household");
  assert.equal(defaultHouseholdName(null), "My household");
});

test("verifyBearerToken parses and validates", async () => {
  const verify = async (token) => {
    if (token !== "good") throw new Error("bad token");
    return {
      uid: "u1", email: "a@x.com", name: "Amir", picture: null,
      firebase: { sign_in_provider: "google.com" },
    };
  };
  assert.deepEqual(await verifyBearerToken("Bearer good", verify), {
    uid: "u1",
    email: "a@x.com",
    name: "Amir",
    picture: null,
    provider: "google.com",
  });
  await assert.rejects(() => verifyBearerToken(undefined, verify), ValidationError);
  await assert.rejects(() => verifyBearerToken("Basic good", verify), ValidationError);
  await assert.rejects(() => verifyBearerToken("Bearer bad", verify), ValidationError);
});
