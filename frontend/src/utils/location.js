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
