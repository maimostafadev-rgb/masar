const crypto = require('crypto');
const { ObjectId } = require('mongodb');
const { getDB } = require('../config/database');
const { HttpError } = require('../utils/httpError');

const AUTHENTICATED_ROLES = ['merchant', 'courier', 'admin'];

function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (typeof secret !== 'string' || Buffer.byteLength(secret, 'utf8') < 32) {
    throw new HttpError(500, 'Authentication is not configured');
  }
  return secret;
}

function getTokenLifetime() {
  const value = Number(process.env.JWT_EXPIRES_IN_SECONDS || 3600);
  if (!Number.isInteger(value) || value < 300 || value > 86400) {
    throw new HttpError(500, 'Authentication is not configured');
  }
  return value;
}

function signJwt(user, secret = getJwtSecret(), expiresInSeconds = getTokenLifetime()) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const header = encode({ alg: 'HS256', typ: 'JWT' });
  const now = Math.floor(Date.now() / 1000);
  const payload = encode({
    sub: String(user.id),
    role: user.role,
    profileId: user.profileId || null,
    jti: crypto.randomBytes(16).toString('base64url'),
    iat: now,
    exp: now + expiresInSeconds,
  });
  const signature = crypto.createHmac('sha256', secret)
    .update(`${header}.${payload}`)
    .digest('base64url');
  return `${header}.${payload}.${signature}`;
}

function verifyJwt(token, secret = getJwtSecret()) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((part) => !part)) return null;

  const [encodedHeader, encodedPayload, signature] = parts;
  const expected = crypto.createHmac('sha256', secret)
    .update(`${encodedHeader}.${encodedPayload}`)
    .digest();
  let actual;
  try {
    actual = Buffer.from(signature, 'base64url');
  } catch {
    return null;
  }
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;

  try {
    const header = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8'));
    const payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
    const now = Math.floor(Date.now() / 1000);
    if (header.alg !== 'HS256' || header.typ !== 'JWT'
      || typeof payload.sub !== 'string'
      || typeof payload.jti !== 'string'
      || payload.jti.length < 16
      || !AUTHENTICATED_ROLES.includes(payload.role)
      || !Number.isInteger(payload.iat)
      || !Number.isInteger(payload.exp)
      || payload.iat > now
      || payload.exp <= now
      || payload.exp <= payload.iat
      || (payload.role === 'admin' && payload.profileId !== null)
      || (payload.role !== 'admin'
        && (typeof payload.profileId !== 'string' || !payload.profileId))) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

async function authenticate(req, db = getDB()) {
  const authorization = req.headers.authorization || '';
  if (!authorization.startsWith('Bearer ')) {
    throw new HttpError(401, 'Authentication required');
  }

  const payload = verifyJwt(authorization.slice(7).trim());
  if (!payload || !ObjectId.isValid(payload.sub)) {
    throw new HttpError(401, 'Invalid or expired authentication token');
  }

  const revokedToken = await db.collection('revokedTokens').findOne({ _id: payload.jti });
  if (revokedToken) {
    throw new HttpError(401, 'Invalid or expired authentication token');
  }

  const account = await db.collection('users').findOne({
    _id: new ObjectId(payload.sub),
  });
  // Recheck account state so an old token cannot keep a changed role active.
  if (!account || account.isActive === false
    || account.role !== payload.role
    || (account.profileId || null) !== payload.profileId) {
    throw new HttpError(401, 'Invalid or expired authentication token');
  }
  if (payload.role !== 'admin') {
    const collectionName = payload.role === 'merchant' ? 'merchants' : 'couriers';
    const profile = await db.collection(collectionName).findOne(
      { _id: payload.profileId },
      { projection: { _id: 1 } }
    );
    if (!profile) throw new HttpError(401, 'Invalid or expired authentication token');
  }

  req.user = {
    id: String(account._id),
    role: payload.role,
    profileId: payload.profileId,
    email: account.email,
  };
  req.auth = { tokenId: payload.jti, expiresAt: payload.exp };
  return req.user;
}

function requireRole(user, ...roles) {
  if (!user || !roles.includes(user.role)) {
    throw new HttpError(403, 'Insufficient permissions');
  }
}

module.exports = {
  AUTHENTICATED_ROLES,
  authenticate,
  getJwtSecret,
  getTokenLifetime,
  requireRole,
  signJwt,
  verifyJwt,
};
