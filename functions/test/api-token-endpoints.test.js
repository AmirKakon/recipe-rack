// Mocked endpoint tests for Phase 2 step 2.2 token management
// (no production writes, no Firebase). Covers the ID-token-only
// security requirement: a PAT must never mint/list/revoke tokens.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createApiTokenService } = require("../Routes/Services/ApiTokens");
const { createApiTokenHandlers } = require("../Routes/Controllers/ApiTokens/handlers");
const { ValidationError } = require("../Routes/Services/errors");

// Minimal in-memory Firestore stand-in (same surface as
// api-tokens.test.js): doc get/set/update + where ==/limit queries.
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

// Stand-in for Firebase verifyIdToken via UserService.verifyBearerToken:
// accepts only `Bearer id-token-<uid>`; a PAT (rr_pat_…) or anything
// else is rejected exactly as verifyIdToken would reject it.
const fakeVerifyBearerToken = async (header) => {
  const match = typeof header === "string" && header.match(/^Bearer id-token-(\S+)$/);
  if (!match) throw new ValidationError("Invalid or expired ID token");
  return { uid: match[1], email: null, name: null, picture: null, provider: "google.com" };
};

const setup = () => {
  const db = fakeDb();
  let counter = 0;
  const tokenService = createApiTokenService({
    db,
    nowMs: () => Date.parse("2026-12-20T00:00:00.000Z"),
    randomToken: () => `rr_pat_test-token-${++counter}`,
  });
  const handlers = createApiTokenHandlers({
    verifyBearerToken: fakeVerifyBearerToken,
    tokenService,
    logger: { error: () => {}, info: () => {}, warn: () => {} },
  });
  return { db, handlers };
};

const mockRes = () => {
  const res = {
    statusCode: null,
    body: null,
    headers: {},
    set(name, value) {
      this.headers[name] = value;
      return this;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    send(body) {
      this.body = body;
      return this;
    },
  };
  return res;
};

const call = async (handler, req) => {
  const res = mockRes();
  await handler({ headers: {}, params: {}, body: {}, ...req }, res);
  return res;
};

const asUser = (uid) => ({ headers: { authorization: `Bearer id-token-${uid}` } });

test("anonymous requests are 401 on all token endpoints", async () => {
  const { handlers } = setup();
  for (const handler of [handlers.create, handlers.list, handlers.revoke]) {
    const res = await call(handler, {});
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.status, "Failed");
  }
});

test("a PAT bearer is rejected even if middleware attached req.user (2.3 guard)", async () => {
  const { handlers } = setup();
  // Mint a real token first so the PAT is genuine, not just malformed.
  const minted = await call(handlers.create, {
    ...asUser("alice"),
    body: { name: "Claude", scopes: ["read"] },
  });
  assert.equal(minted.statusCode, 200);
  const pat = minted.body.data.token;

  // Simulate step 2.3: auth middleware resolves the PAT and sets
  // req.user. Token management must still refuse — ID token only.
  for (const handler of [handlers.create, handlers.list, handlers.revoke]) {
    const res = await call(handler, {
      headers: { authorization: `Bearer ${pat}` },
      user: { uid: "alice" },
      body: { name: "Escalation", scopes: ["write"] },
      params: { id: minted.body.data.id },
    });
    assert.equal(res.statusCode, 401);
  }
});

test("mint returns plaintext once; list never shows plaintext or hash", async () => {
  const { handlers } = setup();
  const minted = await call(handlers.create, {
    ...asUser("alice"),
    body: { name: "Claude", scopes: ["read", "write"], expiresInDays: 90 },
  });
  assert.equal(minted.statusCode, 200);
  assert.match(minted.body.data.token, /^rr_pat_/);
  assert.equal(minted.body.data.name, "Claude");
  assert.deepEqual(minted.body.data.scopes, ["read", "write"]);
  assert.equal(minted.headers["Cache-Control"], "no-store");

  const listed = await call(handlers.list, asUser("alice"));
  assert.equal(listed.statusCode, 200);
  assert.equal(listed.body.data.tokens.length, 1);
  const [token] = listed.body.data.tokens;
  assert.equal(token.id, minted.body.data.id);
  assert.equal("token" in token, false);
  assert.equal("tokenHash" in token, false);
  assert.equal(JSON.stringify(listed.body).includes(minted.body.data.token), false);
});

test("validation errors are 400 (empty name, unknown scope, bad expiry)", async () => {
  const { handlers } = setup();
  const badBodies = [
    { name: "  ", scopes: ["read"] },
    { name: "x", scopes: ["admin"] },
    { name: "x", scopes: [] },
    { name: "x", scopes: ["read"], expiresInDays: -5 },
    { name: "x", scopes: ["read"], expiresInDays: "soon" },
  ];
  for (const body of badBodies) {
    const res = await call(handlers.create, { ...asUser("alice"), body });
    assert.equal(res.statusCode, 400, JSON.stringify(body));
  }
});

test("users manage only their own tokens (list isolation, revoke 404)", async () => {
  const { handlers } = setup();
  const minted = await call(handlers.create, {
    ...asUser("alice"),
    body: { name: "Alice token", scopes: ["read"] },
  });
  const tokenId = minted.body.data.id;

  const bobList = await call(handlers.list, asUser("bob"));
  assert.equal(bobList.body.data.tokens.length, 0);

  const bobRevoke = await call(handlers.revoke, {
    ...asUser("bob"),
    params: { id: tokenId },
  });
  assert.equal(bobRevoke.statusCode, 404);

  const aliceRevoke = await call(handlers.revoke, {
    ...asUser("alice"),
    params: { id: tokenId },
  });
  assert.equal(aliceRevoke.statusCode, 200);
  assert.equal(aliceRevoke.body.data.revoked, true);

  const aliceList = await call(handlers.list, asUser("alice"));
  assert.ok(aliceList.body.data.tokens[0].revokedAt, "revoked status visible in list");
});

test("expiry: omitted defaults to ~1 year, null means no expiry", async () => {
  const { handlers } = setup();
  const withDefault = await call(handlers.create, {
    ...asUser("alice"),
    body: { name: "Default", scopes: ["read"] },
  });
  assert.equal(withDefault.body.data.expiresAt, "2027-12-20T00:00:00.000Z");

  const noExpiry = await call(handlers.create, {
    ...asUser("alice"),
    body: { name: "Forever", scopes: ["read"], expiresInDays: null },
  });
  assert.equal(noExpiry.body.data.expiresAt, null);
});
