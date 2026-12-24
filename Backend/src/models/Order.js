const { ORDER_STATUS } = require("../utils/orderState");
const { validateDeliveryAddress } = require("../utils/location");

function validateOrder(data) {
  const errors = [];

  if (typeof data.merchantId !== "string" || !data.merchantId.trim()) {
    errors.push("Merchant ID is required");
  }

  if (typeof data.customerDetails?.name !== "string" || !data.customerDetails.name.trim()) {
    errors.push("Customer name is required");
  }

  if (typeof data.customerDetails?.phone !== "string" || !data.customerDetails.phone.trim()) {
    errors.push("Customer phone is required");
  }

  if (!Array.isArray(data.items) || data.items.length === 0) {
    errors.push("At least one item is required");
  }

  try {
    validateDeliveryAddress(data.deliveryAddress);
  } catch (error) {
    errors.push(error.message);
  }

  if (data.deliveryFee !== undefined
    && (!Number.isFinite(data.deliveryFee) || data.deliveryFee < 0)) {
    // Reject invalid fees before an order is stored.
    errors.push("Delivery fee must be a non-negative number");
  }

  if (!ORDER_STATUS.includes(data.status || "pending")) {
    errors.push("Invalid order status");
  }

  if (Array.isArray(data.items) && data.items.some(
    item =>
      !item.name?.trim() ||
      !Number.isFinite(item.price) ||
      item.price < 0 ||
      !Number.isInteger(item.quantity) ||
      item.quantity < 1
  )) {
    errors.push("Invalid order items");
  }

  return {
    isValid: errors.length === 0,
    errors,
  };
}

module.exports = { validateOrder };