// موقع المندوب وتوفره وملكيته: المندوب يعدّل نفسه فقط، والموقع القديم لا يُعد حيًا.
const { getDB } = require('../config/database');
const { getConfig } = require('../config/env');
const { HttpError } = require('../utils/httpError');
const { validateCoordinates } = require('../utils/location');

function publicCourier(courier) {
  if (!courier) return null;
  const { dispatchClaim, releaseReceipt, assignmentOperationId, ...safe } = courier;
  return safe;
}

async function updateCourierLocation(courierId, coordinates, db = getDB()) {
  const validated = validateCoordinates(coordinates, 'Courier');
  const now = new Date();
  const result = await db.collection('couriers').updateOne(
    { _id: String(courierId) },
    { $set: { location: { coordinates: validated }, locationUpdatedAt: now, updatedAt: now } }
  );
  if (!result.matchedCount) throw new HttpError(404, 'Courier profile not found');
  return publicCourier(await db.collection('couriers').findOne({ _id: String(courierId) }));
}

// الحجز الحقيقي قيمة موجودة؛ null أو غياب الحقل معناهما لا حجز.
function hasCourierClaim(courier) {
  return courier?.activeOrderId != null
    || courier?.dispatchClaim != null
    || courier?.releaseReceipt != null;
}

async function updateCourierAvailability(courierId, available, db = getDB()) {
  if (typeof available !== 'boolean') throw new HttpError(400, 'available must be a boolean');
  const courier = await db.collection('couriers').findOne({ _id: String(courierId) });
  if (!courier) throw new HttpError(404, 'Courier profile not found');
  if (!available && (courier.status === 'busy' || hasCourierClaim(courier))) {
    throw new HttpError(409, 'Finish the active order before going offline');
  }
  // المندوب المشغول أو المحجوز يفضل على حالته؛ قلبها available مع بقاء
  // activeOrderId كان بيمنع التوزيع وبيعلّق تحريره بعد التسليم.
  if (courier.status === 'busy' || hasCourierClaim(courier)) {
    return publicCourier(courier);
  }
  const status = available ? 'available' : 'offline';
  const result = await db.collection('couriers').updateOne(
    {
      _id: String(courierId),
      status: { $ne: 'busy' },
      activeOrderId: { $in: [null] },
      dispatchClaim: { $in: [null] },
      releaseReceipt: { $in: [null] },
    },
    {
      $set: { status, availabilityUpdatedAt: new Date(), updatedAt: new Date() },
      $unset: { activeOrderId: '', dispatchClaim: '', releaseReceipt: '' },
    }
  );
  const current = await db.collection('couriers').findOne({ _id: String(courierId) });
  if (!current) throw new HttpError(404, 'Courier profile not found');
  if (!result.modifiedCount && !available
    && (current.status === 'busy' || hasCourierClaim(current))) {
    throw new HttpError(409, 'Finish the active order before going offline');
  }
  return publicCourier(current);
}

function freshCourierLocation(courier, now = Date.now(), maxAgeSeconds = getConfig().courierLocationMaxAgeSeconds) {
  const coordinates = courier?.location?.coordinates;
  const updatedAt = courier?.locationUpdatedAt ? new Date(courier.locationUpdatedAt).getTime() : NaN;
  if (!Array.isArray(coordinates) || !Number.isFinite(updatedAt)) return null;
  if (now - updatedAt > maxAgeSeconds * 1000 || updatedAt > now + 60_000) return null;
  try {
    return { coordinates: validateCoordinates(coordinates, 'Courier'), updatedAt: new Date(updatedAt) };
  } catch {
    return null;
  }
}

module.exports = { freshCourierLocation, hasCourierClaim, publicCourier, updateCourierAvailability, updateCourierLocation };
