// تسعير التوصيل: عرض سعر موقّع قصير العمر. وضع demo صريح لغير الإنتاج فقط،
// والإنتاج يظل fail-closed لو خدمة الطرق أو ميزانيتها غير مهيأة.
const crypto = require('crypto');
const { getDB } = require('../config/database');
const { getConfig } = require('../config/env');
const { getJwtSecret } = require('../middleware/auth');
const { consumeSharedRateLimit } = require('../middleware/loginRateLimit');
const { HttpError } = require('../utils/httpError');
const {
  isGizaArea,
  validateCoordinates,
  validateDeliveryAddress,
} = require('../utils/location');
const { getRoadRoute } = require('./routingService');

const SETTINGS_ID = 'delivery-pricing';
const DEFAULT_SETTINGS = Object.freeze({ baseFee: 30, pricePerKm: 5 });
const QUOTE_LIFETIME_MS = 5 * 60 * 1000;
const ROUTING_BUDGET_ENV = 'OPENROUTESERVICE_GLOBAL_BUDGET';
const ROUTING_WINDOW_ENV = 'OPENROUTESERVICE_BUDGET_WINDOW_MS';

async function authorizeRoutingRequest(db = getDB(), env = process.env) {
  const limit = Number(env[ROUTING_BUDGET_ENV]);
  const windowMs = Number(env[ROUTING_WINDOW_ENV]);
  if (!Number.isSafeInteger(limit) || limit < 1
    || !Number.isSafeInteger(windowMs) || windowMs < 1) {
    const error = new HttpError(
      503,
      'Road routing is disabled until the OpenRouteService account budget is configured.'
    );
    error.code = 'ROUTING_BUDGET_NOT_CONFIGURED';
    throw error;
  }

  const retryAfter = await consumeSharedRateLimit(
    db,
    'routing-provider',
    'global',
    limit,
    windowMs
  );
  if (retryAfter) {
    const error = new HttpError(429, 'The shared road-routing budget is currently exhausted.');
    error.code = 'ROUTING_BUDGET_EXHAUSTED';
    error.details = { retryAfter };
    throw error;
  }
}

