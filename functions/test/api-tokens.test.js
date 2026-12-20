// Mocked tests for Phase 2 step 2.1 MCP personal access tokens
// (no production writes, no Firebase, no endpoint accepts tokens yet).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  createApiTokenService,
  generateToken,
  hashToken,
  validateScopes,
  hasScope,
  SCOPES,
} = require("../Routes/Services/ApiTokens");
const { NotFoundError, ValidationError } = require("../Routes/Services/errors");

// Minimal in-memory Firestore stand-in: doc get/set/update plus
// where(field, "==", value) queries with limit, mirroring the surface
// the ApiTokens service uses.
const fakeDb = () => {
  const store = new Map();
  let counter = 0;
  const docRef = (collection, id) => ({
    id: id || `auto-${++counter}`,
    collection,
    get path() {
      return `${collection}/${this.id}`;
    },
    async get() {
      return {
        id: this.id,
        exists: store.has(this.path),
        data: () => structuredClone(store.get(this.path)),
      };
    },
    async set(data) {
      store.set(this.path, structuredClone(data));
    },
    async update(data) {
      if (!store.has(this.path)) throw new Error(`No document to update: ${this.path}`);
      store.set(this.path, { ...store.get(this.path), ...structuredClone(data) });
    },
  });
  const query = (collection, filters, limitCount) => ({
    where: (field, op, value) => {
      assert.equal(op, "==", "fake only supports == queries");
      return query(collection, [...filters, [field, value]], limitCount);
    },
    limit: (n) => query(collection, filters, n),
    async get() {
      const docs = [];
      for (const [path, data] of store.entries()) {
        if (!path.startsWith(`${collection}/`)) continue;
        if (!filters.every(([field, value]) => data[field] === value)) continue;
        docs.push({
          id: path.slice(collection.length + 1),
          exists: true,
          data: () => structuredClone(data),
        });
        if (limitCount && docs.length >= limitCount) break;
      }
      return { docs, empty: docs.length === 0, size: docs.length };
    },
  });
  return {
    store,
    collection: (name) => ({
      doc: (id) => docRef(name, id),
      where: (field, op, value) => query(name, [], null).where(field, op, value),
    }),
  };
};

