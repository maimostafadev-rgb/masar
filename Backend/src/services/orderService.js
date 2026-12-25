// خدمة الطلبات: إنشاء الطلب وتغيير حالته وتتبعه وتسليمه. قواعد الحالة
// من orderState، والمال بالسنتات، وإثبات التسليم شرط قبل قيد الكاش.
const crypto = require('crypto');
const { ObjectId } = require('mongodb');
const { getDB } = require('../config/database');
const { validateOrder } = require('../models/Order');
const { STATUS, ACTIVE_ORDER_STATUSES, canUpdateOrderStatus } = require('../utils/orderState');
const { getConfig } = require('../config/env');
const { fromCents, splitOrderMoney, toCents } = require('../utils/money');
const { freshCourierLocation } = require('./courierService');
const { writeAuditLog } = require('./auditService');
const { dispatchNearestCourier } = require('./dispatchService');
const { createOrderLedgerEntries, finalizeOrderLedger } = require('./ledgerService');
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


function createDeliveryCode() {
  return String(crypto.randomInt(100000, 1000000));
}

function hashDeliveryCode(code) {
  return crypto.createHash('sha256').update(String(code)).digest('hex');
}

function createOrderNumber(now = new Date()) {
  const date = now.toISOString().slice(0, 10).replaceAll('-', '');
  return `MSR-${date}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

function statusHistoryEntry(status, role, actorId, reason) {
  return { status, role, actorId: actorId ? String(actorId) : null, at: new Date(), ...(reason ? { reason } : {}) };
}

function asMongoId(id) {
  return ObjectId.isValid(id) && String(new ObjectId(id)) === String(id)
    ? new ObjectId(id)
    : id;
}

function calculateTotals(items, deliveryFee = 0, deliveryFeeCents) {
  const config = getConfig();
  const itemsTotalCents = items.reduce(
    (sum, item) => sum + toCents(item.price, 'Item price') * item.quantity,
    0
  );
  const feeCents = Number.isSafeInteger(deliveryFeeCents)
    ? deliveryFeeCents
    : toCents(deliveryFee || 0, 'Delivery fee');
  const money = splitOrderMoney({
    itemsTotalCents,
    deliveryFeeCents: feeCents,
    commissionPercent: config.platformCommissionPercent,
    deliveryFeePayer: config.deliveryFeePayer,
  });
  return {
    ...money,
    itemsTotal: fromCents(money.itemsTotalCents),
    deliveryFee: fromCents(money.deliveryFeeCents),
    total: fromCents(money.customerTotalCents),
    totalCents: money.customerTotalCents,
  };
}

function priceOrderItems(products, submittedItems) {
  if (!Array.isArray(submittedItems) || submittedItems.length === 0) {
    throw new HttpError(400, 'At least one item is required');
  }

  if (submittedItems.length > 50) throw new HttpError(400, 'An order cannot contain more than 50 items');
  const submittedProductIds = new Set();
  return submittedItems.map((item) => {
    if (!item || typeof item.productId !== 'string' || !item.productId.trim()
      || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 100) {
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
  const idempotencyKey = typeof data.idempotencyKey === 'string'
    ? data.idempotencyKey.trim()
    : '';
  if (data.idempotencyKey !== undefined
    && (!idempotencyKey || idempotencyKey.length > 200)) {
    throw new HttpError(400, 'Idempotency-Key must be 1 to 200 characters');
  }
  if (idempotencyKey) {
    const existing = await db.collection('orders').findOne({
      merchantId: data.merchantId,
      idempotencyKey,
    });
    if (existing) {
      const { trackingTokenHash, deliveryCodeHash, ...safeExisting } = existing;
      return { order: safeExisting, trackingToken: null, deliveryCode: null, idempotentReplay: true };
    }
  }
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
    status: STATUS.PENDING,
  };
  const { isValid, errors } = validateOrder({
    ...orderInput,
    deliveryFee: undefined,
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
  const deliveryCode = createDeliveryCode();
  const order = {
    ...orderInput,
    orderNumber: createOrderNumber(),
    ...(idempotencyKey ? { idempotencyKey } : {}),
    trackingTokenHash: hashTrackingToken(trackingToken),
    deliveryCodeHash: hashDeliveryCode(deliveryCode),
    deliveryCodeAttempts: 0,
    excludedCourierIds: [],
    statusHistory: [statusHistoryEntry(STATUS.PENDING, 'merchant', data.merchantId)],
    ...calculateTotals(orderInput.items, quote.deliveryFee, quote.deliveryFeeCents),
    pricingSnapshot: {
      distanceMeters: quote.distanceMeters,
      distanceKm: quote.distanceKm,
      baseFee: quote.baseFee,
      pricePerKm: quote.pricePerKm,
      deliveryFee: quote.deliveryFee,
      deliveryFeeCents: quote.deliveryFeeCents ?? toCents(quote.deliveryFee || 0),
      pricingMode: quote.pricingMode || 'routing',
    },
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  let result;
  try {
    result = await db.collection('orders').insertOne(order);
  } catch (error) {
    if (error?.code === 11000 && idempotencyKey) {
      const existing = await db.collection('orders').findOne({
        merchantId: data.merchantId,
        idempotencyKey,
      });
      if (existing) {
        const { trackingTokenHash, deliveryCodeHash, ...safeExisting } = existing;
        return { order: safeExisting, trackingToken: null, deliveryCode: null, idempotentReplay: true };
      }
    }
    throw error;
  }
  const createdOrder = { _id: result.insertedId, ...order };

  // Every new order follows the normal workflow, then enters the dispatch engine.
  // The engine finds the nearest available courier and assigns the order to it.
  try {
    await updateStatus(createdOrder._id, STATUS.PREPARING, 'merchant', data.merchantId);
    await updateStatus(createdOrder._id, STATUS.READY, 'merchant', data.merchantId);
    const dispatchedOrder = await dispatch(createdOrder._id, updateStatus);
    return { order: dispatchedOrder, trackingToken, deliveryCode };
  } catch (error) {
    if (error.code !== 'NO_AVAILABLE_COURIER') throw error;
    return { order: await getOrderById(String(createdOrder._id), db), trackingToken, deliveryCode };
  }
}

async function quoteOrder(merchantId, deliveryAddress) {
  return calculateQuote({ merchantId, deliveryAddress });
}

const ORDER_PROJECTION = {
  trackingTokenHash: 0,
  deliveryCodeHash: 0,
  dispatchState: 0,
  dispatchCycle: 0,
  dispatchOperationId: 0,
  idempotencyKey: 0,
};

function sanitizeOrder(order) {
  if (!order) return order;
  const {
    trackingTokenHash,
    deliveryCodeHash,
    dispatchState,
    dispatchCycle,
    dispatchOperationId,
    idempotencyKey,
    pendingEffects,
    ...safe
  } = order;
  return safe;
}

async function listOrders(filters = {}, db = getDB()) {
  const { page: rawPage, limit: rawLimit, status, delayed, unassigned, ...query } = filters;
  if (status) query.status = status;
  if (unassigned === true || unassigned === 'true') {
    query.status = STATUS.SEARCHING_COURIER;
    query.assignedCourierId = { $in: [null] };
  }
  const page = Math.max(1, Number.parseInt(rawPage || '1', 10) || 1);
  const limit = Math.min(100, Math.max(1, Number.parseInt(rawLimit || '50', 10) || 50));
  const collection = db.collection('orders');
  let cursor = collection.find(query, { projection: ORDER_PROJECTION }).sort({ createdAt: -1 });
  let orders;
  let total;
  if (delayed === true || delayed === 'true') {
    const threshold = Date.now() - getConfig().operationsDelayMinutes * 60_000;
    const all = await cursor.limit(1000).toArray();
    const filtered = all.filter((order) => {
      if ([STATUS.DELIVERED, STATUS.CANCELLED].includes(order.status)) return false;
      const since = new Date(order.readyAt || order.assignedAt || order.createdAt).getTime();
      return Number.isFinite(since) && since <= threshold;
    });
    total = filtered.length;
    orders = filtered.slice((page - 1) * limit, page * limit);
  } else {
    [orders, total] = await Promise.all([
      cursor.skip((page - 1) * limit).limit(limit).toArray(),
      collection.countDocuments(query),
    ]);
  }
  const result = orders.map(sanitizeOrder);
  result.pagination = { page, limit, total, pages: Math.ceil(total / limit) };
  return result;
}

async function getOrderById(id, db = getDB()) {
  const order = await db.collection('orders').findOne(
    { _id: asMongoId(id) },
    { projection: ORDER_PROJECTION }
  );
  return sanitizeOrder(order);
}

async function getOrderByTrackingToken(token, db = getDB()) {
  if (typeof token !== 'string' || token.length !== 43) return null;
  const order = await db.collection('orders').findOne(
    { trackingTokenHash: hashTrackingToken(token) }
  );
  if (!order) return null;
  const merchant = order.merchantId
    ? await db.collection('merchants').findOne({ _id: order.merchantId })
    : null;
  let courierLocation = null;
  let courierLocationUpdatedAt = null;
  // موقع المندوب يظهر للعميل فقط وهو في الطريق فعلًا، لا قبل الاستلام ولا بعد التسليم.
  if ([STATUS.PICKED_UP, STATUS.ON_THE_WAY].includes(order.status) && order.assignedCourierId) {
    const courier = await db.collection('couriers').findOne({ _id: String(order.assignedCourierId) });
    const live = freshCourierLocation(courier);
    if (live) {
      courierLocation = { coordinates: live.coordinates };
      courierLocationUpdatedAt = live.updatedAt;
    }
  }
  return {
    orderNumber: order.orderNumber || null,
    status: order.status,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    assignedAt: order.assignedAt || null,
    acceptedAt: order.acceptedAt || null,
    pickedUpAt: order.pickedUpAt || null,
    onTheWayAt: order.onTheWayAt || null,
    deliveredAt: order.deliveredAt || null,
    offerExpiresAt: order.status === STATUS.ASSIGNED ? order.offerExpiresAt || null : null,
    merchantLocation: merchant?.location?.coordinates
      ? { coordinates: merchant.location.coordinates }
      : null,
    customerLocation: order.deliveryAddress?.location?.coordinates
      ? { coordinates: order.deliveryAddress.location.coordinates }
      : null,
    courierLocation,
    courierLocationUpdatedAt,
    etaMinutes: Number.isFinite(order.etaMinutes) ? order.etaMinutes : null,
    routeGeometry: Array.isArray(order.routeGeometry) ? order.routeGeometry : null,
  };
}

// إعادة توليد كود التسليم لو ضاع من التاجر: الكود نفسه مش محفوظ أصلًا
// (hash بس)، فبنولّد كود جديد ونستبدل الـhash، والقديم يبطل فورًا.
// الصلاحية: التاجر صاحب الطلب أو الأدمن بس، والطلب لازم يكون لسه نشط.
async function regenerateDeliveryCode(orderId, user, db = getDB()) {
  if (!user || !['merchant', 'admin'].includes(user.role)) {
    throw new HttpError(403, 'Only the merchant or admin can regenerate the delivery code');
  }
  const _id = asMongoId(orderId);
  const order = await db.collection('orders').findOne(
    { _id },
    { projection: { merchantId: 1, status: 1, orderNumber: 1, deliveryCodeHash: 1 } }
  );
  // تاجر غير صاحب الطلب بياخد 404 زي الطلب غير الموجود، عشان منكشفش
  // وجود طلبات تجار تانيين.
  if (!order || (user.role === 'merchant' && String(order.merchantId) !== String(user.profileId))) {
    throw new HttpError(404, 'Order not found');
  }
  if (!ACTIVE_ORDER_STATUSES.includes(order.status)) {
    const error = new HttpError(409, 'Delivery code cannot be regenerated for a closed order');
    error.code = 'DELIVERY_CODE_ORDER_CLOSED';
    throw error;
  }
  let deliveryCode = createDeliveryCode();
  while (hashDeliveryCode(deliveryCode) === order.deliveryCodeHash) {
    deliveryCode = createDeliveryCode();
  }
  const now = new Date();
  const actorId = user.role === 'merchant' ? user.profileId : user.id;
  // التحديث مشروط بالحالة النشطة والملكية عشان سباق مع تسليم/إلغاء
  // مايرجّعش كود لطلب اتقفل في نفس اللحظة.
  const filter = { _id, status: { $in: [...ACTIVE_ORDER_STATUSES] } };
  if (user.role === 'merchant') filter.merchantId = order.merchantId;
  const result = await db.collection('orders').updateOne(filter, {
    $set: {
      deliveryCodeHash: hashDeliveryCode(deliveryCode),
      deliveryCodeAttempts: 0,
      deliveryCodeRegeneratedAt: now,
      updatedAt: now,
    },
    $push: {
      statusHistory: statusHistoryEntry(order.status, user.role, actorId, 'delivery_code_regenerated'),
    },
  });
  if (!result.matchedCount) {
    const error = new HttpError(409, 'Order state changed; refresh and try again');
    error.code = 'DELIVERY_CODE_ORDER_CLOSED';
    throw error;
  }
  // التدقيق بيسجل مين عملها وإمتى، من غير الكود نفسه أبدًا.
  await writeAuditLog({
    action: 'delivery_code_regenerated',
    actorId,
    actorRole: user.role,
    entityType: 'order',
    entityId: String(_id),
    details: { orderNumber: order.orderNumber || null, status: order.status },
  }, db);
  return { orderId: String(_id), orderNumber: order.orderNumber || null, deliveryCode };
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
      && courier.activeOrderId == null
      && courier.releaseReceipt == null) {
      released = await couriers.updateOne(
        {
          _id: courierId,
          status: 'available',
          activeOrderId: { $in: [null] },
          releaseReceipt: { $in: [null] },
        },
        { $set: { releaseReceipt: receipt, updatedAt: new Date() } }
      );
      if (released.modifiedCount) courier = { ...courier, releaseReceipt: receipt };
    }

    if (courier.releaseReceipt?.operationId !== effect.operationId
      && courier.status === 'busy'
      && courier.activeOrderId == null) {
      const competingOrders = await db.collection('orders').find({
        _id: { $ne: order._id },
        assignedCourierId: courierId,
        status: { $in: ['assigned', 'accepted', 'picked_up', 'on_the_way'] },
      }).limit(1).toArray();
      if (competingOrders.length === 0) {
        released = await couriers.updateOne(
          { _id: courierId, status: 'busy', activeOrderId: { $in: [null] } },
          {
            $set: { status: 'available', releaseReceipt: receipt, updatedAt: new Date() },
            $unset: { dispatchClaim: '' },
          }
        );
        if (released.modifiedCount) courier = { ...courier, releaseReceipt: receipt };
      }
    }

    // شفاء حالة قديمة: التوفر اتقلب available/offline والمندوب لسه مربوط
    // بنفس الطلب ده بالذات، فالتحرير آمن؛ offline تفضل offline.
    if (courier.releaseReceipt?.operationId !== effect.operationId
      && courier.releaseReceipt == null
      && courier.activeOrderId != null
      && String(courier.activeOrderId) === String(orderId)
      && ['available', 'offline'].includes(courier.status)) {
      released = await couriers.updateOne(
        {
          _id: courierId,
          status: courier.status,
          activeOrderId: courier.activeOrderId,
          releaseReceipt: { $in: [null] },
        },
        {
          $set: {
            status: courier.status === 'offline' ? 'offline' : 'available',
            releaseReceipt: receipt,
            updatedAt: new Date(),
          },
          $unset: { activeOrderId: '', dispatchClaim: '' },
        }
      );
      if (released.modifiedCount) courier = { ...courier, releaseReceipt: receipt };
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
    await createOrderLedgerEntries({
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
          $push: { statusHistory: statusHistoryEntry(STATUS.DELIVERED, 'courier', deliveryEffect.courierId) },
          $set: {
            status: STATUS.DELIVERED,
            deliveredAt: deliveryEffect.deliveredAt,
            paymentStatus: 'paid',
            offerExpiresAt: null,
            offerCourierId: null,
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

    await finalizeOrderLedger(_id, db);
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

async function updateOrderStatus(id, status, role, actorId, assignedCourierId, db = getDB(), options = {}) {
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
  if (status === STATUS.DELIVERED && !options.deliveryProofVerified && !options.internalRecovery) {
    throw new HttpError(400, 'Delivery proof code and photo are required');
  }
  if (status === STATUS.ACCEPTED && order.offerExpiresAt
    && new Date(order.offerExpiresAt).getTime() <= Date.now()) {
    throw new HttpError(409, 'Courier offer has expired');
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
    update.offerExpiresAt = new Date(Date.now() + getConfig().courierOfferTimeoutSeconds * 1000);
    update.offerCourierId = String(assignedCourierId);
    update.status = status;
    unset.dispatchState = '';
  }
  if (status !== 'delivered') update.status = status;
  if (status === 'accepted') update.acceptedAt = new Date();
  if (status === STATUS.REJECTED) {
    update.rejectedAt = new Date();
    update.rejectedBy = actorId || null;
    update.excludedCourierIds = [...new Set([...(order.excludedCourierIds || []), String(actorId)].filter(Boolean))];
    update.dispatchState = 'waiting';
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
      update.dispatchState = 'waiting';
    }
  }
  if (status === STATUS.READY) update.readyAt = new Date();
  if ([STATUS.ACCEPTED, STATUS.REJECTED, STATUS.CANCELLED].includes(status)) {
    update.offerExpiresAt = null;
    update.offerCourierId = null;
  }
  const change = {
    $set: update,
    $push: { statusHistory: statusHistoryEntry(status, role, actorId, options.reason) },
  };
  if (Object.keys(unset).length) change.$unset = unset;
  const result = await orders.updateOne({
    _id,
    status: order.status,
    'pendingEffects.delivery': { $exists: false },
    'pendingEffects.courierRelease': { $exists: false },
  }, change);
  if (!result.modifiedCount) throw new HttpError(409, 'Order status changed. Refresh and try again.');

  if (role === 'admin') {
    await writeAuditLog({
      action: `order.${status}`,
      actorId,
      actorRole: role,
      entityType: 'order',
      entityId: _id,
      details: { from: order.status, to: status, reason: options.reason || null },
    }, db);
  }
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
  regenerateDeliveryCode,
  recoverPendingOrderEffects,
  respondToAssignment,
  updateOrderStatus,
};
