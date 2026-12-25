// أدوات الإحداثيات. التطبيق بيخزن بترتيب GeoJSON: [خط الطول، خط العرض]،
// وLeaflet عايزة العكس [خط العرض، خط الطول]. كل التحويلات هنا في مكان واحد
// عشان منغلطش في الترتيب في كل شاشة.

export function isValidCoordinates(coordinates) {
  return Array.isArray(coordinates)
    && coordinates.length === 2
    && Number.isFinite(coordinates[0])
    && Number.isFinite(coordinates[1])
    && coordinates[0] >= -180
    && coordinates[0] <= 180
    && coordinates[1] >= -90
    && coordinates[1] <= 90
}

export function googleMapsNavigationUrl(coordinates) {
  if (!isValidCoordinates(coordinates)) return null;
  // خرائط جوجل عايزة خط العرض قبل خط الطول في الرابط.
  const [longitude, latitude] = coordinates;
  return `https://www.google.com/maps?q=${latitude},${longitude}`;
}

// بنقبل أي شكل موقع يرجع من الـAPI ونوحّده لـ[خط الطول، خط العرض]:
// زوج أرقام، أو GeoJSON { coordinates }، أو { lng, lat }.
// لو الموقع غير صالح بنرجع null والواجهة تخفي العلامة — ممنوع نخترع موقع.
export function normalizeLocation(location) {
  if (!location) return null
  if (isValidCoordinates(location)) return [location[0], location[1]]
  if (isValidCoordinates(location.coordinates)) {
    return [location.coordinates[0], location.coordinates[1]]
  }
  const longitude = location.lng ?? location.lon ?? location.longitude
  const latitude = location.lat ?? location.latitude
  const pair = [Number(longitude), Number(latitude)]
  return longitude != null && latitude != null && isValidCoordinates(pair)
    ? pair
    : null
}

export function toLatLng(coordinates) {
  const normalized = normalizeLocation(coordinates)
  return normalized ? [normalized[1], normalized[0]] : null
}

// خط الطريق ممكن ييجي GeoJSON LineString أو { geometry } أو قائمة إحداثيات.
// بنرجع نقاط بصيغة Leaflet، أو قائمة فاضية لو مش موجود.
export function routeLatLngs(route) {
  const geometry = route?.geometry || route
  const coordinates = Array.isArray(geometry) ? geometry : geometry?.coordinates
  if (!Array.isArray(coordinates)) return []
  return coordinates.map(toLatLng).filter(Boolean)
}

// بندور على أول خط طريق صالح بين أسماء الحقول المحتملة في الرد.
export function orderRouteLatLngs(source) {
  if (!source) return []
  for (const key of ['routeGeometry', 'route', 'geometry', 'routeCoordinates']) {
    const points = routeLatLngs(source[key])
    if (points.length > 1) return points
  }
  return []
}

// حدود الخريطة اللي تضم كل النقاط؛ null لو مفيش نقطة صالحة.
export function boundsForLocations(locations) {
  const points = (locations || []).map(toLatLng).filter(Boolean)
  if (!points.length) return null
  const lats = points.map((point) => point[0])
  const lngs = points.map((point) => point[1])
  return [
    [Math.min(...lats), Math.min(...lngs)],
    [Math.max(...lats), Math.max(...lngs)],
  ]
}

// حدود تقريبية للقاهرة للتنبيه بس، مش للرفض: ممكن المستخدم يلصق مكان
// برّه نطاق الخدمة بالغلط، فننبهه يراجع الدبوس من غير ما نمسح اختياره.
const CAIRO_BOUNDS = { minLat: 29.7, maxLat: 30.35, minLng: 30.9, maxLng: 31.9 }
const NUMBER = '[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)'
const PAIR_SEPARATOR = '(?:\\s*[,;]\\s*|\\s+)'

// بنحوّل زوج (خط عرض، خط طول) كما ينسخ من Google Maps لترتيب التطبيق
// [خط طول، خط عرض]. لو الترتيب معكوس بشكل لا لبس فيه (الأول أكبر من 90)
// بنصلحه، ولو برّه نطاق الإحداثيات أصلًا بنرجع null.
function pairToCoordinates(latitudeText, longitudeText) {
  let latitude = Number(latitudeText)
  let longitude = Number(longitudeText)
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null
  if (Math.abs(latitude) > 90 && Math.abs(longitude) <= 90) {
    ;[latitude, longitude] = [longitude, latitude]
  }
  const coordinates = [longitude, latitude]
  return isValidCoordinates(coordinates) ? coordinates : null
}

