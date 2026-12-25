import catalog from '../data/forge-catalog.json' with { type: 'json' };
import inventory from '../data/forge-inventory.json' with { type: 'json' };
import { normalizeSettings } from './website.js';
export const money = cents => '$' + (cents / 100).toFixed(2);
export const cents = value => Math.round(Number(value) * 100);
export const uid = prefix => prefix + '_' + Math.random().toString(36).slice(2, 10);
export const slug = value => String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
export const clone = value => JSON.parse(JSON.stringify(value));
export function seed() {
  return {
    version: 1, store: 'forge', demo: true,
    settings: normalizeSettings({ storeName: "FORGE Men's Hair Care", domain: 'forgehaircare.store', currency: 'USD', freeShipping: 7000, shipping: 795, taxRate: 0, announcement: 'Free U.S. ground shipping on orders $70+', announcements: [{ id: 'shipping', text: 'Free U.S. ground shipping on orders $70+', enabled: true }, { id: 'routine', text: 'Spray for grip. Powder for lift. Clay for hold.', enabled: true }, { id: 'brand', text: "Texture, lift, and definition for short hair.", enabled: true }], announcementSeconds: 6, email: 'Forgehaircare@gmail.com', theme: 'obsidian', heroHeadline: 'Flat hair? Start here.', heroCopy: 'A three-step kit for lift and matte texture on short hair. Spray for grip, powder for lift, clay for hold.', heroCta: 'Shop the 3-Piece Kit', heroProduct: 'forge-routine-3', promo: '', logos: { wordmark: '/forge/wordmark.png', icon: '/forge/logo.png' }, integrations: { stripe: false, easypost: false, resend: false, shopify: false } }),
    products: clone(catalog.products).map(p => ({ ...p, price: cents(p.price), compareAt: null, stock: p.kind === 'bundle' ? null : inventory.quantities[p.id], sku: null, source: 'shopify_public_catalog', inventoryStatus: 'historical_unverified', tags: [], vendor: "FORGE Men's Hair Care", productType: p.kind === 'bundle' ? 'Hair Styling Bundle' : 'Hair Styling', published: true })),
    collections: [{ id: 'all', handle: 'all', title: 'All products', description: 'The complete FORGE routine.', productIds: catalog.products.map(p => p.id) }, { id: 'hair', handle: 'hair', title: 'Hair', description: 'Individual styling essentials.', productIds: ['forge-spray', 'forge-powder', 'forge-clay'] }, { id: 'bundles', handle: 'bundles', title: 'Bundles', description: 'Build your routine.', productIds: ['forge-routine-3', 'forge-duo-2'] }],
    discounts: [{ id: 'sztv', code: 'SZTV', kind: 'percentage', value: 10, active: true, startsAt: null, endsAt: null, usageLimit: null, used: 0, affiliate: true, customerShare: 10, commission: 10, note: 'Affiliate terms from owner brief; eligibility and payout are not verified.' }],
    affiliates: [{ id: 'sztv', code: 'SZTV', name: 'SZTV', customerShare: 10, commission: 10, status: 'pending_verification', orders: 0, commissionCents: 0 }],
    orders: [], customers: [], subscribers: [], reviews: [], carts: [], events: [], pages: [], shippingLabels: [], messages: [],
    sessions: [], createdAt: Date.now()
  };
}
export function productStock(state, productId) {
  const p = state.products.find(x => x.id === productId);
  if (!p) return 0;
  if (p.kind !== 'bundle') return Math.max(0, p.stock || 0);
  const components = p.components?.length ? p.components : [{ productId: 'forge-spray', quantity: 1 }, { productId: 'forge-powder', quantity: 1 }, { productId: 'forge-clay', quantity: 1 }];
  return Math.min(...components.map(c => Math.floor(productStock(state, c.productId) / c.quantity)));
}
export function normalizeSelection(product, selection = {}) {
  if (product.kind !== 'bundle') return [];
  if (product.components) return product.components.map(c => ({ productId: c.productId, quantity: c.quantity }));
  const map = { 'Sea Salt Spray': 'forge-spray', Clay: 'forge-clay', 'Texture Powder': 'forge-powder' };
  const a = selection.first || 'Sea Salt Spray', b = selection.second || 'Sea Salt Spray';
  if (!map[a] || !map[b]) throw Error('Choose two products from the bundle.');
  return [map[a], map[b]].reduce((out, id) => { const found = out.find(x => x.productId === id); if (found) found.quantity++; else out.push({ productId: id, quantity: 1 }); return out; }, []);
}
export function lineStock(state, product, selection) { return product.kind === 'bundle' ? Math.min(...normalizeSelection(product, selection).map(c => Math.floor(productStock(state, c.productId) / c.quantity))) : productStock(state, product.id); }
export function validateCart(state, lines) {
  if (!Array.isArray(lines) || !lines.length) throw Error('Your bag is empty.');
  return lines.map(line => {
    const p = state.products.find(x => x.id === line.productId);
    if (!p || !p.published || p.status !== 'active') throw Error('A product in your bag is no longer available.');
    const quantity = Number(line.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 25) throw Error('Quantity must be between 1 and 25.');
    const selection = normalizeSelection(p, line.selection);
    if (lineStock(state, p, line.selection) < quantity) throw Error(`${p.title} is out of stock in that quantity.`);
    return { productId: p.id, quantity, selection, unitCents: p.price, title: p.title, image: p.images[0], components: selection };
  });
}
export function discountFor(state, code, subtotal, now = Date.now()) {
  if (!code) return { code: '', discount: 0, discountId: null };
  const d = state.discounts.find(x => x.code.toUpperCase() === code.trim().toUpperCase() && x.active);
  if (!d) throw Error('That discount code is not valid.');
  if (d.startsAt && now < Date.parse(d.startsAt)) throw Error('That discount code is not active yet.');
  if (d.endsAt && now > Date.parse(d.endsAt)) throw Error('That discount code has expired.');
  if (d.usageLimit != null && d.used >= d.usageLimit) throw Error('That discount code has reached its usage limit.');
  const discount = d.kind === 'percentage' ? Math.round(subtotal * d.value / 100) : d.kind === 'fixed' ? Math.min(subtotal, cents(d.value)) : 0;
  return { code: d.code, discount, discountId: d.id };
}
export function totals(state, lines, code = '', shippingMethod = 'ground', now = Date.now()) {
  const items = validateCart(state, lines);
  const subtotal = items.reduce((sum, item) => sum + item.unitCents * item.quantity, 0);
  const applied = discountFor(state, code, subtotal, now);
  const merchandise = subtotal - applied.discount;
  const shipping = shippingMethod === 'ground' ? (merchandise >= state.settings.freeShipping ? 0 : state.settings.shipping) : 0;
  const tax = Math.round(merchandise * state.settings.taxRate / 100);
  return { items, ...applied, subtotal, shipping, tax, total: merchandise + shipping + tax };
}
function deduct(state, productId, quantity) {
  const p = state.products.find(x => x.id === productId);
  if (!p) throw Error('Missing product in bundle.');
  if (p.kind === 'bundle') { for (const c of p.components) deduct(state, c.productId, c.quantity * quantity); return; }
  if (p.stock < quantity) throw Error(`${p.title} does not have enough stock.`);
  p.stock -= quantity;
}
export function placeOrder(state, input, options = {}) {
  const items = validateCart(state, input.lines);
  const quote = totals(state, input.lines, input.code, input.shippingMethod || 'ground');
  const email = String(input.email || '').trim().toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(email)) throw Error('Enter a valid email address.');
  if (!input.name?.trim() || !input.address1?.trim() || !input.city?.trim() || !input.region?.trim() || !/^\d{5}(-\d{4})?$/.test(input.zip || '')) throw Error('Enter a complete U.S. shipping address.');
  for (const item of items) for (const c of item.components.length ? item.components : [{ productId: item.productId, quantity: 1 }]) deduct(state, c.productId, c.quantity * item.quantity);
  let customer = state.customers.find(c => c.email === email);
  if (!customer) { customer = { id: uid('customer'), email, name: input.name.trim(), orders: 0, spent: 0, createdAt: Date.now() }; state.customers.push(customer); }
  const number = 1000 + state.orders.length + 1;
  const live = options.paymentProvider === 'stripe';
  const shipping = options.shippingQuote ? options.shippingQuote.amount : quote.shipping;
  const total = quote.subtotal - quote.discount + shipping + quote.tax;
  const order = { id: uid('order'), number, date: Date.now(), email, customerId: customer.id, name: input.name.trim(), address: { address1: input.address1.trim(), address2: input.address2?.trim() || '', city: input.city.trim(), region: input.region.trim(), zip: input.zip, country: 'United States' }, items, ...quote, ...(options.shippingQuote ? { shipping, shippingQuote: options.shippingQuote, shippingMethod: 'USPS Ground Advantage' } : {}), total, paymentStatus: live ? 'pending' : 'paid', status: live ? 'pending' : 'open', paymentProvider: live ? 'stripe' : 'test', paymentRef: live ? '' : 'test_' + uid('pay'), fulfillments: [], refunds: [], events: [{ date: Date.now(), text: live ? 'Checkout started' : 'Order placed', detail: live ? 'Awaiting Stripe payment confirmation' : 'Test payment · no funds transferred' }] };
  state.orders.unshift(order);
  if (!live) {
    customer.orders++; customer.spent += order.total;
    if (quote.discountId) { const d = state.discounts.find(x => x.id === quote.discountId); d.used++; if (d.affiliate) { const a = state.affiliates.find(x => x.code === d.code); a.orders++; a.commissionCents += Math.round(quote.subtotal * a.commission / 100); } }
    state.events.unshift({ id: uid('event'), date: Date.now(), type: 'order_created', orderId: order.id, cents: order.total });
  }
  state.carts = state.carts.filter(c => c.id !== input.cartId);
  return order;
}
export function refundOrder(state, id, amountCents, restock = true) {
  const o = state.orders.find(x => x.id === id); if (!o) throw Error('Order not found.');
  const already = o.refunds.reduce((s, r) => s + r.amount, 0);
  if (!Number.isInteger(amountCents) || amountCents <= 0 || amountCents > o.total - already) throw Error('Enter a valid refund amount.');
  if (restock && amountCents === o.total - already) for (const item of o.items) for (const c of item.components.length ? item.components : [{ productId: item.productId, quantity: 1 }]) deduct(state, c.productId, -c.quantity * item.quantity);
  o.refunds.push({ id: uid('refund'), amount: amountCents, restock, date: Date.now() }); o.paymentStatus = already + amountCents >= o.total ? 'refunded' : 'partially_refunded';
  o.events.unshift({ date: Date.now(), text: 'Refund recorded', detail: money(amountCents) + (o.paymentProvider === 'stripe' ? ' · Stripe' : ' · test payment') });
  state.events.unshift({ id: uid('event'), date: Date.now(), type: 'refund', orderId: id, cents: -amountCents });
}
export function fulfillOrder(state, id, tracking, carrier = 'USPS') {
  const o = state.orders.find(x => x.id === id); if (!o) throw Error('Order not found.');
  if (o.fulfillments.length) throw Error('This order is already fulfilled.');
  if (!tracking.trim()) throw Error('Enter a tracking number.');
  o.fulfillments.push({ id: uid('fulfillment'), tracking: tracking.trim(), carrier, date: Date.now() }); o.status = 'fulfilled';
  o.events.unshift({ date: Date.now(), text: 'Order fulfilled', detail: carrier + ' · ' + tracking.trim() });
  if (o.paymentProvider === 'stripe') o.notifications = { ...o.notifications, shipped: { status: 'pending' } };
}
export function metrics(state) {
  const paid = state.orders.filter(o => o.paymentStatus !== 'refunded' && o.paymentStatus !== 'pending');
  const sales = paid.reduce((s, o) => s + o.total - o.refunds.reduce((a, r) => a + r.amount, 0), 0);
  return { orders: paid.length, sales, average: paid.length ? Math.round(sales / paid.length) : 0, customers: state.customers.length, subscribers: state.subscribers.length, lowStock: state.products.filter(p => p.kind !== 'bundle' && p.stock <= 3).map(p => ({ id: p.id, title: p.title, stock: p.stock })), bundleStock: productStock(state, 'forge-routine-3') };
}
