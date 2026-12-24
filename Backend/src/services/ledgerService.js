const { ObjectId } = require('mongodb');
const { getDB } = require('../config/database');

const LEDGER_TYPES = [
  'order_cash_in',
  'courier_payout',
  'merchant_settlement',
  'adjustment',
];

function isValidDateValue(value) {
  return value instanceof Date && !Number.isNaN(value.getTime());
}

function asObjectId(value) {
  return ObjectId.isValid(value) ? new ObjectId(value) : null;
}

async function ensureLedgerIndexes() {
  const ledger = getDB().collection('ledgerEntries');

  await ledger.createIndex(
    { order: 1, type: 1 },
    {
      unique: true,
      partialFilterExpression: {
        order: { $exists: true },
        type: 'order_cash_in',
      },
      name: 'unique_order_cash_in',
    }
  );
  await ledger.createIndex({ courier: 1, occurredAt: -1 }, { name: 'courier_occurred' });
  await ledger.createIndex({ merchant: 1, occurredAt: -1 }, { name: 'merchant_occurred' });
  await ledger.createIndex({ type: 1, status: 1, occurredAt: -1 }, { name: 'ledger_filters' });
}

async function createOrderCashIn(order, db = getDB()) {
  const ledger = db.collection('ledgerEntries');
  // Reuse the unique order entry when delivery recovery runs more than once.
  const existing = await ledger.findOne({
    order: asObjectId(order._id) || order._id,
    type: 'order_cash_in',
  });
  if (existing) return existing;

  try {
    const entry = {
      type: 'order_cash_in',
      order: asObjectId(order._id) || order._id,
      courier: order.assignedCourierId ? String(order.assignedCourierId) : null,
      merchant: order.merchantId ? String(order.merchantId) : null,
      amount: Number(order.total),
      status: 'pending',
      finalized: false,
      note: `Cash collected for order ${order.orderNumber || String(order._id)}`,
      createdBy: null,
      occurredAt: order.deliveredAt,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const result = await ledger.insertOne(entry);
    return { _id: result.insertedId, ...entry };
  } catch (error) {
    if (error?.code === 11000) {
      return ledger.findOne({
        order: asObjectId(order._id) || order._id,
        type: 'order_cash_in',
      });
    }
    throw error;
  }
}

async function createAdjustment(data, adminId) {
  if (!Number.isFinite(data.amount) || data.amount === 0) {
    const error = new Error('Amount must be a non-zero number');
    error.statusCode = 400;
    throw error;
  }

  const entry = {
    type: 'adjustment',
    order: null,
    courier: data.courier ? String(data.courier) : null,
    merchant: data.merchant ? String(data.merchant) : null,
    amount: data.amount,
    status: data.status === 'settled' ? 'settled' : 'pending',
    note: typeof data.note === 'string' ? data.note.trim() : '',
    createdBy: String(adminId),
    occurredAt: data.occurredAt ? new Date(data.occurredAt) : new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  if (!isValidDateValue(entry.occurredAt)) {
    const error = new Error('occurredAt must be a valid date');
    error.statusCode = 400;
    throw error;
  }

  const result = await getDB().collection('ledgerEntries').insertOne(entry);
  return { _id: result.insertedId, ...entry };
}

async function listLedgerEntries(filters = {}) {
  const query = {};
  if (filters.courier) query.courier = String(filters.courier);
  if (filters.merchant) query.merchant = String(filters.merchant);
  if (filters.type) query.type = String(filters.type);
  if (filters.status) query.status = String(filters.status);

  if (filters.from || filters.to) {
    query.occurredAt = {};
    if (filters.from) query.occurredAt.$gte = new Date(filters.from);
    if (filters.to) query.occurredAt.$lte = new Date(filters.to);
  }

  const page = Math.max(1, Number.parseInt(filters.page || '1', 10) || 1);
  const limit = Math.min(100, Math.max(1, Number.parseInt(filters.limit || '20', 10) || 20));
  const skip = (page - 1) * limit;
  const ledger = getDB().collection('ledgerEntries');
  query.finalized = { $ne: false };
  const [entries, total] = await Promise.all([
    ledger.find(query).sort({ occurredAt: -1 }).skip(skip).limit(limit).toArray(),
    ledger.countDocuments(query),
  ]);

  return {
    entries,
    pagination: { page, limit, total, pages: Math.ceil(total / limit) },
  };
}

async function settleLedgerEntry(id, settledBy, db = getDB()) {
  let _id;
  try {
    _id = new ObjectId(id);
  } catch {
    const error = new Error('Invalid ledger entry id');
    error.statusCode = 400;
    throw error;
  }

  const ledger = db.collection('ledgerEntries');
  const entry = await ledger.findOne({ _id });
  if (!entry) {
    const error = new Error('Ledger entry not found');
    error.statusCode = 404;
    throw error;
  }
  if (entry.status === 'settled') {
    const error = new Error('Ledger entry is already settled');
    error.statusCode = 409;
    throw error;
  }

  const result = await ledger.updateOne(
    { _id, status: 'pending', finalized: { $ne: false } },
    {
      $set: {
        status: 'settled',
        settledBy: String(settledBy),
        settledAt: new Date(),
        updatedAt: new Date(),
      },
    }
  );
  if (!result.modifiedCount) {
    const current = await ledger.findOne({ _id });
    const error = new Error(
      !current
        ? 'Ledger entry not found'
        : current.finalized === false
          ? 'Ledger entry finalization is pending'
          : 'Ledger entry is already settled'
    );
    error.statusCode = current ? 409 : 404;
    throw error;
  }
  return ledger.findOne({ _id });
}

function cairoDateBounds(dateString) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateString)) {
    const error = new Error('date must use YYYY-MM-DD');
    error.statusCode = 400;
    throw error;
  }

  const [year, month, day] = dateString.split('-').map(Number);
  const sample = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));

  function cairoOffsetMs(instant) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Africa/Cairo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(instant);
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    const cairoAsUtc = Date.UTC(
      Number(values.year),
      Number(values.month) - 1,
      Number(values.day),
      Number(values.hour),
      Number(values.minute),
      Number(values.second)
    );
    return cairoAsUtc - instant.getTime();
  }

  const offsetMs = cairoOffsetMs(sample);
  const start = new Date(Date.UTC(year, month - 1, day, 0, 0, 0) - offsetMs);
  const end = new Date(Date.UTC(year, month - 1, day, 23, 59, 59, 999) - offsetMs);

  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    const error = new Error('Invalid date');
    error.statusCode = 400;
    throw error;
  }

  return { start, end };
}

