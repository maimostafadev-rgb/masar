const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DIRECTIONS_ENDPOINT,
  getRoadDistance,
} = require('../src/services/routingService');

// Stubbed fetch checks provider behavior without making network requests.
function response(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => typeof payload === 'string' ? payload : JSON.stringify(payload),
  };
}

test('route requests use the approved endpoint and longitude-latitude order', async () => {
  let requestUrl;
  let requestOptions;
  const distance = await getRoadDistance(
    [31.2, 30.1],
    [31.3, 30.2],
    {
      apiKey: 'test-secret',
      fetchImpl: async (url, options) => {
        requestUrl = url;
        requestOptions = options;
        return response(200, { routes: [{ summary: { distance: 1250.5 } }] });
      },
    }
  );

  assert.equal(requestUrl, DIRECTIONS_ENDPOINT);
  assert.equal(distance, 1250.5);
  assert.equal(requestOptions.method, 'POST');
  assert.equal(requestOptions.headers.Authorization, 'test-secret');
  assert.deepEqual(JSON.parse(requestOptions.body).coordinates, [
    [31.2, 30.1],
    [31.3, 30.2],
  ]);
});

test('missing API key, timeout, invalid JSON, and invalid route responses fail closed', async () => {
  await assert.rejects(
    getRoadDistance([31, 30], [31.1, 30.1], { apiKey: '' }),
    { statusCode: 503, code: 'ROUTING_NOT_CONFIGURED' }
  );

  await assert.rejects(
    getRoadDistance([31, 30], [31.1, 30.1], {
      apiKey: 'test-secret',
      fetchImpl: async () => {
        const error = new Error('timeout');
        error.name = 'TimeoutError';
        throw error;
      },
    }),
    { statusCode: 503, code: 'ROUTING_TIMEOUT' }
  );

  await assert.rejects(
    getRoadDistance([31, 30], [31.1, 30.1], {
      apiKey: 'test-secret',
      fetchImpl: async () => response(200, 'not-json'),
    }),
    { statusCode: 503 }
  );

  await assert.rejects(
    getRoadDistance([31, 30], [31.1, 30.1], {
      apiKey: 'test-secret',
      fetchImpl: async () => response(200, { routes: [] }),
    }),
    { statusCode: 422, code: 'NO_ROUTABLE_ROUTE' }
  );

  await assert.rejects(
    getRoadDistance([31, 30], [31.1, 30.1], {
      apiKey: 'test-secret',
      fetchImpl: async () => response(404, { error: { code: 2010 } }),
    }),
    { statusCode: 422, code: 'NO_ROUTABLE_ROUTE' }
  );

  await assert.rejects(
    getRoadDistance([31, 30], [31.1, 30.1], {
      apiKey: 'test-secret',
      fetchImpl: async () => response(503, { error: 'unavailable' }),
    }),
    { statusCode: 503, code: 'ROUTING_UNAVAILABLE' }
  );
});

test('403 and 429 responses do not leak the API key or provider response to clients or logs', async () => {
  const originalError = console.error;
  const logs = [];
  console.error = (...values) => logs.push(values);
  try {
    for (const [status, code] of [
      [403, 'ROUTING_FORBIDDEN_OR_QUOTA'],
      [429, 'ROUTING_RATE_LIMITED'],
    ]) {
      await assert.rejects(
        getRoadDistance([31, 30], [31.1, 30.1], {
          apiKey: 'never-log-this-key',
          fetchImpl: async () => response(status, {
            error: {
              code: status === 403 ? 'FORBIDDEN' : 'RATE_LIMITED',
              message: 'never-log-this-key quota response with private coordinates',
            },
          }),
        }),
        (error) => {
          assert.equal(error.statusCode, 503);
          assert.equal(error.code, code);
          assert.doesNotMatch(error.message, /never-log-this-key/);
          return true;
        }
      );
    }
  } finally {
    console.error = originalError;
  }

  const loggedText = JSON.stringify(logs);
  assert.ok(!loggedText.includes('never-log-this-key'));
  assert.ok(!loggedText.includes('private coordinates'));
  assert.ok(loggedText.includes('FORBIDDEN'));
});

test('invalid coordinates are rejected before contacting the routing service', async () => {
  let called = false;
  await assert.rejects(
    getRoadDistance([31, 91], [31.1, 30.1], {
      apiKey: 'test-secret',
      fetchImpl: async () => {
        called = true;
        return response(200, { routes: [{ summary: { distance: 1 } }] });
      },
    }),
    { statusCode: 400 }
  );
  assert.equal(called, false);
});
