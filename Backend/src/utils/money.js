// حسابات المال بالسنتات الصحيحة حتى لا تظهر أخطاء الكسور في المستحقات.
const { HttpError } = require('./httpError');

function toCents(value, label = 'Amount') {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) {
    throw new HttpError(400, `${label} must be a non-negative number`);
  }
  // Catalog prices are decimal EGP; cents are the stored accounting unit.
  return Math.round((number + Number.EPSILON) * 100);
}

function fromCents(cents) {
  return Math.round(Number(cents || 0)) / 100;
}

function splitOrderMoney({ itemsTotalCents, deliveryFeeCents, commissionPercent = 10, deliveryFeePayer = 'customer' }) {
  const commissionCents = Math.round(itemsTotalCents * commissionPercent / 100);
  const merchantDueCents = deliveryFeePayer === 'merchant'
    ? itemsTotalCents - commissionCents - deliveryFeeCents
    : itemsTotalCents - commissionCents;
  const courierDueCents = deliveryFeeCents;
  const customerTotalCents = deliveryFeePayer === 'merchant'
    ? itemsTotalCents
    : itemsTotalCents + deliveryFeeCents;
  return {
    itemsTotalCents,
    deliveryFeeCents,
    commissionCents,
    merchantDueCents,
    courierDueCents,
    customerTotalCents,
    platformDueCents: commissionCents,
    deliveryFeePayer,
    commissionPercent,
  };
}

module.exports = { fromCents, splitOrderMoney, toCents };
