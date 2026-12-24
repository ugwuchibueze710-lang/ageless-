// "Message BDT" in the admin assistant: staff send Black Daddy Tech a message with photos, voice notes,
// screenshots and videos (BDT Site Protocol v1 §3.1). BDT shows the sender's name and "Ageless" on each one,
// and its answers come back to the same person here (POST /api/it/bdt/messages).
import { fail, nowIso, text } from './util.js';
import * as bdt from './bdt.js';

export const LIMITS = { image: 10 * 1024 * 1024, audio: 20 * 1024 * 1024, video: 50 * 1024 * 1024 };
const MAX_FILES = 10, MAX_TEXT = 5000;
const REF_RE = /^[A-Za-z0-9._-]{1,60}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAMES = { image: 'Photos', audio: 'Voice notes', video: 'Videos' };
const NOT_CONNECTED = "Black Daddy Tech isn't connected to this admin yet, so messages can't be sent right now.";

export const remoteId = (id) => 'ag_help_' + id;
const parse = (s) => { try { const v = JSON.parse(s || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
const seesAll = (me) => me.kind === 'developer';
const roleOf = (me) => (me.kind === 'main' ? 'owner' : me.kind === 'developer' ? 'developer' : me.role === 'owner' ? 'owner' : 'employee');

async function mineOr404(env, me, id) {
  const row = await env.DB.prepare('SELECT * FROM help_messages WHERE id = ?').bind(id).first();
  if (!row || (row.staff_id !== me.id && !seesAll(me))) fail(404, 'Message not found.');
  return row;
}

/** Answers from BDT to this person's messages are unread until they open the Message tab. */
export async function unread(env, me) {
  const r = await env.DB.prepare(`SELECT COUNT(*) AS n FROM bdt_messages b JOIN help_messages h ON b.reply_to = 'ag_help_' || h.id
    WHERE b.read_at IS NULL AND h.staff_id = ?`).bind(me.id).first();
  return r?.n || 0;
}

export async function conversation(env, me) {
  const link = await bdt.getLink(env);
  const sent = (seesAll(me)
    ? await env.DB.prepare('SELECT * FROM help_messages ORDER BY id DESC LIMIT 60').all()
    : await env.DB.prepare('SELECT * FROM help_messages WHERE staff_id = ? ORDER BY id DESC LIMIT 60').bind(me.id).all()).results;
  const ids = sent.map((m) => remoteId(m.id));
  const replies = ids.length
    ? (await env.DB.prepare(`SELECT * FROM bdt_messages WHERE reply_to IN (${ids.map(() => '?').join(',')}) ORDER BY id DESC LIMIT 100`).bind(...ids).all()).results
    : [];
  await env.DB.prepare(`UPDATE bdt_messages SET read_at = ? WHERE read_at IS NULL AND reply_to IN (SELECT 'ag_help_' || id FROM help_messages WHERE staff_id = ?)`).bind(nowIso(), me.id).run();
  const items = [
    // An 'opener' only holds a conversation BDT started; there is nothing of theirs to show.
    ...sent.filter((m) => m.status !== 'opener').map((m) => ({ kind: 'out', id: m.id, by: m.staff_name, mine: m.staff_id === me.id, body: m.body, at: m.created_at, status: m.status, error: m.error || null,
      files: parse(m.files).map((f) => ({ ref: f.ref, kind: f.kind, name: f.name, size: f.size, status: f.status })) })),
    ...replies.map((r) => ({ kind: 'in', id: r.id, body: r.body || '', at: r.sent_at || r.received_at,
      files: parse(r.files).map((f) => ({ ref: f.ref, kind: f.kind, name: f.filename || f.ref, url: `/api/admin/help/reply-file/${r.id}/${encodeURIComponent(f.ref)}` })) })),
  ].sort((a, b) => String(a.at).localeCompare(String(b.at)));
  return { connected: !!link, items };
}

/** BDT writes to the store's owner first (BDT Admin → Message owners). Returns what its message hangs on, or null when the owner has no account yet. */
export async function openForOwner(env) {
  const owner = await env.DB.prepare("SELECT id, name FROM staff WHERE kind = 'main' AND active = 1").first();
  if (!owner) return null;
  const row = await env.DB.prepare("INSERT INTO help_messages (staff_id, staff_name, status, created_at) VALUES (?, ?, 'opener', ?) RETURNING id").bind(owner.id, owner.name || '', nowIso()).first();
  return remoteId(row.id);
}

/** A message right after BDT answered this person continues that conversation in BDT. */
async function threadFor(env, me) {
  const reply = await env.DB.prepare(`SELECT b.remote_id, b.received_at FROM bdt_messages b JOIN help_messages h ON b.reply_to = 'ag_help_' || h.id
    WHERE h.staff_id = ? ORDER BY b.id DESC LIMIT 1`).bind(me.id).first();
  if (!reply || !UUID_RE.test(reply.remote_id || '') || Date.parse(reply.received_at) < Date.now() - 3 * 864e5) return null;
  const last = await env.DB.prepare('SELECT created_at FROM help_messages WHERE staff_id = ? ORDER BY id DESC LIMIT 1').bind(me.id).first();
  return !last || String(last.created_at) < String(reply.received_at) ? reply.remote_id : null;
}

export async function send(env, me, b, origin) {
  if (!(await bdt.getLink(env))) fail(503, NOT_CONNECTED);
  const body = text(b.body, MAX_TEXT);
  const list = Array.isArray(b.files) ? b.files : [];
  if (list.length > MAX_FILES) fail(400, `Attach up to ${MAX_FILES} files.`);
  const files = [], seen = new Set();
  for (const f of list) {
    const ref = String(f?.ref || ''), kind = f?.kind, size = Number(f?.size);
    if (!REF_RE.test(ref) || seen.has(ref)) fail(400, 'One of the attachments is not valid. Remove it and add it again.');
    if (!LIMITS[kind]) fail(400, 'Only photos, voice notes and videos can be attached.');
    if (!(size > 0)) fail(400, 'One of the attachments is empty.');
    if (size > LIMITS[kind]) fail(413, `${NAMES[kind]} can be up to ${LIMITS[kind] / 1048576} MB.`);
    seen.add(ref);
    files.push({ ref, kind, name: text(f.name, 120).replace(/[\r\n]/g, ' ') || ref, size, status: 'pending' });
  }
  if (!body && !files.length) fail(400, 'Write a message or add a photo, voice note or video.');
  const page = text(b.page, 300).replace(/[\r\n]/g, '');
  const now = nowIso(), inReplyTo = await threadFor(env, me);
  const row = await env.DB.prepare(`INSERT INTO help_messages (staff_id, staff_name, body, files, page, status, created_at) VALUES (?, ?, ?, ?, ?, 'sending', ?) RETURNING id`)
    .bind(me.id, me.name || me.email || 'Staff', body, JSON.stringify(files), page || null, now).first();
  let r;
  try {
    r = await bdt.callBdt(env, '/api/connect/messages', {
      id: remoteId(row.id), from: { name: me.name || me.email || 'Staff', role: roleOf(me) }, subject: null, body,
      pageUrl: origin + '/admin/' + (page.startsWith('#') ? page : ''), sentAt: now, inReplyTo,
      attachments: files.map((f) => ({ ref: f.ref, kind: f.kind })),
    }, 15000);
  } catch (e) { r = { status: 0, data: { error: String(e?.message || e) } }; }
  if (r.skipped || !r.data?.id || r.status >= 300 || r.status < 200) {
    // Nothing usable reached BDT: forget it here too, so the person can simply press Send again.
    await env.DB.prepare('DELETE FROM help_messages WHERE id = ?').bind(row.id).run();
    fail(502, r.skipped ? NOT_CONNECTED : "Black Daddy Tech couldn't be reached just now. Your message is still here; press Send again in a minute.", { detail: String(r.data?.error || r.status).slice(0, 200) });
  }
  await env.DB.prepare('UPDATE help_messages SET bdt_id = ?, status = ? WHERE id = ?').bind(String(r.data.id), files.length ? 'uploading' : 'sent', row.id).run();
  return { id: row.id, upload: files.map((f) => f.ref) };
}

/** One attachment, streamed straight through to BDT. The browser sends the file's SHA-256, which BDT checks. */
export async function upload(env, me, id, ref, request) {
  const row = await mineOr404(env, me, id);
  if (!row.bdt_id) fail(409, 'This message was not sent yet.');
  const files = parse(row.files), f = files.find((x) => x.ref === ref);
  if (!f) fail(404, 'Attachment not found.');
  if (f.status === 'sent') return { ok: true, duplicate: true };
  const sha = String(request.headers.get('x-file-sha256') || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sha)) fail(400, 'The file checksum is missing. Reload the page and try again.');
  const len = Number(request.headers.get('content-length'));
  if (!(len > 0)) fail(411, 'The file size is missing.');
  if (len > LIMITS[f.kind]) fail(413, `${NAMES[f.kind]} can be up to ${LIMITS[f.kind] / 1048576} MB.`);
  if (!request.body) fail(400, 'The file is empty.');
  const r = await bdt.putFile(env, `/api/connect/messages/${encodeURIComponent(row.bdt_id)}/files/${encodeURIComponent(ref)}`, request.body, len, sha, f.name);
  const ok = r.status === 200 || r.status === 201;
  const fresh = parse((await env.DB.prepare('SELECT files FROM help_messages WHERE id = ?').bind(row.id).first())?.files);
  for (const x of fresh) if (x.ref === ref) { x.status = ok ? 'sent' : 'failed'; x.error = ok ? undefined : String(r.data?.error || r.skipped || `error ${r.status}`).slice(0, 200); }
  const status = fresh.every((x) => x.status === 'sent') ? 'sent' : fresh.some((x) => x.status === 'failed') ? 'partial' : 'uploading';
  await env.DB.prepare('UPDATE help_messages SET files = ?, status = ? WHERE id = ?').bind(JSON.stringify(fresh), status, row.id).run();
  if (!ok) fail(r.status === 413 || r.status === 415 || r.status === 507 ? r.status : 502, String(r.data?.error || "The file didn't reach Black Daddy Tech. Try again."));
  return { ok: true };
}

/** A photo, audio or video BDT attached to an answer, fetched from BDT with a signed request. */
export async function replyFile(env, me, id, ref) {
  const r = await env.DB.prepare(`SELECT b.remote_id, b.files, h.staff_id FROM bdt_messages b LEFT JOIN help_messages h ON b.reply_to = 'ag_help_' || h.id WHERE b.id = ?`).bind(id).first();
  if (!r || (r.staff_id !== me.id && !seesAll(me)) || !UUID_RE.test(r.remote_id || '')) fail(404, 'File not found.');
  const f = parse(r.files).find((x) => x.ref === ref);
  if (!f || !REF_RE.test(ref)) fail(404, 'File not found.');
  const res = await bdt.getFile(env, `/api/connect/messages/${r.remote_id}/files/${encodeURIComponent(ref)}`);
  if (!res || !res.ok) fail(502, "This file couldn't be loaded from Black Daddy Tech.");
  const type = /^(image|audio|video)\/[a-z0-9.+-]+$/i.test(f.mime || '') ? f.mime : 'application/octet-stream';
  return new Response(res.body, { headers: { 'Content-Type': type, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': 'inline', 'Content-Security-Policy': "default-src 'none'; sandbox" } });
}
