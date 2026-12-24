require('dotenv').config({ path: require('path').join(__dirname, '.env') });
const http = require('http');
const { connectDB, getDB, closeDB } = require('./src/config/database');
const {
  authenticate,
  getJwtSecret,
  requireRole,
} = require('./src/middleware/auth');
const { createMongoLoginRateLimiter } = require('./src/middleware/loginRateLimit');
const {
  createLinkedAccount,
  createAdminAccount,
  getCurrentAccount,
  login,
  revokeToken,
} = require('./src/services/authService');
const {
  createOrder,
  getOrderById,
  getOrderByTrackingToken,
  listOrders,
  respondToAssignment,
  recoverPendingOrderEffects,
  updateOrderStatus,
  canAccessOrder,
  quoteOrder,
} = require('./src/services/orderService');
const {
  getPricingSettings,
  updatePricingSettings,
} = require('./src/services/deliveryPricingService');
const { updateMerchantLocation } = require('./src/services/merchantLocationService');
const { getDeliveryAreas } = require('./src/utils/location');
const {
  LEDGER_TYPES,
  createAdjustment,
  listLedgerEntries,
  settleLedgerEntry,
  getCourierStatement,
} = require('./src/services/ledgerService');
const { HttpError } = require('./src/utils/httpError');
const { recoverWaitingDispatches } = require('./src/services/dispatchService');

const PORT = process.env.PORT || 5000;
const BODY_LIMIT = 1_000_000;
const OVERSIZED_REQUEST_DRAIN_TIMEOUT_MS = 30_000;
const COURIER_RESPONSE_FIELDS = [
  '_id',
  'name',
  'phone',
  'vehicle',
  'area',
  'status',
  'location',
  'createdAt',
  'updatedAt',
];

function courierResponse(courier) {
  return Object.fromEntries(
    COURIER_RESPONSE_FIELDS
      .filter((field) => Object.prototype.hasOwnProperty.call(courier, field))
      .map((field) => [field, courier[field]])
  );
}

function allowedOrigins() {
  return (process.env.FRONTEND_ORIGIN || 'http://localhost:5173')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function setCorsHeaders(req, res) {
  const origin = req.headers.origin;
  res.setHeader('Vary', 'Origin');
  if (origin && allowedOrigins().includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS');
  }
}

function sendJson(req, res, status, data) {
  setCorsHeaders(req, res);
  res.statusCode = status;
  res.setHeader('Cache-Control', 'no-store');
  if (status === 204) {
    res.end();
    return;
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(data));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    // Bound request memory use before collecting the full body.
    const chunks = [];
    let bodyBytes = 0;
    let settled = false;
    const settle = (callback, value) => {
      if (settled) return;
      settled = true;
      callback(value);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bodyBytes += buffer.length;
      if (bodyBytes > BODY_LIMIT) {
        chunks.length = 0;
        settle(reject, new HttpError(413, 'Request body too large'));
        req.resume();
        return;
      }
      chunks.push(buffer);
    });
    req.on('end', () => {
      if (settled) return;
      const body = Buffer.concat(chunks).toString('utf8');
      if (!body) return settle(resolve, {});
      try {
        settle(resolve, JSON.parse(body));
      } catch {
        settle(reject, new HttpError(400, 'Invalid JSON body'));
      }
    });
    req.on('aborted', () => {
      settle(reject, new HttpError(400, 'Request was aborted'));
    });
    req.on('error', (error) => settle(reject, error));

    const contentLength = req.headers['content-length'];
    if (/^\d+$/.test(contentLength || '') && Number(contentLength) > BODY_LIMIT) {
      settle(reject, new HttpError(413, 'Request body too large'));
      req.resume();
    }
  });
}

function trackingUrl(token) {
  const baseUrl = process.env.PUBLIC_APP_URL || allowedOrigins()[0] || 'http://localhost:5173';
  return new URL(`/track/${encodeURIComponent(token)}`, baseUrl).toString();
}

function orderFilterForUser(user) {
  if (user.role === 'merchant') return { merchantId: user.profileId };
  if (user.role === 'courier') return { assignedCourierId: user.profileId };
  return {};
}

