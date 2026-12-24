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
  // Google Maps expects latitude before longitude in the query.
  const [longitude, latitude] = coordinates;
  return `https://www.google.com/maps?q=${latitude},${longitude}`;
}
