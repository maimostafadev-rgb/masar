const test = require('node:test');
const assert = require('node:assert/strict');
const { ObjectId } = require('mongodb');
const {
  processPendingOrderEffects,
  recoverPendingOrderEffects,
  updateOrderStatus,
} = require('../src/services/orderService');
const { settleLedgerEntry } = require('../src/services/ledgerService');
const { updateCourierAvailability } = require('../src/services/courierService');
const {
  consumeSharedRateLimit,
  createMongoLoginRateLimiter,
} = require('../src/middleware/loginRateLimit');
const { authorizeRoutingRequest } = require('../src/services/deliveryPricingService');

// Local collection fakes make recovery and concurrency checks repeatable.
function clone(value) {
  if (value instanceof ObjectId) return new ObjectId(value);
  if (Array.isArray(value)) return value.map(clone);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clone(item)]));
}

function pathValue(value, path) {
  return path.split('.').reduce((current, key) => current?.[key], value);
}

function valuesEqual(first, second) {
  if (first instanceof ObjectId || second instanceof ObjectId) {
    return String(first) === String(second);
  }
  return first === second;
}

function matches(document, filter = {}) {
  return Object.entries(filter).every(([key, expected]) => {
    if (key === '$or') return expected.some((part) => matches(document, part));
    const actual = pathValue(document, key);
    if (expected && typeof expected === 'object' && !Array.isArray(expected)
      && !(expected instanceof ObjectId)) {
      return Object.entries(expected).every(([operator, value]) => {
        if (operator === '$exists') return (actual !== undefined) === value;
        if (operator === '$ne') return !valuesEqual(actual, value);
        if (operator === '$in') return value.some((candidate) => candidate === null ? actual == null : valuesEqual(actual, candidate));
        if (operator === '$gte') return actual >= value;
        if (operator === '$lte') return actual <= value;
        return false;
      });
    }
    return valuesEqual(actual, expected);
  });
}

function assignPath(document, path, value) {
  const parts = path.split('.');
  let current = document;
  for (const part of parts.slice(0, -1)) {
    if (!current[part] || typeof current[part] !== 'object') current[part] = {};
    current = current[part];
  }
  current[parts[parts.length - 1]] = clone(value);
}

function unsetPath(document, path) {
  const parts = path.split('.');
  let current = document;
  for (const part of parts.slice(0, -1)) current = current?.[part];
  if (current) delete current[parts[parts.length - 1]];
}

function createMemoryDb(initial = {}) {
  const data = Object.fromEntries(
    Object.entries(initial).map(([name, records]) => [name, records.map(clone)])
  );
  const failures = { beforeDeliveredUpdate: false };

  function collection(name) {
    const records = data[name] || (data[name] = []);
    return {
      async findOne(filter) {
        const found = records.find((item) => matches(item, filter));
        return found ? clone(found) : null;
      },
      async updateOne(filter, update, options = {}) {
        if (name === 'orders'
          && update.$set?.status === 'delivered'
          && failures.beforeDeliveredUpdate) {
          failures.beforeDeliveredUpdate = false;
          throw new Error('injected order-write failure');
        }
        let document = records.find((item) => matches(item, filter));
        if (!document && options.upsert) {
          document = { _id: filter._id };
          records.push(document);
          for (const [path, value] of Object.entries(update.$setOnInsert || {})) {
            assignPath(document, path, value);
          }
        }
        if (!document) return { matchedCount: 0, modifiedCount: 0 };
        for (const [path, value] of Object.entries(update.$set || {})) {
          assignPath(document, path, value);
        }
        for (const path of Object.keys(update.$unset || {})) unsetPath(document, path);
        for (const [path, amount] of Object.entries(update.$inc || {})) {
          assignPath(document, path, (pathValue(document, path) || 0) + amount);
        }
        for (const [path, value] of Object.entries(update.$push || {})) {
          const current = pathValue(document, path) || [];
          assignPath(document, path, [...current, clone(value)]);
        }
        return { matchedCount: 1, modifiedCount: 1 };
      },
      async updateMany(filter, update) {
        let modifiedCount = 0;
        for (const document of records.filter((item) => matches(item, filter))) {
          for (const [path, value] of Object.entries(update.$set || {})) {
            assignPath(document, path, value);
          }
          modifiedCount += 1;
        }
        return { matchedCount: modifiedCount, modifiedCount };
      },
      async insertOne(document) {
        if (name === 'ledgerEntries'
          && records.some((item) => valuesEqual(item.order, document.order)
            && item.type === document.type)) {
          const error = new Error('duplicate key');
          error.code = 11000;
          throw error;
        }
        const insertedId = document._id || new ObjectId();
        records.push({ ...clone(document), _id: insertedId });
        return { insertedId };
      },
      async deleteOne(filter) {
        const index = records.findIndex((item) => matches(item, filter));
        if (index < 0) return { deletedCount: 0 };
        records.splice(index, 1);
        return { deletedCount: 1 };
      },
      find(filter = {}) {
        const cursor = {
          limit() { return this; },
          project() { return this; },
          async toArray() {
            return records.filter((item) => matches(item, filter)).map(clone);
          },
        };
        return cursor;
      },
      async countDocuments(filter = {}) {
        return records.filter((item) => matches(item, filter)).length;
      },
      async findOneAndUpdate(filter, update, options = {}) {
        let document = records.find((item) => matches(item, filter));
        if (!document && options.upsert) {
          document = { _id: filter._id };
          records.push(document);
          for (const [path, value] of Object.entries(update.$setOnInsert || {})) {
            assignPath(document, path, value);
          }
        }
        if (!document) return null;
        for (const [path, value] of Object.entries(update.$set || {})) {
          assignPath(document, path, value);
        }
        for (const [path, amount] of Object.entries(update.$inc || {})) {
          assignPath(document, path, (pathValue(document, path) || 0) + amount);
        }
        return clone(document);
      },
      get records() { return records; },
    };
  }

  return {
    collection,
    data,
    failures,
  };
}

