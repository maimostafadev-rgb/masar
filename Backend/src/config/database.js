// اتصال MongoDB والفهارس: الفهارس تحمي التفرّد وتسرّع البحث والاسترداد.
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


async function ensureIndexes(database = db) {
  if (!database) throw new Error('Database is not connected yet');
  const indexes = [
    ['orders', { merchantId: 1, createdAt: -1 }, { name: 'orders_merchant_created' }],
    ['orders', { assignedCourierId: 1, status: 1, createdAt: -1 }, { name: 'orders_courier_status_created' }],
    ['orders', { status: 1, dispatchState: 1, createdAt: 1 }, { name: 'orders_dispatch_waiting' }],
    ['orders', { status: 1, offerExpiresAt: 1 }, { name: 'orders_offer_expiry' }],
    ['orders', { status: 1, assignedCourierId: 1, deliveredAt: -1 }, { name: 'orders_delivery_statement' }],
    ['orders', { orderNumber: 1 }, { name: 'unique_order_number', unique: true, partialFilterExpression: { orderNumber: { $type: 'string' } } }],
    ['orders', { merchantId: 1, idempotencyKey: 1 }, { name: 'unique_merchant_idempotency_key', unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } }],
    ['orders', { trackingTokenHash: 1 }, { name: 'unique_tracking_token_hash', unique: true, partialFilterExpression: { trackingTokenHash: { $type: 'string' } } }],
    ['ledgerEntries', { occurredAt: -1, type: 1, status: 1 }, { name: 'ledger_statement_filters' }],
    ['ledgerEntries', { courier: 1, occurredAt: -1 }, { name: 'ledger_courier_occurred' }],
    ['ledgerEntries', { merchant: 1, occurredAt: -1 }, { name: 'ledger_merchant_occurred' }],
    ['ledgerEntries', { order: 1, type: 1 }, { name: 'unique_order_ledger_type', unique: true, partialFilterExpression: { order: { $exists: true }, type: { $in: ['order_cash_in', 'courier_payout', 'merchant_settlement', 'platform_commission'] } } }],
    ['users', { emailNormalized: 1 }, { unique: true, name: 'unique_user_email' }],
    ['users', { role: 1, profileId: 1 }, { unique: true, name: 'unique_linked_profile_account', partialFilterExpression: { profileId: { $type: 'string' } } }],
    ['users', { bootstrapKey: 1 }, { unique: true, name: 'unique_initial_admin_bootstrap', partialFilterExpression: { bootstrapKey: 'initial-admin' } }],
    ['revokedTokens', { expiresAt: 1 }, { expireAfterSeconds: 0, name: 'revoked_tokens_expiry' }],
    ['rateLimits', { expiresAt: 1 }, { expireAfterSeconds: 0, name: 'shared_rate_limits_expiry' }],
    ['auditLogs', { createdAt: -1 }, { name: 'audit_logs_created' }],
    ['auditLogs', { entityType: 1, entityId: 1, createdAt: -1 }, { name: 'audit_logs_entity_created' }],
    ['couriers', { status: 1, locationUpdatedAt: -1 }, { name: 'couriers_status_location_freshness' }],
  ];
  for (const [collection, key, options] of indexes) {
    await database.collection(collection).createIndex(key, options);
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
  await ensureIndexes(db);
  console.log('MongoDB connected:', db.databaseName);
  return db;
}

function getClient() {
  if (!client) throw new Error('Database client is not connected yet');
  return client;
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

module.exports = { connectDB, ensureIndexes, getClient, getDB, closeDB, runInTransaction };
