// دفتر الفلوس: كل حركة مالية قيد مستقل بسنتات صحيحة، والتسليم ينشئ
// قيودًا متوازنة مرة واحدة حتى لا تختلط مستحقات التاجر والمندوب والمنصة.
const { ObjectId } = require('mongodb');
const { getDB } = require('../config/database');
const { HttpError } = require('../utils/httpError');
const { fromCents, splitOrderMoney, toCents } = require('../utils/money');
const { getConfig } = require('../config/env');

const LEDGER_TYPES = [
  'order_cash_in',
  'courier_payout',
  'merchant_settlement',
  'platform_commission',
  'adjustment',
];
const ORDER_LEDGER_TYPES = LEDGER_TYPES.slice(0, 4);

function asObjectId(value) {
  return ObjectId.isValid(value) ? new ObjectId(value) : null;
}

function orderMoney(order) {
  const config = getConfig();
  const itemsTotalCents = Number.isSafeInteger(order.itemsTotalCents)
    ? order.itemsTotalCents
    : toCents(order.itemsTotal || Math.max(0, Number(order.total || 0) - Number(order.deliveryFee || 0)), 'Items total');
  const deliveryFeeCents = Number.isSafeInteger(order.deliveryFeeCents)
    ? order.deliveryFeeCents
    : toCents(order.deliveryFee || 0, 'Delivery fee');
  return splitOrderMoney({
    itemsTotalCents,
    deliveryFeeCents,
    commissionPercent: Number.isFinite(order.commissionPercent)
      ? order.commissionPercent
      : config.platformCommissionPercent,
    deliveryFeePayer: order.deliveryFeePayer || config.deliveryFeePayer,
  });
}

function ledgerEntry(order, type, amountCents, money, extra = {}) {
  return {
    type,
    order: asObjectId(order._id) || order._id,
    orderNumber: order.orderNumber || null,
    courier: order.assignedCourierId ? String(order.assignedCourierId) : null,
    merchant: order.merchantId ? String(order.merchantId) : null,
    amountCents,
    amount: fromCents(amountCents),
    status: 'pending',
    finalized: false,
    moneySnapshot: money,
    note: `Order ${order.orderNumber || String(order._id)} ${type}`,
    createdBy: null,
    occurredAt: order.deliveredAt || new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
    ...extra,
  };
}

async function insertLedgerEntry(entry, db) {
  try {
    const result = await db.collection('ledgerEntries').insertOne(entry);
    return { _id: result.insertedId, ...entry };
  } catch (error) {
    if (error?.code !== 11000) throw error;
    return db.collection('ledgerEntries').findOne({ order: entry.order, type: entry.type });
  }
}

// التسليم يخلق أربعة قيود: كاش داخل، ومستحق مندوب، ومستحق تاجر، وعمولة.
// الفهرس الفريد على (order,type) يجعل إعادة الاسترداد آمنة ولا تكرر الفلوس.
async function createOrderLedgerEntries(order, db = getDB()) {
  const money = orderMoney(order);
  const entries = [
    ledgerEntry(order, 'order_cash_in', money.customerTotalCents, money),
    ledgerEntry(order, 'courier_payout', -money.courierDueCents, money),
    ledgerEntry(order, 'merchant_settlement', -money.merchantDueCents, money),
    ledgerEntry(order, 'platform_commission', -money.commissionCents, money),
  ];
  const created = [];
  for (const entry of entries) created.push(await insertLedgerEntry(entry, db));
  return created;
}

async function createOrderCashIn(order, db = getDB()) {
  const entries = await createOrderLedgerEntries(order, db);
  return entries.find((entry) => entry.type === 'order_cash_in');
}

async function finalizeOrderLedger(orderId, db = getDB()) {
  await db.collection('ledgerEntries').updateMany(
    { order: asObjectId(orderId) || orderId, type: { $in: ORDER_LEDGER_TYPES } },
    { $set: { finalized: true, updatedAt: new Date() } }
  );
}

