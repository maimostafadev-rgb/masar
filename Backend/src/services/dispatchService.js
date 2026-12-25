// التوزيع: اختيار أقرب مندوب متاح وحجز العرض بمهلة، مع استرداد آمن
// عند الرفض أو انتهاء المهلة حتى لا يعلق الطلب أو المندوب.
const { getDB, runInTransaction } = require('../config/database');
const { getConfig } = require('../config/env');
const { STATUS } = require('../utils/orderState');
const { freshCourierLocation } = require('./courierService');
const { HttpError } = require('../utils/httpError');
const { isGizaArea, validateCoordinates } = require('../utils/location');

// Demo coordinates for Cairo areas. Real deployments can replace these values
// with live courier and merchant coordinates stored in MongoDB.
const AREA_COORDINATES = {
  'المعادي': [29.9611, 31.2643],
  'مدينة نصر': [30.0564, 31.3302],
  'مصر الجديدة': [30.0915, 31.3244],
  'الزمالك': [30.0626, 31.2197],
  'المهندسين': [30.0543, 31.2021],
  'وسط البلد': [30.0444, 31.2357],
  'شبرا': [30.0799, 31.2462],
  'حلوان': [29.8500, 31.3333],
  '6 أكتوبر': [29.9660, 30.9428],
  'الشيخ زايد': [30.0247, 30.9667],
  'التجمع الخامس': [30.0000, 31.4100],
  'الهرم': [29.9976, 31.1355],
  'فيصل': [30.0130, 31.1850],
  'عين شمس': [30.1315, 31.3347],
  'المطرية': [30.1150, 31.3100],
};

function toRadians(value) {
  return value * Math.PI / 180;
}

function toDispatchCoordinates(coordinates, label) {
  const [longitude, latitude] = validateCoordinates(coordinates, label);
  return [latitude, longitude];
}

