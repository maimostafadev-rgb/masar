const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');
const { ObjectId } = require('mongodb');
const {
  authenticate,
  requireRole,
  signJwt,
  verifyJwt,
} = require('../src/middleware/auth');
const {
  createAdminAccount,
  createLinkedAccount,
  login,
  provisionFirstAdmin,
  revokeToken,
} = require('../src/services/authService');
const {
  canAccessOrder,
  createTrackingToken,
  getOrderByTrackingToken,
  hashTrackingToken,
} = require('../src/services/orderService');

const SECRET = 'unit-test-only-secret-with-at-least-32-bytes';

// In-memory collections keep authentication tests independent of MongoDB.
function fakeDatabase(documents) {
  return {
    collection(name) {
      return {
        async findOne(query, options = {}) {
          let found;
          if (query.$or) {
            found = documents[name]?.find((document) =>
              query.$or.some((condition) => matches(document, condition))
            );
          } else {
            found = documents[name]?.find((document) => matches(document, query));
          }
          if (!found) return null;
          if (options.projection) {
            const included = Object.keys(options.projection)
              .filter((key) => options.projection[key] === 1);
            if (included.length) {
              return Object.fromEntries(included
                .filter((key) => found[key] !== undefined)
                .map((key) => [key, found[key]]));
            }
            return Object.fromEntries(Object.entries(found)
              .filter(([key]) => options.projection[key] !== 0));
          }
          return found;
        },
        async insertOne(document) {
          if (name === 'users') {
            const duplicate = documents.users.some((existing) =>
              existing.emailNormalized === document.emailNormalized
              || (document.bootstrapKey === 'initial-admin'
                && existing.bootstrapKey === 'initial-admin')
              || (typeof document.profileId === 'string'
                && existing.role === document.role
                && existing.profileId === document.profileId)
            );
            if (duplicate) {
              const error = new Error('duplicate key');
              error.code = 11000;
              throw error;
            }
          }
          const inserted = { ...document, _id: new ObjectId() };
          documents[name].push(inserted);
          return { insertedId: inserted._id };
        },
        async updateOne(query, update, options = {}) {
          documents[name] ||= [];
          const found = documents[name].find((document) => matches(document, query));
          if (!found && options.upsert) {
            documents[name].push({ ...update.$setOnInsert, _id: query._id });
            return { upsertedCount: 1 };
          }
          return { upsertedCount: 0 };
        },
        async countDocuments(query) {
          return documents[name].filter((document) => matches(document, query)).length;
        },
      };
    },
  };
}

function matches(document, query) {
  return Object.entries(query).every(([key, value]) => {
    if (key === '_id') return String(document._id) === String(value);
    return document[key] === value;
  });
}

test('merchant, courier, and admin can authenticate; hashes are never returned', async () => {
  process.env.JWT_SECRET = SECRET;
  const password = 'correct-horse-battery';
  const passwordHash = await bcrypt.hash(password, 4);
  const docs = {
    users: [
      { _id: new ObjectId(), email: 'merchant@example.test', emailNormalized: 'merchant@example.test', passwordHash, role: 'merchant', profileId: 'merchant-01', isActive: true },
      { _id: new ObjectId(), email: 'courier@example.test', emailNormalized: 'courier@example.test', passwordHash, role: 'courier', profileId: 'courier-01', isActive: true },
      { _id: new ObjectId(), email: 'admin@example.test', emailNormalized: 'admin@example.test', passwordHash, role: 'admin', profileId: null, isActive: true },
      { _id: new ObjectId(), email: 'customer@example.test', emailNormalized: 'customer@example.test', passwordHash, role: 'customer', profileId: null, isActive: true },
    ],
    merchants: [{ _id: 'merchant-01', name: 'Merchant', products: [] }],
    couriers: [{ _id: 'courier-01', name: 'Courier' }],
  };
  const db = fakeDatabase(docs);

  for (const role of ['merchant', 'courier', 'admin']) {
    const result = await login(`${role}@example.test`, password, db);
    assert.equal(result.user.role, role);
    assert.equal(result.user.passwordHash, undefined);
    assert.equal(verifyJwt(result.token, SECRET).role, role);
  }
});

