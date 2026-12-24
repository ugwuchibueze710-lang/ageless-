// Ageless API router (Cloudflare Pages Function, handles every /api/* request).
import { json, fail, HttpError, readJson, str, text, int, isEmail, isPhone, isZip, US_STATES, slugify, dollarsToCents, clientIp,
  code as makeCode, token as makeToken, sha256Hex, timingSafeEqual, nowIso, money, limitOr429, log, siteUrl } from '../_lib/util.js';
import { ensureSchema, getSettings, setSetting, salePercent, salePrice } from '../_lib/db.js';
import { hashPassword, verifyPassword, passwordProblem, createSession, clearCookie, destroySession, requireStaff, PERMS, permsOf, cleanPerms, OWNER_ONLY_PERMS, renewLongSession, longSession } from '../_lib/auth.js';
import { aiChat, aiReview, ruleCheck, aiConfigured, allowedPath, riskOf } from '../_lib/ai.js';
import * as sq from '../_lib/square.js';
import { notify, prettyDate } from '../_lib/email.js';
import { zipMatchesState, taxInfo, taxFor, estimateDays, addBusinessDays, businessDaysBetween, storeToday } from '../_lib/delivery.js';
import * as bdt from '../_lib/bdt.js';
import * as push from '../_lib/push.js';
import * as help from '../_lib/help.js';
import { ICONS } from '../_lib/icons.js';
import { cleanupExpired, availability, publicCatalog, placeHolds, event, loadOrder, markPaid, raiseAlert, orderLink, assertTransition, imgUrl, topSellers } from '../_lib/store.js';

const routes = [];
const on = (method, pattern, fn) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn });

export async function onRequest(ctx) {
  const { request, env } = ctx;
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api/, '') || '/';
  try {
    if (!env.DB) fail(500, 'Database binding DB is missing.');
    await ensureSchema(env);
    for (const r of routes) {
      if (r.method !== request.method) continue;
      const m = path.match(r.re);
      if (m) {
        const t0 = Date.now();
        const res = await r.fn({ ...ctx, url, params: m.groups || {} });
        if (!path.startsWith('/it/bdt/')) { const job = bdt.countRequest(env, Date.now() - t0, res.status >= 500, path === '/config'); ctx.waitUntil ? ctx.waitUntil(job) : await job; }
        const st = request.__staff;
        if (st && res.status < 400 && (request.method !== 'GET' || /^\/admin\/orders\/\d+$/.test(path))) {
          const what = describe(request.method, path);
          if (what) await activity(env, st, what + (request.headers.get('X-Ageless-Via') === 'assistant' ? ' (via AI assistant)' : ''), null, request, path);
        }
        return res;
      }
    }
    return json({ error: 'Not found' }, 404);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message, ...(e.extra || {}) }, e.status);
    await log(env, 'error', 'Unhandled API error', { path, method: request.method, error: String(e && e.stack || e) });
    await bdt.countRequest(env, 0, true, false);
    return json({ error: e.status && e.message ? e.message : 'Something went wrong. Please try again.' }, e.status && e.status >= 400 && e.status < 600 ? (e.status === 401 ? 502 : e.status) : 500);
  }
}


