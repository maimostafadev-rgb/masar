const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createRequestHandler } = require('../server');
const { canAccessOrder } = require('../src/services/orderService');
const { requireRole } = require('../src/middleware/auth');
const { createLoginRateLimiter } = require('../src/middleware/loginRateLimit');
const { HttpError } = require('../src/utils/httpError');

// Injected services keep these tests focused on HTTP behavior.
async function withApi(overrides, run) {
  const server = http.createServer(createRequestHandler({
    authenticate: async (req) => {
      const identity = req.headers.authorization?.replace(/^Bearer /, '');
      if (!identity) {
        const error = new Error('Authentication required');
        error.statusCode = 401;
        throw error;
      }
      const users = {
        'merchant-token': { id: 'user-m1', role: 'merchant', profileId: 'merchant-01' },
        'other-merchant-token': { id: 'user-m2', role: 'merchant', profileId: 'merchant-02' },
        'courier-token': { id: 'user-c2', role: 'courier', profileId: 'courier-02' },
        'admin-token': { id: 'user-admin', role: 'admin', profileId: null },
      };
      const user = users[identity];
      if (!user) {
        const error = new Error('Invalid or expired authentication token');
        error.statusCode = 401;
        throw error;
      }
      return user;
    },
    requireRole,
    canAccessOrder,
    ...overrides,
  }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

async function request(baseUrl, path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, options);
  return { response, body: await response.json() };
}

function requestChunks(baseUrl, path, chunks, headers = {}) {
  const url = new URL(`${baseUrl}${path}`);
  return new Promise((resolve, reject) => {
    let responseReceived = false;
    const request = http.request({
      hostname: url.hostname,
      port: url.port,
      path: url.pathname,
      method: 'POST',
      headers,
    }, (response) => {
      responseReceived = true;
      const responseChunks = [];
      response.on('data', (chunk) => responseChunks.push(chunk));
      response.on('end', () => resolve({
        status: response.statusCode,
        headers: response.headers,
        body: JSON.parse(Buffer.concat(responseChunks).toString('utf8')),
      }));
    });
    request.on('error', (error) => {
      if (!responseReceived) reject(error);
    });
    for (const chunk of chunks) request.write(chunk);
    request.end();
  });
}

test('order creation requires merchant auth and ignores client merchant identity', async () => {
  let createdData;
  await withApi({
    createOrder: async (data) => {
      createdData = data;
      return {
        order: { _id: 'order-1', merchantId: data.merchantId, status: 'assigned' },
        trackingToken: 'a'.repeat(43),
      };
    },
  }, async (baseUrl) => {
    const anonymous = await request(baseUrl, '/api/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ merchantId: 'merchant-02' }),
    });
    assert.equal(anonymous.response.status, 401);
    assert.equal(createdData, undefined);

    const authorized = await request(baseUrl, '/api/orders', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer merchant-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        merchantId: 'merchant-02',
        role: 'admin',
        userId: 'user-admin',
        deliveryFee: 0.01,
        distanceKm: 0,
        quoteToken: 'signed-quote',
        customerDetails: { name: 'Customer', phone: '01001234567' },
        items: [],
      }),
    });
    assert.equal(authorized.response.status, 201);
    assert.equal(createdData.merchantId, 'merchant-01');
    assert.equal(createdData.role, undefined);
    assert.equal(createdData.userId, undefined);
    assert.equal(createdData.deliveryFee, undefined);
    assert.equal(createdData.distanceKm, undefined);
    assert.equal(createdData.quoteToken, 'signed-quote');
    assert.equal(authorized.body.data.trackingUrl, `http://localhost:5173/track/${'a'.repeat(43)}`);
  });
});

test('delivery quote identity is derived from the merchant JWT', async () => {
  let quotedMerchantId;
  await withApi({
    quoteOrder: async (merchantId, deliveryAddress) => {
      quotedMerchantId = merchantId;
      return { area: deliveryAddress.area, deliveryFee: 35, quoteToken: 'quote' };
    },
  }, async (baseUrl) => {
    const { response, body } = await request(baseUrl, '/api/orders/quote', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer merchant-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        merchantId: 'merchant-02',
        deliveryAddress: { area: 'وسط البلد' },
      }),
    });
    assert.equal(response.status, 200);
    assert.equal(quotedMerchantId, 'merchant-01');
    assert.equal(body.data.deliveryFee, 35);
  });
});

