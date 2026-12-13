// Shipping labels, rates and package tracking through the shipping provider (EasyPost REST API).
// Plain fetch, so it runs on Cloudflare Workers and Node. Every caller has a fallback:
// if anything here fails, checkout keeps the store's own delivery fee and the order is never blocked.
// Customer- and staff-facing text must never name the provider or the postal carrier.

const API = 'https://api.easypost.com/v2';
const GRAMS_PER_OZ = 28.349523125;

// Shipping runs through BDT's shared account (POST /api/connect/shipping) unless this site has its own key.
// SHIPPING_VIA_BDT=0 turns shared shipping off.
export const carrierOn = (env) => !!env.EASYPOST_API_KEY || env.SHIPPING_VIA_BDT !== '0';
export function carrierMode(env) {
  const k = String(env.EASYPOST_API_KEY || '');
  if (!k) return env.SHIPPING_VIA_BDT === '0' ? 'off' : (globalThis.__bdtShipMode || 'bdt');
  return k.startsWith('EZAK') ? 'live' : 'test';
}

// One call through BDT's shared shipping. BDT answers { ok, status, mode, result } with the provider's answer unchanged.
async function viaBdt(env, method, path, body, timeoutMs) {
  const { callBdt } = await import('./bdt.js');
  let r;
  try { r = await callBdt(env, '/api/connect/shipping', { method, path, body: body ?? null }, timeoutMs + 5000); }
  catch (e) { r = { status: 0, data: { error: String(e && e.message || e) } }; }
  if (r && r.skipped) r = { status: 0, data: { error: 'BDT is not connected' } };
  r.ok = r.status >= 200 && r.status < 300;
  const d = r && r.data && typeof r.data === 'object' ? r.data : null;
  if (d && typeof d.mode === 'string') globalThis.__bdtShipMode = d.mode;
  if (r && r.ok && d && d.result) return d.result;
  const pe = d && d.result && d.result.error;
  const e = new Error((pe && pe.message) || (d && d.error) || (r && r.error) || 'Shipping service unavailable');
  e.status = (d && d.status) || 502; e.code = (pe && pe.code) || null;
  throw e;
}

