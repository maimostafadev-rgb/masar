// اختبارات إعادة توليد كود التسليم: صلاحيات وملكية وحالات مقفولة،
// وإن الكود القديم يبطل والجديد يشتغل في إثبات التسليم.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { regenerateDeliveryCode } = require('../src/services/orderService');
const { verifyDeliveryCode } = require('../src/services/deliveryProofService');

const hash = (code) => crypto.createHash('sha256').update(code).digest('hex');

function fakeDb(orders) {
  const auditLogs = [];
  return {
    auditLogs,
    collection(name) {
      if (name === 'auditLogs') {
        return { async insertOne(doc) { auditLogs.push(doc); return { insertedId: 'audit-1' }; } };
      }
      return {
        async findOne(filter) {
          return orders.find((order) => String(order._id) === String(filter._id)) || null;
        },
        async updateOne(filter, update) {
          const order = orders.find((candidate) => String(candidate._id) === String(filter._id)
            && (!filter.status || filter.status.$in.includes(candidate.status))
            && (!filter.merchantId || String(candidate.merchantId) === String(filter.merchantId)));
          if (!order) return { matchedCount: 0, modifiedCount: 0 };
          Object.assign(order, update.$set || {});
          for (const [key, amount] of Object.entries(update.$inc || {})) {
            order[key] = (order[key] || 0) + amount;
          }
          for (const [key, value] of Object.entries(update.$push || {})) {
            order[key] = [...(order[key] || []), value];
          }
          return { matchedCount: 1, modifiedCount: 1 };
        },
      };
    },
  };
}

function activeOrder(overrides = {}) {
  return {
    _id: 'order-1',
    orderNumber: 'MSR-TEST-1',
    merchantId: 'merchant-01',
    status: 'on_the_way',
    deliveryCodeHash: hash('123456'),
    deliveryCodeAttempts: 4,
    statusHistory: [],
    ...overrides,
  };
}

const owner = { id: 'user-m1', role: 'merchant', profileId: 'merchant-01' };

test('owner merchant regenerates: old code dies, new code works, attempts reset', async () => {
  const order = activeOrder();
  const db = fakeDb([order]);
  const result = await regenerateDeliveryCode('order-1', owner, db);
  assert.match(result.deliveryCode, /^\d{6}$/);
  assert.notEqual(result.deliveryCode, '123456');
  assert.equal(order.deliveryCodeHash, hash(result.deliveryCode));
  assert.equal(order.deliveryCodeAttempts, 0);
  assert.ok(order.deliveryCodeRegeneratedAt instanceof Date);
  // الكود نفسه مش محفوظ في أي مكان: لا في الطلب ولا في التدقيق.
  assert.equal(JSON.stringify(order).includes(result.deliveryCode), false);
  assert.equal(JSON.stringify(db.auditLogs).includes(result.deliveryCode), false);
  assert.equal(db.auditLogs[0].action, 'delivery_code_regenerated');
  assert.equal(order.statusHistory.at(-1).reason, 'delivery_code_regenerated');
  await assert.rejects(verifyDeliveryCode(order, '123456', db), /Invalid delivery code/);
  await verifyDeliveryCode(order, result.deliveryCode, db);
});

test('admin can regenerate any active order', async () => {
  const order = activeOrder();
  const db = fakeDb([order]);
  const result = await regenerateDeliveryCode(
    'order-1', { id: 'admin-1', role: 'admin', profileId: null }, db
  );
  assert.match(result.deliveryCode, /^\d{6}$/);
  assert.equal(db.auditLogs[0].actorRole, 'admin');
});

test('other merchant, courier, and customer cannot regenerate', async () => {
  const order = activeOrder();
  const db = fakeDb([order]);
  await assert.rejects(
    regenerateDeliveryCode('order-1', { id: 'u2', role: 'merchant', profileId: 'merchant-02' }, db),
    (error) => error.statusCode === 404
  );
  await assert.rejects(
    regenerateDeliveryCode('order-1', { id: 'u3', role: 'courier', profileId: 'courier-01' }, db),
    (error) => error.statusCode === 403
  );
  await assert.rejects(
    regenerateDeliveryCode('order-1', { id: 'u4', role: 'customer', profileId: null }, db),
    (error) => error.statusCode === 403
  );
  assert.equal(order.deliveryCodeHash, hash('123456'));
});

test('delivered and cancelled orders are rejected', async () => {
  for (const status of ['delivered', 'cancelled']) {
    const order = activeOrder({ status });
    const db = fakeDb([order]);
    await assert.rejects(
      regenerateDeliveryCode('order-1', owner, db),
      (error) => error.statusCode === 409 && error.code === 'DELIVERY_CODE_ORDER_CLOSED'
    );
    assert.equal(order.deliveryCodeHash, hash('123456'));
  }
});