test('delivery area and admin pricing routes require the appropriate authenticated role', async () => {
  await withApi({
    getPricingSettings: async () => ({ baseFee: 30, pricePerKm: 5 }),
  }, async (baseUrl) => {
    const areas = await request(baseUrl, '/api/delivery-areas', {
      headers: { Authorization: 'Bearer merchant-token' },
    });
    assert.equal(areas.response.status, 200);
    assert.equal(areas.body.data.governorates[0].value, 'cairo');
    assert.equal(areas.body.data.areas.includes('المهندسين'), false);

    const denied = await request(baseUrl, '/api/admin/delivery-pricing', {
      headers: { Authorization: 'Bearer courier-token' },
    });
    assert.equal(denied.response.status, 403);
  });
});

test('courier list preserves public profile fields and excludes dispatch internals', async () => {
  const courier = {
    _id: 'courier-01',
    name: 'Courier Name',
    phone: '01000000000',
    vehicle: 'motorbike',
    area: 'Downtown',
    status: 'busy',
    location: { coordinates: [31.2, 30.1] },
    assignmentOperationId: 'dispatch:order-1:0',
    dispatchClaim: { claimId: 'legacy-claim' },
    releaseReceipt: { operationId: 'release-1' },
    activeOrderId: 'order-1',
    internalNotes: 'not for API',
  };
  await withApi({
    getDB: () => ({
      collection: (name) => {
        assert.equal(name, 'couriers');
        return {
          find: () => ({
            limit() { return this; },
            toArray: async () => [courier],
          }),
        };
      },
    }),
  }, async (baseUrl) => {
    const { response, body } = await request(baseUrl, '/api/couriers', {
      headers: { Authorization: 'Bearer admin-token' },
    });

    assert.equal(response.status, 200);
    assert.deepEqual(body.data, [{
      _id: 'courier-01',
      name: 'Courier Name',
      phone: '01000000000',
      vehicle: 'motorbike',
      area: 'Downtown',
      status: 'busy',
      location: { coordinates: [31.2, 30.1] },
    }]);
  });
});

