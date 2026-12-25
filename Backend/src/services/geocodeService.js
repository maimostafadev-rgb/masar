// تحويل عنوان مكتوب لإحداثيات لما لينك Google Maps يكون فيه عنوان وPlace ID
// بس، من غير lat/lng صريحة. بنستخدم Nominatim المجاني من الباك إند فقط،
// مع كاش ومهلة وUser-Agent واضح، ومفيش بحث أثناء الكتابة (autocomplete)
// احترامًا لسياسة الاستخدام. النتيجة تقريبية ولازم المستخدم يراجع الدبوس.
const { HttpError } = require('../utils/httpError');

const NOMINATIM_SEARCH_URL = 'https://nominatim.openstreetmap.org/search';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX_ENTRIES = 200;
const REQUEST_TIMEOUT_MS = 8000;
const MIN_REQUEST_INTERVAL_MS = 1100; // سياسة Nominatim: طلب واحد في الثانية تقريبًا.
const CAIRO_VIEWBOX = '30.9,30.35,31.9,29.7'; // left,top,right,bottom
const USER_AGENT = 'MasarDeliveryPlatform/1.0 (graduation project; contact: repository owner)';

const cache = new Map();
let lastRequestAt = 0;
let requestQueue = Promise.resolve();

function normalizeAddress(address) {
  return String(address ?? '').replace(/\s+/g, ' ').trim();
}

function cacheKey(address) {
  return normalizeAddress(address).toLocaleLowerCase('en-US');
}

function readCache(key) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.savedAt > CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }
  return entry.value;
}

function writeCache(key, value) {
  if (cache.size >= CACHE_MAX_ENTRIES) {
    cache.delete(cache.keys().next().value);
  }
  cache.set(key, { savedAt: Date.now(), value });
}

// بعض العناوين الدقيقة مش موجودة في OpenStreetMap، فبنجرب صيغ أبسط بالتدريج:
// العنوان كامل، ثم من غير رقم المبنى، ثم المنطقة والمحافظة. كل صيغة طلب
// منفصل لكنه بيعدي على الكاش وحد السرعة، وبنوقف عند أول نتيجة.
function addressVariants(address) {
  const parts = normalizeAddress(address).split(',').map((part) => part.trim()).filter(Boolean);
  const variants = [normalizeAddress(address)];
  if (parts.length > 1) {
    variants.push(parts.slice(1).join(', '));
  }
  if (parts.length > 2) {
    variants.push(parts.slice(-2).join(', '));
  }
  const withoutHouseNumber = normalizeAddress(address).replace(/^\d+\s+/, '');
  variants.push(withoutHouseNumber);
  return [...new Set(variants.filter((variant) => variant.length >= 4))];
}

function waitForTurn() {
  requestQueue = requestQueue.then(async () => {
    const waitMs = Math.max(0, lastRequestAt + MIN_REQUEST_INTERVAL_MS - Date.now());
    if (waitMs) await new Promise((resolve) => setTimeout(resolve, waitMs));
    lastRequestAt = Date.now();
  });
  return requestQueue;
}

async function searchNominatim(query, fetchImpl) {
  await waitForTurn();
  const url = new URL(NOMINATIM_SEARCH_URL);
  url.searchParams.set('q', query);
  url.searchParams.set('format', 'jsonv2');
  url.searchParams.set('limit', '5');
  url.searchParams.set('countrycodes', 'eg');
  url.searchParams.set('viewbox', CAIRO_VIEWBOX);
  url.searchParams.set('bounded', '0');
  url.searchParams.set('addressdetails', '1');
  url.searchParams.set('accept-language', 'ar,en');

  let response;
  try {
    response = await fetchImpl(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new HttpError(502, 'تعذر الاتصال بخدمة تحديد العنوان حاليًا. حدد المكان يدويًا على الخريطة أو حاول تاني.');
  }
  if (!response.ok) {
    throw new HttpError(502, 'خدمة تحديد العنوان غير متاحة حاليًا. حدد المكان يدويًا على الخريطة أو حاول تاني.');
  }
  const results = await response.json().catch(() => null);
  if (!Array.isArray(results)) {
    throw new HttpError(502, 'خدمة تحديد العنوان رجعت ردًا غير مفهوم. حدد المكان يدويًا على الخريطة.');
  }
  return results
    .map((result) => ({
      coordinates: [Number(result.lon), Number(result.lat)],
      displayName: result.display_name || query,
      importance: Number(result.importance) || 0,
    }))
    .filter(({ coordinates }) => Number.isFinite(coordinates[0])
      && Number.isFinite(coordinates[1])
      && Math.abs(coordinates[0]) <= 180
      && Math.abs(coordinates[1]) <= 90);
}

async function geocodeAddress(address, { fetchImpl = globalThis.fetch } = {}) {
  const normalized = normalizeAddress(address);
  if (normalized.length < 4 || normalized.length > 300) {
    throw new HttpError(400, 'اكتب عنوانًا واضحًا أو الصق رابط لوكيشن كامل.');
  }
  if (typeof fetchImpl !== 'function') {
    throw new HttpError(502, 'خدمة تحديد العنوان غير متاحة حاليًا.');
  }

  const key = cacheKey(normalized);
  const cached = readCache(key);
  if (cached) return { ...cached, cached: true };

  for (const [index, variant] of addressVariants(normalized).entries()) {
    const results = await searchNominatim(variant, fetchImpl);
    if (!results.length) continue;
    const [best] = results;
    const value = {
      coordinates: best.coordinates,
      displayName: best.displayName,
      approximate: index > 0,
      candidates: results.length,
      source: 'OpenStreetMap Nominatim',
    };
    writeCache(key, value);
    return { ...value, cached: false };
  }

  throw new HttpError(404, 'مش لاقي العنوان ده على الخريطة. راجع العنوان أو حدد المكان يدويًا بالدبوس.');
}

module.exports = { addressVariants, geocodeAddress };