const NOW = Date.parse("2026-12-20T00:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

const setup = () => {
  const db = fakeDb();
  let clock = NOW;
  let tokenCounter = 0;
  const tokens = createApiTokenService({
    db,
    nowMs: () => clock,
    // Deterministic stand-in with the real format: rr_pat_ + 43
    // base64url chars (32 random bytes). Padded counter keeps each
    // minted token distinct.
    randomToken: () =>
      `rr_pat_${String(++tokenCounter).padStart(43, "0")}`,
  });
  return {
    db,
    tokens,
    advanceDays: (d) => {
      clock += d * DAY_MS;
    },
    advanceMs: (ms) => {
      clock += ms;
    },
  };
};

test("generated tokens are rr_pat_ plus 32 random bytes, unique per mint", () => {
  const a = generateToken();
  const b = generateToken();
  assert.match(a, /^rr_pat_[A-Za-z0-9_-]{43}$/);
  assert.notEqual(a, b);
});

test("mint returns plaintext once and stores only its SHA-256 hash", async () => {
  const { db, tokens } = setup();
  const minted = await tokens.mintToken("uid-amir", {
    name: "  Muse  ",
    scopes: ["read", "write"],
  });
  assert.match(minted.token, /^rr_pat_/);
  assert.equal(minted.name, "Muse", "name is trimmed");
  assert.deepEqual(minted.scopes, ["read", "write"]);
  assert.equal(minted.createdAt, "2026-12-20T00:00:00.000Z");
  assert.equal(minted.expiresAt, "2027-12-20T00:00:00.000Z", "default expiry is 1 year");
  assert.equal(minted.lastUsedAt, null);
  assert.equal(minted.revokedAt, null);

  const stored = db.store.get(`apiTokens/${minted.id}`);
  assert.ok(stored, "token doc stored under a random id");
  assert.equal(stored.uid, "uid-amir");
  assert.equal(stored.tokenHash, hashToken(minted.token));
  assert.match(stored.tokenHash, /^[0-9a-f]{64}$/);
  // Plaintext appears nowhere in storage.
  assert.equal(JSON.stringify([...db.store.values()]).includes(minted.token), false);
  assert.equal(JSON.stringify([...db.store.keys()]).includes(minted.token), false);
});

test("mint validates uid, name, scopes, and expiry", async () => {
  const { tokens } = setup();
  await assert.rejects(() => tokens.mintToken("", { name: "x", scopes: ["read"] }), ValidationError);
  await assert.rejects(() => tokens.mintToken("uid", { name: "  ", scopes: ["read"] }), ValidationError);
  await assert.rejects(
    () => tokens.mintToken("uid", { name: "x".repeat(81), scopes: ["read"] }),
    ValidationError
  );
  await assert.rejects(() => tokens.mintToken("uid", { name: "x" }), ValidationError);
  await assert.rejects(() => tokens.mintToken("uid", { name: "x", scopes: [] }), ValidationError);
  await assert.rejects(
    () => tokens.mintToken("uid", { name: "x", scopes: ["admin"] }),
    /Unknown token scope/
  );
  await assert.rejects(
    () => tokens.mintToken("uid", { name: "x", scopes: "read" }),
    ValidationError
  );
  await assert.rejects(
    () => tokens.mintToken("uid", { name: "x", scopes: ["read"], expiresInDays: 0 }),
    ValidationError
  );
  await assert.rejects(
    () => tokens.mintToken("uid", { name: "x", scopes: ["read"], expiresInDays: -5 }),
    ValidationError
  );
});

test("scopes are de-duplicated into canonical order; write implies read", async () => {
  assert.deepEqual(validateScopes(["write", "read", "write"]), ["read", "write"]);
  assert.deepEqual(validateScopes(["write"]), ["write"]);
  assert.equal(hasScope(["read"], SCOPES.READ), true);
  assert.equal(hasScope(["read"], SCOPES.WRITE), false);
  assert.equal(hasScope(["write"], SCOPES.READ), true);
  assert.equal(hasScope(["write"], SCOPES.WRITE), true);
  assert.equal(hasScope([], SCOPES.READ), false);
  assert.equal(hasScope(null, SCOPES.READ), false);

  const { tokens } = setup();
  const minted = await tokens.mintToken("uid", { name: "x", scopes: ["write", "write"] });
  assert.deepEqual(minted.scopes, ["write"], "stored as given, no implicit read added");
});

test("expiry options: explicit days, cap, and no-expiry", async () => {
  const { tokens } = setup();
  const short = await tokens.mintToken("uid", { name: "a", scopes: ["read"], expiresInDays: 30 });
  assert.equal(short.expiresAt, "2027-01-19T00:00:00.000Z");
  const capped = await tokens.mintToken("uid", {
    name: "b",
    scopes: ["read"],
    expiresInDays: 3650,
  });
  assert.equal(capped.expiresAt, "2027-12-20T00:00:00.000Z", "capped at 365 days");
  const forever = await tokens.mintToken("uid", {
    name: "c",
    scopes: ["read"],
    expiresInDays: null,
  });
  assert.equal(forever.expiresAt, null);
});

test("resolve returns uid + scopes and stamps lastUsedAt", async () => {
  const { db, tokens, advanceDays } = setup();
  const minted = await tokens.mintToken("uid-amir", { name: "Muse", scopes: ["read"] });
  advanceDays(2);
  const resolved = await tokens.resolveToken(minted.token);
  assert.deepEqual(resolved, { uid: "uid-amir", scopes: ["read"], tokenId: minted.id });
  assert.equal(db.store.get(`apiTokens/${minted.id}`).lastUsedAt, "2026-12-22T00:00:00.000Z");
});

test("unknown, malformed, expired, and revoked tokens are rejected generically", async () => {
  const { tokens, advanceDays } = setup();
  const minted = await tokens.mintToken("uid", { name: "x", scopes: ["read"], expiresInDays: 7 });

  const rejections = [
    () => tokens.resolveToken("rr_pat_doesnotexistdoesnotexistdoesnotexist123"),
    () => tokens.resolveToken("not-a-token"),
    () => tokens.resolveToken(""),
    () => tokens.resolveToken(null),
    () => tokens.resolveToken(undefined),
    () => tokens.resolveToken(42),
    () => tokens.resolveToken(`rr_pat_${"a".repeat(500)}`),
  ];
  for (const attempt of rejections) {
    await assert.rejects(attempt, /Invalid or expired API token\./);
  }

  advanceDays(8);
  await assert.rejects(() => tokens.resolveToken(minted.token), /Invalid or expired API token\./);

  const fresh = await tokens.mintToken("uid", { name: "y", scopes: ["write"] });
  await tokens.revokeToken("uid", fresh.id);
  await assert.rejects(() => tokens.resolveToken(fresh.token), /Invalid or expired API token\./);
});

test("no-expiry token still resolves far in the future", async () => {
  const { tokens, advanceDays } = setup();
  const minted = await tokens.mintToken("uid", {
    name: "x",
    scopes: ["read"],
    expiresInDays: null,
  });
  advanceDays(3650);
  const resolved = await tokens.resolveToken(minted.token);
  assert.equal(resolved.uid, "uid");
});

test("list shows only the user's tokens, newest first, without plaintext or hash", async () => {
  const { tokens, advanceMs } = setup();
  const first = await tokens.mintToken("uid-amir", { name: "first", scopes: ["read"] });
  advanceMs(1000);
  const second = await tokens.mintToken("uid-amir", { name: "second", scopes: ["write"] });
  await tokens.mintToken("uid-wife", { name: "hers", scopes: ["read"] });
  await tokens.revokeToken("uid-amir", first.id);

  const { tokens: mine } = await tokens.listTokens("uid-amir");
  assert.deepEqual(mine.map((t) => t.name), ["second", "first"]);
  assert.equal(mine[1].revokedAt !== null, true, "revoked tokens stay listed with status");
  const serialized = JSON.stringify(mine);
  assert.equal(serialized.includes(first.token), false);
  assert.equal(serialized.includes(second.token), false);
  assert.equal(serialized.includes(hashToken(first.token)), false, "hash never exposed");
  assert.equal(serialized.includes("tokenHash"), false);
  assert.deepEqual(Object.keys(mine[0]).sort(), [
    "createdAt",
    "expiresAt",
    "id",
    "lastUsedAt",
    "name",
    "revokedAt",
    "scopes",
  ]);

  const { tokens: none } = await tokens.listTokens("uid-nobody");
  assert.deepEqual(none, []);
});

test("revoke is owner-only (404 for others), idempotent, and immediate", async () => {
  const { db, tokens } = setup();
  const minted = await tokens.mintToken("uid-amir", { name: "x", scopes: ["read"] });

  await assert.rejects(() => tokens.revokeToken("uid-wife", minted.id), NotFoundError);
  await assert.rejects(() => tokens.revokeToken("uid-amir", "does-not-exist"), NotFoundError);
  await assert.rejects(() => tokens.revokeToken("uid-amir", ""), NotFoundError);
  // Failed revoke attempts did not touch the token.
  assert.equal((await tokens.resolveToken(minted.token)).uid, "uid-amir");

  const result = await tokens.revokeToken("uid-amir", minted.id);
  assert.deepEqual(result, { revoked: true, alreadyRevoked: false });
  const revokedAt = db.store.get(`apiTokens/${minted.id}`).revokedAt;
  assert.equal(revokedAt, "2026-12-20T00:00:00.000Z");
  await assert.rejects(() => tokens.resolveToken(minted.token), ValidationError);

  const again = await tokens.revokeToken("uid-amir", minted.id);
  assert.deepEqual(again, { revoked: true, alreadyRevoked: true });
  assert.equal(
    db.store.get(`apiTokens/${minted.id}`).revokedAt,
    revokedAt,
    "original revokedAt kept"
  );
});

test("resolve succeeds even if the lastUsedAt write fails", async () => {
  const { db, tokens } = setup();
  const minted = await tokens.mintToken("uid", { name: "x", scopes: ["read"] });
  const originalCollection = db.collection;
  db.collection = (name) => {
    const collection = originalCollection(name);
    return {
      ...collection,
      doc: (id) => ({
        ...collection.doc(id),
        update: async () => {
          throw new Error("firestore unavailable");
        },
      }),
    };
  };
  const resolved = await tokens.resolveToken(minted.token);
  assert.equal(resolved.uid, "uid");
});

test("plaintext token never appears in logs or error messages", async () => {
  const { tokens } = setup();
  const logged = [];
  const originalLog = console.log;
  const originalError = console.error;
  const originalWarn = console.warn;
  console.log = (...args) => logged.push(args.join(" "));
  console.error = (...args) => logged.push(args.join(" "));
  console.warn = (...args) => logged.push(args.join(" "));
  let minted;
  try {
    minted = await tokens.mintToken("uid", { name: "x", scopes: ["read"] });
    await tokens.resolveToken(minted.token);
    await tokens.listTokens("uid");
    await tokens.revokeToken("uid", minted.id);
    const error = await tokens.resolveToken(minted.token).catch((e) => e);
    assert.equal(error.message.includes(minted.token), false);
  } finally {
    console.log = originalLog;
    console.error = originalError;
    console.warn = originalWarn;
  }
  assert.equal(logged.join("\n").includes(minted.token), false);
});