async function createAdjustment(data, adminId, db = getDB()) {
  const amountCents = Number.isSafeInteger(data.amountCents)
    ? data.amountCents
    : Math.round(Number(data.amount) * 100);
  if (!Number.isSafeInteger(amountCents) || amountCents === 0) {
    throw new HttpError(400, 'Amount must be a non-zero number');
  }
  const occurredAt = data.occurredAt ? new Date(data.occurredAt) : new Date();
  if (Number.isNaN(occurredAt.getTime())) throw new HttpError(400, 'occurredAt must be a valid date');
  const note = typeof data.note === 'string' ? data.note.trim() : '';
  if (note.length > 500) throw new HttpError(400, 'note is too long');
  const entry = {
    type: 'adjustment',
    order: null,
    courier: data.courier ? String(data.courier) : null,
    merchant: data.merchant ? String(data.merchant) : null,
    amountCents,
    amount: fromCents(amountCents),
    status: data.status === 'settled' ? 'settled' : 'pending',
    finalized: true,
    note,
    createdBy: String(adminId),
    occurredAt,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const result = await db.collection('ledgerEntries').insertOne(entry);
  return { _id: result.insertedId, ...entry };
}

async function listLedgerEntries(filters = {}, db = getDB()) {
  const query = { finalized: { $ne: false } };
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
  const ledger = db.collection('ledgerEntries');
  const [entries, total] = await Promise.all([
    ledger.find(query).sort({ occurredAt: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
    ledger.countDocuments(query),
  ]);
  return { entries, pagination: { page, limit, total, pages: Math.ceil(total / limit) } };
}

async function settleLedgerEntry(id, settledBy, db = getDB()) {
  const _id = asObjectId(id);
  if (!_id) throw new HttpError(400, 'Invalid ledger entry id');
  const ledger = db.collection('ledgerEntries');
  const entry = await ledger.findOne({ _id });
  if (!entry) throw new HttpError(404, 'Ledger entry not found');
  if (entry.status === 'settled') throw new HttpError(409, 'Ledger entry is already settled');
  const result = await ledger.updateOne(
    { _id, status: 'pending', finalized: { $ne: false } },
    { $set: { status: 'settled', settledBy: String(settledBy), settledAt: new Date(), updatedAt: new Date() } }
  );
  if (!result.modifiedCount) {
    const current = await ledger.findOne({ _id });
    throw new HttpError(
      current ? 409 : 404,
      !current ? 'Ledger entry not found'
        : current.finalized === false ? 'Ledger entry finalization is pending'
          : 'Ledger entry is already settled'
    );
  }
  return ledger.findOne({ _id });
}

function cairoOffsetMs(instant) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(instant);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return Date.UTC(values.year, values.month - 1, values.day, values.hour, values.minute, values.second)
    - instant.getTime();
}

function cairoDateBounds(dateString) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateString || '')) {
    throw new HttpError(400, 'date must use YYYY-MM-DD');
  }
  const [year, month, day] = dateString.split('-').map(Number);
  const sample = new Date(Date.UTC(year, month - 1, day, 12));
  if (sample.getUTCFullYear() !== year || sample.getUTCMonth() !== month - 1 || sample.getUTCDate() !== day) {
    throw new HttpError(400, 'Invalid date');
  }
  const offset = cairoOffsetMs(sample);
  return {
    start: new Date(Date.UTC(year, month - 1, day) - offset),
    end: new Date(Date.UTC(year, month - 1, day, 23, 59, 59, 999) - offset),
  };
}

function cairoWeekBounds(weekString) {
  const match = /^(\d{4})-W(\d{2})$/.exec(weekString || '');
  if (!match) throw new HttpError(400, 'week must use YYYY-Www');
  const year = Number(match[1]);
  const week = Number(match[2]);
  if (week < 1 || week > 53) throw new HttpError(400, 'Invalid week');
  // ISO week 1 contains Jan 4; weeks start Monday in Cairo local time.
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const mondayOffset = (jan4.getUTCDay() + 6) % 7;
  const firstMonday = Date.UTC(year, 0, 4 - mondayOffset);
  const startDate = new Date(firstMonday + (week - 1) * 7 * 86400000);
  const endDate = new Date(startDate.getTime() + 6 * 86400000);
  const format = (date) => date.toISOString().slice(0, 10);
  return {
    start: cairoDateBounds(format(startDate)).start,
    end: cairoDateBounds(format(endDate)).end,
    week: weekString,
    from: format(startDate),
    to: format(endDate),
  };
}

function sumCents(entries, type, status) {
  return entries
    .filter((entry) => entry.type === type && (!status || entry.status === status))
    .reduce((sum, entry) => sum + Math.abs(Number(entry.amountCents ?? Math.round(Number(entry.amount || 0) * 100))), 0);
}

async function statementEntries(db, filter, start, end) {
  return db.collection('ledgerEntries').find({
    ...filter,
    finalized: { $ne: false },
    occurredAt: { $gte: start, $lte: end },
  }).sort({ occurredAt: 1 }).toArray();
}