function isOutsideCairo([longitude, latitude]) {
  return latitude < CAIRO_BOUNDS.minLat || latitude > CAIRO_BOUNDS.maxLat
    || longitude < CAIRO_BOUNDS.minLng || longitude > CAIRO_BOUNDS.maxLng
}

function success(coordinates) {
  return { coordinates, outsideCairo: isOutsideCairo(coordinates) }
}

// استخراج العنوان من لينك Google Maps من نوع /maps/place/<address>/data=...
// النوع ده فيه عنوان وPlace ID بس، من غير lat/lng، فبنرجع العنوان للباك
// إند يحوّله لإحداثيات. علامة + في العنوان معناها مسافة.
function googlePlaceAddress(decoded) {
  const match = decoded.match(/google\.[a-z.]+\/maps\/place\/([^/?#]+)/i)
  if (!match) return null
  const address = match[1].replace(/\+/g, ' ').replace(/\s+/g, ' ').trim()
  return address.length >= 4 ? address : null
}

// قراءة لوكيشن ملصوق: إحداثيات خام أو رابط فيه إحداثيات بتتحل محليًا،
// ولينك place أو عنوان مكتوب بيرجع { address } عشان الباك إند يحوّله.
// الروابط المختصرة مفيهاش مكان أصلًا، فبنرجع سبب واضح بدل التخمين.
// النتيجة: { coordinates, outsideCairo } أو { address } أو { error }
export function parsePastedLocation(text) {
  const raw = String(text ?? '').trim()
  if (!raw) return { error: 'empty' }

  // فك ترميز الرابط عشان الفاصلة ممكن تيجي %2C، ولو فشل بنكمل بالنص كما هو.
  let decoded = raw
  try { decoded = decodeURIComponent(raw) } catch { /* النص مش مترمز، نكمل بيه */ }

  // روابط مختصرة: المكان مش باين في النص، لازم تتفتح ويتنسخ الرابط الكامل.
  if (/(?:maps\.app\.goo\.gl|goo\.gl\/maps|g\.co\/|maps\.google\.[a-z.]+\/maps\?[^#]*\bftid=)/i.test(decoded)
    && !new RegExp(`${NUMBER}\\s*,\\s*${NUMBER}`).test(decoded)) {
    return { error: 'short_link' }
  }

  // صيغة !3d<lat>!4d<lng> هي مكان المكان نفسه، وأدق من @ اللي هي مركز العرض.
  const place = decoded.match(new RegExp(`!3d(${NUMBER})!4d(${NUMBER})`))
  if (place) {
    const coordinates = pairToCoordinates(place[1], place[2])
    if (coordinates) return success(coordinates)
  }

  // باراميترات رابط فيها زوج إحداثيات: q / query / ll / center / destination.
  const param = decoded.match(new RegExp(
    `[?&](?:q|query|ll|center|destination|daddr)=(${NUMBER})${PAIR_SEPARATOR}(${NUMBER})`,
    'i',
  ))
  if (param) {
    const coordinates = pairToCoordinates(param[1], param[2])
    if (coordinates) return success(coordinates)
  }

  // صيغة @<lat>,<lng> في روابط Google Maps الطويلة.
  const viewport = decoded.match(new RegExp(`@(${NUMBER})\\s*,\\s*(${NUMBER})`))
  if (viewport) {
    const coordinates = pairToCoordinates(viewport[1], viewport[2])
    if (coordinates) return success(coordinates)
  }

  // إحداثيات خام ملصوقة: "30.0444, 31.2357" أو بمسافة/سطر جديد،
  // وممكن تكون بين قوسين أو مع درجات واتجاهات N/E.
  const plain = decoded.match(new RegExp(
    `^\\(?\\s*(${NUMBER})\\s*°?\\s*[NS]?${PAIR_SEPARATOR}(${NUMBER})\\s*°?\\s*[EW]?\\s*\\)?$`,
    'i',
  ))
  if (plain) {
    const coordinates = pairToCoordinates(plain[1], plain[2])
    if (coordinates) return success(coordinates)
  }

  const placeAddress = googlePlaceAddress(decoded)
  if (placeAddress) return { address: placeAddress }

  // عنوان نصي واضح: حروف وفواصل، ومش رابط. الباك إند هو اللي يحوّله،
  // والواجهة تعرض النتيجة التقريبية للمستخدم يراجع الدبوس بنفسه.
  if (!/^https?:\/\//i.test(decoded)
    && decoded.length >= 8
    && /[\p{L}]/u.test(decoded)
    && (decoded.includes(',') || decoded.includes('،') || decoded.trim().split(/\s+/).length >= 2)) {
    return { address: decoded.replace(/\s+/g, ' ').trim() }
  }

  return { error: 'invalid' }
}
