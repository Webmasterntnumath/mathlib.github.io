// assets/app.js
var GAS_API_URL = 'https://script.google.com/macros/s/AKfycbydZqzmlQPDbM0NZutIZbULSmqQj3sOlpG-NHY7yBtVdBtu-g0vKs3SLOPT5r9kSQDGAw/exec';

// 1. 模擬 google.script.run（credentials: 'omit' 徹底避開 Google 多帳號衝突）
(function () {
  function createRunner(state) {
    return new Proxy({}, {
      get: function (_, prop) {
        if (typeof prop === 'symbol') return undefined;
        if (prop === 'withSuccessHandler') return function (fn) { return createRunner(Object.assign({}, state, { onSuccess: fn })); };
        if (prop === 'withFailureHandler') return function (fn) { return createRunner(Object.assign({}, state, { onFailure: fn })); };
        if (prop === 'withUserObject') return function (obj) { return createRunner(Object.assign({}, state, { userObject: obj })); };
        return function () {
          var args = Array.prototype.slice.call(arguments);
          fetch(GAS_API_URL, {
            method: 'POST',
            credentials: 'omit',
            redirect: 'follow',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({ fn: String(prop), args: args })
          })
            .then(function (res) {
              if (!res.ok) throw new Error('伺服器連線失敗（HTTP ' + res.status + '）');
              return res.json();
            })
            .then(function (json) {
              if (json.ok) {
                if (state.onSuccess) state.onSuccess(json.data, state.userObject);
              } else {
                var err = new Error(json.error || '伺服器發生錯誤');
                if (state.onFailure) state.onFailure(err, state.userObject);
              }
            })
            .catch(function (err) {
              if (state.onFailure) state.onFailure(err, state.userObject);
              else console.error(err);
            });
        };
      }
    });
  }

  window.google = window.google || {};
  window.google.script = window.google.script || {};
  window.google.script.run = createRunner({});
})();

