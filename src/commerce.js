// Provider-neutral commerce helpers. All money is integer USD cents.
export const SHIPPING_COUNTRIES = ['US'];
export const DEFAULT_PARCEL = { length: 8, width: 6, height: 4, weightOz: 12 };
export const MAX_QUOTE_LINES = 50;
export const MAX_QUOTE_QTY = 100;
export const US_STATES = { AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming' };
export function usState(value) {
  const raw = typeof value === 'string' ? value.trim().replace(/\./g, '').replace(/\s+/g, ' ').toLowerCase() : '';
  const code = Object.keys(US_STATES).find(code => code.toLowerCase() === raw || US_STATES[code].toLowerCase() === raw);
  if (!code) throw Error('Choose a U.S. state or enter a two-letter state code.');
  return code;
}
export function parcelFor(state, lines) {
  const defaults = { ...DEFAULT_PARCEL, ...state.settings.parcel };
  let weightOz = 0;
  for (const line of lines) {
    const p = state.products.find(p => p.id === line.productId);
    if (!p) continue;
    const units = p.kind === 'bundle' ? (p.components || []).reduce((n, c) => n + c.quantity, 0) : 1;
    weightOz += (p.shipping?.weightOz || defaults.weightOz) * units * line.quantity;
  }
  const weight = Math.max(1, Math.ceil(weightOz));
  return { length: defaults.length, width: defaults.width, height: defaults.height, weight, weight_oz: weight };
}
export function shippingAddress(input) {
  const clean = (v, max) => typeof v === 'string' ? v.trim().slice(0, max) : '';
  const address = { name: clean(input.name, 100), street1: clean(input.address1, 100), street2: clean(input.address2, 100), city: clean(input.city, 80), state: usState(input.region), zip: clean(input.zip, 10).replace(/^(\d{5})\s+(\d{4})$/, '$1-$2'), country: 'US' };
  if (!address.name || !address.street1 || !address.city || !/^\d{5}(-\d{4})?$/.test(address.zip)) throw Error('Enter your name, street address, city and a 5-digit U.S. ZIP code.');
  return address;
}
export function customerAddress(input) {
  const a = shippingAddress(input);
  return { name: a.name, address1: a.street1, address2: a.street2, city: a.city, region: a.state, zip: a.zip, country: 'United States' };
}
// Accept both checkout fields and the stored shipping address shape used by orders.
export function addressInput(input) {
  if (!input || typeof input !== 'object') return input;
  return { ...input, name: input.name ?? input.recipientName, address1: input.address1 ?? input.street1, address2: input.address2 ?? input.street2, region: input.region ?? input.state };
}
export function emailAddress(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (email.length > 254 || !/^\S+@\S+\.\S+$/.test(email)) throw Error('Enter a valid email address.');
  return email;
}
export function shippingLabel(rate) {
  const service = rate.service.startsWith(rate.carrier + ' ') ? rate.service : `${rate.carrier} ${rate.service}`;
  return `${service} · ${rate.deliveryDays != null ? rate.deliveryDays + ' business day' + (rate.deliveryDays === 1 ? '' : 's') + ' est.' : 'delivery estimate unavailable'}`;
}
// Persist only the safe, immutable snapshot used to price a shipment.
export function rateSnapshot(rate) {
  return { id: rate.id, carrier: rate.carrier, service: rate.service, amount: rate.amount, deliveryDays: rate.deliveryDays ?? null, deliveryDate: rate.deliveryDate || null };
}
export function orderStatus(order) {
  if (order.paymentStatus === 'refunded') return 'refunded';
  if (order.fulfillments.length) return 'fulfilled';
  if (order.paymentStatus === 'paid' || order.paymentStatus === 'partially_refunded') return 'open';
  return 'pending';
}
export function paymentRecord(order) {
  return { provider: order.paymentProvider || (String(order.paymentRef).startsWith('test_') ? 'test' : 'stripe'), reference: order.paymentRef || '', status: order.paymentStatus };
}