test('wrong passwords and unknown accounts fail with the same safe error', async () => {
  const db = fakeDatabase({
    users: [{
      _id: new ObjectId(),
      email: 'merchant@example.test',
      emailNormalized: 'merchant@example.test',
      passwordHash: await bcrypt.hash('correct-horse-battery', 4),
      role: 'merchant',
      profileId: 'merchant-01',
      isActive: true,
    }],
    merchants: [{ _id: 'merchant-01', name: 'Merchant' }],
  });
  await assert.rejects(login('merchant@example.test', 'wrong-password', db), {
    statusCode: 401,
    message: 'Invalid email or password',
  });
  await assert.rejects(login('missing@example.test', 'wrong-password', db), {
    statusCode: 401,
    message: 'Invalid email or password',
  });
  await assert.rejects(login('customer@example.test', 'correct-horse-battery', db), {
    statusCode: 401,
    message: 'Invalid email or password',
  });
});

test('linked accounts hash passwords and initial admin provisioning is one-time', async () => {
  const db = fakeDatabase({
    users: [],
    merchants: [{ _id: 'merchant-01', name: 'Merchant' }],
    couriers: [{ _id: 'courier-01', name: 'Courier' }],
  });
  for (const [role, profileId] of [
    ['merchant', 'merchant-01'],
    ['courier', 'courier-01'],
  ]) {
    const account = await createLinkedAccount({
      role,
      profileId,
      email: `${role}@example.test`,
      password: 'secure-password-123',
    }, 'admin-user-id', db);
    assert.equal(account.role, role);
    assert.equal(account.passwordHash, undefined);
  }
  await assert.rejects(createLinkedAccount({
    role: 'merchant',
    profileId: 'merchant-01',
    email: 'duplicate@example.test',
    password: 'secure-password-123',
  }, 'admin-user-id', db), { statusCode: 409 });
  const storedPasswordHash = db.collection('users');
  const admin = await provisionFirstAdmin({
    email: 'admin@example.test',
    password: 'another-secure-password',
  }, db);
  assert.equal(admin.role, 'admin');
  assert.equal(admin.passwordHash, undefined);
  assert.equal(await bcrypt.compare(
    'another-secure-password',
    (await storedPasswordHash.findOne({ emailNormalized: 'admin@example.test' })).passwordHash
  ), true);
  const secondAdmin = await createAdminAccount({
    email: 'second-admin@example.test',
    password: 'secure-password-456',
  }, 'admin-user-id', db);
  const thirdAdmin = await createAdminAccount({
    email: 'third-admin@example.test',
    password: 'secure-password-789',
  }, 'admin-user-id', db);
  assert.equal(secondAdmin.role, 'admin');
  assert.equal(thirdAdmin.role, 'admin');
  await assert.rejects(provisionFirstAdmin({
    email: 'fourth-admin@example.test',
    password: 'another-secure-password',
  }, db), { statusCode: 409 });
  await assert.rejects(createLinkedAccount({
    role: 'admin',
    profileId: 'admin',
    email: 'public-admin@example.test',
    password: 'another-secure-password',
  }, 'attacker-id', db), { statusCode: 400 });
});

