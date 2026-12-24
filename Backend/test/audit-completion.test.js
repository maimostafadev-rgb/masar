// اختبارات إصلاحات التدقيق: مال وإثبات تسليم وموقع وعمليات وعروض منتهية.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { splitOrderMoney } = require('../src/utils/money');
const { decodePhoto, verifyDeliveryCode } = require('../src/services/deliveryProofService');
const {
  freshCourierLocation,
  updateCourierAvailability,
  updateCourierLocation,
} = require('../src/services/courierService');
const { cairoWeekBounds, getMerchantStatement } = require('../src/services/ledgerService');
const { getOperationsSummary, isDelayed } = require('../src/services/operationsService');
const { calculateQuote } = require('../src/services/deliveryPricingService');

function collectionDb(data) {
  return {
    collection(name) {
      const records = data[name] || [];
      return {
        async findOne(filter) {
          return records.find((item) => Object.entries(filter)
            .every(([key, value]) => String(item[key]) === String(value))) || null;
        },
        find(filter = {}) {
          const found = records.filter((item) => Object.entries(filter).every(([key, value]) => {
            if (value && typeof value === 'object' && '$ne' in value) return item[key] !== value.$ne;
            if (value && typeof value === 'object' && value.$in) {
              return value.$in.includes(item[key]);
            }
            if (value && typeof value === 'object' && (value.$gte || value.$lte)) {
              const time = new Date(item[key]).getTime();
              return (!value.$gte || time >= value.$gte.getTime())
                && (!value.$lte || time <= value.$lte.getTime());
            }
            return String(item[key]) === String(value);
          }));
          return {
            sort() { return this; },
            async toArray() { return found; },
          };
        },
        async updateOne(filter, update) {
          const item = records.find((record) => String(record._id) === String(filter._id));
          if (!item) return { matchedCount: 0, modifiedCount: 0 };
          Object.assign(item, update.$set || {});
          for (const [key, amount] of Object.entries(update.$inc || {})) {
            item[key] = (item[key] || 0) + amount;
          }
          return { matchedCount: 1, modifiedCount: 1 };
        },
      };
    },
  };
}

test('money split is balanced in integer cents', () => {
  const money = splitOrderMoney({
    itemsTotalCents: 25000,
    deliveryFeeCents: 3500,
    commissionPercent: 10,
    deliveryFeePayer: 'customer',
  });
  assert.equal(money.commissionCents, 2500);
  assert.equal(money.merchantDueCents, 22500);
  assert.equal(money.courierDueCents, 3500);
  assert.equal(money.customerTotalCents, 28500);
  assert.equal(
    money.merchantDueCents + money.courierDueCents + money.commissionCents,
    money.customerTotalCents
  );
});

test('delivery photo type is verified from file bytes', () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0x00]);
  assert.equal(decodePhoto({
    contentType: 'image/jpeg',
    dataBase64: jpeg.toString('base64'),
  }).length, 4);
  assert.throws(() => decodePhoto({
    contentType: 'image/png',
    dataBase64: jpeg.toString('base64'),
  }), /does not match/);
});

test('delivery code attempts are limited and hashed', async () => {
  const order = {
    _id: 'order-1',
    deliveryCodeHash: crypto.createHash('sha256').update('123456').digest('hex'),
    deliveryCodeAttempts: 0,
  };
  const db = collectionDb({ orders: [order] });
  await assert.rejects(verifyDeliveryCode(order, '000000', db), /Invalid/);
  assert.equal(order.deliveryCodeAttempts, 1);
  await verifyDeliveryCode(order, '123456', db);
});

test('courier location freshness and availability ownership rules', async () => {
  const courier = {
    _id: 'courier-1',
    status: 'offline',
    location: { coordinates: [31.24, 30.05] },
    locationUpdatedAt: new Date(),
  };
  const db = collectionDb({ couriers: [courier], orders: [] });
  assert.ok(freshCourierLocation(courier));
  courier.locationUpdatedAt = new Date(Date.now() - 10 * 60_000);
  assert.equal(freshCourierLocation(courier), null);
  await updateCourierLocation('courier-1', [31.25, 30.06], db);
  assert.deepEqual(courier.location.coordinates, [31.25, 30.06]);
  await updateCourierAvailability('courier-1', true, db);
  assert.equal(courier.status, 'available');
});

test('operations summary counts delayed and unassigned orders', async () => {
  const old = new Date(Date.now() - 2 * 60 * 60_000);
  const db = collectionDb({
    orders: [
      { _id: '1', status: 'searching_courier', createdAt: old },
      { _id: '2', status: 'on_the_way', createdAt: new Date() },
    ],
    couriers: [{ _id: 'c1', status: 'available', locationUpdatedAt: new Date(), location: { coordinates: [31.2, 30.0] } }],
  });
  const summary = await getOperationsSummary(db);
  assert.equal(summary.delayed, 1);
  assert.equal(summary.unassigned, 1);
  assert.equal(isDelayed({ status: 'delivered', createdAt: old }), false);
});

test('merchant weekly statement uses Cairo week bounds', async () => {
  const bounds = cairoWeekBounds('2026-W52');
  assert.equal(bounds.from, '2026-12-21');
  const deliveredAt = new Date('2026-12-22T10:00:00Z');
  const db = collectionDb({
    merchants: [{ _id: 'merchant-1', name: 'Merchant' }],
    orders: [{
      _id: 'order-1', merchantId: 'merchant-1', status: 'delivered', deliveredAt,
      itemsTotalCents: 10000, deliveryFeeCents: 3000,
      commissionPercent: 10, deliveryFeePayer: 'customer',
    }],
    ledgerEntries: [
      { merchant: 'merchant-1', type: 'merchant_settlement', amountCents: -9000, status: 'pending', finalized: true, occurredAt: deliveredAt },
      { merchant: 'merchant-1', type: 'platform_commission', amountCents: -1000, status: 'pending', finalized: true, occurredAt: deliveredAt },
    ],
  });
  const statement = await getMerchantStatement('merchant-1', { week: '2026-W52' }, db);
  assert.equal(statement.merchantDueCents, 9000);
  assert.equal(statement.commissionCents, 1000);
});

test('demo pricing is explicit and does not call routing provider', async () => {
  const previous = process.env.DELIVERY_PRICING_MODE;
  process.env.DELIVERY_PRICING_MODE = 'demo';
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'test-secret-with-more-than-thirty-two-characters';
  try {
    const db = collectionDb({
      merchants: [{
        _id: 'merchant-1', area: 'وسط البلد',
        location: { coordinates: [31.2357, 30.0444] },
      }],
      settings: [],
    });
    const quote = await calculateQuote({
      merchantId: 'merchant-1',
      deliveryAddress: {
        governorate: 'cairo', area: 'وسط البلد', street: 'Street',
        location: { coordinates: [31.24, 30.05] },
      },
      db,
      routeDistance: async () => { throw new Error('must not route'); },
      authorizeRouting: async () => { throw new Error('must not authorize'); },
    });
    assert.equal(quote.pricingMode, 'demo');
    assert.ok(quote.deliveryFeeCents > 0);
  } finally {
    if (previous === undefined) delete process.env.DELIVERY_PRICING_MODE;
    else process.env.DELIVERY_PRICING_MODE = previous;
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  }
});
