// Delivery-only store helpers: ZIP/state check, sales tax, learned delivery estimates, Shippo tracking.

// First 3 ZIP digits for each state (USPS ranges). Used for a gentle "does this ZIP match the state?" check.
const ZIP3 = {
  AL: [[350, 369]], AK: [[995, 999]], AZ: [[850, 865]], AR: [[716, 729], [755, 755]], CA: [[900, 961]], CO: [[800, 816]],
  CT: [[60, 69]], DE: [[197, 199]], DC: [[200, 205], [569, 569]], FL: [[320, 349]], GA: [[300, 319], [398, 399]], HI: [[967, 968]],
  ID: [[832, 838]], IL: [[600, 629]], IN: [[460, 479]], IA: [[500, 528]], KS: [[660, 679]], KY: [[400, 427]], LA: [[700, 714]],
  ME: [[39, 49]], MD: [[206, 219]], MA: [[10, 27], [55, 55]], MI: [[480, 499]], MN: [[550, 567]], MS: [[386, 397]], MO: [[630, 658]],
  MT: [[590, 599]], NE: [[680, 693]], NV: [[889, 898]], NH: [[30, 38]], NJ: [[70, 89]], NM: [[870, 884]], NY: [[5, 5], [63, 63], [100, 149]],
  NC: [[270, 289]], ND: [[580, 588]], OH: [[430, 459]], OK: [[730, 749]], OR: [[970, 979]], PA: [[150, 196]], RI: [[28, 29]],
  SC: [[290, 299]], SD: [[570, 577]], TN: [[370, 385]], TX: [[750, 799], [885, 885]], UT: [[840, 847]], VT: [[50, 59]],
  VA: [[201, 201], [220, 246]], WA: [[980, 994]], WV: [[247, 268]], WI: [[530, 549]], WY: [[820, 831], [834, 834]],
  PR: [[6, 9]], VI: [[8, 8]], GU: [[969, 969]], AS: [[967, 967]], MP: [[969, 969]],
};
export function zipMatchesState(zip, state) {
  const r = ZIP3[String(state || '').toUpperCase()];
  if (!r) return true; // unknown state code: don't block
  const z = Number(String(zip || '').slice(0, 3));
  return r.some(([a, b]) => z >= a && z <= b);
}

// Sales tax: Indiana (7%) for pickups at the store and for delivery addresses in Indiana. Delivery is taxed there too.
export function taxInfo(s) {
  const bp = Math.trunc(Number(s.tax_rate_bp));
  return { state: String(s.tax_state || '').toUpperCase(), bp: bp > 0 && bp < 2000 ? bp : 0, shipping: s.tax_shipping !== '0', label: s.tax_label || 'Sales tax' };
}
export function taxFor(s, state, goodsCents, shippingCents) {
  const t = taxInfo(s);
  if (!t.bp || !t.state || String(state || '').toUpperCase() !== t.state) return 0;
  return Math.round(((goodsCents + (t.shipping ? shippingCents : 0)) * t.bp) / 10000);
}

// ---------- business days ----------
export function addBusinessDays(from, n) {
  const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate(), 12));
  let left = Math.max(0, Math.round(n));
  while (left > 0) { d.setUTCDate(d.getUTCDate() + 1); const w = d.getUTCDay(); if (w !== 0 && w !== 6) left--; }
  return d.toISOString().slice(0, 10);
}
export function businessDaysBetween(fromIso, toDate) {
  const a = new Date(fromIso), b = new Date(toDate + 'T12:00:00Z');
  const d = new Date(Date.UTC(a.getUTCFullYear(), a.getUTCMonth(), a.getUTCDate(), 12));
  let n = 0;
  while (d < b && n < 120) { d.setUTCDate(d.getUTCDate() + 1); const w = d.getUTCDay(); if (w !== 0 && w !== 6) n++; }
  return n;
}
// Local "today" for the store (Evansville is US Central time).
export function storeToday() { return new Date(Date.now() - 6 * 3600e3); }

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; };

