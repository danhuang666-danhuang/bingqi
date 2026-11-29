/* =============================================================
 * home.js —— 主菜单与区块切换（UI 层）
 *
 * 主菜单是盖在编辑器上的全屏层：编辑器在下面照常初始化，
 * 所以 3D 画布一打开就是正确尺寸，切进编辑器不用重建场景。
 *
 * 这个文件在 app3d.js 之前加载，作用是先把 window 上的键盘监听
 * 注册好 —— 菜单打开时把按键拦下来，别让编辑器的快捷键
 * （1–0 刷地形、WASD 平移、Ctrl+Z 撤销……）在菜单背后生效。
 *
 * 线上对战和军械库已经接上了：
 *   线上对战走 window.Online.open()，军械库走 window.Armory.open()。
 *   百科还没接；以后给它加 data-module，在 activate() 里加一个分支即可。
 * ============================================================= */
(function () {
  'use strict';

  const menu = document.getElementById('menu');
  if (!menu) return;

  const items = Array.prototype.slice.call(menu.querySelectorAll('.menu-item'));
  const editorShell = [
    document.querySelector('.topbar'),
    document.querySelector('main'),
  ].filter(Boolean);

  const TITLE_MENU = '兵棋 · 线上战术桌';
  const TITLE_EDITOR = '地图编辑器 · 兵棋';

  let menuOpen = true;
  let lastMenuFocus = null;
  let toastTimer = 0;

  /* ---------------- 编辑器外壳的可用性 ---------------- */
  function setEditorInert(on) {
    editorShell.forEach(function (el) {
      if (on) el.setAttribute('inert', '');
      else el.removeAttribute('inert');
    });
  }

  /* ---------------- 主菜单里的轻提示 ---------------- */
  function toast(msg, ms) {
    const el = document.getElementById('menu-toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, ms || 2400);
  }

  function clearToast() {
    const el = document.getElementById('menu-toast');
    if (el) el.classList.remove('show');
    if (toastTimer) { clearTimeout(toastTimer); toastTimer = 0; }
  }

  /* ---------------- 本地草稿摘要 ---------------- */
  function refreshLocalDraft() {
    const el = document.getElementById('menu-local');
    if (!el) return;
    let raw = null;
    try {
      raw = window.MapIO && window.MapIO.readLocal ? window.MapIO.readLocal() : null;
    } catch (e) { /* 隐私模式等，忽略 */ }
    if (raw && raw.cols && raw.rows) {
      el.textContent = '本地草稿 ' + raw.cols + ' × ' + raw.rows + ' · ' +
        (raw.mode === 'contest' ? '争夺战' : '攻防战');
    } else {
      el.textContent = '本地草稿：暂无';
    }
  }

  /* ---------------- 构建版本 ----------------
   * pack-release 会在发布目录 head 注入 window.__BUILD__="yyyyMMddHHmmss"；
   * 源文件直接打开没有这个值，显示 BUILD LOCAL。 */
  function refreshBuildLabel() {
    const el = document.getElementById('menu-build');
    if (!el) return;
    const raw = window.__BUILD__ == null ? '' : String(window.__BUILD__);
    if (!/^\d{14}$/.test(raw)) {
      el.textContent = 'BUILD LOCAL';
      el.title = '本地运行，没有发布构建时间戳';
      return;
    }
    const date = raw.slice(0, 4) + '-' + raw.slice(4, 6) + '-' + raw.slice(6, 8);
    const time = raw.slice(8, 10) + ':' + raw.slice(10, 12) + ':' + raw.slice(12, 14);
    el.textContent = 'BUILD ' + date + ' ' + time;
    el.title = '发布构建时间 ' + date + ' ' + time + ' · ' + raw;
  }

  /* ---------------- 主菜单背景音乐 ----------------
   * 浏览器不允许无交互自动出声：先尝试 play；被拦下就等第一次点击/按键。
   * 音乐只在主菜单响，进入编辑器 / 线上 / 军械库 / 百科 / 教程时暂停。 */
  const menuMusic = document.getElementById('menu-music');
  const menuMusicBtn = document.getElementById('menu-music-toggle');
  const MUSIC_KEY = 'bingqi:menu-music';
  const MUSIC_VOLUME = 0.3;
  let musicWanted = true;
  let musicBlocked = false;

  try {
    if (localStorage.getItem(MUSIC_KEY) === 'off') musicWanted = false;
  } catch (e) { /* 隐私模式等，忽略 */ }

  function menuMusicContext() {
    if (!menuOpen) return false;
    const cls = document.body.classList;
    if (cls.contains('online-open') || cls.contains('armory-open') || cls.contains('codex-open')) return false;
    const tutorial = document.getElementById('tutorial-screen');
    if (tutorial && !tutorial.classList.contains('hidden')) return false;
    return true;
  }

  function musicPlaying() {
    return !!(menuMusic && !menuMusic.paused && !menuMusic.ended);
  }

  function updateMusicButton() {
    if (!menuMusicBtn) return;
    const on = musicPlaying();
    menuMusicBtn.classList.toggle('is-on', on);
    menuMusicBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    menuMusicBtn.title = on ? '关闭背景音乐' : '开启背景音乐';
    menuMusicBtn.setAttribute('aria-label', on ? '关闭背景音乐' : '开启背景音乐');
  }

  function rememberMusicWanted() {
    try {
      localStorage.setItem(MUSIC_KEY, musicWanted ? 'on' : 'off');
    } catch (e) { /* 隐私模式等，忽略 */ }
  }

  function playMenuMusic(force) {
    if (!menuMusic || !musicWanted || !menuMusicContext() || document.hidden) return;
    if (musicBlocked && !force) return;
    if (!menuMusic.paused) {
      updateMusicButton();
      return;
    }
    menuMusic.volume = MUSIC_VOLUME;
    musicBlocked = false;
    try {
      const p = menuMusic.play();
      if (p && p.catch) {
        p.catch(function () {
          musicBlocked = true;
          updateMusicButton();
        });
      }
    } catch (e) {
      musicBlocked = true;
      updateMusicButton();
    }
  }

  function pauseMenuMusic() {
    if (menuMusic && !menuMusic.paused) menuMusic.pause();
    updateMusicButton();
  }

  function syncMenuMusic() {
    if (musicWanted && menuMusicContext() && !document.hidden) playMenuMusic(false);
    else pauseMenuMusic();
  }

  function toggleMenuMusic() {
    if (!menuMusic) return;
    if (musicPlaying()) {
      musicWanted = false;
      rememberMusicWanted();
      pauseMenuMusic();
      return;
    }
    musicWanted = true;
    musicBlocked = false;
    rememberMusicWanted();
    playMenuMusic(true);
  }

  function onMusicUnlock(e) {
    document.removeEventListener('pointerdown', onMusicUnlock, true);
    document.removeEventListener('keydown', onMusicUnlock, true);
    const fromButton = !!(e && e.target && e.target.closest && e.target.closest('#menu-music-toggle'));
    if (!fromButton) {
      musicBlocked = false;
      playMenuMusic(true);
    }
  }

  function setupMenuMusic() {
    if (!menuMusic) return;
    menuMusic.volume = MUSIC_VOLUME;
    menuMusic.addEventListener('play', function () { musicBlocked = false; updateMusicButton(); });
    menuMusic.addEventListener('pause', updateMusicButton);
    menuMusic.addEventListener('ended', updateMusicButton);
    if (menuMusicBtn) menuMusicBtn.addEventListener('click', toggleMenuMusic);
    document.addEventListener('pointerdown', onMusicUnlock, true);
    document.addEventListener('keydown', onMusicUnlock, true);
    document.addEventListener('visibilitychange', syncMenuMusic);
    if (window.MutationObserver) {
      new MutationObserver(syncMenuMusic).observe(document.body, {
        attributes: true,
        attributeFilter: ['class'],
      });
    }
    updateMusicButton();
    syncMenuMusic();
  }

  /* ---------------- 显示主菜单 ---------------- */
  function show(options) {
    if (menuOpen && !(options && options.force)) return;
    cancelPending();
    menuOpen = true;

    // 收起编辑器里的帮助浮层，免得回到编辑器时还开着
    const help = document.getElementById('help');
    if (help) help.classList.add('hidden');
    if (window.BQ && window.BQ.showHover) window.BQ.showHover(0, 0, false);
    if (window.BQ && window.BQ.state) window.BQ.state.hover = -1;

    menu.classList.remove('hidden');
    menu.setAttribute('aria-hidden', 'false');
    document.body.classList.add('menu-open');
    setEditorInert(true);
    document.title = TITLE_MENU;
    refreshLocalDraft();
    syncMenuMusic();

    requestAnimationFrame(function () {
      const target = lastMenuFocus && document.contains(lastMenuFocus) ? lastMenuFocus : menu;
      try { target.focus({ preventScroll: true }); } catch (e) { target.focus(); }
    });
  }

  /* ---------------- 进入地图编辑器 ---------------- */
  function enterEditor() {
    cancelPending();
    clearToast();
    lastMenuFocus = document.activeElement && document.activeElement.classList &&
      document.activeElement.classList.contains('menu-item') ? document.activeElement : null;

    menuOpen = false;
    menu.classList.add('hidden');
    menu.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('menu-open');
    setEditorInert(false);
    document.title = TITLE_EDITOR;
    syncMenuMusic();

    // 菜单盖着的时候窗口尺寸可能变过，让编辑器重新量一次画布
    window.dispatchEvent(new Event('resize'));
    if (window.BQ && window.BQ.render) window.BQ.render();

    const btn = document.getElementById('btn-home');
    if (btn) {
      try { btn.focus({ preventScroll: true }); } catch (e) { btn.focus(); }
    }
  }

  /* ---------------- 模块统一入口 ----------------
   * 编辑器是 home 自己的函数；其余窗口由各自脚本在末尾挂到 window 上。
   * 页面还没加载完就点击时，先排队，等 API 出现后自动打开，不要误报“施工中”。 */
  const MODULE_ENTRIES = {
    tutorial: { global: 'Online', api: 'openTutorial', name: '教程' },
    online: { global: 'Online', api: 'open', name: '线上对战' },
    armory: { global: 'Armory', api: 'open', name: '军械库' },
    codex: { global: 'Codex', api: 'open', name: '百科' },
  };
  const MODULE_WAIT_MS = 12000;
  let pendingModule = '';
  let pendingTimer = 0;
  let pendingSince = 0;

  function cancelPending() {
    if (pendingTimer) clearInterval(pendingTimer);
    pendingTimer = 0;
    pendingModule = '';
    pendingSince = 0;
  }

  function moduleOpen(mod) {
    if (mod === 'editor') {
      cancelPending();
      enterEditor();
      return true;
    }
    const def = MODULE_ENTRIES[mod];
    if (!def) return false;
    const host = window[def.global];
    if (!host || typeof host[def.api] !== 'function') return false;
    try {
      host[def.api]();
      clearToast();
    } catch (e) {
      toast('打开「' + def.name + '」失败：' + (e && e.message ? e.message : '未知错误'));
    }
    return true;
  }

  function checkPending() {
    if (!pendingModule) { cancelPending(); return; }
    if (moduleOpen(pendingModule)) {
      cancelPending();
      return;
    }
    if (Date.now() - pendingSince > MODULE_WAIT_MS) {
      const def = MODULE_ENTRIES[pendingModule];
      const name = def ? def.name : '这个区块';
      cancelPending();
      toast('「' + name + '」加载失败，请刷新页面重试。');
    }
  }

  function activate(item) {
    if (!item) return;
    const mod = item.getAttribute('data-module');
    if (mod === 'editor') {
      cancelPending();
      enterEditor();
      return;
    }
    if (moduleOpen(mod)) {
      cancelPending();
      return;
    }
    const def = MODULE_ENTRIES[mod];
    if (!def) {
      const name = item.getAttribute('data-name') || '这个区块';
      toast('「' + name + '」还没有接入。');
      return;
    }
    pendingModule = mod;
    pendingSince = Date.now();
    toast('正在载入「' + def.name + '」…', 5000);
    if (!pendingTimer) {
      pendingTimer = setInterval(function () {
        if (!pendingModule) { cancelPending(); return; }
        checkPending();
      }, 80);
    }
  }

  /* ---------------- 鼠标 ---------------- */
  menu.addEventListener('click', function (e) {
    const item = e.target.closest ? e.target.closest('.menu-item') : null;
    if (item && menu.contains(item)) activate(item);
  });

  const homeBtn = document.getElementById('btn-home');
  if (homeBtn) homeBtn.addEventListener('click', function () { show(); });

  /* ---------------- 键盘 ----------------
   * 菜单打开时：↑↓ / ←→ 换焦点，数字 0–4 直达，Enter 进入；
   * 然后把事件截住，防止穿透给编辑器的全局快捷键。
   * 编辑器里：Esc 回主菜单。 */
  function focusItem(i) {
    if (!items.length) return;
    const n = ((i % items.length) + items.length) % items.length;
    try { items[n].focus({ preventScroll: true }); } catch (e) { items[n].focus(); }
  }

  function focusedIndex() {
    return items.indexOf(document.activeElement);
  }

  window.addEventListener('keydown', function (e) {
    // 教程窗口是 UI 静态层：打开时挡住菜单快捷键，Esc 交给教程关闭。
    const tutorialScreen = document.getElementById('tutorial-screen');
    if (tutorialScreen && !tutorialScreen.classList.contains('hidden')) {
      if (e.key === 'Escape' && window.Online && window.Online.closeTutorial) {
        e.preventDefault();
        window.Online.closeTutorial();
      }
      e.stopImmediatePropagation();
      return;
    }

    // 线上对战开着时，按键交给它自己处理；这里只兜住焦点跑到页面上时的情况，
    // 别让编辑器的 1–0 / WASD 在联机界面背后生效。
    if (document.body.classList.contains('online-open') ||
        (window.Online && window.Online.isOpen && window.Online.isOpen())) {
      e.stopImmediatePropagation();
      return;
    }

    if (menuOpen) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
        e.preventDefault();
        const i = focusedIndex();
        focusItem(i < 0 ? 0 : i + 1);
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
        e.preventDefault();
        const i = focusedIndex();
        focusItem(i <= 0 ? items.length - 1 : i - 1);
      } else if (e.key === 'Home') {
        e.preventDefault();
        focusItem(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        focusItem(items.length - 1);
      } else if (/^[0-4]$/.test(e.key)) {
        e.preventDefault();
        const target = menu.querySelector('.menu-item[data-shortcut="' + e.key + '"]');
        if (target) target.click();
      }
      e.stopImmediatePropagation();
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      show({ force: true });
    }
  });

  window.addEventListener('keyup', function (e) {
    if (document.body.classList.contains('online-open') ||
        (window.Online && window.Online.isOpen && window.Online.isOpen())) {
      e.stopImmediatePropagation();
      return;
    }
    if (menuOpen) e.stopImmediatePropagation();
  });

  /* ---------------- 教程窗口的模态行为 ----------------
   * 窗口结构在 index.html，开关在 online.js；这里只负责菜单 inert / 焦点。 */
  const tutorialScreen = document.getElementById('tutorial-screen');
  if (tutorialScreen) {
    let tutorialWasOpen = !tutorialScreen.classList.contains('hidden');
    const syncTutorialModal = function () {
      const isOpen = !tutorialScreen.classList.contains('hidden');
      if (isOpen === tutorialWasOpen) return;
      tutorialWasOpen = isOpen;
      syncMenuMusic();
      if (isOpen) {
        menu.setAttribute('inert', '');
        try { tutorialScreen.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
        return;
      }
      // 从教程关卡直接进对战时，online 会接管菜单 inert，这里不要抢回来。
      if (window.Online && window.Online.isOpen && window.Online.isOpen()) return;
      menu.removeAttribute('inert');
      const btn = menu.querySelector('.menu-item[data-module="tutorial"]');
      if (btn) {
        try { btn.focus({ preventScroll: true }); } catch (e) { btn.focus(); }
      }
    };
    if (window.MutationObserver) {
      new MutationObserver(syncTutorialModal).observe(tutorialScreen, {
        attributes: true,
        attributeFilter: ['class'],
      });
    }
    syncTutorialModal();
  }

  /* ---------------- 初始状态 ---------------- */
  menu.setAttribute('aria-hidden', 'false');
  document.body.classList.add('menu-open');
  setEditorInert(true);
  refreshLocalDraft();
  refreshBuildLabel();
  setupMenuMusic();
  requestAnimationFrame(function () {
    try { menu.focus({ preventScroll: true }); } catch (e) { menu.focus(); }
  });

  window.Home = {
    show: show,
    enterEditor: enterEditor,
    isMenuOpen: function () { return menuOpen; },
  };
})();