function createRequestHandler(overrides = {}) {
  const api = {
    authenticate,
    requireRole,
    getDB,
    loginRateLimiter: null,
    login,
    getCurrentAccount,
    revokeToken,
    createLinkedAccount,
    createAdminAccount,
    createOrder,
    getOrderById,
    getOrderByTrackingToken,
    listOrders,
    respondToAssignment,
    updateOrderStatus,
    canAccessOrder,
    quoteOrder,
    getPricingSettings,
    updatePricingSettings,
    updateMerchantLocation,
    LEDGER_TYPES,
    createAdjustment,
    listLedgerEntries,
    settleLedgerEntry,
    getCourierStatement,
    ...overrides,
  };
  if (!overrides.loginRateLimiter) {
    api.loginRateLimiter = createMongoLoginRateLimiter(api.getDB);
  }

  async function authenticatedUser(req, ...roles) {
    const user = await api.authenticate(req);
    if (roles.length) api.requireRole(user, ...roles);
    return user;
  }

  async function handleRequest(req, res) {
  try {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    if (req.method === 'OPTIONS') return sendJson(req, res, 204);

    if (req.method === 'GET' && path === '/') {
      return sendJson(req, res, 200, { ok: true, service: 'masar-backend' });
    }

    if (req.method === 'GET' && path === '/health') {
      await api.getDB().command({ ping: 1 });
      return sendJson(req, res, 200, { ok: true, database: api.getDB().databaseName });
    }

    if (req.method === 'POST' && path === '/api/auth/login') {
      const clientKey = req.socket?.remoteAddress || 'unknown';
      const retryAfter = await api.loginRateLimiter.consume(clientKey);
      if (retryAfter) {
        res.setHeader('Retry-After', String(retryAfter));
        throw new HttpError(429, 'Too many login attempts. Please try again later.');
      }
      const body = await readJsonBody(req);
      const result = await api.login(body.email, body.password);
      await api.loginRateLimiter.reset(clientKey);
      return sendJson(req, res, 200, { ok: true, data: result });
    }

    if (req.method === 'GET' && path === '/api/auth/me') {
      const user = await authenticatedUser(req);
      const account = await api.getCurrentAccount(user);
      return sendJson(req, res, 200, { ok: true, data: account });
    }

    if (req.method === 'POST' && path === '/api/auth/logout') {
      await authenticatedUser(req);
      await api.revokeToken(req.auth);
      return sendJson(req, res, 200, { ok: true, data: null });
    }

    if (req.method === 'POST' && path === '/api/admin/accounts') {
      const admin = await authenticatedUser(req, 'admin');
      const body = await readJsonBody(req);
      const account = body.role === 'admin'
        ? await api.createAdminAccount({
          email: body.email,
          password: body.password,
        }, admin.id)
        : await api.createLinkedAccount({
          role: body.role,
          profileId: body.profileId,
          email: body.email,
          password: body.password,
        }, admin.id);
      return sendJson(req, res, 201, { ok: true, data: account });
    }

    if (req.method === 'GET' && path === '/api/merchants') {
      await authenticatedUser(req, 'admin');
      const merchants = await api.getDB().collection('merchants').find({})
        .limit(100).toArray();
      return sendJson(req, res, 200, { ok: true, data: merchants });
    }

    if (req.method === 'GET' && path === '/api/couriers') {
      await authenticatedUser(req, 'admin');
      const couriers = await api.getDB().collection('couriers').find({})
        .limit(100).toArray();
      return sendJson(req, res, 200, { ok: true, data: couriers.map(courierResponse) });
    }

    if (req.method === 'GET' && path === '/api/delivery-areas') {
      await authenticatedUser(req, 'merchant', 'admin');
      return sendJson(req, res, 200, { ok: true, data: getDeliveryAreas() });
    }

    if (req.method === 'GET' && path === '/api/admin/delivery-pricing') {
      await authenticatedUser(req, 'admin');
      const settings = await api.getPricingSettings();
      return sendJson(req, res, 200, { ok: true, data: settings });
    }

    if (req.method === 'PATCH' && path === '/api/admin/delivery-pricing') {
      await authenticatedUser(req, 'admin');
      const body = await readJsonBody(req);
      const settings = await api.updatePricingSettings({
        baseFee: body.baseFee,
        pricePerKm: body.pricePerKm,
      });
      return sendJson(req, res, 200, { ok: true, data: settings });
    }

    const merchantLocationMatch = path.match(/^\/api\/admin\/merchants\/([^/]+)\/location$/);
    if (req.method === 'PATCH' && merchantLocationMatch) {
      await authenticatedUser(req, 'admin');
      const body = await readJsonBody(req);
      const result = await api.updateMerchantLocation(
        decodeURIComponent(merchantLocationMatch[1]),
        body.coordinates
      );
      return sendJson(req, res, 200, { ok: true, data: result });
    }

    const trackingMatch = path.match(/^\/api\/track\/([^/]+)$/);
    if (req.method === 'GET' && trackingMatch) {
      const order = await api.getOrderByTrackingToken(decodeURIComponent(trackingMatch[1]));
      if (!order) throw new HttpError(404, 'Tracking link is invalid');
      return sendJson(req, res, 200, { ok: true, data: order });
    }

    if (req.method === 'POST' && path === '/api/orders/quote') {
      const merchant = await authenticatedUser(req, 'merchant');
      const body = await readJsonBody(req);
      const quote = await api.quoteOrder(
        merchant.profileId,
        body.deliveryAddress
      );
      return sendJson(req, res, 200, { ok: true, data: quote });
    }

    if (req.method === 'POST' && path === '/api/orders') {
      const merchant = await authenticatedUser(req, 'merchant');
      const body = await readJsonBody(req);
      const result = await api.createOrder({
        merchantId: merchant.profileId,
        customerDetails: body.customerDetails,
        deliveryAddress: body.deliveryAddress,
        items: body.items,
        quoteToken: body.quoteToken,
      });
      const { trackingToken, order } = result;
      return sendJson(req, res, 201, {
        ok: true,
        data: { ...order, trackingUrl: trackingUrl(trackingToken) },
      });
    }

    if (req.method === 'GET' && path === '/api/orders/available') {
      const courier = await authenticatedUser(req, 'courier');
      const orders = await api.listOrders({
        status: 'assigned',
        assignedCourierId: courier.profileId,
      });
      return sendJson(req, res, 200, { ok: true, data: orders });
    }

    if (req.method === 'GET' && path === '/api/orders') {
      const user = await authenticatedUser(req, 'merchant', 'courier', 'admin');
      const orders = await api.listOrders(orderFilterForUser(user));
      return sendJson(req, res, 200, { ok: true, data: orders });
    }

    const decisionMatch = path.match(/^\/api\/orders\/([^/]+)\/(accept|reject)$/);
    if (req.method === 'PATCH' && decisionMatch) {
      const courier = await authenticatedUser(req, 'courier');
      const order = await api.respondToAssignment(
        decodeURIComponent(decisionMatch[1]),
        decisionMatch[2] === 'accept' ? 'accepted' : 'rejected',
        courier.profileId
      );
      return sendJson(req, res, 200, { ok: true, data: order });
    }

    const statusMatch = path.match(/^\/api\/orders\/([^/]+)\/status$/);
    if (req.method === 'PATCH' && statusMatch) {
      const user = await authenticatedUser(req, 'merchant', 'courier');
      const orderId = decodeURIComponent(statusMatch[1]);
      const existingOrder = await api.getOrderById(orderId);
      if (!existingOrder || !api.canAccessOrder(user, existingOrder)) {
        throw new HttpError(404, 'Order not found');
      }
      const body = await readJsonBody(req);
      const order = await api.updateOrderStatus(
        orderId,
        body.status,
        user.role,
        user.profileId
      );
      return sendJson(req, res, 200, { ok: true, data: order });
    }

    const orderMatch = path.match(/^\/api\/orders\/([^/]+)$/);
    if (req.method === 'GET' && orderMatch) {
      const user = await authenticatedUser(req, 'merchant', 'courier', 'admin');
      const order = await api.getOrderById(decodeURIComponent(orderMatch[1]));
      if (!order || !api.canAccessOrder(user, order)) {
        throw new HttpError(404, 'Order not found');
      }
      return sendJson(req, res, 200, { ok: true, data: order });
    }

    if (req.method === 'GET' && path === '/api/ledger') {
      const user = await authenticatedUser(req, 'admin', 'merchant', 'courier');
      const filters = {
        courier: url.searchParams.get('courier'),
        merchant: url.searchParams.get('merchant'),
        type: url.searchParams.get('type'),
        status: url.searchParams.get('status'),
        from: url.searchParams.get('from'),
        to: url.searchParams.get('to'),
        page: url.searchParams.get('page'),
        limit: url.searchParams.get('limit'),
      };

      if (filters.type && !api.LEDGER_TYPES.includes(filters.type)) {
        throw new HttpError(400, `type must be one of: ${api.LEDGER_TYPES.join(', ')}`);
      }
      if (filters.status && !['pending', 'settled'].includes(filters.status)) {
        throw new HttpError(400, 'status must be pending or settled');
      }
      if ((filters.from && Number.isNaN(new Date(filters.from).getTime()))
        || (filters.to && Number.isNaN(new Date(filters.to).getTime()))) {
        throw new HttpError(400, 'from and to must be valid ISO dates');
      }
      if (user.role === 'merchant') filters.merchant = user.profileId;
      if (user.role === 'courier') filters.courier = user.profileId;

      const result = await api.listLedgerEntries(filters);
      return sendJson(req, res, 200, {
        ok: true,
        data: result.entries,
        pagination: result.pagination,
      });
    }

    if (req.method === 'POST' && path === '/api/ledger/adjustment') {
      const admin = await authenticatedUser(req, 'admin');
      const body = await readJsonBody(req);
      const entry = await api.createAdjustment({
        amount: typeof body.amount === 'string' ? Number(body.amount) : body.amount,
        status: body.status,
        note: body.note,
        courier: body.courier,
        merchant: body.merchant,
        occurredAt: body.occurredAt,
      }, admin.id);
      return sendJson(req, res, 201, { ok: true, data: entry });
    }

    const ledgerSettlementMatch = path.match(/^\/api\/ledger\/([^/]+)\/settle$/);
    if (req.method === 'PATCH' && ledgerSettlementMatch) {
      const admin = await authenticatedUser(req, 'admin');
      const entry = await api.settleLedgerEntry(
        decodeURIComponent(ledgerSettlementMatch[1]),
        admin.id
      );
      return sendJson(req, res, 200, { ok: true, data: entry });
    }

    const statementMatch = path.match(/^\/api\/couriers\/([^/]+)\/statement$/);
    if (req.method === 'GET' && statementMatch) {
      const user = await authenticatedUser(req, 'admin', 'courier');
      const courierId = decodeURIComponent(statementMatch[1]);
      if (user.role === 'courier' && user.profileId !== courierId) {
        throw new HttpError(403, 'You can only read your own statement');
      }
      const date = url.searchParams.get('date');
      if (!date) throw new HttpError(400, 'date is required as YYYY-MM-DD');
      const statement = await api.getCourierStatement(courierId, date);
      return sendJson(req, res, 200, { ok: true, data: statement });
    }

    return sendJson(req, res, 404, { ok: false, error: 'Not found' });
  } catch (error) {
    const statusCode = Number.isInteger(error.statusCode) ? error.statusCode : 500;
    if (res.destroyed || res.writableEnded) return;
    if (statusCode === 413) {
      res.shouldKeepAlive = false;
      res.setHeader('Connection', 'close');
      res.once('finish', () => {
        if (req.complete) return;
        const drainTimeout = setTimeout(
          () => req.destroy(),
          OVERSIZED_REQUEST_DRAIN_TIMEOUT_MS
        );
        drainTimeout.unref();
        req.once('end', () => clearTimeout(drainTimeout));
      });
    }
    if (statusCode >= 500) console.error('Request failed:', error);
    const response = {
      ok: false,
      error: statusCode >= 500
        && error.code !== 'ROUTING_BUDGET_NOT_CONFIGURED'
        ? 'Internal server error'
        : error.message,
    };
    if (statusCode < 500 && Array.isArray(error.errors)) response.errors = error.errors;
    if (statusCode < 500 && error.details) response.data = error.details;
    return sendJson(req, res, statusCode, response);
  }
  }

  return handleRequest;
}