// 2. 共用 HTML 跳脫
function escapeHTML(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

// 3. 自動注入 Nav（只要 body 有 data-nav 屬性）與 Footer
(function injectLayout() {
  if (document.body.hasAttribute('data-nav')) {
    var active = document.body.getAttribute('data-nav') || '';
    var navHtml =
      '<nav class="site-nav">' +
        '<a class="logo" href="index.html">NTNU Math Archive</a>' +
        '<div class="nav-links">' +
          '<a class="nav-link ' + (active === 'home' ? 'active' : '') + '" href="index.html">首頁</a>' +
          '<a class="nav-link ' + (active === 'courses' ? 'active' : '') + '" href="index.html?view=courses">課程資料庫</a>' +
          '<a class="nav-link ' + (active === 'submit' ? 'active' : '') + '" href="submit.html">上傳考古題</a>' +
          '<a class="nav-link ' + (active === 'feedback' ? 'active' : '') + '" href="feedback.html">意見箱</a>' +
          '<span class="nav-user" id="navUser"></span>' +
          '<a class="nav-link" href="#" id="navLogout" style="display:none">登出</a>' +
        '</div>' +
      '</nav>';
    document.body.insertAdjacentHTML('afterbegin', navHtml);
  }

  var footerHtml =
    '<footer class="site-footer">' +
      '<p>NTNU Math Archive 由師大數學系學生自主建立與維護，並非國立臺灣師範大學或數學系的官方網站。</p>' +
      '<p>資料僅供學習參考。如有錯誤，或認為某份資料不適合公開，請透過<a href="feedback.html">意見箱</a>告知，我們確認後會處理。</p>' +
      '<a class="admin-entry" href="admin-login.html">管理者登入</a>' +
    '</footer>';
  document.body.insertAdjacentHTML('beforeend', footerHtml);
})();

// 4. 核心共用模組（登入狀態、路由、呼叫後端、進度條與下載）
var App = (function () {
  var isPublic = document.body.dataset.public === '1';
  var PAGE_MAP = {
    '': 'index.html',
    home: 'index.html',
    login: 'login.html',
    course: 'course.html',
    submit: 'submit.html',
    feedback: 'feedback.html',
    adminLogin: 'admin-login.html',
    admin: 'admin.html'
  };

  function url(page, params) {
    var path = PAGE_MAP[page || ''] || 'index.html';
    if (!params) return path;
    var qs = new URLSearchParams(params).toString();
    return qs ? path + '?' + qs : path;
  }

  function param(name) {
    return (new URLSearchParams(location.search).get(name) || '').trim();
  }

  function token() {
    return localStorage.getItem('nmaToken') || sessionStorage.getItem('nmaAdminToken') || '';
  }

  function gate(page, title, text, label) {
    var old = document.getElementById('authGate');
    if (old) old.remove();
    var box = document.createElement('div');
    box.id = 'authGate';
    box.className = 'auth-gate';
    box.innerHTML = '<div class="card auth-gate-card">' +
      '<h2 class="page-title">' + escapeHTML(title || '請先登入') + '</h2>' +
      '<p class="page-intro">' + escapeHTML(text || '此網站僅供登入的使用者瀏覽，請先登入或註冊帳號。') + '</p>' +
      '<a class="btn block" href="' + escapeHTML(url(page)) + '">' + escapeHTML(label || '前往登入') + '</a>' +
      '</div>';
    document.body.appendChild(box);
  }

  function go(page) {
    location.href = url(page);
  }

  function toLogin() {
    localStorage.removeItem('nmaToken');
    localStorage.removeItem('nmaName');
    gate('login');
  }

  function isAuthError(err) {
    return /請先登入|登入已逾時|已被停用/.test(err && err.message);
  }

  function run(fn, args, onSuccess, onFailure) {
    if (paused) return;
    if (!token() && !isPublic) return;
    var runner = google.script.run
      .withSuccessHandler(onSuccess)
      .withFailureHandler(function (err) {
        if (isAuthError(err)) { alert(err.message); toLogin(); return; }
        if (onFailure) onFailure(err); else alert(err.message);
      });
    runner[fn].apply(runner, [token()].concat(args || []));
  }

  function base64ToBlobUrl(data) {
    var bin = atob(data);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  }

  // 跑條輪播文字（從後端非同步取得並快取在 sessionStorage）
  var TIPS = ['（我還沒想到句子，之後補）'];
  var TIP_SECONDS = 15;
  function parseTips(raw) {
    var list = String(raw || '').split(/\r?\n|\||｜/).map(function (t) { return t.trim(); }).filter(Boolean);
    if (list.length) TIPS = list;
  }
  var cachedTips = sessionStorage.getItem('nmaLoadingTips');
  if (cachedTips !== null) {
    parseTips(cachedTips);
  } else {
    google.script.run
      .withSuccessHandler(function (raw) {
        sessionStorage.setItem('nmaLoadingTips', String(raw || ''));
        parseTips(raw);
      })
      .withFailureHandler(function () {})
      .getLoadingTips();
  }

  function progress(title) {
    var old = document.getElementById('progressPanel');
    if (old && old.closePanel) old.closePanel();
    var box = document.createElement('div');
    box.id = 'progressPanel';
    box.className = 'progress-panel';
    box.innerHTML =
      '<div class="progress-head"><span class="progress-title"></span><span class="progress-stage"></span></div>' +
      '<div class="progress-row">' +
        '<div class="progress-track"><div class="progress-bar"></div></div>' +
        '<span class="progress-pct">0%</span>' +
      '</div>' +
      '<div class="progress-tip"></div>';
    document.body.appendChild(box);
    box.querySelector('.progress-title').textContent = title;
    var bar = box.querySelector('.progress-bar');
    var pctEl = box.querySelector('.progress-pct');
    var stage = box.querySelector('.progress-stage');
    var tip = box.querySelector('.progress-tip');
    var timer = null;
    var pct = 0;

    var tipIndex = Math.floor(Math.random() * TIPS.length);
    function nextTip() {
      tip.classList.remove('show');
      setTimeout(function () {
        tip.textContent = TIPS[tipIndex % TIPS.length];
        tipIndex++;
        tip.classList.add('show');
      }, 300);
    }
    nextTip();
    var tipTimer = setInterval(nextTip, TIP_SECONDS * 1000);

    function show(p, label) {
      pct = Math.max(pct, Math.min(100, p));
      bar.style.width = pct.toFixed(1) + '%';
      pctEl.textContent = Math.floor(pct) + '%';
      stage.textContent = label;
    }
    function stop() { if (timer) clearInterval(timer); timer = null; }
    function close() { stop(); clearInterval(tipTimer); box.remove(); }
    box.closePanel = close;

    return {
      set: function (p, label) { stop(); show(p, label); },
      wait: function (to, seconds, label) {
        stop();
        var from = pct;
        var t0 = Date.now();
        var tau = Math.max(1, seconds / 2.5);
        timer = setInterval(function () {
          var t = (Date.now() - t0) / 1000;
          show(from + (to - from) * (1 - Math.exp(-t / tau)), label + '・已等待 ' + Math.round(t) + ' 秒');
        }, 250);
      },
      done: function (label) {
        stop();
        clearInterval(tipTimer);
        show(100, label);
        box.classList.add('ok');
        setTimeout(close, 2500);
      },
      fail: close
    };
  }

  function download(examId, button) {
    var label = button ? button.textContent : '';
    if (button) { button.disabled = true; button.textContent = '準備中…'; }
    var p = progress('下載考題');
    p.wait(90, 8, '伺服器正在讀取檔案');
    run('getExamFile', [examId], function (res) {
      p.set(95, '正在存成 PDF 檔');
      if (button) { button.disabled = false; button.textContent = label; }
      var blobUrl = base64ToBlobUrl(res.data);
      var a = document.createElement('a');
      a.href = blobUrl;
      a.download = res.fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      p.done('下載完成');
    }, function (err) {
      p.fail();
      if (button) { button.disabled = false; button.textContent = label; }
      alert('下載失敗：' + err.message);
    });
  }

  // 同一時間只用一個分頁
  var TAB_KEY = 'nmaActiveTab';
  var tabId = Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  var paused = false;

  function claimTab() { try { localStorage.setItem(TAB_KEY, tabId); } catch (e) {} }
  function pauseTab() {
    if (paused) return;
    paused = true;
    var box = document.createElement('div');
    box.id = 'tabPaused';
    box.className = 'auth-gate';
    box.style.zIndex = 2000;
    box.innerHTML = '<div class="card auth-gate-card">' +
      '<h2 class="page-title">這個分頁已暫停</h2>' +
      '<p class="page-intro">網站已經在另一個分頁打開了，這個分頁先暫停，避免兩邊互相干擾。可以直接關掉這個分頁。</p>' +
      '<button class="btn block" type="button" id="tabResume">改用這個分頁</button>' +
      '</div>';
    document.body.appendChild(box);
    document.getElementById('tabResume').addEventListener('click', function () {
      box.remove();
      paused = false;
      claimTab();
      markActive();
    });
  }
  window.addEventListener('storage', function (e) {
    if (e.key === TAB_KEY && e.newValue && e.newValue !== tabId) pauseTab();
  });
  claimTab();

  // 閒置 60 分鐘自動登出
  var IDLE_MINUTES = 60;
  var ACTIVE_KEY = 'nmaLastActive';
  var lastMark = 0;

  function markActive() {
    lastMark = Date.now();
    try { localStorage.setItem(ACTIVE_KEY, String(lastMark)); } catch (e) {}
  }
  function idleTooLong() {
    var last = Number(localStorage.getItem(ACTIVE_KEY) || 0);
    return last > 0 && Date.now() - last > IDLE_MINUTES * 60 * 1000;
  }
  function idleLogout() {
    var t = token();
    localStorage.removeItem('nmaToken');
    localStorage.removeItem('nmaName');
    localStorage.removeItem(ACTIVE_KEY);
    sessionStorage.removeItem('nmaAdminToken');
    sessionStorage.removeItem('nmaAdminName');
    if (t) google.script.run.withSuccessHandler(function () {}).withFailureHandler(function () {}).logoutUser(t);
    gate('login', '閒置太久，已自動登出', '超過 ' + IDLE_MINUTES + ' 分鐘沒有操作，已自動登出。請重新登入。', '重新登入');
  }
  ['click', 'keydown', 'mousemove', 'scroll', 'touchstart'].forEach(function (ev) {
    document.addEventListener(ev, function () {
      if (Date.now() - lastMark > 30 * 1000) markActive();
    }, { passive: true });
  });
  setInterval(function () {
    if (paused || !token()) return;
    if (document.getElementById('progressPanel')) { markActive(); return; }
    if (idleTooLong()) idleLogout();
  }, 60 * 1000);

  var expiredOnOpen = !!token() && idleTooLong();
  if (expiredOnOpen) idleLogout(); else markActive();

  // 導覽列顯示登入者與登出
  var name = localStorage.getItem('nmaName') || sessionStorage.getItem('nmaAdminName') || '';
  var navUser = document.getElementById('navUser');
  var navLogout = document.getElementById('navLogout');
  if (navUser && token()) {
    navUser.textContent = name;
    navLogout.style.display = '';
    navLogout.addEventListener('click', function (e) {
      e.preventDefault();
      var t = token();
      sessionStorage.removeItem('nmaAdminToken');
      sessionStorage.removeItem('nmaAdminName');
      google.script.run.withSuccessHandler(toLogin).withFailureHandler(toLogin).logoutUser(t);
    });
  }

  if (!isPublic && !token() && !expiredOnOpen) toLogin();

  return { url: url, param: param, token: token, run: run, download: download, progress: progress, toLogin: toLogin, gate: gate, go: go };
})();