const { getDB } = require('../config/database');
const { HttpError } = require('../utils/httpError');
const { validateCoordinates } = require('../utils/location');

async function updateMerchantLocation(merchantId, coordinates, db = getDB()) {
  // Validate coordinates before saving so dispatch reads a known format.
  const location = { coordinates: validateCoordinates(coordinates, 'Store pickup') };
  const result = await db.collection('merchants').updateOne(
    { _id: merchantId },
    { $set: { location, updatedAt: new Date() } }
  );
  if (!result.matchedCount) throw new HttpError(404, 'Merchant profile not found');
  return { merchantId, location };
}

module.exports = { updateMerchantLocation };
