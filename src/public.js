import { normalizeSettings } from './website.js';

// Allowlist: never add orders, customers, carts, subscribers, messages or admin settings here.
export function publicState(state) {
  const { integrations, ...settings } = normalizeSettings(state.settings);
  return {
    checkout: { live: Boolean(state.checkout?.live), shipping: Boolean(state.checkout?.shipping), email: Boolean(state.checkout?.email) },
    version: state.version,
    products: state.products.filter(p => p.published),
    discounts: state.discounts.filter(d => d.active).map(({ id, code, kind, value, active, startsAt, endsAt, usageLimit, used }) => ({ id, code, kind, value, active, startsAt, endsAt, usageLimit, used })),
    settings: { ...settings, integrations: { stripe: Boolean(integrations.stripe), shipping: Boolean(integrations.shipping), email: Boolean(integrations.email) } },
  };
}

// A customer's order receipt: no internal payment reference, customer id, commission or audit events.
export function publicOrder(order) {
  return {
    id: order.id, number: order.number, date: order.date, name: order.name, email: order.email,
    address: order.address, items: order.items, subtotal: order.subtotal, discount: order.discount,
    code: order.code, shipping: order.shipping, tax: order.tax, total: order.total,
    paymentStatus: order.paymentStatus, status: order.status, shippingMethod: order.shippingMethod,
    fulfillments: order.fulfillments.map(({ id, tracking, carrier, date }) => ({ id, tracking, carrier, date })),
    refunds: order.refunds.map(({ id, amount, restock, date }) => ({ id, amount, restock, date })),
    paymentProvider: order.paymentProvider === 'stripe' ? 'stripe' : 'test',
  };
}
