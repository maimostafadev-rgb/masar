// حالات الطلب الرسمية وانتقالاتها المسموحة لكل دور؛ مصدر واحد للحقيقة.
const STATUS = Object.freeze({
  PENDING: "pending",
  PREPARING: "preparing",
  READY: "ready",
  SEARCHING_COURIER: "searching_courier",
  ASSIGNED: "assigned",
  ACCEPTED: "accepted",
  REJECTED: "rejected",
  PICKED_UP: "picked_up",
  ON_THE_WAY: "on_the_way",
  DELIVERED: "delivered",
  CANCELLED: "cancelled",
});
const ORDER_STATUS = Object.values(STATUS);
const ORDER_STATUS_LABELS = Object.freeze({
  pending: "قيد المراجعة",
  preparing: "جاري التجهيز",
  ready: "جاهز للاستلام",
  searching_courier: "جاري البحث عن مندوب",
  assigned: "بانتظار قبول المندوب",
  accepted: "قبل المندوب الطلب",
  rejected: "رفض المندوب الطلب",
  picked_up: "تم الاستلام من التاجر",
  on_the_way: "في الطريق للعميل",
  delivered: "تم التوصيل",
  cancelled: "ملغي",
});
const ACTIVE_ORDER_STATUSES = Object.freeze([
  STATUS.PENDING, STATUS.PREPARING, STATUS.READY, STATUS.SEARCHING_COURIER,
  STATUS.ASSIGNED, STATUS.ACCEPTED, STATUS.PICKED_UP, STATUS.ON_THE_WAY,
]);

// A rejected offer returns to the dispatch queue so another courier can be assigned.
const ALLOWED_TRANSITIONS = {
  pending: ["preparing", "cancelled"],
  preparing: ["ready", "cancelled"],
  ready: ["searching_courier", "cancelled"],
  searching_courier: ["assigned", "cancelled"],
  assigned: ["accepted", "rejected", "searching_courier", "cancelled"],
  accepted: ["picked_up", "cancelled"],
  rejected: ["searching_courier", "cancelled"],
  picked_up: ["on_the_way"],
  on_the_way: ["delivered"],
  delivered: [],
  cancelled: [],
};

const ALLOWED_ROLE = {
  preparing: ["merchant"],
  ready: ["merchant"],
  searching_courier: ["system"],
  assigned: ["system"],
  accepted: ["courier"],
  rejected: ["courier"],
  picked_up: ["courier"],
  on_the_way: ["courier"],
  delivered: ["courier"],
  cancelled: ["merchant", "system", "admin"],
};

function canTransition(from, to) {
  return ALLOWED_TRANSITIONS[from]?.includes(to) ?? false;
}
function canRoleChange(to, role) {
  return ALLOWED_ROLE[to]?.includes(role) ?? false;
}
function canUpdateOrderStatus(from, to, role) {
  // A valid state change must also be allowed for the requesting role.
  return canTransition(from, to) && canRoleChange(to, role);
}
module.exports = { STATUS, ORDER_STATUS, ORDER_STATUS_LABELS, ACTIVE_ORDER_STATUSES, ALLOWED_TRANSITIONS, ALLOWED_ROLE, canTransition, canRoleChange, canUpdateOrderStatus };
