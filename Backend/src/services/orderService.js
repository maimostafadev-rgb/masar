const crypto = require('crypto');
const { ObjectId } = require('mongodb');
const { getDB } = require('../config/database');
const { validateOrder } = require('../models/Order');
const { canUpdateOrderStatus } = require('../utils/orderState');
const { dispatchNearestCourier } = require('./dispatchService');
const { createOrderCashIn } = require('./ledgerService');
const { HttpError } = require('../utils/httpError');
const {
  calculateQuote,
  confirmQuote,
} = require('./deliveryPricingService');
const { validateDeliveryAddress } = require('../utils/location');

function createTrackingToken() {
  return crypto.randomBytes(32).toString('base64url');
}

function hashTrackingToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function asMongoId(id) {
  return ObjectId.isValid(id) && String(new ObjectId(id)) === String(id)
    ? new ObjectId(id)
    : id;
}

function calculateTotals(items, deliveryFee = 0) {
  const itemsTotal = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const fee = Number.isFinite(deliveryFee) && deliveryFee >= 0 ? deliveryFee : 0;
  return { itemsTotal, deliveryFee: fee, total: itemsTotal + fee };
}

function priceOrderItems(products, submittedItems) {
  if (!Array.isArray(submittedItems) || submittedItems.length === 0) {
    throw new HttpError(400, 'At least one item is required');
  }

  const submittedProductIds = new Set();
  return submittedItems.map((item) => {
    if (!item || typeof item.productId !== 'string' || !item.productId.trim()
      || !Number.isInteger(item.quantity) || item.quantity < 1) {
      throw new HttpError(400, 'Each item needs a valid productId and positive integer quantity');
    }
    if (submittedProductIds.has(item.productId)) {
      throw new HttpError(400, 'An order cannot contain the same product more than once');
    }
    submittedProductIds.add(item.productId);

    const product = products.find((candidate) => String(candidate.id) === item.productId);
    if (!product) throw new HttpError(400, 'An order item is not in this merchant catalog');
    if (typeof product.name !== 'string' || !Number.isFinite(product.price) || product.price < 0) {
      throw new HttpError(500, 'Merchant catalog contains an invalid product');
    }

    return {
      productId: product.id,
      name: product.name,
      price: product.price,
      quantity: item.quantity,
    };
  });
}

