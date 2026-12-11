/* "Install app" button for this admin. Display only: it never changes any data.
   Android/Chrome: one tap opens the phone's own install prompt.
   iPhone/iPad: Apple has no one-tap install, so it shows the 2 steps with pictures.
   Hidden once the app is installed, or if the person taps ×. */
(function () {
  try {
    var mq = window.matchMedia && window.matchMedia('(display-mode: standalone)');
    if ((mq && mq.matches) || window.navigator.standalone === true) return;
    try { if (window.localStorage.getItem('adminInstallHidden') === '1') return; } catch (e) { /* storage blocked: still show */ }

    var ua = navigator.userAgent || '';
    var isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    var isAndroid = /Android/i.test(ua);
    var deferred = null, shown = false, wrap = null;

    var css = '' +
      /* sits in the open space at the top, between the logo (left) and Log out (right); scrolls away with the page */
      '#adm-install{position:absolute;top:calc(env(safe-area-inset-top) + 9px);left:50%;transform:translateX(-50%);z-index:2147483000;display:flex;align-items:center;gap:4px;' +
      'font:700 14px/1 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;animation:admInstDrop .6s cubic-bezier(.34,1.56,.64,1) both}' +
      '#adm-install .go{position:relative;overflow:hidden;display:flex;align-items:center;gap:6px;min-height:38px;padding:0 14px;border:0;border-radius:999px;cursor:pointer;color:#fff;white-space:nowrap;' +
      'background:linear-gradient(135deg,#ff4d9d,#7c5cff 55%,#5a35f0);box-shadow:0 6px 16px -6px rgba(124,92,255,.85);font:inherit;' +
      'animation:admInstPulse 2.4s ease-in-out .8s infinite}' +
      '#adm-install .go::after{content:"";position:absolute;top:0;bottom:0;left:-60%;width:45%;transform:skewX(-20deg);' +
      'background:linear-gradient(90deg,transparent,rgba(255,255,255,.65),transparent);animation:admInstShine 3.2s ease-in-out 1s infinite}' +
      '#adm-install .go svg{animation:admInstWiggle 3.2s ease-in-out 1s infinite;transform-origin:50% 80%}' +
      '#adm-install .go:active{transform:scale(.95)}' +
      '#adm-install .x{width:24px;height:24px;border:0;border-radius:50%;background:rgba(20,18,40,.6);color:#fff;font:700 15px/1 system-ui;cursor:pointer;padding:0}' +
      '@keyframes admInstDrop{from{opacity:0;transform:translate(-50%,-30px)}}' +
      '@keyframes admInstPulse{0%,100%{box-shadow:0 6px 16px -6px rgba(124,92,255,.85),0 0 0 0 rgba(255,77,157,.55)}50%{box-shadow:0 6px 16px -6px rgba(124,92,255,.85),0 0 0 9px rgba(255,77,157,0)}}' +
      '@keyframes admInstShine{0%,55%{left:-60%}85%,100%{left:130%}}' +
      '@keyframes admInstWiggle{0%,60%,100%{transform:rotate(0)}66%{transform:rotate(-14deg)}72%{transform:rotate(12deg)}78%{transform:rotate(-8deg)}84%{transform:rotate(4deg)}}' +
      '@media (prefers-reduced-motion:reduce){#adm-install .go,#adm-install .go::after,#adm-install .go svg,#adm-install .go img{animation:none!important}}' +
      '#adm-install-sheet{position:fixed;inset:0;z-index:2147483001;background:rgba(15,12,30,.55);display:flex;align-items:flex-end;justify-content:center}' +
      '#adm-install-sheet .card{width:100%;max-width:460px;margin:0 8px calc(8px + env(safe-area-inset-bottom));background:#fff;color:#1d1b2e;border-radius:22px;padding:20px 20px 16px;' +
      'font:16px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;box-shadow:0 20px 50px -20px rgba(0,0,0,.5);animation:admInstIn .3s cubic-bezier(.2,.8,.2,1) both}' +
      '#adm-install-sheet h2{margin:0 0 12px;font-size:19px}' +
      '#adm-install-sheet ol{margin:0 0 14px;padding-left:22px}#adm-install-sheet li{margin:8px 0}' +
      '#adm-install-sheet .ic{display:inline-flex;vertical-align:middle;width:26px;height:26px;border-radius:7px;background:#eef1ff;color:#2563eb;align-items:center;justify-content:center;margin:0 2px}' +
      '#adm-install-sheet .ok{width:100%;min-height:48px;border:0;border-radius:14px;background:#5a35f0;color:#fff;font:600 16px system-ui;cursor:pointer}' +
      '@keyframes admInstIn{from{opacity:0;transform:translateY(14px)}}' +
      '@media (prefers-reduced-motion:reduce){#adm-install,#adm-install-sheet .card{animation:none}}';
    // keep the button from covering anything on very narrow screens
    if (window.innerWidth < 360) css += '#adm-install .go span{display:none}#adm-install .go{padding:0 11px}';

    function hide(forever) {
      if (wrap && wrap.parentNode) wrap.parentNode.removeChild(wrap);
      wrap = null;
      if (forever) { try { window.localStorage.setItem('adminInstallHidden', '1'); } catch (e) { /* ignore */ } }
    }

    var shareIcon = '<span class="ic" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12M7 8l5-5 5 5"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/></svg></span>';
    var plusIcon = '<span class="ic" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><rect x="4" y="4" width="16" height="16" rx="4"/><path d="M12 8v8M8 12h8"/></svg></span>';

    function steps() {
      var s = document.createElement('div');
      s.id = 'adm-install-sheet';
      s.setAttribute('role', 'dialog');
      s.setAttribute('aria-modal', 'true');
      var body = isIOS
        ? '<h2>Add this app to your home screen</h2><ol>' +
          '<li>Tap the <b>Share</b> button ' + shareIcon + ' at the bottom (or top) of the screen.</li>' +
          '<li>Scroll down and tap <b>Add to Home Screen</b> ' + plusIcon + '.</li>' +
          '<li>Tap <b>Add</b>. The app icon appears on your home screen.</li></ol>'
        : '<h2>Install this app</h2><ol>' +
          '<li>Tap the <b>⋮</b> menu at the top right of the browser.</li>' +
          '<li>Tap <b>Install app</b> (or <b>Add to Home screen</b>).</li>' +
          '<li>Tap <b>Install</b>. The app icon appears on your phone.</li></ol>';
      s.innerHTML = '<div class="card">' + body + '<button type="button" class="ok">Got it</button></div>';
      s.addEventListener('click', function (e) { if (e.target === s || (e.target.className === 'ok')) s.parentNode.removeChild(s); });
      document.body.appendChild(s);
    }

    function show() {
      if (shown || !document.body) return;
      shown = true;
      var st = document.createElement('style');
      st.textContent = css;
      document.head.appendChild(st);
      wrap = document.createElement('div');
      wrap.id = 'adm-install';
      wrap.innerHTML = '<button type="button" class="go" aria-label="Install this app on your phone">' +
        '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="2" width="12" height="20" rx="3"/><path d="M12 7v7M9 11l3 3 3-3"/></svg>' +
        '<span>Install app</span></button><button type="button" class="x" aria-label="Hide this button">×</button>';
      // show the site's own logo (its app icon) in the button
      var iconLink = document.querySelector('link[rel="apple-touch-icon"]') || document.querySelector('link[rel="icon"][href$=".png"]');
      if (iconLink && iconLink.href) {
        var img = document.createElement('img');
        img.alt = '';
        img.width = 24; img.height = 24;
        img.style.cssText = 'width:24px;height:24px;border-radius:7px;object-fit:cover;flex:none;box-shadow:0 0 0 2px rgba(255,255,255,.85);animation:admInstWiggle 3.2s ease-in-out 1s infinite;transform-origin:50% 80%';
        img.onload = function () { var sv = wrap && wrap.querySelector('.go svg'); if (sv) sv.parentNode.replaceChild(img, sv); };
        img.src = iconLink.href;
      }
      wrap.querySelector('.go').addEventListener('click', function () {
        if (deferred) {
          var p = deferred;
          deferred = null;
          p.prompt();
          if (p.userChoice && p.userChoice.then) p.userChoice.then(function (c) { if (c && c.outcome === 'accepted') hide(false); }, function () {});
        } else {
          steps();
        }
      });
      wrap.querySelector('.x').addEventListener('click', function () { hide(true); });
      document.body.appendChild(wrap);
    }

    window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); deferred = e; show(); });
    window.addEventListener('appinstalled', function () { hide(false); });

    var start = function () {
      if (isIOS) show();
      else if (isAndroid) setTimeout(show, 3500); // Android browsers without the one-tap prompt still get the steps
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  } catch (err) { /* never let this button affect the admin */ }
})();
