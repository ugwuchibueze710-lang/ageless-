// Ageless admin — single-page app (no framework). All user data is escaped before rendering.
(function () {
  'use strict';
  var app = document.getElementById('app'), me = null, PL = {};
  function can(p) { return !!(me && me.perms && me.perms.indexOf(p) >= 0); }
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function money(c) { return '$' + (Number(c || 0) / 100).toFixed(2); }
  function dollars(c) { return c == null || c === '' ? '' : (Number(c) / 100).toFixed(2); }
  function when(iso) { if (!iso) return ''; var d = new Date(iso); return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }); }
  var STATUS = { pending_payment: 'Pending payment', paid: 'Paid', processing: 'Processing', awaiting_approval: 'Awaiting customer approval', ready_for_pickup: 'Ready for pickup',
    shipped: 'Shipped — on its way', completed: 'Completed', canceled: 'Canceled', refunded: 'Refunded', payment_failed: 'Payment failed', expired: 'Expired' };
  function prettyDay(d) { var t = new Date(d + 'T12:00:00Z'); return isNaN(t) ? d : t.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' }); }
  function ymd(t) { return t.getFullYear() + '-' + ('0' + (t.getMonth() + 1)).slice(-2) + '-' + ('0' + t.getDate()).slice(-2); }
  function addBusinessDays(n) { var t = new Date(); while (n > 0) { t.setDate(t.getDate() + 1); if (t.getDay() !== 0 && t.getDay() !== 6) n--; } return ymd(t); }
  // Ship an order (first=true) or change its delivery day later. The customer gets an email with the item photos and the day.
  function etaModal(o, id, first) {
    var def = o.eta_date || addBusinessDays(Number(o.delivery_days) || 4), today = ymd(new Date());
    var m = modal('<h2>' + (first ? 'Mark shipped' : 'Change delivery date') + '</h2>' +
      '<p class="muted small">' + (first ? 'The customer gets an email with a photo of each item and the day it arrives.' : 'The customer gets an email with the new day.') + '</p>' +
      '<form class="form" id="etaf"><label>Customer gets it on<input type="date" name="eta_date" required min="' + today + '" value="' + esc(def) + '"></label>' +
      '<p class="muted small" id="etaPretty"></p>' +
      '<label>Message to the customer (optional)<input name="eta_note" maxlength="200" value="' + esc(o.eta_note || '') + '" placeholder="e.g. Delivered by USPS, usually by 5 PM"></label>' +
      '<label>Carrier (optional)<input name="carrier" value="' + esc(o.tracking_carrier || '') + '" placeholder="USPS, UPS, FedEx…"></label><label>Tracking number (optional)<input name="tracking" value="' + esc(o.tracking_number || '') + '"></label>' +
      '<div class="row"><button class="btn primary">' + (first ? 'Mark shipped & email customer' : 'Save & email customer') + '</button><button type="button" class="btn" data-close>Cancel</button></div></form>');
    var f = $('#etaf', m), pretty = function () { $('#etaPretty', m).textContent = f.eta_date.value ? 'Email will say: Arriving ' + prettyDay(f.eta_date.value) : ''; };
    f.eta_date.oninput = pretty; pretty();
    f.onsubmit = function (e) {
      e.preventDefault();
      var body = { eta_date: f.eta_date.value, eta_note: f.eta_note.value, carrier: f.carrier.value, tracking: f.tracking.value };
      if (first) body.status = 'shipped';
      act(f.querySelector('.primary'), api('/admin/orders/' + o.id + (first ? '/status' : '/eta'), { method: 'POST', body: body }), first ? 'Marked shipped — customer emailed' : 'Delivery date updated — customer emailed').then(function () { m.remove(); viewOrder(id); });
    };
  }
  function statusBadge(s) { var cls = { paid: 'b-ok', processing: 'b-warn', awaiting_approval: 'b-warn', ready_for_pickup: 'b-ok', shipped: 'b-ok', completed: '', canceled: 'b-bad', refunded: 'b-bad', payment_failed: 'b-bad', pending_payment: '' }[s] || ''; return '<span class="badge ' + cls + '">' + esc(STATUS[s] || s) + '</span>'; }
  function fulBadge(f) { return f === 'pickup' ? '<span class="badge b-pickup">In-store pickup</span>' : '<span class="badge b-shipping">Home delivery</span>'; }

  var toastT;
  function toast(msg, err) { var t = $('#toast'); t.textContent = msg; t.className = 'toast on' + (err ? ' err' : ''); clearTimeout(toastT); toastT = setTimeout(function () { t.className = 'toast'; }, 3200); }

  function api(path, opts) {
    opts = opts || {};
    var h = { 'X-Ageless-Admin': '1' };
    if (opts.body && !(opts.body instanceof FormData)) { h['Content-Type'] = 'application/json'; opts.body = JSON.stringify(opts.body); }
    return fetch('/api' + path, { method: opts.method || 'GET', headers: h, body: opts.body, credentials: 'same-origin' }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (r.status === 401 && ['/admin/login', '/admin/setup', '/admin/me'].indexOf(path) < 0) { me = null; go('#/login'); throw new Error(j.error || 'Please log in.'); }
        if (r.status >= 500 && window.AG_REPORT) window.AG_REPORT({ kind: 'failed_request', message: (opts.method || 'GET') + ' ' + path.split('?')[0] + ' → ' + r.status + ' ' + (j.error || ''), route: (opts.method || 'GET') + ' /api' + path.split('?')[0], status: r.status });
        if (!r.ok) { var e = new Error(j.error || 'Something went wrong.'); e.data = j; throw e; }
        return j;
      });
    });
  }
  function go(h) { if (location.hash === h) route(); else location.hash = h; }
  function busy(btn, on) { if (!btn) return; btn.disabled = on; if (on) { btn.dataset.t = btn.textContent; btn.textContent = 'Working…'; } else if (btn.dataset.t) btn.textContent = btn.dataset.t; }
  function act(btn, p, ok) { busy(btn, true); return p.then(function (r) { busy(btn, false); if (ok) toast(ok); return r; }).catch(function (e) { busy(btn, false); toast(e.message, true); throw e; }); }
  function jsonList(v) { try { var a = JSON.parse(v || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
  // Before saving: run the contradiction check (instant rules + AI review when available). If it finds problems, show them with fixes.
  function checkedSave(btn, kind, data, save, extra) {
    busy(btn, true);
    return api('/admin/check', { method: 'POST', body: Object.assign({ kind: kind, data: data }, extra || {}) }).catch(function () { return { issues: [] }; }).then(function (r) {
      busy(btn, false);
      if (!r.issues || !r.issues.length) return act(btn, save());
      return new Promise(function (resolve) {
        var bad = r.issues.some(function (i) { return i.level === 'error'; });
        var m = modal('<h2>' + (bad ? 'Hold on — this setup contradicts itself' : 'Before you save') + '</h2>' +
          '<ul class="issues">' + r.issues.map(function (i, n) { return '<li class="' + esc(i.level) + '"><b>' + (i.level === 'error' ? '⛔ ' : '⚠️ ') + esc(i.message) + '</b>' + (i.fix ? '<br><span class="muted small">Suggestion: ' + esc(i.fix) + '</span>' : '') +
            (i.patch ? '<br><button type="button" class="btn small" data-fix="' + n + '">Apply this fix</button>' : '') + '</li>'; }).join('') + '</ul>' +
          (r.ai ? '<p class="muted small">Checked by the assistant' + (r.aiNote ? ': ' + esc(r.aiNote) : '') + '</p>' : '') +
          '<div class="row"><button class="btn" data-close>Go back & edit</button><button class="btn ' + (bad ? 'danger' : 'primary') + '" id="anyway">Save anyway</button></div>');
        m.addEventListener('click', function (e) {
          var fx = e.target.closest('[data-fix]');
          if (fx) { var p = r.issues[+fx.dataset.fix].patch; Object.keys(p).forEach(function (k) { data[k] = p[k]; }); fx.textContent = 'Fix applied ✓'; fx.disabled = true; }
          if (e.target.closest('[data-close]')) resolve(null);
        });
        $('#anyway', m).onclick = function () { m.remove(); act(btn, save()).then(resolve, function () { resolve(null); }); };
      });
    });
  }
  function modal(html) {
    var m = document.createElement('div'); m.className = 'modal'; m.innerHTML = '<div class="sheet">' + html + '</div>';
    m.addEventListener('click', function (e) { if (e.target === m || e.target.closest('[data-close]')) m.remove(); });
    document.body.appendChild(m); return m;
  }

  // ---------------- boot / routing ----------------
  function setNav(name) {
    $$('[data-nav]').forEach(function (a) { a.classList.toggle('on', a.dataset.nav === name); });
    $$('[data-perm]').forEach(function (a) { a.hidden = !can(a.dataset.perm); });
  }
  function shell(on) { $('#top').hidden = !on; $('#tabbar').hidden = !on; $('#aiFab').hidden = !on; if (!on) { $('#aiPanel').hidden = true; $('#billBar').hidden = true; $('#billBar').innerHTML = ''; BILL = { at: 0, p: null }; } }

  // ---------------- AI assistant ----------------
  var AI = { msgs: [], status: null };
  try { AI.msgs = JSON.parse(sessionStorage.getItem('ag-ai') || '[]'); } catch (e) { AI.msgs = []; }
  function aiSave() { try { sessionStorage.setItem('ag-ai', JSON.stringify(AI.msgs.slice(-30))); } catch (e) {} }
  function aiRender() {
    var log = $('#aiLog');
    log.innerHTML = (AI.msgs.length ? '' : '<div class="ai-msg a">Hi ' + esc(me ? me.name.split(' ')[0] : '') + '! I can look things up and make changes for you — sales, prices, quantities, orders, settings, the website banner, staff. I always show you exactly what I\'ll change and wait for you to tap Confirm.\n\nTry: “What sold today?”, “Put keychains 50% off until Sunday”, “Which items are out of stock?”</div>') +
      AI.msgs.map(function (m, i) {
        if (m.role === 'sys') return '<div class="ai-msg sys">' + esc(m.content) + '</div>';
        var body = esc(m.content); if (m.role !== 'user') body = body.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/^#+\s*/gm, '');
        var h = '<div class="ai-msg ' + (m.role === 'user' ? 'u' : 'a') + '">' + body + '</div>';
        if (m.proposals && m.proposals.length) {
          var risky = m.proposals.some(function (p) { return p.risk; });
          h += '<div class="ai-props"><h4>' + (m.done ? (m.done === 'applied' ? '✓ Applied' : 'Not applied') : 'Ready to change') + '</h4><ol>' + m.proposals.map(function (p) { return '<li>' + esc(p.summary) + (p.risk ? '<span class="risk">⚠ ' + esc(p.risk) + '</span>' : '') + (p.result ? '<span class="' + (p.result.ok ? 'muted' : 'risk') + ' small"> — ' + (p.result.ok ? 'done' : esc(p.result.error)) + '</span>' : '') + '</li>'; }).join('') + '</ol>' +
            (m.done ? '' : (risky ? '<label class="check"><input type="checkbox" data-sure="' + i + '"> Yes, I\'m sure — I understand the warning above</label>' : '') +
              '<div class="row"><button class="btn primary small" data-apply="' + i + '">Confirm</button><button class="btn small" data-skip="' + i + '">Don\'t do it</button></div>') + '</div>';
        }
        return h;
      }).join('');
    log.scrollTop = log.scrollHeight;
  }
  function aiOpen(v) {
    $('#aiPanel').hidden = !v;
    if (!v) { clearInterval(HP.poll); HP.poll = null; if (HP.rec) hpStopRec(true); return; }
    $('#aiTabs').hidden = !can('ai');
    var t = HP.tab; if (!t) { try { t = localStorage.getItem('ag-ai-tab'); } catch (e) {} }
    aiTab(t === 'ai' && can('ai') ? 'ai' : 'help');
  }
  function aiAsk(q) {
    AI.msgs.push({ role: 'user', content: q }); aiSave(); aiRender();
    var t = document.createElement('div'); t.className = 'ai-typing'; t.textContent = 'Thinking…'; $('#aiLog').appendChild(t); $('#aiLog').scrollTop = 1e9;
    $('#aiSend').disabled = true;
    var hist = AI.msgs.filter(function (m) { return m.role === 'user' || m.role === 'assistant' || m.role === 'sys'; }).map(function (m) { return { role: m.role === 'user' ? 'user' : 'assistant', content: m.role === 'sys' ? '[note] ' + m.content : m.content }; });
    api('/admin/ai/chat', { method: 'POST', body: { messages: hist } }).then(function (r) {
      AI.msgs.push({ role: 'assistant', content: r.reply || '', proposals: r.proposals || [] });
    }).catch(function (e) { AI.msgs.push({ role: 'sys', content: 'Assistant error: ' + e.message }); })
      .then(function () { $('#aiSend').disabled = false; aiSave(); aiRender(); });
  }
  function aiInit() {
    $('#aiFab').onclick = function () { aiOpen(true); };
    $('#aiX').onclick = function () { aiOpen(false); };
    $('#aiClear').onclick = function () { AI.msgs = []; aiSave(); aiRender(); };
    $('#aiForm').onsubmit = function (e) { e.preventDefault(); var q = $('#aiQ').value.trim(); if (!q) return; $('#aiQ').value = ''; aiAsk(q); };
    $('#aiQ').onkeydown = function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#aiForm').requestSubmit(); } };
    $('#aiLog').addEventListener('click', function (e) {
      var ap = e.target.closest('[data-apply]'), sk = e.target.closest('[data-skip]');
      if (sk) { var m0 = AI.msgs[+sk.dataset.skip]; m0.done = 'skipped'; AI.msgs.push({ role: 'sys', content: 'You chose not to apply those changes.' }); aiSave(); aiRender(); return; }
      if (!ap) return;
      var i = +ap.dataset.apply, m = AI.msgs[i], sure = $('[data-sure="' + i + '"]');
      if (m.proposals.some(function (p) { return p.risk; }) && !(sure && sure.checked)) { toast('Tick "Yes, I\'m sure" first — this includes a risky change.', true); return; }
      act(ap, api('/admin/ai/apply', { method: 'POST', body: { sure: !!(sure && sure.checked), actions: m.proposals.map(function (p) { return { method: p.method, path: p.path, body: p.body }; }) } })).then(function (r) {
        r.results.forEach(function (x, n) { m.proposals[n].result = x; });
        var ok = r.results.length === m.proposals.length && r.results.every(function (x) { return x.ok; });
        m.done = ok ? 'applied' : 'partial';
        AI.msgs.push({ role: 'sys', content: ok ? 'Applied: ' + m.proposals.map(function (p) { return p.summary; }).join('; ') : 'Some changes failed: ' + r.results.filter(function (x) { return !x.ok; }).map(function (x) { return x.error; }).join('; ') });
        aiSave(); aiRender(); route();
      });
    });
  }
  // ---------------- Message BDT (second tab of the assistant) ----------------
  // Text, photos, voice notes, screenshots and videos go straight to Black Daddy Tech with the sender's name.
  // Answers from Black Daddy Tech show up in the same tab.
  var HP = { files: [], items: [], connected: true, busy: false, rec: null, tab: null, poll: null, pending: {}, peekAt: 0 };
  var HP_LIMIT = { image: 10485760, audio: 20971520, video: 52428800 };
  var HP_TOO_BIG = { image: 'Photos can be up to 10 MB.', audio: 'Voice notes can be up to 20 MB.', video: 'Videos can be up to 50 MB. Try a shorter clip.' };
  var HP_ICON = { image: '🖼', audio: '🎤', video: '🎬' };
  var HP_DESKTOP = !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia) && !/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
  var HP_MIC = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
  function hpSize(n) { return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; }
  function hpClock(s) { return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2); }
  function hpKind(type) { return /^image\//.test(type) ? 'image' : /^video\//.test(type) ? 'video' : /^audio\//.test(type) ? 'audio' : null; }
  function aiTab(t) {
    if (t === 'ai' && !can('ai')) t = 'help';
    HP.tab = t; try { localStorage.setItem('ag-ai-tab', t); } catch (e) {}
    $$('[data-aitab]').forEach(function (b) { var on = b.dataset.aitab === t; b.classList.toggle('on', on); b.setAttribute('aria-selected', on ? 'true' : 'false'); });
    $('#aiPaneAi').hidden = t !== 'ai'; $('#aiPaneHelp').hidden = t !== 'help'; $('#aiClear').hidden = t !== 'ai';
    $('#aiTitle').textContent = t === 'ai' ? '✦ Personal assistant' : 'Message Black Daddy Tech';
    $('#aiSub').textContent = '';
    clearInterval(HP.poll); HP.poll = null;
    if (t === 'ai') {
      aiRender(); $('#aiQ').focus();
      if (!AI.status) api('/admin/ai/status').then(function (r) { AI.status = r; }).catch(function () {});
      if (AI.status && !AI.status.configured) $('#aiSub').textContent = 'not set up yet';
    } else {
      hpRender(); hpLoad(); HP.poll = setInterval(function () { if (!$('#aiPanel').hidden && !HP.busy) hpLoad(true); }, 20000);
    }
  }
  function hpLoad(quiet) {
    return api('/admin/help').then(function (r) { HP.items = r.items || []; HP.connected = r.connected !== false; hpBadge(0); hpRender(); })
      .catch(function (e) { if (!quiet) toast(e.message, true); });
  }
  // A small dot on the Assistant button when Black Daddy Tech answered (checked at most once a minute).
  function hpPeek() {
    if (!me || Date.now() - HP.peekAt < 60000) return;
    HP.peekAt = Date.now();
    api('/admin/help?peek=1').then(function (r) { hpBadge(r.unread || 0); }).catch(function () {});
  }
  function hpBadge(n) { var f = $('#aiFab'); if (f) f.classList.toggle('has-new', n > 0); }
  function hpFileLine(f, url) {
    var label = esc(f.name || f.ref) + (f.size ? ' · ' + hpSize(f.size) : '');
    if (url && f.kind === 'image') return '<a class="hp-media" href="' + esc(url) + '" target="_blank" rel="noopener"><img src="' + esc(url) + '" alt="' + esc(f.name || 'Photo') + '" loading="lazy"></a>';
    if (url && f.kind === 'audio') return '<audio class="hp-media" controls preload="none" src="' + esc(url) + '"></audio>';
    if (url && f.kind === 'video') return '<video class="hp-media" controls preload="metadata" playsinline src="' + esc(url) + '"></video>';
    var st = f.status === 'failed' ? ' <span class="risk">not sent</span>' : f.status === 'pending' ? ' <span class="muted">sending…</span>' : '';
    return '<div class="hp-file"><span aria-hidden="true">' + HP_ICON[f.kind] + '</span> <span class="notr">' + label + '</span>' + st + '</div>';
  }
  function hpRender() {
    var log = $('#hpLog'); if (!log) return;
    var h = '<div class="ai-msg a hp-intro"><span>Send Black Daddy Tech a message: type it, record a voice note, or add photos, a screenshot or a video.</span> <span>It reaches them right away with your name, and their answer shows up here.</span></div>';
    if (!HP.connected) h += '<p class="alert small">Black Daddy Tech isn\'t connected to this admin yet, so messages can\'t be sent right now.</p>';
    HP.items.forEach(function (m) {
      var files = (m.files || []).map(function (f) { return hpFileLine(f, m.kind === 'in' ? f.url : (HP.pending[m.id] && HP.pending[m.id].urls[f.ref]) || null); }).join('');
      if (m.kind === 'in') {
        h += '<div class="ai-msg a hp-m"><div class="hp-by">Black Daddy Tech</div>' + (m.body ? '<div class="notr hp-body">' + esc(m.body) + '</div>' : '') + files + '<div class="hp-meta notr">' + esc(when(m.at)) + '</div></div>';
        return;
      }
      var st = { sending: 'Sending…', uploading: 'Sending files…', sent: 'Sent', partial: 'Some files didn\'t send', failed: 'Not sent' }[m.status] || '';
      var retry = (m.status === 'partial' || m.status === 'uploading') && HP.pending[m.id] && !HP.busy ? ' <button type="button" class="link" data-hpretry="' + m.id + '">Try again</button>' : '';
      h += '<div class="ai-msg u hp-m">' + (!m.mine && m.by ? '<div class="hp-by notr">' + esc(m.by) + '</div>' : '') + (m.body ? '<div class="notr hp-body">' + esc(m.body) + '</div>' : '') + files +
        '<div class="hp-meta"><span class="notr">' + esc(when(m.at)) + '</span> · <span class="' + (m.status === 'sent' ? '' : 'risk') + '">' + st + '</span>' + retry + '</div></div>';
    });
    log.innerHTML = h; log.scrollTop = log.scrollHeight;
  }
  function hpChips() {
    $('#hpChips').innerHTML = HP.files.map(function (f, i) {
      var pic = f.kind === 'image' ? '<img src="' + f.url + '" alt="">' : f.kind === 'video' ? '<video src="' + f.url + '" muted playsinline preload="metadata"></video>' : '<span class="hp-chip-ico" aria-hidden="true">🎤</span>';
      return '<div class="hp-chip">' + pic + '<span class="hp-chip-t"><b>' + { image: 'Photo', audio: 'Voice note', video: 'Video' }[f.kind] + '</b><span class="notr">' + (f.label ? esc(f.label) + ' · ' : '') + hpSize(f.blob.size) + '</span></span>' +
        (f.kind === 'audio' ? '<audio controls src="' + f.url + '"></audio>' : '') + '<button type="button" class="hp-chip-x" data-hprm="' + i + '" aria-label="Remove">×</button></div>';
    }).join('');
  }
  function hpAdd(blob, kind, name, label) {
    if (HP.files.length >= 10) { toast('You can attach up to 10 files to one message.', true); return; }
    if (!blob || !blob.size) { toast('That file is empty.', true); return; }
    if (blob.size > HP_LIMIT[kind]) { toast(HP_TOO_BIG[kind], true); return; }
    HP.files.push({ ref: 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), kind: kind, blob: blob, name: name || kind, url: URL.createObjectURL(blob), label: label || '' });
    hpChips();
  }
  // Big phone photos are made smaller (2000 px, JPEG) so they send fast; other files are sent as they are.
  function hpShrink(file) {
    return new Promise(function (done) {
      if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size < 600 * 1024) return done(file);
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        var w = img.naturalWidth, h = img.naturalHeight, s = Math.min(1, 2000 / Math.max(w, h)), c = document.createElement('canvas');
        c.width = Math.round(w * s); c.height = Math.round(h * s);
        var g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        c.toBlob(function (b) { done(b && b.size < file.size ? b : file); }, 'image/jpeg', 0.86);
      };
      img.onerror = function () { URL.revokeObjectURL(url); done(file); };
      img.src = url;
    });
  }
  function hpPick(input) {
    var list = Array.prototype.slice.call(input.files || []); input.value = '';
    list.reduce(function (p, f) {
      return p.then(function () {
        var k = hpKind(f.type) || (/\.(heic|heif)$/i.test(f.name) ? 'image' : null);
        if (!k) { toast('Only photos, voice notes and videos can be attached.', true); return; }
        return (k === 'image' ? hpShrink(f) : Promise.resolve(f)).then(function (b) { hpAdd(b, k, b === f ? f.name : f.name.replace(/\.\w+$/, '') + '.jpg'); });
      });
    }, Promise.resolve());
  }
  function hpTools(off) { ['#hpPhoto', '#hpVoice', '#hpShot', '#hpVideo', '#hpScreenRec', '#hpSend'].forEach(function (s) { $(s).disabled = off; }); }
  // Voice notes (microphone) and screen recordings (computer only), both with MediaRecorder.
  function hpRecord(what) {
    if (HP.rec || HP.busy) return;
    var md = navigator.mediaDevices, audio = what === 'audio';
    var start = audio ? md.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }) : md.getDisplayMedia({ video: { frameRate: 15 }, audio: false });
    start.then(function (stream) {
      var types = audio ? ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'] : ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'];
      var type = types.filter(function (t) { return MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t); })[0] || '';
      var opts = type ? { mimeType: type } : {};
      if (audio) opts.audioBitsPerSecond = 64000; else opts.videoBitsPerSecond = 1500000;
      var mr = new MediaRecorder(stream, opts), parts = [], t0 = Date.now(), max = audio ? 300 : 180;
      var rec = HP.rec = { mr: mr, cancel: false, timer: 0 };
      mr.ondataavailable = function (e) { if (e.data && e.data.size) parts.push(e.data); };
      mr.onstop = function () {
        stream.getTracks().forEach(function (t) { t.stop(); });
        clearInterval(rec.timer); HP.rec = null; $('#hpRec').hidden = true; hpTools(false);
        if (rec.cancel || !parts.length) return;
        var mime = String(mr.mimeType || type || (audio ? 'audio/webm' : 'video/webm')).split(';')[0];
        var ext = /mp4/.test(mime) ? (audio ? 'm4a' : 'mp4') : /ogg/.test(mime) ? 'ogg' : 'webm';
        hpAdd(new Blob(parts, { type: mime }), audio ? 'audio' : 'video', (audio ? 'voice-note.' : 'screen-recording.') + ext, hpClock(Math.round((Date.now() - t0) / 1000)));
      };
      stream.getTracks().forEach(function (t) { t.onended = function () { if (mr.state === 'recording') mr.stop(); }; });
      mr.start(1000);
      $('#hpRecWhat').textContent = audio ? 'Recording voice note' : 'Recording your screen';
      $('#hpRecT').textContent = '0:00'; $('#hpRec').hidden = false; hpTools(true);
      rec.timer = setInterval(function () {
        var s = Math.round((Date.now() - t0) / 1000); $('#hpRecT').textContent = hpClock(s) + ' / ' + hpClock(max);
        if (s >= max && mr.state === 'recording') mr.stop();
      }, 500);
    }).catch(function (e) {
      if (e && e.name === 'NotAllowedError') toast(audio ? 'The microphone is blocked for this site. Allow it in your browser settings, then try again.' : 'Screen recording was cancelled.', true);
      else toast(audio ? 'This browser can\'t record voice notes. Record one on your phone and add it with Video or Photo instead.' : 'Screen recording isn\'t available in this browser.', true);
    });
  }
  function hpStopRec(cancel) { if (!HP.rec) return; HP.rec.cancel = cancel; if (HP.rec.mr.state === 'recording') HP.rec.mr.stop(); }
  // Screenshot (computer): the person picks this tab or window, the panel steps aside, one frame is taken.
  function hpScreenshot() {
    if (HP.rec || HP.busy) return;
    var panel = $('#aiPanel');
    navigator.mediaDevices.getDisplayMedia({ video: true, audio: false, preferCurrentTab: true }).then(function (stream) {
      var v = document.createElement('video'); v.muted = true; v.playsInline = true; v.srcObject = stream;
      panel.hidden = true;
      return v.play().then(function () { return new Promise(function (r) { setTimeout(r, 450); }); }).then(function () {
        var c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight;
        c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
        stream.getTracks().forEach(function (t) { t.stop(); });
        panel.hidden = false;
        return new Promise(function (r) { c.toBlob(r, 'image/jpeg', 0.9); });
      }).then(function (b) { hpAdd(b, 'image', 'screenshot.jpg', ''); }, function (e) { stream.getTracks().forEach(function (t) { t.stop(); }); panel.hidden = false; throw e; });
    }).catch(function (e) { panel.hidden = false; if (!(e && e.name === 'NotAllowedError')) toast('The screenshot didn\'t work in this browser. Take one with your keyboard and add it with Photo.', true); });
  }
  function hpHash(blob) {
    return blob.arrayBuffer().then(function (b) { return crypto.subtle.digest('SHA-256', b); })
      .then(function (d) { return Array.prototype.map.call(new Uint8Array(d), function (x) { return ('0' + x.toString(16)).slice(-2); }).join(''); });
  }
  // One file at a time, with a progress line (videos can take a while on a phone).
  function hpUpload(id, f, sha, n, total) {
    return new Promise(function (ok, bad) {
      var x = new XMLHttpRequest();
      x.open('PUT', '/api/admin/help/' + id + '/files/' + encodeURIComponent(f.ref));
      x.setRequestHeader('X-Ageless-Admin', '1'); x.setRequestHeader('Content-Type', 'application/octet-stream'); x.setRequestHeader('X-File-Sha256', sha);
      x.upload.onprogress = function (e) { if (e.lengthComputable) $('#aiSub').textContent = 'Sending file ' + n + ' of ' + total + ' · ' + Math.round(e.loaded / e.total * 100) + '%'; };
      x.onload = function () { var j = {}; try { j = JSON.parse(x.responseText); } catch (e) {} if (x.status >= 200 && x.status < 300) ok(j); else bad(new Error(j.error || 'The file didn\'t send.')); };
      x.onerror = function () { bad(new Error('The connection dropped while sending a file.')); };
      x.send(f.blob);
    });
  }
  function hpUploadAll(id) {
    var p = HP.pending[id], todo = p.files.filter(function (f) { return !p.done[f.ref]; }), i = 0, failed = 0, lastErr = null;
    function next() {
      if (i >= todo.length) return Promise.resolve();
      var f = todo[i]; i++;
      return hpUpload(id, f, p.sha[f.ref], i, todo.length).then(function () { p.done[f.ref] = true; }, function (e) { failed++; lastErr = e; }).then(next);
    }
    return next().then(function () { $('#aiSub').textContent = ''; if (!failed) { delete HP.pending[id]; } return { failed: failed, error: lastErr }; });
  }
  function hpSend(e) {
    e.preventDefault();
    if (HP.busy || HP.rec) return;
    var body = $('#hpQ').value.trim(), files = HP.files.slice();
    if (!body && !files.length) { toast('Write a message or add a photo, voice note or video first.', true); return; }
    HP.busy = true; busy($('#hpSend'), true); hpTools(true);
    var sha = {};
    Promise.all(files.map(function (f) { return hpHash(f.blob).then(function (h) { sha[f.ref] = h; }); })).then(function () {
      return api('/admin/help', { method: 'POST', body: { body: body, page: location.hash, files: files.map(function (f) { return { ref: f.ref, kind: f.kind, name: f.name, size: f.blob.size }; }) } });
    }).then(function (r) {
      var urls = {}; files.forEach(function (f) { urls[f.ref] = f.url; });
      HP.pending[r.id] = { files: files, sha: sha, done: {}, urls: urls };
      $('#hpQ').value = ''; HP.files = []; hpChips();
      return hpLoad(true).then(function () { return files.length ? hpUploadAll(r.id) : { failed: 0 }; });
    }).then(function (res) {
      if (res.failed) toast((res.error ? res.error.message + ' ' : '') + 'Tap Try again under your message.', true); else toast('Sent to Black Daddy Tech');
    }).catch(function (e) { toast(e.message, true); })
      .then(function () { HP.busy = false; busy($('#hpSend'), false); hpTools(false); hpLoad(true); });
  }
  function hpInit() {
    $$('[data-aitab]').forEach(function (b) { b.onclick = function () { aiTab(b.dataset.aitab); }; });
    $('#hpForm').onsubmit = hpSend;
    $('#hpQ').onkeydown = function (e) { if (e.key === 'Enter' && !e.shiftKey && HP_DESKTOP) { e.preventDefault(); $('#hpForm').requestSubmit(); } };
    $('#hpPhoto').onclick = function () { $('#hpPhotoIn').click(); };
    $('#hpVideo').onclick = function () { $('#hpVideoIn').click(); };
    $('#hpPhotoIn').onchange = function () { hpPick(this); };
    $('#hpVideoIn').onchange = function () { hpPick(this); };
    $('#hpVoice').onclick = function () { hpRecord('audio'); };
    $('#hpScreenRec').onclick = function () { hpRecord('screen'); };
    $('#hpShot').onclick = hpScreenshot;
    $('#hpRecStop').onclick = function () { hpStopRec(false); };
    $('#hpRecCancel').onclick = function () { hpStopRec(true); };
    $('#hpVoice').hidden = !HP_MIC;
    $('#hpShot').hidden = $('#hpScreenRec').hidden = !(HP_DESKTOP && window.MediaRecorder);
    if (!HP_DESKTOP) $('#hpShot').hidden = true;
    $('#hpHint').hidden = HP_DESKTOP;
    $('#hpChips').addEventListener('click', function (e) {
      var x = e.target.closest('[data-hprm]'); if (!x) return;
      var f = HP.files.splice(+x.dataset.hprm, 1)[0]; if (f) URL.revokeObjectURL(f.url); hpChips();
    });
    $('#hpLog').addEventListener('click', function (e) {
      var r = e.target.closest('[data-hpretry]'); if (!r || HP.busy) return;
      var id = +r.dataset.hpretry; HP.busy = true; hpRender();
      hpUploadAll(id).then(function (res) { toast(res.failed ? (res.error ? res.error.message : 'Some files still didn\'t send.') : 'Sent to Black Daddy Tech', !!res.failed); })
        .then(function () { HP.busy = false; hpLoad(true); });
    });
  }
  function route() {
    $$('.modal').forEach(function (m) { m.remove(); });
    var h = location.hash.replace(/^#/, '') || '/';
    var parts = h.split('?')[0].split('/').filter(Boolean);
    if (parts[0] === 'join') { shell(false); return viewJoin(); }
    if (parts[0] === 'welcome') { shell(false); return viewWelcome(); }
    if (!me) {
      return api('/admin/me').then(function (r) { me = r.staff; PL = r.permLabels || {}; $('#whoName').textContent = me.name + ' · ' + (me.kind === 'developer' ? 'developer' : me.role === 'owner' ? 'owner' : 'employee'); route(); })
        .catch(function () { shell(false); api('/admin/bootstrap').then(function (b) { b.needsSetup ? viewSetup(b) : viewLogin(b); }); });
    }
    shell(true);
    hpPeek();
    var v = parts[0] || 'home';
    setNav(v === 'more' ? 'more' : v);
    billBar(v);
    window.scrollTo(0, 0);
    app.innerHTML = '<p class="muted center pad">Loading…</p>';
    var views = { home: viewHome, orders: parts[1] ? function () { viewOrder(parts[1]); } : viewOrders, products: parts[1] ? function () { viewProduct(parts[1]); } : viewProducts,
      shipping: function () { if (window.JCC_SHIP) window.JCC_SHIP.view(app); else viewOrders(); },
      stock: viewStock, categories: viewCategories, settings: viewSettings, staff: parts[1] ? function () { viewActivity(parts[1]); } : viewStaff, activity: function () { viewActivity(null); }, outbox: viewOutbox, more: viewMore, log: viewLog, it: viewIt, billing: viewBilling };
    var need = { shipping: 'orders', orders: 'orders', products: 'products', stock: 'stock', categories: 'products', settings: 'settings', staff: 'staff', activity: 'staff', outbox: 'orders', log: 'staff' }[v];
    if (need && !can(need)) { app.innerHTML = '<p class="alert">You don\'t have access to this page. Ask the owner if you need it.</p>'; return; }
    (views[v] || viewHome)();
  }
  aiInit();
  hpInit();
  // The Shipping page (shipping.js) uses the same helpers as the rest of the admin.
  window.JCC_ADMIN = { api: api, esc: esc, toast: toast, modal: modal, go: go, can: can, act: act };
  // language switch (English / Hebrew) — anywhere a [data-lang-toggle] button appears
  function langLabels() { $$('[data-lang-toggle]').forEach(function (b) { var t = ADMIN_I18N.lang === 'he' ? 'English' : 'עברית'; if (b.textContent !== t) b.textContent = t; }); }
  document.addEventListener('click', function (e) { if (!e.target.closest('[data-lang-toggle]')) return; ADMIN_I18N.set(ADMIN_I18N.lang === 'he' ? 'en' : 'he'); langLabels(); if ($('#guide') || $('.login.card .notr-page')) route(); });
  new MutationObserver(langLabels).observe(document.body, { childList: true, subtree: true });
  langLabels();
  window.addEventListener('hashchange', route);
  $('#logoutBtn').addEventListener('click', function () { api('/admin/logout', { method: 'POST' }).finally(function () { me = null; go('#/login'); }); });

  // ---------------- login / setup ----------------
  // Natan's login: his name is fixed (no email to type), he only enters his password.
  // Everyone else uses "Staff login" (email + password).
  function viewLogin(b) {
    var m = b && b.main, staffMode = !m || /staff=1/.test(location.hash);
    var head = '<div class="login card"><button class="link lang-toggle notr" data-lang-toggle type="button"></button><img class="logo" src="/assets/img/logo-sm.png" alt="Ageless">';
    if (!staffMode) {
      app.innerHTML = head + '<h1 class="center">Hello ' + esc(m.first) + '</h1>' +
        (m.ready ? '<p class="muted center">Type your password to open the store admin.</p>' +
          '<form class="form" id="f"><label>Name<input name="username" class="notr" value="' + esc(m.name) + '" readonly autocomplete="username" tabindex="-1"></label>' +
          '<label>Password<input name="password" type="password" autocomplete="current-password" required autofocus></label>' +
          '<button class="btn primary big">Log in</button></form>' +
          '<p class="muted small center">You stay logged in on this device until you tap Log out.</p>'
          : '<p class="alert">Your account is ready, but you haven\'t made your password yet. Open the special link Israel sent you to make it.</p>') +
        '<p class="center"><a href="#/login?staff=1" class="small">Staff login (employees)</a></p></div>';
      if (m.ready) $('#f').addEventListener('submit', function (e) {
        e.preventDefault(); var f = e.target;
        act(f.querySelector('button'), api('/admin/login', { method: 'POST', body: { main: true, password: f.password.value } })).then(function () { me = null; go('#/'); });
      });
      return;
    }
    app.innerHTML = head + '<h1 class="center">Staff login</h1>' +
      '<form class="form" id="f"><label>Email<input name="email" type="email" autocomplete="username" required></label>' +
      '<label>Password<input name="password" type="password" autocomplete="current-password" required></label>' +
      '<button class="btn primary big">Log in</button></form>' +
      (m ? '<p class="center"><a href="#/login" class="small">← Back to ' + esc(m.first) + '\'s login</a></p>' : '') + '</div>';
    $('#f').addEventListener('submit', function (e) {
      e.preventDefault(); var f = e.target;
      act(f.querySelector('button'), api('/admin/login', { method: 'POST', body: { email: f.email.value, password: f.password.value } })).then(function () { me = null; go('#/'); });
    });
  }
  // The private link Israel sends Natan: he makes his password once, then he's in.
  function viewWelcome() {
    var t = (location.hash.match(/[?&]t=([^&]+)/) || [])[1] || '';
    var head = '<div class="login card"><button class="link lang-toggle notr" data-lang-toggle type="button"></button><img class="logo" src="/assets/img/logo-sm.png" alt="Ageless">';
    app.innerHTML = head + '<p class="muted center">Checking your link…</p></div>';
    api('/admin/main-setup?t=' + encodeURIComponent(t)).then(function (r) {
      if (!r.ok) { app.innerHTML = head + '<h1 class="center">This link doesn\'t work anymore</h1><p class="alert">It was already used, or it is more than 7 days old. Ask Israel to send you a new one.</p><p class="center"><a href="#/login">Go to login</a></p></div>'; return; }
      app.innerHTML = head + '<h1 class="center">Hello ' + esc(r.first) + '</h1>' +
        '<p class="center">' + (r.reset ? 'Make a new password for your store admin.' : 'Welcome to your store admin! Make a password now. You only do this once.') + '</p>' +
        '<ol class="small guide-steps notr">' + L('<li>Think of a password you will remember. It needs <b>at least 10 letters or numbers</b>.</li><li>Type it in both boxes below.</li><li>Tap <b>Save my password</b>. If your phone or computer asks "Save password?", tap <b>Save</b>, so you never have to type it again.</li>',
          '<li>תחשוב על סיסמה שתזכור. היא צריכה <b>לפחות 10 אותיות או מספרים</b>.</li><li>כותבים אותה בשתי התיבות למטה.</li><li>לוחצים <b>שמירת הסיסמה שלי</b>. אם הטלפון או המחשב שואלים "לשמור סיסמה?", לוחצים <b>שמירה</b>, וכך לא צריך להקליד אותה שוב אף פעם.</li>') + '</ol>' +
        '<form class="form" id="f"><label>Name<input name="username" class="notr" value="' + esc(r.name) + '" readonly autocomplete="username" tabindex="-1"></label>' +
        '<label>New password<input name="password" type="password" minlength="10" required autocomplete="new-password"></label>' +
        '<label>Type it again<input name="password2" type="password" minlength="10" required autocomplete="new-password"></label>' +
        '<button class="btn primary big">Save my password</button></form></div>';
      $('#f').addEventListener('submit', function (e) {
        e.preventDefault(); var f = e.target;
        if (f.password.value !== f.password2.value) { toast('The two passwords are not the same. Type them again.', true); return; }
        act(f.querySelector('button'), api('/admin/main-setup', { method: 'POST', body: { token: t, password: f.password.value } }), 'Password saved. Welcome!').then(function () { me = null; history.replaceState(null, '', '/admin/#/'); route(); });
      });
    }).catch(function () { app.innerHTML = head + '<p class="alert">Something went wrong. Check your internet and open the link again.</p></div>'; });
  }
  function viewSetup(b) {
    app.innerHTML = '<div class="login card"><button class="link lang-toggle notr" data-lang-toggle type="button"></button><img class="logo" src="/assets/img/logo-sm.png" alt="Ageless"><h1 class="center">Create the owner account</h1>' +
      (b.setupKeyConfigured ? '' : '<p class="alert bad">The server has no setup key yet (ADMIN_SETUP_KEY). Ask your developer to add it.</p>') +
      '<p class="muted small">This only works once. Use the setup key your developer gave you.</p>' +
      '<form class="form" id="f"><label>Setup key<input name="setupKey" required autocomplete="off"></label>' +
      '<label>Your name<input name="name" required></label><label>Email<input name="email" type="email" required autocomplete="username"></label>' +
      '<label>Password (10+ characters)<input name="password" type="password" minlength="10" required autocomplete="new-password"></label>' +
      '<button class="btn primary big">Create account</button></form></div>';
    $('#f').addEventListener('submit', function (e) {
      e.preventDefault(); var f = e.target;
      act(f.querySelector('button'), api('/admin/setup', { method: 'POST', body: { setupKey: f.setupKey.value.trim(), name: f.name.value, email: f.email.value, password: f.password.value } }), 'Welcome!').then(function () { go('#/'); });
    });
  }


  // ---------------- first-login guide (Natan) ----------------
  // Written so anyone can follow it: one small action per step. English and Hebrew are full
  // hand-written sentences (class "notr" keeps the word-by-word translator off them).
  function L(en, he) { return window.ADMIN_I18N && ADMIN_I18N.lang === 'he' ? he : en; }
  function guideOn() { return (me.kind === 'main' && !me.guide_done) || /guide=1/.test(location.hash); }
  function guideCard(d) {
    if (!guideOn()) return '';
    var sq = d && d.square && d.square.connected;
    var steps1 = L([
      'Tap the button <b>Open Settings</b> below.',
      'Find the box called <b>Square payments</b>.',
      'Tap <b>Connect Square</b>.',
      'Square\'s own page opens. Log in with the <b>same email and password you use for your Square app</b>.',
      'Square asks if the Ageless website may use your account. Tap <b>Allow</b>.',
      'You come back here and it says <b>Connected</b>. That\'s it!'
    ], [
      'לוחצים על הכפתור <b>פתח הגדרות</b> למטה.',
      'מוצאים את המלבן שכתוב עליו <b>תשלומי Square</b>.',
      'לוחצים על <b>חיבור Square</b>.',
      'נפתח הדף של Square. נכנסים עם <b>אותו אימייל ואותה סיסמה שבהם אתה נכנס לאפליקציית Square</b>.',
      'Square שואל אם מותר לאתר של Ageless להשתמש בחשבון שלך. לוחצים <b>אישור</b> (Allow).',
      'חוזרים לכאן, ורואים שכתוב <b>מחובר</b>. זהו, סיימת!'
    ]);
    var steps2 = L([
      'Tap the button <b>Open Staff</b> below.',
      'Tap <b>+ Employee access</b>.',
      'Type the worker\'s name, for example <b>Kirill</b>.',
      'Choose what they may do: tap <b>Choose what they can do</b> and put a check in the boxes. A good start is <b>See and update orders…</b> and <b>Change quantities</b>. Leave <b>Refund and cancel orders</b> empty if you don\'t want them giving money back.',
      'Tap <b>Create invite link</b>.',
      'Tap <b>Copy link</b> (on a phone you can tap <b>Share…</b>).',
      'Send the link to Kirill in a text message or on WhatsApp.',
      'Kirill opens the link, types his name, makes his own password and taps <b>Create my login</b>. Next time, he opens the admin and taps <b>Staff login</b>.'
    ], [
      'לוחצים על הכפתור <b>פתח צוות</b> למטה.',
      'לוחצים על <b>+ גישת עובדים</b>.',
      'כותבים את השם של העובד, למשל <b>קיריל</b>.',
      'בוחרים מה מותר לו לעשות: לוחצים על <b>בחרו מה הם יכולים לעשות</b> ומסמנים וי בתיבות. התחלה טובה: <b>צפייה ועדכון של הזמנות…</b> ו<b>שינוי כמויות</b>. אם אתה לא רוצה שהעובד יחזיר כסף ללקוחות, אל תסמן את <b>החזרים וביטול הזמנות</b>.',
      'לוחצים על <b>יצירת קישור הזמנה</b>.',
      'לוחצים על <b>העתקת הקישור</b> (בטלפון אפשר ללחוץ <b>שיתוף…</b>).',
      'שולחים את הקישור לקיריל בהודעת SMS או בוואטסאפ.',
      'קיריל פותח את הקישור, כותב את השם שלו, בוחר סיסמה משלו ולוחץ <b>יצירת הכניסה שלי</b>. בפעם הבאה הוא נכנס לניהול ולוחץ על <b>כניסת צוות</b>.'
    ]);
    var li = function (a) { return '<ol class="guide-steps">' + a.map(function (x) { return '<li>' + x + '</li>'; }).join('') + '</ol>'; };
    return '<div class="card guide notr" id="guide"><h2>' + L('Start here: 2 things to do first', 'מתחילים כאן: 2 דברים לעשות קודם') + '</h2>' +
      '<p>' + L('Do these once. After that the website runs by itself.', 'עושים את זה פעם אחת בלבד. אחרי זה האתר עובד לבד.') + '</p>' +
      '<div class="guide-step"><h3>' + L('Step 1: Connect your Square', 'שלב 1: לחבר את ה-Square שלך') + ' ' + (sq ? '<span class="badge b-ok">' + L('✓ Done', '✓ בוצע') + '</span>' : '') + '</h3>' +
      '<p>' + L('Square is the app you already use to take money at the register. When you connect it, money from website orders goes <b>straight into your Square account</b>, the same way it does at the register.',
        'Square היא האפליקציה שאתה כבר משתמש בה כדי לקבל כסף בקופה. כשמחברים אותה, הכסף מהזמנות באתר נכנס <b>ישר לחשבון ה-Square שלך</b>, בדיוק כמו בקופה.') + '</p>' +
      li(steps1) + '<p><a class="btn primary" href="#/settings">' + L('Open Settings', 'פתח הגדרות') + '</a></p></div>' +
      '<div class="guide-step"><h3>' + L('Step 2: Let your workers in (like Kirill)', 'שלב 2: לתת לעובדים להיכנס (למשל קיריל)') + '</h3>' +
      '<p>' + L('Each worker gets <b>their own login</b>. You choose what they are allowed to do, and you can see everything they do. Nobody can get in unless you send them a link.',
        'כל עובד מקבל <b>כניסה משלו</b>. אתה בוחר מה מותר לו לעשות, ואתה יכול לראות כל מה שהוא עושה. אף אחד לא יכול להיכנס אם לא שלחת לו קישור.') + '</p>' +
      li(steps2) +
      '<p class="small muted">' + L('To stop someone later: open <b>Staff</b> and tap <b>Disable</b> next to their name. To see what they did: tap <b>Activity</b>.',
        'כדי לחסום מישהו בהמשך: פותחים <b>צוות</b> ולוחצים <b>השבתה</b> ליד השם שלו. כדי לראות מה הוא עשה: לוחצים <b>פעילות</b>.') + '</p>' +
      '<p><a class="btn primary" href="#/staff">' + L('Open Staff', 'פתח צוות') + '</a></p></div>' +
      '<p class="small">' + L('One more thing: the website only sells items that have a number in <a href="#/stock">Quantities</a>. Type how many of each item you have.',
        'עוד דבר אחד: האתר מוכר רק מוצרים שיש להם מספר ב<a href="#/stock">כמויות</a>. כותבים כמה יש מכל מוצר.') + '</p>' +
      '<div class="row"><button class="btn" id="guideDone">' + L('I did these. Hide this guide', 'עשיתי את זה. להסתיר את המדריך') + '</button></div></div>';
  }
  function guideHooks() {
    if ($('#guideDone')) $('#guideDone').onclick = function () {
      act(this, api('/admin/guide-done', { method: 'POST' }), L('Guide hidden. You can open it again from More.', 'המדריך הוסתר. אפשר לפתוח אותו שוב מתוך עוד.')).then(function () { me.guide_done = 1; if (/guide=1/.test(location.hash)) go('#/'); else viewHome(); });
    };
  }

  // ---------------- website bill (from Black Daddy Tech) ----------------
  // Natan sees his monthly website bill here. Prices and invoices come from BDT; paying happens on Stripe's page.
  function billDate(iso, short) { return iso ? new Date(iso).toLocaleDateString(ADMIN_I18N.lang === 'he' ? 'he-IL' : 'en-US', { month: short ? 'short' : 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : ''; }
  function billWhen(days) { return days === 0 ? 'today' : days === 1 ? 'tomorrow' : days > 1 ? 'in ' + days + ' days' : (-days) + ' day' + (days === -1 ? '' : 's') + ' late'; }
  // Reminder on Home: from 7 days before the due date (stronger at 2 days), and when overdue. Autopay: a gentle note only.
  // Natan and staff with full access pay the bill. The developer only sees whether it's paid. Other staff see nothing.
  function billPayer() { return me.kind === 'main' || (me.role === 'owner' && me.kind !== 'developer'); }
  function billViewer() { return billPayer() || me.kind === 'developer'; }
  // Payment notice (admin only, never on the public store): a calm card for Natan and staff with full access.
  // On Home from 7 days before the due date. On the other admin pages only once the payment is past due,
  // and he can close it there with "Remind me later" (hidden for the rest of the day). Autopay: a short note on Home only.
  var BILL = { at: 0, p: null };
  function billInfo() {
    if (!BILL.p || Date.now() - BILL.at > 5 * 60e3) { BILL.at = Date.now(); BILL.p = api('/admin/billing').catch(function () { BILL.at = 0; return null; }); }
    return BILL.p;
  }
  function billLaterKey(b) { return 'billLater:' + b.dueDate + ':' + new Date().toDateString(); }
  function billBar(view) {
    var box = $('#billBar'); if (!box) return;
    function hide() { box.hidden = true; box.innerHTML = ''; }
    if (!me || !billPayer()) { hide(); return; }
    billInfo().then(function (b) {
      var cur = location.hash.replace(/^#\/?/, '').split(/[/?]/)[0] || 'home';
      if (cur !== view) return; // the page changed while the bill was loading
      if (!me || !b || !b.on || b.state === 'paid' || typeof b.daysUntilDue !== 'number' || b.daysUntilDue > 7) { hide(); return; }
      var late = b.daysUntilDue < 0, soon = b.daysUntilDue <= 2, auto = b.autopay && !late, home = view === 'home';
      if (view === 'billing' || (!home && (!late || localStorage.getItem(billLaterKey(b))))) { hide(); return; }
      var amt = money(b.plan.totalCents), due = billDate(b.dueDate);
      var head = auto ? 'Autopay is on' : late ? 'Payment reminder' : soon ? 'Payment due soon' : 'Monthly service payment';
      var msg = auto ? 'Your monthly service payment of ' + amt + ' will be charged automatically on ' + due + '.'
        : late ? 'Your monthly service payment of ' + amt + ' was due on ' + due + '. You can pay it securely from the billing page.'
        : b.daysUntilDue <= 1 ? 'Your monthly service payment of ' + amt + ' is due ' + billWhen(b.daysUntilDue) + ' (' + due + ').'
        : 'Your monthly service payment of ' + amt + ' is due on ' + due + '.';
      var cls = auto ? 'b-auto' : late ? 'b-due' : soon ? 'b-soon' : 'b-week';
      box.innerHTML = '<div class="billbar ' + cls + '" role="status"><span class="bn-ico" aria-hidden="true">' + (auto ? '✓' : '🧾') + '</span>' +
        '<span class="bb-txt"><b>' + head + '</b><span>' + msg + '</span></span>' +
        '<span class="bb-acts"><a class="btn small" href="#/billing">' + (auto ? 'View' : 'View and pay') + '</a>' +
        (late && !home ? '<button class="bb-later" type="button">Remind me later</button>' : '') + '</span></div>';
      var later = $('.bb-later', box);
      if (later) later.onclick = function () { try { localStorage.setItem(billLaterKey(b), '1'); } catch (e) {} hide(); };
      box.hidden = false;
    });
  }

  // ---------------- payment reminders on this phone (Chrome web push) ----------------
  // Natan turns them on once per phone (Chrome asks him to Allow). After that the phone gets one short reminder
  // 3 days before the monthly payment is due, and one if it becomes past due. Nothing else.
  var PUSH_OK = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  var IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var STANDALONE = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
  var pushSynced = false;
  function b64Bytes(s) { s = String(s).replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; var r = atob(s), u = new Uint8Array(r.length); for (var i = 0; i < r.length; i++) u[i] = r.charCodeAt(i); return u; }
  function pushSub() {
    if (!PUSH_OK) return Promise.resolve(null);
    return navigator.serviceWorker.getRegistration('/admin/').then(function (r) { return r ? r.pushManager.getSubscription() : null; }).catch(function () { return null; });
  }
  function pushSave(sub) { return api('/admin/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON(), lang: ADMIN_I18N.lang } }); }
  function pushOn() {
    return Promise.resolve(Notification.requestPermission()).then(function (p) {
      if (p !== 'granted') throw new Error(p === 'denied' ? 'Notifications are blocked for this site. Follow the steps on this card to allow them.' : 'Notifications were not allowed. Tap the button again and choose Allow.');
      return Promise.all([navigator.serviceWorker.register('/admin/sw.js', { scope: '/admin/' }).then(function () { return navigator.serviceWorker.ready; }), api('/admin/push/key')]);
    }).then(function (x) {
      var reg = x[0];
      return reg.pushManager.getSubscription().then(function (old) { return old || reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64Bytes(x[1].key) }); });
    }).then(function (sub) { pushSynced = true; return pushSave(sub); });
  }
  function pushCard(box, full) {
    if (!box || !me || !billPayer()) return;
    var head = '<div class="pc-head"><span class="pc-ico">🔔</span><div><b>Payment reminders on this phone</b>';
    function draw(html) {
      box.innerHTML = html ? '<div class="card pushcard">' + html + '</div>' : '';
      $$('[data-push]', box).forEach(function (btn) {
        btn.onclick = function () {
          var a = btn.dataset.push;
          if (a === 'later') { try { localStorage.setItem('pushNotNow', String(Date.now() + 30 * 864e5)); } catch (e) {} return draw(''); }
          if (a === 'on') return act(btn, pushOn(), 'Payment reminders are on for this phone').then(function () { pushCard(box, full); }).catch(function () {});
          if (a === 'test') return act(btn, pushSub().then(function (s) { if (!s) throw new Error('Payment reminders are not on for this phone yet.'); return api('/admin/push/test', { method: 'POST', body: { endpoint: s.endpoint } }); }), 'Test reminder sent. Check your notifications.').catch(function () {});
          if (a === 'off') {
            if (!confirm('Turn off payment reminders on this phone? You will still see the payment notice in the admin.')) return;
            act(btn, pushSub().then(function (s) {
              if (!s) return null;
              return api('/admin/push/unsubscribe', { method: 'POST', body: { endpoint: s.endpoint } }).then(function () { return s.unsubscribe(); });
            }), 'Payment reminders are off for this phone').then(function () { pushCard(box, full); }).catch(function () {});
          }
        };
      });
    }
    var intro = '<p class="muted small">Get a short reminder on this phone a few days before the monthly service payment is due, and one if it becomes past due. Nothing else is sent.</p></div></div>';
    if (IOS && !STANDALONE) return draw(head + intro + '<ol class="small steps"><li>On iPhone, first add the admin to your Home Screen: tap the Share button, then Add to Home Screen.</li><li>Open the admin from the new Ageless Admin icon.</li><li>Tap Turn on payment reminders there, then tap Allow.</li></ol>');
    if (!PUSH_OK) return draw(full ? head + intro + '<p class="small">This browser can\'t show payment reminders. Open the admin in Chrome on your phone to turn them on.</p>' : '');
    if (Notification.permission === 'denied') return draw(head + '<p class="muted small">Notifications are blocked for this site, so payment reminders can\'t reach this phone.</p></div></div>' +
      '<ol class="small steps"><li>In Chrome, tap the icon to the left of agelessevv.com in the address bar.</li><li>Tap Permissions (or Site settings), then Notifications, and choose Allow.</li><li>Come back here and tap Turn on payment reminders.</li></ol>' +
      '<button class="btn primary" data-push="on">Turn on payment reminders</button>');
    pushSub().then(function (sub) {
      if (sub && Notification.permission === 'granted') {
        if (!pushSynced) { pushSynced = true; pushSave(sub).catch(function () {}); } // keeps the store's copy up to date (language, who is logged in)
        if (!full) return draw('');
        return draw(head + '<p class="small ok-t">On. This phone gets a reminder before the monthly service payment is due, and one if it becomes past due.</p></div></div>' +
          '<div class="row"><button class="btn" data-push="test">Send a test reminder</button><button class="btn" data-push="off">Turn off on this phone</button></div>');
      }
      if (!full && localStorage.getItem('pushNotNow') > Date.now()) return draw('');
      draw(head + intro + '<div class="row"><button class="btn primary" data-push="on">Turn on payment reminders</button>' + (full ? '' : '<button class="btn" data-push="later">Not now</button>') + '</div><p class="muted small">Chrome will ask to allow notifications. Tap Allow.</p>');
    });
  }
  function viewBilling() {
    if (!billViewer()) { app.innerHTML = '<p class="alert">Only the store owner can see the website bill.</p>'; return; }
    var q = new URLSearchParams((location.hash.split('?')[1]) || '');
    api('/admin/billing').then(function (b) {
      BILL = { at: Date.now(), p: Promise.resolve(b) };
      var flash = q.get('billing') === 'paid' ? '<div class="alert ok">Thank you! Your payment went through. The invoice appears below in a moment.</div>'
        : q.get('billing') === 'autopay' ? '<div class="alert ok">Autopay is on. Your card will be charged automatically on each due date.</div>'
        : q.get('billing') === 'cancelled' ? '<div class="alert">No payment was made.</div>' : '';
      if (!b.on) {
        app.innerHTML = '<h1>Website bill</h1>' + flash + '<div class="card"><p>' + (b.offline ? 'The bill could not be loaded right now. Please try again later.' : 'There is no bill for this website right now.') + '</p><p class="muted small">Your website is built, hosted and managed by Black Daddy Tech.</p></div>';
        return;
      }
      var late = b.daysUntilDue < 0, st = b.autopay ? ['b-ok', 'Autopay on'] : late ? ['b-bad', b.viewOnly ? 'Not paid' : 'Overdue'] : b.state === 'due_soon' ? ['b-warn', b.viewOnly ? 'Pending' : 'Due ' + billWhen(b.daysUntilDue)] : b.state === 'never_paid' ? ['b-warn', 'Not due yet'] : ['b-ok', 'Paid'];
      var lines = b.plan.lines.map(function (l) { return '<tr><td>' + esc(l.label) + '</td><td class="right">' + money(l.cents) + '</td></tr>'; }).join('');
      var actions = '';
      if (b.viewOnly) actions = '<p class="muted small">View only. The store owner pays this bill from their own login.</p>';
      else if (!b.paymentsReady) actions = '<p class="muted small">Online payment is being set up by Black Daddy Tech. You can pay as soon as it is ready.</p>';
      else if (b.autopay) actions = '<p class="small">Your card is charged automatically on the ' + esc(b.plan.billDayLabel) + ' of every month. You get an invoice by email each time.</p><div class="row"><button class="btn" data-bill="card">Update card</button><button class="btn" data-bill="autopay_off">Turn off autopay</button></div>';
      else {
        actions = (b.canPay ? '<button class="btn primary big" data-bill="pay">Pay ' + money(b.plan.totalCents) + ' now</button>' : '<p class="small">Paid — thank you. The next bill opens on ' + billDate(b.payOpensOn) + '.</p>') +
          '<div class="autobox"><b>Autopay</b><p class="muted small">Save your card once and it is paid automatically on the ' + esc(b.plan.billDayLabel) + ' of every month. Nothing is charged today. You can turn it off any time.</p>' +
          (late || b.daysUntilDue === 0 ? '<p class="muted small">Pay this month\'s bill first, then you can turn on autopay.</p>' : '<button class="btn" data-bill="autopay_on">Turn on autopay</button>') + '</div>';
      }
      var inv = b.invoices && b.invoices.length ? '<table class="simple invtable"><tr><th>Date</th><th>Invoice</th><th>Period</th><th class="right">Amount</th><th></th></tr>' + b.invoices.map(function (i) {
        return '<tr><td>' + billDate(i.paidAt, 1) + '</td><td>' + esc(i.number || (i.source === 'manual' ? 'Paid by hand' : '—')) + '</td><td>' + (i.periodStart ? billDate(i.periodStart, 1) + ' – ' : '') + billDate(i.periodEnd, 1) + '</td><td class="right">' + money(i.amountCents) + ' <span class="badge ' + (i.status === 'paid' ? 'b-ok' : 'b-bad') + '">' + esc(i.status) + '</span></td><td class="right">' +
          (i.pdf ? '<a class="btn small" href="' + esc(i.pdf) + '" target="_blank" rel="noopener">PDF</a> ' : '') + (i.url ? '<a class="btn small" href="' + esc(i.url) + '" target="_blank" rel="noopener">View</a>' : '') + '</td></tr>';
      }).join('') + '</table>' : '<p class="muted">No invoices yet. Your first invoice appears here after your first payment.</p>';
      app.innerHTML = '<h1>Website bill</h1>' + flash +
        '<div class="card billcard"><div class="row between"><div><div class="muted small">Black Daddy Tech · monthly</div><div class="bill-amt">' + money(b.plan.totalCents) + '<span class="muted">/month</span></div></div><span class="badge ' + st[0] + '">' + esc(st[1]) + '</span></div>' +
          '<table class="simple">' + lines + '<tr><td><b>Total</b></td><td class="right"><b>' + money(b.plan.totalCents) + '</b></td></tr></table>' +
          '<p class="bill-due">' + (late ? '<b class="bad">Was due ' + billDate(b.dueDate) + '</b>' : (b.autopay ? 'Next charge <b>' : 'Next due <b>') + billDate(b.dueDate) + '</b> <span class="muted">(' + billWhen(b.daysUntilDue) + ')</span>') + '</p>' + actions + '</div>' +
        (b.viewOnly ? '' : '<div id="pushCard"></div>') +
        '<div class="card"><h2>Invoices</h2>' + inv + '</div>' +
        '<p class="muted small">Payments are handled securely by Stripe. Your card number never touches this website.</p>';
      $$('[data-bill]').forEach(function (btn) {
        btn.onclick = function () {
          var a = btn.dataset.bill;
          if (a === 'autopay_off' && !confirm('Turn off autopay? You will pay each month from this page.')) return;
          act(btn, api('/admin/billing', { method: 'POST', body: { action: a } })).then(function (r) {
            if (r && r.url) location.href = r.url; else { toast('Done'); viewBilling(); }
          }).catch(function (e) { toast(e.message, true); });
        };
      });
      if (!b.viewOnly) pushCard($('#pushCard'), true);
    }).catch(function (e) { app.innerHTML = '<h1>Website bill</h1><p class="alert">' + esc(e.message) + '</p>'; });
  }

  // ---------------- dashboard ----------------
  // Top 5 best sellers (same list the website shows as "Best Sellers", plus units and dollars for staff).
  function topCard(d) {
    var t = d.top || [], max = t.length ? t[0].units : 1;
    return '<div class="card topcard"><div class="row between"><h2>🏆 Top 5 best sellers</h2>' + (can('settings') ? '<a class="small" href="#/settings">' + (d.topPublic ? 'Shown on the website' : 'Hidden from the website') + '</a>' : '<span class="small muted">' + (d.topPublic ? 'Shown on the website' : 'Hidden from the website') + '</span>') + '</div>' +
      (t.length ? '<ol class="tops">' + t.map(function (x, i) {
        return '<li style="--k:' + i + '"><span class="tp-rank r' + (i + 1) + '">' + (i + 1) + '</span>' + (x.image ? '<img src="' + esc(x.image) + '" alt="">' : '<span class="thumb"></span>') +
          '<span class="tp-main"><span class="tp-name">' + esc(x.name) + '</span><span class="tp-bar"><i style="width:' + Math.max(6, Math.round(x.units / max * 100)) + '%"></i></span></span>' +
          '<span class="tp-num"><b>' + x.units + ' sold</b>' + (x.cents != null ? '<span class="muted small">' + money(x.cents) + '</span>' : '') + '</span></li>';
      }).join('') + '</ol><p class="muted small">Counts real paid orders from the last 30 days (older sales fill in if needed). Canceled and refunded orders don\'t count.</p>'
        : '<p class="muted">No sales yet. The first paid orders will show up here and on the website automatically.</p>') + '</div>';
  }
  function viewHome() {
    api('/admin/dashboard').then(function (d) {
      var R = d.revenue;
      function stat(label, x) { return '<div class="stat"><span>' + label + '</span><b>' + money(x.cents) + '</b><span>' + x.n + ' order' + (x.n === 1 ? '' : 's') + '</span></div>'; }
      var open = d.byStatus.filter(function (s) { return ['paid', 'processing', 'awaiting_approval', 'ready_for_pickup'].indexOf(s.status) >= 0; }).reduce(function (t, s) { return t + s.n; }, 0);
      var check = [
        [d.square.connected, d.square.connected ? 'Square connected' + (d.square.location ? ' (' + esc(d.square.location) + ')' : '') : me.kind === 'main' ? 'Square not connected yet — <a href="#/settings">connect it in Settings</a>' : 'Waiting for Natan to connect Square'],
        [d.noQuantity === 0, d.noQuantity ? d.noQuantity + ' product(s) have no quantity yet — <a href="#/stock">set quantities</a> (they cannot be bought until you do)' : 'Every product has a quantity'],
      ];
      if (me.kind === 'developer') check.push([d.email.configured, d.email.configured ? 'Customer emails are on' : 'Customer emails are off (' + d.email.unsent + ' waiting in <a href="#/outbox">Emails</a>)']);
      app.innerHTML = '<h1>Welcome, ' + esc(me.name.split(' ')[0]) + '</h1><div id="pushCard"></div>' + guideCard(d) +
        (d.alerts.length ? '<div class="card"><h2>Needs attention</h2>' + d.alerts.map(function (a) { return '<div class="alert bad row between"><span>' + esc(a.message) + (a.order_id ? ' <a href="#/orders/' + a.order_id + '">Open order</a>' : '') + '</span><button class="btn small" data-res="' + a.id + '">Done</button></div>'; }).join('') + '</div>' : '') +
        (R ? '<div class="grid g4">' + stat('Today', R.today) + stat('Last 7 days', R.week) + stat('Last 30 days', R.month) + stat('All time', R.all) + '</div>' +
        '<p class="muted small" style="margin:6px 0 14px">Sales after refunds, from paid website orders.</p>' : '') +
        topCard(d) +
        '<div class="grid g2"><div class="card"><div class="row between"><h2>Recent orders</h2><a class="btn small" href="#/orders?status=open">' + open + ' open</a></div><div class="list">' +
        (d.recent.length ? d.recent.map(orderRow).join('') : '<p class="muted">No orders yet.</p>') + '</div></div>' +
        '<div><div class="card"><h2>Setup checklist</h2><ul class="checklist">' + check.map(function (c) { return '<li class="' + (c[0] ? 'done' : '') + '">' + c[1] + '</li>'; }).join('') + '</ul></div>' +
        '<div class="card"><h2>Low stock</h2>' + (d.lowStock.length ? '<table class="simple">' + d.lowStock.map(function (l) { return '<tr><td>' + esc(l.name) + (l.vname !== 'Regular' ? ' — ' + esc(l.vname) : '') + '</td><td class="right">' + (l.stock <= 0 ? '<span class="badge b-bad">Out</span>' : l.stock + ' left') + '</td></tr>'; }).join('') + '</table>' : '<p class="muted">Nothing low.</p>') + '</div></div></div>';
      $$('[data-res]').forEach(function (b) { b.onclick = function () { act(b, api('/admin/alerts/' + b.dataset.res + '/resolve', { method: 'POST' })).then(viewHome); }; });
      guideHooks(); pushCard($('#pushCard'), false);
    }).catch(function (e) { app.innerHTML = '<p class="alert bad">' + esc(e.message) + '</p>'; });
  }
  function orderRow(o) {
    return '<a class="item" href="#/orders/' + o.id + '">' + (o.image_url ? '<img src="' + esc(o.image_url) + '" alt="">' : '<span class="thumb"></span>') +
      '<span><span class="t">' + esc(o.name) + '</span> <span class="muted small">' + esc(o.code) + '</span><br>' + fulBadge(o.fulfillment) + ' ' + statusBadge(o.status) + (o.payment_method === 'store' && !o.paid_at && ['canceled','expired'].indexOf(o.status) < 0 ? ' <span class="badge b-warn">Pay at pickup</span>' : '') + '</span>' +
      '<span class="right"><span class="money">' + money(o.total_cents) + '</span><br><span class="muted small">' + when(o.created_at) + '</span></span></a>';
  }
  // ---------- order cards: customer on top, every item stacked with its photo, destination at the bottom ----------
  var OPEN = ['paid', 'processing', 'awaiting_approval', 'ready_for_pickup'];
  function addrLines(o) {
    if (o.fulfillment !== 'shipping') return '';
    return esc(o.ship_street || '') + (o.ship_street2 ? ', ' + esc(o.ship_street2) : '') + '<br>' + esc(o.ship_city || '') + ', ' + esc(o.ship_state || '') + ' ' + esc(o.ship_zip || '');
  }
  function orderCard(o, i) {
    var ship = o.fulfillment === 'shipping', unpaid = o.payment_method === 'store' && !o.paid_at && ['canceled', 'expired'].indexOf(o.status) < 0;
    var items = (o.items || []).filter(function (it) { return it.status !== 'canceled'; });
    return '<div class="ocard ' + (ship ? 'o-ship' : 'o-pick') + (OPEN.indexOf(o.status) >= 0 ? ' o-open' : '') + '" data-href="#/orders/' + o.id + '" style="--d:' + Math.min(i || 0, 12) * 45 + 'ms" tabindex="0">' +
      '<div class="oc-top"><div class="oc-who"><span class="oc-name">' + esc(o.name) + '</span>' +
        '<span class="oc-contact"><a href="tel:' + esc(String(o.phone || '').replace(/[^\d+]/g, '')) + '">' + esc(o.phone || '') + '</a><a href="mailto:' + esc(o.email || '') + '" title="' + esc(o.email || '') + '">' + esc(o.email || '') + '</a></span></div>' +
        '<div class="oc-sum"><span class="money">' + money(o.total_cents) + '</span><span class="muted small">#' + esc(o.code) + ' · ' + when(o.created_at) + '</span></div></div>' +
      '<div class="oc-badges">' + fulBadge(o.fulfillment) + ' ' + statusBadge(o.status) + (unpaid ? ' <span class="badge b-warn">Pay at pickup</span>' : '') +
        ' <span class="muted small">' + (o.item_count || items.reduce(function (a, b) { return a + b.qty; }, 0)) + ' item' + ((o.item_count || 0) === 1 ? '' : 's') + '</span></div>' +
      '<ul class="oc-items">' + items.map(function (it, k) {
        return '<li style="--k:' + k + '">' + (it.image_url ? '<img src="' + esc(it.image_url) + '" alt="" loading="lazy">' : '<span class="thumb"></span>') +
          '<span class="oc-iname">' + esc(it.name) + (it.variation_name && it.variation_name !== 'Regular' ? ' <span class="muted">— ' + esc(it.variation_name) + '</span>' : '') + '</span>' +
          '<span class="oc-qty">× ' + it.qty + '</span></li>';
      }).join('') + '</ul>' +
      '<div class="oc-dest">' + (ship ? '<span class="oc-pin">📍</span><span><b>Deliver to</b><br>' + addrLines(o) + (o.eta_date ? '<br><span class="muted small">Arriving ' + esc(prettyDay(o.eta_date)) + '</span>' : '') + '</span>'
        : '<span class="oc-pin">🏬</span><span><b>Pickup at store</b>' + (unpaid ? '<br><span class="muted small">Collect ' + money(o.total_cents) + ' when they come</span>' : '') + '</span>') +
        '<span class="oc-btns"><button class="btn small oc-print" data-print="' + o.id + '" data-what="slip" type="button">📋 Packing list</button><button class="btn small oc-print" data-print="' + o.id + '" data-what="label" type="button">🏷 Package label</button></span></div></div>';
  }
  // Open orders from the same person (same name + phone) are grouped so they can be packed together.
  function renderOrderList(orders) {
    var keyOf = function (o) { return String(o.name || '').trim().toLowerCase() + '|' + String(o.phone || '').replace(/\D/g, ''); };
    var groups = {}, out = [], n = 0;
    orders.forEach(function (o) {
      if (OPEN.indexOf(o.status) >= 0) {
        var k = keyOf(o);
        if (!groups[k]) { groups[k] = { orders: [] }; out.push(groups[k]); }
        groups[k].orders.push(o);
      } else out.push({ orders: [o], single: true });
    });
    return out.map(function (g) {
      if (g.single || g.orders.length === 1) return orderCard(g.orders[0], n++);
      var first = g.orders[0];
      return '<section class="ogroup" style="--d:' + Math.min(n, 12) * 45 + 'ms"><div class="og-head"><span><b>' + esc(first.name) + '</b> · ' + g.orders.length + ' open orders</span>' +
        '<button class="btn small" type="button" data-printall="' + g.orders.map(function (o) { return o.id; }).join(',') + '">🖨 Print all (lists + labels)</button></div>' +
        g.orders.map(function (o) { return orderCard(o, n++); }).join('') + '</section>';
    }).join('');
  }
  function hookOrderCards(root, orders) {
    var byId = {}; orders.forEach(function (o) { byId[o.id] = o; });
    $$('.ocard', root).forEach(function (c) {
      c.onclick = function (e) { if (e.target.closest('a,button')) return; location.hash = c.dataset.href; };
      c.onkeydown = function (e) { if (e.key === 'Enter') location.hash = c.dataset.href; };
    });
    $$('[data-print]', root).forEach(function (b) { b.onclick = function (e) { e.stopPropagation(); printSlips([byId[b.dataset.print]], b.dataset.what); }; });
    $$('[data-printall]', root).forEach(function (b) { b.onclick = function () { printSlips(b.dataset.printall.split(',').map(function (id) { return byId[id]; }), 'both'); }; });
  }
  // Code 128-B barcode of the order number (scannable, like a shipping label).
  var C128 = '11011001100 11001101100 11001100110 10010011000 10010001100 10001001100 10011001000 10011000100 10001100100 11001001000 11001000100 11000100100 10110011100 10011011100 10011001110 10111001100 10011101100 10011100110 11001110010 11001011100 11001001110 11011100100 11001110100 11101101110 11101001100 11100101100 11100100110 11101100100 11100110100 11100110010 11011011000 11011000110 11000110110 10100011000 10001011000 10001000110 10110001000 10001101000 10001100010 11010001000 11000101000 11000100010 10110111000 10110001110 10001101110 10111011000 10111000110 10001110110 11101110110 11010001110 11000101110 11011101000 11011100010 11011101110 11101011000 11101000110 11100010110 11101101000 11101100010 11100011010 11101111010 11001000010 11110001010 10100110000 10100001100 10010110000 10010000110 10000101100 10000100110 10110010000 10110000100 10011010000 10011000010 10000110100 10000110010 11000010010 11001010000 11110111010 11000010100 10001111010 10100111100 10010111100 10010011110 10111100100 10011110100 10011110010 11110100100 11110010100 11110010010 11011011110 11011110110 11110110110 10101111000 10100011110 10001011110 10111101000 10111100010 11110101000 11110100010 10111011110 10111101110 11101011110 11110101110 11010000100 11010010000 11010011100'.split(' ');
  function barcode(text) {
    var vals = [104], sum = 104;
    String(text).split('').forEach(function (ch, i) { var v = ch.charCodeAt(0) - 32; if (v < 0 || v > 94) v = 0; vals.push(v); sum += v * (i + 1); });
    vals.push(sum % 103);
    var bits = vals.map(function (v) { return C128[v]; }).join('') + '1100011101011', x = 10, rects = '';
    for (var i = 0; i < bits.length; i++) if (bits[i] === '1') { var w = 1; while (bits[i + 1] === '1') { w++; i++; } rects += '<rect x="' + (x + i - w + 1) + '" y="0" width="' + w + '" height="60"/>'; }
    return '<svg class="bc" viewBox="0 0 ' + (bits.length + 20) + ' 60" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">' + rects + '</svg>';
  }
  var STORE_ADDR = null;
  function storeAddr() { return STORE_ADDR ? Promise.resolve(STORE_ADDR) : fetch('/api/config').then(function (r) { return r.json(); }).then(function (c) { STORE_ADDR = (c.store && c.store.address) || ''; return STORE_ADDR; }).catch(function () { return ''; }); }
  function liveItems(o) { return (o.items || []).filter(function (it) { return it.status !== 'canceled'; }); }
  // Packing list (for the worker): big name, contact, destination, every item with its photo and a tick box.
  function slipHtml(o) {
    var ship = o.fulfillment === 'shipping', unpaid = o.payment_method === 'store' && !o.paid_at;
    return '<div class="slip"><div class="slip-head"><img src="/assets/img/logo-sm.png" alt=""><div><div class="slip-type">' + (ship ? 'DELIVERY' : 'PICKUP') + '</div><div>Order #' + esc(o.code) + ' · ' + new Date(o.created_at).toLocaleString() + '</div></div></div>' +
      '<h1>' + esc(o.name) + '</h1><p>' + esc(o.phone || '') + ' · ' + esc(o.email || '') + '</p>' +
      '<div class="slip-dest">' + (ship ? '<b>Deliver to:</b><br>' + esc(o.name) + '<br>' + addrLines(o) : '<b>Pickup at store</b>' + (unpaid ? ' — <b>NOT PAID: collect ' + money(o.total_cents) + '</b>' : ' — paid')) + '</div>' +
      '<table class="slip-items"><tr><th></th><th></th><th>Item</th><th>Qty</th></tr>' + liveItems(o).map(function (it) {
        return '<tr><td class="box">☐</td><td>' + (it.image_url ? '<img src="' + esc(it.image_url) + '" alt="">' : '') + '</td><td>' + esc(it.name) + (it.variation_name && it.variation_name !== 'Regular' ? ' — ' + esc(it.variation_name) : '') + '</td><td class="q">' + it.qty + '</td></tr>';
      }).join('') + '</table><p class="slip-total">Total ' + money(o.total_cents) + '</p></div>';
  }
  // Package label (goes on the box, Amazon style). Delivery: name + full address + phone. Pickup: name + phone, no address.
  function labelHtml(o, from) {
    var ship = o.fulfillment === 'shipping', unpaid = o.payment_method === 'store' && !o.paid_at;
    var n = liveItems(o).reduce(function (a, b) { return a + b.qty; }, 0);
    var top = '<div class="lb-from"><b>FROM:</b> AGELESS' + (from ? '<br>' + esc(from).replace(/\n/g, '<br>') : '') + '</div>';
    var band = '<div class="lb-band">' + (ship ? 'DELIVERY' : 'STORE PICKUP') + '</div>';
    var to = ship
      ? '<div class="lb-to"><div class="lb-lbl">SHIP TO:</div><div class="lb-name">' + esc(o.name).toUpperCase() + '</div><div class="lb-addr">' + esc(o.ship_street || '').toUpperCase() + (o.ship_street2 ? '<br>' + esc(o.ship_street2).toUpperCase() : '') + '<br><b>' + esc(o.ship_city || '').toUpperCase() + ', ' + esc(o.ship_state || '').toUpperCase() + ' ' + esc(o.ship_zip || '') + '</b></div><div class="lb-phone">☎ ' + esc(o.phone || '') + '</div></div>'
      : '<div class="lb-to"><div class="lb-lbl">HOLD FOR:</div><div class="lb-name big">' + esc(o.name).toUpperCase() + '</div><div class="lb-phone">☎ ' + esc(o.phone || '') + '</div><div class="lb-pay ' + (unpaid ? 'due' : '') + '">' + (unpaid ? 'COLLECT ' + money(o.total_cents) : 'PAID') + '</div></div>';
    var meta = '<div class="lb-meta"><span>' + n + ' item' + (n === 1 ? '' : 's') + '</span><span>' + new Date(o.created_at).toLocaleDateString() + '</span>' + (ship && o.eta_date ? '<span>Arrive by ' + esc(prettyDay(o.eta_date)) + '</span>' : '') + '</div>';
    return '<div class="label">' + top + band + to + meta + '<div class="lb-code">' + barcode(o.code) + '<div>#' + esc(o.code) + '</div></div></div>';
  }
  // what: 'slip' (packing list), 'label' (package label) or 'both' (for each order: packing list page, then label page).
  function printSlips(orders, what) {
    what = what || 'both'; orders = orders.filter(Boolean);
    var area = $('#printArea'); if (!area) { area = document.createElement('div'); area.id = 'printArea'; document.body.appendChild(area); }
    storeAddr().then(function (from) {
      area.className = what === 'label' ? 'only-labels' : ''; area.innerHTML = orders.map(function (o) { return (what !== 'label' ? slipHtml(o) : '') + (what !== 'slip' ? labelHtml(o, from) : ''); }).join('');
      var imgs = $$('img', area), left = imgs.length, go = function () { setTimeout(function () { window.print(); }, 50); };
      if (!left) return go();
      imgs.forEach(function (im) { if (im.complete) { if (--left === 0) go(); } else im.onload = im.onerror = function () { if (--left === 0) go(); }; });
    });
  }

  // ---------------- orders ----------------
  function viewOrders() {
    var qs = new URLSearchParams((location.hash.split('?')[1]) || '');
    app.innerHTML = '<h1>Orders</h1><form class="card grid g4" id="flt">' +
      '<label>Status<select name="status"><option value="all">All</option><option value="open">Open (needs work)</option>' + Object.keys(STATUS).filter(function (k) { return k !== 'expired'; }).map(function (k) { return '<option value="' + k + '">' + STATUS[k] + '</option>'; }).join('') + '</select></label>' +
      '<label>Type<select name="fulfillment"><option value="">Pickup + delivery</option><option value="pickup">In-store pickup</option><option value="shipping">Home delivery</option></select></label>' +
      '<label>From<input type="date" name="from"></label><label>To<input type="date" name="to"></label>' +
      '<label style="grid-column:1/-1">Search<input name="q" placeholder="Name, email, phone or order number"></label></form><div class="list" id="ol"></div><div class="center" id="more"></div>';
    var f = $('#flt'); ['status', 'fulfillment', 'from', 'to', 'q'].forEach(function (k) { if (qs.get(k)) f[k].value = qs.get(k); });
    var page = 1, loaded = [];
    function load(append) {
      var p = new URLSearchParams(new FormData(f)); p.set('page', page);
      api('/admin/orders?' + p).then(function (r) {
        var ol = $('#ol'); loaded = append ? loaded.concat(r.orders) : r.orders;
        ol.innerHTML = loaded.length ? renderOrderList(loaded) : '<p class="muted center pad">No orders match.</p>';
        hookOrderCards(ol, loaded);
        $('#more').innerHTML = r.more ? '<button class="btn">Load more</button>' : '';
        if (r.more) $('#more button').onclick = function () { page++; load(true); };
      }).catch(function (e) { toast(e.message, true); });
    }
    var t; f.addEventListener('input', function () { clearTimeout(t); t = setTimeout(function () { page = 1; load(false); }, 300); });
    f.addEventListener('submit', function (e) { e.preventDefault(); });
    load(false);
  }

  function viewOrder(id) {
    api('/admin/orders/' + id).then(function (r) {
      var o = r.order, owner = can('refunds'), remaining = o.total_cents - o.refunded_cents;
      var unpaidStore = o.payment_method === 'store' && !o.paid_at, open = ['processing', 'ready_for_pickup', 'awaiting_approval'].indexOf(o.status) >= 0;
      var addr = o.fulfillment === 'shipping' ? esc(o.ship_street) + (o.ship_street2 ? '<br>' + esc(o.ship_street2) : '') + '<br>' + esc(o.ship_city) + ', ' + esc(o.ship_state) + ' ' + esc(o.ship_zip) : '';
      var actions = [];
      if (['paid'].indexOf(o.status) >= 0) actions.push(['processing', 'Start processing']);
      if (['paid', 'processing', 'awaiting_approval'].indexOf(o.status) >= 0 && o.fulfillment === 'pickup') actions.push(['ready_for_pickup', 'Ready for pickup (emails customer)']);
      if (['paid', 'processing', 'awaiting_approval'].indexOf(o.status) >= 0 && o.fulfillment === 'shipping') actions.push(['shipped', 'Mark shipped (emails customer)']);
      if (['ready_for_pickup', 'shipped', 'paid', 'processing'].indexOf(o.status) >= 0 && !unpaidStore) actions.push(['completed', o.fulfillment === 'pickup' ? 'Picked up — complete' : 'Delivered — complete']);
      var pendingSubs = o.substitutions.filter(function (s) { return s.status === 'pending'; });
      app.innerHTML = '<a href="#/orders" class="muted small">← Orders</a><div class="row between"><h1>' + esc(o.code) + '</h1><div class="row">' + fulBadge(o.fulfillment) + statusBadge(o.status) + (o.payment_method === 'store' ? (o.paid_at ? '<span class="badge b-ok">Paid at store</span>' : '<span class="badge b-warn">Pay at pickup — not paid</span>') : '') + '<button class="btn small" id="slipBtn" type="button">📋 Packing list</button><button class="btn small" id="labelBtn" type="button">🏷 Package label</button></div></div>' +
        (unpaidStore && open ? '<div class="alert">The customer pays when they pick up. Collect <b>' + money(o.total_cents) + '</b>' + (o.tax_cents ? ' (Indiana sales tax included)' : '') + ' at the register, then tap <b>Paid & picked up</b>.' + (o.reserve_expires_at ? ' Held until <b>' + when(o.reserve_expires_at) + '</b> — after that the items go back on the shelf by themselves.' : '') + '</div>' : '') +
        (o.payment_method !== 'store' && o.paid_at && o.fulfillment === 'pickup' && open ? '<div class="alert" style="border-color:var(--ok)">Paid online — keep it aside until the customer comes. No time limit.</div>' : '') +
        (o.fulfillment === 'shipping' && ['paid', 'processing', 'awaiting_approval', 'shipped', 'completed'].indexOf(o.status) >= 0 ? '<div class="card"><h2>📦 USPS delivery</h2>' +
          (o.has_label ? '<p><span class="badge b-ok">Label ready</span> ' + esc(o.label_service || '') + (o.tracking_number ? ' · Tracking <b>' + esc(o.tracking_number) + '</b>' + (o.tracking_url ? ' <a class="small" href="' + esc(o.tracking_url) + '" target="_blank" rel="noopener">USPS</a>' : '') : '') + '</p>' +
              (o.tracking_word ? '<p class="muted small">' + esc(o.tracking_word) + (o.tracking_detail ? ' — ' + esc(o.tracking_detail) : '') + '</p>' : '') +
              '<div class="row"><button class="btn primary" id="uspsLabel">🏷️ Print label</button><button class="btn" id="uspsSlip">📄 Packing slip</button>' +
              (['paid', 'processing', 'awaiting_approval'].indexOf(o.status) >= 0 ? '<button class="btn" id="uspsGone">📮 Handed to USPS</button>' : '') + (o.tracker_id ? '<button class="btn small" id="uspsTrack">Refresh tracking</button>' : '') + '</div>'
            : o.label_status === 'buying' ? '<p class="muted">Making the label…</p>'
            : ['paid', 'processing', 'awaiting_approval'].indexOf(o.status) >= 0 ? (o.label_status === 'failed' ? '<p class="alert bad">The label didn\'t work this time' + (o.label_error ? ': ' + esc(o.label_error) : '') + '. BDT has been told.</p>' : '<p class="muted small">The label is made automatically when the order is paid.</p>') +
              '<button class="btn primary" id="uspsMake">🏷️ Make the label</button>' : '') +
          '<p class="muted small">Pack it, stick the label on and leave it at the counter — USPS picks it up at the store. The customer gets tracking and delivery emails by themselves.</p></div>' : '') +
        '<div class="grid g2"><div class="card"><h2>Customer</h2><dl class="kv"><dt>Name</dt><dd>' + esc(o.name) + '</dd><dt>Phone</dt><dd><a href="tel:' + esc(o.phone) + '">' + esc(o.phone) + '</a></dd>' +
        '<dt>Email</dt><dd><a href="mailto:' + esc(o.email) + '">' + esc(o.email) + '</a></dd>' + (addr ? '<dt>Ship to</dt><dd>' + addr + '</dd>' : '<dt>Pickup</dt><dd>In store at Eastland Mall</dd>') +
        (o.notes ? '<dt>Note</dt><dd>' + esc(o.notes) + '</dd>' : '') + (o.eta_date ? '<dt>Arriving</dt><dd><b>' + esc(prettyDay(o.eta_date)) + '</b>' + (o.eta_note ? '<br><span class="muted small">' + esc(o.eta_note) + '</span>' : '') + '</dd>' : '') +
        (o.tracking_number ? '<dt>Tracking</dt><dd>' + esc(o.tracking_carrier || '') + ' ' + esc(o.tracking_number) + '</dd>' : '') + '</dl></div>' +
        '<div class="card"><h2>Payment</h2><dl class="kv"><dt>Subtotal</dt><dd>' + money(o.subtotal_cents) + '</dd>' + (o.shipping_cents ? '<dt>Shipping</dt><dd>' + money(o.shipping_cents) + '</dd>' : '') +
        '<dt>Tax</dt><dd>' + money(o.tax_cents) + '</dd>' + (o.delivery_fee_cents ? '<dt>Delivery fee</dt><dd class="small muted">' + money(o.delivery_fee_cents) + ' went to Black Daddy Tech for the USPS label</dd>' : '') + '<dt>Total</dt><dd class="money">' + money(o.total_cents) + '</dd>' + (o.refunded_cents ? '<dt>Refunded</dt><dd>' + money(o.refunded_cents) + '</dd>' : '') +
        (o.discount_cents ? '<dt>Sale savings</dt><dd>' + money(o.discount_cents) + '</dd>' : '') + '<dt>Payment</dt><dd>' + (o.payment_method === 'store' ? (o.paid_at ? 'Paid at the store (' + esc((o.payment_status || '').replace('PAID_IN_STORE_', '').toLowerCase()) + ')' : 'Pay at pickup — not paid yet') : o.card_last4 ? esc(o.card_brand || 'Card') + ' •••• ' + esc(o.card_last4) : '—') + '</dd><dt>Placed</dt><dd>' + when(o.created_at) + '</dd>' + (o.paid_at ? '<dt>Paid</dt><dd>' + when(o.paid_at) + '</dd>' : '') +
        (o.square_payment_id ? '<dt>Square</dt><dd class="small muted">' + esc(o.square_payment_id) + '</dd>' : '') + '</dl></div></div>' +
        '<div class="card"><h2>Items</h2><div class="list">' + o.items.map(function (it) {
          var st = it.status === 'ok' ? '' : '<span class="badge ' + (it.status === 'substituted' ? 'b-ok' : 'b-warn') + '">' + esc(it.status.replace('_', ' ')) + '</span>';
          var btns = '';
          if (['paid', 'processing', 'awaiting_approval'].indexOf(o.status) >= 0) {
            if (it.status === 'ok') btns = '<button class="btn small" data-unav="' + it.id + '">Mark unavailable</button>';
            if (it.status === 'unavailable') btns = '<button class="btn small primary" data-sub="' + it.id + '">Offer substitute</button>' + (unpaidStore ? ' <button class="btn small danger" data-refitem="' + it.id + '">Remove item</button>' : owner ? ' <button class="btn small danger" data-refitem="' + it.id + '">Refund item</button>' : '');
          }
          return '<div class="item"><img src="' + esc(it.image_url || '') + '" alt=""><span><span class="t">' + esc(it.name) + '</span>' + (it.variation_name && it.variation_name !== 'Regular' ? ' — ' + esc(it.variation_name) : '') +
            (it.original_name ? '<br><span class="muted small">Originally: ' + esc(it.original_name) + '</span>' : '') + '<br><span class="muted small">' + it.qty + ' × ' + (it.list_cents ? '<s>' + money(it.list_cents) + '</s> ' : '') + money(it.unit_cents) + '</span> ' + st + '</span>' +
            '<span class="right"><span class="money">' + money(it.unit_cents * it.qty) + '</span><br>' + btns + '</span></div>';
        }).join('') + '</div>' +
        (pendingSubs.length ? pendingSubs.map(function (s) { return '<div class="alert">Waiting for the customer to approve <b>' + esc(s.new_name) + '</b> (sent ' + when(s.created_at) + '). <button class="btn small" data-withdraw="' + s.id + '">Withdraw offer</button></div>'; }).join('') : '') + '</div>' +
        '<div class="card"><h2>Update order</h2>' + (actions.length ? '<div class="row">' + actions.map(function (a) { return '<button class="btn' + (a[0] !== 'completed' ? ' primary' : '') + '" data-st="' + a[0] + '">' + a[1] + '</button>'; }).join('') + '</div>' : '<p class="muted">No status changes available.</p>') +
        (unpaidStore && open ? '<div class="sep"></div><div class="row"><button class="btn primary" id="paidStore">Paid & picked up</button><button class="btn danger" id="noShow">Cancel — not picked up</button></div>' : '') +
        (owner && o.square_payment_id && remaining > 0 ? '<div class="sep"></div><div class="row"><button class="btn danger" id="refundBtn">Refund…</button><span class="muted small">' + money(remaining) + ' can still be refunded</span></div>' : '') +
        (o.fulfillment === 'shipping' && o.status === 'shipped' ? '<div class="sep"></div><div class="row"><button class="btn" id="etaBtn">Change delivery date…</button><span class="muted small">Emails the customer the new day</span></div>' : '') +
        '<div class="sep"></div><div class="row"><button class="btn small" data-resend="customer_confirmation">Resend confirmation</button>' +
        (o.status === 'ready_for_pickup' ? '<button class="btn small" data-resend="ready_for_pickup">Resend "ready" email</button>' : '') +
        (o.status === 'shipped' ? '<button class="btn small" data-resend="shipped">Resend "on its way" email</button>' : '') + '</div>' +
        '<div class="sep"></div><form id="noteF" class="row"><input name="note" placeholder="Add an internal note" style="flex:1"><button class="btn small">Add note</button></form></div>' +
        '<div class="grid g2"><div class="card"><h2>History</h2><ul class="timeline">' + o.events.map(function (e) { return '<li><b>' + when(e.at) + ' · ' + esc(e.actor) + '</b>' + esc(e.action.replace(/_/g, ' ')) + (e.detail ? ' — ' + esc(e.detail) : '') + '</li>'; }).join('') + '</ul></div>' +
        '<div class="card"><h2>Emails</h2>' + (o.emails.length ? '<table class="simple">' + o.emails.map(function (m) { return '<tr><td><a href="#/outbox?id=' + m.id + '">' + esc(m.subject) + '</a><br><span class="muted small">' + esc(m.to_email) + ' · ' + when(m.created_at) + '</span></td><td>' + mailBadge(m.status) + '</td></tr>'; }).join('') + '</table>' : '<p class="muted">None.</p>') + '</div></div>';

      var labelUrl = '/api/admin/orders/' + o.id + '/label', slipUrl = '/api/admin/orders/' + o.id + '/packing-slip?print=1';
      if ($('#uspsLabel')) $('#uspsLabel').onclick = function () { window.open(labelUrl, '_blank', 'noopener'); };
      if ($('#uspsSlip')) $('#uspsSlip').onclick = function () { window.open(slipUrl, '_blank', 'noopener'); };
      if ($('#uspsMake')) $('#uspsMake').onclick = function () { act($('#uspsMake'), api('/admin/orders/' + o.id + '/label', { method: 'POST' }), 'Label ready').then(function () { viewOrder(id); }); };
      if ($('#uspsGone')) $('#uspsGone').onclick = function () { act($('#uspsGone'), api('/admin/orders/' + o.id + '/dropped-off', { method: 'POST' }), 'Marked shipped — the customer got the tracking email').then(function () { viewOrder(id); }); };
      if ($('#uspsTrack')) $('#uspsTrack').onclick = function () { act($('#uspsTrack'), api('/admin/orders/' + o.id + '/track', { method: 'POST' }), 'Tracking updated').then(function () { viewOrder(id); }); };
      $$('[data-st]').forEach(function (b) { b.onclick = function () {
        var to = b.dataset.st;
        if (to === 'shipped' && o.has_label) { act(b, api('/admin/orders/' + o.id + '/dropped-off', { method: 'POST' }), 'Marked shipped — the customer got the tracking email').then(function () { viewOrder(id); }); return; }
        if (to === 'shipped') { etaModal(o, id, true); return; }
        act(b, api('/admin/orders/' + o.id + '/status', { method: 'POST', body: { status: to } }), 'Updated').then(function () { viewOrder(id); });
      }; });
      if ($('#etaBtn')) $('#etaBtn').onclick = function () { etaModal(o, id, false); };
      $('#slipBtn').onclick = function () { printSlips([o], 'slip'); }; $('#labelBtn').onclick = function () { printSlips([o], 'label'); };
      $$('[data-unav]').forEach(function (b) { b.onclick = function () { if (confirm('Mark this item unavailable? You will then offer a same-price substitute or refund it.')) act(b, api('/admin/orders/' + o.id + '/items/' + b.dataset.unav + '/unavailable', { method: 'POST' })).then(function () { viewOrder(id); }); }; });
      $$('[data-sub]').forEach(function (b) { b.onclick = function () { substitutePicker(o, b.dataset.sub, id); }; });
      $$('[data-refitem]').forEach(function (b) { b.onclick = function () {
        var it = o.items.find(function (x) { return String(x.id) === b.dataset.refitem; });
        if (unpaidStore) { if (confirm('Remove ' + it.name + ' from this order? The customer has not paid, so their total just goes down by ' + money(it.unit_cents * it.qty) + '.')) act(b, api('/admin/orders/' + o.id + '/items/' + it.id + '/remove', { method: 'POST' }), 'Item removed').then(function () { viewOrder(id); }); return; }
        refundModal(o, id, { itemIds: [it.id], amount: dollars(it.unit_cents * it.qty), reason: 'Item unavailable: ' + it.name });
      }; });
      if ($('#paidStore')) $('#paidStore').onclick = function () {
        var m = modal('<h2>Paid & picked up</h2><p>Collect <b>' + money(o.total_cents) + '</b>' + (o.tax_cents ? ' (Indiana sales tax included)' : '') + ' at the register (ring it up in Square as usual).</p><form class="form" id="psf"><label>How did they pay?<select name="method"><option value="card">Card</option><option value="cash">Cash</option><option value="other">Other</option></select></label><div class="row"><button class="btn primary">Mark paid & complete</button><button type="button" class="btn" data-close>Cancel</button></div></form>');
        $('#psf', m).onsubmit = function (e) { e.preventDefault(); act(e.target.querySelector('.primary'), api('/admin/orders/' + o.id + '/paid-in-store', { method: 'POST', body: { method: e.target.method.value } }), 'Order completed').then(function () { m.remove(); viewOrder(id); }); };
      };
      if ($('#noShow')) $('#noShow').onclick = function () {
        var m = modal('<h2>Cancel this order?</h2><p class="muted">Nothing was charged. The items go back into stock and the customer gets a cancellation email.</p><form class="form" id="nsf"><label>Reason (sent to the customer)<input name="reason" value="Not picked up within the hold time"></label><div class="row"><button class="btn danger">Cancel order</button><button type="button" class="btn" data-close>Keep it</button></div></form>');
        $('#nsf', m).onsubmit = function (e) { e.preventDefault(); act(e.target.querySelector('.danger'), api('/admin/orders/' + o.id + '/cancel-unpaid', { method: 'POST', body: { reason: e.target.reason.value } }), 'Order canceled, items back in stock').then(function () { m.remove(); viewOrder(id); }); };
      };
      $$('[data-withdraw]').forEach(function (b) { b.onclick = function () { act(b, api('/admin/substitutions/' + b.dataset.withdraw + '/withdraw', { method: 'POST' }), 'Offer withdrawn').then(function () { viewOrder(id); }); }; });
      $$('[data-resend]').forEach(function (b) { b.onclick = function () { act(b, api('/admin/orders/' + o.id + '/resend', { method: 'POST', body: { kind: b.dataset.resend } })).then(function (r) { toast(r.status === 'sent' ? 'Email sent' : 'Saved to Emails (sending not set up)'); viewOrder(id); }); }; });
      if ($('#refundBtn')) $('#refundBtn').onclick = function () { refundModal(o, id, {}); };
      $('#noteF').onsubmit = function (e) { e.preventDefault(); if (!e.target.note.value.trim()) return; act(e.target.querySelector('button'), api('/admin/orders/' + o.id + '/note', { method: 'POST', body: { note: e.target.note.value } }), 'Note added').then(function () { viewOrder(id); }); };
    }).catch(function (e) { app.innerHTML = '<p class="alert bad">' + esc(e.message) + '</p>'; });
  }
  function refundModal(o, id, pre) {
    var remaining = o.total_cents - o.refunded_cents;
    var m = modal('<h2>Refund through Square</h2><p class="muted small">Up to ' + money(remaining) + '. The money goes back to the customer\'s card.</p><form class="form" id="rf">' +
      '<label class="check"><input type="checkbox" name="full"> Refund everything left (' + money(remaining) + ')</label>' +
      '<label>Amount ($)<input name="amount" inputmode="decimal" value="' + esc(pre.amount || '') + '"></label><label>Reason<input name="reason" value="' + esc(pre.reason || '') + '"></label>' +
      '<label class="check"><input type="checkbox" name="restock"> Put the item(s) back in stock</label>' +
      '<label class="check"><input type="checkbox" name="cancel"> Also cancel the order (emails the customer)</label>' +
      '<div class="row"><button class="btn danger">Refund</button><button type="button" class="btn" data-close>Cancel</button></div></form>');
    $('#rf', m).onsubmit = function (e) {
      e.preventDefault(); var f = e.target;
      if (!confirm('Refund ' + (f.full.checked ? money(remaining) : '$' + f.amount.value) + ' now? This cannot be undone.')) return;
      act(f.querySelector('button'), api('/admin/orders/' + o.id + '/refund', { method: 'POST', body: { full: f.full.checked, amount: f.amount.value, reason: f.reason.value, restock: f.restock.checked, cancel: f.cancel.checked, itemIds: pre.itemIds || [] } }), 'Refund sent to Square').then(function () { m.remove(); viewOrder(id); });
    };
  }
  function substitutePicker(o, itemId, id) {
    var it = o.items.find(function (x) { return String(x.id) === String(itemId); });
    api('/admin/orders/' + o.id + '/items/' + itemId + '/alternatives').then(function (r) {
      var m = modal('<h2>Offer a substitute</h2><p class="muted small">Same price as ' + esc(it.name) + ' (' + money(it.unit_cents) + '), with at least ' + it.qty + ' in stock. The customer gets an email and must approve it; nothing changes until they do.</p>' +
        (r.alternatives.length ? '<div class="list">' + r.alternatives.map(function (a) { return '<label class="item" style="cursor:pointer"><img src="' + esc(a.image_url || '') + '" alt=""><span><span class="t">' + esc(a.name) + '</span>' + (a.vname !== 'Regular' ? ' — ' + esc(a.vname) : '') + '<br><span class="muted small">' + a.available + ' available</span></span><input type="radio" name="alt" value="' + a.variation_id + '" style="width:auto"></label>'; }).join('') + '</div>' +
          '<label style="margin-top:10px">Message to the customer (optional)<textarea name="msg" rows="2"></textarea></label><div class="row" style="margin-top:12px"><button class="btn primary" id="sendSub">Email the offer</button><button class="btn" data-close>Cancel</button></div>'
          : '<p class="alert">No other item at this exact price is in stock. Refund the item instead.</p><button class="btn" data-close>Close</button>'));
      if ($('#sendSub', m)) $('#sendSub', m).onclick = function () {
        var pick = $('input[name=alt]:checked', m); if (!pick) return toast('Pick a substitute first', true);
        act($('#sendSub', m), api('/admin/orders/' + o.id + '/items/' + itemId + '/substitute', { method: 'POST', body: { variation_id: Number(pick.value), message: $('textarea', m).value } })).then(function (res) {
          m.remove();
          var m2 = modal('<h2>Offer created</h2><p>' + (res.emailStatus === 'sent' ? 'Email sent to the customer.' : 'Email sending is not set up, so send this link to the customer yourself (text or email):') + '</p><input readonly value="' + esc(res.link) + '"><div class="row" style="margin-top:12px"><button class="btn primary" data-close>Done</button></div>');
          m2.addEventListener('click', function (e) { if (e.target.closest('[data-close]')) viewOrder(id); });
        });
      };
    }).catch(function (e) { toast(e.message, true); });
  }
  function mailBadge(s) { return s === 'sent' ? '<span class="badge b-ok">Sent</span>' : s === 'failed' ? '<span class="badge b-bad">Failed</span>' : '<span class="badge b-warn">Not sent</span>'; }

  // ---------------- products ----------------
  var cats = [];
  function loadCats() { return api('/admin/categories').then(function (r) { cats = r.categories; return cats; }); }
  function viewProducts() {
    Promise.all([api('/admin/products'), loadCats()]).then(function (res) {
      var ps = res[0].products;
      app.innerHTML = '<div class="row between"><h1>Products</h1><a class="btn primary" href="#/products/new">+ Add product</a></div>' +
        '<div class="card row"><input id="ps" placeholder="Search products" style="flex:1;min-width:180px"><select id="pc" style="max-width:220px"><option value="">All categories</option>' + cats.map(function (c) { return '<option value="' + c.id + '">' + esc(c.name) + '</option>'; }).join('') + '</select></div><div class="list" id="pl"></div>';
      function draw() {
        var q = $('#ps').value.toLowerCase(), c = $('#pc').value;
        $('#pl').innerHTML = ps.filter(function (p) { return (!q || p.name.toLowerCase().indexOf(q) >= 0) && (!c || String(p.category_id) === c); }).map(function (p) {
          var prices = p.variations.map(function (v) { return v.price_cents; }), lo = Math.min.apply(null, prices), hi = Math.max.apply(null, prices);
          var unset = p.variations.some(function (v) { return v.stock == null; }), stock = p.variations.reduce(function (t, v) { return t + (v.stock || 0); }, 0);
          var tags = (p.status === 'hidden' ? '<span class="badge">Hidden</span> ' : '') + (p.featured ? '<span class="badge b-ok">Featured</span> ' : '') + (p.is_sample ? '<span class="badge">Sample photo</span> ' : '') +
            (!p.price_confirmed ? '<span class="badge b-warn">Price unconfirmed</span> ' : '') + (unset ? '<span class="badge b-warn">Quantity not set</span> ' : stock <= 0 ? '<span class="badge b-bad">Out of stock</span> ' : '') + (p.square_item_id ? '<span class="badge b-ok">In Square</span>' : '');
          return '<a class="item" href="#/products/' + p.id + '">' + (p.image ? '<img src="' + esc(p.image) + '" alt="">' : '<span class="thumb"></span>') + '<span><span class="t">' + esc(p.name) + '</span> <span class="muted small">' + esc(p.category_name || 'No category') + '</span><br>' + tags + '</span>' +
            '<span class="right"><span class="money">' + money(lo) + (hi !== lo ? '–' + money(hi) : '') + '</span><br><span class="muted small">' + (unset ? 'qty ?' : stock + ' in stock') + '</span></span></a>';
        }).join('') || '<p class="muted center pad">No products.</p>';
      }
      $('#ps').oninput = draw; $('#pc').onchange = draw; draw();
    }).catch(function (e) { app.innerHTML = '<p class="alert bad">' + esc(e.message) + '</p>'; });
  }

  // client-side resize so phone photos upload fast and fit the server limit
  function resize(file) {
    return new Promise(function (res, rej) {
      var img = new Image(), url = URL.createObjectURL(file);
      img.onload = function () {
        var max = 1600, s = Math.min(1, max / Math.max(img.width, img.height));
        var c = document.createElement('canvas'); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
        c.toBlob(function (b) { b ? res(b) : rej(new Error('Could not read photo')); }, 'image/jpeg', 0.85);
      };
      img.onerror = function () { URL.revokeObjectURL(url); rej(new Error('That file is not a photo this browser can read.')); };
      img.src = url;
    });
  }
  function uploadPhotos(pid, files) {
    return Promise.all(files.map(resize)).then(function (blobs) {
      var fd = new FormData(); blobs.forEach(function (b, i) { fd.append('photo', b, 'photo' + i + '.jpg'); });
      return api('/admin/products/' + pid + '/images', { method: 'POST', body: fd });
    });
  }

  function viewProduct(id) {
    var isNew = id === 'new';
    Promise.all([isNew ? Promise.resolve({ product: { name: '', description: '', category_id: '', featured: 0, status: 'active', variations: [{ name: 'Regular', price_cents: '', stock: '', sku: '' }], images: [] } }) : api('/admin/products/' + id), loadCats()]).then(function (res) {
      var p = res[0].product, queued = [];
      app.innerHTML = '<a href="#/products" class="muted small">← Products</a><h1>' + (isNew ? 'Add product' : esc(p.name)) + '</h1>' +
        (p.is_sample ? '<p class="alert">This item came from the store\'s Google photos. Replace the photo with a real one, confirm the price, or hide/delete it.</p>' : '') +
        '<div class="card"><h2>Photos</h2><p class="muted small">Take photos with your phone camera or pick from your gallery. The first photo is the main one.</p><div class="photos" id="phs"></div></div>' +
        '<form class="card form" id="pf"><label>Product name<input name="name" required maxlength="120" value="' + esc(p.name) + '"></label>' +
        '<label>Description<textarea name="description" rows="3" maxlength="3000">' + esc(p.description) + '</textarea></label>' +
        '<div class="grid g2"><label>Category<select name="category_id"><option value="">No category</option>' + cats.map(function (c) { return '<option value="' + c.id + '"' + (String(c.id) === String(p.category_id) ? ' selected' : '') + '>' + esc(c.name) + '</option>'; }).join('') + '</select></label>' +
        '<label>On the website<select name="status"><option value="active"' + (p.status === 'active' ? ' selected' : '') + '>Show on site</option><option value="hidden"' + (p.status === 'hidden' ? ' selected' : '') + '>Hidden</option></select></label></div>' +
        '<label class="check"><input type="checkbox" name="featured"' + (p.featured ? ' checked' : '') + '> Featured (shown first)</label>' +
        '<div><h3>Prices & quantities</h3><p class="muted small">Add a row for each size/color. Leave quantity empty only if you do not know it yet — the item cannot be bought online until it has a quantity.</p>' +
        '<table class="vtable"><thead><tr><th>Option</th><th>Price $</th><th>Qty</th><th>SKU</th><th></th></tr></thead><tbody id="vb"></tbody></table><button type="button" class="btn small" id="addV">+ Add option</button></div>' +
        '<button class="btn primary big">' + (isNew ? 'Save product' : 'Save changes') + '</button>' +
        (!isNew ? '<div class="row between"><button type="button" class="btn small" id="syncBtn">Sync to Square now</button><button type="button" class="btn danger small" id="delBtn">Delete product</button></div>' : '') + '</form>';
      var vb = $('#vb');
      function vrow(v) { var tr = document.createElement('tr'); tr.dataset.id = v.id || ''; tr.innerHTML = '<td><input name="vn" value="' + esc(v.name || 'Regular') + '" maxlength="60"></td><td><input name="vp" inputmode="decimal" value="' + esc(dollars(v.price_cents)) + '" required></td><td><input name="vs" inputmode="numeric" value="' + esc(v.stock == null ? '' : v.stock) + '"></td><td><input name="vk" value="' + esc(v.sku || '') + '" maxlength="40"></td><td><button type="button" class="btn small" data-rm>✕</button></td>'; vb.appendChild(tr); }
      p.variations.forEach(vrow);
      $('#addV').onclick = function () { vrow({ name: '', price_cents: '', stock: '', sku: '' }); };
      vb.addEventListener('click', function (e) { if (e.target.closest('[data-rm]')) { if ($$('tr', vb).length > 1) e.target.closest('tr').remove(); else toast('A product needs at least one price', true); } });
      function drawPhotos() {
        var ph = $('#phs');
        ph.innerHTML = p.images.map(function (im, i) { return '<div class="ph"><img src="' + esc(im.src) + '" alt="">' + (i === 0 ? '<span class="badge first">Main</span>' : '') + '<div class="ctl"><button type="button" data-l="' + i + '" aria-label="Move left">◀</button><button type="button" data-d="' + im.id + '" aria-label="Delete photo">🗑</button><button type="button" data-r="' + i + '" aria-label="Move right">▶</button></div></div>'; }).join('') +
          queued.map(function (f) { return '<div class="ph"><img src="' + URL.createObjectURL(f) + '" alt=""><span class="badge first">Uploads on save</span></div>'; }).join('') +
          '<label class="addph"><b>+</b>Take or add photos<input type="file" accept="image/*" capture="environment" multiple hidden id="fileIn"></label>' +
          '<label class="addph"><b>🖼</b>From gallery<input type="file" accept="image/*" multiple hidden id="fileIn2"></label>';
        [$('#fileIn'), $('#fileIn2')].forEach(function (inp) { inp.onchange = function () {
          var files = Array.prototype.slice.call(inp.files || []).slice(0, 10); if (!files.length) return;
          if (isNew) { queued = queued.concat(files); drawPhotos(); return; }
          toast('Uploading ' + files.length + ' photo(s)…');
          uploadPhotos(p.id, files).then(function () { toast('Photos added'); viewProduct(id); }).catch(function (e) { toast(e.message, true); });
        }; });
        $$('[data-d]', ph).forEach(function (b) { b.onclick = function () { if (confirm('Delete this photo?')) act(b, api('/admin/images/' + b.dataset.d, { method: 'DELETE' }), 'Photo deleted').then(function () { viewProduct(id); }); }; });
        function move(i, d) { var j = i + d; if (j < 0 || j >= p.images.length) return; var t = p.images[i]; p.images[i] = p.images[j]; p.images[j] = t;
          api('/admin/products/' + p.id + '/images/order', { method: 'POST', body: { ids: p.images.map(function (x) { return x.id; }) } }).then(drawPhotos).catch(function (e) { toast(e.message, true); }); }
        $$('[data-l]', ph).forEach(function (b) { b.onclick = function () { move(Number(b.dataset.l), -1); }; });
        $$('[data-r]', ph).forEach(function (b) { b.onclick = function () { move(Number(b.dataset.r), 1); }; });
      }
      drawPhotos();
      $('#pf').onsubmit = function (e) {
        e.preventDefault(); var f = e.target;
        var body = { name: f.name.value, description: f.description.value, category_id: f.category_id.value || null, status: f.status.value, featured: f.featured.checked,
          variations: $$('tr', vb).map(function (tr) { return { id: tr.dataset.id ? Number(tr.dataset.id) : null, name: $('[name=vn]', tr).value, price: $('[name=vp]', tr).value, stock: $('[name=vs]', tr).value, sku: $('[name=vk]', tr).value }; }) };
        checkedSave(f.querySelector('.big'), 'product', body, function () { return api(isNew ? '/admin/products' : '/admin/products/' + p.id, { method: isNew ? 'POST' : 'PUT', body: body }); },
          { productId: isNew ? null : p.id, hasPhoto: queued.length > 0 || (p.images || []).length > 0 }).then(function (r) {
          if (!r) return;
          var pid = isNew ? r.id : p.id;
          var next = queued.length ? uploadPhotos(pid, queued) : Promise.resolve();
          return next.then(function () {
            if (r.sync && r.sync.error) toast(r.sync.error, true); else toast(isNew ? 'Product added' : 'Saved');
            if (isNew) go('#/products/' + pid); else viewProduct(id);
          });
        }).catch(function () {});
      };
      if ($('#delBtn')) $('#delBtn').onclick = function () { if (confirm('Delete "' + p.name + '" from the website' + (p.square_item_id ? ' and Square' : '') + '? Past orders keep their record.')) act($('#delBtn'), api('/admin/products/' + p.id, { method: 'DELETE' })).then(function (r) { toast(r.note || 'Deleted', !!r.note); go('#/products'); }); };
      if ($('#syncBtn')) $('#syncBtn').onclick = function () { act($('#syncBtn'), api('/admin/products/' + p.id + '/sync', { method: 'POST' })).then(function (r) { toast(r.error || r.skipped || 'Synced to Square', !!r.error); }); };
    }).catch(function (e) { app.innerHTML = '<p class="alert bad">' + esc(e.message) + '</p>'; });
  }

  // ---------------- quantities ----------------
  function viewStock() {
    api('/admin/products').then(function (r) {
      var rows = [];
      r.products.forEach(function (p) { p.variations.forEach(function (v) { rows.push({ p: p, v: v }); }); });
      app.innerHTML = '<div class="row between"><h1>Quantities</h1><button class="btn primary" id="saveQ" disabled>Save changes</button></div>' +
        '<div class="card row"><input id="qs" placeholder="Search" style="flex:1;min-width:160px"><select id="qf" style="max-width:200px"><option value="">All</option><option value="unset">Quantity not set</option><option value="low">Low or out (≤2)</option></select></div>' +
        '<p class="muted small">Set how many you have. At 0 the website shows "Out of stock" right away.' + ' When Square is connected, changes are sent to Square too.</p><div class="list" id="ql"></div>';
      var changed = {};
      function draw() {
        var q = $('#qs').value.toLowerCase(), f = $('#qf').value;
        $('#ql').innerHTML = rows.filter(function (x) { var s = x.v.id in changed ? changed[x.v.id] : x.v.stock; return (!q || x.p.name.toLowerCase().indexOf(q) >= 0) && (!f || (f === 'unset' ? s === '' || s == null : s !== '' && s != null && Number(s) <= 2)); }).map(function (x) {
          var s = x.v.id in changed ? changed[x.v.id] : (x.v.stock == null ? '' : x.v.stock);
          return '<div class="item">' + (x.p.image ? '<img src="' + esc(x.p.image) + '" alt="">' : '<span class="thumb"></span>') + '<span><span class="t">' + esc(x.p.name) + '</span>' + (x.v.name !== 'Regular' ? ' — ' + esc(x.v.name) : '') + '<br><span class="muted small">' + money(x.v.price_cents) + (x.v.available != null && x.v.available !== x.v.stock ? ' · ' + x.v.available + ' free (others in checkouts)' : '') + '</span></span>' +
            '<span class="qty" data-v="' + x.v.id + '"><button type="button" data-m>−</button><input inputmode="numeric" value="' + esc(s) + '" placeholder="?"><button type="button" data-p>+</button></span></div>';
        }).join('') || '<p class="muted center pad">Nothing here.</p>';
      }
      $('#ql').addEventListener('click', function (e) {
        var q = e.target.closest('.qty'); if (!q) return; var inp = $('input', q), n = parseInt(inp.value || '0', 10) || 0;
        if (e.target.closest('[data-m]')) n = Math.max(0, n - 1); else if (e.target.closest('[data-p]')) n = n + 1; else return;
        inp.value = n; changed[q.dataset.v] = String(n); $('#saveQ').disabled = false;
      });
      $('#ql').addEventListener('input', function (e) { var q = e.target.closest('.qty'); if (!q) return; changed[q.dataset.v] = e.target.value.replace(/\D/g, ''); $('#saveQ').disabled = false; });
      $('#qs').oninput = draw; $('#qf').onchange = draw; draw();
      $('#saveQ').onclick = function () {
        var changes = Object.keys(changed).map(function (k) { return { variation_id: Number(k), stock: changed[k] }; });
        act($('#saveQ'), api('/admin/stock', { method: 'POST', body: { changes: changes } })).then(function (r) { toast(r.squareErrors.length ? 'Saved; Square: ' + r.squareErrors[0] : 'Quantities saved', !!r.squareErrors.length); viewStock(); });
      };
    }).catch(function (e) { app.innerHTML = '<p class="alert bad">' + esc(e.message) + '</p>'; });
  }

  // ---------------- categories ----------------
  function viewCategories() {
    loadCats().then(function () {
      app.innerHTML = '<h1>Categories</h1><form class="card row" id="cf"><input name="name" placeholder="New category, e.g. 3D Prints" style="flex:1" required><button class="btn primary">Add</button></form><div class="list" id="cl"></div>';
      $('#cl').innerHTML = cats.map(function (c, i) { return '<div class="item cat"><span><input value="' + esc(c.name) + '" data-name="' + c.id + '"><span class="muted small">' + c.products + ' product(s)</span></span>' +
        '<span class="row"><label class="check small"><input type="checkbox" data-vis="' + c.id + '"' + (c.visible ? ' checked' : '') + '> Visible</label><button class="btn small" data-up="' + i + '">▲</button><button class="btn small" data-dn="' + i + '">▼</button><button class="btn small" data-save="' + c.id + '">Save</button><button class="btn small danger" data-del="' + c.id + '">✕</button></span></div>'; }).join('') || '<p class="muted">No categories yet.</p>';
      $('#cf').onsubmit = function (e) { e.preventDefault(); act(e.target.querySelector('button'), api('/admin/categories', { method: 'POST', body: { name: e.target.name.value } }), 'Category added').then(viewCategories); };
      function save(c, extra) { return api('/admin/categories/' + c.id, { method: 'PUT', body: Object.assign({ name: $('[data-name="' + c.id + '"]').value, visible: $('[data-vis="' + c.id + '"]').checked, sort: c.sort }, extra || {}) }); }
      $$('[data-save]').forEach(function (b) { b.onclick = function () { var c = cats.find(function (x) { return String(x.id) === b.dataset.save; }); act(b, save(c), 'Saved').then(viewCategories); }; });
      $$('[data-vis]').forEach(function (b) { b.onchange = function () { var c = cats.find(function (x) { return String(x.id) === b.dataset.vis; }); save(c).then(function () { toast('Saved'); }).catch(function (e) { toast(e.message, true); }); }; });
      function swap(i, d) { var j = i + d; if (j < 0 || j >= cats.length) return; var a = cats[i], b = cats[j];
        Promise.all([save(a, { sort: j }), save(b, { sort: i })]).then(function () { return Promise.all(cats.map(function (c, k) { return k === i || k === j ? null : save(c, { sort: k }); })); }).then(viewCategories).catch(function (e) { toast(e.message, true); }); }
      $$('[data-up]').forEach(function (b) { b.onclick = function () { swap(Number(b.dataset.up), -1); }; });
      $$('[data-dn]').forEach(function (b) { b.onclick = function () { swap(Number(b.dataset.dn), 1); }; });
      $$('[data-del]').forEach(function (b) { b.onclick = function () { if (confirm('Delete this category? Its products stay, just without a category.')) act(b, api('/admin/categories/' + b.dataset.del, { method: 'DELETE' }), 'Deleted').then(viewCategories); }; });
    }).catch(function (e) { app.innerHTML = '<p class="alert bad">' + esc(e.message) + '</p>'; });
  }

  // ---------------- settings ----------------
  function viewSettings() {
    var qs = new URLSearchParams(location.hash.split('?')[1] || '');
    api('/admin/settings').then(function (r) {
      var s = r.settings, q = r.square, tiers = []; try { tiers = JSON.parse(s.shipping_tiers || '[]'); } catch (e) {}
      var isNatan = me.kind === 'main';
      var sqMsg = !(isNatan || me.kind === 'developer') ? '' : qs.get('square') === 'connected' ? '<p class="alert" style="border-color:var(--ok)">Square is connected. Next: tap "Send all products to Square".</p>' : qs.get('square') === 'error' ? '<p class="alert bad">Square could not connect. Please try again. If it keeps happening, tell Israel.</p>' : qs.get('square') === 'denied' ? '<p class="alert">You did not allow access on Square\'s page, so nothing changed.</p>' : '';
      var sqBody;
      if (!isNatan) {
        // Everyone except Natan only sees whether Square is connected.
        sqBody = q.connected ? '<p><span class="badge b-ok">✓ Square connected</span> ' + esc(q.locationName || '') + '</p>' +
            (me.kind === 'developer' ? (q.feeReady ? '<p><span class="badge b-ok">✓ Delivery fee goes to Black Daddy Tech</span></p>'
              : '<p class="alert">The delivery-fee permission is not on yet, so delivery fees stay in the store\'s Square account. Tap below and sign in with the <b>Ageless</b> Square account, then tap Allow.</p><button class="btn primary big" id="conn">Update Square permissions</button>') : '')
          : '<p><span class="badge b-warn">Waiting for Natan to connect Square</span></p><p class="muted small">Only Natan can connect Square, from his own login.</p>';
      } else if (!q.appConfigured) {
        sqBody = '<p>Online card payments are not ready yet. Israel is finishing this part.</p>';
      } else if (q.connected) {
        sqBody = (q.feeReady ? '' : '<p class="alert">One quick step: tap <b>Update Square permissions</b>, then tap <b>Allow</b> on Square\'s page. This lets the delivery fee customers pay go to Black Daddy Tech, who buys your USPS shipping labels. Your product money and the Indiana sales tax still come straight to you.</p><button class="btn primary big" id="conn">Update Square permissions</button><div class="sep"></div>') +
          '<p><span class="badge b-ok">✓ Connected</span> ' + esc(q.locationName || '') + '<br><span class="muted small">Since ' + when(q.connectedAt) + '. Money from website orders goes straight into your Square account.</span></p>' +
          (q.locations.length > 1 ? '<label>Store location<select id="loc">' + q.locations.map(function (l) { return '<option value="' + esc(l.id) + '"' + (l.id === q.locationId ? ' selected' : '') + '>' + esc(l.name) + '</option>'; }).join('') + '</select></label>' : '') +
          '<div class="row" style="margin-top:10px"><button class="btn primary" id="pushAll">Send all products to Square</button><button class="btn" id="pullStock">Get stock & prices from Square</button><button class="btn" id="imp">Import items from Square</button></div>' +
          '<div class="sep"></div><button class="btn danger small" id="disc">Disconnect Square</button>';
      } else {
        sqBody = '<p>Connect your Square account so customers can pay online. You log in on Square\'s own page and tap Allow. We never see your Square password.</p><button class="btn primary big" id="conn">Connect Square</button>';
      }
      app.innerHTML = '<h1>Settings</h1>' + sqMsg +
        '<div class="card"><h2>Square payments</h2>' + sqBody + '</div>' +
        '<form class="card form" id="sf"><h2>Pickup & shipping</h2>' +
        '<label class="check"><input type="checkbox" name="pickup_enabled"' + (s.pickup_enabled === '1' ? ' checked' : '') + '> Offer in-store pickup</label>' +
        '<label>Pickup instructions (shown at checkout and in emails)<textarea name="pickup_instructions" rows="2">' + esc(s.pickup_instructions) + '</textarea></label>' +
        '<label class="check"><input type="checkbox" name="shipping_enabled"' + (s.shipping_enabled === '1' ? ' checked' : '') + '> Offer home delivery (US only)</label>' +
        '<div class="grid g2"><label>Shipping price rule<select name="shipping_mode"><option value="flat"' + (s.shipping_mode !== 'tiers' ? ' selected' : '') + '>One flat rate</option><option value="tiers"' + (s.shipping_mode === 'tiers' ? ' selected' : '') + '>Rate by order total</option></select></label>' +
        '<label>Flat rate ($)<input name="shipping_flat_cents" inputmode="decimal" value="' + esc(dollars(s.shipping_flat_cents)) + '" placeholder="e.g. 8.00"></label></div>' +
        '<div id="tiers"><p class="muted small">Rate by order total: each row = "orders from $X pay $Y shipping".</p><table class="vtable"><tbody id="tb"></tbody></table><button type="button" class="btn small" id="addT">+ Add row</button></div>' +
        '<label>Free shipping on orders over ($, optional)<input name="shipping_free_over_cents" inputmode="decimal" value="' + esc(dollars(s.shipping_free_over_cents)) + '"></label>' +
        '<label>Shipping note (shown at checkout)<input name="shipping_note" value="' + esc(s.shipping_note) + '"></label>' +
        '<p class="muted small">Delivery only appears on the website once Square is connected, because delivery orders must be paid online.</p>' +
        '<h2 style="margin-top:8px">Paying & timing</h2>' +
        '<label class="check"><input type="checkbox" name="pay_in_store_enabled"' + (s.pay_in_store_enabled === '1' ? ' checked' : '') + '> Let pickup customers pay at the store (cash or card at the counter)</label>' +
        '<p class="muted small">While Square is not connected, pay-at-pickup is the only way to order, so it stays on.</p>' +
        '<label>When is a pickup order usually ready? (shown at checkout and in the confirmation email)<input name="pickup_ready_text" maxlength="160" value="' + esc(s.pickup_ready_text) + '" placeholder="e.g. Ready in about 2 hours · Ready today by 4 PM"></label>' +
        '<label>How long does delivery take? (shown at checkout and in the confirmation email)<input name="shipping_time_text" maxlength="160" value="' + esc(s.shipping_time_text) + '" placeholder="e.g. Usually arrives in 3–5 business days"></label>' +
        '<label>Usual delivery time in business days (pre-fills the arrival day when you mark an order shipped)<input name="delivery_days" type="number" min="1" max="30" value="' + esc(s.delivery_days || '4') + '"></label>' +
        '<label>Hold "reserve, pay at the store" orders for (hours) — after that the items go back on the shelf by themselves<input name="reserve_hold_hours" type="number" min="1" max="168" value="' + esc(s.reserve_hold_hours || '48') + '"></label>' +
        '<p class="muted small">Pickup orders paid online have no time limit.</p>' +
        '<h2 style="margin-top:8px">Delivery labels (USPS)</h2>' +
        '<p class="muted small">Delivery prices come live from USPS for each address. The label is bought automatically when an order is paid, and USPS is booked to pick up packages at the store. The delivery fee pays for the label (it goes to Black Daddy Tech); you keep the product price and the Indiana sales tax. The flat rate above is only a backup.</p>' +
        '<label class="check"><input type="checkbox" name="label_auto"' + (s.label_auto !== 'off' ? ' checked' : '') + '> Make the shipping label automatically when an order is paid</label>' +
        '<label class="check"><input type="checkbox" name="auto_pickup"' + (s.auto_pickup !== 'off' ? ' checked' : '') + '> Book the USPS pickup at the store automatically</label>' +
        '<label>Note for the USPS driver<input name="carrier_pickup_note" maxlength="120" value="' + esc(s.carrier_pickup_note) + '"></label>' +
        '<div class="grid g2"><label>Label paper<select name="label_format"><option value="4x6"' + (s.label_format !== 'letter' ? ' selected' : '') + '>4×6 label printer</option><option value="letter"' + (s.label_format === 'letter' ? ' selected' : '') + '>Regular letter paper</option></select></label>' +
        '<label>Usual box size (inches, L×W×H)<input name="parcel_in" value="' + esc(s.parcel_in || '10x8x4') + '"></label></div>' +
        '<div class="grid g2"><label>Usual item weight (grams)<input name="item_weight_grams" type="number" min="1" value="' + esc(s.item_weight_grams || '200') + '"></label>' +
        '<label>Box & packing weight (grams)<input name="packaging_weight_grams" type="number" min="0" value="' + esc(s.packaging_weight_grams || '60') + '"></label></div>' +
        '<p class="muted small" style="margin-bottom:4px"><b>Ship from</b> (printed on every label; USPS picks up here)</p>' +
        '<div class="grid g2"><label>Name<input name="ship_from_name" value="' + esc(s.ship_from_name) + '"></label><label>Phone<input name="ship_from_phone" value="' + esc(s.ship_from_phone) + '"></label></div>' +
        '<label>Street<input name="ship_from_street1" value="' + esc(s.ship_from_street1) + '"></label>' +
        '<label>Suite / mall unit (optional)<input name="ship_from_street2" value="' + esc(s.ship_from_street2) + '"></label>' +
        '<div class="grid g2"><label>City<input name="ship_from_city" value="' + esc(s.ship_from_city) + '"></label><label>State<input name="ship_from_state" maxlength="2" value="' + esc(s.ship_from_state) + '"></label></div>' +
        '<label>ZIP<input name="ship_from_zip" value="' + esc(s.ship_from_zip) + '"></label>' +
        '<h2 style="margin-top:8px">Sale</h2>' +
        (r.saleActive ? '<p><span class="badge b-ok">Live now</span> ' + esc(r.saleActive.label) + '</p>' : '') +
        '<label class="check"><input type="checkbox" name="sale_enabled"' + (s.sale_enabled === '1' ? ' checked' : '') + '> Sale is on</label>' +
        '<div class="grid g2"><label>Percent off<input name="sale_percent" inputmode="numeric" value="' + esc(s.sale_percent) + '" placeholder="e.g. 50"></label>' +
        '<label>Applies to<select name="sale_category_id"><option value="">Everything in the store</option>' + r.categories.map(function (c) { return '<option value="' + c.id + '"' + (String(c.id) === String(s.sale_category_id) ? ' selected' : '') + '>' + esc(c.name) + ' only</option>'; }).join('') + '</select></label></div>' +
        '<div class="grid g2"><label>Banner text<input name="sale_label" maxlength="140" value="' + esc(s.sale_label) + '" placeholder="e.g. Black Friday — 50% off everything"></label>' +
        '<label>Last day of the sale (optional)<input name="sale_ends" type="date" value="' + esc(s.sale_ends) + '"></label></div>' +
        '<p class="muted small">Sale prices show crossed out on the website and are charged at checkout. The sale ends by itself after the last day.</p>' +
        '<h2 style="margin-top:8px">Website text</h2>' +
        '<label class="check"><input type="checkbox" name="bestsellers_enabled"' + (s.bestsellers_enabled !== '0' ? ' checked' : '') + '> Show the "Best Sellers" row (top 5) on the website</label>' +
        '<label>Announcement bar (top of the shop; leave empty to hide)<input name="site_announcement" maxlength="140" value="' + esc(s.site_announcement) + '" placeholder="e.g. New Demon Slayer plush just arrived!"></label>' +
        '<label>Rolling banner words (one per line)<textarea name="marquee_items" rows="5">' + esc(jsonList(s.marquee_items).join('\n')) + '</textarea></label>' +
        '<label>Store address (shown in Visit Us)<textarea name="store_address" rows="3">' + esc(s.store_address) + '</textarea></label>' +
        '<p class="muted small" style="margin-bottom:4px">Store hours</p><table class="vtable"><tbody id="hb"></tbody></table><button type="button" class="btn small" id="addH">+ Add hours row</button>' +
        '<h2 style="margin-top:8px">Store contact</h2><div class="grid g2"><label>Email for new-order alerts<input name="store_email" type="email" value="' + esc(s.store_email) + '"></label><label>Store phone<input name="store_phone" value="' + esc(s.store_phone) + '"></label></div>' +
        '<label>Hold items in a shopper\'s checkout for (minutes)<input name="hold_minutes" inputmode="numeric" value="' + esc(s.hold_minutes) + '"></label>' +
        '<p class="muted small">Email sending: ' + (r.email.configured ? '<span class="badge b-ok">on</span> from ' + esc(r.email.from) : '<span class="badge b-warn">not set up</span> — emails are saved in Emails so nothing is lost') + '</p>' +
        '<button class="btn primary big">Save settings</button></form>' +
        '<div class="card"><h2>My password</h2><form class="form" id="pw"><label>Current password<input name="current" type="password" autocomplete="current-password"></label><label>New password (10+ characters)<input name="password" type="password" minlength="10" autocomplete="new-password"></label><button class="btn">Change password</button></form></div>' +
        (can('staff') ? '<p class="small"><a href="#/log">System log</a></p>' : '');
      var tb = $('#tb');
      function trow(t) { var tr = document.createElement('tr'); tr.innerHTML = '<td>From $<input name="tmin" inputmode="decimal" value="' + esc(dollars(t.min_cents)) + '"></td><td>pay $<input name="trate" inputmode="decimal" value="' + esc(dollars(t.rate_cents)) + '"></td><td><button type="button" class="btn small" data-rm>✕</button></td>'; tb.appendChild(tr); }
      (tiers.length ? tiers : [{ min_cents: 0, rate_cents: '' }]).forEach(trow);
      $('#addT').onclick = function () { trow({ min_cents: '', rate_cents: '' }); };
      tb.onclick = function (e) { if (e.target.closest('[data-rm]')) e.target.closest('tr').remove(); };
      var hb = $('#hb');
      function hrow(h) { var tr = document.createElement('tr'); tr.innerHTML = '<td><input name="hday" placeholder="Days" value="' + esc(h[0] || '') + '"></td><td><input name="htime" placeholder="Hours" value="' + esc(h[1] || '') + '"></td><td><button type="button" class="btn small" data-rm>✕</button></td>'; hb.appendChild(tr); }
      (jsonList(s.store_hours).length ? jsonList(s.store_hours) : [['', '']]).forEach(hrow);
      $('#addH').onclick = function () { hrow(['', '']); };
      hb.onclick = function (e) { if (e.target.closest('[data-rm]')) e.target.closest('tr').remove(); };
      function mode() { $('#tiers').hidden = $('[name=shipping_mode]').value !== 'tiers'; } $('[name=shipping_mode]').onchange = mode; mode();
      $('#sf').onsubmit = function (e) {
        e.preventDefault(); var f = e.target;
        var body = {
          pickup_enabled: f.pickup_enabled.checked, pickup_instructions: f.pickup_instructions.value, shipping_enabled: f.shipping_enabled.checked, shipping_mode: f.shipping_mode.value,
          shipping_flat_cents: f.shipping_flat_cents.value, shipping_free_over_cents: f.shipping_free_over_cents.value, shipping_note: f.shipping_note.value, store_email: f.store_email.value, store_phone: f.store_phone.value, hold_minutes: f.hold_minutes.value,
          shipping_tiers: $$('tr', tb).filter(function (tr) { return $('[name=trate]', tr).value !== ''; }).map(function (tr) { return { min: $('[name=tmin]', tr).value || '0', rate: $('[name=trate]', tr).value }; }),
          pay_in_store_enabled: f.pay_in_store_enabled.checked, pickup_ready_text: f.pickup_ready_text.value, shipping_time_text: f.shipping_time_text.value, delivery_days: f.delivery_days.value, reserve_hold_hours: f.reserve_hold_hours.value,
          label_auto: f.label_auto.checked ? 'on' : 'off', auto_pickup: f.auto_pickup.checked ? 'on' : 'off', carrier_pickup_note: f.carrier_pickup_note.value, label_format: f.label_format.value,
          parcel_in: f.parcel_in.value, item_weight_grams: f.item_weight_grams.value, packaging_weight_grams: f.packaging_weight_grams.value,
          ship_from_name: f.ship_from_name.value, ship_from_phone: f.ship_from_phone.value, ship_from_street1: f.ship_from_street1.value, ship_from_street2: f.ship_from_street2.value,
          ship_from_city: f.ship_from_city.value, ship_from_state: f.ship_from_state.value, ship_from_zip: f.ship_from_zip.value,
          sale_enabled: f.sale_enabled.checked, sale_percent: f.sale_percent.value, sale_category_id: f.sale_category_id.value, sale_label: f.sale_label.value, sale_ends: f.sale_ends.value,
          bestsellers_enabled: f.bestsellers_enabled.checked, site_announcement: f.site_announcement.value, marquee_items: f.marquee_items.value.split('\n'), store_address: f.store_address.value,
          store_hours: $$('tr', hb).map(function (tr) { return [$('[name=hday]', tr).value, $('[name=htime]', tr).value]; }) };
        checkedSave(f.querySelector('.big'), 'settings', body, function () { return api('/admin/settings', { method: 'PUT', body: body }); }).then(function (x) { if (x) { toast('Settings saved'); viewSettings(); } });
      };
      $('#pw').onsubmit = function (e) { e.preventDefault(); act(e.target.querySelector('button'), api('/admin/password', { method: 'POST', body: { current: e.target.current.value, password: e.target.password.value } }), 'Password changed').then(function () { e.target.reset(); }); };
      if ($('#conn')) $('#conn').onclick = function () { act($('#conn'), api('/admin/square/connect')).then(function (x) { location.href = x.url; }); };
      if ($('#disc')) $('#disc').onclick = function () { if (confirm('Disconnect Square? Online checkout will stop until you connect again.')) act($('#disc'), api('/admin/square/disconnect', { method: 'POST' }), 'Disconnected').then(viewSettings); };
      if ($('#loc')) $('#loc').onchange = function () { api('/admin/square/location', { method: 'POST', body: { locationId: $('#loc').value } }).then(function () { toast('Location saved'); }).catch(function (e) { toast(e.message, true); }); };
      if ($('#pullStock')) $('#pullStock').onclick = function () { act($('#pullStock'), api('/admin/square/pull-stock', { method: 'POST' })).then(function (x) { toast('Updated ' + x.updated + ' stock counts from Square'); }); };
      if ($('#imp')) $('#imp').onclick = function () { act($('#imp'), api('/admin/square/import', { method: 'POST' })).then(function (x) { toast(x.note); }); };
      if ($('#pushAll')) $('#pushAll').onclick = function () {
        var b = $('#pushAll'); busy(b, true);
        (function step() { api('/admin/square/push', { method: 'POST' }).then(function (x) {
          if (x.errors.length) { busy(b, false); toast(x.errors[0], true); return; }
          if (x.remaining > 0) { b.textContent = x.remaining + ' left…'; step(); } else { busy(b, false); toast('All products are in Square'); }
        }).catch(function (e) { busy(b, false); toast(e.message, true); }); })();
      };
    }).catch(function (e) { app.innerHTML = '<p class="alert bad">' + esc(e.message) + '</p>'; });
  }

  // ---------------- staff, invites, activity ----------------
  function permBoxes(selected, full) {
    return '<label class="check"><input type="radio" name="mode" value="full"' + (full ? ' checked' : '') + (me.role === 'owner' ? '' : ' disabled') + '> <b>Full access — same as ' + (me.role === 'owner' ? 'me' : 'an owner') + '</b></label>' +
      '<label class="check"><input type="radio" name="mode" value="custom"' + (full ? '' : ' checked') + '> <b>Choose what they can do:</b></label><div class="grid" style="padding-left:24px">' +
      Object.keys(PL).map(function (k) { return '<label class="check"><input type="checkbox" name="perm" value="' + k + '"' + (selected.indexOf(k) >= 0 ? ' checked' : '') + (((k === 'staff' || k === 'ai') && me.role !== 'owner') ? ' disabled' : '') + '> ' + esc(PL[k]) + '</label>'; }).join('') + '</div>';
  }
  function readPerms(root) { return { full: $('input[name=mode]:checked', root).value === 'full', perms: $$('input[name=perm]:checked', root).map(function (x) { return x.value; }) }; }
  function shareLink(link, name) {
    var text = 'Hi' + (name ? ' ' + name : '') + '! Here is your Ageless admin invite. Open it to set up your login: ' + link;
    var m = modal('<h2>Invite link ready</h2><p class="muted small">Send it by text or email. It works once and expires in 7 days.</p><input readonly id="lnk" value="' + esc(link) + '">' +
      '<div class="row" style="margin-top:12px"><button class="btn primary" id="cp">Copy link</button>' + (navigator.share ? '<button class="btn" id="sh">Share…</button>' : '') +
      '<a class="btn" href="sms:?&body=' + encodeURIComponent(text) + '">Text it</a><a class="btn" href="mailto:?subject=' + encodeURIComponent('Your Ageless admin invite') + '&body=' + encodeURIComponent(text) + '">Email it</a><button class="btn" data-close>Done</button></div>');
    $('#cp', m).onclick = function () { var i = $('#lnk', m); i.select(); (navigator.clipboard ? navigator.clipboard.writeText(link) : Promise.reject()).then(function () { toast('Link copied'); }).catch(function () { document.execCommand('copy'); toast('Link copied'); }); };
    if ($('#sh', m)) $('#sh', m).onclick = function () { navigator.share({ title: 'Ageless admin invite', text: text, url: link }).catch(function () {}); };
    m.addEventListener('click', function (e) { if (e.target.closest('[data-close]')) viewStaff(); });
  }
  function viewStaff() {
    Promise.all([api('/admin/staff'), api('/admin/invites')]).then(function (res) {
      var r = res[0], inv = res[1].invites.filter(function (i) { return i.state === 'open'; });
      PL = r.permLabels || PL;
      app.innerHTML = '<div class="row between"><h1>Staff</h1><button class="btn primary" id="invBtn">+ Employee access</button></div>' +
        '<p class="muted small">Create an invite link, choose what the person can do, and send it to them. They open it, type their name and a password, and they\'re in. You can see everything they do under Activity.</p>' +
        '<div class="list">' + r.staff.map(function (s) {
          var full = s.role === 'owner', isMain = s.kind === 'main', isDev = s.kind === 'developer';
          var label = isMain ? '<span class="badge b-ok">Store owner</span>' : isDev ? '<span class="badge">Developer (Israel)</span>' : full ? '<span class="badge b-ok">Full access</span>' : '<span class="badge">Employee</span>';
          if (isMain && !s.has_password) label += ' <span class="badge b-warn">Password not made yet</span>';
          var locked = isMain && me.kind !== 'developer';
          return '<div class="item" style="grid-template-columns:1fr"><div class="row between"><span><span class="t">' + esc(s.name) + '</span> ' + label +
            (s.online ? ' <span class="badge b-ok">● Online now</span>' : '') + (s.active ? '' : ' <span class="badge b-bad">Disabled</span>') + '<br><span class="muted small">' + (isMain ? '' : esc(s.email) + ' · ') + 'last login ' + (s.last_login ? when(s.last_login) : 'never') + '</span>' +
            (s.last_action ? '<br><span class="muted small">Last action: ' + esc(s.last_action.split(' · ')[0]) + ' · ' + when(s.last_action.split(' · ')[1]) + '</span>' : '') + '</span></div>' +
            (full ? '' : '<div class="small muted" style="margin:6px 0">Can: ' + (s.perms.map(function (p) { return esc((PL[p] || p).split(',')[0]); }).join(' · ') || 'nothing yet') + '</div>') +
            '<div class="row" style="margin-top:6px"><a class="btn small primary" href="#/staff/' + s.id + '">Activity</a>' + (s.id === me.id ? '<span class="muted small">(you)</span>' : isMain ? (me.kind === 'developer' ? '<button class="btn small primary" data-mainlink>Natan\'s setup link</button>' : '') :
              '<button class="btn small" data-perm-edit="' + s.id + '">Permissions</button><button class="btn small" data-act="' + s.id + '" data-to="' + (s.active ? 0 : 1) + '">' + (s.active ? 'Disable' : 'Enable') + '</button><button class="btn small" data-pw="' + s.id + '">Reset password</button>') + '</div></div>';
        }).join('') + '</div>' +
        '<div class="card" style="margin-top:14px"><h2>Open invite links</h2>' + (inv.length ? '<table class="simple">' + inv.map(function (i) { return '<tr><td>' + esc(i.name || i.email || 'Anyone with the link') + '<br><span class="muted small">' + (i.role === 'owner' ? 'Full access' : i.perms.length + ' permission(s)') + ' · expires ' + when(i.expires_at) + '</span></td><td class="right"><button class="btn small danger" data-cancel="' + i.id + '">Cancel</button></td></tr>'; }).join('') + '</table>' : '<p class="muted">None.</p>') + '</div>' +
        '<p><a href="#/activity" class="btn">See everyone\'s activity</a></p>';
      $$('[data-mainlink]').forEach(function (b) { b.onclick = function () {
        act(b, api('/admin/main-setup-link', { method: 'POST' })).then(function (r) {
          var m = modal('<h2>Natan\'s setup link</h2><p class="notr">' + L('Send this link to Natan (text or WhatsApp). He opens it, makes his password once, and he\'s in. It works <b>one time</b> and stops working after <b>' + r.expires_days + ' days</b>. Making a new link cancels the old one. If he ever forgets his password, make a new link here.',
            'שולחים את הקישור הזה לנתן (SMS או וואטסאפ). הוא פותח אותו, בוחר סיסמה פעם אחת, ונכנס. הקישור עובד <b>פעם אחת בלבד</b> ומפסיק לעבוד אחרי <b>' + r.expires_days + ' ימים</b>. יצירת קישור חדש מבטלת את הקודם. אם הוא שוכח את הסיסמה, יוצרים כאן קישור חדש.') + '</p>' +
            '<input class="notr" readonly value="' + esc(r.link) + '" style="width:100%" onclick="this.select()"><div class="row" style="margin-top:10px"><button class="btn primary" id="mlCopy">Copy link</button>' + (navigator.share ? '<button class="btn" id="mlShare">Share…</button>' : '') + '<button class="btn" data-close>Close</button></div>');
          $('#mlCopy', m).onclick = function () { (navigator.clipboard ? navigator.clipboard.writeText(r.link) : Promise.reject()).then(function () { toast('Link copied'); }, function () { toast('Select the link and copy it', true); }); };
          if ($('#mlShare', m)) $('#mlShare', m).onclick = function () { navigator.share({ title: 'Ageless admin', text: 'Natan, open this to make your Ageless admin password:', url: r.link }).catch(function () {}); };
        });
      }; });
      $('#invBtn').onclick = function () {
        var m = modal('<h2>Employee access</h2><form class="form" id="invf"><label>Their name (optional)<input name="name" maxlength="60"></label><label>Their email (optional — locks the link to this email)<input name="email" type="email"></label>' +
          permBoxes(['orders', 'products', 'stock'], false) + '<label>Link works for<select name="days"><option value="1">1 day</option><option value="7" selected>7 days</option><option value="30">30 days</option></select></label>' +
          '<div class="row"><button class="btn primary">Create invite link</button><button type="button" class="btn" data-close>Cancel</button></div></form>');
        $('#invf', m).onsubmit = function (e) { e.preventDefault(); var f = e.target, p = readPerms(f);
          act(f.querySelector('.primary'), api('/admin/invites', { method: 'POST', body: { name: f.name.value, email: f.email.value, days: f.days.value, full: p.full, perms: p.perms } })).then(function (x) { m.remove(); shareLink(x.link, f.name.value); }); };
      };
      $$('[data-perm-edit]').forEach(function (b) { b.onclick = function () {
        var s = r.staff.find(function (x) { return String(x.id) === b.dataset.permEdit; });
        var m = modal('<h2>' + esc(s.name) + '\'s access</h2><form class="form" id="pf2">' + permBoxes(s.perms, s.role === 'owner') + '<div class="row"><button class="btn primary">Save</button><button type="button" class="btn" data-close>Cancel</button></div></form>');
        $('#pf2', m).onsubmit = function (e) { e.preventDefault(); var p = readPerms(e.target);
          act(e.target.querySelector('.primary'), api('/admin/staff/' + s.id, { method: 'PUT', body: p.full ? { role: 'owner' } : { role: me.role === 'owner' ? 'employee' : undefined, perms: p.perms } }), 'Access updated').then(function () { m.remove(); viewStaff(); }); };
      }; });
      $$('[data-act]').forEach(function (b) { b.onclick = function () { act(b, api('/admin/staff/' + b.dataset.act, { method: 'PUT', body: { active: b.dataset.to === '1' } }), 'Updated').then(viewStaff); }; });
      $$('[data-pw]').forEach(function (b) { b.onclick = function () { var p = prompt('New temporary password (10+ characters):'); if (p) act(b, api('/admin/staff/' + b.dataset.pw, { method: 'PUT', body: { password: p } }), 'Password reset'); }; });
      $$('[data-cancel]').forEach(function (b) { b.onclick = function () { act(b, api('/admin/invites/' + b.dataset.cancel, { method: 'DELETE' }), 'Invite canceled').then(viewStaff); }; });
    }).catch(function (e) { app.innerHTML = '<p class="alert bad">' + esc(e.message) + '</p>'; });
  }
  function viewActivity(staffId) {
    var rows = [], before = null;
    app.innerHTML = '<a href="#/staff" class="muted small">← Staff</a><h1 id="actH">Activity</h1><p class="muted small">Logins, logouts and every change made in the admin, newest first.</p><div class="card"><ul class="timeline" id="al"></ul><div class="center" id="am"></div></div>';
    function load() {
      api('/admin/activity?' + (staffId ? 'staff=' + staffId + '&' : '') + (before ? 'before=' + before : '')).then(function (r) {
        rows = rows.concat(r.activity); if (r.activity.length) before = r.activity[r.activity.length - 1].id;
        if (staffId && rows[0]) $('#actH').textContent = (rows[0].name || rows[0].email) + ' — activity';
        $('#al').innerHTML = rows.map(function (a) {
          var txt = esc(a.action).replace(/order #(\d+)/, '<a href="#/orders/$1">order #$1</a>').replace(/product #(\d+)/, '<a href="#/products/$1">product #$1</a>');
          return '<li><b>' + when(a.at) + (staffId ? '' : ' · ' + esc(a.name || a.email || 'unknown')) + (a.ip ? ' · ' + esc(a.ip) : '') + '</b>' + txt + '</li>';
        }).join('') || '<li class="muted">Nothing yet.</li>';
        $('#am').innerHTML = r.more ? '<button class="btn small">Load older</button>' : '';
        if (r.more) $('#am button').onclick = load;
      }).catch(function (e) { toast(e.message, true); });
    }
    load();
  }
  function viewJoin() {
    var t = new URLSearchParams(location.hash.split('?')[1] || '').get('t') || '';
    api('/admin/join/' + encodeURIComponent(t)).then(function (i) {
      app.innerHTML = '<div class="login card"><button class="link lang-toggle notr" data-lang-toggle type="button"></button><img class="logo" src="/assets/img/logo-sm.png" alt="Ageless"><h1 class="center">Join the Ageless team</h1>' +
        '<p class="muted small">You\'re invited with ' + (i.full ? '<b>full access</b>.' : 'access to:</p><ul class="small" style="margin:0 0 10px 18px">' + i.perms.map(function (p) { return '<li>' + esc(p) + '</li>'; }).join('') + '</ul><p class="muted small">') + ' Set up your login below.</p>' +
        '<form class="form" id="jf"><label>Your name<input name="name" required value="' + esc(i.name || '') + '"></label><label>Email<input name="email" type="email" required autocomplete="username" value="' + esc(i.email || '') + '"' + (i.email ? ' readonly' : '') + '></label>' +
        '<label>Choose a password (10+ characters)<input name="password" type="password" minlength="10" required autocomplete="new-password"></label><button class="btn primary big">Create my login</button></form></div>';
      $('#jf').onsubmit = function (e) { e.preventDefault(); var f = e.target;
        act(f.querySelector('button'), api('/admin/join/' + encodeURIComponent(t), { method: 'POST', body: { name: f.name.value, email: f.email.value, password: f.password.value } }), 'Welcome!').then(function () { me = null; go('#/'); }); };
    }).catch(function (e) { app.innerHTML = '<div class="login card"><button class="link lang-toggle notr" data-lang-toggle type="button"></button><img class="logo" src="/assets/img/logo-sm.png" alt="Ageless"><p class="alert bad">' + esc(e.message) + '</p><a class="btn" href="#/login">Go to login</a></div>'; });
  }

  // ---------------- emails / log / more ----------------
  function viewOutbox() {
    var id = new URLSearchParams(location.hash.split('?')[1] || '').get('id');
    if (id) {
      return api('/admin/outbox/' + id).then(function (r) {
        var m = r.email; app.innerHTML = '<a href="#/outbox" class="muted small">← Emails</a><h1>' + esc(m.subject) + '</h1><p>To ' + esc(m.to_email) + ' · ' + mailBadge(m.status) + (m.error && me.kind === 'developer' ? ' <span class="small muted">' + esc(m.error) + '</span>' : '') + '</p>' +
          (m.status !== 'sent' && m.to_email.indexOf('@') > 0 ? '<p><a class="btn primary" href="mailto:' + encodeURIComponent(m.to_email) + '?subject=' + encodeURIComponent(m.subject) + '">Send it from my email app</a></p>' : '') +
          '<iframe class="mail" sandbox="" title="Email preview"></iframe>';
        $('iframe.mail').srcdoc = m.body_html;
      }).catch(function (e) { app.innerHTML = '<p class="alert bad">' + esc(e.message) + '</p>'; });
    }
    api('/admin/outbox').then(function (r) {
      app.innerHTML = '<h1>Emails</h1><p class="muted small">Every customer and store email, with whether it was sent.</p><div class="card"><table class="simple">' + (r.emails.map(function (m) { return '<tr><td><a href="#/outbox?id=' + m.id + '">' + esc(m.subject) + '</a><br><span class="muted small">' + esc(m.to_email) + ' · ' + when(m.created_at) + '</span></td><td>' + mailBadge(m.status) + '</td></tr>'; }).join('') || '<tr><td class="muted">No emails yet.</td></tr>') + '</table></div>';
    }).catch(function (e) { app.innerHTML = '<p class="alert bad">' + esc(e.message) + '</p>'; });
  }
  function viewLog() {
    api('/admin/log').then(function (r) {
      app.innerHTML = '<h1>System log</h1><div class="card"><table class="simple">' + r.log.map(function (l) { return '<tr><td class="small">' + when(l.at) + '</td><td><span class="badge ' + (l.level === 'error' ? 'b-bad' : l.level === 'warn' ? 'b-warn' : '') + '">' + esc(l.level) + '</span></td><td>' + esc(l.msg) + (l.detail ? '<br><span class="muted small">' + esc(l.detail) + '</span>' : '') + '</td></tr>'; }).join('') + '</table></div>';
    }).catch(function (e) { app.innerHTML = '<p class="alert bad">' + esc(e.message) + '</p>'; });
  }

  // ---------------- IT (developer only): BDT connection, errors, technical status ----------------
  function viewIt() {
    if (me.kind !== 'developer') { app.innerHTML = '<p class="alert">This page is for the developer.</p>'; return; }
    api('/admin/it').then(function (r) {
      var yes = function (ok, a, b) { return ok ? '<span class="badge b-ok">' + a + '</span>' : '<span class="badge b-warn">' + b + '</span>'; };
      var keys = r.keys.filter(function (k) { return !k.revoked_at; });
      app.innerHTML = '<h1>IT</h1><p class="muted small">Only you see this page. Version ' + esc(r.version) + '.</p>' +
        '<div class="card"><h2>Black Daddy Tech connection</h2>' +
        (r.link ? '<p>' + yes(true, 'Connected to BDT', '') + ' since ' + when(r.link.connectedAt) + (r.link.lastPullAt ? ' · BDT last checked in ' + when(r.link.lastPullAt) : '') + '</p>'
          : '<p>' + yes(false, '', 'Not connected yet') + '</p>') +
        '<ol class="guide-steps small"><li>Tap <b>Create connection key</b>.</li><li>Copy the key (it starts with <code>bdtc1_</code>). It is shown only once.</li><li>In BDT Admin go to <b>Websites → Add a website → Connect with API key</b> and paste it.</li></ol>' +
        '<p class="small muted">BDT gets: status, health checks, traffic, order and sales totals, every error the moment it happens, the website on/off switch, the announcement banner, product price / stock / visibility, and contact links. BDT never gets customer names, emails, phone numbers or addresses.</p>' +
        '<div class="row"><button class="btn primary" id="newKey">Create connection key</button></div>' +
        (keys.length ? '<div class="sep"></div><table class="simple">' + keys.map(function (k) { return '<tr><td>Key …' + esc(k.hint) + '<br><span class="muted small">made ' + when(k.created_at) + (k.last_used_at ? ' · last used ' + when(k.last_used_at) : ' · not used yet') + '</span></td><td class="right"><button class="btn small danger" data-revoke="' + k.id + '">Revoke</button></td></tr>'; }).join('') + '</table>' : '') +
        '</div>' +
        '<div class="card"><h2>Website</h2><p>' + (r.offline ? '<span class="badge b-bad">Switched OFF from BDT</span> customers see "We\'ll be right back" and cannot order.' : '<span class="badge b-ok">Online</span>') + '</p></div>' +
        '<div class="card"><h2>Open issues (' + r.issues.length + ')</h2>' + (r.issues.length ? '<div class="list">' + r.issues.map(function (i) {
          return '<div class="item" style="grid-template-columns:1fr"><div class="row between"><span><span class="badge ' + (i.level === 'warning' ? 'b-warn' : 'b-bad') + '">' + esc(i.kind) + '</span> <b>' + esc(i.title) + '</b> <span class="muted small">×' + i.count + ' · last ' + when(i.lastSeen) + '</span></span><button class="btn small" data-clear="' + esc(i.id) + '">Fixed</button></div>' +
            (i.message ? '<div class="small muted">' + esc(i.message) + '</div>' : '') + (i.stack ? '<details class="small"><summary>Details</summary><pre style="white-space:pre-wrap">' + esc(i.stack) + '</pre></details>' : '') + '</div>';
        }).join('') + '</div>' : '<p class="muted">No open issues.</p>') + '</div>' +
        '<div class="card"><h2>Square (technical)</h2><table class="simple">' +
          '<tr><td>App keys on the server</td><td>' + yes(r.square.appConfigured, 'Yes', 'Missing') + ' ' + esc(r.square.env) + '</td></tr>' +
          '<tr><td>Natan\'s Square</td><td>' + (r.square.connected ? yes(true, 'Connected', '') + ' ' + esc(r.square.location || '') + ' · ' + when(r.square.connectedAt) : yes(false, '', 'Waiting for Natan to connect')) + '</td></tr>' +
          '<tr><td>Webhook URL</td><td><code style="word-break:break-all">' + esc(r.square.webhookUrl) + '</code></td></tr>' +
          '<tr><td>Webhook signature key</td><td>' + yes(r.square.webhookKeySet, 'Set', 'Not set') + '</td></tr></table></div>' +
        '<div class="card"><h2>Email (technical)</h2><table class="simple"><tr><td>Resend</td><td>' + yes(r.email.configured, 'On', 'Off') + ' ' + esc(r.email.from || '') + '</td></tr>' +
          '<tr><td>Emails not sent</td><td>' + r.email.unsent + ' · <a href="#/outbox">open Emails</a></td></tr>' +
          '<tr><td>AI assistant key</td><td>' + yes(r.ai.configured, 'Set', 'Not set') + '</td></tr></table><p><a href="#/log">System log</a></p></div>' +
        (r.messages.length ? '<div class="card"><h2>Messages from BDT</h2>' + r.messages.map(function (m) { return '<p><b>' + esc(m.from_name || 'BDT') + '</b> <span class="muted small">' + when(m.sent_at) + '</span><br>' + esc(m.body) + '</p>'; }).join('') + '</div>' : '');
      $('#newKey').onclick = function () {
        if (!confirm('Create a new BDT connection key? Old keys keep working until you revoke them.')) return;
        act(this, api('/admin/it/keys', { method: 'POST' })).then(function (k) {
          var m = modal('<h2>BDT connection key</h2><p>Copy it now. It will not be shown again.</p><textarea readonly rows="4" style="width:100%" class="notr" onclick="this.select()">' + esc(k.key) + '</textarea>' +
            '<div class="row" style="margin-top:10px"><button class="btn primary" id="kCopy">Copy key</button><button class="btn" data-close>Done</button></div>');
          $('#kCopy', m).onclick = function () { (navigator.clipboard ? navigator.clipboard.writeText(k.key) : Promise.reject()).then(function () { toast('Key copied'); }, function () { toast('Select the key and copy it', true); }); };
          m.addEventListener('click', function (e) { if (e.target.hasAttribute('data-close')) viewIt(); });
        });
      };
      $$('[data-revoke]').forEach(function (b) { b.onclick = function () { if (confirm('Revoke this key? BDT will lose access until you paste a new key there.')) act(b, api('/admin/it/keys/' + b.dataset.revoke + '/revoke', { method: 'POST' }), 'Key revoked').then(viewIt); }; });
      $$('[data-clear]').forEach(function (b) { b.onclick = function () { act(b, api('/admin/it/issues/' + encodeURIComponent(b.dataset.clear) + '/clear', { method: 'POST' }), 'Marked fixed').then(viewIt); }; });
    }).catch(function (e) { app.innerHTML = '<p class="alert bad">' + esc(e.message) + '</p>'; });
  }
  function viewMore() {
    var links = [];
    if (can('orders')) links.push(['#/shipping', '📦 Shipping (USPS labels)']);
    if (can('products')) links.push(['#/categories', 'Categories']);
    if (can('orders')) links.push(['#/outbox', 'Emails']);
    if (can('settings')) links.push(['#/settings', 'Settings & Square']);
    if (can('staff')) links.push(['#/staff', 'Staff & employee access'], ['#/activity', 'Staff activity']);
    if (billViewer()) links.push(['#/billing', 'Website bill (Black Daddy Tech)']);
    if (me.kind === 'developer') links.push(['#/it', 'IT (developer)'], ['#/log', 'System log']);
    if (me.role === 'owner') links.push(['#/home?guide=1', 'Welcome guide (Square + workers)']);
    app.innerHTML = '<h1>More</h1><div class="list">' + links.map(function (l) { return '<a class="item" style="grid-template-columns:1fr" href="' + l[0] + '"><span class="t">' + l[1] + '</span></a>'; }).join('') +
      '<button class="item btn" style="grid-template-columns:1fr" id="lo2">Log out (' + esc(me.name) + ')</button></div>';
    $('#lo2').onclick = function () { $('#logoutBtn').click(); };
  }

  route();
})();