/**
 * Learned estimate: the store owner's own past estimates for the same area win.
 * Same first-3 ZIP digits first (needs 1+ order), then the same state (needs 2+), then the default.
 */
export async function estimateDays(env, s, state, zip) {
  const def = Math.min(30, Math.max(1, Math.trunc(Number(s.delivery_days)) || 4));
  const z3 = String(zip || '').slice(0, 3), st = String(state || '').toUpperCase();
  if (/^\d{3}$/.test(z3)) {
    const r = (await env.DB.prepare("SELECT eta_days FROM orders WHERE eta_days IS NOT NULL AND ship_zip LIKE ? ORDER BY id DESC LIMIT 25").bind(z3 + '%').all()).results;
    if (r.length) return { days: median(r.map((x) => x.eta_days)), source: 'zip', samples: r.length };
  }
  if (st) {
    const r = (await env.DB.prepare('SELECT eta_days FROM orders WHERE eta_days IS NOT NULL AND ship_state = ? ORDER BY id DESC LIMIT 40').bind(st).all()).results;
    if (r.length >= 2) return { days: median(r.map((x) => x.eta_days)), source: 'state', samples: r.length };
  }
  return { days: def, source: 'default', samples: 0 };
}

// ---------- Shippo tracking ----------
export const CARRIERS = [
  { id: 'usps', name: 'USPS', url: (n) => `https://tools.usps.com/go/TrackConfirmAction?tLabels=${encodeURIComponent(n)}` },
  { id: 'ups', name: 'UPS', url: (n) => `https://www.ups.com/track?tracknum=${encodeURIComponent(n)}` },
  { id: 'fedex', name: 'FedEx', url: (n) => `https://www.fedex.com/fedextrack/?trknbr=${encodeURIComponent(n)}` },
  { id: 'dhl_express', name: 'DHL', url: (n) => `https://www.dhl.com/us-en/home/tracking.html?tracking-id=${encodeURIComponent(n)}` },
];
export function carrierOf(v) {
  const k = String(v || '').toLowerCase().replace(/[^a-z_]/g, '');
  return CARRIERS.find((c) => c.id === k || c.name.toLowerCase() === k || (k === 'dhl' && c.id === 'dhl_express')) || null;
}
export function trackUrl(carrier, number) {
  const c = carrierOf(carrier);
  return c && number ? c.url(number) : null;
}
export const shippoOn = (env) => !!env.SHIPPO_API_KEY;

async function shippo(env, method, path, body) {
  const r = await fetch('https://api.goshippo.com' + path, { method,
    headers: { Authorization: 'ShippoToken ' + env.SHIPPO_API_KEY, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.detail || j.message || `Shippo error ${r.status}`);
  return j;
}
// Registers a package for webhook updates and returns its current status.
export async function shippoRegister(env, carrier, number, orderCode) {
  return shippo(env, 'POST', '/tracks/', { carrier: carrierOf(carrier)?.id || String(carrier).toLowerCase(), tracking_number: number, metadata: 'Order ' + orderCode });
}
export async function shippoGet(env, carrier, number) {
  return shippo(env, 'GET', `/tracks/${encodeURIComponent(carrierOf(carrier)?.id || String(carrier).toLowerCase())}/${encodeURIComponent(number)}`);
}
// Short readable form of a Shippo track for the admin and the order page.
export function trackSummary(t) {
  const st = t?.tracking_status || {};
  const loc = st.location ? [st.location.city, st.location.state].filter(Boolean).join(', ') : '';
  return { status: st.status || 'UNKNOWN', detail: [st.status_details, loc].filter(Boolean).join(' — ').slice(0, 300), at: st.status_date || null, eta: t?.eta || null };
}
export const TRACK_WORDS = { PRE_TRANSIT: 'Label created', TRANSIT: 'On the way', OUT_FOR_DELIVERY: 'Out for delivery', AVAILABLE_FOR_PICKUP: 'Ready to collect', DELIVERED: 'Delivered', RETURNED: 'Returned to sender', FAILURE: 'Delivery problem', UNKNOWN: 'Waiting for carrier scan' };