const handleRequest = createRequestHandler();
const server = http.createServer(handleRequest);
let recoveryTimer;
let recoveryRunning = false;
let recoveryPromise = Promise.resolve();
let dispatchRecoveryRunning = false;
let dispatchRecoveryPromise = Promise.resolve();

function runOrderEffectRecovery() {
  if (recoveryRunning) return recoveryPromise;
  recoveryRunning = true;
  recoveryPromise = (async () => {
    try {
      await recoverPendingOrderEffects();
    } catch (error) {
      console.error('Order effect recovery scan failed:', {
        errorName: error.name,
        message: error.message,
      });
    } finally {
      recoveryRunning = false;
    }
  })();
  return recoveryPromise;
}

function runDispatchRecovery() {
  if (dispatchRecoveryRunning) return dispatchRecoveryPromise;
  dispatchRecoveryRunning = true;
  dispatchRecoveryPromise = (async () => {
    try {
      await recoverWaitingDispatches();
    } catch (error) {
      console.error('Dispatch recovery scan failed:', {
        errorName: error.name,
        message: error.message,
      });
    } finally {
      dispatchRecoveryRunning = false;
    }
  })();
  return dispatchRecoveryPromise;
}

async function start() {
  getJwtSecret();
  await connectDB();
  await Promise.all([runOrderEffectRecovery(), runDispatchRecovery()]);
  recoveryTimer = setInterval(() => {
    runOrderEffectRecovery();
    runDispatchRecovery();
  }, 5000);
  recoveryTimer.unref();
  server.listen(PORT, () => {
    console.log(`Masar backend running on http://localhost:${PORT}`);
  });
}

async function shutdown() {
  if (recoveryTimer) clearInterval(recoveryTimer);
  server.close(async () => {
    await Promise.all([recoveryPromise, dispatchRecoveryPromise]);
    await closeDB();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

if (require.main === module) {
  start().catch((error) => {
    console.error('Failed to start server:', error.message);
    process.exitCode = 1;
  });
}

module.exports = { createRequestHandler, handleRequest };