function deliveryDb() {
  return createMemoryDb({
    orders: [{
      _id: 'order-1',
      status: 'on_the_way',
      assignedCourierId: 'courier-1',
      merchantId: 'merchant-1',
      total: 145,
    }],
    couriers: [{
      _id: 'courier-1',
      status: 'busy',
      activeOrderId: 'order-1',
    }],
    ledgerEntries: [],
  });
}

test('concurrent delivery transitions create one cash-in and release the assigned courier', async () => {
  const db = deliveryDb();
  const attempts = await Promise.allSettled([
    updateOrderStatus('order-1', 'delivered', 'courier', 'courier-1', undefined, db, { deliveryProofVerified: true }),
    updateOrderStatus('order-1', 'delivered', 'courier', 'courier-1', undefined, db, { deliveryProofVerified: true }),
  ]);

  assert.equal(attempts.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(db.data.orders[0].status, 'delivered');
  assert.equal(db.data.orders[0].paymentStatus, 'paid');
  assert.equal(db.data.ledgerEntries.length, 4);
  assert.ok(db.data.ledgerEntries.every((entry) => entry.finalized));
  assert.equal(db.data.couriers[0].status, 'available');
  assert.equal(db.data.couriers[0].activeOrderId, undefined);
  assert.equal(db.data.orders[0].pendingEffects.delivery, undefined);
  assert.equal(db.data.orders[0].pendingEffects.courierRelease, undefined);
});

test('delivery recovery completes after a failure between ledger insertion and order update', async () => {
  const db = deliveryDb();
  db.failures.beforeDeliveredUpdate = true;

  await assert.rejects(
    updateOrderStatus('order-1', 'delivered', 'courier', 'courier-1', undefined, db, { deliveryProofVerified: true }),
    /injected order-write failure/
  );
  assert.equal(db.data.orders[0].status, 'on_the_way');
  assert.equal(db.data.ledgerEntries.length, 4);
  assert.ok(db.data.ledgerEntries.every((entry) => !entry.finalized));

  await recoverPendingOrderEffects(db);
  assert.equal(db.data.orders[0].status, 'delivered');
  assert.equal(db.data.ledgerEntries.length, 4);
  assert.ok(db.data.ledgerEntries.every((entry) => entry.finalized));
  assert.equal(db.data.couriers[0].status, 'available');
});

test('cancellation durably releases only the courier assigned to that order', async () => {
  const db = createMemoryDb({
    orders: [{
      _id: 'order-1',
      status: 'accepted',
      assignedCourierId: 'courier-1',
      merchantId: 'merchant-1',
      total: 145,
    }],
    couriers: [{
      _id: 'courier-1',
      status: 'busy',
      activeOrderId: 'order-1',
    }],
    ledgerEntries: [],
  });

  const order = await updateOrderStatus(
    'order-1',
    'cancelled',
    'merchant',
    'merchant-1',
    undefined,
    db
  );
  assert.equal(order.status, 'cancelled');
  assert.equal(db.data.couriers[0].status, 'available');
  assert.equal(db.data.orders[0].pendingEffects.courierRelease, undefined);
});

test('courier release recovery never releases a courier already assigned elsewhere', async () => {
  const db = createMemoryDb({
    orders: [{
      _id: 'order-1',
      status: 'cancelled',
      assignedCourierId: 'courier-1',
      pendingEffects: {
        courierRelease: {
          operationId: 'release-1',
          orderId: 'order-1',
          courierId: 'courier-1',
        },
      },
    }],
    couriers: [{
      _id: 'courier-1',
      status: 'busy',
      activeOrderId: 'order-2',
    }],
    ledgerEntries: [],
  });

  await assert.rejects(
    processPendingOrderEffects('order-1', db),
    { statusCode: 409 }
  );
  assert.equal(db.data.couriers[0].status, 'busy');
  assert.equal(db.data.couriers[0].activeOrderId, 'order-2');
  assert.equal(db.data.orders[0].pendingEffects.courierRelease.operationId, 'release-1');
});

test('availability toggle while busy does not overwrite the busy assignment', async () => {
  const db = deliveryDb();
  const courier = await updateCourierAvailability('courier-1', true, db);
  assert.equal(courier.status, 'busy');
  assert.equal(db.data.couriers[0].status, 'busy');
  assert.equal(db.data.couriers[0].activeOrderId, 'order-1');
});

test('delivery finalization heals a courier left available with this active order', async () => {
  const db = deliveryDb();
  db.data.couriers[0].status = 'available';
  const order = await updateOrderStatus(
    'order-1', 'delivered', 'courier', 'courier-1', undefined, db,
    { deliveryProofVerified: true }
  );
  assert.equal(order.status, 'delivered');
  assert.equal(db.data.couriers[0].status, 'available');
  assert.equal(db.data.couriers[0].activeOrderId, undefined);
  assert.equal(db.data.orders[0].pendingEffects.courierRelease, undefined);
  await recoverPendingOrderEffects(db);
});

test('concurrent settlement attempts have exactly one winner', async () => {
  const id = new ObjectId();
  const db = createMemoryDb({
    ledgerEntries: [{ _id: id, status: 'pending', finalized: true }],
  });
  const results = await Promise.allSettled([
    settleLedgerEntry(String(id), 'admin-1', db),
    settleLedgerEntry(String(id), 'admin-2', db),
  ]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(db.data.ledgerEntries[0].status, 'settled');
});

test('a cash-in entry cannot be settled until delivery finalization is complete', async () => {
  const id = new ObjectId();
  const db = createMemoryDb({
    ledgerEntries: [{ _id: id, status: 'pending', finalized: false }],
  });
  await assert.rejects(
    settleLedgerEntry(String(id), 'admin-1', db),
    { statusCode: 409 }
  );
  assert.equal(db.data.ledgerEntries[0].status, 'pending');
});

test('shared login buckets enforce one limit across limiter instances', async () => {
  const db = createMemoryDb();
  const first = createMongoLoginRateLimiter(() => db);
  const second = createMongoLoginRateLimiter(() => db);
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const limiter = attempt % 2 ? first : second;
    assert.equal(await limiter.consume('192.0.2.10', 1000), 0);
  }
  assert.equal(await first.consume('192.0.2.10', 1000), 899);
  await second.reset('192.0.2.10', 1000);
  assert.equal(await first.consume('192.0.2.10', 1000), 0);
});

test('routing fails closed without a confirmed provider budget and does not authorize an API call', async () => {
  await assert.rejects(
    authorizeRoutingRequest(createMemoryDb(), {}),
    (error) => error.code === 'ROUTING_BUDGET_NOT_CONFIGURED' && error.statusCode === 503
  );

  const db = createMemoryDb();
  const env = {
    OPENROUTESERVICE_GLOBAL_BUDGET: '1',
    OPENROUTESERVICE_BUDGET_WINDOW_MS: '60000',
  };
  await authorizeRoutingRequest(db, env);
  await assert.rejects(
    authorizeRoutingRequest(db, env),
    (error) => error.code === 'ROUTING_BUDGET_EXHAUSTED'
  );
  assert.equal(db.data.rateLimits.length, 1);
});

test('shared rate-limit storage errors fail closed', async () => {
  const db = {
    collection() {
      return {
        async findOneAndUpdate() {
          throw new Error('storage unavailable');
        },
      };
    },
  };
  await assert.rejects(
    consumeSharedRateLimit(db, 'routing-provider', 'global', 5, 60000),
    { statusCode: 503 }
  );
});
