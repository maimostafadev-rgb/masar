const ORDER_STATUS = [
  "pending", "preparing", "ready", "searching_courier", "assigned",
  "accepted", "rejected", "picked_up", "on_the_way", "delivered", "cancelled",
];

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
  cancelled: ["merchant", "system"],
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
module.exports = { ORDER_STATUS, ALLOWED_TRANSITIONS, ALLOWED_ROLE, canTransition, canRoleChange, canUpdateOrderStatus };
