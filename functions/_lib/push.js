// Payment alerts on the owner's phone (Chrome web push).
// Natan (and staff he gave full access) tap "Turn on payment alerts" once in the admin and allow notifications.
// After that his phone shows an alert 7 days and 2 days before the website bill is due, and once a day while it is overdue.
// The bill itself always comes from Black Daddy Tech (/api/connect/billing); nothing here guesses a price or a date.
// No setup in Cloudflare: the VAPID key pair is made on first use and kept in D1, encrypted with TOKEN_KEY (like the BDT secret).
import { nowIso, money } from './util.js';
import * as bdt from './bdt.js';

const enc = new TextEncoder();
const b64u = (u8) => btoa(String.fromCharCode(...new Uint8Array(u8))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => { s = String(s).replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); };
const concat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
async function hmac(key, data) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}

// Push services the site will talk to (Chrome/Android, Firefox, Safari/iPhone, Edge). Nothing else.
const PUSH_HOST = /^https:\/\/(fcm\.googleapis\.com|android\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*notify\.windows\.com)\//i;
export const okEndpoint = (u) => typeof u === 'string' && u.length < 1000 && PUSH_HOST.test(u);

// Who gets payment alerts: Natan and staff with full access. Never the developer, never limited employees.
export const billPayer = (st) => st.kind === 'main' || (st.role === 'owner' && st.kind !== 'developer');

// ---------- VAPID keys ----------
async function vapid(env) {
  let row = await env.DB.prepare('SELECT public_key, private_enc FROM push_keys WHERE id = 1').first();
  if (!row) {
    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const pub = b64u(await crypto.subtle.exportKey('raw', kp.publicKey));
    const jwk = JSON.stringify(await crypto.subtle.exportKey('jwk', kp.privateKey));
    await env.DB.prepare('INSERT OR IGNORE INTO push_keys (id, public_key, private_enc, created_at) VALUES (1, ?, ?, ?)')
      .bind(pub, await bdt.encrypt(env, jwk), nowIso()).run();
    row = await env.DB.prepare('SELECT public_key, private_enc FROM push_keys WHERE id = 1').first(); // another request may have won the race
  }
  return row;
}
export async function publicKey(env) { return (await vapid(env)).public_key; }

