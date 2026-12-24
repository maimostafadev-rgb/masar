const crypto = require('crypto');
const { HttpError } = require('../utils/httpError');

const WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 10;
const MAX_BUCKETS = 10000;

function createLoginRateLimiter({ windowMs = WINDOW_MS, maxAttempts = MAX_ATTEMPTS } = {}) {
  const buckets = new Map();

  function removeExpired(now) {
    for (const [key, bucket] of buckets) {
      if (bucket.expiresAt <= now) buckets.delete(key);
    }
  }

  return {
    consume(key, now = Date.now()) {
      let bucket = buckets.get(key);
      if (bucket && bucket.expiresAt <= now) {
        buckets.delete(key);
        bucket = undefined;
      }

      if (!bucket) {
        if (buckets.size >= MAX_BUCKETS) {
          removeExpired(now);
          if (buckets.size >= MAX_BUCKETS) {
            buckets.delete(buckets.keys().next().value);
          }
        }
        bucket = { attempts: 0, expiresAt: now + windowMs };
        buckets.set(key, bucket);
      }

      if (bucket.attempts >= maxAttempts) {
        return Math.max(1, Math.ceil((bucket.expiresAt - now) / 1000));
      }
      bucket.attempts += 1;
      return 0;
    },

    reset(key) {
      buckets.delete(key);
    },
  };
}

function bucketId(scope, key, windowMs, now) {
  // Store a hash so rate-limit records do not contain raw client identifiers.
  const keyHash = crypto.createHash('sha256').update(String(key)).digest('hex');
  const windowStart = Math.floor(now / windowMs);
  return {
    id: `${scope}:${keyHash}:${windowStart}`,
    expiresAt: new Date((windowStart + 1) * windowMs),
  };
}

async function consumeSharedRateLimit(db, scope, key, limit, windowMs, now = Date.now()) {
  const bucket = bucketId(scope, key, windowMs, now);
  let collection;
  let record;
  try {
    collection = db.collection('rateLimits');
    record = await collection.findOneAndUpdate(
      { _id: bucket.id },
      {
        $inc: { attempts: 1 },
        $setOnInsert: { expiresAt: bucket.expiresAt, scope },
      },
      { upsert: true, returnDocument: 'after' }
    );
  } catch (error) {
    if (error?.code !== 11000) {
      throw new HttpError(503, 'Shared rate limiting is unavailable');
    }
    try {
      record = await collection.findOneAndUpdate(
        { _id: bucket.id },
        { $inc: { attempts: 1 } },
        { returnDocument: 'after' }
      );
    } catch {
      throw new HttpError(503, 'Shared rate limiting is unavailable');
    }
  }

  if (!record || !Number.isInteger(record.attempts)) {
    throw new HttpError(503, 'Shared rate limiting is unavailable');
  }
  if (record.attempts <= limit) return 0;
  return Math.max(1, Math.ceil((bucket.expiresAt.getTime() - now) / 1000));
}

function createMongoLoginRateLimiter(getDb) {
  return {
    async consume(key, now = Date.now()) {
      try {
        return await consumeSharedRateLimit(getDb(), 'login', key, MAX_ATTEMPTS, WINDOW_MS, now);
      } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError(503, 'Shared rate limiting is unavailable');
      }
    },
    async reset(key, now = Date.now()) {
      const { id } = bucketId('login', key, WINDOW_MS, now);
      try {
        await getDb().collection('rateLimits').deleteOne({ _id: id });
      } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError(503, 'Shared rate limiting is unavailable');
      }
    },
  };
}

module.exports = {
  consumeSharedRateLimit,
  createLoginRateLimiter,
  createMongoLoginRateLimiter,
};
