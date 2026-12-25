const test = require('node:test');
const assert = require('node:assert/strict');
const {
  calculateDeliveryFee,
  calculateQuote,
  confirmQuote,
  authorizeRoutingRequest,
} = require('../src/services/deliveryPricingService');
const { getConfig } = require('../src/config/env');

const address = {
  governorate: 'cairo',
  area: 'وسط البلد',
  street: 'Talaat Harb Street',
  buildingDetails: '12',
  landmark: 'Near the square',
  location: { coordinates: [31.2357, 30.0444] },
};

// Injected routing and storage keep quote tests offline and repeatable.
async function withTestJwtSecret(run) {
  const previous = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'test-secret-that-is-at-least-thirty-two-bytes';
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previous;
  }
}

// اختبارات الطريق لازم تفعّل routing صراحة، لأن التطوير من غير إعداد
// بيستخدم demo. بنرجع القيمة القديمة بعد كل اختبار عشان منلوثش غيره.
async function withPricingMode(mode, run) {
  const previous = process.env.DELIVERY_PRICING_MODE;
  process.env.DELIVERY_PRICING_MODE = mode;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.DELIVERY_PRICING_MODE;
    else process.env.DELIVERY_PRICING_MODE = previous;
  }
}

function createDb({ location = [31.2, 30.1], area = 'وسط البلد', pricing } = {}) {
  return {
    collection(name) {
      return {
        async findOne(filter) {
          if (name === 'merchants') {
            if (filter._id !== 'merchant-01') return null;
            return {
              _id: 'merchant-01',
              area,
              ...(location ? { location: { coordinates: location } } : {}),
            };
          }
          if (name === 'settings') return pricing || null;
          return null;
        },
      };
    },
  };
}

test('delivery fee rounds an exact half-piaster upward without floating-point arithmetic', () => {
  const result = calculateDeliveryFee(1, { baseFee: 30, pricePerKm: 5 });
  assert.equal(result.deliveryFeeCents, 3001);
  assert.equal(result.deliveryFee, 30.01);
});

test('delivery fee uses distance meters converted to kilometers and the configured rate', () => {
  const result = calculateDeliveryFee(1250, { baseFee: 30, pricePerKm: 5 });
  assert.equal(result.deliveryFee, 36.25);
});

test('quote uses actual merchant and customer coordinates and returns a signed quote', async () => {
  await withPricingMode('routing', () => withTestJwtSecret(async () => {
    let routeCoordinates;
    const quote = await calculateQuote({
      merchantId: 'merchant-01',
      deliveryAddress: address,
      db: createDb({ pricing: { baseFee: 30, pricePerKm: 5 } }),
      authorizeRouting: async () => {},
      routeDistance: async (from, to) => {
        routeCoordinates = [from, to];
        return 1000;
      },
    });

    assert.deepEqual(routeCoordinates, [[31.2, 30.1], [31.2357, 30.0444]]);
    assert.equal(quote.distanceMeters, 1000);
    assert.equal(quote.distanceKm, 1);
    assert.equal(quote.deliveryFee, 35);
    assert.ok(quote.quoteToken);
  }));
});

test('quote cannot fall back to district coordinates when store pickup location is missing', async () => {
  let routeCalled = false;
  await assert.rejects(
    calculateQuote({
      merchantId: 'merchant-01',
      deliveryAddress: address,
      db: createDb({ location: null }),
      routeDistance: async () => {
        routeCalled = true;
        return 1000;
      },
    }),
    { statusCode: 422 }
  );
  assert.equal(routeCalled, false);
});

test('Giza merchant profiles cannot quote new Cairo delivery orders', async () => {
  let routeCalled = false;
  await assert.rejects(
    calculateQuote({
      merchantId: 'merchant-01',
      deliveryAddress: address,
      db: createDb({ area: 'المهندسين' }),
      routeDistance: async () => {
        routeCalled = true;
        return 1000;
      },
    }),
    { statusCode: 403 }
  );
  assert.equal(routeCalled, false);
});

test('a changed recalculated fee returns a refreshed quote without accepting the old quote', async () => {
  await withPricingMode('routing', () => withTestJwtSecret(async () => {
    const db = createDb({ pricing: { baseFee: 30, pricePerKm: 5 } });
    let routingAuthorizations = 0;
    const authorizeRouting = async () => { routingAuthorizations += 1; };
    const oldQuote = await calculateQuote({
      merchantId: 'merchant-01',
      deliveryAddress: address,
      db,
      authorizeRouting,
      routeDistance: async () => 1000,
    });

    await assert.rejects(
      confirmQuote({
        merchantId: 'merchant-01',
        deliveryAddress: address,
        quoteToken: oldQuote.quoteToken,
        db,
        authorizeRouting,
        routeDistance: async () => 1001,
      }),
      (error) => {
        assert.equal(error.statusCode, 409);
        assert.equal(error.code, 'DELIVERY_QUOTE_CHANGED');
        assert.equal(error.details.quote.deliveryFee, 35.01);
        return true;
      }
    );
    assert.equal(routingAuthorizations, 2);
  }));
});

test('quote routing fails closed before invoking the provider when the budget is unset', async () => {
  let providerCalled = false;
  await withPricingMode('routing', () => assert.rejects(
    calculateQuote({
      merchantId: 'merchant-01',
      deliveryAddress: address,
      db: createDb({ pricing: { baseFee: 30, pricePerKm: 5 } }),
      authorizeRouting: (db) => authorizeRoutingRequest(db, {}),
      routeDistance: async () => {
        providerCalled = true;
        return 1000;
      },
    }),
    { code: 'ROUTING_BUDGET_NOT_CONFIGURED' }
  ));
  assert.equal(providerCalled, false);
});

test('a changed address cannot reuse a previously signed quote', async () => {
  await withTestJwtSecret(async () => {
    const db = createDb({ pricing: { baseFee: 30, pricePerKm: 5 } });
    const quote = await calculateQuote({
      merchantId: 'merchant-01',
      deliveryAddress: address,
      db,
      authorizeRouting: async () => {},
      routeDistance: async () => 1000,
    });

    await assert.rejects(
      confirmQuote({
        merchantId: 'merchant-01',
        deliveryAddress: { ...address, street: 'Changed street' },
        quoteToken: quote.quoteToken,
        db,
        authorizeRouting: async () => {},
        routeDistance: async () => 1000,
      }),
      { statusCode: 409 }
    );
  });
});


test('pricing defaults to demo in development and routing in production', () => {
  assert.equal(getConfig({ NODE_ENV: 'development' }).deliveryPricingMode, 'demo');
  assert.equal(getConfig({ NODE_ENV: 'production' }).deliveryPricingMode, 'routing');
  assert.equal(
    getConfig({ NODE_ENV: 'development', DELIVERY_PRICING_MODE: 'routing' })
      .deliveryPricingMode,
    'routing'
  );
  assert.throws(
    () => getConfig({ NODE_ENV: 'production', DELIVERY_PRICING_MODE: 'demo' }),
    /not allowed in production/
  );
});