async function getCourierStatement(courierId, date, db = getDB()) {
  const courier = await db.collection('couriers').findOne({ _id: String(courierId) });
  if (!courier) throw new HttpError(404, 'Courier not found');
  const { start, end } = cairoDateBounds(date);
  const [orders, entries] = await Promise.all([
    db.collection('orders').find({
      status: 'delivered', assignedCourierId: String(courierId), deliveredAt: { $gte: start, $lte: end },
    }).toArray(),
    statementEntries(db, { courier: String(courierId) }, start, end),
  ]);
  const cashCollectedCents = sumCents(entries, 'order_cash_in');
  const courierFeeCents = sumCents(entries, 'courier_payout');
  const merchantDueCents = sumCents(entries, 'merchant_settlement');
  const commissionCents = sumCents(entries, 'platform_commission');
  const settledCents = entries
    .filter((entry) => entry.type === 'courier_payout' && entry.status === 'settled')
    .reduce((sum, entry) => sum + Math.abs(Number(entry.amountCents ?? Math.round(Number(entry.amount || 0) * 100))), 0);
  const dueToPlatformCents = cashCollectedCents - courierFeeCents;
  return {
    courier: { id: String(courier._id), name: courier.name },
    date,
    ordersCount: orders.length,
    cashCollectedCents,
    courierFeeCents,
    merchantDueCents,
    commissionCents,
    dueToPlatformCents,
    settledCents,
    outstandingCents: dueToPlatformCents - settledCents,
    // Legacy EGP fields keep the current frontend readable during migration.
    cashCollected: fromCents(cashCollectedCents),
    courierFee: fromCents(courierFeeCents),
    dueToPlatform: fromCents(dueToPlatformCents),
    settled: fromCents(settledCents),
    outstanding: fromCents(dueToPlatformCents - settledCents),
    entries,
  };
}

async function getMerchantStatement(merchantId, { week, from, to } = {}, db = getDB()) {
  const merchant = await db.collection('merchants').findOne({ _id: String(merchantId) });
  if (!merchant) throw new HttpError(404, 'Merchant not found');
  let bounds;
  if (week) bounds = cairoWeekBounds(week);
  else if (from && to) {
    bounds = { start: cairoDateBounds(from).start, end: cairoDateBounds(to).end, from, to };
    if (bounds.start > bounds.end) throw new HttpError(400, 'from must be before to');
  } else {
    throw new HttpError(400, 'week or from/to is required');
  }
  const [orders, entries] = await Promise.all([
    db.collection('orders').find({
      status: 'delivered', merchantId: String(merchantId),
      deliveredAt: { $gte: bounds.start, $lte: bounds.end },
    }).toArray(),
    statementEntries(db, { merchant: String(merchantId) }, bounds.start, bounds.end),
  ]);
  const grossSalesCents = orders.reduce((sum, order) => sum + orderMoney(order).itemsTotalCents, 0);
  const deliveryFeeCents = orders.reduce((sum, order) => sum + orderMoney(order).deliveryFeeCents, 0);
  const commissionCents = sumCents(entries, 'platform_commission');
  const merchantDueCents = sumCents(entries, 'merchant_settlement');
  const settledCents = sumCents(entries, 'merchant_settlement', 'settled');
  return {
    merchant: { id: String(merchant._id), name: merchant.name },
    week: bounds.week || null,
    from: bounds.from,
    to: bounds.to,
    ordersCount: orders.length,
    grossSalesCents,
    deliveryFeeCents,
    commissionCents,
    merchantDueCents,
    settledCents,
    outstandingCents: merchantDueCents - settledCents,
    grossSales: fromCents(grossSalesCents),
    deliveryFee: fromCents(deliveryFeeCents),
    commission: fromCents(commissionCents),
    merchantDue: fromCents(merchantDueCents),
    settled: fromCents(settledCents),
    outstanding: fromCents(merchantDueCents - settledCents),
    entries,
  };
}

module.exports = {
  LEDGER_TYPES,
  ORDER_LEDGER_TYPES,
  cairoDateBounds,
  cairoWeekBounds,
  createAdjustment,
  createOrderCashIn,
  createOrderLedgerEntries,
  finalizeOrderLedger,
  getCourierStatement,
  getMerchantStatement,
  listLedgerEntries,
  orderMoney,
  settleLedgerEntry,
};
