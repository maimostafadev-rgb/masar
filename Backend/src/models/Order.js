// تحقق مدخلات الطلب قبل الحفظ: الهاتف والأطوال والكميات والعنوان والحالة.
const { ORDER_STATUS, STATUS } = require("../utils/orderState");
const { validateDeliveryAddress } = require("../utils/location");

const MAX_ITEMS = 50;
const MAX_QUANTITY = 100;

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function validateOrder(data = {}) {
  const errors = [];
  if (!text(data.merchantId)) errors.push("Merchant ID is required");

  const customerName = text(data.customerDetails?.name);
  if (!customerName) errors.push("Customer name is required");
  if (customerName.length > 100) errors.push("Customer name is too long");

  const phone = text(data.customerDetails?.phone).replace(/[\s()-]/g, '');
  if (!/^\+?[0-9]{7,15}$/.test(phone)) {
    errors.push("Customer phone must contain 7 to 15 digits");
  }

  if (!Array.isArray(data.items) || data.items.length === 0) {
    errors.push("At least one item is required");
  }
  if (Array.isArray(data.items) && data.items.length > MAX_ITEMS) {
    errors.push(`An order cannot contain more than ${MAX_ITEMS} items`);
  }

  try {
    const address = validateDeliveryAddress(data.deliveryAddress);
    if (address.street.length > 200 || address.area.length > 100
      || address.buildingDetails.length > 200 || address.landmark.length > 200) {
      errors.push("Delivery address fields are too long");
    }
  } catch (error) {
    errors.push(error.message);
  }

  if (!ORDER_STATUS.includes(data.status || STATUS.PENDING)) {
    errors.push("Invalid order status");
  }

  if (Array.isArray(data.items) && data.items.some((item) => (
    !item
    || !text(item.name)
    || text(item.name).length > 150
    || !Number.isFinite(item.price)
    || item.price < 0
    || item.price > 1_000_000
    || !Number.isInteger(item.quantity)
    || item.quantity < 1
    || item.quantity > MAX_QUANTITY
  ))) {
    errors.push("Invalid order items");
  }

  return { isValid: errors.length === 0, errors };
}

module.exports = { MAX_ITEMS, MAX_QUANTITY, validateOrder };