async function createOrder(data = {}, dependencies = {}) {
  const db = dependencies.db || getDB();
  const confirmDeliveryQuote = dependencies.confirmQuote || confirmQuote;
  const updateStatus = dependencies.updateOrderStatus || updateOrderStatus;
  const dispatch = dependencies.dispatchNearestCourier || dispatchNearestCourier;
  const merchant = await db.collection('merchants').findOne(
    { _id: data.merchantId },
    { projection: { products: 1 } }
  );
  if (!merchant) throw new HttpError(404, 'Merchant profile not found');

  const deliveryAddress = validateDeliveryAddress(data.deliveryAddress);
  const items = priceOrderItems(merchant.products || [], data.items);
  const orderInput = {
    merchantId: data.merchantId,
    customerDetails: {
      name: data.customerDetails?.name,
      phone: data.customerDetails?.phone,
    },
    deliveryAddress,
    items,
    status: 'pending',
  };
  const { isValid, errors } = validateOrder({
    ...orderInput,
    deliveryFee: 0,
  });
  if (!isValid) {
    const err = new HttpError(400, errors.join(', '));
    err.errors = errors;
    throw err;
  }

  const quote = await confirmDeliveryQuote({
    merchantId: data.merchantId,
    deliveryAddress,
    quoteToken: data.quoteToken,
    db,
    ...(dependencies.routeDistance ? { routeDistance: dependencies.routeDistance } : {}),
  });
  const trackingToken = createTrackingToken();
  const order = {
    ...orderInput,
    trackingTokenHash: hashTrackingToken(trackingToken),
    ...calculateTotals(orderInput.items, quote.deliveryFee),
    pricingSnapshot: {
      distanceMeters: quote.distanceMeters,
      distanceKm: quote.distanceKm,
      baseFee: quote.baseFee,
      pricePerKm: quote.pricePerKm,
      deliveryFee: quote.deliveryFee,
    },
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const result = await db.collection('orders').insertOne(order);
  const createdOrder = { _id: result.insertedId, ...order };

  // Every new order follows the normal workflow, then enters the dispatch engine.
  // The engine finds the nearest available courier and assigns the order to it.
  try {
    await updateStatus(createdOrder._id, 'preparing', 'merchant', data.merchantId);
    await updateStatus(createdOrder._id, 'ready', 'merchant', data.merchantId);
    const dispatchedOrder = await dispatch(createdOrder._id, updateStatus);
    return { order: dispatchedOrder, trackingToken };
  } catch (error) {
    if (error.code !== 'NO_AVAILABLE_COURIER') throw error;
    return { order: await getOrderById(String(createdOrder._id), db), trackingToken };
  }
}

async function quoteOrder(merchantId, deliveryAddress) {
  return calculateQuote({ merchantId, deliveryAddress });
}

async function listOrders(filters = {}, db = getDB()) {
  return db.collection('orders')
    .find(filters, {
      projection: {
        trackingTokenHash: 0,
        dispatchState: 0,
        dispatchCycle: 0,
        dispatchOperationId: 0,
      },
    })
    .sort({ createdAt: -1 })
    .limit(200)
    .toArray();
}

async function getOrderById(id, db = getDB()) {
  return db.collection('orders').findOne(
    { _id: asMongoId(id) },
    {
      projection: {
        trackingTokenHash: 0,
        dispatchState: 0,
        dispatchCycle: 0,
        dispatchOperationId: 0,
      },
    }
  );
}

async function getOrderByTrackingToken(token, db = getDB()) {
  if (typeof token !== 'string' || token.length !== 43) return null;
  return db.collection('orders').findOne(
    { trackingTokenHash: hashTrackingToken(token) },
    {
      projection: {
        _id: 0,
        status: 1,
        createdAt: 1,
        updatedAt: 1,
        assignedAt: 1,
        acceptedAt: 1,
        pickedUpAt: 1,
        onTheWayAt: 1,
        deliveredAt: 1,
      },
    }
  );
}

function canAccessOrder(user, order) {
  if (user.role === 'admin') return true;
  if (user.role === 'merchant') return String(order.merchantId) === user.profileId;
  if (user.role === 'courier') return String(order.assignedCourierId) === user.profileId;
  return false;
}

function effectOrderId(order) {
  return String(order._id);
}

async function releaseCourierForOrder(order, db) {
  const effect = order.pendingEffects?.courierRelease;
  if (!effect) return;

  const couriers = db.collection('couriers');
  const orderId = effect.orderId;
  const courierId = effect.courierId;
  const receipt = { orderId, operationId: effect.operationId };
  let released = await couriers.updateOne(
    {
      _id: courierId,
      status: 'busy',
      activeOrderId: orderId,
    },
    {
      $set: { status: 'available', releaseReceipt: receipt, updatedAt: new Date() },
      $unset: { activeOrderId: '', dispatchClaim: '' },
    }
  );

  if (!released.modifiedCount) {
    let courier = await couriers.findOne({ _id: courierId });
    if (!courier) throw new HttpError(503, 'Assigned courier is unavailable for safe release');

    if (courier.releaseReceipt?.operationId !== effect.operationId
      && courier.status === 'available'
      && courier.activeOrderId === undefined
      && courier.releaseReceipt === undefined) {
      released = await couriers.updateOne(
        {
          _id: courierId,
          status: 'available',
          activeOrderId: { $exists: false },
          releaseReceipt: { $exists: false },
        },
        { $set: { releaseReceipt: receipt, updatedAt: new Date() } }
      );
      if (released.modifiedCount) courier = { ...courier, releaseReceipt: receipt };
    }

    if (courier.releaseReceipt?.operationId !== effect.operationId
      && courier.status === 'busy'
      && courier.activeOrderId === undefined) {
      const competingOrders = await db.collection('orders').find({
        _id: { $ne: order._id },
        assignedCourierId: courierId,
        status: { $in: ['assigned', 'accepted', 'picked_up', 'on_the_way'] },
      }).limit(1).toArray();
      if (competingOrders.length === 0) {
        released = await couriers.updateOne(
          { _id: courierId, status: 'busy', activeOrderId: { $exists: false } },
          {
            $set: { status: 'available', releaseReceipt: receipt, updatedAt: new Date() },
            $unset: { dispatchClaim: '' },
          }
        );
        if (released.modifiedCount) courier = { ...courier, releaseReceipt: receipt };
      }
    }

    if (courier.releaseReceipt?.operationId !== effect.operationId) {
      throw new HttpError(409, 'Courier assignment changed; release was not applied');
    }
  }

  await db.collection('orders').updateOne(
    {
      _id: order._id,
      'pendingEffects.courierRelease.operationId': effect.operationId,
    },
    { $unset: { 'pendingEffects.courierRelease': '' } }
  );
  await couriers.updateOne(
    { _id: courierId, 'releaseReceipt.operationId': effect.operationId },
    { $unset: { releaseReceipt: '' } }
  );
}

async function processPendingOrderEffects(id, db = getDB()) {
  const orders = db.collection('orders');
  const _id = asMongoId(id);
  let order = await orders.findOne({ _id });
  if (!order) throw new HttpError(404, 'Order not found');

  const deliveryEffect = order.pendingEffects?.delivery;
  if (deliveryEffect) {
    await createOrderCashIn({
      ...order,
      _id,
      total: deliveryEffect.total,
      merchantId: deliveryEffect.merchantId,
      assignedCourierId: deliveryEffect.courierId,
      deliveredAt: deliveryEffect.deliveredAt,
    }, db);

    if (order.status !== 'delivered') {
      const transitioned = await orders.updateOne(
        {
          _id,
          status: deliveryEffect.fromStatus,
          'pendingEffects.delivery.operationId': deliveryEffect.operationId,
        },
        {
          $set: {
            status: 'delivered',
            deliveredAt: deliveryEffect.deliveredAt,
            paymentStatus: 'paid',
            updatedAt: new Date(),
          },
        }
      );
      if (!transitioned.modifiedCount) {
        order = await orders.findOne({ _id });
        if (order?.status !== 'delivered') {
          throw new HttpError(409, 'Order delivery finalization is pending recovery');
        }
      }
    }

    await db.collection('ledgerEntries').updateOne(
      {
        order: asMongoId(_id) || _id,
        type: 'order_cash_in',
      },
      { $set: { finalized: true, updatedAt: new Date() } }
    );
    await orders.updateOne(
      {
        _id,
        'pendingEffects.delivery.operationId': deliveryEffect.operationId,
      },
      { $unset: { 'pendingEffects.delivery': '' } }
    );
  }

  order = await orders.findOne({ _id });
  if (order?.pendingEffects?.courierRelease) {
    await releaseCourierForOrder(order, db);
  }
  return getOrderById(String(_id), db);
}

async function recoverPendingOrderEffects(db = getDB()) {
  const orders = db.collection('orders');
  const pending = await orders.find({
    $or: [
      { 'pendingEffects.delivery': { $exists: true } },
      { 'pendingEffects.courierRelease': { $exists: true } },
    ],
  }).toArray();

  for (const order of pending) {
    try {
      await processPendingOrderEffects(order._id, db);
    } catch (error) {
      console.error('Order effect recovery failed:', {
        orderId: String(order._id),
        errorName: error.name,
        message: error.message,
      });
    }
  }

  const couriers = db.collection('couriers');
  const receipts = await couriers.find({ 'releaseReceipt.operationId': { $exists: true } })
    .toArray();
  for (const courier of receipts) {
    const order = await orders.findOne({
      _id: asMongoId(courier.releaseReceipt.orderId),
      'pendingEffects.courierRelease.operationId': courier.releaseReceipt.operationId,
    });
    if (!order) {
      await couriers.updateOne(
        { _id: courier._id, 'releaseReceipt.operationId': courier.releaseReceipt.operationId },
        { $unset: { releaseReceipt: '' } }
      );
    }
  }
}

async function updateOrderStatus(id, status, role, actorId, assignedCourierId, db = getDB()) {
  const orders = db.collection('orders');
  const _id = asMongoId(id);
  const order = await orders.findOne({ _id });
  if (!order) throw new HttpError(404, 'Order not found');
  if (status === 'delivered'
    && order.pendingEffects?.delivery
    && role === 'courier'
    && String(order.assignedCourierId) === String(actorId)) {
    return processPendingOrderEffects(_id, db);
  }
  if (['rejected', 'cancelled'].includes(status)
    && order.status === status
    && order.pendingEffects?.courierRelease) {
    if (role === 'courier'
      && String(order.assignedCourierId) !== String(actorId)) {
      throw new HttpError(403, 'This order is assigned to another courier');
    }
    return processPendingOrderEffects(_id, db);
  }
  if (!canUpdateOrderStatus(order.status, status, role)) {
    throw new HttpError(400, `Cannot move order from ${order.status} to ${status} as ${role}`);
  }
  // If an order is assigned to a courier, only that courier may accept/reject/pick it up.
  if (role === 'courier' && String(order.assignedCourierId) !== String(actorId)) {
    throw new HttpError(403, 'This order is assigned to another courier');
  }
  const update = { updatedAt: new Date() };
  const unset = {};
  if (status === 'assigned') {
    if (role !== 'system' || !assignedCourierId) {
      throw new HttpError(400, 'System must provide assignedCourierId when assigning an order');
    }
    update.assignedCourierId = String(assignedCourierId);
    update.assignedAt = new Date();
    update.status = status;
    unset.dispatchState = '';
  }
  if (status !== 'delivered') update.status = status;
  if (status === 'accepted') update.acceptedAt = new Date();
  if (status === 'rejected') {
    update.rejectedAt = new Date();
    update.rejectedBy = actorId || null;
    unset.dispatchState = '';
  }
  if (status === 'picked_up') update.pickedUpAt = new Date();
  if (status === 'on_the_way') update.onTheWayAt = new Date();
  if (status === 'delivered') {
    if (!Number.isFinite(Number(order.total)) || !order.assignedCourierId || !order.merchantId) {
      throw new HttpError(409, 'Order is missing required delivery accounting data');
    }
    const deliveredAt = new Date();
    update['pendingEffects.delivery'] = {
      operationId: crypto.randomUUID(),
      fromStatus: order.status,
      deliveredAt,
      total: Number(order.total),
      merchantId: String(order.merchantId),
      courierId: String(order.assignedCourierId),
    };
  }
  if (['rejected', 'cancelled', 'delivered'].includes(status) && order.assignedCourierId) {
    // Persist release intent so recovery can finish after a partial failure.
    update['pendingEffects.courierRelease'] = {
      operationId: crypto.randomUUID(),
      orderId: effectOrderId(order),
      courierId: String(order.assignedCourierId),
      reason: status,
    };
  }
  if (status === 'searching_courier') {
    if (order.status === 'ready') {
      update.dispatchState = 'waiting';
      update.dispatchCycle = Number.isSafeInteger(order.dispatchCycle)
        ? order.dispatchCycle
        : 0;
    } else if (order.status === 'rejected') {
      update.assignedCourierId = null;
      update.rejectedAt = null;
      update.rejectedBy = null;
      update.dispatchCycle = (Number.isSafeInteger(order.dispatchCycle)
        ? order.dispatchCycle
        : 0) + 1;
      unset.dispatchState = '';
    }
  }
  const change = { $set: update };
  if (Object.keys(unset).length) change.$unset = unset;
  const result = await orders.updateOne({
    _id,
    status: order.status,
    'pendingEffects.delivery': { $exists: false },
    'pendingEffects.courierRelease': { $exists: false },
  }, change);
  if (!result.modifiedCount) throw new HttpError(409, 'Order status changed. Refresh and try again.');

  if (['delivered', 'rejected', 'cancelled'].includes(status)) {
    return processPendingOrderEffects(_id, db);
  }

  return getOrderById(String(_id), db);
}

async function respondToAssignment(id, decision, courierId) {
  if (!['accepted', 'rejected'].includes(decision)) {
    throw new HttpError(400, 'Decision must be accepted or rejected');
  }
  if (!courierId) throw new HttpError(400, 'courierId is required');
  const order = await updateOrderStatus(id, decision, 'courier', courierId);

  // If the courier rejects the offer, immediately run dispatch again.
  // The rejecting courier is excluded so another suitable courier receives it.
  if (decision === 'rejected') {
    try {
      return await dispatchNearestCourier(asMongoId(id), updateOrderStatus, [courierId]);
    } catch (error) {
      if (error.code !== 'NO_AVAILABLE_COURIER') throw error;
      return getOrderById(String(id));
    }
  }

  return order;
}

module.exports = {
  calculateTotals,
  canAccessOrder,
  createOrder,
  createTrackingToken,
  getOrderById,
  getOrderByTrackingToken,
  hashTrackingToken,
  listOrders,
  processPendingOrderEffects,
  priceOrderItems,
  quoteOrder,
  recoverPendingOrderEffects,
  respondToAssignment,
  updateOrderStatus,
};
