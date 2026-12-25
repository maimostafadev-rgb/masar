// اختبارات تحويل العنوان لإحداثيات بمحاكاة Nominatim: مفيش شبكة حقيقية،
// وبنتأكد من User-Agent وحدود القاهرة والكاش والفشل بالعربي.
const test = require('node:test');
const assert = require('node:assert/strict');
const { addressVariants, geocodeAddress } = require('../src/services/geocodeService');

test('address variants simplify a precise Cairo address gradually', () => {
  assert.deepEqual(
    addressVariants('2 Tawfik Rebat, Shagret Mariem, El Matareya, Cairo Governorate'),
    [
      '2 Tawfik Rebat, Shagret Mariem, El Matareya, Cairo Governorate',
      'Shagret Mariem, El Matareya, Cairo Governorate',
      'El Matareya, Cairo Governorate',
      'Tawfik Rebat, Shagret Mariem, El Matareya, Cairo Governorate',
    ],
  );
});

test('geocode falls back to the neighborhood and caches the result', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    const query = url.searchParams.get('q');
    const results = query.startsWith('Shagret Mariem')
      ? [{ lat: '30.124603', lon: '31.312366', display_name: 'Shagret Mariem, El Matareya, Cairo', importance: 0.5 }]
      : [];
    return { ok: true, json: async () => results };
  };
  const address = '2 Tawfik Rebat, Shagret Mariem, El Matareya, Cairo Governorate';
  const result = await geocodeAddress(address, { fetchImpl });
  assert.deepEqual(result.coordinates, [31.312366, 30.124603]);
  assert.equal(result.approximate, true);
  assert.equal(calls.length, 2);
  assert.match(calls[0].options.headers['User-Agent'], /MasarDeliveryPlatform/);
  assert.match(calls[0].url, /countrycodes=eg/);
  assert.match(calls[0].url, /viewbox=/);

  const cached = await geocodeAddress(address, { fetchImpl });
  assert.equal(cached.cached, true);
  assert.equal(calls.length, 2);
});

test('geocode reports a clear Arabic error when the address is not found', async () => {
  const fetchImpl = async () => ({ ok: true, json: async () => [] });
  await assert.rejects(
    geocodeAddress('عنوان غير موجود، القاهرة', { fetchImpl }),
    (error) => error.statusCode === 404 && /مش لاقي العنوان/.test(error.message),
  );
});