async function getCourierStatement(courierId, date) {
  const db = getDB();
  const courier = await db.collection('couriers').findOne({ _id: courierId });
  if (!courier) {
    const error = new Error('Courier not found');
    error.statusCode = 404;
    throw error;
  }

  const { start, end } = cairoDateBounds(date);
  const deliveredOrders = await db.collection('orders').find({
    status: 'delivered',
    assignedCourierId: String(courierId),
    deliveredAt: { $gte: start, $lte: end },
  }).toArray();

  const ledger = db.collection('ledgerEntries');
  const payoutEntries = await ledger.find({
    type: 'courier_payout',
    courier: String(courierId),
    occurredAt: { $gte: start, $lte: end },
  }).toArray();

  const cashCollected = deliveredOrders.reduce(
    (sum, order) => sum + Number(order.total),
    0
  );
  const courierFee = deliveredOrders.reduce(
    (sum, order) => sum + Number(order.deliveryFee || 0),
    0
  );
  // Payout entries are negative amounts; settled means settled to the courier.
  const settledAmount = payoutEntries
    .filter((entry) => entry.status === 'settled')
    .reduce((sum, entry) => sum + Math.abs(Number(entry.amount)), 0);
  const dueToPlatform = cashCollected - courierFee;

  return {
    courier: { id: String(courier._id), name: courier.name },
    date,
    ordersCount: deliveredOrders.length,
    cashCollected,
    courierFee,
    dueToPlatform,
    settled: settledAmount,
    outstanding: dueToPlatform - settledAmount,
  };
}

module.exports = {
  LEDGER_TYPES,
  ensureLedgerIndexes,
  createOrderCashIn,
  createAdjustment,
  listLedgerEntries,
  settleLedgerEntry,
  getCourierStatement,
};