// This straight-line estimate ranks couriers only; delivery fees use road routing.
function distanceInKm(first, second) {
  const earthRadiusKm = 6371;
  const latitudeDifference = toRadians(second[0] - first[0]);
  const longitudeDifference = toRadians(second[1] - first[1]);
  const firstLatitude = toRadians(first[0]);
  const secondLatitude = toRadians(second[0]);

  const a = Math.sin(latitudeDifference / 2) ** 2
    + Math.cos(firstLatitude) * Math.cos(secondLatitude)
      * Math.sin(longitudeDifference / 2) ** 2;

  return earthRadiusKm * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

async function findNearestAvailableCourier(order, excludedCourierIds = [], db = getDB()) {
  excludedCourierIds = [...new Set([...(order.excludedCourierIds || []), ...excludedCourierIds].map(String))];
  const merchant = await db.collection('merchants').findOne({ _id: order.merchantId });
  const activeStatuses = [STATUS.ASSIGNED, STATUS.ACCEPTED, STATUS.PICKED_UP, STATUS.ON_THE_WAY];
  const activeOrders = await db.collection('orders')
    .find({ status: { $in: activeStatuses } })
    .project({ assignedCourierId: 1 })
    .toArray();
  const activeCourierIds = activeOrders
    .map((activeOrder) => activeOrder.assignedCourierId)
    .filter(Boolean);

  // The pickup point is the merchant area. A courier location can later
  // be passed as coordinates from the mobile app or GPS field.
  if (isGizaArea(merchant?.area)) {
    throw new HttpError(422, 'Merchant is outside the active Cairo delivery area');
  }

  const pickupCoordinates = merchant?.location?.coordinates
    ? toDispatchCoordinates(merchant.location.coordinates, 'Store pickup')
    : AREA_COORDINATES[merchant?.area];

  if (!pickupCoordinates) {
    throw new HttpError(422, 'لا توجد إحداثيات للمطعم');
  }

  // Only available couriers are considered; busy and offline couriers are excluded.
  const couriers = await db.collection('couriers')
    .find({ status: 'available' })
    .toArray();

  const candidates = couriers
    .filter((courier) => !isGizaArea(courier.area))
    .filter((courier) => !activeCourierIds.map(String).includes(String(courier._id)))
    .filter((courier) => !excludedCourierIds.map(String).includes(String(courier._id)))
    // null تعني لا حجز، مثل غياب الحقل تمامًا؛ القيمة الحقيقية فقط تمنع الاختيار.
    .filter((courier) => courier.activeOrderId == null)
    .filter((courier) => courier.dispatchClaim == null)
    .filter((courier) => courier.releaseReceipt == null)
    .map((courier) => {
      const live = freshCourierLocation(courier);
      const storedCoordinates = courier.location?.coordinates;
      // الموقع الحي الحديث يتقدم على مركز المنطقة؛ الموقع القديم لا يُستخدم
      // كأنه حي، لكن مركز المنطقة يبقى fallback للديمو والحسابات القديمة.
      const coordinates = live?.coordinates || (courier.locationUpdatedAt ? null : storedCoordinates);
      const fallback = AREA_COORDINATES[courier.area];
      const selected = coordinates || fallback;
      if (!selected) return null;
      return {
        courier,
        distanceKm: distanceInKm(pickupCoordinates, toDispatchCoordinates(selected, 'Courier')),
        locationFresh: Boolean(live),
      };
    })
    .filter(Boolean)
    .sort((first, second) => Number(second.locationFresh) - Number(first.locationFresh)
      || first.distanceKm - second.distanceKm);

  if (!candidates.length) {
    const error = new HttpError(409, 'لا يوجد مندوب متاح حالياً');
    error.code = 'NO_AVAILABLE_COURIER';
    throw error;
  }

  return candidates[0];
}

function operationIdForDispatch(orderId, dispatchCycle) {
  return `dispatch:${String(orderId)}:${dispatchCycle}`;
}

function publicDispatchOrder(order) {
  if (!order) return order;
  const {
    dispatchState,
    dispatchCycle,
    dispatchOperationId,
    ...publicOrder
  } = order;
  return publicOrder;
}

function isUnknownCommitResult(error) {
  return error?.hasErrorLabel?.('UnknownTransactionCommitResult')
    || error?.errorLabels?.includes('UnknownTransactionCommitResult');
}

async function findCommittedAssignment(orderId, operationId, db = getDB()) {
  const order = await db.collection('orders').findOne({
    _id: orderId,
    dispatchOperationId: operationId,
    status: { $in: ['assigned', 'accepted', 'picked_up', 'on_the_way'] },
    assignedCourierId: { $exists: true, $ne: null },
  });
  if (!order) return null;

  const courier = await db.collection('couriers').findOne({
    _id: order.assignedCourierId,
    status: 'busy',
    activeOrderId: String(orderId),
    assignmentOperationId: operationId,
  });
  return courier ? order : null;
}

async function assignCourierTransaction({
  order,
  courierId,
  operationId,
  recoverable,
  db,
  transactionRunner,
}) {
  const orders = db.collection('orders');
  const couriers = db.collection('couriers');
  const orderFilter = {
    _id: order._id,
    status: 'searching_courier',
    assignedCourierId: { $in: [null] },
    dispatchCycle: order.dispatchCycle,
    'pendingEffects.delivery': { $exists: false },
    'pendingEffects.courierRelease': { $exists: false },
    dispatchState: 'waiting',
  };
  const assignedAt = new Date();
  const offerExpiresAt = new Date(assignedAt.getTime() + getConfig().courierOfferTimeoutSeconds * 1000);

  // Keep reservation and assignment in one transaction to prevent partial pairs.
  return transactionRunner(async (session) => {
    const reservation = await couriers.updateOne(
      {
        _id: courierId,
        status: 'available',
        activeOrderId: { $in: [null] },
        dispatchClaim: { $in: [null] },
        releaseReceipt: { $in: [null] },
      },
      {
        $set: {
          status: 'busy',
          activeOrderId: String(order._id),
          assignmentOperationId: operationId,
          updatedAt: assignedAt,
        },
        $unset: { dispatchClaim: '', releaseReceipt: '' },
      },
      { session }
    );
    if (!reservation.modifiedCount) return { assigned: false };

    const assignment = await orders.updateOne(
      orderFilter,
      {
        $set: {
          status: STATUS.ASSIGNED,
          assignedCourierId: String(courierId),
          assignedAt,
          offerExpiresAt,
          offerCourierId: String(courierId),
          dispatchOperationId: operationId,
          updatedAt: assignedAt,
        },
        $unset: { dispatchState: '' },
        $push: { statusHistory: { status: STATUS.ASSIGNED, role: 'system', actorId: null, at: assignedAt } },
      },
      { session }
    );
    if (!assignment.modifiedCount) {
      const error = new Error('Order changed during dispatch');
      error.code = 'DISPATCH_ORDER_CHANGED';
      throw error;
    }

    const assignedOrder = await orders.findOne(
      { _id: order._id, dispatchOperationId: operationId },
      { session }
    );
    if (!assignedOrder) {
      const error = new Error('Committed order assignment could not be read');
      error.code = 'DISPATCH_ORDER_CHANGED';
      throw error;
    }

    return { assigned: true, order: assignedOrder };
  });
}

async function dispatchNearestCourier(
  orderId,
  updateOrderStatus,
  excludedCourierIds = [],
  db = getDB(),
  dependencies = {}
) {
  const transactionRunner = dependencies.runInTransaction || runInTransaction;
  const orders = db.collection('orders');
  let order = await orders.findOne({ _id: orderId });
  if (!order) {
    throw new HttpError(404, 'Order not found');
  }

  const excluded = [...new Set([...(order.excludedCourierIds || []), ...excludedCourierIds].map(String))];
  const recoverable = true;

  if (order.status === 'ready' || order.status === 'rejected') {
    const previousStatus = order.status;
    const expectedCycle = (Number.isSafeInteger(order.dispatchCycle)
      ? order.dispatchCycle
      : 0) + (previousStatus === 'rejected' ? 1 : 0);
    let transitionError;
    try {
      await updateOrderStatus(orderId, 'searching_courier', 'system');
    } catch (error) {
      transitionError = error;
    }
    order = await orders.findOne({ _id: orderId });
    const transitionedByAnotherWorker = order?.status === STATUS.SEARCHING_COURIER
      && order.dispatchState === 'waiting';
    if (transitionError && !transitionedByAnotherWorker) {
      if (order && order.dispatchCycle === expectedCycle
        && ['assigned', 'accepted', 'picked_up', 'on_the_way'].includes(order.status)) {
        const committed = await findCommittedAssignment(
          orderId,
          operationIdForDispatch(orderId, expectedCycle),
          db
        );
        if (committed) return publicDispatchOrder(committed);
      }
      throw transitionError;
    }
  } else if (
    ['assigned', 'accepted', 'picked_up', 'on_the_way'].includes(order.status)
    && order.assignedCourierId
  ) {
    return publicDispatchOrder(order);
  }

  if (!order || order.status !== 'searching_courier') {
    throw new HttpError(409, 'Order is no longer waiting for courier dispatch');
  }
  if (recoverable && order.dispatchState == null) {
    // طلبات قديمة آمنة بلا علامة انتظار: نثبتها ذريًا قبل التوزيع، بشرط
    // ألا تكون مسندة أو لها آثار معلقة، حتى لا تعلق للأبد.
    const normalized = await orders.updateOne(
      {
        _id: order._id,
        status: 'searching_courier',
        dispatchState: { $in: [null] },
        assignedCourierId: { $in: [null] },
        'pendingEffects.delivery': { $exists: false },
        'pendingEffects.courierRelease': { $exists: false },
      },
      { $set: { dispatchState: 'waiting', updatedAt: new Date() } }
    );
    if (normalized.modifiedCount) order = { ...order, dispatchState: 'waiting' };
    else order = await orders.findOne({ _id: orderId });
  }
  if (!order || order.status !== 'searching_courier' || order.dispatchState !== 'waiting') {
    throw new HttpError(409, 'Order is not eligible for dispatch recovery');
  }

  const dispatchCycle = Number.isSafeInteger(order.dispatchCycle)
    ? order.dispatchCycle
    : 0;
  const operationId = operationIdForDispatch(orderId, dispatchCycle);

  while (true) {
    const nearest = await findNearestAvailableCourier(order, excluded, db);
    try {
      const result = await assignCourierTransaction({
        order,
        courierId: nearest.courier._id,
        operationId,
        recoverable,
        db,
        transactionRunner,
      });
      if (result.assigned) {
        return publicDispatchOrder(result.order);
      }
      const committedOrder = await orders.findOne({
        _id: orderId,
        dispatchOperationId: operationId,
        status: { $in: ['assigned', 'accepted', 'picked_up', 'on_the_way'] },
      });
      if (committedOrder) return publicDispatchOrder(committedOrder);
      excluded.push(String(nearest.courier._id));
    } catch (error) {
      if (isUnknownCommitResult(error)) {
        try {
          const committed = await findCommittedAssignment(orderId, operationId, db);
          if (committed) return publicDispatchOrder(committed);
        } catch {
          throw new HttpError(
            503,
            'Dispatch outcome could not be confirmed. Retry the request later.'
          );
        }
        throw new HttpError(
          503,
          'Dispatch outcome could not be confirmed. Retry the request later.'
        );
      }

      if (error.code === 'DISPATCH_ORDER_CHANGED') {
        const committedOrder = await orders.findOne({
          _id: orderId,
          dispatchOperationId: operationId,
          status: { $in: ['assigned', 'accepted', 'picked_up', 'on_the_way'] },
        });
        if (committedOrder) return publicDispatchOrder(committedOrder);
        throw new HttpError(409, 'Order changed during courier dispatch');
      }
      throw error;
    }
  }
}

async function recoverWaitingDispatches(db = getDB(), dependencies = {}) {
  const orders = await db.collection('orders').find({
    status: 'searching_courier',
    dispatchState: { $in: ['waiting', null] },
    assignedCourierId: { $in: [null] },
    'pendingEffects.delivery': { $exists: false },
    'pendingEffects.courierRelease': { $exists: false },
  }).toArray();

  for (const order of orders) {
    try {
      await dispatchNearestCourier(
        order._id,
        dependencies.updateOrderStatus,
        [],
        db,
        dependencies
      );
    } catch (error) {
      if (error.code !== 'NO_AVAILABLE_COURIER') {
        console.error('Dispatch recovery failed:', {
          orderId: String(order._id),
          errorName: error.name,
          message: error.message,
        });
      }
    }
  }
}


async function expireStaleOffers(db = getDB(), dependencies = {}) {
  const now = dependencies.now || new Date();
  const expired = await db.collection('orders').find({
    status: STATUS.ASSIGNED,
    offerExpiresAt: { $lte: now },
    assignedCourierId: { $ne: null },
    'pendingEffects.delivery': { $exists: false },
    'pendingEffects.courierRelease': { $exists: false },
  }).toArray();
  let recovered = 0;
  for (const order of expired) {
    try {
      // نثبت الاستبعاد والتحرير قبل إعادة البحث، فلا يرجع العرض لنفس المندوب.
      const courierId = String(order.assignedCourierId);
      const operationId = `offer-expiry:${String(order._id)}:${order.dispatchCycle || 0}`;
      const changed = await db.collection('orders').updateOne(
        { _id: order._id, status: STATUS.ASSIGNED, assignedCourierId: courierId, offerExpiresAt: { $lte: now } },
        {
          $set: {
            status: STATUS.SEARCHING_COURIER,
            assignedCourierId: null,
            offerCourierId: null,
            offerExpiresAt: null,
            dispatchState: 'waiting',
            dispatchCycle: (Number.isSafeInteger(order.dispatchCycle) ? order.dispatchCycle : 0) + 1,
            updatedAt: now,
            'pendingEffects.courierRelease': {
              operationId, orderId: String(order._id), courierId, reason: 'offer_expired',
            },
          },
          $addToSet: { excludedCourierIds: courierId },
          $push: { statusHistory: { status: STATUS.SEARCHING_COURIER, role: 'system', actorId: null, at: now, reason: 'offer_expired' } },
        }
      );
      if (!changed.modifiedCount) continue;
      if (dependencies.processPendingOrderEffects) {
        await dependencies.processPendingOrderEffects(order._id, db);
      } else {
        const { processPendingOrderEffects } = require('./orderService');
        await processPendingOrderEffects(order._id, db);
      }
      recovered += 1;
      try {
        await dispatchNearestCourier(order._id, dependencies.updateOrderStatus, [courierId], db, dependencies);
      } catch (error) {
        if (error.code !== 'NO_AVAILABLE_COURIER') throw error;
      }
    } catch (error) {
      console.error(JSON.stringify({ level: 'error', event: 'offer_expiry_recovery_failed', orderId: String(order._id), message: error.message }));
    }
  }
  return recovered;
}

module.exports = {
  dispatchNearestCourier,
  findNearestAvailableCourier,
  expireStaleOffers,
  recoverWaitingDispatches,
  operationIdForDispatch,
};
