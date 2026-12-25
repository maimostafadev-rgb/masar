// غرفة العمليات: ملخص وفلاتر وإعادة إسناد وإلغاء إداري مع سجل تدقيق.
// البيانات المعروضة تشغيلية فقط، من غير كشف كود التسليم أو أسرار التتبع.
const { ObjectId } = require('mongodb');
const { getDB } = require('../config/database');
const { getConfig } = require('../config/env');
const { HttpError } = require('../utils/httpError');
const { ACTIVE_ORDER_STATUSES, STATUS } = require('../utils/orderState');
const { writeAuditLog } = require('./auditService');
const { freshCourierLocation } = require('./courierService');

function isDelayed(order, now = Date.now()) {
  if ([STATUS.DELIVERED, STATUS.CANCELLED].includes(order.status)) return false;
  const since = new Date(order.readyAt || order.assignedAt || order.createdAt).getTime();
  return Number.isFinite(since)
    && since <= now - getConfig().operationsDelayMinutes * 60_000;
}

async function getOperationsSummary(db = getDB()) {
  const [orders, couriers] = await Promise.all([
    db.collection('orders').find({
      status: { $in: ACTIVE_ORDER_STATUSES },
    }).toArray(),
    db.collection('couriers').find({}).toArray(),
  ]);
  const byStatus = {};
  for (const order of orders) byStatus[order.status] = (byStatus[order.status] || 0) + 1;
  return {
    activeOrders: orders.length,
    byStatus,
    delayed: orders.filter((order) => isDelayed(order)).length,
    unassigned: orders.filter((order) => order.status === STATUS.SEARCHING_COURIER).length,
    couriers: {
      available: couriers.filter((courier) => courier.status === 'available').length,
      busy: couriers.filter((courier) => courier.status === 'busy').length,
      offline: couriers.filter((courier) => courier.status === 'offline').length,
      withFreshLocation: couriers.filter((courier) => freshCourierLocation(courier)).length,
    },
  };
}

async function listOperationsOrders(filters = {}, db = getDB()) {
  const { listOrders } = require('./orderService');
  const orders = await listOrders({
    page: filters.page,
    limit: filters.limit,
    status: filters.status,
    delayed: filters.delayed,
    unassigned: filters.unassigned,
  }, db);
  const courierIds = [...new Set(orders.map((order) => order.assignedCourierId).filter(Boolean).map(String))];
  const merchantIds = [...new Set(orders.map((order) => order.merchantId).filter(Boolean).map(String))];
  const [couriers, merchants] = await Promise.all([
    courierIds.length
      ? db.collection('couriers').find({ _id: { $in: courierIds } }).toArray()
      : [],
    merchantIds.length
      ? db.collection('merchants').find({ _id: { $in: merchantIds } }).toArray()
      : [],
  ]);
  const courierById = new Map(couriers.map((courier) => [String(courier._id), courier]));
  const merchantById = new Map(merchants.map((merchant) => [String(merchant._id), merchant]));
  const enriched = orders.map((order) => {
    const courier = courierById.get(String(order.assignedCourierId));
    const live = courier ? freshCourierLocation(courier) : null;
    const merchant = merchantById.get(String(order.merchantId));
    return {
      ...order,
      delayed: isDelayed(order),
      merchantLocation: merchant?.location?.coordinates
        ? { coordinates: merchant.location.coordinates }
        : null,
      customerLocation: order.deliveryAddress?.location?.coordinates
        ? { coordinates: order.deliveryAddress.location.coordinates }
        : null,
      courierLocation: live ? { coordinates: live.coordinates } : null,
      courierLocationUpdatedAt: live?.updatedAt || null,
    };
  });
  enriched.pagination = orders.pagination;
  return enriched;
}

async function reassignOrder(orderId, courierId, adminId, db = getDB(), dependencies = {}) {
  const { dispatchNearestCourier } = require('./dispatchService');
  const { updateOrderStatus } = require('./orderService');
  const _id = ObjectId.isValid(orderId) ? new ObjectId(orderId) : orderId;
  const order = await db.collection('orders').findOne({ _id });
  if (!order) throw new HttpError(404, 'Order not found');
  if (![STATUS.SEARCHING_COURIER, STATUS.ASSIGNED, STATUS.ACCEPTED].includes(order.status)) {
    throw new HttpError(409, 'Order cannot be reassigned in its current status');
  }
  const previousCourierId = order.assignedCourierId ? String(order.assignedCourierId) : null;
  if (courierId && previousCourierId === String(courierId)) {
    throw new HttpError(409, 'Courier is already assigned to this order');
  }
  if (courierId) {
    const courier = await db.collection('couriers').findOne({ _id: String(courierId) });
    if (!courier) throw new HttpError(404, 'Courier not found');
    if (courier.status !== 'available') throw new HttpError(409, 'Courier is not available');
  }
  // إعادة الإسناد تمر بنفس مسار البحث والحجز حتى لا نتجاوز فحص التوفر.
  const cycle = (Number.isSafeInteger(order.dispatchCycle) ? order.dispatchCycle : 0) + 1;
  const operationId = `admin-reassign:${String(_id)}:${cycle}`;
  const change = await db.collection('orders').updateOne(
    { _id, status: order.status },
    {
      $set: {
        status: STATUS.SEARCHING_COURIER,
        assignedCourierId: null,
        offerCourierId: null,
        offerExpiresAt: null,
        dispatchState: 'waiting',
        dispatchCycle: cycle,
        updatedAt: new Date(),
        ...(previousCourierId ? {
          'pendingEffects.courierRelease': {
            operationId,
            orderId: String(_id),
            courierId: previousCourierId,
            reason: 'admin_reassign',
          },
        } : {}),
      },
      $push: {
        statusHistory: {
          status: STATUS.SEARCHING_COURIER,
          role: 'admin',
          actorId: String(adminId),
          at: new Date(),
          reason: 'admin_reassign',
        },
      },
    }
  );
  if (!change.modifiedCount) throw new HttpError(409, 'Order changed; retry reassignment');
  const { processPendingOrderEffects } = require('./orderService');
  await processPendingOrderEffects(_id, db);
  await writeAuditLog({
    action: 'order.reassign',
    actorId: adminId,
    actorRole: 'admin',
    entityType: 'order',
    entityId: _id,
    details: { fromCourierId: previousCourierId, toCourierId: courierId || null },
  }, db);
  try {
    return await dispatchNearestCourier(
      _id,
      dependencies.updateOrderStatus || updateOrderStatus,
      previousCourierId ? [previousCourierId] : [],
      db,
      { ...dependencies, preferredCourierId: courierId || null }
    );
  } catch (error) {
    if (error.code === 'NO_AVAILABLE_COURIER') {
      const { getOrderById } = require('./orderService');
      return getOrderById(String(_id), db);
    }
    throw error;
  }
}

async function cancelOrderAsAdmin(orderId, reason, adminId, db = getDB()) {
  const cleanReason = typeof reason === 'string' ? reason.trim() : '';
  if (cleanReason.length > 500) throw new HttpError(400, 'Cancellation reason is too long');
  const { updateOrderStatus } = require('./orderService');
  return updateOrderStatus(
    orderId,
    STATUS.CANCELLED,
    'admin',
    adminId,
    undefined,
    db,
    { reason: cleanReason || 'admin_cancel' }
  );
}

module.exports = {
  cancelOrderAsAdmin,
  getOperationsSummary,
  isDelayed,
  listOperationsOrders,
  reassignOrder,
};
