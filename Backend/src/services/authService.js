const bcrypt = require('bcrypt');
const { ObjectId } = require('mongodb');
const { getDB } = require('../config/database');
const {
  AUTHENTICATED_ROLES,
  getJwtSecret,
  getTokenLifetime,
  signJwt,
} = require('../middleware/auth');
const { HttpError } = require('../utils/httpError');

const LINKED_ROLES = {
  merchant: 'merchants',
  courier: 'couriers',
};
const BCRYPT_ROUNDS = 12;
const dummyPasswordHash = bcrypt.hash('nonexistent-account-password', BCRYPT_ROUNDS);

function normalizeEmail(email) {
  if (typeof email !== 'string') throw new HttpError(400, 'A valid email is required');
  const normalized = email.trim().toLowerCase();
  if (normalized.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
    throw new HttpError(400, 'A valid email is required');
  }
  return normalized;
}

function validatePassword(password) {
  if (typeof password !== 'string'
    || Buffer.byteLength(password, 'utf8') < 12
    || Buffer.byteLength(password, 'utf8') > 72) {
    throw new HttpError(400, 'Password must be between 12 and 72 bytes');
  }
}

function publicAccount(account) {
  return {
    id: String(account._id),
    email: account.email,
    role: account.role,
    profileId: account.profileId || null,
  };
}

async function accountProfile(account, db = getDB()) {
  const collectionName = LINKED_ROLES[account.role];
  if (!collectionName) return null;
  const profile = await db.collection(collectionName).findOne({ _id: account.profileId });
  if (!profile) throw new HttpError(401, 'Account profile is unavailable');

  if (account.role === 'merchant') {
    return {
      id: String(profile._id),
      name: profile.name,
      category: profile.category,
      area: profile.area,
      products: profile.products || [],
    };
  }
  return {
    id: String(profile._id),
    name: profile.name,
    area: profile.area,
    status: profile.status,
  };
}

async function login(email, password, db = getDB()) {
  const normalizedEmail = normalizeEmail(email);
  if (typeof password !== 'string' || !password || Buffer.byteLength(password, 'utf8') > 72) {
    throw new HttpError(400, 'Email and password are required');
  }

  const account = await db.collection('users').findOne({ emailNormalized: normalizedEmail });
  const validAccount = account
    && account.isActive !== false
    && AUTHENTICATED_ROLES.includes(account.role)
    && typeof account.passwordHash === 'string';
  // Keep password-check work similar when the email is not registered.
  const passwordHash = validAccount ? account.passwordHash : await dummyPasswordHash;
  const matches = await bcrypt.compare(password, passwordHash);
  if (!validAccount || !matches) throw new HttpError(401, 'Invalid email or password');

  const profile = await accountProfile(account, db);
  const user = publicAccount(account);
  const token = signJwt({
    id: user.id,
    role: user.role,
    profileId: user.profileId,
  }, getJwtSecret(), getTokenLifetime());
  return { token, user: { ...user, profile } };
}

async function getCurrentAccount(user, db = getDB()) {
  const account = await db.collection('users').findOne({ _id: new ObjectId(user.id) });
  if (!account || String(account._id) !== user.id
    || account.role !== user.role
    || (account.profileId || null) !== user.profileId
    || account.isActive === false) {
    throw new HttpError(401, 'Invalid or expired authentication token');
  }
  return { ...publicAccount(account), profile: await accountProfile(account, db) };
}

async function revokeToken({ tokenId, expiresAt }, db = getDB()) {
  await db.collection('revokedTokens').updateOne(
    { _id: tokenId },
    { $setOnInsert: { expiresAt: new Date(expiresAt * 1000) } },
    { upsert: true }
  );
}

async function createLinkedAccount({ role, profileId, email, password }, createdBy, db = getDB()) {
  if (!Object.prototype.hasOwnProperty.call(LINKED_ROLES, role)) {
    throw new HttpError(400, 'Only merchant or courier accounts can be provisioned');
  }
  if (typeof profileId !== 'string' || !profileId.trim()) {
    throw new HttpError(400, 'profileId is required');
  }
  const normalizedEmail = normalizeEmail(email);
  validatePassword(password);

  const collectionName = LINKED_ROLES[role];
  const profile = await db.collection(collectionName).findOne({ _id: profileId });
  if (!profile) throw new HttpError(404, `${role} profile not found`);

  const users = db.collection('users');
  const existing = await users.findOne({
    $or: [{ emailNormalized: normalizedEmail }, { role, profileId }],
  });
  if (existing) throw new HttpError(409, 'Email or profile already has an account');

  const now = new Date();
  const account = {
    email: normalizedEmail,
    emailNormalized: normalizedEmail,
    passwordHash: await bcrypt.hash(password, BCRYPT_ROUNDS),
    role,
    profileId,
    isActive: true,
    createdBy: String(createdBy),
    createdAt: now,
    updatedAt: now,
  };
  try {
    const result = await users.insertOne(account);
    return publicAccount({ ...account, _id: result.insertedId });
  } catch (error) {
    if (error?.code === 11000) {
      throw new HttpError(409, 'Email or profile already has an account');
    }
    throw error;
  }
}

async function provisionFirstAdmin({ email, password }, db = getDB()) {
  const normalizedEmail = normalizeEmail(email);
  validatePassword(password);
  const users = db.collection('users');
  if (await users.countDocuments({ role: 'admin' })) {
    throw new HttpError(409, 'An admin account already exists');
  }
  if (await users.findOne({ emailNormalized: normalizedEmail })) {
    throw new HttpError(409, 'Email already has an account');
  }

  const now = new Date();
  const account = {
    email: normalizedEmail,
    emailNormalized: normalizedEmail,
    passwordHash: await bcrypt.hash(password, BCRYPT_ROUNDS),
    role: 'admin',
    profileId: null,
    bootstrapKey: 'initial-admin',
    isActive: true,
    createdBy: 'local-provisioning',
    createdAt: now,
    updatedAt: now,
  };
  try {
    const result = await users.insertOne(account);
    return publicAccount({ ...account, _id: result.insertedId });
  } catch (error) {
    if (error?.code === 11000) {
      throw new HttpError(409, 'Initial admin bootstrap has already been claimed');
    }
    throw error;
  }
}

async function createAdminAccount({ email, password }, createdBy, db = getDB()) {
  const normalizedEmail = normalizeEmail(email);
  validatePassword(password);

  const account = {
    email: normalizedEmail,
    emailNormalized: normalizedEmail,
    passwordHash: await bcrypt.hash(password, BCRYPT_ROUNDS),
    role: 'admin',
    profileId: null,
    isActive: true,
    createdBy: String(createdBy),
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  try {
    const result = await db.collection('users').insertOne(account);
    return publicAccount({ ...account, _id: result.insertedId });
  } catch (error) {
    if (error?.code === 11000) {
      throw new HttpError(409, 'Email already has an account');
    }
    throw error;
  }
}

module.exports = {
  accountProfile,
  createAdminAccount,
  createLinkedAccount,
  getCurrentAccount,
  login,
  normalizeEmail,
  provisionFirstAdmin,
  revokeToken,
  validatePassword,
};
