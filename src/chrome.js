// Our window bar and settings panel over soundcloud.com itself (the default
// "hybrid" mode), as the Electron app does it: SoundCloud's page stays as it
// is, pushed down under our 32px bar, with a few tweaks. The bar is
// custom.html's (from the Electron app's src/header); the settings come from
// Rust (window.__settings / __lastfm, refreshed by "chrome:ready").
// Main frame only.
(() => {
  if (window.top !== window || window.__pocChrome) return;
  window.__pocChrome = true;
  const isMac = /Mac/.test(navigator.platform), isWin = /Win/.test(navigator.platform), isLinux = /Linux/.test(navigator.platform);
  const post = m => window.ipc?.postMessage(m);
  // The init script has the settings of the app's launch; after a change and
  // a full reload Rust answers "chrome:ready" with the saved ones.
  let state = [window.__settings || {}, window.__lastfm || { connected: false }];
  window.__chromeState = (...s) => { state = s; };
  post('chrome:ready');
  // A new tab stays off the window until SoundCloud's content has rendered;
  // this says when (Rust shows it after 5 s regardless).
  const drawn = (n = 0) => { const c = document.getElementById('content'); if (c && c.offsetHeight > 400) post('tab:drawn'); else if (n < 50) setTimeout(drawn, 100, n + 1); };
  drawn();

  const css = `
    /* ---- SoundCloud under our bar: in-flow content via the body's padding,
       its fixed parts one by one. ---- */
    body { padding-top: 32px !important; box-sizing: border-box; }
    header.header.fixed { top: 32px !important; }
    .modal { top: 32px !important; height: calc(100% - 32px) !important; }
    .modal .modal__header.hovering { top: 32px !important; }
    .dropbar { top: 78px !important; }
    #gritter-notice-wrapper { top: 92px !important; }
    .fullScreenOverlay { top: 32px !important; height: auto !important; bottom: 0 !important; }
    /* (an iframe doesn't stretch between top and bottom: height auto is 150px) */
    .webiIframe.webiIframeV2Layout.fullScreen { top: 32px !important; height: calc(100vh - 32px) !important; }
    .headerMenu.moreMenu, .headerMenu.profileMenu { max-height: calc(100vh - 78px) !important; }
    /* The avatar menu is the account menu: no Artist Pro/Benefits/Distribute,
       and Support/Subscription/Settings/Sign out move into it from the more menu (see below). */
    .profileMenu li:has(a[href*="checkout.soundcloud.com"], a[href*="artists.soundcloud.com"]),
    .moreMenu li:has(a[href^="https://help.soundcloud.com"]), .moreMenu ul:has(a[href="/logout"]) { display: none !important; }
    /* No three-dots menu (its account items are under the avatar, which goes
       far right); the avatar items still open it, invisibly, to click its links. */
    .header__right > .header__navMenu:has(.header__moreButton) { display: none !important; }
    .dropdownMenu:has(.moreMenu) { opacity: 0 !important; pointer-events: none !important; }
    .header__userNavUsernameButton { order: 1; margin-left: 8px; }
    /* Our bar has the search; Artist Studio is "Artist" (see below); no chevron by the avatar. */
    header.header .header__search, .header__userNavUsernameButtonIcon { display: none !important; }
    /* SoundCloud's header is at least 960 px wide; in a narrower window the
       empty middle gives way so Artist/Upload/avatar/menus stay on screen. */
    @media (max-width: 1080px) { header.header .header__inner { width: auto !important; min-width: 0; padding-right: 16px; box-sizing: border-box; } .header__middle { min-width: 0; } }
    /* Below 1080 px their containers are 960 px: the player bar's right end
       went off screen, and the track page's frame (which has a narrow layout
       of its own) was stretched to 960 px by the shell's grid. */
    @media (max-width: 1079px) {
      .playControls__wrapper.l-container, body.crossfade-iframe-active #app .l-container { width: auto !important; }
      body.crossfade-iframe-active { grid-template-columns: minmax(0, 1fr); overflow-x: hidden; }
    }
    /* Their 960 px page scrolled sideways under 960: it follows the window down
       to 840 instead, with the right sidebar 300 px for its 360, and scrolls below that. */
    @media (max-width: 1079px) {
      #app .l-container.l-content { width: auto !important; min-width: 840px; margin-left: 16px; margin-right: 16px; }
      .l-fluid-fixed .l-sidebar-right, .l-fluid-fixed .l-sidebar-right > * { width: 300px !important; box-sizing: border-box; }
      .l-fluid-fixed .l-main { margin-right: 300px !important; }
    }
    /* An app, not a document: drags don't highlight the page; fields still select. */
    body { -webkit-user-select: none; user-select: none; }
    input, textarea, [contenteditable] { -webkit-user-select: text; user-select: text; }
    /* A track's plays/comments sat over its buttons (more of them with ours): they wrap below instead. */
    .sound__footer { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; column-gap: 8px; }
    .sound__footer .sound__soundActions { float: none; }
    .sound__footer .sound__footerRight { position: static; margin-left: auto; }

    /* ---- Title bar: the Electron app's header (src/header/header.css), under
       a transparent macOS title bar; the traffic lights sit in the 80px on the left. ---- */
    .pocTitlebar { --poc-bg: #121212; --poc-text: #fff; --poc-hover: rgba(255, 255, 255, .1);
      position: fixed; top: 0; left: 0; right: 0; z-index: 2147483000; display: grid; grid-template-columns: auto minmax(0, auto) minmax(min-content, 1fr); align-items: center; height: 32px; background: var(--poc-bg); color: var(--poc-text); user-select: none; -webkit-user-select: none; font: 12px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; }
    html.poc-oled .pocTitlebar { --poc-bg: #000; }
    html.theme-light .pocTitlebar { --poc-bg: #fff; --poc-text: #333; --poc-hover: rgba(0, 0, 0, .08); border-bottom: 1px solid rgba(0, 0, 0, .08); }
    .pocTitlebar * { box-sizing: border-box; }
    .pocTitlebar .header-side, .pocTitlebar .header-center { display: flex; align-items: center; min-width: 0; height: 100%; }
    .pocTitlebar .header-side:first-child { padding-left: 80px; }
    .pocTitlebar .header-side:last-child { padding-right: 12px; }
    .pocTitlebar .navigation-controls { display: flex; align-items: center; }
    .pocTitlebar .navigation-controls.hidden { display: none; }
    .pocTitlebar .nav-button { display: flex; align-items: center; justify-content: center; width: 26px; height: 24px; margin-right: 0; border-radius: 4px; opacity: .7; transition: all .2s ease; color: var(--poc-text); }
    .pocTitlebar .nav-button:hover { opacity: 1; background: var(--poc-hover); }
    .pocTitlebar .nav-button.disabled { opacity: .3; background: transparent; }
    .pocTitlebar .title-bar { align-self: stretch; flex: 1 1 16px; min-width: 16px; }
    /* tab sits by the nav buttons, the right side takes the slack */
    .pocTitlebar .header-side:first-child .title-bar { flex: 0 0 8px; min-width: 8px; }
    .pocTitlebar .tab-group { min-width: 0; max-width: 100%; display: flex; align-items: center; gap: 2px; height: 22px; padding: 2px; border-radius: 8px; background: var(--poc-hover); }
    .pocTitlebar .tab { display: flex; align-items: center; gap: 6px; flex: 1 1 auto; width: 150px; min-width: 28px; height: 22px; padding: 0 6px; border-radius: 6px; overflow: hidden; opacity: .7; cursor: default; transition: background-color .15s, opacity .15s; }
    .pocTitlebar .tab:hover { opacity: 1; background: var(--poc-hover); }
    .pocTitlebar .tab.active { flex: 0 1 auto; width: 320px; max-width: 100%; min-width: 150px; opacity: 1; background: var(--poc-hover); cursor: text; }
    .pocTitlebar .tab-close { display: none; flex: none; align-items: center; justify-content: center; width: 16px; height: 16px; padding: 0; border: 0; border-radius: 4px; background: transparent; color: inherit; cursor: default; }
    .pocTitlebar .tab-close:hover { background: var(--poc-hover); }
    .pocTitlebar .tab:hover .tab-close, .pocTitlebar .tab.active .tab-close { display: flex; }
    .pocTitlebar .tab-group.single .tab-close { display: none; } /* the last tab is the window */
    .pocTitlebar .tab-group.single { padding: 0; background: none; } /* one tab: a plain field like search */
    .pocTitlebar .tab.editing .tab-close { display: none; }
    .pocTitlebar .pocNewTab { flex: none; margin: 0 0 0 4px; width: 24px; }
    .pocTitlebar .tab-icon { flex: none; width: 16px; height: 16px; border-radius: 3px; }
    .pocTitlebar .tab-icon:not([src]) { visibility: hidden; }
    .pocTitlebar .tab-title, .pocTitlebar .tab-path { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; min-width: 0; }
    .pocTitlebar .tab-title { flex: 1 1 auto; }
    .pocTitlebar .tab.active .tab-title { flex: 0 1 auto; }
    .pocTitlebar .tab-path { flex: 1 1 0; opacity: .5; }
    /* The tab doubles as the URL bar (Electron header.js editUrl). */
    .pocTitlebar .tab-url { display: none; flex: 1; min-width: 0; padding: 0; border: 0; outline: 0; background: transparent; color: inherit; font: inherit; }
    .pocTitlebar .tab.editing .tab-title, .pocTitlebar .tab.editing .tab-path { display: none; }
    .pocTitlebar .tab.editing .tab-url { display: block; }
    .pocTitlebar .pocSearch { display: flex; align-items: center; gap: 6px; width: 198px; min-width: 80px; flex: 0 1 198px; height: 22px; margin: 0 8px 0 0; padding: 0 8px; border-radius: 6px; background: var(--poc-hover); }
    .pocTitlebar .pocSearch input { flex: 1; min-width: 0; height: auto; margin: 0; padding: 0; border: 0; outline: 0; background: transparent; color: inherit; font: inherit; box-shadow: none; }
    .pocTitlebar .pocSearch svg { flex: none; opacity: .6; }
    .pocTitlebar .pocSearch { position: relative; }
    /* WebKitGTK draws a type=search field as its own box, clear button and focus ring: ours is the only box */
    .pocTitlebar .pocSearch input { -webkit-appearance: none; appearance: none; box-shadow: none; }
    .pocTitlebar .pocSearch input:focus { outline: none; box-shadow: none; }
    .pocTitlebar .pocSearch input::-webkit-search-cancel-button, .pocTitlebar .pocSearch input::-webkit-search-decoration { -webkit-appearance: none; display: none; }
    html.poc-nodl .pocDownload { display: none !important; }
    /* Windows (Electron header's platform-win32 layout): no traffic lights;
       window buttons at the far right of a frameless window, resized from its edges. */
    .pocTitlebar .window-controls, .pocEdge { display: none; }
    /* Linux in a browser's app window: its frame and buttons, and one tab */
    html.host-frame .pocTitlebar .window-controls, html.host-frame .pocEdge, html.host-frame .pocNewTab { display: none !important; }
    html.platform-win .pocTitlebar .header-side:first-child { padding-left: 8px; }
    /* a row, not the centred grid: when narrow, the search box gives way first, then the tab */
    html.platform-win .pocTitlebar { display: flex; }
    html.platform-win .pocTitlebar .header-side:first-child { flex: none; }
    html.platform-win .pocTitlebar .header-center { flex: 0 1 auto; }
    html.platform-win .pocTitlebar .header-side:last-child { flex: 1 6 auto; min-width: min-content; }
    html.platform-win .pocTitlebar .nav-button { flex: none; }
    html.platform-win .pocTitlebar .pocSearch { width: auto; }
    html.platform-win .pocTitlebar .pocSearch input { width: 100%; min-width: 0; }
    html.platform-win .pocTitlebar .tab-group { overflow: hidden; }
    html.platform-win .pocTitlebar .tab.active { min-width: 90px; }
    html.platform-win .pocTitlebar .header-side:last-child { padding-right: 0; }
    html.platform-win .pocTitlebar .window-controls { display: flex; align-self: stretch; margin-left: 4px; }
    .pocTitlebar .window-controls button { width: 46px; height: 100%; padding: 0; border: 0; background: transparent; color: var(--poc-text); font: 10px/1 'Segoe Fluent Icons', 'Segoe MDL2 Assets'; cursor: default; }
    /* Linux has no Segoe icon font: drawn icons instead */
    .pocTitlebar .window-controls button svg { display: block; margin: auto; }
    .pocTitlebar .window-controls button:hover { background: var(--poc-hover); }
    .pocTitlebar .window-controls .close:hover { background: #e81123; color: #fff; }
    html.platform-win:not(.maximized) .pocEdge { display: block; position: fixed; z-index: 2147483002; }
  `;

  const icon = window.__scShell.icon;
  const markup = `
    <div class="pocTitlebar">
      <div class="header-side">
        <div class="navigation-controls">
          <div class="nav-button disabled" data-cmd="back" title="Go Back">${icon('M10.5 3L5.5 8l5 5')}</div>
          <div class="nav-button disabled" data-cmd="forward" title="Go Forward">${icon('M5.5 3L10.5 8l-5 5')}</div>
          <div class="nav-button" data-cmd="reload" title="Refresh Page"><svg width="16" height="16" viewBox="0 0 16 16"><path d="M13.5 8a5.5 5.5 0 0 1-11 0 5.5 5.5 0 0 1 9.5-3.7" stroke="currentColor" stroke-width="1.3" fill="none" stroke-linecap="round"/><path d="M10.5 2.5 12 4l-1.5 1.5" stroke="currentColor" stroke-width="1.3" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
        </div>
        <div class="title-bar"></div>
      </div>
      <div class="header-center">
        <div class="tab-group single"><div class="tab active"><img class="tab-icon" alt=""><span class="tab-title"></span><span class="tab-path"></span><input class="tab-url" spellcheck="false" aria-label="Address"><button type="button" class="tab-close" title="Close Tab" aria-label="Close Tab">${icon('M11 5L5 11m6 0L5 5')}</button></div></div>
          <div class="nav-button pocNewTab" data-cmd="newtab" title="New Tab">${icon('M8 3.5v9M3.5 8h9')}</div>
      </div>
      <div class="header-side">
        <div class="title-bar"></div>
        <form class="pocSearch"><svg width="12" height="12" viewBox="0 0 16 16"><circle cx="7" cy="7" r="4.5" stroke="currentColor" stroke-width="1.5" fill="none"/><path d="M10.5 10.5 14 14" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg><input name="q" type="search" placeholder="Search" autocomplete="off" aria-label="Search"></form>
        <div class="nav-button pocDlBtn" data-cmd="downloads" title="Downloads">${icon('M8 2.5v8m0 0L4.75 7.25M8 10.5l3.25-3.25M3 13.25h10')}<span class="pocDlBadge" hidden></span></div>
        <div class="nav-button" data-cmd="settings" title="Settings">${icon('M2.75 4.5h10.5M2.75 8h10.5M2.75 11.5h10.5')}</div>
        <div class="window-controls"><button type="button" class="minimize" title="Minimize" aria-label="Minimize">&#xE921;</button><button type="button" class="maximize" title="Maximize" aria-label="Maximize">&#xE922;</button><button type="button" class="close" title="Close" aria-label="Close">&#xE8BB;</button></div>
      </div>
    </div>
    ${['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].map(e => `<div class="pocEdge" data-edge="${e}"></div>`).join('')}
    <aside class="pocSettings" aria-label="Settings">
      <header class="panel-header"><h1>Settings</h1><button class="close-btn" title="Close">${icon('M12 4L4 12m8 0L4 4')}</button></header>
      <nav>
        <button data-tab="general" class="active">General</button>
        <button data-tab="downloads">Downloads</button>
        <button data-tab="integrations">Integrations</button>
        <button data-tab="advanced">Advanced</button>
      </nav>
      <main>
        <section data-tab="general"><h2>Accounts</h2>
          <ul class="pocAccountsList"></ul>
          <p class="hint">Switching restarts the app.</p>
          <h2>Window</h2>
          <label class="row"><span>Back and forward buttons</span><span class="toggle"><input type="checkbox" data-setting="navButtons"><span class="slider"></span></span></label>
          <label class="row"><span>Minimize to tray</span><span class="toggle"><input type="checkbox" data-setting="minimizeToTray"><span class="slider"></span></span></label>
          ${isLinux ? '<p class="hint">On GNOME, needs an AppIndicator extension.</p>' : ''}
          <h2>Theme</h2>
          <div class="row"><span>Theme</span><select data-setting="theme"><option value="dark">Dark</option><option value="oled">OLED (true black)</option><option value="light">Light</option><option value="system">Match system</option></select></div>
          ${window.__sink ? `<h2>Playback</h2>
          <div class="row"><span>Output device</span><select class="pocSink"><option value="">System default</option></select></div>
          <p class="hint">To list devices, SoundCloud gets microphone access in this app; it can't turn the microphone on.</p>` : ''}</section>
        <section data-tab="downloads" hidden><h2>Downloads</h2>
          <label class="field"><span>Folder</span><input class="textInput" data-setting="downloadFolder" placeholder="Your Downloads folder" spellcheck="false"></label>
          <div class="buttons"><button class="btn" data-dl-open>Open folder</button></div>
          <label class="row"><span>Download buttons</span><span class="toggle"><input type="checkbox" data-setting="downloadButton"><span class="slider"></span></span></label>
          <label class="row"><span>Downloads in window bar</span><span class="toggle"><input type="checkbox" data-setting="downloadBarButton"><span class="slider"></span></span></label>
          <p class="hint">The list still opens when a download starts.</p>
          <label class="row"><span>Download with my account</span><span class="toggle"><input type="checkbox" data-setting="downloadUseAccount"><span class="slider"></span></span></label>
          <p class="hint">Needed for full Go+ downloads.</p>
          <label class="field"><span>File name</span><input class="textInput" data-setting="downloadTemplate" placeholder="%(uploader)s - %(title)s.%(ext)s" spellcheck="false"></label>
          <label class="field"><span>Album and playlist folder</span><input class="textInput" data-setting="downloadPlaylistFolder" placeholder="%(playlist_uploader)s - %(playlist_title)s" spellcheck="false"></label>
          <p class="hint">yt-dlp output templates; empty uses the default shown.</p></section>
        <section data-tab="integrations" hidden><h2>Discord</h2>
          <label class="row"><span>Discord Rich Presence</span><span class="toggle"><input type="checkbox" data-setting="discord"><span class="slider"></span></span></label>
          <h2>Last.fm</h2>
          <label class="row"><span>Scrobble to Last.fm</span><span class="toggle"><input type="checkbox" data-setting="lastfm"><span class="slider"></span></span></label>
          <div data-lfm="setup">
            <details class="lfmOwn" data-lfm="own"><summary>Use your own API key</summary>
            <div class="buttons"><button class="btn" data-external="https://www.last.fm/api/account/create">Create Last.fm API account</button></div>
            <label class="field"><span>API key</span><input class="textInput" data-lfm="key" autocomplete="off" spellcheck="false"></label>
            <label class="field"><span>Shared secret</span><input class="textInput" data-lfm="secret" type="password" autocomplete="off"></label>
            <p class="hint">New keys need Last.fm Pro.</p></details>
            <div class="buttons"><button class="btn primary" data-lfm="connect">Connect Last.fm</button></div>
          </div>
          <div data-lfm="connected" hidden><div class="row"><span>Connected as <b data-lfm="name"></b></span><button class="btn danger" data-lfm="disconnect">Disconnect</button></div></div>
          <p class="hint" data-lfm="status"></p></section>
        <section data-tab="advanced" hidden><h2>Privacy</h2>
          <label class="row"><span>Block ads and trackers</span><span class="toggle"><input type="checkbox" data-setting="adblock"><span class="slider"></span></span></label>
          <p class="hint">Requires restart.</p>
          <h2>Updates</h2>
          <label class="row"><span>Automatic updates</span><span class="toggle"><input type="checkbox" data-setting="autoUpdate"><span class="slider"></span></span></label>
          <p class="hint"><span class="pocVersion"></span></p></section>
      </main>
    </aside>
    <aside class="pocDownloads" hidden>
      <header><b>Downloads</b><span><button type="button" data-dl="open-folder">Open folder</button><button type="button" data-dl="clear">Clear</button><button type="button" data-dl="close" title="Close" aria-label="Close">×</button></span></header>
      <div class="pocDlList"></div>
      <p class="pocDlEmpty">Use the download button under a track, album or playlist. Downloads need yt-dlp (${isWin ? 'winget install yt-dlp' : isLinux ? 'from your package manager, or pip install yt-dlp' : 'brew install yt-dlp'}); with ffmpeg too, files get their cover and tags.</p>
    </aside>`;

  // SoundCloud's router follows pushState + popstate (the Electron app's
  // navigateActiveTab); a real load would stop whatever is playing.
  // Upload's X asks for /artists whatever page you came from: go back there
  // instead. (Registered before SoundCloud's own listener, so it wins.)
  addEventListener('message', e => {
    if (e.origin !== location.origin || e.data?.kind !== 'navigate' || e.data.href !== '/artists' || location.pathname !== '/upload') return;
    if (window.navigation && !navigation.canGoBack) return;
    e.stopImmediatePropagation();
    history.back();
  }, true);

  const go = url => {
    const u = new URL(url, location.href);
    if (u.origin !== location.origin || !document.getElementById('app')) return location.assign(u.href);
    try {
      history.pushState(null, '', u.pathname + u.search + u.hash);
      dispatchEvent(new PopStateEvent('popstate'));
    } catch { location.assign(u.href); }
  };
  // URL bar input to a SoundCloud address, or null (Electron's resolveUrlInput).
  const resolveUrlInput = input => {
    const text = input.trim();
    if (!text) return null;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
      try {
        const u = new URL(text);
        return u.protocol === 'https:' && (u.hostname === 'soundcloud.com' || u.hostname.endsWith('.soundcloud.com')) ? u.href : null;
      } catch { return null; }
    }
    const path = text.replace(/^(www\.)?soundcloud\.com(\/|$)/i, '').replace(/^\/+/, '');
    return location.origin + '/' + (/\s/.test(path) ? 'search?q=' + encodeURIComponent(path) : path);
  };
  // "Stream x | Listen online for free on SoundCloud" -> "Stream x"; titles
  // that are nothing but SoundCloud's slogan give the page's name.
  const pageTitle = () => {
    const t = document.title.replace(/\s+[|–-]\s+[^|–]*SoundCloud[^|]*$/i, '').replace(/^Stream\s+/, '').trim();
    if (t && !/SoundCloud/i.test(t)) return t;
    const first = location.pathname.split('/').filter(Boolean)[0] || '';
    return !first || first === 'discover' ? 'Home' : first.charAt(0).toUpperCase() + first.slice(1).replace(/-/g, ' ');
  };

  function init() {
    const style = document.createElement('style');
    style.textContent = (window.__shellCss || '') + '\n' + css;
    document.head.appendChild(style);
    const root = document.createElement('div');
    root.innerHTML = markup;
    document.body.append(...root.children);

    window.__scShell.initScrollbar(() => document.querySelector('.playControls__inner'));
    const bar = document.querySelector('.pocTitlebar'), panel = document.querySelector('.pocSettings');
    const $ = (sel, el = bar) => el.querySelector(sel);
    const tab = $('.tab'), urlInput = $('.tab-url'), search = $('.pocSearch');
    let lastInfo = '';

    // --- Back/forward over the real history; the Navigation API knows when
    // there is nowhere to go (all buttons stay enabled where it is missing).
    const paint = () => {
      const nav = window.navigation;
      $('[data-cmd=back]').classList.toggle('disabled', !!nav && !nav.canGoBack);
      $('[data-cmd=forward]').classList.toggle('disabled', !!nav && !nav.canGoForward);
      const title = pageTitle();
      let path = location.pathname.slice(1) + location.search;
      try { path = decodeURIComponent(path); } catch {}
      if ($('.tab-title').textContent !== title) $('.tab-title').textContent = title;
      if ($('.tab-path').textContent !== path) $('.tab-path').textContent = path;
      tab.title = title;
      const fav = document.querySelector('link[rel~="icon"]')?.href;
      if (fav && $('.tab-icon').getAttribute('src') !== fav) $('.tab-icon').src = fav;
      const info = JSON.stringify({ title, path, icon: fav || '' });
      if (info !== lastInfo) { lastInfo = info; post('tab:info:' + info); }
    };
    window.navigation?.addEventListener('currententrychange', paint);
    addEventListener('popstate', paint);
    // SoundCloud sets the title once a page's data is in
    new MutationObserver(paint).observe(document.head, { childList: true, subtree: true, characterData: true });
    paint();

    const commands = {
      back: () => history.back(),
      forward: () => history.forward(),
      reload: () => location.reload(),
      settings: () => toggleSettings(),
      newtab: () => window.__hostFrame || post('tab:new'),
    };

    // --- Tabs: main.rs keeps one page per tab and shows one. This page's tab
    // is the shown one; the others come from __tabs, as their bars reported them.
    const myId = window.__tabId ?? 0, group = $('.tab-group');
    window.__tabs = ({ tabs }) => {
      group.classList.toggle('single', tabs.length < 2);
      group.replaceChildren(...tabs.map(t => {
        if (t.id === myId) return tab;
        const el = Object.assign(document.createElement('div'), { className: 'tab', title: t.info.title || '' });
        el.dataset.id = t.id;
        el.innerHTML = `<img class="tab-icon" alt=""><span class="tab-title"></span><button type="button" class="tab-close" title="Close Tab" aria-label="Close Tab">${icon('M11 5L5 11m6 0L5 5')}</button>`;
        if (t.info.icon) el.querySelector('.tab-icon').src = t.info.icon;
        el.querySelector('.tab-title').textContent = t.info.title || 'SoundCloud';
        return el;
      }));
    };
    const tabId = t => t.dataset.id ?? myId;
    // (capture: a close on this page's tab must not start editing its address)
    group.addEventListener('click', e => {
      const t = e.target.closest('.tab');
      if (!t) return;
      if (e.target.closest('.tab-close')) { e.stopPropagation(); post('tab:close:' + tabId(t)); }
      else if (t !== tab) post('tab:switch:' + t.dataset.id);
    }, true);
    // middle-click closes a tab
    group.addEventListener('auxclick', e => {
      const t = e.target.closest('.tab');
      if (e.button === 1 && t && !group.classList.contains('single')) { e.preventDefault(); post('tab:close:' + tabId(t)); }
    });
    // Middle- or Ctrl/Cmd-click on a SoundCloud link opens it in a background
    // tab; other sites go to the browser (main.rs's new-window handler).
    const openInTab = e => {
      const a = e.target.closest?.('a[href]');
      if (!a || !(e.type === 'auxclick' ? e.button === 1 : e.button === 0 && (isMac ? e.metaKey : e.ctrlKey))) return;
      const url = new URL(a.href, location.href);
      if (url.origin !== location.origin) return;
      e.preventDefault();
      e.stopPropagation();
      post('tab:open:' + url.href);
    };
    bar.addEventListener('click', e => { const b = e.target.closest('[data-cmd]'); if (b) commands[b.dataset.cmd](); });
    // Mouse back/forward buttons.
    addEventListener('mouseup', e => { if (e.button === 3 || e.button === 4) { e.preventDefault(); e.button === 3 ? history.back() : history.forward(); } });

    // Drag the window from empty bar space, double-click to zoom.
    bar.addEventListener('mousedown', e => {
      if (e.button !== 0 || window.__hostFrame || e.target.closest('.nav-button, .tab-group, .pocSearch, .window-controls')) return;
      post(e.detail === 2 ? 'zoom' : 'drag');
    });

    // Windows and Linux: our own window buttons and resize edges; Rust drops
    // the native frame only once told they exist. macOS keeps its traffic lights.
    if (isWin || isLinux) {
      document.documentElement.classList.add('platform-win');
      document.documentElement.classList.toggle('host-frame', !!window.__hostFrame);
      const glyphs = { minimize: 'M3.5 8h9', maximize: 'M4 4h8v8H4z', restore: 'M4 6h6v6H4zM6 6V4h6v6h-2', close: 'M12 4L4 12m8 0L4 4' };
      // (no tooltips on Linux: its own window buttons have none)
      if (isLinux) for (const k of ['minimize', 'maximize', 'close']) { $('.' + k).innerHTML = icon(glyphs[k]); $('.' + k).removeAttribute('title'); }
      $('.minimize').onclick = () => post('minimize');
      $('.maximize').onclick = () => post('zoom');
      $('.close').onclick = () => post('close');
      for (const edge of document.querySelectorAll('.pocEdge')) edge.addEventListener('mousedown', e => {
        if (e.button === 0) { e.preventDefault(); post('resize:' + edge.dataset.edge); }
      });
      window.__windowState = ({ maximized }) => {
        document.documentElement.classList.toggle('maximized', maximized);
        if (isLinux) $('.maximize').innerHTML = icon(maximized ? glyphs.restore : glyphs.maximize);
        else $('.maximize').textContent = maximized ? '' : '';
        if (!isLinux) $('.maximize').title = maximized ? 'Restore' : 'Maximize';
      };
      post('frameless');
    }

    // --- The tab doubles as the URL bar: click to edit the full address,
    // Enter goes there (or searches, with spaces), Escape cancels.
    function editUrl() {
      if (tab.classList.contains('editing')) return;
      tab.classList.add('editing');
      urlInput.value = location.href;
      urlInput.focus();
      urlInput.select();
    }
    tab.addEventListener('click', editUrl);
    urlInput.addEventListener('keydown', e => {
      if (e.key === 'Enter') { const url = resolveUrlInput(urlInput.value); if (url) go(url); }
      if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); urlInput.blur(); }
    });
    urlInput.addEventListener('blur', () => tab.classList.remove('editing'));

    // --- Search: SoundCloud's results page, without a reload.
    search.addEventListener('submit', e => {
      e.preventDefault();
      const q = search.q.value.trim();
      if (q) go('/search?q=' + encodeURIComponent(q));
    });
    search.q.addEventListener('keydown', e => { if (e.key === 'Escape') search.q.blur(); });

    // search suggestions (shell.js)
    const apiGet = async path => {
      const cid = window.__sc_hydration?.find(x => x.hydratable === 'apiClient')?.data?.id;
      const tok = document.cookie.split('; ').find(c => c.startsWith('oauth_token='))?.slice(12);
      const u = new URL(path, 'https://api-v2.soundcloud.com/');
      if (cid) u.searchParams.set('client_id', cid);
      const r = await fetch(u, { headers: tok ? { Authorization: 'OAuth ' + tok } : {} });
      if (!r.ok) throw new Error(u.pathname + ' ' + r.status);
      return r.json();
    };
    window.__scShell.initSearchSuggestions({
      container: search,
      input: search.q,
      apiGet,
      getMe: () => window.__sc_hydration?.find(x => x.hydratable === 'meUser')?.data,
      onPick: path => go(path),
      leadingSlash: true,
    });
    // Typing in our fields must not reach SoundCloud's single-key shortcuts (L likes, R reposts…).
    for (const el of [bar, panel]) for (const t of ['keydown', 'keypress', 'keyup']) el.addEventListener(t, e => e.stopPropagation());

    // --- Settings: saved by the Rust side (settings.json).
    const settings = { navButtons: true, downloadButton: true, downloadBarButton: true, downloadUseAccount: true, downloadFolder: '', downloadTemplate: '', downloadPlaylistFolder: '', minimizeToTray: true, autoUpdate: true, theme: 'dark', discord: true, adblock: true };
    if (window.__appVersion) panel.querySelector('.pocVersion').textContent = `Version: ${window.__appVersion}`;
    const darkQuery = matchMedia('(prefers-color-scheme: dark)');
    function applySettings() {
      $('.navigation-controls').classList.toggle('hidden', !settings.navButtons);
      $('.pocDlBtn').hidden = !settings.downloadButton || !settings.downloadBarButton;
      document.documentElement.classList.toggle('poc-nodl', !settings.downloadButton);
      const dark = settings.theme === 'system' ? darkQuery.matches : settings.theme !== 'light';
      const oled = settings.theme === 'oled';
      document.documentElement.classList.toggle('poc-oled', oled);
      oledStyle(document, oled);
      oledStyle(document.querySelector('.webiIframe')?.contentDocument, oled);
      // SoundCloud's own theme classes, as the Electron app's applyThemeToContent sets them
      for (const el of [document.documentElement, document.body]) {
        el.classList.toggle('theme-dark', dark);
        el.classList.toggle('theme-light', !dark);
      }
      // the track page's frame takes it over SoundCloud's postMessage protocol
      document.querySelector('.webiIframe')?.contentWindow?.postMessage({ kind: 'set-theme', theme: dark ? 'dark' : 'light' }, location.origin);
    }
    // OLED: the Electron app's themes/OLED.css (window.__oledCss), in the page and the track page's frame.
    function oledStyle(doc, on) {
      if (!doc?.head) return;
      const el = doc.getElementById('pocOled');
      if (on && !el) doc.head.appendChild(Object.assign(doc.createElement('style'), { id: 'pocOled', textContent: window.__oledCss || '' }));
      else if (!on) el?.remove();
    }
    darkQuery.addEventListener('change', applySettings);
    panel.querySelector('[data-dl-open]').onclick = () => post('downloads:open-folder');
    const inputs = panel.querySelectorAll('[data-setting]');
    const showSettings = () => inputs.forEach(el => { if (el.type === 'checkbox') el.checked = !!settings[el.dataset.setting]; else el.value = settings[el.dataset.setting]; });
    for (const el of inputs) el.addEventListener('change', () => {
      settings[el.dataset.setting] = el.type === 'checkbox' ? el.checked : el.value;
      applySettings();
      post('settings:' + JSON.stringify(settings));
    });
    for (const b of panel.querySelectorAll('nav button')) b.onclick = () => {
      panel.querySelectorAll('nav button').forEach(x => x.classList.toggle('active', x === b));
      panel.querySelectorAll('section').forEach(sec => { sec.hidden = sec.dataset.tab !== b.dataset.tab; });
    };
    const toggleSettings = force => panel.classList.toggle('visible', force);
    window.__openSettings = () => toggleSettings(true); // the tray's Settings

    // downloads (shell.js)
    const dl = window.__scShell.initDownloads({
      panel: document.querySelector('.pocDownloads'),
      badge: bar.querySelector('.pocDlBadge'),
      barBtn: $('.pocDlBtn'),
      apiGet,
      getToken: () => document.cookie.split('; ').find(c => c.startsWith('oauth_token='))?.slice(12) || '',
      getSettings: () => settings,
    });
    commands.downloads = () => dl.toggle();
    const DL_ICON = window.__scShell.DL_ICON;
    const startDownload = url => dl.start(url);
    const addDownloadButtons = () => {
      if (!settings.downloadButton) {
        // switched off: none in the track page's frame either
        document.querySelector('.webiIframe')?.contentDocument?.querySelectorAll('.pocDownload').forEach(b => b.remove());
        return;
      }
      for (const actions of document.querySelectorAll('.soundActions:not(:has(.pocDownload))')) {
        const size = actions.classList.contains('soundActions__small') ? 'small' : 'medium';
        const b = Object.assign(document.createElement('button'), { type: 'button', title: 'Download', className: `pocDownload sc-button-secondary sc-button sc-button-${size} sc-button-icon sc-button-responsive` });
        b.setAttribute('aria-label', 'Download');
        b.innerHTML = `<div>${DL_ICON}</div>`;
        b.addEventListener('click', e => {
          e.stopPropagation();
          if (!e.isTrusted) return; // not one the page synthesized
          // the row or stream item it sits in, else the page itself when it is the player's own row
          const link = b.closest('.trackItem, .sound, .soundBadge')?.querySelector('a.trackItem__trackTitle, a.soundTitle__title');
          const url = link?.href || (b.closest('.listenEngagement') ? location.href : '');
          if (url) startDownload(url);
        });
        (actions.querySelector('.sc-button-group') || actions).append(b);
      }
      // Track pages are SoundCloud's /n/ frame, with its own action row: a
      // copy of its "Add to playlist" button (styles, not handlers) after it.
      const d = document.querySelector('.webiIframe:not(.sc-hidden)')?.contentDocument;
      const add = d && !d.querySelector('.pocDownload') && d.querySelector('button[aria-label="Add to playlist"]');
      if (add && /^\/[^/]+\/[^/]+$/.test(location.pathname)) {
        const wrap = add.parentElement.children.length === 1 ? add.parentElement : add;
        const copy = wrap.cloneNode(true), b = copy.matches('button') ? copy : copy.querySelector('button');
        b.classList.add('pocDownload');
        b.setAttribute('aria-label', 'Download');
        b.title = 'Download';
        const svg = b.querySelector('svg');
        if (svg) svg.outerHTML = DL_ICON.replace(/width="16" height="16"/, `width="${svg.getAttribute('width') || 16}" height="${svg.getAttribute('height') || 16}"`);
        b.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); if (e.isTrusted) startDownload(location.href); });
        wrap.after(copy);
      }
    };
    // poll track iframe while visible (DOM sits outside observer)
    setInterval(() => {
      if (document.hidden) return;
      if (document.querySelector('.webiIframe:not(.sc-hidden)')) addDownloadButtons();
      oledStyle(document.querySelector('.webiIframe')?.contentDocument, settings.theme === 'oled');
    }, 1000);
    $('.close-btn', panel).onclick = () => toggleSettings(false);

    // Last.fm: the Rust side signs in (browser approval) and scrobbles.
    const lfm = k => $(`[data-lfm=${k}]`, panel);
    let lastfm = { connected: false };
    window.__lastfmStatus = st => {
      if ('connected' in st) lastfm = st;
      // with the app's key the fields are an option, without it the only way
      if ('builtin' in st) { lfm('own').open = !st.builtin; lfm('own').classList.toggle('lfmOwn--only', !st.builtin); }
      lfm('setup').hidden = !!lastfm.connected;
      lfm('connected').hidden = !lastfm.connected;
      lfm('name').textContent = lastfm.name || '';
      lfm('connect').disabled = st.state === 'waiting';
      lfm('status').textContent = { waiting: 'Approve the app in the browser window that just opened…', error: 'Could not connect: ' + st.message }[st.state] ?? '';
      if (st.state === 'connected') { lfm('secret').value = ''; if (!settings.lastfm) panel.querySelector('[data-setting="lastfm"]').click(); }
    };
    lfm('connect').onclick = () => post('lastfm:connect:' + JSON.stringify({ key: lfm('key').value, secret: lfm('secret').value }));
    lfm('disconnect').onclick = () => post('lastfm:disconnect');
    panel.querySelectorAll('[data-external]').forEach(a => a.onclick = e => { e.preventDefault(); post('open:' + a.dataset.external); });
    const syncSink = window.__scShell.initSink(panel.querySelector('.pocSink'), v => { settings.audioOutput = v; post('settings:' + JSON.stringify(settings)); });
    window.__chromeState = (saved, fm) => {
      Object.assign(settings, saved);
      syncSink(settings.audioOutput);
      showSettings();
      applySettings();
      window.__lastfmStatus(fm);
    };
    window.__chromeState(...state);

    // --- Shortcuts, also while the track page's frame has the focus.
    const onKey = e => {
      if (e.key === 'Escape' && panel.classList.contains('visible')) return toggleSettings(false);
      if (e.ctrlKey && e.key === 'Tab') { e.preventDefault(); return post('tab:cycle:' + (e.shiftKey ? -1 : 1)); }
      if (!(isMac ? e.metaKey : e.ctrlKey) || e.shiftKey || e.altKey) return;
      if (/^[1-9]$/.test(e.key)) { e.preventDefault(); return post('tab:index:' + e.key); }
      const cmd = { '[': commands.back, ']': commands.forward, r: commands.reload, ',': () => toggleSettings(), f: () => search.q.focus(), l: editUrl, t: commands.newtab, w: () => post('tab:close') }[e.key];
      if (cmd) { e.preventDefault(); cmd(); }
    };
    const hook = w => { try { if (!w.__pocKeys) { w.__pocKeys = true; w.addEventListener('keydown', onKey, true); w.addEventListener('click', openInTab, true); w.addEventListener('auxclick', openInTab, true); } } catch {} };
    hook(window);
    // (a frame's load event stops at the document, never reaching window)
    document.addEventListener('load', e => { if (e.target.tagName === 'IFRAME') hook(e.target.contentWindow); }, true);
    document.querySelectorAll('iframe').forEach(f => hook(f.contentWindow));

    // --- "Artist Studio" is just "Artist"; SoundCloud re-renders its header.
    const renameArtist = () => {
      const a = document.querySelector('.header__forArtistsButton');
      if (a && a.textContent === 'Artist Studio') a.textContent = 'Artist';
    };
    // --- Below 768 px SoundCloud's track page switches to a phone layout
    // without the waveform: draw its frame 768 px wide, scaled to fit.
    const fitTrackFrame = () => {
      const f = document.querySelector('.webiIframe.webiIframeV2Layout');
      if (!f) return;
      Object.assign(f.style, { width: '', height: '', transform: '', transformOrigin: '' });
      const w = f.offsetWidth, h = f.offsetHeight;
      if (!w || w >= 768) return;
      const k = w / 768;
      Object.assign(f.style, { width: '768px', height: h / k + 'px', transform: `scale(${k})`, transformOrigin: '0 0' });
    };
    let fitQueued = false;
    const queueFit = () => { if (!fitQueued) { fitQueued = true; requestAnimationFrame(() => { fitQueued = false; fitTrackFrame(); }); } };
    addEventListener('resize', queueFit);
    // --- Avatar menu gets the account items from the more menu. They only
    // exist while that menu is open, so each one opens it and clicks the real
    // link: SoundCloud's own handlers (sign out especially) do the work.
    const accountItems = [
      ['Support', 'a[href^="https://help.soundcloud.com"]', 'M8 14.25a6.25 6.25 0 1 0 0-12.5 6.25 6.25 0 0 0 0 12.5zM6.25 6.25a1.75 1.75 0 1 1 2.5 1.6c-.5.25-.75.6-.75 1.15v.25M8 11.25v.01'],
      ['Subscription', 'a[href^="/you/subscriptions"]', 'M2 4h12v8H2zM2 6.75h12M4.5 9.5h2.5'],
      ['Settings', 'a[href="/settings"]', 'M2.5 4.5h6.5M12 4.5h1.5M2.5 11.5h1.5M7 11.5h6.5M10.5 3v3M5.5 10v3'],
      ['Sign out', 'a[href="/logout"]', 'M6.5 2.5h-3v11h3M10 5l3 3-3 3M13 8H6.5']];
    const viaMoreMenu = sel => {
      document.querySelector('.header__userNavUsernameButton')?.click(); // close the avatar menu
      document.querySelector('.header__moreButton')?.click();
      let tries = 0;
      const go = () => {
        const a = document.querySelector('.moreMenu ' + sel);
        if (a) a.click();
        else if (++tries < 60) requestAnimationFrame(go);
      };
      go();
    };
    // --- Accounts (accounts.rs): each extra one has its own sign-in, and
    // switching restarts the app on it. Listed in the avatar menu and in
    // Settings (a new account starts signed out, without an avatar menu).
    const accounts = window.__accounts || { accounts: [{ id: 'default', name: '', avatar: '' }], current: 'default' };
    const me = window.__sc_hydration?.find(x => x.hydratable === 'meUser')?.data;
    if (me) {
      const mine = { name: me.username, avatar: me.avatar_url || '' };
      Object.assign(accounts.accounts.find(a => a.id === accounts.current) || {}, mine);
      post('account:me:' + JSON.stringify(mine));
    }
    const accountRows = (list, rowClass) => window.__scShell.renderAccountRows(list, rowClass, accounts);
    accountRows(panel.querySelector('.pocAccountsList'), 'pocAccountsItem');
    const mergeMenus = () => {
      const menu = document.querySelector('.headerMenu.profileMenu');
      if (!menu || menu.querySelector('.pocAccount')) return;
      accountRows(menu.appendChild(Object.assign(document.createElement('ul'), { className: 'headerMenu__list sc-list-nostyle pocAccounts' })), 'headerMenu__link');
      const ul = menu.appendChild(Object.assign(document.createElement('ul'), { className: 'headerMenu__list sc-list-nostyle pocAccount' }));
      for (const [label, sel, d] of accountItems) {
        // SoundCloud's own item markup: <div><svg class="profileMenu__icon"></div> Label
        const a = ul.appendChild(document.createElement('li')).appendChild(Object.assign(document.createElement('a'), { className: 'headerMenu__link', href: '#' }));
        a.innerHTML = `<div>${icon(d).replace('<svg', '<svg class="profileMenu__icon"')}</div>`;
        a.append(label);
        a.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); viaMoreMenu(sel); });
      }
    };
    // SoundCloud places the menu from the avatar's old spot; right-align it to the avatar.
    const alignMenu = () => {
      const dd = document.querySelector('.dropdownMenu:has(.profileMenu)'), btn = document.querySelector('.header__userNavUsernameButton');
      if (!dd || !btn) return;
      const left = Math.round(btn.getBoundingClientRect().right - dd.offsetWidth) + 'px';
      if (dd.style.left !== left) dd.style.left = left;
    };
    let syncQueued = false, menuQueued = false;
    const queueMenu = () => {
      if (document.hidden || menuQueued) return;
      menuQueued = true;
      requestAnimationFrame(() => {
        menuQueued = false;
        if (document.hidden) return;
        mergeMenus();
        alignMenu();
      });
    };
    // coalesce DOM mutations while visible
    const queueSync = () => {
      if (document.hidden) return;
      queueMenu();
      if (syncQueued) return;
      syncQueued = true;
      setTimeout(() => {
        syncQueued = false;
        if (document.hidden) return;
        renameArtist();
        addDownloadButtons();
        queueFit();
      }, 100);
    };
    addEventListener('resize', alignMenu);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) queueSync(); });
    new MutationObserver(queueSync).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    renameArtist();
    queueFit();

    window.__scShell.initToast();
  }
  // WebView2 runs this before <html> exists, WebKit before <body>.
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
