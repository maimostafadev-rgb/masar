// إعدادات البيئة المركزية: قيم افتراضية موثقة وتحقق مبكر قبل تشغيل السيرفر.
const { HttpError } = require('../utils/httpError');

function integerSetting(env, name, fallback, { min, max }) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new HttpError(500, `${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function numberSetting(env, name, fallback, { min, max }) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new HttpError(500, `${name} must be a number between ${min} and ${max}`);
  }
  return value;
}

function originList(env) {
  const origins = (env.FRONTEND_ORIGIN || 'http://localhost:5173')
    .split(',').map((value) => value.trim()).filter(Boolean);
  if (!origins.length) throw new HttpError(500, 'FRONTEND_ORIGIN must not be empty');
  for (const origin of origins) {
    let parsed;
    try { parsed = new URL(origin); } catch { throw new HttpError(500, 'FRONTEND_ORIGIN contains an invalid URL'); }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.origin !== origin) {
      throw new HttpError(500, 'FRONTEND_ORIGIN must contain origins without paths');
    }
  }
  return origins;
}

function getConfig(env = process.env) {
  const port = integerSetting(env, 'PORT', 5000, { min: 1, max: 65535 });
  // في التطوير المحلي من غير إعداد صريح بنستخدم تقدير demo عشان رحلة
  // الطلب تشتغل من غير مفاتيح طرق؛ الإنتاج يفضل routing وfail-closed.
  const pricingMode = (env.DELIVERY_PRICING_MODE
    || (env.NODE_ENV === 'production' ? 'routing' : 'demo')).toLowerCase();
  if (!['routing', 'demo'].includes(pricingMode)) {
    throw new HttpError(500, 'DELIVERY_PRICING_MODE must be routing or demo');
  }
  if (pricingMode === 'demo' && env.NODE_ENV === 'production') {
    throw new HttpError(500, 'DELIVERY_PRICING_MODE=demo is not allowed in production');
  }
  const deliveryFeePayer = (env.DELIVERY_FEE_PAYER || 'customer').toLowerCase();
  if (!['customer', 'merchant'].includes(deliveryFeePayer)) {
    throw new HttpError(500, 'DELIVERY_FEE_PAYER must be customer or merchant');
  }
  const publicAppUrl = env.PUBLIC_APP_URL || originList(env)[0];
  try {
    const parsed = new URL(publicAppUrl);
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('protocol');
  } catch {
    throw new HttpError(500, 'PUBLIC_APP_URL must be a valid http(s) URL');
  }
  return Object.freeze({
    nodeEnv: env.NODE_ENV || 'development',
    port,
    frontendOrigins: originList(env),
    publicAppUrl,
    courierOfferTimeoutSeconds: integerSetting(env, 'COURIER_OFFER_TIMEOUT_SECONDS', 60, { min: 10, max: 3600 }),
    courierLocationMaxAgeSeconds: integerSetting(env, 'COURIER_LOCATION_MAX_AGE_SECONDS', 120, { min: 15, max: 3600 }),
    platformCommissionPercent: numberSetting(env, 'PLATFORM_COMMISSION_PERCENT', 10, { min: 0, max: 100 }),
    deliveryFeePayer,
    deliveryPricingMode: pricingMode,
    operationsDelayMinutes: integerSetting(env, 'OPERATIONS_DELAY_MINUTES', 45, { min: 1, max: 1440 }),
    deliveryProofMaxBytes: integerSetting(env, 'DELIVERY_PROOF_MAX_BYTES', 2 * 1024 * 1024, { min: 1024, max: 10 * 1024 * 1024 }),
    deliveryCodeMaxAttempts: integerSetting(env, 'DELIVERY_CODE_MAX_ATTEMPTS', 5, { min: 1, max: 20 }),
    trackingRateLimit: integerSetting(env, 'TRACKING_RATE_LIMIT', 120, { min: 1, max: 100000 }),
    quoteRateLimit: integerSetting(env, 'QUOTE_RATE_LIMIT', 60, { min: 1, max: 100000 }),
    geocodeRateLimit: integerSetting(env, 'GEOCODE_RATE_LIMIT', 30, { min: 1, max: 100000 }),
    deliveryCodeRegenerateRateLimit: integerSetting(env, 'DELIVERY_CODE_REGENERATE_RATE_LIMIT', 10, { min: 1, max: 1000 }),
  });
}

function validateStartupEnv(env = process.env) {
  const config = getConfig(env);
  if (!env.MONGO_URI) throw new HttpError(500, 'MONGO_URI is not set in .env');
  return config;
}

module.exports = { getConfig, validateStartupEnv };