// ---------- staff activity ----------
async function activity(env, st, action, detail, request, path) {
  try {
    await env.DB.prepare('INSERT INTO staff_activity (staff_id, email, action, detail, path, ip, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(st?.id || null, st?.email || null, action, detail || null, path || null, request ? clientIp(request) : null, nowIso()).run();
  } catch { /* never block the request */ }
}
const DESCRIBE = [
  ['POST', /^\/admin\/main-setup-link$/, () => "Created Natan's private setup link"],
  ['GET', /^\/admin\/orders\/(\d+)$/, (m) => `Viewed order #${m[1]}`],
  ['POST', /^\/admin\/orders\/(\d+)\/status$/, (m) => `Changed status of order #${m[1]}`],
  ['POST', /^\/admin\/orders\/(\d+)\/eta$/, (m) => `Changed the delivery date of order #${m[1]}`],
  ['POST', /^\/admin\/orders\/(\d+)\/note$/, (m) => `Added a note to order #${m[1]}`],
  ['POST', /^\/admin\/orders\/(\d+)\/refund$/, (m) => `Refunded order #${m[1]}`],
  ['POST', /^\/admin\/orders\/(\d+)\/items\/\d+\/unavailable$/, (m) => `Marked an item unavailable in order #${m[1]}`],
  ['POST', /^\/admin\/orders\/(\d+)\/items\/\d+\/substitute$/, (m) => `Offered a substitute in order #${m[1]}`],
  ['POST', /^\/admin\/orders\/(\d+)\/resend$/, (m) => `Resent an email for order #${m[1]}`],
  ['POST', /^\/admin\/substitutions\/\d+\/withdraw$/, () => 'Withdrew a substitute offer'],
  ['POST', /^\/admin\/products$/, () => 'Added a product'],
  ['PUT', /^\/admin\/products\/(\d+)$/, (m) => `Edited product #${m[1]}`],
  ['DELETE', /^\/admin\/products\/(\d+)$/, (m) => `Deleted product #${m[1]}`],
  ['POST', /^\/admin\/products\/(\d+)\/images$/, (m) => `Added photos to product #${m[1]}`],
  ['POST', /^\/admin\/products\/(\d+)\/images\/order$/, (m) => `Reordered photos of product #${m[1]}`],
  ['DELETE', /^\/admin\/images\/\d+$/, () => 'Deleted a product photo'],
  ['POST', /^\/admin\/products\/(\d+)\/sync$/, (m) => `Synced product #${m[1]} to Square`],
  ['POST', /^\/admin\/stock$/, () => 'Changed quantities'],
  ['POST', /^\/admin\/categories$/, () => 'Added a category'],
  ['PUT', /^\/admin\/categories\/\d+$/, () => 'Edited a category'],
  ['DELETE', /^\/admin\/categories\/\d+$/, () => 'Deleted a category'],
  ['PUT', /^\/admin\/settings$/, () => 'Changed store settings'],
  ['POST', /^\/admin\/square\/disconnect$/, () => 'Disconnected Square'],
  ['POST', /^\/admin\/square\/location$/, () => 'Changed the Square location'],
  ['POST', /^\/admin\/square\/push$/, () => 'Sent products to Square'],
  ['POST', /^\/admin\/square\/pull-stock$/, () => 'Pulled stock from Square'],
  ['POST', /^\/admin\/square\/import$/, () => 'Imported items from Square'],
  ['POST', /^\/admin\/staff$/, () => 'Added a staff member'],
  ['PUT', /^\/admin\/staff\/(\d+)$/, (m) => `Changed staff member #${m[1]}`],
  ['POST', /^\/admin\/invites$/, () => 'Created an invite link'],
  ['DELETE', /^\/admin\/invites\/\d+$/, () => 'Canceled an invite link'],
  ['POST', /^\/admin\/password$/, () => 'Changed own password'],
  ['POST', /^\/admin\/alerts\/\d+\/resolve$/, () => 'Cleared an alert'],
  ['POST', /^\/admin\/orders\/(\d+)\/paid-in-store$/, (m) => `Marked order #${m[1]} paid at the store`],
  ['POST', /^\/admin\/orders\/(\d+)\/cancel-unpaid$/, (m) => `Canceled unpaid pickup order #${m[1]}`],
  ['POST', /^\/admin\/orders\/(\d+)\/items\/\d+\/remove$/, (m) => `Removed an item from order #${m[1]}`],
  ['POST', /^\/admin\/ai\/chat$/, () => 'Asked the AI assistant'],
  ['POST', /^\/admin\/help$/, () => 'Sent a message to Black Daddy Tech'],
];
function describe(method, path) {
  for (const [m, re, fn] of DESCRIBE) { if (m !== method) continue; const x = path.match(re); if (x) return fn(x); }
  return null;
}

// ======================================================================
// PUBLIC
// ======================================================================
function deliveryInfo(env, s) {
  const t = taxInfo(s);
  return { feeCents: shippingConfigured(s) ? shippingFor(s, 0) : null, freeOverCents: s.shipping_free_over_cents ? Number(s.shipping_free_over_cents) : null,
    taxState: t.state, taxPercent: t.bp / 100, taxLabel: t.label, days: Math.trunc(Number(s.delivery_days)) || 4, reserveHours: reserveHours(s) };
}
on('GET', '/config', async ({ env }) => {
  const s = await getSettings(env);
  const connected = await sq.isConnected(env);
  return json({
    delivery: deliveryInfo(env, s),
    paymentsEnabled: connected,
    square: connected ? { appId: env.SQUARE_APP_ID, locationId: s.sq_location_id, env: sq.squareEnv(env) } : null,
    shipping: { enabled: shippingOn(env, s, connected), note: s.shipping_note, time: s.shipping_time_text, freeOverCents: s.shipping_free_over_cents ? Number(s.shipping_free_over_cents) : null },
    pickup: { enabled: s.pickup_enabled === '1', instructions: s.pickup_instructions, ready: s.pickup_ready_text, holdDays: Number(s.pickup_hold_days) || 3, reserveHours: reserveHours(s) },
    payInStore: payInStoreOn(s, connected),
    store: { phone: s.store_phone || null, address: s.store_address || '', hours: safeJson(s.store_hours, []) },
    site: { announcement: s.site_announcement || '', marquee: safeJson(s.marquee_items, []) },
    sale: saleInfo(s),
    offline: s.site_offline === '1' ? { on: true, message: s.site_offline_message || '' } : null,
  });
});
// While the website is switched off (from BDT), nobody can order.
async function assertOnline(env) {
  const s = await getSettings(env);
  if (s.site_offline === '1') fail(503, s.site_offline_message || 'The store website is closed for a moment. Please try again soon.');
}

on('GET', '/products', async ({ env, request }) => {
  await cleanupAll(env, request);
  return json(await publicCatalog(env));
});
on('GET', '/products/:slug', async ({ env, params }) => {
  const c = await publicCatalog(env, decodeURIComponent(params.slug));
  if (!c.products.length) fail(404, 'Product not found');
  return json({ product: c.products[0] });
});

on('GET', '/img/:id', async ({ env, params }) => {
  const r = await env.DB.prepare('SELECT data, mime FROM product_images WHERE id = ? AND data IS NOT NULL').bind(int(params.id) || 0).first();
  if (!r) return new Response('Not found', { status: 404 });
  return new Response(new Uint8Array(r.data), { headers: { 'Content-Type': r.mime || 'image/jpeg', 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' } });
});

// ---------- shipping / payment options ----------
function safeJson(v, d) { try { const x = JSON.parse(v || ''); return x ?? d; } catch { return d; } }
// Delivery needs online payment, so it only appears once Square is connected and the store has set its delivery fee.
// The delivery fee is the store's own (Settings), paid to the store with the order.
function shippingOn(env, s, connected) { return connected && s.shipping_enabled === '1' && shippingConfigured(s); }
// Without Square, pay-at-pickup is the only way to order, so it is always on then.
function payInStoreOn(s, connected) { return s.pickup_enabled === '1' && (!connected || s.pay_in_store_enabled === '1'); }
// Reserve now, pay at the store: how long the items are held (hours).
function reserveHours(s) { return Math.min(168, Math.max(1, Math.trunc(Number(s.reserve_hold_hours)) || 48)); }
function saleInfo(s) {
  const pct = salePercent(s, s.sale_category_id || null);
  return pct ? { percent: pct, label: s.sale_label || `${pct}% off`, categoryId: s.sale_category_id ? Number(s.sale_category_id) : null, ends: s.sale_ends || null } : null;
}
function shippingConfigured(s) {
  if (s.shipping_mode === 'tiers') { try { return JSON.parse(s.shipping_tiers || '[]').length > 0; } catch { return false; } }
  return s.shipping_flat_cents !== '' && s.shipping_flat_cents != null;
}
function shippingFor(s, subtotal) {
  if (s.shipping_free_over_cents && subtotal >= Number(s.shipping_free_over_cents)) return 0;
  if (s.shipping_mode === 'tiers') {
    const tiers = JSON.parse(s.shipping_tiers || '[]').sort((a, b) => b.min_cents - a.min_cents);
    const t = tiers.find((x) => subtotal >= x.min_cents); return t ? t.rate_cents : tiers.at(-1)?.rate_cents ?? 0;
  }
  return Number(s.shipping_flat_cents || 0);
}
// Indiana sales tax: every pickup at the store, and deliveries to Indiana addresses (items + delivery).
function orderTax(s, fulfillment, state, goodsCents, shippingCents) {
  const t = taxInfo(s);
  if (fulfillment === 'pickup') return t.bp ? Math.round((goodsCents * t.bp) / 10000) : 0;
  return taxFor(s, state, goodsCents, shippingCents);
}
function taxSpecFor(s, o) {
  const t = taxInfo(s);
  if (!t.bp) return null;
  if (o.fulfillment === 'pickup') return { percent: String(t.bp / 100), name: t.label, shipping: false };
  return o.ship_state === t.state ? { percent: String(t.bp / 100), name: t.label, shipping: t.shipping } : null;
}

// ---------- checkout ----------
async function cartLines(env, items, S) {
  S = S || await getSettings(env);
  if (!Array.isArray(items) || !items.length) fail(400, 'Your cart is empty.');
  if (items.length > 50) fail(400, 'Too many items.');
  const want = {};
  for (const it of items) { const id = int(it.variation_id, 1), q = int(it.qty, 1, 99); if (!id || !q) fail(400, 'Invalid cart item.'); want[id] = (want[id] || 0) + q; }
  const ids = Object.keys(want).map(Number), qm = ids.map(() => '?').join(',');
  const rows = (await env.DB.prepare(`SELECT v.id AS variation_id, v.name AS variation_name, v.sku, COALESCE(v.weight_grams, p.weight_grams) AS weight_grams, v.price_cents, v.stock, v.square_variation_id, p.id AS product_id, p.name, p.status, p.category_id,
      (SELECT COALESCE(url, '/api/img/' || id) FROM product_images i WHERE i.product_id = p.id ORDER BY sort, id LIMIT 1) AS image_url
    FROM variations v JOIN products p ON p.id = v.product_id WHERE v.id IN (${qm})`).bind(...ids).all()).results;
  const byId = Object.fromEntries(rows.map((r) => [r.variation_id, r]));
  const avail = await availability(env, ids);
  const lines = [], problems = [];
  for (const id of ids) {
    const r = byId[id];
    if (!r || r.status !== 'active') { problems.push({ variation_id: id, reason: 'This item is no longer sold.' }); continue; }
    const a = avail[id];
    if (a == null) problems.push({ variation_id: id, name: r.name, reason: 'Not available online yet — the store has not set a quantity.' });
    else if (a < want[id]) problems.push({ variation_id: id, name: r.name, available: a, reason: a === 0 ? 'Out of stock.' : `Only ${a} left.` });
    const pct = salePercent(S, r.category_id);
    lines.push({ ...r, qty: want[id], unit_cents: salePrice(r.price_cents, pct), list_cents: pct ? r.price_cents : null });
  }
  return { lines, problems, subtotal: lines.reduce((t, l) => t + l.unit_cents * l.qty, 0) };
}
function readCustomer(b) {
  const c = b.customer || {};
  const o = { name: str(c.name, 80), email: str(c.email, 120).toLowerCase(), phone: str(c.phone, 30), notes: text(b.notes, 500),
    fulfillment: b.fulfillment === 'shipping' ? 'shipping' : 'pickup' };
  if (o.name.length < 3 || !/\S+\s+\S+/.test(o.name)) fail(400, 'Please enter your first and last name.');
  if (!isEmail(o.email)) fail(400, 'Please enter a valid email.');
  if (!isPhone(o.phone)) fail(400, 'Please enter a valid phone number.');
  if (o.fulfillment === 'shipping') {
    const a = b.address || {};
    Object.assign(o, { ship_street: str(a.street, 120), ship_street2: str(a.street2, 120), ship_city: str(a.city, 60), ship_state: str(a.state, 2).toUpperCase(), ship_zip: str(a.zip, 10) });
    if (o.ship_street.length < 4 || o.ship_city.length < 2) fail(400, 'Please enter your full delivery address.');
    if (!US_STATES.includes(o.ship_state)) fail(400, 'We deliver within the United States only. Please pick a US state.');
    if (!isZip(o.ship_zip)) fail(400, 'Please enter a valid US ZIP code.');
    if (!zipMatchesState(o.ship_zip, o.ship_state) && b.addressConfirmed !== true) fail(400, `ZIP code ${o.ship_zip} doesn't look like a ${o.ship_state} ZIP. Please check it, or tick "My address is correct".`, { zipMismatch: true });
  }
  return o;
}

// Address suggestions while the buyer types (US only). The lookup runs on the server, so the shopper's browser
// only ever talks to this website. Uses GEOAPIFY_API_KEY when set, otherwise the free OpenStreetMap search.
const STATE_CODES = { alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO', connecticut: 'CT', delaware: 'DE', 'district of columbia': 'DC',
  florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID', illinois: 'IL', indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME', maryland: 'MD',
  massachusetts: 'MA', michigan: 'MI', minnesota: 'MN', mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV', 'new hampshire': 'NH', 'new jersey': 'NJ',
  'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH', oklahoma: 'OK', oregon: 'OR', pennsylvania: 'PA', 'rhode island': 'RI',
  'south carolina': 'SC', 'south dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT', vermont: 'VT', virginia: 'VA', washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY' };
async function suggestAddresses(env, q) {
  const out = [], seen = new Set();
  const push = (it) => { if (!it.street || !it.city || !US_STATES.includes(it.state) || !/^\d{5}$/.test(it.zip)) return; const k = `${it.street}|${it.city}|${it.zip}`; if (seen.has(k)) return; seen.add(k); out.push({ ...it, label: `${it.street}, ${it.city}, ${it.state} ${it.zip}` }); };
  if (env.GEOAPIFY_API_KEY) {
    const u = new URL('https://api.geoapify.com/v1/geocode/autocomplete');
    u.search = new URLSearchParams({ text: q, filter: 'countrycode:us', bias: 'proximity:-87.52,37.97', format: 'json', limit: '6', lang: 'en', apiKey: env.GEOAPIFY_API_KEY }).toString();
    const j = await (await fetch(u, { signal: AbortSignal.timeout(4000) })).json();
    for (const x of j.results || []) push({ street: [x.housenumber, x.street].filter(Boolean).join(' '), city: x.city || x.town || x.village || '', state: String(x.state_code || '').toUpperCase(), zip: String(x.postcode || '').slice(0, 5) });
  } else {
    const u = new URL('https://photon.komoot.io/api/');
    u.search = new URLSearchParams({ q, lang: 'en', limit: '10', lat: '37.97', lon: '-87.52' }).toString();
    const j = await (await fetch(u, { headers: { 'User-Agent': 'agelessevv.com address suggestions' }, signal: AbortSignal.timeout(4000) })).json();
    for (const f of j.features || []) {
      const p = f.properties || {};
      if (String(p.countrycode || '').toUpperCase() !== 'US') continue;
      push({ street: [p.housenumber, p.street || (p.housenumber ? '' : p.name)].filter(Boolean).join(' '), city: p.city || p.town || p.village || p.district || '', state: STATE_CODES[String(p.state || '').toLowerCase()] || '', zip: String(p.postcode || '').slice(0, 5) });
    }
  }
  return out.slice(0, 5);
}
on('GET', '/address/suggest', async ({ env, request, url }) => {
  await limitOr429(env, request, 'addr', 120, 600);
  const q = str(url.searchParams.get('q'), 120);
  if (q.length < 4) return json({ results: [] });
  try { return json({ results: await suggestAddresses(env, q) }); } catch { return json({ results: [] }); }
});

on('POST', '/checkout/quote', async ({ env, request }) => {
  await limitOr429(env, request, 'quote', 60, 60);
  await cleanupAll(env, request);
  const b = await readJson(request);
  const s = await getSettings(env);
  const { lines, problems, subtotal } = await cartLines(env, b.items, s);
  const fulfillment = b.fulfillment === 'shipping' ? 'shipping' : 'pickup';
  const connected = await sq.isConnected(env);
  if (fulfillment === 'shipping' && !shippingOn(env, s, connected)) problems.push({ reason: 'Delivery is not available yet — please choose in-store pickup.' });
  if (fulfillment === 'pickup' && s.pickup_enabled !== '1') problems.push({ reason: 'In-store pickup is not available right now.' });
  const a = b.address || {};
  const state = US_STATES.includes(str(a.state, 2).toUpperCase()) ? str(a.state, 2).toUpperCase() : '', zip = isZip(str(a.zip, 10)) ? str(a.zip, 10) : '';
  // The store's own delivery fee (Settings → flat rate or by order total).
  const shipping = fulfillment !== 'shipping' ? 0 : shippingConfigured(s) ? shippingFor(s, subtotal) : null;
  const tax = fulfillment === 'pickup' || state ? orderTax(s, fulfillment, state, subtotal, shipping || 0) : 0;
  const est = fulfillment !== 'shipping' ? null : await estimateDays(env, s, state, zip);
  const saved = lines.reduce((t, l) => t + (l.list_cents ? (l.list_cents - l.unit_cents) * l.qty : 0), 0);
  const ti = taxInfo(s);
  return json({ subtotal_cents: subtotal, saved_cents: saved, shipping_cents: shipping, shipping_known: fulfillment !== 'shipping' || shipping != null, shipping_service: null,
    free_over_cents: s.shipping_free_over_cents ? Number(s.shipping_free_over_cents) : null,
    tax_cents: tax, tax_known: fulfillment === 'pickup' || !!state, tax_label: ti.label, tax_percent: ti.bp / 100, tax_state: ti.state, total_cents: subtotal + (shipping || 0) + tax,
    zip_ok: state && zip ? zipMatchesState(zip, state) : true,
    estimate: est ? { days: est.days, date: addBusinessDays(storeToday(), est.days + 1), learned: est.source !== 'default' } : null,
    reserve_hours: reserveHours(s),
    tax_note: ti.bp ? `${ti.label} (${ti.bp / 100}%) applies to pickups and to deliveries in ${ti.state}.` : '',
    problems,
    lines: lines.map((l) => ({ variation_id: l.variation_id, name: l.name, qty: l.qty, unit_cents: l.unit_cents, list_cents: l.list_cents || null })) });
});

on('POST', '/checkout/start', async ({ env, request }) => {
  await assertOnline(env);
  await limitOr429(env, request, 'checkout', 15, 600);
  if (!(await sq.isConnected(env))) fail(409, 'Online checkout is coming soon. To buy now, visit Ageless inside Eastland Mall.');
  await cleanupAll(env, request);
  const b = await readJson(request);
  const s = await getSettings(env);
  const cust = readCustomer(b);
  if (cust.fulfillment === 'shipping' && !shippingOn(env, s, true)) fail(400, 'Delivery is not available yet — please choose in-store pickup.');
  if (cust.fulfillment === 'pickup' && s.pickup_enabled !== '1') fail(400, 'In-store pickup is not available right now.');
  const { lines, problems, subtotal } = await cartLines(env, b.items, s);
  if (problems.length) fail(409, problems[0].reason, { problems });
  let shipping = 0;
  if (cust.fulfillment === 'shipping') {
    if (!shippingConfigured(s)) fail(400, 'Delivery is not available yet — please choose in-store pickup.');
    shipping = shippingFor(s, subtotal);
  }
  // createOrderRow already saves the order lines.
  const { o, access } = await createOrderRow(env, cust, lines, subtotal, shipping, 'pending_payment', 'card');
  const minutes = int(s.hold_minutes, 5, 30) || 10;
  const held = await placeHolds(env, o.id, lines, minutes);
  if (held.failed.length) {
    await env.DB.prepare("UPDATE orders SET status = 'expired', updated_at = ? WHERE id = ?").bind(nowIso(), o.id).run();
    const names = lines.filter((l) => held.failed.includes(l.variation_id)).map((l) => l.name);
    fail(409, `Sorry — ${names.join(', ')} just sold out. Please update your cart.`, { problems: held.failed.map((id) => ({ variation_id: id, reason: 'Just sold out.' })) });
  }
  // Indiana sales tax (7%): pickups, and deliveries to Indiana (items + delivery). Square charges the same.
  const tax = orderTax(s, cust.fulfillment, cust.ship_state, subtotal, shipping);
  const est = cust.fulfillment !== 'shipping' ? null : await estimateDays(env, s, cust.ship_state, cust.ship_zip);
  await env.DB.prepare('UPDATE orders SET tax_cents = ?, total_cents = ?, hold_expires_at = ? WHERE id = ?')
    .bind(tax, subtotal + shipping + tax, held.expiresAt, o.id).run();
  await event(env, o.id, 'customer', 'created', `Checkout started; items held until ${held.expiresAt}${est ? `. Estimate shown: about ${est.days} business days` : ''}`);
  return json({ code: o.code, token: access, subtotal_cents: subtotal, shipping_cents: shipping, tax_cents: tax, total_cents: subtotal + shipping + tax, hold_expires_at: held.expiresAt });
});

async function createOrderRow(env, cust, lines, subtotal, shipping, status, method) {
  const access = makeToken(24), now = nowIso();
  const discount = lines.reduce((t, l) => t + (l.list_cents ? (l.list_cents - l.unit_cents) * l.qty : 0), 0);
  let o;
  for (let tries = 0; tries < 5 && !o; tries++) {
    try {
      o = await env.DB.prepare(`INSERT INTO orders (code, access_hash, status, fulfillment, name, email, phone, ship_street, ship_street2, ship_city, ship_state, ship_zip, notes,
        subtotal_cents, shipping_cents, tax_cents, total_cents, created_at, updated_at, payment_method, discount_cents) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?) RETURNING *`)
        .bind('AG-' + makeCode(6), await sha256Hex(access), status, cust.fulfillment, cust.name, cust.email, cust.phone, cust.ship_street || null, cust.ship_street2 || null,
          cust.ship_city || null, cust.ship_state || null, cust.ship_zip || null, cust.notes || null, subtotal, shipping, subtotal + shipping, now, now, method, discount).first();
    } catch (e) { if (!String(e).includes('UNIQUE')) throw e; }
  }
  if (!o) fail(500, 'Could not create the order. Please try again.');
  await insertItems(env, o.id, lines);
  return { o, access };
}
async function insertItems(env, orderId, lines) {
  await env.DB.batch(lines.map((l) => env.DB.prepare(`INSERT INTO order_items (order_id, product_id, variation_id, name, variation_name, sku, image_url, unit_cents, qty, list_cents) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(orderId, l.product_id, l.variation_id, l.name, l.variation_name, l.sku, l.image_url, l.unit_cents, l.qty, l.list_cents || null)));
}

// Reserve now, pay at the store: no card. Items come off the shelf count right away (atomic, no overselling)
// and are held for 48 hours (Settings → reserve hold). Staff mark it paid at the counter; if nobody comes,
// the hold runs out and the items go back on the shelf by themselves.
on('POST', '/checkout/reserve', async ({ env, request }) => {
  await assertOnline(env);
  await limitOr429(env, request, 'reserve', 8, 600);
  await cleanupAll(env, request);
  const b = await readJson(request);
  const s = await getSettings(env);
  const connected = await sq.isConnected(env);
  const cust = readCustomer({ ...b, fulfillment: 'pickup' });
  if (!payInStoreOn(s, connected)) fail(400, 'Paying at pickup is not available right now. Please pay online.');
  const { lines, problems, subtotal } = await cartLines(env, b.items, s);
  if (problems.length) fail(409, problems[0].reason, { problems });
  const { o, access } = await createOrderRow(env, cust, lines, subtotal, 0, 'pending_payment', 'store');
  const held = await placeHolds(env, o.id, lines, 5);
  if (held.failed.length) {
    await env.DB.prepare("UPDATE orders SET status = 'expired', updated_at = ? WHERE id = ?").bind(nowIso(), o.id).run();
    const names = lines.filter((l) => held.failed.includes(l.variation_id)).map((l) => l.name);
    fail(409, `Sorry — ${names.join(', ')} just sold out. Please update your cart.`, { problems: held.failed.map((id) => ({ variation_id: id, reason: 'Just sold out.' })) });
  }
  const now = nowIso(), hours = reserveHours(s);
  const until = new Date(Date.now() + hours * 3600e3).toISOString();
  const tax = orderTax(s, 'pickup', null, subtotal, 0);
  await env.DB.batch([
    ...lines.map((l) => env.DB.prepare('UPDATE variations SET stock = CASE WHEN stock IS NULL THEN NULL ELSE stock - ? END WHERE id = ?').bind(l.qty, l.variation_id)),
    env.DB.prepare('DELETE FROM stock_holds WHERE order_id = ?').bind(o.id),
    env.DB.prepare("UPDATE orders SET status = 'processing', payment_status = 'PAY_AT_PICKUP', tax_cents = ?, total_cents = ?, reserve_expires_at = ?, updated_at = ? WHERE id = ?").bind(tax, subtotal + tax, until, now, o.id),
    env.DB.prepare("INSERT INTO order_events (order_id, actor, action, detail, at) VALUES (?, 'customer', 'reserved', ?, ?)").bind(o.id, `Reserved — customer pays at the store. Held for ${hours} hours (until ${until}).`, now),
  ]);
  const fresh = await loadOrder(env, 'id', o.id), site = siteUrl(request, env);
  await notify(env, 'store_new_order', fresh, fresh.items, { link: `${site}/admin/#/orders/${o.id}`, linkText: 'Open in admin' });
  await notify(env, 'customer_confirmation', fresh, fresh.items, { link: await customerLink(env, site, o.code), linkText: 'View your order' });
  return json({ code: o.code, token: access, status: 'reserved', reserve_expires_at: until, reserve_hours: hours });
});

// Releases pay-at-the-store reservations nobody picked up in time: items go back on the shelf, the customer is told.
async function releaseReservations(env, request) {
  const now = nowIso();
  const due = (await env.DB.prepare("SELECT id FROM orders WHERE payment_method = 'store' AND paid_at IS NULL AND reserve_expires_at IS NOT NULL AND reserve_expires_at < ? AND status IN ('processing','ready_for_pickup','awaiting_approval') LIMIT 20").bind(now).all()).results;
  for (const r of due) {
    const o = await loadOrder(env, 'id', r.id); if (!o) continue;
    const claim = await env.DB.prepare("UPDATE orders SET status = 'canceled', updated_at = ? WHERE id = ? AND paid_at IS NULL AND status IN ('processing','ready_for_pickup','awaiting_approval')").bind(now, o.id).run();
    if (!claim.meta.changes) continue;
    const back = o.items.filter((i) => i.variation_id && ['ok', 'substituted'].includes(i.status));
    await env.DB.batch([
      ...back.map((i) => env.DB.prepare('UPDATE variations SET stock = CASE WHEN stock IS NULL THEN NULL ELSE stock + ? END WHERE id = ?').bind(i.qty, i.variation_id)),
      env.DB.prepare("UPDATE substitutions SET status = 'withdrawn' WHERE order_id = ? AND status = 'pending'").bind(o.id),
      env.DB.prepare("INSERT INTO order_events (order_id, actor, action, detail, at) VALUES (?, 'system', 'canceled', ?, ?)").bind(o.id, `Reservation ran out (not picked up in time). Nothing was charged; ${back.length} item(s) put back in stock.`, now),
    ]);
    for (const i of back) await pushStock(env, i.variation_id).catch(() => {});
    const site = request ? siteUrl(request, env) : (env.SITE_URL || '').replace(/\/$/, '');
    await notify(env, 'canceled', o, o.items, { reason: 'Your reservation time ran out, so the items went back on the shelf. You were not charged — you are welcome to order again any time.', ...(site ? { site } : {}) }).catch(() => {});
  }
}
async function cleanupAll(env, request) {
  await cleanupExpired(env);
  await releaseReservations(env, request).catch((e) => log(env, 'warn', 'Releasing expired reservations failed', { e: String(e) }));
}

// Email links use a key derived from the order code and the server secret, so any later email can link to the order page.
async function linkToken(env, code) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode('order-link:' + (env.TOKEN_KEY || '')), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(code)));
  return btoa(String.fromCharCode(...sig)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '').slice(0, 32);
}
// Delivery day the store promises: YYYY-MM-DD, from yesterday (time zones) up to 90 days out.
function etaDate(v) {
  const d = String(v || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || isNaN(Date.parse(d + 'T12:00:00Z'))) fail(400, 'Pick the day the customer will get the order.');
  const t = Date.parse(d + 'T12:00:00Z'), now = Date.now();
  if (t < now - 2 * 864e5) fail(400, 'That delivery day is in the past.');
  if (t > now + 90 * 864e5) fail(400, 'That delivery day is more than 90 days away.');
  return d;
}
async function customerLink(env, site, code) { return orderLink(site, code, await linkToken(env, code)); }
async function orderByToken(env, codeParam, tok) {
  const o = await loadOrder(env, 'code', str(codeParam, 20));
  if (!o || !tok) fail(404, 'Order not found.');
  const t = String(tok);
  if (!timingSafeEqual(o.access_hash, await sha256Hex(t)) && !(env.TOKEN_KEY && timingSafeEqual(await linkToken(env, o.code), t))) fail(404, 'Order not found.');
  return o;
}

on('POST', '/checkout/pay', async ({ env, request }) => {
  await assertOnline(env);
  await limitOr429(env, request, 'pay', 20, 600);
  const b = await readJson(request);
  const o = await orderByToken(env, b.code, b.token);
  if (o.status === 'paid' || o.paid_at) return json({ status: 'paid', code: o.code });
  if (!['pending_payment', 'payment_failed'].includes(o.status)) fail(409, 'This checkout has expired. Please start again from your cart.');
  if (o.hold_expires_at && o.hold_expires_at < nowIso()) {
    // try to re-hold before charging
    const re = await placeHolds(env, o.id, o.items, 5);
    if (re.failed.length) { await env.DB.prepare("UPDATE orders SET status='expired', updated_at=? WHERE id=?").bind(nowIso(), o.id).run(); fail(409, 'Your checkout timed out and an item sold out. Please update your cart.'); }
    await env.DB.prepare('UPDATE orders SET hold_expires_at = ? WHERE id = ?').bind(re.expiresAt, o.id).run();
  }
  const sourceId = str(b.sourceId, 400); if (!sourceId) fail(400, 'Missing card details.');
  // Square order (idempotent per order code), with the store's Indiana tax and the delivery charge
  const lines = await Promise.all(o.items.map(async (it) => ({ ...it, square_variation_id: (await env.DB.prepare('SELECT square_variation_id FROM variations WHERE id = ?').bind(it.variation_id).first())?.square_variation_id })));
  const S = await getSettings(env);
  const sOrder = await sq.createOrder(env, o, lines, o.shipping_cents, taxSpecFor(S, o));
  const total = sOrder.total_money.amount, tax = sOrder.total_tax_money?.amount || 0;
  if (total !== o.total_cents && Math.abs(total - o.total_cents) <= 2) {
    // a cent of rounding between Square and the site — use Square's exact numbers, no need to bother the buyer
    await env.DB.prepare('UPDATE orders SET tax_cents = ?, total_cents = ?, updated_at = ? WHERE id = ?').bind(tax, total, nowIso(), o.id).run();
    o.total_cents = total; o.tax_cents = tax;
  }
  if (total !== o.total_cents) {
    // price or tax changed between quote and payment — store Square's numbers and ask buyer to confirm
    await env.DB.prepare('UPDATE orders SET tax_cents = ?, total_cents = ?, square_order_id = ?, updated_at = ? WHERE id = ?').bind(tax, total, sOrder.id, nowIso(), o.id).run();
    if (!b.acceptTotal || int(b.acceptTotal) !== total) fail(409, `The total changed to ${money(total)}. Please confirm to pay.`, { newTotal: total, taxCents: tax });
  }
  await env.DB.prepare('UPDATE orders SET square_order_id = ?, updated_at = ? WHERE id = ?').bind(sOrder.id, nowIso(), o.id).run();
  let pay;
  try {
    // The whole payment (products, delivery fee and Indiana sales tax) goes to the store's Square account.
    pay = await sq.createPayment(env, { sourceId, verificationToken: str(b.verificationToken, 2000) || null, amount: total, orderId: sOrder.id, o });
  } catch (e) {
    await env.DB.prepare("UPDATE orders SET status = 'payment_failed', payment_status = 'FAILED', updated_at = ? WHERE id = ?").bind(nowIso(), o.id).run();
    await event(env, o.id, 'square', 'payment_failed', e.message);
    fail(402, 'Your card was not charged: ' + (e.square?.[0]?.code === 'GENERIC_DECLINE' ? 'the card was declined.' : e.message), { retry: true });
  }
  o.items = lines;
  if (pay.status === 'COMPLETED') {
    if (await markPaid(env, { ...o, total_cents: total }, pay, 'customer')) await afterPaid(env, request, o.id);
    return json({ status: 'paid', code: o.code });
  }
  await env.DB.prepare('UPDATE orders SET payment_status = ?, square_payment_id = ?, updated_at = ? WHERE id = ?').bind(pay.status, pay.id, nowIso(), o.id).run();
  if (pay.status === 'FAILED' || pay.status === 'CANCELED') fail(402, 'Your payment did not go through. You were not charged.', { retry: true });
  return json({ status: 'processing', code: o.code, message: 'Your payment is processing. We will email you when it is confirmed.' });
});

async function afterPaid(env, request, orderId) {
  const o = await loadOrder(env, 'id', orderId);
  const site = siteUrl(request, env);
  await notify(env, 'store_new_order', o, o.items, { link: `${site}/admin/#/orders/${o.id}`, linkText: 'Open in admin' });
  await notify(env, 'customer_confirmation', o, o.items, { link: await customerLink(env, site, o.code), linkText: 'View your order' });
}

on('GET', '/orders/:code', async ({ env, params, url, request }) => {
  await limitOr429(env, request, 'orderview', 60, 60);
  const o = await orderByToken(env, params.code, url.searchParams.get('t'));
  const s = await getSettings(env);
  return json({ order: {
    code: o.code, status: o.status, fulfillment: o.fulfillment, name: o.name, created_at: o.created_at, paid_at: o.paid_at,
    pay_at_pickup: o.payment_method === 'store', discount_cents: o.discount_cents, ready_text: o.fulfillment === 'pickup' ? s.pickup_ready_text : s.shipping_time_text, hold_days: Number(s.pickup_hold_days) || 3,
    // Reserve & pay at the store: held until this time. Paid pickups have no time limit.
    reserve_expires_at: o.payment_method === 'store' && !o.paid_at ? o.reserve_expires_at || null : null,
    subtotal_cents: o.subtotal_cents, shipping_cents: o.shipping_cents, tax_cents: o.tax_cents, tax_label: taxInfo(s).label, total_cents: o.total_cents, refunded_cents: o.refunded_cents,
    eta_from: o.eta_from || null,
    packaged_at: o.packaged_at || null, shipped_at: o.shipped_at || null, delivered_at: o.delivered_at || null,
    eta_date: o.eta_date || null, eta_note: o.eta_note || null, card: o.card_last4 ? `${o.card_brand || 'Card'} ending ${o.card_last4}` : null,
    address: o.fulfillment === 'shipping' ? { street: o.ship_street, street2: o.ship_street2, city: o.ship_city, state: o.ship_state, zip: o.ship_zip } : null,
    pickup_instructions: o.fulfillment === 'pickup' ? s.pickup_instructions : null,
    items: o.items.map((i) => ({ name: i.name, variation_name: i.variation_name, qty: i.qty, unit_cents: i.unit_cents, list_cents: i.list_cents, image_url: i.image_url, status: i.status, original_name: i.original_name })),
  } });
});

// ---------- substitution approval (customer) ----------
async function subByToken(env, tok) {
  const s = await env.DB.prepare('SELECT * FROM substitutions WHERE token_hash = ?').bind(await sha256Hex(String(tok || ''))).first();
  if (!s) fail(404, 'This link is not valid.');
  return s;
}
on('GET', '/sub/:token', async ({ env, params }) => {
  const s = await subByToken(env, params.token);
  const o = await loadOrder(env, 'id', s.order_id);
  const it = o.items.find((i) => i.id === s.order_item_id);
  return json({ status: s.status, order_code: o.code, original: { name: it.original_name || it.name, image_url: it.image_url, qty: it.qty },
    offered: { name: s.new_name, image_url: s.new_image_url, unit_cents: s.unit_cents }, refund_cents: it.unit_cents * it.qty, message: s.message,
    pay_at_pickup: o.payment_method === 'store' && !o.paid_at });
});
on('POST', '/sub/:token', async ({ env, params, request }) => {
  await limitOr429(env, request, 'sub', 20, 600);
  const b = await readJson(request);
  const s = await subByToken(env, params.token);
  if (s.status !== 'pending') fail(409, `You already ${s.status} this offer.`);
  const o = await loadOrder(env, 'id', s.order_id);
  const it = o.items.find((i) => i.id === s.order_item_id);
  const now = nowIso();
  if (b.decision === 'approve') {
    const hold = await env.DB.prepare('SELECT id FROM stock_holds WHERE order_id = ? AND variation_id = ? AND expires_at > ?').bind(o.id, s.new_variation_id, now).first();
    if (!hold) {
      const re = await placeHolds(env, o.id, [{ variation_id: s.new_variation_id, qty: it.qty }], 5);
      if (re.failed.length) { await raiseAlert(env, 'substitution_failed', `Customer approved the substitute for order ${o.code}, but it is no longer in stock.`, o.id); fail(409, 'Sorry — the replacement just sold out too. The store will contact you.'); }
    }
    const v = await env.DB.prepare('SELECT v.name AS vname, v.square_variation_id FROM variations v WHERE v.id = ?').bind(s.new_variation_id).first();
    await env.DB.batch([
      env.DB.prepare("UPDATE substitutions SET status = 'approved', responded_at = ? WHERE id = ?").bind(now, s.id),
      env.DB.prepare("UPDATE order_items SET status = 'substituted', original_name = COALESCE(original_name, name), name = ?, variation_name = ?, variation_id = ?, product_id = ?, image_url = ? WHERE id = ?")
        .bind(s.new_name, v?.vname || null, s.new_variation_id, s.new_product_id, s.new_image_url, it.id),
      env.DB.prepare('UPDATE variations SET stock = CASE WHEN stock IS NULL THEN NULL ELSE stock - ? END WHERE id = ?').bind(it.qty, s.new_variation_id),
      env.DB.prepare('DELETE FROM stock_holds WHERE order_id = ? AND variation_id = ?').bind(o.id, s.new_variation_id),
      env.DB.prepare("UPDATE orders SET status = 'processing', updated_at = ? WHERE id = ? AND status = 'awaiting_approval'").bind(now, o.id),
    ]);
    if (v?.square_variation_id && await sq.isConnected(env)) { try { await sq.adjustSold(env, v.square_variation_id, it.qty); } catch (e) { await log(env, 'warn', 'Square stock adjust for substitute failed', { e: String(e) }); } }
    await event(env, o.id, 'customer', 'substitution_approved', `${it.name} → ${s.new_name}`);
    await raiseAlert(env, 'substitution_approved', `Customer approved: ${s.new_name} instead of ${it.name} (order ${o.code}).`, o.id);
    return json({ status: 'approved' });
  }
  if (b.decision === 'decline') {
    await env.DB.batch([
      env.DB.prepare("UPDATE substitutions SET status = 'declined', responded_at = ? WHERE id = ?").bind(now, s.id),
      env.DB.prepare('DELETE FROM stock_holds WHERE order_id = ? AND variation_id = ?').bind(o.id, s.new_variation_id),
    ]);
    await event(env, o.id, 'customer', 'substitution_declined', it.name);
    const amount = itemRefundAmount(o, it);
    try { await doRefund(env, o, amount, `Item unavailable: ${it.name}`, 'customer', [it.id]); }
    catch (e) { await raiseAlert(env, 'refund_failed', `Customer declined the substitute for order ${o.code}; automatic refund of ${money(amount)} failed: ${e.message}. Refund manually.`, o.id); }
    return json({ status: 'declined', refund_cents: amount });
  }
  fail(400, 'Choose approve or decline.');
});

function itemRefundAmount(o, it) {
  const base = it.unit_cents * it.qty;
  const taxShare = o.subtotal_cents ? Math.round(o.tax_cents * base / o.subtotal_cents) : 0;
  return Math.min(base + taxShare, o.total_cents - o.refunded_cents);
}

async function doRefund(env, o, amount, reason, actor, itemIds) {
  if (o.payment_method === 'store' && !o.paid_at) return removeUnpaidItems(env, o, reason, actor, itemIds);
  if (!o.square_payment_id) fail(400, o.payment_method === 'store' ? 'This order was paid at the store. Give the refund at the counter, then add a note here.' : 'This order has no Square payment to refund.');
  if (amount <= 0 || amount > o.total_cents - o.refunded_cents) fail(400, `Refund must be between $0.01 and ${money(o.total_cents - o.refunded_cents)}.`);
  const r = await sq.refund(env, o.square_payment_id, amount, reason);
  const now = nowIso(), newRef = o.refunded_cents + amount, full = newRef >= o.total_cents;
  const stmts = [env.DB.prepare(`UPDATE orders SET refunded_cents = ?, status = CASE WHEN ? THEN 'refunded' ELSE status END, updated_at = ? WHERE id = ?`).bind(newRef, full ? 1 : 0, now, o.id)];
  for (const id of itemIds || []) stmts.push(env.DB.prepare("UPDATE order_items SET status = 'refunded', refunded_cents = unit_cents * qty WHERE id = ?").bind(id));
  if (full) stmts.push(env.DB.prepare("UPDATE order_items SET status = 'refunded' WHERE order_id = ? AND status IN ('ok','unavailable','awaiting_approval')").bind(o.id));
  stmts.push(env.DB.prepare('INSERT INTO order_events (order_id, actor, action, detail, at) VALUES (?, ?, ?, ?, ?)').bind(o.id, actor, 'refund', `${money(amount)} — ${reason} (Square refund ${r.id}, ${r.status})`, now));
  await env.DB.batch(stmts);
  // any remaining items fine? if every item is refunded mark refunded
  const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM order_items WHERE order_id = ? AND status NOT IN ('refunded','canceled')").bind(o.id).first();
  if (!left.n) await env.DB.prepare("UPDATE orders SET status = 'refunded', updated_at = ? WHERE id = ?").bind(now, o.id).run();
  else if (o.status === 'awaiting_approval') {
    const pend = await env.DB.prepare("SELECT COUNT(*) AS n FROM order_items WHERE order_id = ? AND status IN ('awaiting_approval','unavailable')").bind(o.id).first();
    if (!pend.n) await env.DB.prepare("UPDATE orders SET status = 'processing', updated_at = ? WHERE id = ?").bind(now, o.id).run();
  }
  await notify(env, 'refund', o, o.items, { amount, reason });
  return r;
}

// ======================================================================
// SQUARE: OAuth callback + webhooks
// ======================================================================
on('GET', '/square/callback', async ({ env, url, request }) => {
  const site = siteUrl(request, env);
  if (url.searchParams.get('error')) return Response.redirect(`${site}/admin/#/settings?square=denied`, 302);
  try { await sq.completeOAuth(env, str(url.searchParams.get('code'), 500), str(url.searchParams.get('state'), 100), `${site}/api/square/callback`); }
  catch (e) { await log(env, 'error', 'Square connect failed', { e: e.message }); return Response.redirect(`${site}/admin/#/settings?square=error`, 302); }
  return Response.redirect(`${site}/admin/#/settings?square=connected`, 302);
});

on('POST', '/square/webhook', async ({ env, request, waitUntil }) => {
  const raw = await request.text();
  const notifUrl = env.SQUARE_WEBHOOK_URL || `${siteUrl(request, env)}/api/square/webhook`;
  if (!(await sq.verifyWebhook(env, raw, request.headers.get('x-square-hmacsha256-signature'), notifUrl))) {
    await log(env, 'warn', 'Rejected webhook with bad signature');
    return new Response('Invalid signature', { status: 403 });
  }
  let evt; try { evt = JSON.parse(raw); } catch { return new Response('Bad JSON', { status: 400 }); }
  const ins = await env.DB.prepare('INSERT OR IGNORE INTO webhook_events (event_id, type, received_at) VALUES (?, ?, ?)').bind(String(evt.event_id || ''), evt.type || '', nowIso()).run();
  if (!ins.meta.changes) return new Response('Duplicate ignored', { status: 200 });
  waitUntil(handleEvent(env, request, evt).catch((e) => log(env, 'error', 'Webhook handling failed', { type: evt.type, e: String(e) })));
  return new Response('OK', { status: 200 });
});

async function handleEvent(env, request, evt) {
  const obj = evt.data?.object || {};
  if (evt.type === 'payment.created' || evt.type === 'payment.updated') {
    const p = obj.payment; if (!p) return;
    const o = p.order_id && await loadOrder(env, 'square_order_id', p.order_id) || p.reference_id && await loadOrder(env, 'code', p.reference_id);
    if (!o) return;
    if (p.status === 'COMPLETED') { if (await markPaid(env, o, p, 'square')) await afterPaid(env, request, o.id); }
    else if ((p.status === 'FAILED' || p.status === 'CANCELED') && o.status === 'pending_payment') {
      await env.DB.prepare("UPDATE orders SET status = 'payment_failed', payment_status = ?, updated_at = ? WHERE id = ?").bind(p.status, nowIso(), o.id).run();
      await event(env, o.id, 'square', 'payment_' + p.status.toLowerCase(), p.id);
    }
  } else if (evt.type === 'refund.updated' || evt.type === 'refund.created') {
    const r = obj.refund; if (!r) return;
    const o = await loadOrder(env, 'square_payment_id', r.payment_id); if (!o) return;
    await event(env, o.id, 'square', 'refund_' + String(r.status).toLowerCase(), `${money(r.amount_money?.amount)} (${r.id})`);
    if (r.status === 'FAILED' || r.status === 'REJECTED') await raiseAlert(env, 'refund_failed', `Square refund ${r.id} for order ${o.code} ${r.status}.`, o.id);
  } else if (evt.type === 'inventory.count.updated') {
    const c = await sq.connection(env);
    for (const ct of obj.inventory_counts || []) {
      if (ct.state !== 'IN_STOCK' || (c?.locationId && ct.location_id !== c.locationId)) continue;
      const q = Math.floor(Number(ct.quantity));
      const v = await env.DB.prepare('SELECT v.id, v.stock, p.name FROM variations v JOIN products p ON p.id = v.product_id WHERE v.square_variation_id = ?').bind(ct.catalog_object_id).first();
      if (!v) continue;
      await env.DB.prepare('UPDATE variations SET stock = ? WHERE id = ?').bind(q, v.id).run();
      if (q < 0) await raiseAlert(env, 'oversold', `${v.name}: Square shows ${q} in stock (oversold). Check recent website orders for this item.`);
    }
  } else if (evt.type === 'catalog.version.updated') {
    await pullLinkedCatalog(env);
  }
}

async function pullLinkedCatalog(env) {
  const linked = (await env.DB.prepare('SELECT id, square_item_id FROM products WHERE square_item_id IS NOT NULL').all()).results;
  if (!linked.length) return 0;
  const items = await sq.listCatalog(env, 'ITEM');
  const byId = Object.fromEntries(items.map((i) => [i.id, i]));
  const now = nowIso(); const stmts = [];
  for (const p of linked) {
    const it = byId[p.square_item_id]; if (!it || it.is_deleted) continue;
    stmts.push(env.DB.prepare('UPDATE products SET name = ?, description = ?, updated_at = ? WHERE id = ?').bind(it.item_data?.name || 'Item', it.item_data?.description || '', now, p.id));
    for (const v of it.item_data?.variations || []) {
      const amt = v.item_variation_data?.price_money?.amount;
      if (amt != null) stmts.push(env.DB.prepare('UPDATE variations SET price_cents = ?, name = ?, sku = ? WHERE square_variation_id = ?').bind(amt, v.item_variation_data.name || 'Regular', v.item_variation_data.sku || null, v.id));
    }
  }
  if (stmts.length) await env.DB.batch(stmts);
  return linked.length;
}

// ======================================================================
// ADMIN — auth
// ======================================================================
on('GET', '/admin/bootstrap', async ({ env }) => {
  const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM staff').first();
  const m = await env.DB.prepare("SELECT name, pass_hash FROM staff WHERE kind = 'main' AND active = 1").first();
  return json({ needsSetup: !n.n, setupKeyConfigured: !!env.ADMIN_SETUP_KEY,
    main: m ? { name: m.name, first: m.name.split(' ')[0], ready: String(m.pass_hash).startsWith('pbkdf2$') } : null });
});
on('POST', '/admin/setup', async ({ env, request }) => {
  await limitOr429(env, request, 'setup', 5, 900);
  const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM staff').first();
  if (n.n) fail(409, 'The owner account already exists. Please log in.');
  const b = await readJson(request);
  if (!env.ADMIN_SETUP_KEY || !timingSafeEqual(String(b.setupKey || ''), env.ADMIN_SETUP_KEY)) fail(403, 'Setup key is not correct.');
  const email = str(b.email, 120).toLowerCase(), name = str(b.name, 60);
  if (!isEmail(email) || name.length < 2) fail(400, 'Enter a name and valid email.');
  const pp = passwordProblem(b.password); if (pp) fail(400, pp);
  const r = await env.DB.prepare("INSERT INTO staff (email, name, role, pass_hash, created_at) VALUES (?, ?, 'owner', ?, ?) RETURNING id").bind(email, name, await hashPassword(b.password), nowIso()).first();
  if (!(await getSettings(env)).store_email) await setSetting(env, 'store_email', email);
  await activity(env, { id: r.id, email }, 'Created the owner account', null, request);
  return json({ ok: true }, 200, { 'Set-Cookie': await createSession(env, r.id, request) });
});
on('POST', '/admin/login', async ({ env, request }) => {
  await limitOr429(env, request, 'login', 8, 600);
  const b = await readJson(request);
  let email = str(b.email, 120).toLowerCase();
  if (b.main === true) { const m = await env.DB.prepare("SELECT email FROM staff WHERE kind = 'main' AND active = 1").first(); email = m ? m.email : '(none)'; }
  await limitOr429(env, { headers: new Headers({ 'cf-connecting-ip': 'acct:' + email }) }, 'login-acct', 10, 900);
  const st = await env.DB.prepare('SELECT * FROM staff WHERE email = ? AND active = 1').bind(email).first();
  const ok = st ? await verifyPassword(String(b.password || ''), st.pass_hash) : (await hashPassword('x'), false);
  if (!ok) { await log(env, 'warn', 'Failed admin login', { email }); if (st) await activity(env, st, 'Failed login attempt (wrong password)', null, request); fail(401, b.main === true ? 'That password is not correct.' : 'Email or password is not correct.'); }
  await activity(env, st, 'Logged in', null, request);
  return json({ ok: true, staff: { name: st.name, email: st.email, role: st.role } }, 200, { 'Set-Cookie': await createSession(env, st.id, request) });
});
on('POST', '/admin/logout', async ({ env, request }) => { const who = await destroySession(env, request); if (who) await activity(env, who, 'Logged out', null, request); return json({ ok: true }, 200, { 'Set-Cookie': clearCookie() }); });
on('GET', '/admin/me', async ({ env, request }) => {
  const st = await requireStaff(env, request);
  const headers = longSession(st.kind) ? { 'Set-Cookie': await renewLongSession(env, request) } : {};
  return json({ staff: st, permLabels: PERMS }, 200, headers);
});
// ---- Natan's account: a one-time private link sets (or resets) his password ----
on('POST', '/admin/main-setup-link', async ({ env, request }) => {
  const me = await requireStaff(env, request, 'developer');
  const m = await env.DB.prepare("SELECT id FROM staff WHERE kind = 'main'").first(); if (!m) fail(404, "Natan's account is missing.");
  const t = makeToken(24), days = 7;
  await env.DB.batch([
    env.DB.prepare('UPDATE main_setup SET used_at = ? WHERE used_at IS NULL').bind(nowIso()),
    env.DB.prepare('INSERT INTO main_setup (token_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, ?)').bind(await sha256Hex(t), me.id, nowIso(), new Date(Date.now() + days * 864e5).toISOString()),
  ]);
  return json({ link: `${siteUrl(request, env)}/admin/#/welcome?t=${t}`, expires_days: days });
});
async function mainSetupRow(env, t) {
  if (!t || String(t).length < 16) return null;
  return env.DB.prepare('SELECT * FROM main_setup WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?').bind(await sha256Hex(String(t)), nowIso()).first();
}
on('GET', '/admin/main-setup', async ({ env, request, url }) => {
  await limitOr429(env, request, 'mainsetup-check', 30, 600);
  const row = await mainSetupRow(env, url.searchParams.get('t'));
  const m = await env.DB.prepare("SELECT name, pass_hash FROM staff WHERE kind = 'main'").first();
  if (!row || !m) return json({ ok: false });
  return json({ ok: true, name: m.name, first: m.name.split(' ')[0], reset: String(m.pass_hash).startsWith('pbkdf2$') });
});
on('POST', '/admin/main-setup', async ({ env, request }) => {
  await limitOr429(env, request, 'mainsetup', 10, 900);
  const b = await readJson(request);
  const row = await mainSetupRow(env, b.token); if (!row) fail(400, 'This link has expired or was already used. Ask Israel for a new one.');
  const pp = passwordProblem(b.password); if (pp) fail(400, pp);
  const m = await env.DB.prepare("SELECT id, email FROM staff WHERE kind = 'main'").first();
  await env.DB.batch([
    env.DB.prepare('UPDATE staff SET pass_hash = ?, active = 1 WHERE id = ?').bind(await hashPassword(b.password), m.id),
    env.DB.prepare('DELETE FROM sessions WHERE staff_id = ?').bind(m.id),
    env.DB.prepare('UPDATE main_setup SET used_at = ? WHERE id = ?').bind(nowIso(), row.id),
  ]);
  await activity(env, m, 'Set his password', null, request);
  return json({ ok: true }, 200, { 'Set-Cookie': await createSession(env, m.id, request) });
});
on('POST', '/admin/guide-done', async ({ env, request }) => {
  const me = await requireStaff(env, request);
  await env.DB.prepare('UPDATE staff SET guide_done = 1 WHERE id = ?').bind(me.id).run();
  return json({ ok: true });
});
on('POST', '/admin/password', async ({ env, request }) => {
  const me = await requireStaff(env, request); const b = await readJson(request);
  const st = await env.DB.prepare('SELECT pass_hash FROM staff WHERE id = ?').bind(me.id).first();
  if (!(await verifyPassword(String(b.current || ''), st.pass_hash))) fail(400, 'Current password is not correct.');
  const pp = passwordProblem(b.password); if (pp) fail(400, pp);
  await env.DB.batch([env.DB.prepare('UPDATE staff SET pass_hash = ? WHERE id = ?').bind(await hashPassword(b.password), me.id), env.DB.prepare('DELETE FROM sessions WHERE staff_id = ?').bind(me.id)]);
  return json({ ok: true }, 200, { 'Set-Cookie': await createSession(env, me.id, request) });
});

// ---------- staff (owner) ----------
on('GET', '/admin/staff', async ({ env, request }) => {
  const me = await requireStaff(env, request, 'staff');
  const rows = (await env.DB.prepare(`SELECT s.id, s.email, s.name, s.role, s.perms, s.active, s.created_at, s.last_login, s.kind, (s.pass_hash LIKE 'pbkdf2$%') AS has_password,
      (SELECT MAX(last_seen) FROM sessions se WHERE se.staff_id = s.id AND se.expires_at > ?) AS last_seen,
      (SELECT action || ' · ' || at FROM staff_activity a WHERE a.staff_id = s.id ORDER BY a.id DESC LIMIT 1) AS last_action
    FROM staff s ORDER BY s.id`).bind(nowIso()).all()).results;
  const online = Date.now() - 5 * 60e3;
  return json({ permLabels: PERMS, staff: rows.map((r) => ({ ...r, last_action: me.kind === 'developer' ? r.last_action : null, perms: permsOf(r), online: !!(r.last_seen && Date.parse(r.last_seen) > online) })) });
});
on('POST', '/admin/staff', async ({ env, request }) => {
  await requireStaff(env, request, 'staff'); const b = await readJson(request);
  const email = str(b.email, 120).toLowerCase(), name = str(b.name, 60), role = b.role === 'owner' ? 'owner' : 'employee';
  if (!isEmail(email) || name.length < 2) fail(400, 'Enter a name and valid email.');
  if (role === 'owner' && request.__staff.role !== 'owner') fail(403, 'Only an owner can add an owner.');
  if (cleanPerms(b.perms).some((p) => OWNER_ONLY_PERMS.includes(p)) && request.__staff.role !== 'owner') fail(403, 'Only an owner can give staff-management or AI assistant access.');
  const pp = passwordProblem(b.password); if (pp) fail(400, pp);
  try { await env.DB.prepare('INSERT INTO staff (email, name, role, perms, pass_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(email, name, role, JSON.stringify(cleanPerms(b.perms || ['orders', 'products', 'stock'])), await hashPassword(b.password), nowIso()).run(); }
  catch (e) { if (String(e).includes('UNIQUE')) fail(409, 'That email already has an account.'); throw e; }
  return json({ ok: true });
});
on('PUT', '/admin/staff/:id', async ({ env, request, params }) => {
  const me = await requireStaff(env, request, 'staff'); const b = await readJson(request); const id = int(params.id, 1);
  if (id === me.id && (b.active === false || b.role === 'employee' || Array.isArray(b.perms))) fail(400, 'You cannot change your own access.');
  const target = await env.DB.prepare('SELECT role, kind FROM staff WHERE id = ?').bind(id).first(); if (!target) fail(404, 'Staff member not found');
  if (target.kind === 'main' && me.kind !== 'developer') fail(403, "Natan's account can't be changed here.");
  if (target.kind === 'main' && b.password) fail(400, "Natan sets his own password from his setup link. Use \"Natan's setup link\" on the Staff page.");
  if (me.role !== 'owner' && (target.role === 'owner' || b.role || (Array.isArray(b.perms) && b.perms.some((p) => OWNER_ONLY_PERMS.includes(p))))) fail(403, 'Only an owner can change owners, roles, staff permission or AI assistant access.');
  const sets = [], vals = [];
  if (b.role) { sets.push('role = ?'); vals.push(b.role === 'owner' ? 'owner' : 'employee'); }
  if (Array.isArray(b.perms)) { sets.push('perms = ?'); vals.push(JSON.stringify(cleanPerms(b.perms))); }
  if (typeof b.active === 'boolean') { sets.push('active = ?'); vals.push(b.active ? 1 : 0); }
  if (b.password) { const pp = passwordProblem(b.password); if (pp) fail(400, pp); sets.push('pass_hash = ?'); vals.push(await hashPassword(b.password)); }
  if (!sets.length) fail(400, 'Nothing to change.');
  await env.DB.batch([env.DB.prepare(`UPDATE staff SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, id), env.DB.prepare('DELETE FROM sessions WHERE staff_id = ?').bind(id)]);
  return json({ ok: true });
});


// ---------- invite links (owner/staff permission) ----------
on('POST', '/admin/invites', async ({ env, request }) => {
  const me = await requireStaff(env, request, 'staff'); const b = await readJson(request);
  const full = !!b.full;
  if (full && me.role !== 'owner') fail(403, 'Only an owner can invite someone with full access.');
  const perms = full ? Object.keys(PERMS) : cleanPerms(b.perms);
  if (!perms.length) fail(400, 'Pick at least one permission.');
  if (!full && perms.some((p) => OWNER_ONLY_PERMS.includes(p)) && me.role !== 'owner') fail(403, 'Only an owner can give staff-management or AI assistant access.');
  const days = int(b.days, 1, 30) || 7, tok = makeToken(24), now = nowIso();
  const email = str(b.email, 120).toLowerCase(); if (email && !isEmail(email)) fail(400, 'That email is not valid.');
  await env.DB.prepare('INSERT INTO invites (token_hash, name, email, role, perms, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(await sha256Hex(tok), str(b.name, 60) || null, email || null, full ? 'owner' : 'employee', JSON.stringify(perms), me.id, now, new Date(Date.now() + days * 864e5).toISOString()).run();
  return json({ link: `${siteUrl(request, env)}/admin/#/join?t=${tok}`, expires_days: days });
});
on('GET', '/admin/invites', async ({ env, request }) => {
  await requireStaff(env, request, 'staff');
  const rows = (await env.DB.prepare(`SELECT i.id, i.name, i.email, i.role, i.perms, i.created_at, i.expires_at, i.used_at, i.revoked, s.name AS used_by_name, c.name AS created_by_name
    FROM invites i LEFT JOIN staff s ON s.id = i.used_by LEFT JOIN staff c ON c.id = i.created_by ORDER BY i.id DESC LIMIT 50`).all()).results;
  return json({ invites: rows.map((r) => ({ ...r, perms: JSON.parse(r.perms), state: r.revoked ? 'canceled' : r.used_at ? 'used' : r.expires_at < nowIso() ? 'expired' : 'open' })) });
});
on('DELETE', '/admin/invites/:id', async ({ env, request, params }) => {
  await requireStaff(env, request, 'staff');
  await env.DB.prepare('UPDATE invites SET revoked = 1 WHERE id = ? AND used_at IS NULL').bind(int(params.id, 1)).run();
  return json({ ok: true });
});
async function openInvite(env, tok) {
  const i = await env.DB.prepare('SELECT * FROM invites WHERE token_hash = ?').bind(await sha256Hex(String(tok || ''))).first();
  if (!i || i.revoked) fail(404, 'This invite link is not valid. Ask the owner for a new one.');
  if (i.used_at) fail(409, 'This invite link was already used. Log in instead.');
  if (i.expires_at < nowIso()) fail(410, 'This invite link expired. Ask the owner for a new one.');
  return i;
}
on('GET', '/admin/join/:token', async ({ env, request, params }) => {
  await limitOr429(env, request, 'join', 30, 600);
  const i = await openInvite(env, params.token);
  const perms = JSON.parse(i.perms);
  return json({ name: i.name, email: i.email, full: i.role === 'owner', perms: perms.map((p) => PERMS[p]) });
});
on('POST', '/admin/join/:token', async ({ env, request, params }) => {
  await limitOr429(env, request, 'join', 10, 600);
  const i = await openInvite(env, params.token); const b = await readJson(request);
  const email = str(b.email || i.email, 120).toLowerCase(), name = str(b.name || i.name, 60);
  if (!isEmail(email) || name.length < 2) fail(400, 'Enter your name and a valid email.');
  if (i.email && email !== i.email) fail(400, `This invite is for ${i.email}.`);
  const pp = passwordProblem(b.password); if (pp) fail(400, pp);
  if (await env.DB.prepare('SELECT id FROM staff WHERE email = ?').bind(email).first()) fail(409, 'That email already has an account. Log in instead.');
  const st = await env.DB.prepare('INSERT INTO staff (email, name, role, perms, pass_hash, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id')
    .bind(email, name, i.role, i.perms, await hashPassword(b.password), nowIso()).first();
  const used = await env.DB.prepare('UPDATE invites SET used_at = ?, used_by = ? WHERE id = ? AND used_at IS NULL').bind(nowIso(), st.id, i.id).run();
  if (!used.meta.changes) { await env.DB.prepare('DELETE FROM staff WHERE id = ?').bind(st.id).run(); fail(409, 'This invite link was already used.'); }
  await activity(env, { id: st.id, email }, 'Joined with an invite link', null, request);
  return json({ ok: true }, 200, { 'Set-Cookie': await createSession(env, st.id, request) });
});
on('GET', '/admin/activity', async ({ env, request, url }) => {
  await requireStaff(env, request, 'developer'); // logs are developer-only
  const qs = (k) => (url.searchParams.get(k) ? int(url.searchParams.get(k), 1) : null);
  const sid = qs('staff'), before = qs('before');
  const w = [], v = [];
  if (sid) { w.push('a.staff_id = ?'); v.push(sid); }
  if (before) { w.push('a.id < ?'); v.push(before); }
  const rows = (await env.DB.prepare(`SELECT a.id, a.staff_id, a.email, a.action, a.detail, a.path, a.ip, a.at, s.name FROM staff_activity a LEFT JOIN staff s ON s.id = a.staff_id
    ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY a.id DESC LIMIT 101`).bind(...v).all()).results;
  return json({ activity: rows.slice(0, 100), more: rows.length > 100 });
});

// ======================================================================
// ADMIN — dashboard
// Pay-at-pickup order not paid yet: nothing to refund, the item is simply taken off what they owe.
async function removeUnpaidItems(env, o, reason, actor, itemIds) {
  const ids = (itemIds || []).length ? itemIds : o.items.filter((i) => !['refunded', 'canceled'].includes(i.status)).map((i) => i.id);
  const drop = o.items.filter((i) => ids.includes(i.id)), cut = drop.reduce((t, i) => t + i.unit_cents * i.qty, 0), now = nowIso();
  const stmts = drop.map((i) => env.DB.prepare("UPDATE order_items SET status = 'canceled' WHERE id = ?").bind(i.id));
  stmts.push(env.DB.prepare('UPDATE orders SET subtotal_cents = subtotal_cents - ?, total_cents = total_cents - ?, updated_at = ? WHERE id = ?').bind(cut, cut, now, o.id));
  stmts.push(env.DB.prepare('INSERT INTO order_events (order_id, actor, action, detail, at) VALUES (?, ?, ?, ?, ?)').bind(o.id, actor, 'item_removed', `${drop.map((i) => i.name).join(', ')} removed — ${reason}. Customer had not paid, nothing to refund.`, now));
  await env.DB.batch(stmts);
  const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM order_items WHERE order_id = ? AND status NOT IN ('refunded','canceled')").bind(o.id).first();
  if (!left.n) await env.DB.prepare("UPDATE orders SET status = 'canceled', updated_at = ? WHERE id = ?").bind(now, o.id).run();
  else if (o.status === 'awaiting_approval') {
    const pend = await env.DB.prepare("SELECT COUNT(*) AS n FROM order_items WHERE order_id = ? AND status IN ('awaiting_approval','unavailable')").bind(o.id).first();
    if (!pend.n) await env.DB.prepare("UPDATE orders SET status = 'processing', updated_at = ? WHERE id = ?").bind(now, o.id).run();
  }
  return { id: 'none', status: 'NOT_CHARGED' };
}

// ======================================================================
// ADMIN — contradiction check + AI assistant
// ======================================================================
// Runs another admin API call internally, as the same signed-in person (same permission checks, same activity log).
async function internalCall(ctx, method, path, body) {
  const src = ctx.request;
  const h = new Headers({ 'X-Ageless-Admin': '1', 'X-Ageless-Via': 'assistant', 'Content-Type': 'application/json' });
  for (const k of ['Cookie', 'CF-Connecting-IP', 'User-Agent']) if (src.headers.get(k)) h.set(k, src.headers.get(k));
  const req = new Request(new URL('/api' + path, src.url), { method, headers: h, body: method === 'GET' || method === 'DELETE' ? undefined : JSON.stringify(body || {}) });
  const res = await onRequest({ ...ctx, request: req });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
on('POST', '/admin/check', async ({ env, request }) => {
  const me = await requireStaff(env, request); const b = await readJson(request);
  const kind = b.kind === 'product' ? 'product' : 'settings', data = b.data && typeof b.data === 'object' ? b.data : {};
  const s = await getSettings(env);
  const categories = (await env.DB.prepare('SELECT id, name FROM categories ORDER BY sort').all()).results;
  const ctx = { settings: s, categories, squareConnected: await sq.isConnected(env) };
  if (kind === 'product') {
    const pid = int(b.productId, 1);
    ctx.hasPhoto = pid ? !!(await env.DB.prepare('SELECT id FROM product_images WHERE product_id = ? LIMIT 1').bind(pid).first()) : !!b.hasPhoto;
    ctx.salePct = salePercent(s, data.category_id || null); ctx.saleApplies = !!ctx.salePct;
  }
  const issues = ruleCheck(kind, data, ctx);
  let ai = null;
  if (me.perms.includes('ai') && aiConfigured(env)) {
    const slim = kind === 'settings' ? { squareConnected: ctx.squareConnected, current: Object.fromEntries(Object.entries(s).filter(([k]) => !k.startsWith('sq_'))), categories } : { categories, saleRunning: ctx.salePct || 0 };
    ai = await aiReview(env, kind, data, slim, issues);
    if (ai) issues.push(...ai.issues);
  }
  return json({ issues, ai: !!ai, aiNote: ai?.note || null });
});
on('GET', '/admin/ai/status', async ({ env, request }) => {
  const me = await requireStaff(env, request);
  return json({ configured: aiConfigured(env), allowed: me.perms.includes('ai'), model: env.GROQ_MODEL || 'openai/gpt-oss-120b' });
});
on('POST', '/admin/ai/chat', async (ctx) => {
  const { env, request } = ctx;
  const me = await requireStaff(env, request, 'ai'); const b = await readJson(request);
  await limitOr429(env, request, 'ai:' + me.id, 40, 600);
  const history = (Array.isArray(b.messages) ? b.messages : []).filter((m) => m && typeof m.content === 'string').slice(-16);
  if (!history.length) fail(400, 'Ask something.');
  try { return json(await aiChat(env, me, history, (method, path, body) => internalCall(ctx, method, path, body))); }
  catch (e) { await log(env, 'warn', 'AI chat failed', { e: String(e) }); fail(502, 'The assistant is busy right now. Please try again in a minute.'); }
});
on('POST', '/admin/ai/apply', async (ctx) => {
  const { env, request } = ctx;
  await requireStaff(env, request, 'ai'); const b = await readJson(request);
  const actions = (Array.isArray(b.actions) ? b.actions : []).slice(0, 20);
  if (!actions.length) fail(400, 'Nothing to apply.');
  const results = [];
  for (const a0 of actions) {
    const a = { method: String(a0.method || '').toUpperCase(), path: a0.path, body: a0.body };
    if (!allowedPath(a.method, a.path) || a.method === 'GET') { results.push({ ok: false, error: 'Not allowed through the assistant.' }); continue; }
    if (riskOf(a) && !b.sure) { results.push({ ok: false, error: 'This is a risky change and needs "Yes, I\'m sure".' }); continue; }
    const r = await internalCall(ctx, a.method, a.path, a.body);
    results.push(r.status < 400 ? { ok: true } : { ok: false, error: r.data?.error || `Error ${r.status}` });
    if (r.status >= 400) break; // stop on first failure so later steps don't run on a half-done change
  }
  return json({ results });
});

// ======================================================================
on('GET', '/admin/dashboard', async ({ env, request }) => {
  await requireStaff(env, request);
  await cleanupAll(env, request);
  const PAID = "('paid','processing','awaiting_approval','ready_for_pickup','shipped','completed','refunded')";
  const day = new Date(); day.setHours(0, 0, 0, 0);
  const since = (d) => new Date(Date.now() - d * 864e5).toISOString();
  const rev = async (from) => (await env.DB.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(total_cents - refunded_cents), 0) AS cents FROM orders WHERE status IN ${PAID} AND paid_at >= ?`).bind(from).first());
  const [today, week, month, all] = await Promise.all([rev(day.toISOString()), rev(since(7)), rev(since(30)), rev('0')]);
  const byStatus = (await env.DB.prepare('SELECT status, COUNT(*) AS n FROM orders GROUP BY status').all()).results;
  const lowStock = (await env.DB.prepare(`SELECT p.id, p.name, v.name AS vname, v.stock FROM variations v JOIN products p ON p.id = v.product_id WHERE p.status = 'active' AND v.stock IS NOT NULL AND v.stock <= 2 ORDER BY v.stock LIMIT 20`).all()).results;
  const noQty = await env.DB.prepare("SELECT COUNT(DISTINCT p.id) AS n FROM variations v JOIN products p ON p.id = v.product_id WHERE p.status = 'active' AND v.stock IS NULL").first();
  const alerts = (await env.DB.prepare('SELECT * FROM alerts WHERE resolved = 0 ORDER BY id DESC LIMIT 20').all()).results;
  const recent = (await env.DB.prepare(`SELECT id, code, name, fulfillment, status, total_cents, created_at FROM orders WHERE status NOT IN ('expired') ORDER BY id DESC LIMIT 8`).all()).results;
  const c = await sq.connection(env);
  const unsent = await env.DB.prepare("SELECT COUNT(*) AS n FROM outbox WHERE status != 'sent'").first();
  const me = request.__staff;
  const tops = await topSellers(env, 5);
  let top = [];
  if (tops.length) {
    const ids = tops.map((t) => t.id), ph = ids.map(() => '?').join(',');
    const names = Object.fromEntries((await env.DB.prepare(`SELECT id, name, slug FROM products WHERE id IN (${ph})`).bind(...ids).all()).results.map((r) => [r.id, r]));
    const pics = {}; (await env.DB.prepare(`SELECT id, product_id, url FROM product_images WHERE product_id IN (${ph}) ORDER BY sort, id`).bind(...ids).all()).results.forEach((r) => { if (!pics[r.product_id]) pics[r.product_id] = imgUrl(r); });
    top = tops.map((t) => ({ id: t.id, name: names[t.id]?.name || '', image: pics[t.id] || null, units: t.units, cents: me.perms.includes('sales') ? t.cents : null, recent: !!t.recent }));
  }
  const S0 = await getSettings(env);
  return json({ revenue: me.perms.includes('sales') ? { today, week, month, all } : null, top, topPublic: S0.bestsellers_enabled !== '0', byStatus, lowStock, noQuantity: noQty.n, alerts, recent,
    square: { appConfigured: sq.appConfigured(env), connected: await sq.isConnected(env), env: sq.squareEnv(env), location: c?.locationName || null },
    email: { configured: !!(env.RESEND_API_KEY && env.EMAIL_FROM), unsent: unsent.n } });
});
on('POST', '/admin/alerts/:id/resolve', async ({ env, request, params }) => {
  await requireStaff(env, request);
  await env.DB.prepare('UPDATE alerts SET resolved = 1 WHERE id = ?').bind(int(params.id, 1)).run();
  return json({ ok: true });
});

// ======================================================================
// ADMIN — orders
// ======================================================================
on('GET', '/admin/orders', async ({ env, request, url }) => {
  await requireStaff(env, request, 'orders');
  const w = ["status != 'expired'"], v = [];
  const st = str(url.searchParams.get('status'), 30); if (st && st !== 'all') { if (st === 'open') w.push("status IN ('paid','processing','awaiting_approval','ready_for_pickup')"); else { w.push('status = ?'); v.push(st); } }
  const f = url.searchParams.get('fulfillment'); if (f === 'pickup' || f === 'shipping') { w.push('fulfillment = ?'); v.push(f); }
  const q = str(url.searchParams.get('q'), 80); if (q) { w.push('(code LIKE ? OR name LIKE ? OR email LIKE ? OR phone LIKE ?)'); v.push(...Array(4).fill('%' + q + '%')); }
  const from = str(url.searchParams.get('from'), 10), to = str(url.searchParams.get('to'), 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(from)) { w.push('created_at >= ?'); v.push(from); }
  if (/^\d{4}-\d{2}-\d{2}$/.test(to)) { w.push('created_at < ?'); v.push(new Date(Date.parse(to) + 864e5).toISOString()); }
  const page = int(url.searchParams.get('page'), 1, 1000) || 1;
  const rows = (await env.DB.prepare(`SELECT o.id, o.code, o.status, o.fulfillment, o.name, o.email, o.phone, o.ship_street, o.ship_street2, o.ship_city, o.ship_state, o.ship_zip, o.total_cents, o.refunded_cents, o.created_at, o.paid_at, o.payment_method, o.eta_date,
      o.tracking_number, o.tracking_status, o.label_status, o.reserve_expires_at,
      (SELECT SUM(qty) FROM order_items WHERE order_id = o.id) AS item_count,
      (SELECT image_url FROM order_items WHERE order_id = o.id ORDER BY id LIMIT 1) AS image_url
    FROM orders o WHERE ${w.join(' AND ')} ORDER BY o.id DESC LIMIT 51 OFFSET ?`).bind(...v, (page - 1) * 50).all()).results;
  const list = rows.slice(0, 50);
  // every item of every order on this page, so the list can show them stacked with photos
  if (list.length) {
    const ids = list.map((o) => o.id);
    const its = (await env.DB.prepare(`SELECT order_id, name, variation_name, image_url, qty, unit_cents, status FROM order_items WHERE order_id IN (${ids.map(() => '?').join(',')}) ORDER BY id`).bind(...ids).all()).results;
    const by = {}; its.forEach((i) => { (by[i.order_id] = by[i.order_id] || []).push(i); });
    list.forEach((o) => { o.items = by[o.id] || []; });
  }
  return json({ orders: list, more: rows.length > 50 });
});
on('GET', '/admin/orders/:id', async ({ env, request, params }) => {
  await requireStaff(env, request, 'orders');
  const o = await loadOrder(env, 'id', int(params.id, 1)); if (!o) fail(404, 'Order not found');
  delete o.access_hash;
  o.events = (await env.DB.prepare('SELECT actor, action, detail, at FROM order_events WHERE order_id = ? ORDER BY id DESC').bind(o.id).all()).results;
  o.substitutions = (await env.DB.prepare('SELECT id, order_item_id, new_name, new_image_url, unit_cents, status, created_at, responded_at FROM substitutions WHERE order_id = ? ORDER BY id DESC').bind(o.id).all()).results;
  o.emails = (await env.DB.prepare('SELECT id, to_email, subject, status, created_at FROM outbox WHERE order_id = ? ORDER BY id DESC').bind(o.id).all()).results;
  const S = await getSettings(env);
  o.delivery_days = Number(S.delivery_days) || 4;
  if (o.fulfillment === 'shipping') {
    const est = await estimateDays(env, S, o.ship_state, o.ship_zip);
    const sugg = addBusinessDays(new Date(o.paid_at || o.created_at), est.days), soonest = addBusinessDays(storeToday(), 1);
    o.suggested = { days: est.days, date: sugg < soonest ? soonest : sugg, source: est.source, samples: est.samples };
  }
  return json({ order: o });
});
// Move an order to its next status. The admin and BDT share these rules, the order log line and the customer emails.
async function changeOrderStatus(env, request, o, b, actor) {
  const to = str(b.status, 30);
  if (to === 'canceled') fail(400, 'Use Cancel & refund to cancel a paid order.');
  assertTransition(o.status, to);
  if (to === 'ready_for_pickup' && o.fulfillment !== 'pickup') fail(400, 'Only pickup orders can be marked ready for pickup.');
  if (to === 'shipped' && o.fulfillment !== 'shipping') fail(400, 'Only shipping orders can be marked shipped.');
  if (to === 'completed' && o.payment_method === 'store' && !o.paid_at) fail(400, 'This order is not paid yet. Use "Paid & picked up" when the customer pays at the counter.');
  if (o.items.some((i) => i.status === 'awaiting_approval' || i.status === 'unavailable') && ['ready_for_pickup', 'shipped', 'completed'].includes(to)) fail(400, 'Resolve the unavailable item first (substitute or refund).');
  const site0 = siteUrl(request, env);
  // "Sent": the store gives the customer an estimated delivery period (from – to).
  const eta = to === 'shipped' ? (b.eta_date ? etaDate(b.eta_date) : o.eta_date) : null, etaNote = to === 'shipped' ? (str(b.eta_note, 200) || null) : null;
  const etaFrom = to === 'shipped' && b.eta_from ? etaDate(b.eta_from) : null;
  if (etaFrom && eta && etaFrom > eta) fail(400, 'The first delivery day must be before the last one.');
  if (to === 'shipped' && !eta) fail(400, 'Give the customer a delivery estimate first.');
  await env.DB.prepare('UPDATE orders SET status = ?, eta_date = COALESCE(?, eta_date), eta_note = COALESCE(?, eta_note), updated_at = ? WHERE id = ?').bind(to, eta, etaNote, nowIso(), o.id).run();
  await event(env, o.id, actor, 'status', `${o.status} → ${to}${eta ? ' · arriving ' + (etaFrom ? etaFrom + ' to ' : '') + eta : ''}`);
  const now2 = nowIso();
  if (to === 'processing') await env.DB.prepare('UPDATE orders SET packaged_at = COALESCE(packaged_at, ?) WHERE id = ?').bind(now2, o.id).run();
  if (to === 'shipped') await env.DB.prepare('UPDATE orders SET shipped_at = COALESCE(shipped_at, ?) WHERE id = ?').bind(now2, o.id).run();
  if (to === 'completed' && o.fulfillment === 'shipping') await env.DB.prepare('UPDATE orders SET delivered_at = COALESCE(delivered_at, ?) WHERE id = ?').bind(now2, o.id).run();
  if (to === 'shipped') await env.DB.prepare('UPDATE orders SET eta_from = ? WHERE id = ?').bind(etaFrom, o.id).run();
  const fresh = await loadOrder(env, 'id', o.id), site = site0;
  if (to === 'processing' && o.fulfillment === 'shipping') await notify(env, 'packing', fresh, fresh.items, { link: await customerLink(env, site, o.code) });
  if (to === 'ready_for_pickup') await notify(env, 'ready_for_pickup', fresh, fresh.items, { link: await customerLink(env, site, o.code) });
  if (to === 'shipped') {
    await env.DB.prepare('UPDATE orders SET shipped_email_at = COALESCE(shipped_email_at, ?) WHERE id = ?').bind(now2, o.id).run();
    fresh.eta_from = etaFrom;
    await notify(env, 'shipped', fresh, fresh.items, { link: await customerLink(env, site, o.code) });
  }
  if (to === 'completed' && o.fulfillment === 'shipping') await notify(env, 'delivered', fresh, fresh.items, { link: await customerLink(env, site, o.code) });
  return to;
}
on('POST', '/admin/orders/:id/status', async ({ env, request, params }) => {
  const me = await requireStaff(env, request, 'orders'); const b = await readJson(request);
  const o = await loadOrder(env, 'id', int(params.id, 1)); if (!o) fail(404, 'Order not found');
  await changeOrderStatus(env, request, o, b, me.email);
  return json({ ok: true });
});
// Change the promised delivery day (or tracking) after an order has shipped; emails the customer.
on('POST', '/admin/orders/:id/eta', async ({ env, request, params }) => {
  const me = await requireStaff(env, request, 'orders'); const b = await readJson(request);
  const o = await loadOrder(env, 'id', int(params.id, 1)); if (!o) fail(404, 'Order not found');
  if (o.fulfillment !== 'shipping' || !['paid', 'processing', 'awaiting_approval', 'shipped'].includes(o.status)) fail(400, 'You can set the delivery date only on an open delivery order.');
  const eta = etaDate(b.eta_date), note = str(b.eta_note, 200) || null;
  const from = b.eta_from ? etaDate(b.eta_from) : null;
  if (from && from > eta) fail(400, 'The first delivery day must be before the last one.');
  // Learning: how many business days this estimate is from the order day (pre-fills future orders nearby).
  const days = Math.min(60, businessDaysBetween(o.paid_at || o.created_at, eta));
  await env.DB.prepare('UPDATE orders SET eta_from = ?, eta_date = ?, eta_note = ?, eta_days = ?, eta_set_at = ?, updated_at = ? WHERE id = ?').bind(from, eta, note, days, nowIso(), nowIso(), o.id).run();
  await event(env, o.id, me.email, 'eta', `Delivery ${o.eta_date || '(none)'} → ${from ? from + ' to ' : ''}${eta}`);
  const fresh = await loadOrder(env, 'id', o.id);
  const sent = b.notify === false ? 'skipped' : await notify(env, 'delivery_update', fresh, fresh.items, { link: await customerLink(env, siteUrl(request, env), o.code) });
  return json({ ok: true, email: sent });
});
on('POST', '/admin/orders/:id/items/:iid/remove', async ({ env, request, params }) => {
  const me = await requireStaff(env, request, 'orders');
  const o = await loadOrder(env, 'id', int(params.id, 1)); if (!o) fail(404, 'Order not found');
  if (o.payment_method !== 'store' || o.paid_at) fail(400, 'This order is paid — use Refund instead.');
  const it = o.items.find((i) => i.id === int(params.iid, 1)); if (!it) fail(404, 'Item not found');
  await removeUnpaidItems(env, o, 'Item unavailable', me.email, [it.id]);
  return json({ ok: true });
});
// Pay at pickup: customer paid at the counter (marks paid; optionally completes the order).
on('POST', '/admin/orders/:id/paid-in-store', async ({ env, request, params }) => {
  const me = await requireStaff(env, request, 'orders'); const b = await readJson(request);
  const o = await loadOrder(env, 'id', int(params.id, 1)); if (!o) fail(404, 'Order not found');
  if (o.payment_method !== 'store' || o.paid_at) fail(400, 'This order is already paid.');
  if (!['processing', 'ready_for_pickup', 'awaiting_approval'].includes(o.status)) fail(400, 'This order cannot be marked paid.');
  if (o.items.some((i) => i.status === 'awaiting_approval' || i.status === 'unavailable')) fail(400, 'Resolve the unavailable item first (substitute or remove it).');
  const how = ['cash', 'card', 'other'].includes(b.method) ? b.method : 'other', now = nowIso();
  const done = b.complete !== false;
  await env.DB.prepare(`UPDATE orders SET paid_at = ?, payment_status = ?, status = ?, updated_at = ? WHERE id = ?`).bind(now, 'PAID_IN_STORE_' + how.toUpperCase(), done ? 'completed' : o.status, now, o.id).run();
  await event(env, o.id, me.email, 'paid_in_store', `Paid at the counter (${how}) — ${money(o.total_cents)} incl. sales tax${done ? '; picked up' : ''}`);
  return json({ ok: true });
});
// Pay at pickup: customer never came / doesn't want it. Nothing was charged; items go back on the shelf.
on('POST', '/admin/orders/:id/cancel-unpaid', async ({ env, request, params }) => {
  const me = await requireStaff(env, request, 'orders'); const b = await readJson(request);
  const o = await loadOrder(env, 'id', int(params.id, 1)); if (!o) fail(404, 'Order not found');
  if (o.payment_method !== 'store' || o.paid_at) fail(400, 'Only unpaid pay-at-pickup orders can be canceled this way. Use Cancel & refund for paid orders.');
  if (['canceled', 'completed', 'expired'].includes(o.status)) fail(400, 'This order is already closed.');
  const reason = str(b.reason, 150) || 'Not picked up', now = nowIso();
  const back = o.items.filter((i) => i.variation_id && ['ok', 'substituted'].includes(i.status));
  await env.DB.batch([
    ...back.map((i) => env.DB.prepare('UPDATE variations SET stock = CASE WHEN stock IS NULL THEN NULL ELSE stock + ? END WHERE id = ?').bind(i.qty, i.variation_id)),
    env.DB.prepare('DELETE FROM stock_holds WHERE order_id = ?').bind(o.id),
    env.DB.prepare("UPDATE substitutions SET status = 'withdrawn' WHERE order_id = ? AND status = 'pending'").bind(o.id),
    env.DB.prepare("UPDATE orders SET status = 'canceled', updated_at = ? WHERE id = ?").bind(now, o.id),
    env.DB.prepare('INSERT INTO order_events (order_id, actor, action, detail, at) VALUES (?, ?, ?, ?, ?)').bind(o.id, me.email, 'canceled', `${reason}. Nothing was charged; ${back.length} item(s) put back in stock.`, now),
  ]);
  if (b.notify !== false) await notify(env, 'canceled', o, o.items, { reason });
  return json({ ok: true });
});
on('POST', '/admin/orders/:id/note', async ({ env, request, params }) => {
  const me = await requireStaff(env, request, 'orders'); const b = await readJson(request);
  const id = int(params.id, 1); const n = text(b.note, 1000); if (!n) fail(400, 'Write a note.');
  await event(env, id, me.email, 'note', n); return json({ ok: true });
});
on('POST', '/admin/orders/:id/refund', async ({ env, request, params }) => {
  const me = await requireStaff(env, request, 'refunds'); const b = await readJson(request);
  const o = await loadOrder(env, 'id', int(params.id, 1)); if (!o) fail(404, 'Order not found');
  const remaining = o.total_cents - o.refunded_cents;
  const amount = b.full ? remaining : dollarsToCents(b.amount);
  if (amount == null) fail(400, 'Enter a refund amount.');
  const reason = str(b.reason, 150) || 'Refund';
  await doRefund(env, o, amount, reason, me.email, (b.itemIds || []).map((x) => int(x, 1)).filter(Boolean));
  if (b.restock) {
    for (const it of o.items.filter((i) => (b.itemIds || []).map(Number).includes(i.id) || b.full)) {
      if (!it.variation_id || it.status === 'unavailable') continue;
      await env.DB.prepare('UPDATE variations SET stock = CASE WHEN stock IS NULL THEN NULL ELSE stock + ? END WHERE id = ?').bind(it.qty, it.variation_id).run();
      await pushStock(env, it.variation_id);
    }
  }
  if (b.cancel) {
    await env.DB.prepare("UPDATE orders SET status = 'canceled', updated_at = ? WHERE id = ?").bind(nowIso(), o.id).run();
    await event(env, o.id, me.email, 'canceled', reason);
    await notify(env, 'canceled', o, o.items, { reason });
  }
  return json({ ok: true });
});
on('POST', '/admin/orders/:id/items/:iid/unavailable', async ({ env, request, params }) => {
  const me = await requireStaff(env, request, 'orders');
  const o = await loadOrder(env, 'id', int(params.id, 1)); if (!o) fail(404, 'Order not found');
  const it = o.items.find((i) => i.id === int(params.iid, 1)); if (!it) fail(404, 'Item not found');
  if (it.status !== 'ok') fail(400, 'This item is already being handled.');
  await env.DB.batch([
    env.DB.prepare("UPDATE order_items SET status = 'unavailable' WHERE id = ?").bind(it.id),
    env.DB.prepare("UPDATE orders SET status = 'awaiting_approval', updated_at = ? WHERE id = ?").bind(nowIso(), o.id),
  ]);
  await event(env, o.id, me.email, 'item_unavailable', it.name);
  return json({ ok: true });
});
// candidate substitutes: same unit price, in stock
on('GET', '/admin/orders/:id/items/:iid/alternatives', async ({ env, request, params }) => {
  await requireStaff(env, request, 'orders');
  const o = await loadOrder(env, 'id', int(params.id, 1)); if (!o) fail(404, 'Order not found');
  const it = o.items.find((i) => i.id === int(params.iid, 1)); if (!it) fail(404, 'Item not found');
  const rows = (await env.DB.prepare(`SELECT v.id AS variation_id, v.name AS vname, v.price_cents, p.id AS product_id, p.name,
      (SELECT COALESCE(url, '/api/img/' || id) FROM product_images i WHERE i.product_id = p.id ORDER BY sort, id LIMIT 1) AS image_url
    FROM variations v JOIN products p ON p.id = v.product_id WHERE p.status = 'active' AND (v.price_cents = ? OR v.price_cents = ?) AND v.id != ?`).bind(it.unit_cents, it.list_cents || it.unit_cents, it.variation_id || 0).all()).results;
  const av = await availability(env, rows.map((r) => r.variation_id));
  return json({ alternatives: rows.filter((r) => (av[r.variation_id] || 0) >= it.qty).map((r) => ({ ...r, available: av[r.variation_id] })) });
});
on('POST', '/admin/orders/:id/items/:iid/substitute', async ({ env, request, params }) => {
  const me = await requireStaff(env, request, 'orders'); const b = await readJson(request);
  const o = await loadOrder(env, 'id', int(params.id, 1)); if (!o) fail(404, 'Order not found');
  const it = o.items.find((i) => i.id === int(params.iid, 1)); if (!it) fail(404, 'Item not found');
  if (!['unavailable', 'ok'].includes(it.status)) fail(400, 'This item already has an offer or was refunded.');
  const v = await env.DB.prepare(`SELECT v.id, v.price_cents, v.name AS vname, p.id AS pid, p.name, (SELECT COALESCE(url, '/api/img/' || id) FROM product_images i WHERE i.product_id = p.id ORDER BY sort, id LIMIT 1) AS image_url
    FROM variations v JOIN products p ON p.id = v.product_id WHERE v.id = ? AND p.status = 'active'`).bind(int(b.variation_id, 1) || 0).first();
  if (!v) fail(404, 'Replacement not found.');
  if (v.price_cents !== it.unit_cents && v.price_cents !== it.list_cents) fail(400, 'The replacement must be the same price.');
  const held = await placeHolds(env, o.id, [{ variation_id: v.id, qty: it.qty }], 7 * 24 * 60);
  if (held.failed.length) fail(409, 'Not enough of that replacement in stock.');
  const tok = makeToken(24), now = nowIso(), newName = v.name + (v.vname && v.vname !== 'Regular' ? ` (${v.vname})` : '');
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO substitutions (order_id, order_item_id, new_product_id, new_variation_id, new_name, new_image_url, unit_cents, token_hash, message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(o.id, it.id, v.pid, v.id, newName, v.image_url, it.unit_cents, await sha256Hex(tok), text(b.message, 500) || null, now),
    env.DB.prepare("UPDATE order_items SET status = 'awaiting_approval' WHERE id = ?").bind(it.id),
    env.DB.prepare("UPDATE orders SET status = 'awaiting_approval', updated_at = ? WHERE id = ?").bind(now, o.id),
  ]);
  const link = `${siteUrl(request, env)}/substitute.html?t=${encodeURIComponent(tok)}`;
  await event(env, o.id, me.email, 'substitution_offered', `${it.name} → ${newName}`);
  const mail = await notify(env, 'substitution_offer', o, o.items, { original: it.name, offered: newName, unit_cents: it.unit_cents, link, linkText: 'Approve or decline' });
  return json({ ok: true, link, emailStatus: mail });
});
on('POST', '/admin/substitutions/:id/withdraw', async ({ env, request, params }) => {
  const me = await requireStaff(env, request, 'orders');
  const s = await env.DB.prepare("SELECT * FROM substitutions WHERE id = ? AND status = 'pending'").bind(int(params.id, 1)).first(); if (!s) fail(404, 'Offer not found');
  await env.DB.batch([
    env.DB.prepare("UPDATE substitutions SET status = 'withdrawn', responded_at = ? WHERE id = ?").bind(nowIso(), s.id),
    env.DB.prepare("UPDATE order_items SET status = 'unavailable' WHERE id = ?").bind(s.order_item_id),
    env.DB.prepare('DELETE FROM stock_holds WHERE order_id = ? AND variation_id = ?').bind(s.order_id, s.new_variation_id),
  ]);
  await event(env, s.order_id, me.email, 'substitution_withdrawn', s.new_name);
  return json({ ok: true });
});
on('POST', '/admin/orders/:id/resend', async ({ env, request, params }) => {
  await requireStaff(env, request, 'orders'); const b = await readJson(request);
  const o = await loadOrder(env, 'id', int(params.id, 1)); if (!o) fail(404, 'Order not found');
  const kind = ['customer_confirmation', 'packing', 'ready_for_pickup', 'shipped', 'delivery_update'].includes(b.kind) ? b.kind : 'customer_confirmation';
  return json({ status: await notify(env, kind, o, o.items, { link: await customerLink(env, siteUrl(request, env), o.code) }) });
});

// ======================================================================
// ADMIN — catalog
// ======================================================================
async function productFull(env, id) {
  const p = await env.DB.prepare('SELECT * FROM products WHERE id = ?').bind(id).first(); if (!p) return null;
  p.variations = (await env.DB.prepare('SELECT * FROM variations WHERE product_id = ? ORDER BY sort, id').bind(id).all()).results;
  p.images = (await env.DB.prepare('SELECT id, url, sort, square_image_id FROM product_images WHERE product_id = ? ORDER BY sort, id').bind(id).all()).results.map((i) => ({ ...i, src: imgUrl(i) }));
  return p;
}
on('GET', '/admin/products', async ({ env, request }) => {
  await requireStaff(env, request, 'products');
  const prods = (await env.DB.prepare(`SELECT p.*, c.name AS category_name FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.status != 'deleted' ORDER BY p.sort, p.id`).all()).results;
  const vars = (await env.DB.prepare(`SELECT v.* FROM variations v JOIN products p ON p.id = v.product_id WHERE p.status != 'deleted' ORDER BY v.sort, v.id`).all()).results;
  const imgs = (await env.DB.prepare(`SELECT id, product_id, url FROM product_images ORDER BY sort, id`).all()).results;
  const av = await availability(env, vars.map((v) => v.id));
  return json({ products: prods.map((p) => ({ ...p, variations: vars.filter((v) => v.product_id === p.id).map((v) => ({ ...v, available: av[v.id] })),
    image: (imgs.find((i) => i.product_id === p.id) && imgUrl(imgs.find((i) => i.product_id === p.id))) || null })) });
});
on('GET', '/admin/products/:id', async ({ env, request, params }) => {
  await requireStaff(env, request, 'products');
  const p = await productFull(env, int(params.id, 1)); if (!p) fail(404, 'Product not found');
  return json({ product: p });
});

function readProduct(b) {
  const name = str(b.name, 120); if (name.length < 2) fail(400, 'Enter a product name.');
  const vars = Array.isArray(b.variations) && b.variations.length ? b.variations : fail(400, 'Add at least one price.');
  if (vars.length > 30) fail(400, 'Too many variations.');
  return {
    name, description: text(b.description, 3000), category_id: int(b.category_id, 1) || null, featured: b.featured ? 1 : 0,
    status: ['active', 'hidden'].includes(b.status) ? b.status : 'active', sort: int(b.sort, 0, 100000) ?? 0,
    variations: vars.map((v, i) => {
      const price = dollarsToCents(v.price); if (price == null) fail(400, `Enter a valid price for "${v.name || 'Regular'}".`);
      const stock = v.stock === '' || v.stock == null ? null : int(v.stock, 0, 100000);
      if (v.stock !== '' && v.stock != null && stock == null) fail(400, 'Quantity must be a whole number.');
      return { id: int(v.id, 1) || null, name: str(v.name, 60) || 'Regular', sku: str(v.sku, 40) || null, price_cents: price, stock, sort: i };
    }),
  };
}
async function uniqueSlug(env, name, exceptId) {
  const base = slugify(name); let s = base, n = 1;
  while (await env.DB.prepare('SELECT id FROM products WHERE slug = ? AND id != ?').bind(s, exceptId || 0).first()) s = `${base}-${++n}`;
  return s;
}
// Create a product from readProduct() data, then push it to Square (admin and BDT both use this).
async function createProduct(env, d, by) {
  const now = nowIso(), slug = await uniqueSlug(env, d.name);
  const p = await env.DB.prepare(`INSERT INTO products (slug, name, description, category_id, featured, status, sort, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
    .bind(slug, d.name, d.description, d.category_id, d.featured, d.status, d.sort, now, now).first();
  await env.DB.batch(d.variations.map((v) => env.DB.prepare('INSERT INTO variations (product_id, name, sku, price_cents, stock, sort) VALUES (?, ?, ?, ?, ?, ?)').bind(p.id, v.name, v.sku, v.price_cents, v.stock, v.sort)));
  await log(env, 'info', 'Product created', { id: p.id, by });
  const sync = await syncProduct(env, p.id);
  return { id: p.id, slug, sync };
}
on('POST', '/admin/products', async ({ env, request }) => {
  const me = await requireStaff(env, request, 'products'); const d = readProduct(await readJson(request));
  const r = await createProduct(env, d, me.email);
  return json({ id: r.id, sync: r.sync });
});
on('PUT', '/admin/products/:id', async ({ env, request, params }) => {
  const me = await requireStaff(env, request, 'products'); const id = int(params.id, 1); const b = await readJson(request); const d = readProduct(b);
  const cur = await productFull(env, id); if (!cur) fail(404, 'Product not found');
  const now = nowIso(); const stmts = [];
  stmts.push(env.DB.prepare(`UPDATE products SET name = ?, slug = ?, description = ?, category_id = ?, featured = ?, status = ?, sort = ?, price_confirmed = 1, updated_at = ? WHERE id = ?`)
    .bind(d.name, cur.name === d.name ? cur.slug : await uniqueSlug(env, d.name, id), d.description, d.category_id, d.featured, d.status, d.sort, now, id));
  const keep = d.variations.filter((v) => v.id && cur.variations.some((x) => x.id === v.id)).map((v) => v.id);
  const removed = cur.variations.filter((x) => !keep.includes(x.id));
  for (const v of d.variations) {
    if (v.id && keep.includes(v.id)) stmts.push(env.DB.prepare('UPDATE variations SET name = ?, sku = ?, price_cents = ?, stock = ?, sort = ? WHERE id = ? AND product_id = ?').bind(v.name, v.sku, v.price_cents, v.stock, v.sort, v.id, id));
    else stmts.push(env.DB.prepare('INSERT INTO variations (product_id, name, sku, price_cents, stock, sort) VALUES (?, ?, ?, ?, ?, ?)').bind(id, v.name, v.sku, v.price_cents, v.stock, v.sort));
  }
  for (const r of removed) stmts.push(env.DB.prepare('DELETE FROM variations WHERE id = ?').bind(r.id));
  await env.DB.batch(stmts);
  if (await sq.isConnected(env)) for (const r of removed) if (r.square_variation_id) { try { await sq.deleteCatalogObject(env, r.square_variation_id); } catch (e) { /* reported by sync */ } }
  await log(env, 'info', 'Product updated', { id, by: me.email });
  return json({ ok: true, sync: await syncProduct(env, id) });
});
on('DELETE', '/admin/products/:id', async ({ env, request, params }) => {
  const me = await requireStaff(env, request, 'products'); const id = int(params.id, 1);
  const p = await productFull(env, id); if (!p) fail(404, 'Product not found');
  await env.DB.batch([
    env.DB.prepare("UPDATE products SET status = 'deleted', slug = slug || '-deleted-' || id, updated_at = ? WHERE id = ?").bind(nowIso(), id),
    env.DB.prepare('DELETE FROM product_images WHERE product_id = ?').bind(id),
  ]);
  let note = null;
  if (p.square_item_id && await sq.isConnected(env)) { try { await sq.deleteCatalogObject(env, p.square_item_id); } catch (e) { note = 'Removed from the site, but Square said: ' + e.message; } }
  await log(env, 'info', 'Product deleted', { id, by: me.email });
  return json({ ok: true, note });
});

// images: multipart field "photo" (one or more files), already resized in the browser
on('POST', '/admin/products/:id/images', async ({ env, request, params }) => {
  await requireStaff(env, request, 'products'); const id = int(params.id, 1);
  const p = await env.DB.prepare('SELECT id, square_item_id FROM products WHERE id = ?').bind(id).first(); if (!p) fail(404, 'Product not found');
  const fd = await request.formData(); const files = fd.getAll('photo').filter((f) => f && typeof f === 'object');
  if (!files.length) fail(400, 'No photo received.');
  const max = await env.DB.prepare('SELECT COALESCE(MAX(sort), -1) AS m FROM product_images WHERE product_id = ?').bind(id).first();
  const out = []; let sort = max.m;
  for (const f of files.slice(0, 10)) {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(f.type)) fail(400, 'Photos must be JPG, PNG or WebP.');
    if (f.size > 1.8 * 1024 * 1024) fail(413, 'Photo is too large after resizing (max 1.8 MB).');
    const bytes = new Uint8Array(await f.arrayBuffer());
    const r = await env.DB.prepare('INSERT INTO product_images (product_id, data, mime, sort, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id').bind(id, bytes, f.type, ++sort, nowIso()).first();
    out.push(r.id);
    if (p.square_item_id && await sq.isConnected(env)) {
      try { const sid = await sq.uploadImage(env, p.square_item_id, bytes, f.type, 'photo-' + r.id, sort === 0); await env.DB.prepare('UPDATE product_images SET square_image_id = ? WHERE id = ?').bind(sid, r.id).run(); }
      catch (e) { await log(env, 'warn', 'Square image upload failed', { e: e.message }); }
    }
  }
  await env.DB.prepare('UPDATE products SET updated_at = ? WHERE id = ?').bind(nowIso(), id).run();
  return json({ ids: out });
});
on('DELETE', '/admin/images/:id', async ({ env, request, params }) => {
  await requireStaff(env, request, 'products');
  const img = await env.DB.prepare('SELECT * FROM product_images WHERE id = ?').bind(int(params.id, 1)).first(); if (!img) fail(404, 'Photo not found');
  await env.DB.prepare('DELETE FROM product_images WHERE id = ?').bind(img.id).run();
  if (img.square_image_id && await sq.isConnected(env)) { try { await sq.deleteCatalogObject(env, img.square_image_id); } catch { /* ignore */ } }
  return json({ ok: true });
});
on('POST', '/admin/products/:id/images/order', async ({ env, request, params }) => {
  await requireStaff(env, request, 'products'); const b = await readJson(request); const id = int(params.id, 1);
  const ids = (b.ids || []).map((x) => int(x, 1)).filter(Boolean);
  await env.DB.batch(ids.map((imgId, i) => env.DB.prepare('UPDATE product_images SET sort = ? WHERE id = ? AND product_id = ?').bind(i, imgId, id)));
  await env.DB.prepare('UPDATE products SET updated_at = ? WHERE id = ?').bind(nowIso(), id).run();
  return json({ ok: true });
});

// quantities
async function pushStock(env, variationId) {
  const v = await env.DB.prepare('SELECT stock, square_variation_id FROM variations WHERE id = ?').bind(variationId).first();
  if (v?.square_variation_id && v.stock != null && await sq.isConnected(env)) {
    try { await sq.setCount(env, v.square_variation_id, Math.max(0, v.stock)); return null; } catch (e) { return e.message; }
  }
  return null;
}
on('POST', '/admin/stock', async ({ env, request }) => {
  const me = await requireStaff(env, request, 'stock'); const b = await readJson(request);
  const changes = Array.isArray(b.changes) ? b.changes.slice(0, 200) : [];
  const errors = [];
  for (const c of changes) {
    const id = int(c.variation_id, 1); const stock = c.stock === '' || c.stock == null ? null : int(c.stock, 0, 100000);
    if (!id || (c.stock !== '' && c.stock != null && stock == null)) { errors.push(`Invalid quantity for item ${c.variation_id}`); continue; }
    await env.DB.prepare('UPDATE variations SET stock = ? WHERE id = ?').bind(stock, id).run();
    const err = await pushStock(env, id); if (err) errors.push(err);
  }
  await log(env, 'info', 'Stock updated', { n: changes.length, by: me.email });
  return json({ ok: true, squareErrors: errors });
});

// categories
on('GET', '/admin/categories', async ({ env, request }) => {
  await requireStaff(env, request, 'products');
  return json({ categories: (await env.DB.prepare(`SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id AND p.status != 'deleted') AS products FROM categories c ORDER BY sort, name`).all()).results });
});
async function addCategory(env, rawName) {
  const name = str(rawName, 60); if (name.length < 2) fail(400, 'Enter a category name.');
  let slug = slugify(name), n = 1; while (await env.DB.prepare('SELECT id FROM categories WHERE slug = ?').bind(slug).first()) slug = slugify(name) + '-' + (++n);
  const m = await env.DB.prepare('SELECT COALESCE(MAX(sort), 0) AS m FROM categories').first();
  await env.DB.prepare('INSERT INTO categories (name, slug, sort) VALUES (?, ?, ?)').bind(name, slug, m.m + 1).run();
  return { name, slug };
}
on('POST', '/admin/categories', async ({ env, request }) => {
  await requireStaff(env, request, 'products'); const b = await readJson(request);
  await addCategory(env, b.name);
  return json({ ok: true });
});
on('PUT', '/admin/categories/:id', async ({ env, request, params }) => {
  await requireStaff(env, request, 'products'); const b = await readJson(request); const id = int(params.id, 1);
  const name = str(b.name, 60); if (name.length < 2) fail(400, 'Enter a category name.');
  await env.DB.prepare('UPDATE categories SET name = ?, visible = ?, sort = ? WHERE id = ?').bind(name, b.visible ? 1 : 0, int(b.sort, 0, 10000) ?? 0, id).run();
  return json({ ok: true });
});
on('DELETE', '/admin/categories/:id', async ({ env, request, params }) => {
  await requireStaff(env, request, 'products'); const id = int(params.id, 1);
  await env.DB.batch([env.DB.prepare('UPDATE products SET category_id = NULL WHERE category_id = ?').bind(id), env.DB.prepare('DELETE FROM categories WHERE id = ?').bind(id)]);
  return json({ ok: true });
});

// ======================================================================
// ADMIN — settings & Square
// ======================================================================
const EDITABLE = ['shipping_enabled', 'pickup_enabled', 'shipping_mode', 'shipping_flat_cents', 'shipping_free_over_cents', 'shipping_tiers', 'shipping_note', 'pickup_instructions', 'store_email', 'store_phone', 'hold_minutes',
  'pay_in_store_enabled', 'pickup_ready_text', 'shipping_time_text', 'delivery_days', 'pickup_hold_days', 'site_announcement', 'marquee_items', 'store_address', 'store_hours',
  'sale_enabled', 'sale_percent', 'sale_category_id', 'sale_label', 'sale_ends', 'bestsellers_enabled',
  'reserve_hold_hours'];
on('GET', '/admin/settings', async ({ env, request }) => {
  await requireStaff(env, request, 'settings');
  const s = await getSettings(env);
  const cats = (await env.DB.prepare('SELECT id, name FROM categories ORDER BY sort, name').all()).results;
  return json({ settings: Object.fromEntries(EDITABLE.map((k) => [k, s[k] ?? ''])), categories: cats, saleActive: saleInfo(s),
    square: { appConfigured: sq.appConfigured(env), connected: await sq.isConnected(env), env: sq.squareEnv(env), locationId: s.sq_location_id || null, locationName: s.sq_location_name || null,
      locations: s.sq_locations ? JSON.parse(s.sq_locations) : [], connectedAt: s.sq_connected_at || null, webhookSecretSet: !!env.SQUARE_WEBHOOK_SIGNATURE_KEY, webhookUrl: `${siteUrl(request, env)}/api/square/webhook` },
    email: { configured: !!(env.RESEND_API_KEY && env.EMAIL_FROM), from: env.EMAIL_FROM || null },
    shipping: { tax: taxInfo(s) } });
});
// Validate and save editable store settings (admin Settings page and BDT commands use the same checks).
async function saveEditable(env, b) {
  for (const k of EDITABLE) {
    if (!(k in b)) continue; let v = b[k];
    if (k.endsWith('_enabled')) v = v ? '1' : '0';
    else if (k === 'shipping_mode') v = v === 'tiers' ? 'tiers' : 'flat';
    else if (k === 'shipping_flat_cents' || k === 'shipping_free_over_cents') { v = v === '' || v == null ? '' : dollarsToCents(v); if (v === null) fail(400, 'Shipping amounts must be dollar values.'); }
    else if (k === 'shipping_tiers') { const t = (Array.isArray(v) ? v : []).map((x) => ({ min_cents: dollarsToCents(x.min), rate_cents: dollarsToCents(x.rate) })); if (t.some((x) => x.min_cents == null || x.rate_cents == null)) fail(400, 'Every shipping tier needs a minimum and a rate.'); v = JSON.stringify(t); }
    else if (k === 'store_email') { v = str(v, 120); if (v && !isEmail(v)) fail(400, 'Store email is not valid.'); }
    else if (k === 'hold_minutes') v = String(int(v, 5, 30) || 10);
    else if (k === 'reserve_hold_hours') v = String(int(v, 1, 168) || 48);
    else if (k === 'pickup_hold_days') v = String(int(v, 1, 30) || 3);
    else if (k === 'marquee_items') { const a = (Array.isArray(v) ? v : String(v || '').split('\n')).map((x) => str(x, 60)).filter(Boolean).slice(0, 20); v = JSON.stringify(a); }
    else if (k === 'store_hours') { const a = (Array.isArray(v) ? v : []).map((r) => [str(r?.[0], 40), str(r?.[1], 40)]).filter((r) => r[0] && r[1]).slice(0, 10); v = JSON.stringify(a); }
    else if (k === 'sale_percent') { v = v === '' || v == null ? '' : int(v, 1, 90); if (v === null) fail(400, 'Sale percent must be a whole number from 1 to 90.'); v = String(v); }
    else if (k === 'sale_category_id') { v = v ? String(int(v, 1) || '') : ''; if (v && !(await env.DB.prepare('SELECT id FROM categories WHERE id = ?').bind(Number(v)).first())) fail(400, 'Pick a valid category for the sale.'); }
    else if (k === 'sale_ends') { v = str(v, 10); if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) fail(400, 'Sale end date must be a date.'); }
    else if (k === 'site_announcement' || k === 'sale_label') v = str(v, 140);
    else if (k === 'pickup_ready_text' || k === 'shipping_time_text') v = str(v, 160);
    else if (k === 'delivery_days') { const n = int(v); if (n == null || n < 1 || n > 30) fail(400, 'Usual delivery time must be 1–30 business days.'); v = String(n); }
    else v = text(v, 1000);
    await setSetting(env, k, v);
  }
  const S = await getSettings(env);
  if (S.sale_enabled === '1' && !(Number(S.sale_percent) >= 1)) { await setSetting(env, 'sale_enabled', '0'); fail(400, 'Enter the sale percent (1–90) before turning the sale on.'); }
  return S;
}
on('PUT', '/admin/settings', async ({ env, request }) => {
  await requireStaff(env, request, 'settings'); const b = await readJson(request);
  const S = await saveEditable(env, b);
  return json({ ok: true, sale: saleInfo(S) });
});
on('POST', '/admin/square/location', async ({ env, request }) => {
  await requireStaff(env, request, 'settings'); const b = await readJson(request);
  const s = await getSettings(env); const locs = s.sq_locations ? JSON.parse(s.sq_locations) : [];
  const l = locs.find((x) => x.id === b.locationId); if (!l) fail(400, 'Unknown location');
  await setSetting(env, 'sq_location_id', l.id); await setSetting(env, 'sq_location_name', l.name || '');
  return json({ ok: true });
});
on('GET', '/admin/square/connect', async ({ env, request }) => {
  const me = await requireStaff(env, request, 'settings');
  if (me.kind !== 'main') fail(403, 'Only Natan can connect Square.');
  return json({ url: await sq.authorizeUrl(env, `${siteUrl(request, env)}/api/square/callback`) });
});
on('POST', '/admin/square/disconnect', async ({ env, request }) => {
  const me = await requireStaff(env, request, 'settings');
  if (me.kind !== 'main') fail(403, 'Only Natan can disconnect Square.');
  await sq.disconnect(env);
  await log(env, 'info', 'Square disconnected', { by: me.email }); return json({ ok: true });
});

// push one product to Square (create/update item + variations + stock + images)
async function syncProduct(env, id) {
  if (!(await sq.isConnected(env))) return { skipped: 'Square not connected' };
  const p = await productFull(env, id); if (!p || p.status === 'deleted') return { skipped: 'deleted' };
  try {
    let catSq = null;
    if (p.category_id) {
      const cat = await env.DB.prepare('SELECT * FROM categories WHERE id = ?').bind(p.category_id).first();
      if (cat) { catSq = await sq.ensureCategory(env, cat); if (catSq && !cat.square_id) await env.DB.prepare('UPDATE categories SET square_id = ? WHERE id = ?').bind(catSq, cat.id).run(); }
    }
    const r = await sq.pushProduct(env, p, p.variations, catSq);
    const stmts = [env.DB.prepare('UPDATE products SET square_item_id = ?, square_synced_at = ? WHERE id = ?').bind(r.itemId, nowIso(), id)];
    for (const v of p.variations) if (r.variationIds[v.id]) stmts.push(env.DB.prepare('UPDATE variations SET square_variation_id = ? WHERE id = ?').bind(r.variationIds[v.id], v.id));
    await env.DB.batch(stmts);
    for (const v of p.variations) if (v.stock != null && r.variationIds[v.id]) await sq.setCount(env, r.variationIds[v.id], Math.max(0, v.stock));
    // images not yet in Square
    for (const [i, img] of p.images.entries()) {
      if (img.square_image_id) continue;
      let bytes, mime;
      if (img.url) { continue; } // seeded site photos are already public; only owner uploads are pushed
      const row = await env.DB.prepare('SELECT data, mime FROM product_images WHERE id = ?').bind(img.id).first();
      bytes = new Uint8Array(row.data); mime = row.mime;
      const sid = await sq.uploadImage(env, r.itemId, bytes, mime, 'photo-' + img.id, i === 0);
      await env.DB.prepare('UPDATE product_images SET square_image_id = ? WHERE id = ?').bind(sid, img.id).run();
    }
    return { ok: true };
  } catch (e) {
    await log(env, 'error', 'Square product sync failed', { id, e: e.message });
    return { error: 'Saved on the website, but Square sync failed: ' + e.message };
  }
}
on('POST', '/admin/products/:id/sync', async ({ env, request, params }) => { await requireStaff(env, request, 'products'); return json(await syncProduct(env, int(params.id, 1))); });

// Push all products to Square in batches (client calls repeatedly until remaining = 0)
on('POST', '/admin/square/push', async ({ env, request }) => {
  await requireStaff(env, request, 'settings');
  if (!(await sq.isConnected(env))) fail(409, 'Connect Square first.');
  const rows = (await env.DB.prepare("SELECT id FROM products WHERE status != 'deleted' AND (square_synced_at IS NULL OR square_synced_at < updated_at) ORDER BY id LIMIT 6").all()).results;
  const errors = [];
  for (const r of rows) { const res = await syncProduct(env, r.id); if (res.error) errors.push(res.error); }
  const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM products WHERE status != 'deleted' AND (square_synced_at IS NULL OR square_synced_at < updated_at)").first();
  return json({ done: rows.length, remaining: errors.length ? 0 : left.n, errors });
});
// Pull Square stock counts for every linked variation
on('POST', '/admin/square/pull-stock', async ({ env, request }) => {
  await requireStaff(env, request, 'stock');
  if (!(await sq.isConnected(env))) fail(409, 'Connect Square first.');
  const vars = (await env.DB.prepare('SELECT id, square_variation_id FROM variations WHERE square_variation_id IS NOT NULL').all()).results;
  const counts = await sq.getCounts(env, vars.map((v) => v.square_variation_id));
  if (vars.length) await env.DB.batch(vars.map((v) => env.DB.prepare('UPDATE variations SET stock = ? WHERE id = ?').bind(counts[v.square_variation_id] ?? 0, v.id)));
  const prices = await pullLinkedCatalog(env);
  return json({ ok: true, updated: vars.length, products: prices });
});
// Import items that exist in Square but not on the website
on('POST', '/admin/square/import', async ({ env, request }) => {
  const me = await requireStaff(env, request, 'settings');
  if (!(await sq.isConnected(env))) fail(409, 'Connect Square first.');
  const [items, images, cats] = await Promise.all([sq.listCatalog(env, 'ITEM'), sq.listCatalog(env, 'IMAGE'), sq.listCatalog(env, 'CATEGORY')]);
  const imgUrlById = Object.fromEntries(images.map((i) => [i.id, i.image_data?.url]));
  const linked = new Set((await env.DB.prepare('SELECT square_item_id FROM products WHERE square_item_id IS NOT NULL').all()).results.map((r) => r.square_item_id));
  const catMap = {};
  for (const c of cats) {
    let row = await env.DB.prepare('SELECT id FROM categories WHERE square_id = ?').bind(c.id).first();
    if (!row) { const nm = c.category_data?.name || 'Category'; let slug = slugify(nm), n = 1; while (await env.DB.prepare('SELECT id FROM categories WHERE slug = ?').bind(slug).first()) slug = slugify(nm) + '-' + (++n);
      row = await env.DB.prepare('INSERT INTO categories (name, slug, sort, square_id) VALUES (?, ?, 99, ?) RETURNING id').bind(nm, slug, c.id).first(); }
    catMap[c.id] = row.id;
  }
  let created = 0; const now = nowIso();
  for (const it of items) {
    if (linked.has(it.id) || it.is_deleted) continue;
    const d = it.item_data || {}; const vars = (d.variations || []).filter((v) => v.item_variation_data?.price_money);
    if (!vars.length) continue;
    const catId = catMap[d.categories?.[0]?.id || d.category_id] || null;
    const p = await env.DB.prepare(`INSERT INTO products (slug, name, description, category_id, status, square_item_id, square_synced_at, created_at, updated_at) VALUES (?, ?, ?, ?, 'hidden', ?, ?, ?, ?) RETURNING id`)
      .bind(await uniqueSlug(env, d.name || 'item'), d.name || 'Item', d.description || '', catId, it.id, now, now, now).first();
    const stmts = vars.map((v, i) => env.DB.prepare('INSERT INTO variations (product_id, name, sku, price_cents, sort, square_variation_id) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(p.id, v.item_variation_data.name || 'Regular', v.item_variation_data.sku || null, v.item_variation_data.price_money.amount, i, v.id));
    (d.image_ids || []).forEach((iid, i) => { if (imgUrlById[iid]) stmts.push(env.DB.prepare('INSERT INTO product_images (product_id, url, sort, square_image_id, created_at) VALUES (?, ?, ?, ?, ?)').bind(p.id, imgUrlById[iid], i, iid, now)); });
    await env.DB.batch(stmts); created++;
  }
  await log(env, 'info', 'Imported from Square', { created, by: me.email });
  return json({ ok: true, created, note: created ? 'Imported items are hidden until you review them and press Show on site.' : 'Nothing new to import.' });
});

// ---------- logs / outbox ----------
on('GET', '/admin/outbox', async ({ env, request }) => {
  await requireStaff(env, request, 'orders');
  return json({ emails: (await env.DB.prepare('SELECT id, to_email, subject, status, error, order_id, created_at FROM outbox ORDER BY id DESC LIMIT 100').all()).results });
});
on('GET', '/admin/outbox/:id', async ({ env, request, params }) => {
  await requireStaff(env, request, 'orders');
  return json({ email: await env.DB.prepare('SELECT * FROM outbox WHERE id = ?').bind(int(params.id, 1)).first() });
});
on('GET', '/admin/log', async ({ env, request }) => {
  await requireStaff(env, request, 'developer');
  return json({ log: (await env.DB.prepare('SELECT * FROM app_log ORDER BY id DESC LIMIT 200').all()).results });
});

// ======================= BDT developer pass =======================
// BDT Admin (Back ends) opens this admin inside blackdaddytech.com, signed in as the developer account.
// BDT asks for a pass over its connection key; the pass is a signed expiry, good for 2 minutes.
async function devPassSig(env, exp) {
  if (!env.TOKEN_KEY || String(env.TOKEN_KEY).length < 16) fail(503, 'TOKEN_KEY is not set, so developer passes are off.');
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode('bdt-devpass:' + env.TOKEN_KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const s = new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode('devpass:' + exp)));
  return btoa(String.fromCharCode(...s)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export async function devPassUrl(env, origin) {
  const exp = Date.now() + 120e3;
  return { url: `${origin}/api/it/devpass?t=${exp}.${await devPassSig(env, exp)}`, expiresAt: new Date(exp).toISOString() };
}
on('GET', '/it/bdt/devpass', async ({ env, request, url }) => {
  await bdt.requireBdt(env, request);
  return json(await devPassUrl(env, url.origin));
});
on('GET', '/it/devpass', async ({ env, request, url }) => {
  const plain = (msg, status) => new Response(msg, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
  const [exp, sig] = String(url.searchParams.get('t') || '').split('.');
  if (!(Number(exp) > Date.now()) || !sig || !timingSafeEqual(sig, await devPassSig(env, exp))) return plain('This sign-in link has expired. Open it again from BDT Admin.', 403);
  const dev = await env.DB.prepare("SELECT id FROM staff WHERE kind = 'developer' AND active = 1 ORDER BY id LIMIT 1").first();
  if (!dev) return plain('This site has no developer account yet. Set it up once in the site admin, then try again.', 404);
  // SameSite=None + Partitioned so the session works inside BDT's frame (and only there).
  const cookie = (await createSession(env, dev.id, request)).replace('SameSite=Strict', 'SameSite=None; Partitioned');
  return new Response(null, { status: 303, headers: { Location: '/admin/', 'Set-Cookie': cookie, 'Cache-Control': 'no-store' } });
});

// ======================= BDT Site Protocol v1 (/api/it/bdt/*) =======================
// Black Daddy Tech's admin connects with one key made on the developer's IT page.
// Technical data + store controls only. Never customer names, emails, phones or addresses.
const BDT_COMMANDS = {
  ping: 'Check the site answers',
  revalidate: 'Clear caches (nothing to clear on this site)',
  maintenance: 'Back-soon mode: { on, message } — customers see a message and cannot order; the admin keeps working',
  power: 'Website on/off: { on, message } — same as maintenance',
  announcement: 'Banner across the top of the website: { text } (text null removes it)',
  product: 'Change one product: { slug, variation?, price (dollars), stock (whole number), hidden }',
  'product-reset': 'Not available: changes made here are real store changes and stay',
  settings: 'Contact & social links: { email, phone, facebook, instagram, tiktok }',
  'clear-issue': 'Mark an issue fixed: { id }',
  orders: 'Recent orders without customer details: { status? (open, paid, processing, ready_for_pickup, shipped, completed, canceled, refunded or all), limit? (1-50) }',
  order: 'One order without customer details: { code } or { id }',
  'order-status': 'Move an order along: { code or id, status (processing, ready_for_pickup, shipped, completed), carrier?, tracking?, eta_date? } — same rules and customer emails as the admin; no cancel, refund or paid-in-store',
  hours: 'Store hours shown on the website: { hours: [["Monday – Thursday", "10 AM – 8 PM"], ...] }',
  marquee: 'Scrolling words under the header: { items: ["Plush", ...] }',
  sale: 'Store-wide or category sale: { on, percent (1-90), label?, ends? (YYYY-MM-DD), category? (name; empty for everything) }',
  'product-add': 'Add a product: { name, category? (name), price (dollars), stock? (whole number), hidden?, description? }',
  categories: 'List categories with product counts',
  'category-add': 'Add a category: { name }',
  'category-rename': 'Rename a category: { from (current name), to (new name) }',
  activity: 'Recent admin activity and app log lines, without customer details: { limit? (1-100) }',
};
const BDT_ORDER_STATUSES = ['processing', 'ready_for_pickup', 'shipped', 'completed'];
// Order data for BDT: no customer names, emails, phones or addresses.
function bdtOrderShape(o, items) {
  return { id: o.id, code: o.code, status: o.status, fulfillment: o.fulfillment, paymentMethod: o.payment_method, totalCents: o.total_cents, refundedCents: o.refunded_cents || 0,
    createdAt: o.created_at, paidAt: o.paid_at || null, updatedAt: o.updated_at || null, etaDate: o.eta_date || null,
    items: (items || []).map((i) => ({ name: i.name, variation: i.variation_name || null, qty: i.qty, unitCents: i.unit_cents, status: i.status })) };
}
async function bdtFindOrder(env, a) {
  if (a.code) return loadOrder(env, 'code', str(a.code, 40));
  const id = int(a.id, 1); return id ? loadOrder(env, 'id', id) : null;
}
async function bdtCategoryId(env, name) {
  const n = str(name, 60); if (!n) return null;
  const c = await env.DB.prepare('SELECT id FROM categories WHERE lower(name) = lower(?)').bind(n).first();
  if (!c) fail(404, `No category named "${n}". Add it with category-add first.`);
  return c.id;
}

async function bdtSummary(env) {
  const s = await getSettings(env);
  const PAID = "('paid','processing','awaiting_approval','ready_for_pickup','shipped','completed','refunded')";
  const day = new Date(); day.setHours(0, 0, 0, 0);
  const since = (d) => new Date(Date.now() - d * 864e5).toISOString();
  const rev = async (from) => env.DB.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(total_cents - refunded_cents), 0) AS cents FROM orders WHERE status IN ${PAID} AND paid_at >= ?`).bind(from).first();
  const cnt = async (from) => (await env.DB.prepare("SELECT COUNT(*) AS n FROM orders WHERE created_at >= ? AND status NOT IN ('expired')").bind(from).first()).n;
  const [rt, rw, rm, ra] = await Promise.all([rev(day.toISOString()), rev(since(7)), rev(since(30)), rev('0')]);
  const [ot, ow, om, oa] = await Promise.all([cnt(day.toISOString()), cnt(since(7)), cnt(since(30)), cnt('0')]);
  const open = (await env.DB.prepare("SELECT COUNT(*) AS n FROM orders WHERE status IN ('paid','processing','awaiting_approval','ready_for_pickup')").first()).n;
  const noQty = (await env.DB.prepare("SELECT COUNT(DISTINCT p.id) AS n FROM variations v JOIN products p ON p.id = v.product_id WHERE p.status = 'active' AND v.stock IS NULL").first()).n;
  const unsent = (await env.DB.prepare("SELECT COUNT(*) AS n FROM outbox WHERE status != 'sent'").first()).n;
  const recent = (await env.DB.prepare("SELECT code, fulfillment, status, total_cents, created_at FROM orders WHERE status NOT IN ('expired') ORDER BY id DESC LIMIT 15").all()).results
    .map((o) => ({ kind: 'order', title: `Order ${o.code} — ${o.fulfillment === 'shipping' ? 'delivery' : 'pickup'} — ${o.status.replace(/_/g, ' ')}`, amountCents: o.total_cents, at: o.created_at }));
  const m60 = await bdt.metrics(env, 60), m1d = await bdt.metrics(env, 1440);
  const connected = await sq.isConnected(env);
  const emailOn = !!(env.RESEND_API_KEY && env.EMAIL_FROM);
  const off = s.site_offline === '1';
  const offState = { on: off, message: s.site_offline_message || null, since: s.site_offline_since || null };
  const openIssues = (await env.DB.prepare("SELECT COUNT(*) AS n FROM site_issues WHERE cleared_at IS NULL AND level IN ('error','fatal') AND last_seen >= ?").bind(since(1)).first()).n;
  return {
    status: off ? 'degraded' : openIssues ? 'degraded' : 'ok',
    version: bdt.version(env),
    maintenance: offState,
    power: { on: !off, message: offState.message, since: offState.since },
    runtime: { platform: 'Cloudflare Pages Functions', region: null },
    checks: [
      { name: 'database', ok: true },
      { name: 'square', ok: connected, note: connected ? 'connected' : 'waiting for the owner to connect' },
      { name: 'email', ok: emailOn, note: emailOn ? (unsent ? `${unsent} not sent` : 'sending') : 'not configured' },
      { name: 'webhook key', ok: !!env.SQUARE_WEBHOOK_SIGNATURE_KEY },
    ],
    metrics: { windowMinutes: 60, requests: m60.requests, errors: m60.errors, errorRate: m60.errorRate, p50Ms: m60.avgMs,
      traffic: { pageviews: m1d.pageviews, windowMinutes: 1440 } },
    business: {
      currency: 'usd',
      orders: { today: ot, week: ow, month: om, total: oa },
      revenueCents: { today: rt.cents, week: rw.cents, month: rm.cents, total: ra.cents },
      custom: [
        { label: 'Open orders', value: open, hint: 'need packing or pickup' },
        { label: 'Products without a quantity', value: noQty, hint: 'cannot be bought online' },
        { label: 'Square', value: connected ? 'Connected' : 'Not connected', hint: connected ? '' : 'Natan connects it' },
      ],
      recent,
    },
  };
}

on('POST', '/it/bdt/connect', async ({ env, request }) => {
  await bdt.requireBdt(env, request);
  const b = await readJson(request), x = b.bdt || {};
  if (!/^https:\/\//.test(String(x.url || '')) && !/^http:\/\/localhost/.test(String(x.url || ''))) fail(400, 'bdt.url must be https');
  if (!x.siteId || !x.secret) fail(400, 'bdt.siteId and bdt.secret are required');
  await env.DB.prepare(`INSERT INTO bdt_link (id, bdt_url, site_id, secret_enc, connected_at) VALUES (1, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET bdt_url = excluded.bdt_url, site_id = excluded.site_id, secret_enc = excluded.secret_enc, connected_at = excluded.connected_at`)
    .bind(String(x.url).slice(0, 300), String(x.siteId).slice(0, 100), await bdt.encrypt(env, String(x.secret)), nowIso()).run();
  await log(env, 'info', 'Connected to BDT', { site: x.siteId });
  const site = siteUrl(request, env);
  return json({ protocol: bdt.PROTOCOL, site: { name: 'Ageless', url: site, adminUrl: `${site}/admin/`, itUrl: `${site}/admin/#/it` },
    version: bdt.version(env), capabilities: bdt.CAPABILITIES });
});
on('GET', '/it/bdt/summary', async ({ env, request, waitUntil }) => {
  await bdt.requireBdt(env, request);
  // BDT checks the site every 15 minutes: use that beat to send payment reminders to the owner's phone when the bill calls for one.
  const job = push.billingAlerts(env); waitUntil ? waitUntil(job) : await job;
  return json(await bdtSummary(env));
});
on('GET', '/it/bdt/info', async ({ env, request }) => {
  await bdt.requireBdt(env, request);
  const c = async (q) => (await env.DB.prepare(q).first()).n;
  return json({
    app: { name: 'Ageless', description: 'Anime & collectibles store website with online ordering (Eastland Mall, Evansville IN)', framework: 'Cloudflare Pages + Functions, D1, vanilla JS', repo: 'https://github.com/ugwuchibueze710-lang/ageless-' },
    versions: { app: bdt.version(env) },
    integrations: [
      { name: 'Square', configured: sq.appConfigured(env), ok: await sq.isConnected(env) },
      { name: 'Square webhook key', configured: !!env.SQUARE_WEBHOOK_SIGNATURE_KEY },
      { name: 'Resend (email)', configured: !!env.RESEND_API_KEY },
      { name: 'Groq (AI assistant)', configured: !!env.GROQ_API_KEY },
      { name: 'Cloudflare D1', configured: true, ok: true },
    ],
    routes: routes.filter((r) => !String(r.re).includes('it\\/bdt')).map((r) => ({ method: r.method, path: String(r.re).slice(2, -2).replace(/\\\//g, '/').replace(/\(\?<(\w+)>\[\^\/\]\+\)/g, ':$1'), kind: 'api' }))
      .concat([{ path: '/', kind: 'page' }, { path: '/order.html', kind: 'page' }, { path: '/admin/', kind: 'page' }]),
    counts: { products: await c("SELECT COUNT(*) AS n FROM products WHERE status != 'deleted'"), orders: await c('SELECT COUNT(*) AS n FROM orders'), staff: await c('SELECT COUNT(*) AS n FROM staff WHERE active = 1') },
  });
});
on('GET', '/it/bdt/issues', async ({ env, request, url }) => {
  await bdt.requireBdt(env, request);
  const since = url.searchParams.get('since') || '0', limit = Math.min(int(url.searchParams.get('limit')) || 200, 500);
  const rows = (await env.DB.prepare('SELECT * FROM site_issues WHERE last_seen > ? ORDER BY last_seen ASC LIMIT ?').bind(since, limit).all()).results;
  return json({ issues: rows.map(bdt.issueShape), cursor: rows.length ? rows[rows.length - 1].last_seen : since });
});
on('GET', '/it/bdt/control', async ({ env, request }) => {
  await bdt.requireBdt(env, request);
  const s = await getSettings(env), site = siteUrl(request, env), off = s.site_offline === '1';
  const prods = (await env.DB.prepare(`SELECT p.id, p.slug, p.name, p.status, c.name AS cat FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.status != 'deleted' ORDER BY p.sort, p.id`).all()).results;
  const vars = (await env.DB.prepare('SELECT id, product_id, name, price_cents, stock FROM variations ORDER BY sort, id').all()).results;
  return json({
    version: bdt.version(env),
    power: { on: !off, message: s.site_offline_message || null, since: s.site_offline_since || null },
    maintenance: { on: off, message: s.site_offline_message || null, since: s.site_offline_since || null },
    announcement: s.site_announcement ? { text: s.site_announcement, tone: 'info' } : null,
    settings: { url: site, contact: { phone: s.store_phone || '', email: s.contact_email || '', address: s.store_address || '' },
      social: { facebook: s.social_facebook || '', instagram: s.social_instagram || '', tiktok: s.social_tiktok || '' } },
    products: prods.map((p) => ({ slug: p.slug, name: p.name, category: p.cat || undefined, hidden: p.status === 'hidden', fulfillment: 'pickup or delivery', url: `${site}/#p-${p.slug}`,
      variations: vars.filter((v) => v.product_id === p.id).map((v) => ({ id: String(v.id), options: { option: v.name }, price: v.price_cents / 100, stock: v.stock })) })),
    content: { marquee: safeJson(s.marquee_items, []), hours: safeJson(s.store_hours, []), sale: saleInfo(s) },
    commands: BDT_COMMANDS,
  });
});
on('POST', '/it/bdt/commands', async ({ env, request, waitUntil }) => {
  await bdt.requireBdt(env, request);
  const b = await readJson(request), a = b.args || {}, cmd = String(b.command || '');
  const done = async (result) => { await log(env, 'info', `BDT command: ${cmd}`, { args: a }); return json({ ok: true, result }); };
  switch (cmd) {
    case 'ping': return json({ ok: true, result: { ok: true, version: bdt.version(env) } });
    case 'revalidate': return done({ cleared: true });
    case 'maintenance': case 'power': {
      const off = cmd === 'maintenance' ? !!a.on : a.on === false;
      await setSetting(env, 'site_offline', off ? '1' : '0');
      await setSetting(env, 'site_offline_message', off ? str(a.message, 300) : '');
      await setSetting(env, 'site_offline_since', off ? nowIso() : '');
      return done({ websiteOn: !off });
    }
    case 'announcement': {
      await setSetting(env, 'site_announcement', a.text == null ? '' : str(a.text, 180));
      return done({ text: a.text == null ? null : str(a.text, 180) });
    }
    case 'product': {
      const p = await env.DB.prepare("SELECT id FROM products WHERE slug = ? AND status != 'deleted'").bind(str(a.slug, 120)).first();
      if (!p) return json({ ok: false, error: 'No product with that slug.' }, 404);
      const vs = (await env.DB.prepare('SELECT id FROM variations WHERE product_id = ? ORDER BY sort, id').bind(p.id).all()).results;
      const target = a.variation ? vs.filter((v) => String(v.id) === String(a.variation)) : vs;
      if (!target.length) return json({ ok: false, error: 'No such variation.' }, 404);
      const ops = [];
      if (a.price != null) { const c = Math.round(Number(a.price) * 100); if (!Number.isFinite(c) || c < 0) return json({ ok: false, error: 'Price must be dollars, 0 or more.' }, 400);
        target.forEach((v) => ops.push(env.DB.prepare('UPDATE variations SET price_cents = ? WHERE id = ?').bind(c, v.id))); ops.push(env.DB.prepare('UPDATE products SET price_confirmed = 1 WHERE id = ?').bind(p.id)); }
      if ('stock' in a) { const st = a.stock === null ? null : int(a.stock); if (a.stock !== null && (st == null || st < 0)) return json({ ok: false, error: 'Stock must be a whole number.' }, 400);
        target.forEach((v) => ops.push(env.DB.prepare('UPDATE variations SET stock = ? WHERE id = ?').bind(st, v.id))); }
      if (typeof a.hidden === 'boolean') ops.push(env.DB.prepare('UPDATE products SET status = ? WHERE id = ?').bind(a.hidden ? 'hidden' : 'active', p.id));
      if (!ops.length) return json({ ok: false, error: 'Nothing to change.' }, 400);
      ops.push(env.DB.prepare('UPDATE products SET updated_at = ? WHERE id = ?').bind(nowIso(), p.id));
      await env.DB.batch(ops);
      if (await sq.isConnected(env)) { const job = syncProduct(env, p.id).catch(() => {}); waitUntil ? waitUntil(job) : await job; }
      return done({ slug: a.slug, saved: true });
    }
    case 'product-reset': return json({ ok: false, error: 'Not available on this site: product changes are real store changes and stay as they are.' }, 400);
    case 'settings': {
      const map = { phone: 'store_phone', email: 'contact_email', facebook: 'social_facebook', instagram: 'social_instagram', tiktok: 'social_tiktok' };
      for (const [k, key] of Object.entries(map)) if (k in a) {
        const v = str(a[k], 200);
        if (k === 'email' && v && !isEmail(v)) return json({ ok: false, error: 'That email address is not valid.' }, 400);
        if (k !== 'email' && k !== 'phone' && v && !/^https:\/\//.test(v)) return json({ ok: false, error: `${k} must be a full https:// link.` }, 400);
        await setSetting(env, key, v);
      }
      return done({ saved: Object.keys(a) });
    }
    case 'clear-issue': {
      await env.DB.prepare('UPDATE site_issues SET cleared_at = ? WHERE id = ?').bind(nowIso(), str(a.id, 60)).run();
      return done({ cleared: a.id });
    }
    case 'orders': {
      const st = str(a.status, 30) || 'open', limit = int(a.limit, 1, 50) || 20, w = ["status != 'expired'"], v = [];
      if (st === 'open') w.push("status IN ('paid','processing','awaiting_approval','ready_for_pickup')");
      else if (st !== 'all') { w.push('status = ?'); v.push(st); }
      const rows = (await env.DB.prepare(`SELECT id, code, status, fulfillment, payment_method, total_cents, refunded_cents, created_at, paid_at, updated_at, eta_date FROM orders WHERE ${w.join(' AND ')} ORDER BY id DESC LIMIT ?`).bind(...v, limit).all()).results;
      const by = {};
      if (rows.length) {
        const its = (await env.DB.prepare(`SELECT order_id, name, variation_name, qty, unit_cents, status FROM order_items WHERE order_id IN (${rows.map(() => '?').join(',')}) ORDER BY id`).bind(...rows.map((o) => o.id)).all()).results;
        its.forEach((i) => { (by[i.order_id] = by[i.order_id] || []).push(i); });
      }
      return json({ ok: true, result: { orders: rows.map((o) => bdtOrderShape(o, by[o.id])) } });
    }
    case 'order': {
      const o = await bdtFindOrder(env, a); if (!o) return json({ ok: false, error: 'No order with that code or id.' }, 404);
      const events = (await env.DB.prepare('SELECT action, detail, at FROM order_events WHERE order_id = ? ORDER BY id DESC LIMIT 50').bind(o.id).all()).results
        .map((e) => ({ action: e.action, detail: bdt.scrub(e.detail, 300), at: e.at }));
      return json({ ok: true, result: { order: { ...bdtOrderShape(o, o.items), events } } });
    }
    case 'order-status': {
      const o = await bdtFindOrder(env, a); if (!o) return json({ ok: false, error: 'No order with that code or id.' }, 404);
      if (!BDT_ORDER_STATUSES.includes(str(a.status, 30))) return json({ ok: false, error: `Status must be one of: ${BDT_ORDER_STATUSES.join(', ')}. Cancels, refunds and counter payments stay in the store admin.` }, 400);
      const to = await changeOrderStatus(env, request, o, a, 'BDT');
      return done({ code: o.code, from: o.status, to });
    }
    case 'hours': {
      if (!Array.isArray(a.hours) || !a.hours.length) return json({ ok: false, error: 'Send hours as [["Days", "Time"], ...].' }, 400);
      const S = await saveEditable(env, { store_hours: a.hours });
      return done({ hours: safeJson(S.store_hours, []) });
    }
    case 'marquee': {
      if (!Array.isArray(a.items) || !a.items.length) return json({ ok: false, error: 'Send items as a list of short words.' }, 400);
      const S = await saveEditable(env, { marquee_items: a.items });
      return done({ marquee: safeJson(S.marquee_items, []) });
    }
    case 'sale': {
      const b = { sale_enabled: !!a.on };
      if ('percent' in a) b.sale_percent = a.percent;
      if ('label' in a) b.sale_label = a.label ?? '';
      if ('ends' in a) b.sale_ends = a.ends ?? '';
      if ('category' in a) b.sale_category_id = a.category ? await bdtCategoryId(env, a.category) : '';
      const S = await saveEditable(env, b);
      return done({ sale: saleInfo(S) });
    }
    case 'product-add': {
      const d = readProduct({ name: a.name, description: a.description, category_id: a.category ? await bdtCategoryId(env, a.category) : null,
        status: a.hidden ? 'hidden' : 'active', variations: [{ name: 'Regular', price: a.price, stock: a.stock }] });
      const r = await createProduct(env, d, 'BDT');
      return done({ slug: r.slug, id: r.id, square: r.sync });
    }
    case 'categories': {
      const rows = (await env.DB.prepare(`SELECT c.id, c.name, c.slug, c.visible, (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id AND p.status != 'deleted') AS products FROM categories c ORDER BY sort, name`).all()).results;
      return json({ ok: true, result: { categories: rows } });
    }
    case 'category-add': {
      const c = await addCategory(env, a.name);
      return done(c);
    }
    case 'category-rename': {
      const id = await bdtCategoryId(env, a.from), name = str(a.to, 60);
      if (!id) return json({ ok: false, error: 'Say which category to rename (from).' }, 400);
      if (name.length < 2) return json({ ok: false, error: 'Enter the new category name (to).' }, 400);
      await env.DB.prepare('UPDATE categories SET name = ? WHERE id = ?').bind(name, id).run();
      return done({ from: a.from, to: name });
    }
    case 'activity': {
      const limit = int(a.limit, 1, 100) || 50;
      const acts = (await env.DB.prepare('SELECT a.action, a.path, a.at, s.name FROM staff_activity a LEFT JOIN staff s ON s.id = a.staff_id ORDER BY a.id DESC LIMIT ?').bind(limit).all()).results
        .map((r) => ({ who: r.name || 'staff', action: bdt.scrub(r.action, 200), path: r.path, at: r.at }));
      const logs = (await env.DB.prepare('SELECT * FROM app_log ORDER BY id DESC LIMIT ?').bind(limit).all()).results
        .map((r) => ({ level: r.level, message: bdt.scrub(r.msg ?? r.message, 300), at: r.at ?? r.created_at }));
      return json({ ok: true, result: { activity: acts, log: logs } });
    }
    default: return json({ ok: false, error: `Unknown command "${cmd}".` }, 400);
  }
});
on('POST', '/it/bdt/messages', async ({ env, request }) => {
  await bdt.requireBdt(env, request);
  const b = await readJson(request, 256 * 1024);
  // Photos, audio and video on an answer stay in BDT; only their details are kept here (the admin loads them through BDT).
  const files = (Array.isArray(b.attachments) ? b.attachments : []).slice(0, 10)
    .filter((a) => a && /^[A-Za-z0-9._-]{1,80}$/.test(String(a.ref || '')) && ['image', 'audio', 'video'].includes(a.kind))
    .map((a) => ({ ref: String(a.ref), kind: a.kind, mime: str(a.mime, 80), filename: str(a.filename, 120), size: int(a.size) }));
  const toOwner = b.to === 'owner', id = str(b.id, 80) || null;
  // The same message again (a retry) is already in the owner's Assistant.
  if (toOwner && id && await env.DB.prepare('SELECT id FROM bdt_messages WHERE remote_id = ?').bind(id).first()) return json({ ok: true, shown: 'owner' });
  const hangsOn = toOwner ? await help.openForOwner(env) : str(b.inReplyTo?.remoteId, 120) || null;
  if (toOwner && !hangsOn) fail(409, "The owner's account isn't set up yet.");
  await env.DB.prepare('INSERT OR IGNORE INTO bdt_messages (remote_id, from_name, body, sent_at, received_at, reply_to, files) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, str(b.from?.name, 80) || 'BDT', text(b.body, 20000), str(b.sentAt, 40) || nowIso(), nowIso(), hangsOn, JSON.stringify(files)).run();
  return json({ ok: true, ...(toOwner ? { shown: 'owner' } : {}) });
});

// ---------- "Message BDT" tab in the admin assistant (every staff member) ----------
on('GET', '/admin/help', async ({ env, request, url }) => {
  const me = await requireStaff(env, request);
  if (url.searchParams.get('peek')) return json({ unread: await help.unread(env, me) });
  return json(await help.conversation(env, me));
});
on('POST', '/admin/help', async ({ env, request }) => {
  const me = await requireStaff(env, request);
  await limitOr429(env, request, 'help-send', 30, 3600);
  return json(await help.send(env, me, await readJson(request), new URL(request.url).origin), 201);
});
on('PUT', '/admin/help/:id/files/:ref', async ({ env, request, params }) => {
  const me = await requireStaff(env, request);
  await limitOr429(env, request, 'help-file', 120, 3600);
  return json(await help.upload(env, me, int(params.id) || 0, decodeURIComponent(params.ref), request));
});
on('GET', '/admin/help/reply-file/:id/:ref', async ({ env, request, params }) => {
  const me = await requireStaff(env, request);
  return help.replyFile(env, me, int(params.id) || 0, decodeURIComponent(params.ref));
});
on('POST', '/it/bdt/disconnect', async ({ env, request }) => {
  await bdt.requireBdt(env, request);
  await env.DB.prepare('DELETE FROM bdt_link WHERE id = 1').run();
  await log(env, 'info', 'Disconnected from BDT');
  return json({ ok: true });
});

// Browser crashes and failed requests from the website and admin pages (shown to BDT, never to customers).
on('POST', '/it/report', async ({ env, request }) => {
  await limitOr429(env, request, 'it-report', 30, 600);
  const b = await readJson(request);
  const kind = ['browser_error', 'failed_request', 'broken_button'].includes(b.kind) ? b.kind : 'browser_error';
  const area = String(b.path || '').startsWith('/admin') ? 'admin' : 'website';
  await bdt.recordIssue(env, { kind, level: 'error', source: 'browser', title: `${kind === 'failed_request' ? 'Request failed' : 'Page crash'} on the ${area}: ${str(b.message, 140)}`,
    message: str(b.message, 500), stack: str(b.stack, 3000), path: str(b.path, 300), route: str(b.route, 120) || null, element: str(b.element, 120) || null,
    meta: { status: int(b.status) || undefined, browser: str(request.headers.get('user-agent'), 160) } });
  return json({ ok: true });
});

// ---------- developer IT page ----------
// ---------- monthly bill from Black Daddy Tech ----------
// The bill, the price and the invoices live in BDT; this only shows them and opens Stripe's own pages.
// Who pays: Natan (main) and staff he gave full access (owners). The developer only sees paid / not paid.
// Employees with limited access don't see the bill at all.
const billPayer = (me) => me.kind === 'main' || (me.role === 'owner' && me.kind !== 'developer');
async function requireBillingViewer(env, request) {
  const me = await requireStaff(env, request);
  if (!billPayer(me) && me.kind !== 'developer') fail(403, 'Only the store owner can see the website bill.');
  return me;
}
on('GET', '/admin/billing', async ({ env, request, waitUntil }) => {
  const me = await requireBillingViewer(env, request), viewOnly = !billPayer(me);
  let r;
  try { r = await bdt.callBdt(env, '/api/connect/billing', { action: 'status' }); } catch { return json({ on: false, offline: true, viewOnly }); }
  if (r.skipped || !r.data || r.status >= 400) return json({ on: false, offline: !r.skipped, viewOnly });
  const job = push.billingAlerts(env, { billing: r.data }); waitUntil ? waitUntil(job) : await job;
  return json({ ...r.data, viewOnly, canPay: viewOnly ? false : r.data.canPay, alert: push.alertFor(r.data) });
});
on('POST', '/admin/billing', async ({ env, request }) => {
  const me = await requireBillingViewer(env, request); const b = await readJson(request);
  if (!billPayer(me)) fail(403, 'Only the store owner pays the website bill. You can see if it is paid.');
  const action = ['pay', 'autopay_on', 'autopay_off', 'card'].includes(b.action) ? b.action : fail(400, 'Unknown billing action.');
  let r;
  try { r = await bdt.callBdt(env, '/api/connect/billing', { action, returnUrl: `${siteUrl(request, env)}/admin/#/billing` }, 15000); }
  catch { fail(502, 'Could not reach Black Daddy Tech right now. Please try again in a minute.'); }
  if (r.skipped) fail(400, 'This website is not connected to Black Daddy Tech.');
  if (r.status >= 400 || !r.data) fail(r.status >= 400 && r.status < 500 ? 400 : 502, (r.data && r.data.error) || 'Billing is not available right now.');
  await activity(env, me, { pay: 'Opened the website bill payment page', autopay_on: 'Started autopay setup', autopay_off: 'Turned off autopay for the website bill', card: 'Opened card update for the website bill' }[action], null, request, '/admin/billing');
  return json(r.data);
});

// ---------- payment reminders on the owner's phone (Chrome web push) ----------
// Only bill payers (Natan and staff with full access) can turn them on. Each phone allows notifications once.
async function requireBillPayer(env, request) {
  const me = await requireStaff(env, request);
  if (!billPayer(me)) fail(403, 'Only the store owner gets payment reminders.');
  return me;
}
on('GET', '/admin/push/key', async ({ env, request }) => {
  const me = await requireBillPayer(env, request);
  const mine = (await env.DB.prepare('SELECT COUNT(*) AS n FROM push_subs WHERE staff_id = ?').bind(me.id).first()).n;
  return json({ key: await push.publicKey(env), phones: mine });
});
on('POST', '/admin/push/subscribe', async ({ env, request, waitUntil }) => {
  const me = await requireBillPayer(env, request); const b = await readJson(request);
  const sub = b.subscription || {}, keys = sub.keys || {};
  if (!push.okEndpoint(sub.endpoint)) fail(400, 'This browser cannot get payment reminders. Please use Chrome.');
  const p256dh = str(keys.p256dh, 200), auth = str(keys.auth, 100);
  if (!/^[A-Za-z0-9_-]{80,100}$/.test(p256dh) || !/^[A-Za-z0-9_-]{16,30}$/.test(auth)) fail(400, 'This browser sent an alert key the site cannot use. Please try again in Chrome.');
  const lang = b.lang === 'he' ? 'he' : 'en', device = str(request.headers.get('user-agent'), 160) || null;
  const old = await env.DB.prepare('SELECT id, staff_id FROM push_subs WHERE endpoint = ?').bind(sub.endpoint).first();
  await env.DB.prepare(`INSERT INTO push_subs (staff_id, endpoint, p256dh, auth, lang, device, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET staff_id = excluded.staff_id, p256dh = excluded.p256dh, auth = excluded.auth, lang = excluded.lang, device = excluded.device`)
    .bind(me.id, sub.endpoint, p256dh, auth, lang, device, nowIso()).run();
  if (!old) {
    await activity(env, me, 'Turned on payment reminders on a phone', null, request, '/admin/push/subscribe');
    // If the bill is already due or overdue, the alert comes right away instead of at the next check.
    const job = push.billingAlerts(env, { now: true }); waitUntil ? waitUntil(job) : await job;
  }
  return json({ ok: true, new: !old });
});
on('GET', '/push-icon/:name', async ({ params }) => {
  const b = ICONS[params.name]; if (!b) return json({ error: 'Not found' }, 404);
  return new Response(Uint8Array.from(atob(b), (c) => c.charCodeAt(0)), { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=604800', 'X-Content-Type-Options': 'nosniff' } });
});
on('POST', '/admin/push/unsubscribe', async ({ env, request }) => {
  const me = await requireBillPayer(env, request); const b = await readJson(request);
  const r = await env.DB.prepare('DELETE FROM push_subs WHERE endpoint = ? AND staff_id = ?').bind(str(b.endpoint, 1000), me.id).run();
  if (r.meta && r.meta.changes) await activity(env, me, 'Turned off payment reminders on a phone', null, request, '/admin/push/unsubscribe');
  return json({ ok: true });
});
on('POST', '/admin/push/test', async ({ env, request }) => {
  const me = await requireBillPayer(env, request); const b = await readJson(request);
  await limitOr429(env, request, 'push-test', 5, 600);
  const s = await env.DB.prepare('SELECT * FROM push_subs WHERE endpoint = ? AND staff_id = ?').bind(str(b.endpoint, 1000), me.id).first();
  if (!s) fail(404, 'Payment reminders are not on for this phone yet. Tap "Turn on payment reminders" first.');
  if (!(await push.sendOne(env, s, push.billMessage('test', {}, s.lang)))) fail(502, 'The test reminder could not be sent. Please try again in a minute.');
  return json({ ok: true });
});

on('GET', '/admin/it', async ({ env, request }) => {
  await requireStaff(env, request, 'developer');
  const link = await bdt.getLink(env);
  const keys = (await env.DB.prepare('SELECT id, hint, created_at, revoked_at, last_used_at FROM bdt_keys ORDER BY id DESC LIMIT 20').all()).results;
  const issues = (await env.DB.prepare('SELECT * FROM site_issues WHERE cleared_at IS NULL ORDER BY last_seen DESC LIMIT 50').all()).results.map(bdt.issueShape);
  const msgs = (await env.DB.prepare('SELECT * FROM bdt_messages ORDER BY id DESC LIMIT 20').all()).results;
  const c = await sq.connection(env), s = await getSettings(env);
  const unsent = (await env.DB.prepare("SELECT COUNT(*) AS n FROM outbox WHERE status != 'sent'").first()).n;
  return json({ link: link ? { bdtUrl: link.bdt_url, siteId: link.site_id, connectedAt: link.connected_at, lastPullAt: link.last_pull_at } : null, keys, issues, messages: msgs,
    version: bdt.version(env), offline: s.site_offline === '1',
    square: { appConfigured: sq.appConfigured(env), connected: await sq.isConnected(env), env: sq.squareEnv(env), location: c?.locationName || null, connectedAt: c?.connectedAt || null,
      webhookUrl: `${siteUrl(request, env)}/api/square/webhook`, webhookKeySet: !!env.SQUARE_WEBHOOK_SIGNATURE_KEY },
    email: { configured: !!(env.RESEND_API_KEY && env.EMAIL_FROM), from: env.EMAIL_FROM || null, unsent },
    ai: { configured: !!env.GROQ_API_KEY } });
});
on('POST', '/admin/it/keys', async ({ env, request }) => {
  const me = await requireStaff(env, request, 'developer');
  const key = await bdt.createKey(env, siteUrl(request, env), me.id);
  await log(env, 'info', 'BDT connection key created', { by: me.email });
  return json({ key });
});
on('POST', '/admin/it/keys/:id/revoke', async ({ env, request, params }) => {
  const me = await requireStaff(env, request, 'developer');
  await env.DB.prepare('UPDATE bdt_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').bind(nowIso(), int(params.id, 1)).run();
  await log(env, 'info', 'BDT connection key revoked', { by: me.email });
  return json({ ok: true });
});
on('POST', '/admin/it/issues/:id/clear', async ({ env, request, params }) => {
  await requireStaff(env, request, 'developer');
  await env.DB.prepare('UPDATE site_issues SET cleared_at = ? WHERE id = ?').bind(nowIso(), str(params.id, 60)).run();
  return json({ ok: true });
});