test('only admins can edit delivery pricing settings', async () => {
  let updatedSettings;
  await withApi({
    getPricingSettings: async () => ({ baseFee: 30, pricePerKm: 5 }),
    updatePricingSettings: async (settings) => {
      updatedSettings = settings;
      return settings;
    },
  }, async (baseUrl) => {
    const denied = await request(baseUrl, '/api/admin/delivery-pricing', {
      method: 'PATCH',
      headers: {
        Authorization: 'Bearer merchant-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ baseFee: 100, pricePerKm: 1 }),
    });
    assert.equal(denied.response.status, 403);
    assert.equal(updatedSettings, undefined);

    const allowed = await request(baseUrl, '/api/admin/delivery-pricing', {
      method: 'PATCH',
      headers: {
        Authorization: 'Bearer admin-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ baseFee: 30, pricePerKm: 5 }),
    });
    assert.equal(allowed.response.status, 200);
    assert.deepEqual(updatedSettings, { baseFee: 30, pricePerKm: 5 });
  });
});

test('only admins can save merchant pickup coordinates', async () => {
  let update;
  await withApi({
    updateMerchantLocation: async (merchantId, coordinates) => {
      update = { merchantId, coordinates };
      return { merchantId, location: { coordinates } };
    },
  }, async (baseUrl) => {
    const merchantRequest = await request(
      baseUrl,
      '/api/admin/merchants/merchant-02/location',
      {
        method: 'PATCH',
        headers: {
          Authorization: 'Bearer merchant-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ coordinates: [31.2, 30.1] }),
      }
    );
    assert.equal(merchantRequest.response.status, 403);
    assert.equal(update, undefined);

    const adminRequest = await request(
      baseUrl,
      '/api/admin/merchants/merchant-02/location',
      {
        method: 'PATCH',
        headers: {
          Authorization: 'Bearer admin-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ coordinates: [31.2, 30.1] }),
      }
    );
    assert.equal(adminRequest.response.status, 200);
    assert.deepEqual(update, { merchantId: 'merchant-02', coordinates: [31.2, 30.1] });
  });
});

test('changed delivery quote is returned for reconfirmation without creating the order', async () => {
  const { HttpError } = require('../src/utils/httpError');
  await withApi({
    createOrder: async () => {
      const error = new HttpError(409, 'Delivery fee changed');
      error.code = 'DELIVERY_QUOTE_CHANGED';
      error.details = { quote: { deliveryFee: 35.01, quoteToken: 'new-quote' } };
      throw error;
    },
  }, async (baseUrl) => {
    const { response, body } = await request(baseUrl, '/api/orders', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer merchant-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        customerDetails: { name: 'Customer', phone: '01001234567' },
        deliveryAddress: {},
        items: [],
        quoteToken: 'old-quote',
      }),
    });
    assert.equal(response.status, 409);
    assert.deepEqual(body.data.quote, { deliveryFee: 35.01, quoteToken: 'new-quote' });
  });
});

test('merchant cannot read another merchant order', async () => {
  await withApi({
    getOrderById: async () => ({ _id: 'order-2', merchantId: 'merchant-02' }),
  }, async (baseUrl) => {
    const { response, body } = await request(baseUrl, '/api/orders/order-2', {
      headers: { Authorization: 'Bearer merchant-token' },
    });
    assert.equal(response.status, 404);
    assert.equal(body.error, 'Order not found');
  });
});

test('courier identity comes from JWT, not query or body fields', async () => {
  let filter;
  await withApi({
    listOrders: async (value) => {
      filter = value;
      return [];
    },
    getOrderById: async () => ({
      _id: 'order-3',
      assignedCourierId: 'courier-01',
      status: 'assigned',
    }),
    updateOrderStatus: async () => {
      throw new Error('Must not update an order assigned to another courier');
    },
  }, async (baseUrl) => {
    const available = await request(
      baseUrl,
      '/api/orders/available?courierId=courier-01',
      { headers: { Authorization: 'Bearer courier-token' } }
    );
    assert.equal(available.response.status, 200);
    assert.deepEqual(filter, { status: 'assigned', assignedCourierId: 'courier-02', page: null, limit: null });

    const update = await request(baseUrl, '/api/orders/order-3/status', {
      method: 'PATCH',
      headers: {
        Authorization: 'Bearer courier-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        status: 'delivered',
        role: 'admin',
        actorId: 'user-admin',
        assignedCourierId: 'courier-01',
      }),
    });
    assert.equal(update.response.status, 404);
    assert.equal(update.body.error, 'Order not found');
  });
});

test('only admins can provision linked accounts or additional admins', async () => {
  let provisionCalled = false;
  let adminProvisionCalled = false;
  await withApi({
    createLinkedAccount: async () => {
      provisionCalled = true;
      return { id: 'user-new', role: 'merchant' };
    },
    createAdminAccount: async (account, createdBy) => {
      adminProvisionCalled = true;
      return { id: 'admin-new', role: 'admin', createdBy };
    },
  }, async (baseUrl) => {
    const { response } = await request(baseUrl, '/api/admin/accounts', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer courier-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ role: 'admin' }),
    });
    assert.equal(response.status, 403);
    assert.equal(provisionCalled, false);

    const adminResponse = await request(baseUrl, '/api/admin/accounts', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer admin-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        role: 'admin',
        email: 'new-admin@example.test',
        password: 'secure-password-123',
      }),
    });
    assert.equal(adminResponse.response.status, 201);
    assert.equal(adminResponse.body.data.role, 'admin');
    assert.equal(adminProvisionCalled, true);
  });
});

