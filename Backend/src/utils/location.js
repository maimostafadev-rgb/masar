const { HttpError } = require('./httpError');

const CAIRO_GOVERNORATE = 'cairo';
const CAIRO_AREAS = [
  'وسط البلد',
  'مدينة نصر',
  'مصر الجديدة',
  'شبرا',
  'حلوان',
  'المعادي',
  'التجمع الخامس',
  'عين شمس',
  'الزمالك',
  'المطرية',
];
const GIZA_AREAS = new Set([
  'المهندسين',
  'mohandessin',
  'فيصل',
  'faisal',
  'الهرم',
  'haram',
  '6 أكتوبر',
  '6th of october',
  '6th october',
  'الشيخ زايد',
  'sheikh zayed',
]);

function normalizedText(value) {
  return typeof value === 'string' ? value.normalize('NFC').trim() : '';
}

function isGizaArea(value) {
  return GIZA_AREAS.has(normalizedText(value).toLowerCase());
}

function validateCoordinates(coordinates, label = 'Location') {
  // Keep longitude first to match the stored map and routing coordinate format.
  if (
    !Array.isArray(coordinates)
    || coordinates.length !== 2
    || !Number.isFinite(coordinates[0])
    || !Number.isFinite(coordinates[1])
    || coordinates[0] < -180
    || coordinates[0] > 180
    || coordinates[1] < -90
    || coordinates[1] > 90
  ) {
    throw new HttpError(400, `Invalid ${label.toLowerCase()} coordinates`);
  }

  return [coordinates[0], coordinates[1]];
}

function validateDeliveryAddress(address) {
  if (!address || typeof address !== 'object' || Array.isArray(address)) {
    throw new HttpError(400, 'Delivery address is required');
  }

  const governorate = normalizedText(address.governorate).toLowerCase();
  if (governorate !== CAIRO_GOVERNORATE) {
    throw new HttpError(400, 'New deliveries are currently limited to Cairo Governorate');
  }

  // Address labels are the approved scope check; coordinates are not geofenced.
  const area = normalizedText(address.area);
  if (!area) throw new HttpError(400, 'Delivery area is required');
  if (isGizaArea(area)) {
    throw new HttpError(400, 'Giza areas are not available for new deliveries');
  }

  const street = normalizedText(address.street);
  if (!street) throw new HttpError(400, 'Delivery street is required');

  const buildingDetails = normalizedText(address.buildingDetails);
  const landmark = normalizedText(address.landmark);
  const coordinates = validateCoordinates(
    address.location?.coordinates,
    'Delivery'
  );

  return {
    governorate: CAIRO_GOVERNORATE,
    area,
    city: area,
    street,
    buildingDetails,
    landmark,
    location: { coordinates },
  };
}

function getDeliveryAreas() {
  return {
    governorates: [{ value: CAIRO_GOVERNORATE, label: 'Cairo Governorate' }],
    areas: [...CAIRO_AREAS],
    allowOtherArea: true,
  };
}

module.exports = {
  CAIRO_AREAS,
  CAIRO_GOVERNORATE,
  GIZA_AREAS,
  getDeliveryAreas,
  isGizaArea,
  validateCoordinates,
  validateDeliveryAddress,
};
