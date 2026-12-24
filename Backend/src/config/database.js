const { MongoClient } = require('mongodb');

let client;
let db;

async function runInTransaction(callback, clientInstance = client) {
  if (!clientInstance) throw new Error('Database client is not connected yet');

  const session = clientInstance.startSession();
  try {
    // The driver may rerun this callback after a transient transaction error.
    return await session.withTransaction(
      () => callback(session),
      {
        readPreference: 'primary',
        readConcern: { level: 'snapshot' },
        writeConcern: { w: 'majority' },
      }
    );
  } finally {
    await session.endSession();
  }
}

async function connectDB() {
  if (db) return db;
  if (!process.env.MONGO_URI) {
    throw new Error('MONGO_URI is not set in .env');
  }
  client = new MongoClient(process.env.MONGO_URI, {
    serverSelectionTimeoutMS: 10000,
  });
  await client.connect();
  db = client.db();
  await db.command({ ping: 1 });
  await db.collection('orders').createIndex(
    { status: 1, assignedCourierId: 1, deliveredAt: -1 },
    { name: 'orders_delivery_statement' }
  );
  await db.collection('ledgerEntries').createIndex(
    { occurredAt: -1, type: 1, status: 1 },
    { name: 'ledger_statement_filters' }
  );
  await db.collection('ledgerEntries').createIndex(
    { order: 1, type: 1 },
    {
      name: 'unique_order_cash_in',
      unique: true,
      partialFilterExpression: { order: { $exists: true }, type: 'order_cash_in' },
    }
  );
  await db.collection('users').createIndex(
    { emailNormalized: 1 },
    { unique: true, name: 'unique_user_email' }
  );
  await db.collection('users').createIndex(
    { role: 1, profileId: 1 },
    {
      unique: true,
      name: 'unique_linked_profile_account',
      partialFilterExpression: { profileId: { $type: 'string' } },
    }
  );
  await db.collection('users').createIndex(
    { bootstrapKey: 1 },
    {
      unique: true,
      name: 'unique_initial_admin_bootstrap',
      partialFilterExpression: { bootstrapKey: 'initial-admin' },
    }
  );
  await db.collection('orders').createIndex(
    { trackingTokenHash: 1 },
    {
      unique: true,
      name: 'unique_tracking_token_hash',
      partialFilterExpression: { trackingTokenHash: { $type: 'string' } },
    }
  );
  await db.collection('revokedTokens').createIndex(
    { expiresAt: 1 },
    { expireAfterSeconds: 0, name: 'revoked_tokens_expiry' }
  );
  await db.collection('rateLimits').createIndex(
    { expiresAt: 1 },
    { expireAfterSeconds: 0, name: 'shared_rate_limits_expiry' }
  );
  console.log('MongoDB connected:', db.databaseName);
  return db;
}

function getDB() {
  if (!db) throw new Error('Database is not connected yet');
  return db;
}

async function closeDB() {
  if (client) await client.close();
  client = undefined;
  db = undefined;
}

module.exports = { connectDB, getDB, closeDB, runInTransaction };