function decimalFraction(value) {
  const text = String(value).trim().toLowerCase();
  const match = text.match(/^([+-]?)(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/);
  if (!match) throw new HttpError(400, 'Pricing values must be valid numbers');

  const sign = match[1] === '-' ? -1n : 1n;
  const fraction = match[3] || '';
  const exponent = Number(match[4] || 0);
  let numerator = BigInt(`${match[2]}${fraction}`) * sign;
  const scale = fraction.length - exponent;

  if (scale <= 0) {
    numerator *= 10n ** BigInt(-scale);
    return { numerator, denominator: 1n };
  }
  return { numerator, denominator: 10n ** BigInt(scale) };
}

function roundHalfUp(numerator, denominator) {
  if (numerator < 0n || denominator <= 0n) {
    throw new HttpError(400, 'Pricing values must be non-negative');
  }
  return (2n * numerator + denominator) / (2n * denominator);
}

function calculateDeliveryFee(distanceMeters, settings) {
  if (!Number.isFinite(distanceMeters) || distanceMeters < 0) {
    throw new HttpError(502, 'The routing service returned an invalid distance');
  }

  const base = decimalFraction(settings.baseFee);
  const rate = decimalFraction(settings.pricePerKm);
  const distance = decimalFraction(distanceMeters);
  if (base.numerator < 0n || rate.numerator < 0n) {
    throw new HttpError(500, 'Delivery pricing settings are invalid');
  }

  const denominator = base.denominator
    * distance.denominator
    * rate.denominator
    * 1000n;
  // Integer arithmetic keeps half-piaster rounding deterministic.
  const feeNumerator = (
    base.numerator
      * distance.denominator
      * rate.denominator
      * 1000n
  ) + (distance.numerator * rate.numerator * base.denominator);
  const feeCents = roundHalfUp(feeNumerator * 100n, denominator);

  return {
    deliveryFeeCents: Number(feeCents),
    deliveryFee: Number(feeCents) / 100,
  };
}

function isValidSettings(settings) {
  return settings
    && Number.isFinite(settings.baseFee)
    && settings.baseFee >= 0
    && Number.isFinite(settings.pricePerKm)
    && settings.pricePerKm >= 0;
}

async function getPricingSettings(db = getDB()) {
  const settings = await db.collection('settings').findOne({ _id: SETTINGS_ID });
  if (!settings) return { ...DEFAULT_SETTINGS };
  if (!isValidSettings(settings)) {
    throw new HttpError(500, 'Delivery pricing settings are invalid');
  }
  return {
    baseFee: settings.baseFee,
    pricePerKm: settings.pricePerKm,
  };
}

async function updatePricingSettings(input, db = getDB()) {
  if (!isValidSettings(input)) {
    throw new HttpError(400, 'Base fee and price per kilometer must be non-negative numbers');
  }

  const settings = {
    _id: SETTINGS_ID,
    baseFee: input.baseFee,
    pricePerKm: input.pricePerKm,
    updatedAt: new Date(),
  };
  await db.collection('settings').updateOne(
    { _id: SETTINGS_ID },
    { $set: settings },
    { upsert: true }
  );
  return { baseFee: settings.baseFee, pricePerKm: settings.pricePerKm };
}


function straightLineDistanceMeters(first, second) {
  const radians = (degrees) => degrees * Math.PI / 180;
  const latDelta = radians(second[1] - first[1]);
  const lngDelta = radians(second[0] - first[0]);
  const a = Math.sin(latDelta / 2) ** 2
    + Math.cos(radians(first[1])) * Math.cos(radians(second[1]))
    * Math.sin(lngDelta / 2) ** 2;
  return Math.round(6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

function addressHash(address) {
  return crypto.createHash('sha256')
    .update(JSON.stringify(address))
    .digest('hex');
}

function signQuote(payload, secret = getJwtSecret()) {
  // The signed quote binds the preview to a merchant, address, and fee snapshot.
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto.createHmac('sha256', secret)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${signature}`;
}

function verifyQuote(token, secret = getJwtSecret()) {
  if (typeof token !== 'string') return null;
  const [encoded, signature, ...rest] = token.split('.');
  if (!encoded || !signature || rest.length) return null;

  const expected = crypto.createHmac('sha256', secret).update(encoded).digest();
  const actual = Buffer.from(signature, 'base64url');
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!payload || !Number.isInteger(payload.expiresAt) || payload.expiresAt <= Date.now()) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

async function calculateQuote({
  merchantId,
  deliveryAddress,
  db = getDB(),
  routeDistance = getRoadRoute,
  authorizeRouting = authorizeRoutingRequest,
  now = Date.now(),
}) {
  const address = validateDeliveryAddress(deliveryAddress);
  const merchant = await db.collection('merchants').findOne(
    { _id: merchantId },
    { projection: { area: 1, location: 1 } }
  );
  if (!merchant) throw new HttpError(404, 'Merchant profile not found');
  if (isGizaArea(merchant.area)) {
    throw new HttpError(403, 'This merchant is outside the active Cairo delivery area');
  }
  if (!merchant.location?.coordinates) {
    throw new HttpError(
      422,
      'The merchant pickup location is not set. Ask an administrator to save it before creating orders.'
    );
  }
  const pickupCoordinates = validateCoordinates(
    merchant.location?.coordinates,
    'Store pickup'
  );

  const pricingMode = getConfig().deliveryPricingMode;
  let distanceMeters;
  let routeDurationSeconds = null;
  let routeGeometry = null;
  if (pricingMode === 'demo') {
    // Demo تقدير خط مستقيم للتجربة المحلية فقط، وليس مسافة طريق حقيقية.
    distanceMeters = straightLineDistanceMeters(
      pickupCoordinates,
      address.location.coordinates
    );
    routeDurationSeconds = Math.round((distanceMeters / 25000) * 3600);
  } else {
    // Reserve the shared provider budget before making the external request.
    await authorizeRouting(db);
    const routeResult = await routeDistance(
      pickupCoordinates,
      address.location.coordinates
    );
    if (typeof routeResult === 'number') {
      distanceMeters = routeResult;
    } else if (routeResult && Number.isFinite(routeResult.distanceMeters)) {
      distanceMeters = routeResult.distanceMeters;
      routeDurationSeconds = Number.isFinite(routeResult.durationSeconds)
        ? routeResult.durationSeconds
        : null;
      routeGeometry = routeResult.geometry?.type === 'LineString'
        && Array.isArray(routeResult.geometry.coordinates)
        ? routeResult.geometry
        : null;
    } else {
      throw new HttpError(503, 'Road distance could not be calculated. Please retry shortly.');
    }
  }
  const settings = await getPricingSettings(db);
  const fee = calculateDeliveryFee(distanceMeters, settings);
  const quote = {
    distanceMeters,
    distanceKm: distanceMeters / 1000,
    baseFee: settings.baseFee,
    pricePerKm: settings.pricePerKm,
    deliveryFee: fee.deliveryFee,
    deliveryFeeCents: Number(fee.deliveryFeeCents),
    pricingMode,
    routeGeometry,
    routeDurationSeconds,
  };
  const quoteToken = signQuote({
    merchantId: String(merchantId),
    addressHash: addressHash(address),
    ...quote,
    expiresAt: now + QUOTE_LIFETIME_MS,
  });

  return { ...quote, quoteToken };
}

async function confirmQuote({
  merchantId,
  deliveryAddress,
  quoteToken,
  db = getDB(),
  routeDistance = getRoadDistance,
  authorizeRouting = authorizeRoutingRequest,
}) {
  const address = validateDeliveryAddress(deliveryAddress);
  const previousQuote = verifyQuote(quoteToken);
  if (!previousQuote
    || previousQuote.merchantId !== String(merchantId)
    || previousQuote.addressHash !== addressHash(address)
    || !Number.isInteger(previousQuote.deliveryFeeCents)) {
    throw new HttpError(409, 'Delivery quote expired or changed. Review a new quote before confirming.');
  }

  if (previousQuote.pricingMode === 'demo'
    && getConfig().deliveryPricingMode !== 'demo') {
    throw new HttpError(503, 'Demo delivery pricing is disabled');
  }
  const currentQuote = await calculateQuote({
    merchantId,
    deliveryAddress: address,
    db,
    routeDistance,
    authorizeRouting,
  });
  if (currentQuote.deliveryFeeCents !== previousQuote.deliveryFeeCents) {
    const error = new HttpError(
      409,
      'Delivery fee changed. Review the updated fee and confirm again.'
    );
    error.code = 'DELIVERY_QUOTE_CHANGED';
    error.details = { quote: currentQuote };
    throw error;
  }
  return currentQuote;
}

module.exports = {
  DEFAULT_SETTINGS,
  authorizeRoutingRequest,
  calculateDeliveryFee,
  calculateQuote,
  confirmQuote,
  getPricingSettings,
  updatePricingSettings,
};
