// Ageless admin: the Shipping page. Everything the store needs to send delivery orders lives here:
// print the label, stick it on, leave it at the counter — USPS picks it up. Labels, pickup booking, tracking
// and customer emails happen on their own.
// Uses the admin's own helpers (window.JCC_ADMIN, set by admin.js). All data is escaped before rendering.
(function () {
  'use strict';
  var A = function () { return window.JCC_ADMIN; };
  var timer = null, lastSig = '', lastBoard = null;
  var reduce = false;
  try { reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}

  function esc(s) { return A().esc(s); }
  function isShipView() { var h = location.hash.replace(/^#/, '') || '/'; var p = h.split('?')[0].split('/').filter(Boolean); return p[0] === 'shipping'; }
  function day(d) {
    if (!d) return '';
    var t = new Date(String(d).length === 10 ? d + 'T12:00:00Z' : d);
    return isNaN(t) ? String(d) : t.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: String(d).length === 10 ? 'UTC' : undefined });
  }
  function todayYmd() { var t = new Date(); return t.getFullYear() + '-' + ('0' + (t.getMonth() + 1)).slice(-2) + '-' + ('0' + t.getDate()).slice(-2); }
  function sameOrigin(u) {
    if (!u) return null;
    try { var x = new URL(u, location.origin); return x.origin === location.origin ? x.pathname + x.search : null; } catch (e) { return null; }
  }
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }

  // ---------- in-admin print preview (label, packing slip, all labels, drop-off sheet) ----------
  function printSheet(title, src) {
    var m = A().modal('<div class="sp-print"><div class="sp-print-head"><h2>' + esc(title) + '</h2><button class="sp-x" data-close aria-label="Close">×</button></div>' +
      '<div class="sp-frame-wrap"><div class="sp-frame-load"><span class="sp-spin"></span><span>Getting it ready…</span></div>' +
      '<iframe class="sp-frame" title="' + esc(title) + '" src="' + esc(src) + '"></iframe></div>' +
      '<div class="sp-print-actions"><button class="btn primary sp-huge" data-print>🖨️ Print</button><button class="btn" data-close>Done</button></div>' +
      '<p class="muted small center">If nothing happens, <a href="' + esc(src) + '" target="_blank" rel="noopener">open it here</a> and print from there.</p></div>');
    m.classList.add('sp-modal');
    var fr = m.querySelector('iframe');
    fr.addEventListener('load', function () { var l = m.querySelector('.sp-frame-load'); if (l) l.remove(); });
    m.querySelector('[data-print]').onclick = function () {
      try { fr.contentWindow.focus(); fr.contentWindow.print(); }
      catch (e) { window.open(src, '_blank', 'noopener'); }
    };
    return m;
  }
  function labelSrc(o) { return '/api/admin/orders/' + encodeURIComponent(o.id) + '/label'; }
  function slipSrc(o) { return '/api/admin/orders/' + encodeURIComponent(o.id) + '/packing-slip'; }

  // ---------- little celebrations ----------
  function confetti(at) {
    if (reduce || !at) return;
    var r = at.getBoundingClientRect(), box = document.createElement('div');
    box.className = 'sp-confetti'; box.style.left = (r.left + r.width / 2) + 'px'; box.style.top = (r.top + r.height / 2) + 'px';
    for (var i = 0; i < 18; i++) {
      var s = document.createElement('i');
      var a = (Math.PI * 2 * i) / 18, d = 50 + Math.random() * 60;
      s.style.setProperty('--dx', Math.round(Math.cos(a) * d) + 'px'); s.style.setProperty('--dy', Math.round(Math.sin(a) * d - 30) + 'px');
      s.style.background = ['#ff4d9d', '#b9a2ff', '#5fe0a0', '#ffcf6b', '#fff'][i % 5];
      box.appendChild(s);
    }
    document.body.appendChild(box); setTimeout(function () { box.remove(); }, 1100);
  }
  function countUp(el, to) {
    to = Number(to) || 0;
    if (reduce || to === 0) { el.textContent = String(to); return; }
    var t0 = null, dur = 700;
    function f(t) { if (!t0) t0 = t; var p = Math.min(1, (t - t0) / dur); el.textContent = String(Math.round(to * (1 - Math.pow(1 - p, 3)))); if (p < 1) requestAnimationFrame(f); }
    requestAnimationFrame(f);
  }

  // ---------- pieces ----------
  var STEPS = ['Paid', 'Label ready', 'With USPS', 'On the way', 'Delivered'];
  function stageOf(o) {
    if (o.delivered_at || o.tracking_status === 'DELIVERED' || o.status === 'completed') return 4;
    if (o.tracking_status === 'TRANSIT' || o.status === 'shipped' && o.tracking_status && o.tracking_status !== 'PRE_TRANSIT' && o.tracking_status !== 'UNKNOWN') return 3;
    if (o.dropped_off_at || o.shipped_at) return 2;
    if (o.has_label || o.label_status === 'ready') return 1;
    return 0;
  }
  function timeline(o) {
    var s = stageOf(o), whenOf = [o.paid_at, null, o.dropped_off_at || o.shipped_at, null, o.delivered_at];
    return '<ol class="sp-tl">' + STEPS.map(function (w, i) {
      return '<li class="' + (i < s ? 'done' : i === s ? 'now' : '') + '" style="--i:' + i + '"><span class="sp-dot">' + (i < s || (i === 4 && s === 4) ? '✓' : '') + '</span><b>' + w + '</b>' +
        (whenOf[i] && i <= s ? '<span class="muted small">' + esc(day(whenOf[i])) + '</span>' : '') + '</li>';
    }).join('') + '</ol>';
  }
  function items(o) {
    return '<ul class="sp-items">' + (o.items || []).map(function (it) {
      return '<li><span class="sp-qty">' + esc(it.qty) + '×</span><span>' + esc(it.name) + (it.variation ? ' <span class="muted">· ' + esc(it.variation) + '</span>' : '') + '</span></li>';
    }).join('') + '</ul>';
  }
  function where(o) { return [o.ship_city, o.ship_state].filter(Boolean).map(esc).join(', '); }
  function head(o) {
    return '<div class="sp-card-head"><span class="sp-code">#' + esc(o.code) + '</span>' + (o.customer_first_name ? '<span class="sp-who">for ' + esc(o.customer_first_name) + '</span>' : '') + '</div>' +
      '<div class="sp-meta">' + (where(o) ? '<span>📍 ' + where(o) + '</span>' : '') + (o.eta_date ? '<span>📅 <span>Arrives by</span> ' + esc(day(o.eta_date)) + '</span>' : '') + '</div>';
  }
  function labelArea(o) {
    if (o.label_status === 'buying') {
      return '<div class="sp-making"><span class="sp-spin"></span><span>Making the label…</span></div>';
    }
    if (!o.has_label && !o.label_status) {
      return '<button class="btn primary sp-huge" data-retry="' + esc(o.id) + '">🏷️ Make the label</button>';
    }
    if (o.label_status === 'failed') {
      return '<div class="sp-oops"><b>The label didn\'t work this time.</b><span class="muted small">BDT has been told and is on it.</span>' +
        '<button class="btn" data-retry="' + esc(o.id) + '">Try again</button></div>';
    }
    return '<button class="btn primary sp-huge" data-label="' + esc(o.id) + '">🏷️ Print label</button>';
  }
  function packCard(o) {
    return '<article class="sp-card" data-id="' + esc(o.id) + '">' + head(o) + items(o) +
      '<div class="sp-btns">' + labelArea(o) + '<button class="btn sp-big" data-slip="' + esc(o.id) + '">📄 Print packing slip</button></div>' +
      '<button class="btn sp-drop" data-drop="' + esc(o.id) + '"' + (o.has_label ? '' : ' disabled') + '>📮 Handed to USPS</button>' +
      '<button class="link small sp-more" data-detail="' + esc(o.id) + '">See details</button></article>';
  }
  function moveCard(o, lane) {
    var pct = lane === 'dropped' ? 35 : 70;
    return '<article class="sp-card sp-mini" data-id="' + esc(o.id) + '">' + head(o) +
      (lane === 'delivered'
        ? '<div class="sp-done"><span class="sp-check">✓</span><span>Delivered</span>' + (o.delivered_at ? ' <span class="muted small">' + esc(day(o.delivered_at)) + '</span>' : '') + '</div>'
        : '<div class="sp-word">' + esc(o.tracking_word || (lane === 'dropped' ? 'Waiting for the first scan' : 'On the way')) + '</div>' +
          '<div class="sp-bar"><i style="--p:' + pct + '%"></i></div>') +
      '<button class="link small sp-more" data-detail="' + esc(o.id) + '">See details</button></article>';
  }
  function problemCard(o) {
    var failed = o.label_status === 'failed';
    return '<article class="sp-card sp-problem" data-id="' + esc(o.id) + '">' + head(o) +
      '<p><b>' + (failed ? 'The label didn\'t work this time.' : 'The package hit a bump on the way.') + '</b></p>' +
      '<p class="muted small">BDT has been told and is on it. You don\'t need to do anything.</p>' +
      (failed ? '<button class="btn" data-retry="' + esc(o.id) + '">Try again</button>' : '') +
      '<button class="link small sp-more" data-detail="' + esc(o.id) + '">See details</button></article>';
  }
  function lane(key, title, icon, list, render, empty) {
    return '<section class="sp-lane sp-lane-' + key + '"><h3><span class="sp-lane-ico">' + icon + '</span><span>' + title + '</span><span class="sp-count">' + list.length + '</span></h3>' +
      (list.length ? list.map(render).join('') : '<p class="muted small sp-empty">' + empty + '</p>') + '</section>';
  }
  function guide() {
    if (lsGet('ag-ship-guide') === '1') return '';
    return '<div class="card sp-guide" id="spGuide"><h2>How shipping works</h2><ol class="sp-guide-steps">' +
      '<li style="--i:0"><span class="sp-g-ico">🖨️</span><b>Print the label</b></li>' +
      '<li style="--i:1"><span class="sp-g-ico">🏷️</span><b>Stick it on</b></li>' +
      '<li style="--i:2"><span class="sp-g-ico">📮</span><b>Leave it at the counter — USPS picks it up</b></li></ol>' +
      '<p class="muted small">The customer gets their tracking and delivery updates on their own.</p>' +
      '<button class="btn primary" id="spGotIt">Got it</button></div>';
  }
  function pickupLine(b) {
    var p = b.pickup;
    return p ? '<p class="sp-pickup muted">🚚 <span>USPS pickup booked for</span> <b>' + esc(day(p.date)) + '</b>' + (p.confirmation ? ' <span class="small">(' + esc(p.confirmation) + ')</span>' : '') + '</p>'
      : '<p class="sp-pickup muted small">USPS pickup is booked automatically with the first label of the day.</p>';
  }
  function inbox(b) {
    var ib = b.inbox; if (!ib || !A().can('orders')) return '';
    var list = ib.latest || [];
    return '<div class="card sp-inbox"><h2>💬 <span>Messages from customers</span>' + (ib.unreadMessages ? ' <span class="sp-pill">' + esc(ib.unreadMessages) + ' <span>new</span></span>' : '') + '</h2>' +
      (list.length ? '<ul class="sp-msgs">' + list.slice(0, 4).map(function (m) {
        return '<li class="' + (m.status === 'new' ? 'new' : '') + '"><a href="#/requests"><b>' + esc(m.from_first_name || 'Customer') + '</b>' + (m.subject ? ' · ' + esc(m.subject) : '') +
          '<span class="muted small">' + esc(m.snippet || '') + '</span></a></li>';
      }).join('') + '</ul>' : '<p class="muted small">No new messages.</p>') +
      '<a class="btn sp-big" href="#/requests">Open messages</a></div>';
  }

  // ---------- the page ----------
  function render(app, b, status) {
    var c = b.counts || {}, toPack = b.toPack || [], moving = b.inTransit || [], done = b.delivered || [], probs = b.problems || [];
    var dropped = moving.filter(function (o) { return !o.tracking_status || o.tracking_status === 'PRE_TRANSIT' || o.tracking_status === 'UNKNOWN'; });
    var onWay = moving.filter(function (o) { return dropped.indexOf(o) < 0; });
    var n = Number(c.toPack != null ? c.toPack : toPack.length) || 0;
    var hello = n ? '<b class="sp-n">' + n + '</b> <span>' + (n === 1 ? 'package to pack today' : 'packages to pack today') + '</span>' : '<span>All caught up!</span> <span class="sp-party">🎉</span>';
    var practice = status && status.mode === 'test' ? '<span class="sp-pill sp-test">Practice mode</span>' : '';
    app.innerHTML =
      '<div class="sp">' +
      '<div class="sp-hero"><h1>Shipping</h1>' + practice + '<p class="sp-hello">' + hello + '</p></div>' +
      '<div class="sp-stats">' +
        '<div class="sp-stat"><b data-count="' + (c.toPack || 0) + '">0</b><span>To pack</span></div>' +
        '<div class="sp-stat"><b data-count="' + (c.inTransit || 0) + '">0</b><span>On the way</span></div>' +
        '<div class="sp-stat ok"><b data-count="' + (c.deliveredToday || 0) + '">0</b><span>Delivered today</span></div>' +
        '<div class="sp-stat' + (c.problems ? ' bad' : '') + '"><b data-count="' + (c.problems || 0) + '">0</b><span>Needs attention</span></div>' +
      '</div>' + pickupLine(b) + guide() +
      (toPack.length ? '<div class="sp-today"><button class="btn sp-big" id="spAll">🖨️ Print all labels</button><button class="btn sp-big" id="spPickup">🚚 Request pickup</button><button class="btn sp-big" id="spSheet">📋 Drop-off sheet</button></div>'
        : '<div class="sp-today"><button class="btn sp-big" id="spPickup">🚚 Request pickup</button><button class="btn sp-big" id="spSheet">📋 Drop-off sheet</button></div>') +
      (probs.length ? '<section class="sp-lane sp-lane-problem"><h3><span class="sp-lane-ico">⚠️</span><span>Needs attention</span><span class="sp-count">' + probs.length + '</span></h3>' + probs.map(problemCard).join('') + '</section>' : '') +
      '<div class="sp-flow">' +
        lane('pack', 'To pack', '📦', toPack, packCard, 'Nothing to pack right now.') +
        lane('dropped', 'Dropped off', '📮', dropped, function (o) { return moveCard(o, 'dropped'); }, 'Nothing waiting for a scan.') +
        lane('way', 'On the way', '🚚', onWay, function (o) { return moveCard(o, 'way'); }, 'Nothing on the road.') +
        lane('delivered', 'Delivered', '✅', done, function (o) { return moveCard(o, 'delivered'); }, 'No deliveries yet today.') +
      '</div>' + inbox(b) + '</div>';
    Array.prototype.forEach.call(app.querySelectorAll('[data-count]'), function (el) { countUp(el, el.getAttribute('data-count')); });
    wire(app, b);
  }

  function findOrder(b, id) {
    var all = [].concat(b.toPack || [], b.inTransit || [], b.delivered || [], b.problems || []);
    for (var i = 0; i < all.length; i++) if (String(all[i].id) === String(id)) return all[i];
    return null;
  }

  function wire(app, b) {
    var g = app.querySelector('#spGotIt');
    if (g) g.onclick = function () { lsSet('ag-ship-guide', '1'); var el = app.querySelector('#spGuide'); if (el) { el.classList.add('sp-out'); setTimeout(function () { el.remove(); }, reduce ? 0 : 350); } };
    var all = app.querySelector('#spAll');
    if (all) all.onclick = function () {
      var ids = (b.toPack || []).filter(function (o) { return o.has_label; }).map(function (o) { return o.id; });
      if (!ids.length) { A().toast('The labels are still being made. Try again in a minute.'); return; }
      printSheet('All labels', '/api/admin/shipping/print-batch?ids=' + ids.map(encodeURIComponent).join(','));
    };
    var pk = app.querySelector('#spPickup');
    if (pk) pk.onclick = pickupModal;
    var sh = app.querySelector('#spSheet');
    if (sh) sh.onclick = function () {
      A().act(sh, A().api('/admin/shipping/scan-form', { method: 'POST' })).then(function (r) {
        var src = r && sameOrigin(r.url);
        if (!src) { A().toast('There are no packages for a drop-off sheet yet.'); return; }
        printSheet('Drop-off sheet', src);
      }).catch(function () {});
    };
    app.onclick = function (e) {
      var t = e.target.closest('button'); if (!t) return;
      if (t.dataset.label) { var o = findOrder(b, t.dataset.label); if (o) printSheet('Shipping label #' + o.code, labelSrc(o)); }
      else if (t.dataset.slip) { var o2 = findOrder(b, t.dataset.slip); if (o2) printSheet('Packing slip #' + o2.code, slipSrc(o2)); }
      else if (t.dataset.retry) {
        A().act(t, A().api('/admin/orders/' + encodeURIComponent(t.dataset.retry) + '/label', { method: 'POST' }), 'Making the label…').then(function () { refresh(true); }).catch(function () {});
      }
      else if (t.dataset.drop) {
        var card = t.closest('.sp-card');
        A().act(t, A().api('/admin/orders/' + encodeURIComponent(t.dataset.drop) + '/dropped-off', { method: 'POST' })).then(function () {
          confetti(t);
          A().toast('Nice! The customer got their tracking link.');
          if (card && !reduce) { card.classList.add('sp-fly'); setTimeout(function () { refresh(true); }, 520); } else refresh(true);
        }).catch(function () {});
      }
      else if (t.dataset.detail) { var o3 = findOrder(b, t.dataset.detail); if (o3) detail(o3); }
    };
  }

  function detail(o) {
    var m = A().modal('<div class="sp-detail"><div class="sp-print-head"><h2>#' + esc(o.code) + '</h2><button class="sp-x" data-close aria-label="Close">×</button></div>' +
      head(o) + timeline(o) + items(o) +
      (o.tracking_word ? '<p class="sp-word">' + esc(o.tracking_word) + '</p>' : '') +
      '<div class="row">' + (o.has_label ? '<button class="btn primary" data-l>🏷️ Print label</button>' : '') + '<button class="btn" data-s>📄 Packing slip</button>' +
      '<a class="btn" href="#/orders/' + encodeURIComponent(o.id) + '">Full order</a></div></div>');
    var l = m.querySelector('[data-l]'); if (l) l.onclick = function () { m.remove(); printSheet('Shipping label #' + o.code, labelSrc(o)); };
    m.querySelector('[data-s]').onclick = function () { m.remove(); printSheet('Packing slip #' + o.code, slipSrc(o)); };
    var a = m.querySelector('a[href^="#/orders/"]'); if (a) a.addEventListener('click', function () { m.remove(); });
  }

  function pickupModal() {
    var m = A().modal('<div class="sp-detail"><div class="sp-print-head"><h2>Request pickup</h2><button class="sp-x" data-close aria-label="Close">×</button></div>' +
      '<p class="muted">USPS picks up every labelled package at the store. Keep them at the counter.</p>' +
      '<form class="form" id="spPk"><label>Day<input type="date" name="date" required min="' + todayYmd() + '" value="' + todayYmd() + '"></label>' +
      '<button class="btn primary sp-huge">Request pickup</button></form><div id="spPkOk"></div></div>');
    var f = m.querySelector('#spPk');
    f.onsubmit = function (e) {
      e.preventDefault();
      A().act(f.querySelector('button'), A().api('/admin/shipping/pickup', { method: 'POST', body: { date: f.date.value } })).then(function (r) {
        f.remove();
        m.querySelector('#spPkOk').innerHTML = '<div class="sp-ok-box"><span class="sp-check">✓</span><b>Pickup requested</b>' +
          (r.window ? '<span>' + esc(typeof r.window === 'string' ? r.window : day(r.date)) + '</span>' : '') + (r.confirmation ? '<span class="muted small"><span>Confirmation</span> ' + esc(r.confirmation) + '</span>' : '') +
          '<button class="btn" data-close>Done</button></div>';
      }).catch(function () {});
    };
  }

  function setupState(app) {
    app.innerHTML = '<div class="sp"><div class="sp-hero"><h1>Shipping</h1></div><div class="card sp-setup"><span class="sp-setup-ico">📦</span>' +
      '<h2>Shipping is being set up</h2><p class="muted">Black Daddy Tech is getting labels and tracking ready for you. Until then, your orders are in Orders.</p>' +
      '<a class="btn primary" href="#/orders">Open orders</a></div></div>';
  }

  function refresh(force) {
    var app = document.getElementById('app');
    if (!app || !isShipView() || !app.querySelector('.sp')) { stop(); return; }
    A().api('/admin/shipping/board').then(function (b) {
      var sig = JSON.stringify(b);
      if (!force && sig === lastSig) return;
      lastSig = sig; lastBoard = b;
      if (isShipView()) render(app, b, view.status);
    }).catch(function () {});
  }
  function stop() { if (timer) { clearInterval(timer); timer = null; } }
  function start() { stop(); timer = setInterval(function () { if (!document.hidden) refresh(false); }, 60000); }
  document.addEventListener('visibilitychange', function () { if (!document.hidden && timer) refresh(false); });
  window.addEventListener('focus', function () { if (timer) refresh(false); });

  function view(app) {
    app.innerHTML = '<div class="sp"><div class="sp-hero"><h1>Shipping</h1><p class="sp-hello muted">Loading…</p></div></div>';
    A().api('/admin/shipping/status').then(function (s) { view.status = s; }).catch(function () { view.status = null; });
    A().api('/admin/tracking/refresh', { method: 'POST' }).catch(function () {});
    A().api('/admin/shipping/board').then(function (b) {
      lastSig = JSON.stringify(b); lastBoard = b;
      render(app, b, view.status); start();
      // status may arrive after the board: re-draw once so practice mode shows
      setTimeout(function () { if (view.status && lastBoard && isShipView() && app.querySelector('.sp')) render(app, lastBoard, view.status); }, 900);
    }).catch(function () { stop(); setupState(app); });
  }
  view.status = null;

  window.JCC_SHIP = { view: view, orderTimeline: function (o) { return o && o.fulfillment === 'shipping' ? '<div class="sp-tl-wrap">' + timeline(o) + '</div>' : ''; } };
})();