test('login attempts are limited per client IP and successful login resets the limit', async () => {
  let failures = 0;
  const limiter = createLoginRateLimiter({ maxAttempts: 2, windowMs: 60000 });
  await withApi({
    loginRateLimiter: limiter,
    login: async () => {
      failures += 1;
      if (failures === 2) return { token: 'valid-token', user: { role: 'merchant' } };
      const error = new Error('Invalid email or password');
      error.statusCode = 401;
      throw error;
    },
  }, async (baseUrl) => {
    const options = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'merchant@example.test', password: 'wrong-password' }),
    };
    assert.equal((await request(baseUrl, '/api/auth/login', options)).response.status, 401);
    assert.equal((await request(baseUrl, '/api/auth/login', options)).response.status, 200);
    assert.equal((await request(baseUrl, '/api/auth/login', options)).response.status, 401);
    assert.equal((await request(baseUrl, '/api/auth/login', options)).response.status, 401);

    const limited = await request(baseUrl, '/api/auth/login', options);
    assert.equal(limited.response.status, 429);
    assert.equal(limited.response.headers.get('retry-after'), '60');
    assert.equal(failures, 4);
  });
});

test('default login rate limit allows ten attempts before returning 429', async () => {
  const limiter = createLoginRateLimiter();
  let attempts = 0;
  await withApi({
    loginRateLimiter: limiter,
    login: async () => {
      attempts += 1;
      const error = new Error('Invalid email or password');
      error.statusCode = 401;
      throw error;
    },
  }, async (baseUrl) => {
    const options = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'merchant@example.test', password: 'wrong-password' }),
    };
    for (let attempt = 0; attempt < 10; attempt += 1) {
      assert.equal((await request(baseUrl, '/api/auth/login', options)).response.status, 401);
    }

    const limited = await request(baseUrl, '/api/auth/login', options);
    assert.equal(limited.response.status, 429);
    assert.equal(limited.response.headers.get('retry-after'), '900');
    assert.equal(attempts, 10);
  });
});

test('logout revokes the authenticated JWT', async () => {
  let revokedAuth;
  await withApi({
    authenticate: async (req) => {
      req.auth = { tokenId: 'test-token-id', expiresAt: 2000000000 };
      return { id: 'user-admin', role: 'admin', profileId: null };
    },
    revokeToken: async (auth) => { revokedAuth = auth; },
  }, async (baseUrl) => {
    const { response, body } = await request(baseUrl, '/api/auth/logout', {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-token' },
    });
    assert.equal(response.status, 200);
    assert.equal(body.ok, true);
    assert.deepEqual(revokedAuth, { tokenId: 'test-token-id', expiresAt: 2000000000 });
  });
});

test('merchant ledger queries remain scoped to the linked merchant', async () => {
  let filters;
  await withApi({
    LEDGER_TYPES: ['order_cash_in'],
    listLedgerEntries: async (value) => {
      filters = value;
      return { entries: [], pagination: { page: 1, limit: 20, total: 0, pages: 0 } };
    },
  }, async (baseUrl) => {
    const { response } = await request(
      baseUrl,
      '/api/ledger?merchant=merchant-02&courier=courier-01',
      { headers: { Authorization: 'Bearer merchant-token' } }
    );
    assert.equal(response.status, 200);
    assert.equal(filters.merchant, 'merchant-01');
    assert.equal(filters.courier, 'courier-01');
  });
});

test('oversized content-length requests get one 413 and close the connection', async () => {
  await withApi({ loginRateLimiter: createLoginRateLimiter() }, async (baseUrl) => {
    const body = Buffer.alloc(1_000_001, 0x20);
    const result = await requestChunks(
      baseUrl,
      '/api/auth/login',
      [body],
      { 'Content-Length': String(body.length) }
    );
    assert.equal(result.status, 413);
    assert.equal(result.body.error, 'Request body too large');
    assert.equal(result.headers.connection, 'close');
  });
});