test('concurrent initial-admin provisioning creates only one bootstrap account', async () => {
  const documents = { users: [] };
  const db = fakeDatabase(documents);
  const results = await Promise.allSettled([
    provisionFirstAdmin({
      email: 'bootstrap-one@example.test',
      password: 'bootstrap-password-123',
    }, db),
    provisionFirstAdmin({
      email: 'bootstrap-two@example.test',
      password: 'bootstrap-password-456',
    }, db),
  ]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(results.filter((result) => (
    result.status === 'rejected' && result.reason.statusCode === 409
  )).length, 1);
  assert.equal(documents.users.filter((user) => user.bootstrapKey === 'initial-admin').length, 1);
});

test('missing, malformed, tampered, and expired JWTs are rejected', async () => {
  process.env.JWT_SECRET = SECRET;
  const db = fakeDatabase({ users: [] });
  await assert.rejects(authenticate({ headers: {} }, db), { statusCode: 401 });
  await assert.rejects(
    authenticate({ headers: { authorization: 'Bearer not-a-token' } }, db),
    { statusCode: 401 }
  );

  const token = signJwt({ id: new ObjectId(), role: 'admin', profileId: null }, SECRET);
  const [header, payload, signature] = token.split('.');
  const signatureBytes = Buffer.from(signature, 'base64url');
  signatureBytes[0] ^= 0xff;
  const tampered = `${header}.${payload}.${signatureBytes.toString('base64url')}`;
  assert.equal(verifyJwt(tampered, SECRET), null);
  const expired = signJwt(
    { id: new ObjectId(), role: 'admin', profileId: null },
    SECRET,
    -1
  );
  assert.equal(verifyJwt(expired, SECRET), null);
});

test('authenticated identity and role are restored from the verified JWT and account', async () => {
  process.env.JWT_SECRET = SECRET;
  const accountId = new ObjectId();
  const db = fakeDatabase({
    users: [{
      _id: accountId,
      email: 'merchant@example.test',
      role: 'merchant',
      profileId: 'merchant-01',
      isActive: true,
    }],
    merchants: [{ _id: 'merchant-01' }],
  });
  const req = {
    headers: {
      authorization: `Bearer ${signJwt({
        id: accountId,
        role: 'merchant',
        profileId: 'merchant-01',
      }, SECRET)}`,
    },
    body: { role: 'admin', userId: 'forged-user-id' },
  };
  const user = await authenticate(req, db);
  assert.equal(user.id, String(accountId));
  assert.equal(user.role, 'merchant');
  assert.equal(user.profileId, 'merchant-01');
});

test('deactivated accounts cannot keep using previously issued JWTs', async () => {
  process.env.JWT_SECRET = SECRET;
  const accountId = new ObjectId();
  const db = fakeDatabase({
    users: [{
      _id: accountId,
      email: 'merchant@example.test',
      role: 'merchant',
      profileId: 'merchant-01',
      isActive: false,
    }],
    merchants: [{ _id: 'merchant-01' }],
  });
  const token = signJwt({
    id: accountId,
    role: 'merchant',
    profileId: 'merchant-01',
  }, SECRET);
  await assert.rejects(authenticate({
    headers: { authorization: `Bearer ${token}` },
  }, db), { statusCode: 401 });
});

test('revoked JWTs are rejected and revocation expires with the JWT', async () => {
  process.env.JWT_SECRET = SECRET;
  const accountId = new ObjectId();
  const token = signJwt({
    id: accountId,
    role: 'merchant',
    profileId: 'merchant-01',
  }, SECRET);
  const payload = verifyJwt(token, SECRET);
  const db = fakeDatabase({
    users: [{
      _id: accountId,
      email: 'merchant@example.test',
      role: 'merchant',
      profileId: 'merchant-01',
      isActive: true,
    }],
    merchants: [{ _id: 'merchant-01' }],
    revokedTokens: [{ _id: payload.jti, expiresAt: new Date(payload.exp * 1000) }],
  });

  await assert.rejects(authenticate({
    headers: { authorization: `Bearer ${token}` },
  }, db), { statusCode: 401 });

  const newToken = signJwt({
    id: accountId,
    role: 'merchant',
    profileId: 'merchant-01',
  }, SECRET);
  const newPayload = verifyJwt(newToken, SECRET);
  await revokeToken({ tokenId: newPayload.jti, expiresAt: newPayload.exp }, db);
  const storedRevocation = await db.collection('revokedTokens')
    .findOne({ _id: newPayload.jti });
  assert.equal(storedRevocation.expiresAt.getTime(), newPayload.exp * 1000);
});

test('roles cannot be elevated and account scopes prevent cross-profile access', () => {
  assert.throws(() => requireRole({ role: 'merchant' }, 'admin'), { statusCode: 403 });
  assert.equal(verifyJwt(
    signJwt({ id: new ObjectId(), role: 'customer', profileId: null }, SECRET),
    SECRET
  ), null);

  const order = { merchantId: 'merchant-01', assignedCourierId: 'courier-01' };
  assert.equal(canAccessOrder({ role: 'merchant', profileId: 'merchant-02' }, order), false);
  assert.equal(canAccessOrder({ role: 'courier', profileId: 'courier-02' }, order), false);
  assert.equal(canAccessOrder({ role: 'courier', profileId: 'courier-01' }, order), true);
  assert.equal(canAccessOrder({ role: 'admin' }, order), true);
});

test('tracking tokens are unpredictable and resolve only through their hash', async () => {
  const token = createTrackingToken();
  assert.equal(token.length, 43);
  assert.notEqual(token, createTrackingToken());
  const order = { _id: new ObjectId(), status: 'assigned', trackingTokenHash: hashTrackingToken(token) };
  const db = fakeDatabase({ orders: [order] });
  const tracked = await getOrderByTrackingToken(token, db);
  assert.equal(tracked.status, 'assigned');
  assert.equal(tracked._id, undefined);
  assert.equal(tracked.trackingTokenHash, undefined);
  assert.equal(await getOrderByTrackingToken('invalid-token', db), null);
  assert.equal(await getOrderByTrackingToken(String(order._id), db), null);
});