async function ep(env, method, path, body, timeoutMs = 15000) {
  if (!env.EASYPOST_API_KEY) return viaBdt(env, method, path, body, timeoutMs);
  const r = await fetch(API + path, {
    method,
    headers: { Authorization: 'Basic ' + btoa(env.EASYPOST_API_KEY + ':'), 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(j?.error?.message || `Shipping service error ${r.status}`);
    e.status = r.status; e.code = j?.error?.code || null;
    throw e;
  }
  return j;
}

// ---------- store settings ----------
export function shipFrom(s) {
  const a = { name: s.ship_from_name || s.store_name || '', street1: s.ship_from_street1 || '', street2: s.ship_from_street2 || '',
    city: s.ship_from_city || '', state: String(s.ship_from_state || '').toUpperCase(), zip: s.ship_from_zip || '', phone: s.ship_from_phone || '', country: 'US' };
  return a.street1 && a.city && a.state && a.zip ? a : null;
}
export const shipFromSet = (s) => !!shipFrom(s);
export const carrierReady = (env, s) => carrierOn(env) && shipFromSet(s);

export function parcelDims(s) {
  const m = String(s.parcel_in || '9x6x2').toLowerCase().match(/^\s*(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)\s*$/);
  const [l, w, h] = m ? [m[1], m[2], m[3]].map(Number) : [9, 6, 2];
  return { length: l, width: w, height: h };
}
// lines: [{ qty, weight_grams? }]. Weight in ounces (rounded up to 0.1 oz), packaging included.
export function parcelWeightOz(s, lines) {
  const item = Math.max(1, Math.trunc(Number(s.item_weight_grams)) || 40);
  const pack = Math.max(0, Math.trunc(Number(s.packaging_weight_grams)) || 0);
  const grams = lines.reduce((t, l) => t + (Number(l.qty) || 1) * (Number(l.weight_grams) > 0 ? Number(l.weight_grams) : item), 0) + pack;
  return Math.max(0.1, Math.ceil((grams / GRAMS_PER_OZ) * 10) / 10);
}

// The cheapest economy service (Ground Advantage) first, else the cheapest rate offered.
function pickRate(rates) {
  const usable = (rates || []).filter((r) => r && r.id && Number(r.rate) >= 0);
  const ground = usable.filter((r) => /ground\s*advantage/i.test(r.service || ''));
  const pool = ground.length ? ground : usable.filter((r) => /usps/i.test(r.carrier || '')).length ? usable.filter((r) => /usps/i.test(r.carrier || '')) : usable;
  return pool.sort((a, b) => Number(a.rate) - Number(b.rate))[0] || null;
}
function serviceName(service) {
  const s = String(service || '');
  if (/ground\s*advantage/i.test(s)) return 'Standard shipping';
  if (/priority\s*express/i.test(s)) return 'Express shipping';
  if (/priority/i.test(s)) return 'Priority shipping';
  return 'Standard shipping';
}

/**
 * Live quote for a delivery address. Returns { shipmentId, rateId, service, serviceName, cents, days } or throws.
 * address: { name, street, street2, city, state, zip, phone, email } (any missing street → quote by ZIP only).
 */
export async function quoteRate(env, s, address, lines, timeoutMs = 8000) {
  const from = shipFrom(s); if (!from) throw new Error('Ship-from address is not set.');
  const to = { name: address.name || 'Customer', street1: address.street || address.ship_street || '', street2: address.street2 || address.ship_street2 || '',
    city: address.city || address.ship_city || '', state: address.state || address.ship_state || '', zip: address.zip || address.ship_zip || '', country: 'US',
    phone: address.phone || '', email: address.email || '' };
  if (!to.zip) throw new Error('No ZIP code.');
  const sh = await ep(env, 'POST', '/shipments', { shipment: {
    from_address: from, to_address: to,
    parcel: { ...parcelDims(s), weight: parcelWeightOz(s, lines) },
    options: { label_format: 'PNG', label_size: '4x6' },
  } }, timeoutMs);
  const rate = pickRate(sh.rates);
  if (!rate) throw new Error(sh.messages?.[0]?.message || 'No shipping rate was offered for this address.');
  const days = Math.trunc(Number(rate.delivery_days ?? rate.est_delivery_days)) || null;
  return { shipmentId: sh.id, rateId: rate.id, service: rate.service, serviceName: serviceName(rate.service), cents: Math.round(Number(rate.rate) * 100), days };
}

function labelFrom(sh) {
  const rate = sh.selected_rate || {};
  return {
    pngUrl: sh.postage_label?.label_url || null,
    pdfUrl: sh.postage_label?.label_pdf_url || null,
    trackingNumber: sh.tracking_code || sh.tracker?.tracking_code || null,
    trackerId: sh.tracker?.id || null,
    etaDate: sh.tracker?.est_delivery_date ? String(sh.tracker.est_delivery_date).slice(0, 10) : null,
    service: rate.service || null, cents: rate.rate != null ? Math.round(Number(rate.rate) * 100) : null, shipmentId: sh.id,
  };
}
// A PDF copy of the label (for the shop printer and single-label printing). The image copy is kept for "Print all".
async function withPdf(env, lab) {
  if (lab.pdfUrl || !lab.shipmentId) return lab;
  try { const sh = await ep(env, 'GET', `/shipments/${encodeURIComponent(lab.shipmentId)}/label?file_format=PDF`, null, 20000); return { ...lab, pdfUrl: sh.postage_label?.label_pdf_url || null }; }
  catch { return lab; }
}

/** Buys the label for a quoted shipment. Returns { pngUrl, pdfUrl, trackingNumber, trackerId, etaDate, service, cents, shipmentId }. */
export async function buyLabel(env, shipmentId, rateId) {
  let sh;
  try { sh = await ep(env, 'POST', `/shipments/${encodeURIComponent(shipmentId)}/buy`, { rate: { id: rateId } }, 25000); }
  catch (e) {
    // The purchase may have gone through even if the answer was lost (time-out) or it was bought before:
    // check the shipment first so a package is never paid for twice.
    try { sh = await ep(env, 'GET', `/shipments/${encodeURIComponent(shipmentId)}`); } catch { throw e; }
    if (!sh?.postage_label) throw e;
  }
  return withPdf(env, labelFrom(sh));
}

export async function getTracker(env, trackerId) { return ep(env, 'GET', `/trackers/${encodeURIComponent(trackerId)}`); }
/** Live tracking for a package shipped by hand with any carrier (tracking number typed in the admin). */
export async function createTracker(env, trackingCode, carrierName) {
  return ep(env, 'POST', '/trackers', { tracker: { tracking_code: trackingCode, ...(carrierName ? { carrier: carrierName } : {}) } });
}
export function serviceLabel(service) { return service ? serviceName(service) : null; }

// Provider names never reach the store staff or customers.
export function plain(msg) {
  return String(msg || '').replace(/easypost|shippo/gi, 'shipping service').replace(/\bUSPS\b/g, 'post office').slice(0, 300);
}

// Tracker status → the store's own words (TRACK_WORDS keys in delivery.js).
const STATUS = { unknown: 'UNKNOWN', pre_transit: 'PRE_TRANSIT', in_transit: 'TRANSIT', out_for_delivery: 'OUT_FOR_DELIVERY', delivered: 'DELIVERED',
  available_for_pickup: 'AVAILABLE_FOR_PICKUP', return_to_sender: 'RETURNED', failure: 'FAILURE', cancelled: 'FAILURE', error: 'FAILURE' };
export function trackerSummary(t) {
  const last = (t?.tracking_details || []).at(-1) || {};
  const loc = last.tracking_location ? [last.tracking_location.city, last.tracking_location.state].filter(Boolean).join(', ') : '';
  return { status: STATUS[t?.status] || 'UNKNOWN', detail: [last.message || t?.status_detail || '', loc].filter(Boolean).join(' — ').slice(0, 300),
    at: last.datetime || t?.updated_at || null, eta: t?.est_delivery_date ? String(t.est_delivery_date).slice(0, 10) : null };
}

/** Schedules a carrier pickup at the ship-from address for one labelled shipment (the driver takes every package that day). */
export async function schedulePickup(env, s, shipmentId, date, count) {
  const from = shipFrom(s); if (!from) throw new Error('Ship-from address is not set.');
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) ? date : new Date().toISOString().slice(0, 10);
  const p = await ep(env, 'POST', '/pickups', { pickup: {
    address: from, shipment: { id: shipmentId }, reference: 'pickup-' + day, is_account_address: false,
    min_datetime: `${day}T10:00:00-06:00`, max_datetime: `${day}T17:00:00-06:00`,
    instructions: `${count || 1} package${count === 1 ? '' : 's'}. ${s.carrier_pickup_note || 'Ask at the store counter.'}`.slice(0, 200),
  } });
  const rate = (p.pickup_rates || []).sort((a, b) => Number(a.rate) - Number(b.rate))[0];
  if (!rate) throw new Error(p.messages?.[0]?.message || 'Pickup is not available for that day. Try the next business day.');
  const bought = await ep(env, 'POST', `/pickups/${encodeURIComponent(p.id)}/buy`, { carrier: rate.carrier, service: rate.service });
  return { id: bought.id, confirmation: bought.confirmation || bought.id, window: { from: bought.min_datetime || p.min_datetime, to: bought.max_datetime || p.max_datetime } };
}

/** One drop-off sheet (scan form) for many labelled shipments: the counter scans one barcode for all of them. */
export async function createDropOffSheet(env, shipmentIds) {
  const f = await ep(env, 'POST', '/scan_forms', { shipments: shipmentIds.map((id) => ({ id })) }, 25000);
  if (!f.form_url) throw new Error(f.message || 'The drop-off sheet is still being made. Try again in a minute.');
  return { id: f.id, url: f.form_url };
}

/** Fetches a label or sheet PDF server-side so the browser only ever sees our own domain. Only the provider's file hosts are allowed. */
export async function fetchDocument(url) {
  let u; try { u = new URL(url); } catch { throw new Error('Bad document link.'); }
  if (u.protocol !== 'https:' || !/(^|\.)easypost(-files)?\.com$|(^|\.)amazonaws\.com$|(^|\.)easypostcdn\.com$/i.test(u.hostname)) throw new Error('Unexpected document host.');
  const r = await fetch(u, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`Could not load the document (${r.status}).`);
  return { body: await r.arrayBuffer(), type: r.headers.get('content-type') || 'application/pdf' };
}

/** Sends a label to the shop's printer (optional; only when a print service key and printer are set). */
export async function sendToPrinter(env, s, pdfUrl, title) {
  const printer = Math.trunc(Number(s.printnode_printer_id));
  if (!env.PRINTNODE_API_KEY || !printer) return { skipped: true };
  const r = await fetch('https://api.printnode.com/printjobs', {
    method: 'POST',
    headers: { Authorization: 'Basic ' + btoa(env.PRINTNODE_API_KEY + ':'), 'Content-Type': 'application/json' },
    body: JSON.stringify({ printerId: printer, title: String(title || 'Shipping label').slice(0, 80), contentType: 'pdf_uri', content: pdfUrl, source: 'store' }),
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) throw new Error(`Printer service answered ${r.status}.`);
  return { ok: true };
}

/** Webhook signature: header "X-Hmac-Signature: hmac-sha256-hex=<hex>" over the raw body, keyed with the webhook secret. */
export async function verifyWebhook(env, raw, header) {
  const secret = env.EASYPOST_WEBHOOK_SECRET;
  if (!secret || !header) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(String(secret).normalize('NFKD')), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(raw)));
  const hex = [...sig].map((b) => b.toString(16).padStart(2, '0')).join('');
  const got = String(header).replace(/^hmac-sha256-hex=/i, '').trim().toLowerCase();
  if (got.length !== hex.length) return false;
  let diff = 0; for (let i = 0; i < hex.length; i++) diff |= hex.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}
