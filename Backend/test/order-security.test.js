const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createOrder,
  getOrderById,
  priceOrderItems,
  updateOrderStatus,
} = require('../src/services/orderService');
const { runInTransaction } = require('../src/config/database');
const {
  findNearestAvailableCourier,
  dispatchNearestCourier,
  recoverWaitingDispatches,
} = require('../src/services/dispatchService');

// The small in-memory database lets tests control dispatch races precisely.
function clone(value) {
  if (Array.isArray(value)) return value.map(clone);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clone(item)]));
}

function getPath(value, path) {
  return path.split('.').reduce((current, key) => current?.[key], value);
}

function matches(document, filter = {}) {
  return Object.entries(filter).every(([key, expected]) => {
    if (key === '$or') return expected.some((part) => matches(document, part));
    const actual = getPath(document, key);
    if (expected && typeof expected === 'object' && !Array.isArray(expected)) {
      return Object.entries(expected).every(([operator, value]) => {
        if (operator === '$exists') return (actual !== undefined) === value;
        if (operator === '$in') {
          return value.some((candidate) => (
            candidate === null ? actual === null || actual === undefined : actual === candidate
          ));
        }
        if (operator === '$ne') return actual !== value;
        return false;
      });
    }
    return actual === expected;
  });
}

function setPath(document, path, value) {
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

function createDispatchHarness(initial) {
  const data = clone(initial);
  const writes = [];
  let transactionTail = Promise.resolve();

  function collection(name) {
    return {
      async findOne(filter, options = {}) {
        const found = (data[name] || []).find((item) => matches(item, filter));
        if (!found) return null;
        const result = clone(found);
        for (const [path, included] of Object.entries(options.projection || {})) {
          if (included === 0) delete result[path];
        }
        return result;
      },
      async updateOne(filter, update, options = {}) {
        const write = {
          collection: name,
          filter: clone(filter),
          update: clone(update),
          session: options.session,
        };
        writes.push(write);
        const document = (data[name] || []).find((item) => matches(item, filter));
        if (!document) {
          write.matched = false;
          return { matchedCount: 0, modifiedCount: 0 };
        }
        write.matched = true;
        for (const [path, value] of Object.entries(update.$set || {})) {
          setPath(document, path, value);
        }
        for (const path of Object.keys(update.$unset || {})) unsetPath(document, path);
        return { matchedCount: 1, modifiedCount: 1 };
      },
      find(filter = {}) {
        const cursor = {
          project() { return this; },
          async toArray() {
            return (data[name] || []).filter((item) => matches(item, filter)).map(clone);
          },
        };
        return cursor;
      },
    };
  }

  async function runInTransaction(callback) {
    const previous = transactionTail;
    let release;
    transactionTail = new Promise((resolve) => { release = resolve; });
    await previous;
    const before = clone(data);
    try {
      return await callback({});
    } catch (error) {
      for (const key of Object.keys(data)) delete data[key];
      Object.assign(data, before);
      throw error;
    } finally {
      release();
    }
  }

  return { db: { collection }, data, writes, runInTransaction };
}

function dispatchOrder(overrides = {}) {
  return {
    _id: 'order-1',
    status: 'searching_courier',
    dispatchState: 'waiting',
    dispatchCycle: 0,
    merchantId: 'merchant-01',
    ...overrides,
  };
}

function dispatchCourier(id = 'courier-01', overrides = {}) {
  return {
    _id: id,
    area: 'وسط البلد',
    status: 'available',
    location: { coordinates: [31.2358, 30.0445] },
    ...overrides,
  };
}

function dispatchMerchant() {
  return {
    _id: 'merchant-01',
    area: 'وسط البلد',
    location: { coordinates: [31.2357, 30.0444] },
  };
}

function dispatchStatusUpdater(data) {
  return async (id, status) => {
    const order = data.orders.find((item) => item._id === id);
    if (status === 'searching_courier' && order.status === 'ready') {
      order.status = status;
      order.dispatchState = 'waiting';
      order.dispatchCycle = Number.isSafeInteger(order.dispatchCycle)
        ? order.dispatchCycle
        : 0;
    } else if (status === 'searching_courier' && order.status === 'rejected') {
      order.status = status;
      order.assignedCourierId = null;
      order.dispatchCycle = (Number.isSafeInteger(order.dispatchCycle)
        ? order.dispatchCycle
        : 0) + 1;
      order.dispatchState = 'waiting';
    }
    return clone(order);
  };
}

test('order item names and prices are resolved from the merchant catalog', () => {
  const catalog = [
    { id: 'product-1', name: 'Catalog item', price: 125 },
  ];
  const items = priceOrderItems(catalog, [{
    productId: 'product-1',
    name: 'Forged name',
    price: 0,
    quantity: 2,
  }]);

  assert.deepEqual(items, [{
    productId: 'product-1',
    name: 'Catalog item',
    price: 125,
    quantity: 2,
  }]);
});

test('unknown, duplicate, or invalid-quantity items are rejected', () => {
  const catalog = [{ id: 'product-1', name: 'Catalog item', price: 125 }];
  assert.throws(() => priceOrderItems(catalog, [{
    productId: 'not-in-catalog',
    quantity: 1,
  }]), { statusCode: 400 });
  assert.throws(() => priceOrderItems(catalog, [
    { productId: 'product-1', quantity: 1 },
    { productId: 'product-1', quantity: 2 },
  ]), { statusCode: 400 });
  assert.throws(() => priceOrderItems(catalog, [{
    productId: 'product-1',
    quantity: 0,
  }]), { statusCode: 400 });
});

test('concurrent dispatch attempts commit only one assignment for an order', async () => {
  const harness = createDispatchHarness({
    orders: [dispatchOrder()],
    couriers: [dispatchCourier()],
    merchants: [dispatchMerchant()],
  });
  const updateStatus = dispatchStatusUpdater(harness.data);
  const dependencies = { runInTransaction: harness.runInTransaction };

  const results = await Promise.all([
    dispatchNearestCourier('order-1', updateStatus, [], harness.db, dependencies),
    dispatchNearestCourier('order-1', updateStatus, [], harness.db, dependencies),
  ]);

  assert.equal(harness.data.orders[0].status, 'assigned');
  assert.equal(harness.data.orders[0].dispatchOperationId, 'dispatch:order-1:0');
  assert.equal(harness.data.couriers[0].status, 'busy');
  assert.equal(harness.data.couriers[0].assignmentOperationId, 'dispatch:order-1:0');
  assert.equal(String(harness.data.couriers[0].activeOrderId), 'order-1');
  assert.deepEqual(results[0], results[1]);
  assert.ok(harness.writes.every((write) => write.session));
  assert.equal(
    harness.writes.filter((write) => write.collection === 'orders' && write.matched).length,
    1
  );
  assert.equal(
    harness.writes.filter((write) => write.collection === 'couriers' && write.matched).length,
    1
  );
});

test('transaction helper passes the session and closes it after success or failure', async () => {
  const events = [];
  let transactionSession;
  const client = {
    startSession() {
      transactionSession = {
        async withTransaction(callback, options) {
          events.push({ type: 'transaction', options });
          return callback();
        },
        async endSession() {
          events.push({ type: 'end' });
        },
      };
      return transactionSession;
    },
  };

  const result = await runInTransaction((session) => {
    assert.equal(session, transactionSession);
    return 'done';
  }, client);

  assert.equal(result, 'done');
  assert.deepEqual(events.map((event) => event.type), ['transaction', 'end']);
  assert.deepEqual(events[0].options, {
    readPreference: 'primary',
    readConcern: { level: 'snapshot' },
    writeConcern: { w: 'majority' },
  });

  await assert.rejects(
    runInTransaction(() => { throw new Error('transaction callback failed'); }, client),
    /transaction callback failed/
  );
  assert.equal(events.at(-1).type, 'end');
});

test('dispatch transaction revalidates a candidate that became busy after ranking', async () => {
  const harness = createDispatchHarness({
    orders: [dispatchOrder()],
    couriers: [dispatchCourier()],
    merchants: [dispatchMerchant()],
  });
  const updateStatus = dispatchStatusUpdater(harness.data);
  const runInTransaction = async (callback) => {
    Object.assign(harness.data.couriers[0], {
      status: 'busy',
      activeOrderId: 'other-order',
    });
    return harness.runInTransaction(callback);
  };

  await assert.rejects(
    dispatchNearestCourier('order-1', updateStatus, [], harness.db, { runInTransaction }),
    (error) => error.code === 'NO_AVAILABLE_COURIER'
  );
  assert.equal(harness.data.orders[0].status, 'searching_courier');
  assert.equal(harness.data.orders[0].dispatchState, 'waiting');
  assert.equal(harness.data.couriers[0].activeOrderId, 'other-order');
  assert.equal(harness.data.couriers[0].assignmentOperationId, undefined);
});

test('dispatch transaction aborts when the order becomes terminal after candidate ranking', async () => {
  const harness = createDispatchHarness({
    orders: [dispatchOrder()],
    couriers: [dispatchCourier()],
    merchants: [dispatchMerchant()],
  });
  const updateStatus = dispatchStatusUpdater(harness.data);
  const runInTransaction = async (callback) => {
    const order = harness.data.orders[0];
    order.status = 'cancelled';
    delete order.dispatchState;
    return harness.runInTransaction(callback);
  };

  await assert.rejects(
    dispatchNearestCourier('order-1', updateStatus, [], harness.db, { runInTransaction }),
    (error) => error.statusCode === 409
  );
  assert.equal(harness.data.orders[0].status, 'cancelled');
  assert.equal(harness.data.couriers[0].status, 'available');
  assert.equal(harness.data.couriers[0].activeOrderId, undefined);
});

test('transaction callback retries reuse the same dispatch operation ID', async () => {
  const harness = createDispatchHarness({
    orders: [dispatchOrder()],
    couriers: [dispatchCourier()],
    merchants: [dispatchMerchant()],
  });
  const before = clone(harness.data);
  const observedIds = [];
  let callbackRuns = 0;
  const retryingRunner = async (callback) => {
    const first = await callback({});
    observedIds.push(harness.data.orders[0].dispatchOperationId);
    for (const key of Object.keys(harness.data)) delete harness.data[key];
    Object.assign(harness.data, clone(before));
    callbackRuns += 1;
    const second = await callback({});
    observedIds.push(harness.data.orders[0].dispatchOperationId);
    return second || first;
  };

  await dispatchNearestCourier(
    'order-1',
    dispatchStatusUpdater(harness.data),
    [],
    harness.db,
    { runInTransaction: retryingRunner }
  );

  assert.equal(callbackRuns, 1);
  assert.deepEqual(observedIds, ['dispatch:order-1:0', 'dispatch:order-1:0']);
  assert.equal(harness.data.couriers[0].assignmentOperationId, 'dispatch:order-1:0');
});

test('unknown commit result is reconciled from matching order and courier assignments', async () => {
  const harness = createDispatchHarness({
    orders: [dispatchOrder()],
    couriers: [dispatchCourier()],
    merchants: [dispatchMerchant()],
  });
  const commitThenLoseReply = async (callback) => {
    await harness.runInTransaction(callback);
    const error = new Error('injected unknown commit result');
    error.errorLabels = ['UnknownTransactionCommitResult'];
    throw error;
  };

  const assigned = await dispatchNearestCourier(
    'order-1',
    dispatchStatusUpdater(harness.data),
    [],
    harness.db,
    { runInTransaction: commitThenLoseReply }
  );

  assert.equal(assigned.dispatchOperationId, undefined);
  assert.equal(harness.data.orders[0].dispatchOperationId, 'dispatch:order-1:0');
  assert.equal(harness.data.couriers[0].assignmentOperationId, 'dispatch:order-1:0');
  assert.equal(harness.writes.filter((write) => write.collection === 'orders').length, 1);
  assert.equal(harness.writes.filter((write) => write.collection === 'couriers').length, 1);
});

test('confirmed dispatch commit is returned even if the courier is rejected immediately afterward', async () => {
  const harness = createDispatchHarness({
    orders: [dispatchOrder()],
    couriers: [dispatchCourier()],
    merchants: [dispatchMerchant()],
  });
  const commitThenReject = async (callback) => {
    const result = await harness.runInTransaction(callback);
    const order = harness.data.orders[0];
    order.status = 'rejected';
    order.assignedCourierId = null;
    harness.data.couriers[0].status = 'available';
    delete harness.data.couriers[0].activeOrderId;
    return result;
  };

  const assigned = await dispatchNearestCourier(
    'order-1',
    dispatchStatusUpdater(harness.data),
    [],
    harness.db,
    { runInTransaction: commitThenReject }
  );

  assert.equal(assigned.status, 'assigned');
  assert.equal(assigned.assignedCourierId, 'courier-01');
  assert.equal(harness.data.orders[0].status, 'rejected');
});

test('mismatched assignment metadata after an unknown commit never reports success', async () => {
  const mutateAssignment = (harness, mismatch) => {
    if (mismatch === 'order-operation') {
      harness.data.orders[0].dispatchOperationId = 'dispatch:other-order:0';
    } else if (mismatch === 'courier-operation') {
      harness.data.couriers[0].assignmentOperationId = 'dispatch:other-order:0';
    } else {
      harness.data.couriers[0].activeOrderId = 'other-order';
    }
  };

  for (const mismatch of ['order-operation', 'courier-operation', 'active-order']) {
    const harness = createDispatchHarness({
      orders: [dispatchOrder()],
      couriers: [dispatchCourier()],
      merchants: [dispatchMerchant()],
    });
    const commitWithMismatch = async (callback) => {
      await harness.runInTransaction(callback);
      mutateAssignment(harness, mismatch);
      const error = new Error('injected unknown commit result');
      error.errorLabels = ['UnknownTransactionCommitResult'];
      throw error;
    };

    await assert.rejects(
      dispatchNearestCourier(
        'order-1',
        dispatchStatusUpdater(harness.data),
        [],
        harness.db,
        { runInTransaction: commitWithMismatch }
      ),
      (error) => error.statusCode === 503
    );
    assert.equal(harness.writes.filter((write) => write.collection === 'orders').length, 1);
    assert.equal(harness.writes.filter((write) => write.collection === 'couriers').length, 1);
  }
});

test('unverified unknown commit result returns retryable error without repeating writes', async () => {
  const harness = createDispatchHarness({
    orders: [dispatchOrder()],
    couriers: [dispatchCourier()],
    merchants: [dispatchMerchant()],
  });
  let callbackRuns = 0;
  const unknownBeforeWrite = async () => {
    callbackRuns += 1;
    const error = new Error('injected unknown commit result');
    error.errorLabels = ['UnknownTransactionCommitResult'];
    throw error;
  };

  await assert.rejects(
    dispatchNearestCourier(
      'order-1',
      dispatchStatusUpdater(harness.data),
      [],
      harness.db,
      { runInTransaction: unknownBeforeWrite }
    ),
    (error) => error.statusCode === 503
  );
  assert.equal(callbackRuns, 1);
  assert.equal(harness.writes.length, 0);
  assert.equal(harness.data.couriers[0].status, 'available');
});

test('waiting-order scanner recovers safe legacy orders and excludes terminal and pending-effect orders', async () => {
  const harness = createDispatchHarness({
    orders: [
      dispatchOrder({ _id: 'waiting-with-effect', pendingEffects: { delivery: {} } }),
      dispatchOrder({ _id: 'cancelled', status: 'cancelled' }),
      dispatchOrder({ _id: 'rejected', status: 'rejected' }),
      { _id: 'legacy', status: 'searching_courier', merchantId: 'merchant-01' },
      dispatchOrder({ _id: 'assigned', status: 'assigned', dispatchState: undefined }),
    ],
    couriers: [dispatchCourier()],
    merchants: [dispatchMerchant()],
  });
  let transactionCalls = 0;

  await recoverWaitingDispatches(harness.db, {
    runInTransaction: async (callback) => {
      transactionCalls += 1;
      return harness.runInTransaction(callback);
    },
    updateOrderStatus: dispatchStatusUpdater(harness.data),
  });

  assert.equal(transactionCalls, 1);
  assert.equal(harness.data.orders.find((order) => order._id === 'legacy').status, 'assigned');
  assert.equal(harness.data.orders.find((order) => order._id === 'cancelled').status, 'cancelled');
  assert.equal(harness.data.orders.find((order) => order._id === 'waiting-with-effect').status, 'searching_courier');
  assert.deepEqual(
    harness.data.orders.find((order) => order._id === 'waiting-with-effect').pendingEffects,
    { delivery: {} }
  );
});

test('scanner no longer selects an order after successful assignment', async () => {
  const harness = createDispatchHarness({
    orders: [dispatchOrder()],
    couriers: [dispatchCourier()],
    merchants: [dispatchMerchant()],
  });
  const dependencies = {
    runInTransaction: harness.runInTransaction,
    updateOrderStatus: dispatchStatusUpdater(harness.data),
  };

  await dispatchNearestCourier('order-1', dependencies.updateOrderStatus, [], harness.db, dependencies);
  await recoverWaitingDispatches(harness.db, {
    ...dependencies,
    runInTransaction: async () => {
      throw new Error('assigned order must not enter a transaction');
    },
  });

  assert.equal(harness.data.orders[0].dispatchState, undefined);
  assert.equal(harness.data.orders[0].status, 'assigned');
});

test('scanner continues processing eligible orders after one order fails', async () => {
  const harness = createDispatchHarness({
    orders: [
      dispatchOrder({ _id: 'order-fails' }),
      dispatchOrder({ _id: 'order-succeeds' }),
    ],
    couriers: [dispatchCourier()],
    merchants: [dispatchMerchant()],
  });
  let transactionCalls = 0;
  const originalConsoleError = console.error;
  console.error = () => {};
  try {
    await recoverWaitingDispatches(harness.db, {
      runInTransaction: async (callback) => {
        transactionCalls += 1;
        if (transactionCalls === 1) throw new Error('injected order failure');
        return harness.runInTransaction(callback);
      },
      updateOrderStatus: dispatchStatusUpdater(harness.data),
    });
  } finally {
    console.error = originalConsoleError;
  }

  assert.equal(transactionCalls, 2);
  assert.equal(harness.data.orders[0].status, 'searching_courier');
  assert.equal(harness.data.orders[1].status, 'assigned');
});

test('legacy searching order without waiting marker is recovered safely', async () => {
  const legacy = dispatchOrder({ assignedCourierId: null });
  delete legacy.dispatchState;
  const harness = createDispatchHarness({
    orders: [legacy],
    couriers: [dispatchCourier('courier-01', {
      activeOrderId: null,
      dispatchClaim: null,
      releaseReceipt: null,
      locationUpdatedAt: new Date(),
    })],
    merchants: [dispatchMerchant()],
  });

  await recoverWaitingDispatches(harness.db, {
    runInTransaction: harness.runInTransaction,
    updateOrderStatus: dispatchStatusUpdater(harness.data),
  });

  assert.equal(harness.data.orders[0].status, 'assigned');
  assert.equal(harness.data.orders[0].assignedCourierId, 'courier-01');
  assert.equal(harness.data.couriers[0].status, 'busy');
  assert.equal(harness.data.couriers[0].activeOrderId, 'order-1');
});

test('rejection-triggered dispatch excludes the rejecting courier and stays recoverable', async () => {
  const harness = createDispatchHarness({
    orders: [dispatchOrder({
      status: 'rejected',
      dispatchState: 'waiting',
      dispatchCycle: 3,
      assignedCourierId: 'courier-rejecting',
    })],
    couriers: [
      dispatchCourier('courier-rejecting'),
      dispatchCourier('courier-next', {
        location: { coordinates: [31.24, 30.05] },
      }),
    ],
    merchants: [dispatchMerchant()],
  });
  const updateStatus = dispatchStatusUpdater(harness.data);

  const result = await dispatchNearestCourier(
    'order-1',
    updateStatus,
    ['courier-rejecting'],
    harness.db,
    { runInTransaction: harness.runInTransaction }
  );

  assert.equal(result.assignedCourierId, 'courier-next');
  assert.equal(harness.data.orders[0].dispatchCycle, 4);
  assert.equal(harness.data.orders[0].dispatchState, undefined); // assignment clears waiting
  assert.ok(harness.data.orders[0].offerExpiresAt);
  assert.equal(harness.data.couriers[0].status, 'available');
  assert.equal(harness.data.couriers[0].activeOrderId, undefined);
  assert.equal(harness.data.couriers[1].assignmentOperationId, 'dispatch:order-1:4');
});

test('initial dispatch and rejection requeue both add the waiting marker', async () => {
  const readyHarness = createDispatchHarness({
    orders: [dispatchOrder({ status: 'ready', dispatchState: undefined })],
    couriers: [],
    merchants: [],
  });
  await updateOrderStatus(
    'order-1',
    'searching_courier',
    'system',
    undefined,
    undefined,
    readyHarness.db
  );
  assert.equal(readyHarness.data.orders[0].dispatchState, 'waiting');
  assert.equal(readyHarness.data.orders[0].dispatchCycle, 0);

  const rejectedHarness = createDispatchHarness({
    orders: [dispatchOrder({
      status: 'rejected',
      dispatchState: 'waiting',
      dispatchCycle: 3,
      assignedCourierId: 'courier-1',
    })],
    couriers: [],
    merchants: [],
  });
  await updateOrderStatus(
    'order-1',
    'searching_courier',
    'system',
    undefined,
    undefined,
    rejectedHarness.db
  );
  assert.equal(rejectedHarness.data.orders[0].status, 'searching_courier');
  assert.equal(rejectedHarness.data.orders[0].dispatchCycle, 4);
  assert.equal(rejectedHarness.data.orders[0].dispatchState, 'waiting');
});

test('new order with no available courier keeps the existing waiting response shape', async () => {
  let insertedOrder;
  const db = {
    collection(name) {
      if (name === 'merchants') {
        return {
          async findOne() {
            return { products: [{ id: 'product-1', name: 'Item', price: 10 }] };
          },
        };
      }
      if (name === 'orders') {
        return {
          async insertOne(order) {
            insertedOrder = { ...clone(order), _id: 'order-no-courier' };
            return { insertedId: insertedOrder._id };
          },
          async findOne(filter, options = {}) {
            if (filter._id !== insertedOrder._id) return null;
            const result = clone(insertedOrder);
            for (const [key, included] of Object.entries(options.projection || {})) {
              if (included === 0) delete result[key];
            }
            return result;
          },
        };
      }
      throw new Error(`Unexpected collection: ${name}`);
    },
  };
  const updateStatus = async (_id, status) => {
    insertedOrder.status = status;
    if (status === 'searching_courier') {
      insertedOrder.dispatchState = 'waiting';
      insertedOrder.dispatchCycle = 0;
    }
    return insertedOrder;
  };
  const result = await createOrder({
    merchantId: 'merchant-01',
    customerDetails: { name: 'Customer', phone: '01001234567' },
    deliveryAddress: {
      governorate: 'cairo',
      area: 'وسط البلد',
      street: 'Talaat Harb Street',
      location: { coordinates: [31.2357, 30.0444] },
    },
    items: [{ productId: 'product-1', quantity: 1 }],
    quoteToken: 'validated-by-service',
  }, {
    db,
    confirmQuote: async () => ({
      distanceMeters: 1000,
      distanceKm: 1,
      baseFee: 30,
      pricePerKm: 5,
      deliveryFee: 35,
    }),
    updateOrderStatus: updateStatus,
    dispatchNearestCourier: async (id) => {
      await updateStatus(id, 'searching_courier');
      const error = new Error('No courier available');
      error.code = 'NO_AVAILABLE_COURIER';
      throw error;
    },
  });

  assert.equal(result.order.status, 'searching_courier');
  assert.equal(result.order.dispatchState, undefined);
  assert.equal(typeof result.trackingToken, 'string');
  assert.equal(insertedOrder.dispatchState, 'waiting');
});

test('Cairo dispatch excludes Giza couriers and interprets stored coordinates as longitude-latitude', async () => {
  const gizaCourier = {
    _id: 'courier-giza',
    area: 'الشيخ زايد',
    status: 'available',
    location: { coordinates: [31.2357, 30.0444] },
  };
  const cairoCourier = {
    _id: 'courier-cairo',
    area: 'وسط البلد',
    status: 'available',
    location: { coordinates: [31.2358, 30.0445] },
  };
  const db = {
    collection(name) {
      if (name === 'merchants') {
        return {
          async findOne() {
            return {
              area: 'وسط البلد',
              location: { coordinates: [31.2357, 30.0444] },
            };
          },
        };
      }
      if (name === 'orders') {
        return {
          find() {
            return {
              project() { return this; },
              async toArray() { return []; },
            };
          },
        };
      }
      if (name === 'couriers') {
        return {
          find() {
            return { async toArray() { return [gizaCourier, cairoCourier]; } };
          },
        };
      }
      throw new Error(`Unexpected collection: ${name}`);
    },
  };

  const selected = await findNearestAvailableCourier(
    { merchantId: 'merchant-01' },
    [],
    db
  );
  assert.equal(selected.courier._id, 'courier-cairo');
  assert.equal(gizaCourier.status, 'available');
});

test('candidate ranking excludes couriers with legacy claims or incompatible release receipts', async () => {
  const claimed = dispatchCourier('claimed', { dispatchClaim: { claimId: 'legacy-claim' } });
  const releasing = dispatchCourier('releasing', { releaseReceipt: { operationId: 'release-1' } });
  const active = dispatchCourier('active', { activeOrderId: 'order-other' });
  const available = dispatchCourier('available', {
    activeOrderId: null,
    dispatchClaim: null,
    releaseReceipt: null,
  });
  const db = {
    collection(name) {
      if (name === 'merchants') return { async findOne() { return dispatchMerchant(); } };
      if (name === 'orders') {
        return { find() { return { project() { return this; }, async toArray() { return []; } }; } };
      }
      if (name === 'couriers') {
        return { find() { return { async toArray() { return [claimed, releasing, active, available]; } }; } };
      }
      throw new Error(`Unexpected collection: ${name}`);
    },
  };

  const selected = await findNearestAvailableCourier(dispatchOrder(), [], db);
  assert.equal(selected.courier._id, 'available');
  assert.deepEqual(claimed.dispatchClaim, { claimId: 'legacy-claim' });
  assert.deepEqual(releasing.releaseReceipt, { operationId: 'release-1' });
});

test('new orders store only backend-calculated fees and the applied pricing snapshot', async () => {
  let insertedOrder;
  const db = {
    collection(name) {
      if (name === 'merchants') {
        return {
          async findOne() {
            return {
              products: [{ id: 'product-1', name: 'Catalog item', price: 125 }],
            };
          },
        };
      }
      if (name === 'orders') {
        return {
          async insertOne(order) {
            insertedOrder = order;
            return { insertedId: 'order-1' };
          },
        };
      }
      throw new Error(`Unexpected collection: ${name}`);
    },
  };

  const result = await createOrder({
    merchantId: 'merchant-01',
    customerDetails: { name: 'Customer', phone: '01001234567', role: 'admin' },
    deliveryAddress: {
      governorate: 'cairo',
      area: 'وسط البلد',
      street: 'Talaat Harb Street',
      location: { coordinates: [31.2357, 30.0444] },
    },
    items: [{ productId: 'product-1', quantity: 2 }],
    deliveryFee: 0,
    distanceKm: 0,
    quoteToken: 'validated-by-service',
  }, {
    db,
    confirmQuote: async () => ({
      distanceMeters: 1000,
      distanceKm: 1,
      baseFee: 30,
      pricePerKm: 5,
      deliveryFee: 35,
    }),
    updateOrderStatus: async () => ({}),
    dispatchNearestCourier: async () => ({ _id: 'order-1', status: 'assigned' }),
  });

  assert.equal(insertedOrder.deliveryFee, 35);
  assert.equal(insertedOrder.total, 285);
  assert.deepEqual(insertedOrder.pricingSnapshot, {
    distanceMeters: 1000,
    distanceKm: 1,
    baseFee: 30,
    pricePerKm: 5,
    deliveryFee: 35,
    deliveryFeeCents: 3500,
    pricingMode: 'routing',
  });
  assert.deepEqual(insertedOrder.customerDetails, { name: 'Customer', phone: '01001234567' });
  assert.deepEqual(result.order, { _id: 'order-1', status: 'assigned' });
});

test('order insertion does not occur when the route quote fails confirmation', async () => {
  let inserted = false;
  const db = {
    collection(name) {
      if (name === 'merchants') {
        return {
          async findOne() {
            return { products: [{ id: 'product-1', name: 'Item', price: 10 }] };
          },
        };
      }
      if (name === 'orders') {
        return {
          async insertOne() {
            inserted = true;
            return { insertedId: 'unexpected' };
          },
        };
      }
      throw new Error(`Unexpected collection: ${name}`);
    },
  };

  await assert.rejects(
    createOrder({
      merchantId: 'merchant-01',
      customerDetails: { name: 'Customer', phone: '01001234567' },
      deliveryAddress: {
        governorate: 'cairo',
        area: 'وسط البلد',
        street: 'Talaat Harb Street',
        location: { coordinates: [31.2357, 30.0444] },
      },
      items: [{ productId: 'product-1', quantity: 1 }],
      quoteToken: 'stale',
    }, {
      db,
      confirmQuote: async () => {
        const error = new Error('Review the updated quote');
        error.statusCode = 409;
        throw error;
      },
    }),
    { statusCode: 409 }
  );
  assert.equal(inserted, false);
});

test('historical orders without pricing snapshots remain readable unchanged', async () => {
  const historicalOrder = {
    _id: 'historical-order',
    deliveryFee: 25,
    deliveryAddress: { street: 'Old street', city: 'Old district' },
  };
  const db = {
    collection(name) {
      assert.equal(name, 'orders');
      return {
        async findOne(filter) {
          assert.equal(filter._id, 'historical-order');
          return historicalOrder;
        },
      };
    },
  };

  assert.deepEqual(await getOrderById('historical-order', db), historicalOrder);
});