async function vapidHeader(env, endpoint) {
  const v = await vapid(env);
  const key = await crypto.subtle.importKey('jwk', JSON.parse(await bdt.decrypt(env, v.private_enc)), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: env.SITE_URL || 'https://agelessevv.com' })));
  const sig = b64u(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${head}.${claims}`)));
  return `vapid t=${head}.${claims}.${sig}, k=${v.public_key}`;
}

// ---------- message encryption (RFC 8291, aes128gcm) ----------
async function encryptPayload(sub, payload) {
  const uaPublic = unb64u(sub.p256dh), authSecret = unb64u(sub.auth);
  const local = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', local.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, local.privateKey, 256));
  const ikm = await hmac(await hmac(authSecret, shared), concat(enc.encode('WebPush: info\0'), uaPublic, asPublic, new Uint8Array([1])));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, concat(enc.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, concat(enc.encode('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12);
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, concat(enc.encode(payload), new Uint8Array([2]))));
  const header = new Uint8Array(21); header.set(salt, 0); new DataView(header.buffer).setUint32(16, 4096); header[20] = asPublic.length;
  return concat(header, asPublic, ct);
}

/** Sends one notification. Returns true when the push service took it. Dead subscriptions are removed. */
export async function sendOne(env, sub, msg) {
  try {
    const res = await fetch(sub.endpoint, {
      method: 'POST',
      headers: { 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: String(msg.ttl || 86400), Urgency: 'high',
        Authorization: await vapidHeader(env, sub.endpoint) },
      body: await encryptPayload(sub, JSON.stringify(msg)),
      signal: AbortSignal.timeout(8000),
    });
    if (res.status === 404 || res.status === 410) { await env.DB.prepare('DELETE FROM push_subs WHERE id = ?').bind(sub.id).run(); return false; }
    if (res.status >= 400) {
      await env.DB.prepare('UPDATE push_subs SET fails = fails + 1, last_error = ? WHERE id = ?').bind(`HTTP ${res.status}`, sub.id).run();
      return false;
    }
    await env.DB.prepare('UPDATE push_subs SET fails = 0, last_error = NULL, last_ok_at = ? WHERE id = ?').bind(nowIso(), sub.id).run();
    return true;
  } catch (e) {
    await env.DB.prepare('UPDATE push_subs SET fails = fails + 1, last_error = ? WHERE id = ?').bind(String(e).slice(0, 200), sub.id).run().catch(() => {});
    return false;
  }
}

/** Phones that get payment alerts (only active bill payers). */
export async function payerSubs(env, staffId) {
  const q = `SELECT ps.* FROM push_subs ps JOIN staff st ON st.id = ps.staff_id
    WHERE st.active = 1 AND (st.kind = 'main' OR (st.role = 'owner' AND st.kind != 'developer'))${staffId ? ' AND st.id = ?' : ''}`;
  const s = env.DB.prepare(q);
  return (await (staffId ? s.bind(staffId) : s).all()).results;
}

// ---------- the words on the phone ----------
function dateText(iso, lang) {
  try { return new Date(iso).toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' }); } catch { return String(iso).slice(0, 10); }
}
function whenText(d, lang) {
  if (lang === 'he') return d === 0 ? 'היום' : d === 1 ? 'מחר' : `בעוד ${d} ימים`;
  return d === 0 ? 'today' : d === 1 ? 'tomorrow' : `in ${d} days`;
}
export function billMessage(kind, b, lang) {
  const amt = b.plan && b.plan.totalCents != null ? money(b.plan.totalCents) : '', due = dateText(b.dueDate, lang), d = b.daysUntilDue;
  const he = lang === 'he';
  const base = { url: '/admin/#/billing', lang: he ? 'he' : 'en', dir: he ? 'rtl' : 'ltr', tag: 'ageless-bill' };
  if (kind === 'late') return { ...base, sticky: true,
    title: he ? 'חשבון האתר באיחור' : 'Website bill is overdue',
    body: he ? `חשבון האתר של Ageless${amt ? ` בסך ${amt}` : ''} היה לתשלום ב-${due}. לחץ כאן כדי לשלם בניהול החנות.`
      : `Your Ageless website bill${amt ? ` of ${amt}` : ''} was due on ${due}. Tap here to pay it in the store admin.` };
  if (kind === 'due2') return { ...base, sticky: true,
    title: he ? 'חשבון האתר לתשלום בקרוב' : 'Website bill due soon',
    body: he ? `חשבון האתר${amt ? ` בסך ${amt}` : ''} לתשלום ${whenText(d, lang)} (${due}). לחץ כאן כדי לשלם.`
      : `Your website bill${amt ? ` of ${amt}` : ''} is due ${whenText(d, lang)} (${due}). Tap here to pay it.` };
  if (kind === 'due7') return { ...base,
    title: he ? 'תזכורת: חשבון האתר' : 'Reminder: website bill',
    body: he ? `חשבון האתר${amt ? ` בסך ${amt}` : ''} לתשלום ב-${due}.` : `Your website bill${amt ? ` of ${amt}` : ''} is due on ${due}.` };
  return { ...base, tag: 'ageless-test',
    title: he ? 'התראות תשלום פועלות' : 'Payment alerts are on',
    body: he ? 'הטלפון הזה יקבל התראה כשחשבון האתר מתקרב או באיחור.' : 'This phone will get an alert when the website bill is coming up or overdue.' };
}

// ---------- the check ----------
function chicagoNow() {
  const d = new Date();
  return { day: d.toLocaleDateString('en-CA', { timeZone: 'America/Chicago' }), hour: Number(d.toLocaleString('en-US', { timeZone: 'America/Chicago', hour: 'numeric', hour12: false })) % 24 };
}
/** Which alert (if any) the bill calls for right now. */
export function alertFor(b) {
  if (!b || !b.on || b.state === 'paid' || typeof b.daysUntilDue !== 'number') return null;
  const d = b.daysUntilDue;
  if (d < 0) return 'late';                 // overdue (also when autopay failed)
  if (b.autopay) return null;               // autopay pays it on the day
  if (d <= 2) return 'due2';
  if (d <= 7) return 'due7';
  return null;
}

/**
 * Looks at the bill and sends the alert it calls for, once per due date (overdue: once a day).
 * Runs in the background when BDT checks the site (every 15 minutes), when the admin opens the bill,
 * and right after someone turns alerts on. Alerts go out between 9 AM and 8 PM store time, except
 * right after alerts were turned on (now=true). Never throws.
 */
export async function billingAlerts(env, { now = false, billing = null } = {}) {
  try {
    const t = nowIso();
    if (!now) {
      const r = await env.DB.prepare(`INSERT INTO push_sent (k, at) VALUES ('last_check', ?) ON CONFLICT(k) DO UPDATE SET at = excluded.at WHERE push_sent.at < ?`)
        .bind(t, new Date(Date.now() - 25 * 60e3).toISOString()).run();
      if (!r.meta || !r.meta.changes) return; // checked less than 25 minutes ago
    }
    const subs = await payerSubs(env);
    if (!subs.length) return;
    let b = billing;
    if (!b) {
      const r = await bdt.callBdt(env, '/api/connect/billing', { action: 'status' });
      if (r.skipped || r.status >= 400 || !r.data) return;
      b = r.data;
    }
    const kind = alertFor(b); if (!kind) return;
    const c = chicagoNow();
    if (!now && (c.hour < 9 || c.hour >= 20)) return;
    const key = kind === 'late' ? `late:${b.dueDate}:${c.day}` : `${kind}:${b.dueDate}`;
    const claim = await env.DB.prepare('INSERT OR IGNORE INTO push_sent (k, at) VALUES (?, ?)').bind(key, t).run();
    if (!claim.meta || !claim.meta.changes) return; // already sent
    let sent = 0;
    for (const s of subs) if (await sendOne(env, s, billMessage(kind, b, s.lang))) sent++;
    if (!sent) await env.DB.prepare('DELETE FROM push_sent WHERE k = ?').bind(key).run(); // try again next check
    if (Math.random() < 0.05) await env.DB.prepare("DELETE FROM push_sent WHERE k != 'last_check' AND at < ?").bind(new Date(Date.now() - 90 * 864e5).toISOString()).run();
  } catch (e) {
    console.error('[push] billing alerts failed', String(e));
  }
}
