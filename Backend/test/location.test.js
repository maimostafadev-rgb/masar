const test = require('node:test');
const assert = require('node:assert/strict');
const seedData = require('../src/data/seedData.json');
const {
  CAIRO_AREAS,
  getDeliveryAreas,
  validateCoordinates,
  validateDeliveryAddress,
} = require('../src/utils/location');
const { updateMerchantLocation } = require('../src/services/merchantLocationService');

// These checks use fixture data so validation never writes to the database.
test('delivery area options use existing Cairo seed areas and retain other-area input', () => {
  const options = getDeliveryAreas();
  assert.deepEqual(options.areas, CAIRO_AREAS);
  assert.equal(options.governorates.length, 1);
  assert.equal(options.governorates[0].value, 'cairo');
  assert.equal(options.allowOtherArea, true);
});

test('new delivery addresses accept Cairo and reject Giza selections', () => {
  const address = {
    governorate: 'cairo',
    area: 'وسط البلد',
    street: 'Talaat Harb Street',
    location: { coordinates: [31.2357, 30.0444] },
  };
  assert.equal(validateDeliveryAddress(address).city, 'وسط البلد');
  assert.throws(
    () => validateDeliveryAddress({ ...address, governorate: 'giza' }),
    { statusCode: 400 }
  );
  assert.throws(
    () => validateDeliveryAddress({ ...address, area: 'الشيخ زايد' }),
    { statusCode: 400 }
  );
  assert.throws(
    () => validateDeliveryAddress({ ...address, area: 'Sheikh Zayed' }),
    { statusCode: 400 }
  );
});

test('coordinates must be numeric longitude-latitude pairs within range', () => {
  assert.deepEqual(validateCoordinates([31.2, 30.1]), [31.2, 30.1]);
  for (const coordinates of [
    undefined,
    [31.2],
    ['31.2', 30.1],
    [181, 30.1],
    [31.2, -91],
    [Number.NaN, 30.1],
  ]) {
    assert.throws(() => validateCoordinates(coordinates), { statusCode: 400 });
  }
});

test('demo seed merchants and couriers are all inside Cairo delivery areas', () => {
  assert.equal(seedData.merchants.length, 20);
  assert.equal(seedData.couriers.length, 20);
  for (const record of [...seedData.merchants, ...seedData.couriers]) {
    assert.ok(record.location?.coordinates, `${record.id} needs coordinates`);
    assert.doesNotThrow(() => validateCoordinates(record.location.coordinates));
  }
});

test('admin location updates persist only validated actual coordinates', async () => {
  let update;
  const db = {
    collection(name) {
      assert.equal(name, 'merchants');
      return {
        async updateOne(filter, change) {
          update = { filter, change };
          return { matchedCount: 1 };
        },
      };
    },
  };

  const result = await updateMerchantLocation('merchant-01', [31.2, 30.1], db);
  assert.deepEqual(result.location.coordinates, [31.2, 30.1]);
  assert.deepEqual(update.change.$set.location.coordinates, [31.2, 30.1]);
  await assert.rejects(
    updateMerchantLocation('merchant-01', [31, 91], db),
    { statusCode: 400 }
  );
});