test('chunked requests stop accumulating at the body limit and return 413', async () => {
  await withApi({ loginRateLimiter: createLoginRateLimiter() }, async (baseUrl) => {
    const chunk = Buffer.alloc(100_001, 0x20);
    const result = await requestChunks(
      baseUrl,
      '/api/auth/login',
      Array.from({ length: 11 }, () => chunk),
      { 'Transfer-Encoding': 'chunked' }
    );
    assert.equal(result.status, 413);
    assert.equal(result.body.error, 'Request body too large');
    assert.equal(result.headers.connection, 'close');
  });
});

test('public tracking returns only the limited tracking projection', async () => {
  let lookupToken;
  await withApi({
    getOrderByTrackingToken: async (token) => {
      lookupToken = token;
      return { status: 'on_the_way', updatedAt: '2026-12-22T12:00:00Z' };
    },
  }, async (baseUrl) => {
    const { response, body } = await request(baseUrl, `/api/track/${'b'.repeat(43)}`);
    assert.equal(response.status, 200);
    assert.equal(lookupToken, 'b'.repeat(43));
    assert.deepEqual(body.data, {
      status: 'on_the_way',
      updatedAt: '2026-12-22T12:00:00Z',
    });
  });
});

test('geocode route requires merchant or admin auth', async () => {
  let geocodedAddress;
  await withApi({
    geocodeAddress: async (address) => {
      geocodedAddress = address;
      return { coordinates: [31.312366, 30.124603], approximate: true };
    },
  }, async (baseUrl) => {
    const anonymous = await request(baseUrl, '/api/geocode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address: 'Shagret Mariem, El Matareya, Cairo' }),
    });
    assert.equal(anonymous.response.status, 401);
    assert.equal(geocodedAddress, undefined);

    const authorized = await request(baseUrl, '/api/geocode', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer merchant-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ address: 'Shagret Mariem, El Matareya, Cairo' }),
    });
    assert.equal(authorized.response.status, 200);
    assert.equal(geocodedAddress, 'Shagret Mariem, El Matareya, Cairo');
    assert.deepEqual(authorized.body.data.coordinates, [31.312366, 30.124603]);
  });
});


test('known quote configuration errors return their safe code instead of internal error', async () => {
  await withApi({
    quoteOrder: async () => {
      const error = new HttpError(
        503,
        'Road routing is disabled until the OpenRouteService account budget is configured.'
      );
      error.code = 'ROUTING_BUDGET_NOT_CONFIGURED';
      throw error;
    },
  }, async (baseUrl) => {
    const { response, body } = await request(baseUrl, '/api/orders/quote', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer merchant-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ deliveryAddress: { area: 'المطرية' } }),
    });
    assert.equal(response.status, 503);
    assert.equal(body.code, 'ROUTING_BUDGET_NOT_CONFIGURED');
    assert.match(body.error, /OpenRouteService/);
  });
});

test('delivery code regeneration route: merchant/admin only, no-store, rate limited', async () => {
  let calls = 0;
  await withApi({
    getDB: () => ({}),
    regenerateDeliveryCode: async (orderId, user) => {
      calls += 1;
      return { orderId, orderNumber: 'MSR-TEST-1', deliveryCode: '654321', role: user.role };
    },
  }, async (baseUrl) => {
    const path = '/api/orders/order-1/delivery-code/regenerate';
    const courier = await request(baseUrl, path, {
      method: 'POST',
      headers: { Authorization: 'Bearer courier-token', 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(courier.response.status, 403);
    assert.equal(calls, 0);

    const merchant = await request(baseUrl, path, {
      method: 'POST',
      headers: { Authorization: 'Bearer merchant-token', 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(merchant.response.status, 200);
    assert.equal(merchant.body.data.deliveryCode, '654321');
    assert.equal(merchant.response.headers.get('cache-control'), 'no-store');
  });

  await withApi({
    getDB: () => ({}),
    consumeSharedRateLimit: async () => 30,
    regenerateDeliveryCode: async () => { throw new Error('must not be called'); },
  }, async (baseUrl) => {
    const limited = await request(baseUrl, '/api/orders/order-1/delivery-code/regenerate', {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-token', 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(limited.response.status, 429);
    assert.equal(limited.body.code, 'DELIVERY_CODE_REGENERATE_RATE_LIMITED');
  });
});
