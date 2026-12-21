// shared shell helpers for custom.html and chrome.js
(() => {
  if (window.__scShell) return;
  const post = m => window.ipc?.postMessage(m);
  const icon = d => `<svg width="16" height="16" viewBox="0 0 16 16"><path d="${d}" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const make = (tag, cls, text) => Object.assign(document.createElement(tag), cls ? { className: cls } : {}, text != null ? { textContent: text } : {});
  const DL_ICON = '<svg viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" width="16" height="16"><path d="M8 2.5v8m0 0L4.75 7.25M8 10.5l3.25-3.25M3 13.25h10" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  // Each webview keeps its own address field. Rust supplies the other tabs.
  function initTabs(tab) {
    const myId = window.__tabId ?? 0, group = tab.parentElement;
    const tabId = t => t.dataset.id ?? myId;
    window.__tabs = ({ tabs }) => {
      group.classList.toggle('single', tabs.length < 2);
      const ordered = tabs.map(({ id, info }) => {
        if (id === myId) return tab;
        const el = make('div', 'tab');
        el.dataset.id = id;
        if (info.icon) el.append(Object.assign(make('img', 'tab-icon'), { alt: '', src: info.icon }));
        const title = info.title || info.path || 'SoundCloud';
        const select = make('button', 'tab-switch', title);
        select.title = title;
        const close = tab.querySelector('.tab-close').cloneNode(true);
        close.setAttribute('aria-label', 'Close ' + title);
        el.append(select, close);
        return el;
      });
      // Do not detach a focused address field when a background tab loads.
      for (const child of [...group.children]) if (child !== tab) child.remove();
      const index = ordered.indexOf(tab);
      tab.before(...ordered.slice(0, index));
      tab.after(...ordered.slice(index + 1));
      tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
    group.addEventListener('click', e => {
      const t = e.target.closest('.tab');
      if (!t) return;
      if (e.target.closest('.tab-close')) { e.stopPropagation(); post('tab:close:' + tabId(t)); }
      else if (t !== tab) post('tab:switch:' + t.dataset.id);
    }, true);
    group.addEventListener('auxclick', e => {
      const t = e.target.closest('.tab');
      if (e.button === 1 && t && !group.classList.contains('single')) { e.preventDefault(); post('tab:close:' + tabId(t)); }
    });
  }

  function openInTab(e) {
    if (!(e.type === 'auxclick' ? e.button === 1 : e.button === 0 && (/Mac/.test(navigator.platform) ? e.metaKey : e.ctrlKey))) return;
    const a = e.target.closest?.('a[href], a[data-href]');
    if (!a || a.dataset.href === 'undefined') return;
    const url = new URL(a.dataset.href ? '/' + a.dataset.href : a.href, 'https://soundcloud.com/');
    if (url.origin !== 'https://soundcloud.com') return;
    e.preventDefault();
    e.stopPropagation();
    post('tab:open:' + url.href);
  }

  function hookTabActions(w) {
    w.addEventListener('click', openInTab, true);
    w.addEventListener('auxclick', openInTab, true);
    const isMac = /Mac/.test(navigator.platform);
    w.addEventListener('keydown', e => {
      let cmd;
      if (e.ctrlKey && e.key === 'Tab') cmd = 'cycle:' + (e.shiftKey ? -1 : 1);
      else if ((isMac ? e.metaKey : e.ctrlKey) && !e.altKey && !e.shiftKey) {
        if (/^[1-9]$/.test(e.key)) cmd = 'index:' + e.key;
        if (e.key === 't' && !window.__hostFrame) cmd = 'new';
        if (e.key === 'w') cmd = 'close';
      }
      if (cmd) { e.preventDefault(); e.stopPropagation(); post('tab:' + cmd); }
    }, true);
  }

  function initScrollbar(getPlayer) {
    const thumb = document.body.appendChild(make('div', 'pocScroll'));
    let fade;
    const geom = () => {
      const player = getPlayer();
      const bottom = player ? Math.max(0, innerHeight - player.getBoundingClientRect().top) : 0;
      const track = innerHeight - 32 - bottom, total = document.documentElement.scrollHeight;
      const size = Math.max(32, track * innerHeight / total);
      return { track, size, max: total - innerHeight };
    };
    const draw = flash => {
      if (document.hidden) return;
      const { track, size, max } = geom();
      thumb.style.display = max > 1 && track > size ? 'block' : 'none';
      thumb.style.top = 32 + (track - size) * Math.min(1, scrollY / max) + 'px';
      thumb.style.height = size + 'px';
      if (flash === true) { thumb.classList.add('on'); clearTimeout(fade); fade = setTimeout(() => thumb.classList.remove('on'), 1000); }
    };
    addEventListener('scroll', () => draw(true), { passive: true });
    addEventListener('resize', draw);
    new ResizeObserver(() => draw()).observe(document.body);
    thumb.addEventListener('pointerdown', e => {
      e.preventDefault();
      thumb.setPointerCapture(e.pointerId);
      thumb.classList.add('drag');
      const { track, size, max } = geom(), y0 = e.clientY, s0 = scrollY;
      const move = m => scrollTo(scrollX, s0 + (m.clientY - y0) * max / (track - size));
      thumb.addEventListener('pointermove', move);
      thumb.addEventListener('pointerup', () => { thumb.removeEventListener('pointermove', move); thumb.classList.remove('drag'); }, { once: true });
    });
  }

  // output device picker (sink.js); the list needs mic permission, so it loads when opened
  // returns sync(saved), for settings changed elsewhere
  function initSink(select, save) {
    const sink = window.__sink;
    if (!sink || !select) return () => {};
    let saved = '', loaded = false;
    const fill = (devices, id) => {
      select.replaceChildren(new Option('System default', ''), ...devices.map(d => new Option(d.label || 'Unnamed device', d.deviceId)));
      select.value = id;
    };
    const load = async () => { fill(await sink.list(), select.value); loaded = true; };
    select.addEventListener('pointerdown', e => {
      if (loaded) return;
      e.preventDefault();
      // showPicker throws once the click's activation has lapsed; the list is filled, a second click opens it
      load().then(() => { try { select.showPicker(); } catch {} });
    });
    select.addEventListener('focus', () => { if (!loaded) load(); });
    select.addEventListener('change', () => {
      saved = select.value ? { id: select.value, label: select.selectedOptions[0].textContent } : '';
      if (!saved) loaded = false; // permission goes back, so the list goes too
      sink.use(saved);
      save(saved);
    });
    const sync = s => {
      if (JSON.stringify(s || '') === JSON.stringify(saved)) return;
      saved = s || '';
      if (!saved) { loaded = false; fill([], ''); sink.use(''); return; }
      fill([{ deviceId: saved.id, label: saved.label }], saved.id);
      sink.use(saved).then(id => { if (id) select.value = id; else select.value = ''; });
    };
    return sync;
  }

  function initUpdates(panel) {
    const box = panel.querySelector('.pocUpdates');
    const row = box.appendChild(make('div', 'row'));
    const check = make('button', 'btn', 'Check for updates');
    const status = box.appendChild(make('p', 'hint'));
    status.setAttribute('role', 'status');
    row.append(make('span', 'hint', `Version ${window.__appVersion}`), check);
    check.onclick = () => {
      if (check.disabled) return;
      check.disabled = true;
      status.textContent = 'Checking for updates…';
      post('updates:check');
    };
    window.__updateResult = ({ message, version }) => {
      check.disabled = false;
      status.textContent = message;
      if (version) {
        const view = make('button', 'btn', 'View release');
        view.onclick = () => post('open:https://github.com/elricfd/sc-desktop/releases/tag/rust-v' + encodeURIComponent(version));
        status.append(' ', view);
      }
    };
  }

  function initToast() {
    window.__downloadStatus = msg => {
      const t = document.querySelector('.pocToast') || document.body.appendChild(Object.assign(make('div', 'pocToast'), { role: 'status' }));
      t.textContent = msg;
      clearTimeout(t.hideTimer);
      t.hideTimer = setTimeout(() => t.remove(), /…$/.test(msg) ? 60000 : 5000);
    };
  }

  function renderAccountRows(list, rowClass, accounts) {
    for (const acc of accounts.accounts) {
      const current = acc.id === accounts.current;
      const row = list.appendChild(document.createElement('li')).appendChild(Object.assign(document.createElement('a'), { className: rowClass + ' pocAccountRow', href: '#' }));
      row.append(Object.assign(document.createElement(acc.avatar ? 'img' : 'span'), { className: 'pocAccountAvatar', src: acc.avatar || '' }),
        make('span', 'pocAccountName', acc.name || 'Signed out'));
      if (current) row.append(Object.assign(make('span', 'pocAccountCheck'), { innerHTML: icon('M3.5 8.5l3 3 6-7'), title: 'Current account' }));
      else if (acc.id !== 'default') {
        const x = row.appendChild(Object.assign(make('button', 'pocAccountRemove'), { innerHTML: icon('M4.5 4.5l7 7m0-7l-7 7'), title: 'Remove this account and its sign-in from the app' }));
        x.addEventListener('click', e => {
          e.preventDefault(); e.stopPropagation();
          if (!x.classList.contains('confirm')) {
            x.classList.add('confirm'); x.textContent = 'Remove?';
            return setTimeout(() => { x.classList.remove('confirm'); x.innerHTML = icon('M4.5 4.5l7 7m0-7l-7 7'); }, 3000);
          }
          post('account:remove:' + acc.id);
          accounts.accounts = accounts.accounts.filter(a => a !== acc);
          row.parentElement.remove();
        });
      }
      row.addEventListener('click', e => { e.preventDefault(); if (!current) post('account:switch:' + acc.id); });
    }
    const add = list.appendChild(document.createElement('li')).appendChild(Object.assign(document.createElement('a'), { className: rowClass + ' pocAccountRow', href: '#' }));
    add.append(make('span', 'pocAccountAvatar pocAccountPlus', '+'), make('span', 'pocAccountName', 'Add account'));
    add.addEventListener('click', e => { e.preventDefault(); post('account:add'); });
  }

  function initDownloads({ panel, badge, barBtn, apiGet, getToken, getSettings }) {
    const dlList = panel.querySelector('.pocDlList');
    const toggle = force => {
      panel.hidden = !(force ?? panel.hidden);
      if (!panel.hidden) post('downloads:get');
      else {
        lastItems = [];
        dlList.replaceChildren();
      }
    };
    const bytes = b => {
      const u = ['B', 'KB', 'MB', 'GB'];
      let i = 0;
      while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
      return `${b.toFixed(i === 0 || b >= 100 ? 0 : 1)} ${u[i]}`;
    };
    const eta = sec => { const s = Math.round(sec); return s < 60 ? `${s}s left` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s left` : `${Math.floor(s / 3600)}h ${Math.floor(s % 3600 / 60)}m left`; };
    const join = (...p) => p.filter(Boolean).join(' · ');
    const isActive = it => ['queued', 'downloading', 'processing'].includes(it.status);
    const lowBadge = q => q?.low ? make('span', 'pocDlLow', 'Low quality') : '';
    const trackState = t => ({
      waiting: 'Waiting', skipped: t.reason, failed: t.reason || 'Failed',
      downloading: t.total ? `${Math.round(100 * (t.downloaded || 0) / t.total)}%` : 'Starting…',
      done: join(t.size ? bytes(t.size) : '', t.quality?.label),
    })[t.status] || t.status;
    const expanded = new Set();
    let lastItems = [], lastRunning = 0;
    window.__downloads = items => {
      const running = items.filter(isActive).length;
      if (running > lastRunning && panel.hidden && barBtn?.hidden) toggle(true);
      lastRunning = running;
      badge.hidden = !running;
      badge.textContent = running;
      if (panel.hidden) return;
      lastItems = items;
      dlList.replaceChildren(...items.map(it => {
        const row = make('div', `pocDlRow ${it.status}`);
        row.dataset.id = it.id;
        const head = row.appendChild(make('div', 'pocDlHead'));
        const many = it.tracks.length > 1;
        if (many) {
          const open = expanded.has(it.id);
          const arrow = head.appendChild(make('button', open ? 'pocDlArrow open' : 'pocDlArrow'));
          arrow.innerHTML = icon('M6 3.5 10.5 8 6 12.5');
          arrow.title = open ? 'Hide the tracks' : 'Show every track';
          arrow.dataset.dl = 'expand';
        }
        head.appendChild(make('div', 'pocDlTitle', it.title)).title = it.title;
        const file = it.tracks.some(t => t.hasFile);
        if (isActive(it) || file) head.appendChild(make('button', '', isActive(it) ? 'Cancel' : 'Show')).dataset.dl = isActive(it) ? 'cancel' : 'show';
        const done = it.tracks.filter(t => t.status === 'done'), cur = it.tracks.find(t => t.status === 'downloading');
        if (isActive(it)) {
          const progress = row.appendChild(make('progress'));
          const frac = cur?.total ? (cur.downloaded || 0) / cur.total : 0;
          if (it.tracks.length && (cur?.total || done.length)) progress.value = (done.length + frac) / it.tracks.length;
        }
        const skipped = it.tracks.filter(t => t.status === 'skipped' || t.status === 'failed');
        const low = done.filter(t => t.quality?.low).length;
        const size = done.reduce((n, t) => n + (t.size || 0), 0);
        const detail = row.appendChild(make('div', 'pocDlDetail'));
        if (it.status === 'queued') detail.textContent = 'Waiting…';
        else if (it.status === 'downloading') detail.textContent = join(many && cur ? `Track ${it.tracks.indexOf(cur) + 1} of ${it.tracks.length}` : '',
          cur?.downloaded != null ? (cur.total ? `${bytes(cur.downloaded)} of ${bytes(cur.total)}` : bytes(cur.downloaded)) : 'Starting…',
          it.speed ? `${bytes(it.speed)}/s` : '', it.eta != null ? eta(it.eta) : '');
        else if (it.status === 'processing') detail.textContent = 'Finishing…';
        else if (it.status === 'done') {
          detail.textContent = join('Done', many ? `${done.length} of ${it.tracks.length} tracks` : '', size ? bytes(size) : '', !many ? done[0]?.quality?.label : '',
            many && low ? `${low} in low quality` : '', skipped.length ? `${skipped.length} skipped (${[...new Set(skipped.map(t => t.reason))].join(', ')})` : '');
          if (!many) detail.append(lowBadge(done[0]?.quality));
        } else detail.textContent = it.status === 'cancelled' ? 'Cancelled' : it.error || 'Failed';
        if (many && expanded.has(it.id)) {
          const ol = row.appendChild(make('ol', 'pocDlTracks'));
          it.tracks.forEach((t, n) => {
            const li = ol.appendChild(make('li', `pocDlTrack ${t.status}`));
            li.append(make('span', 'n', n + 1), Object.assign(make('span', 't', t.title), { title: t.title }));
            const st = li.appendChild(make('span', 's', trackState(t)));
            st.append(lowBadge(t.quality));
            if (t.status === 'downloading' && t.total) li.appendChild(make('progress')).value = (t.downloaded || 0) / t.total;
            if (t.hasFile) Object.assign(li.appendChild(make('button', 'show', 'Show')), { title: 'Show in folder' }).dataset.dl = 'show:' + n;
          });
        }
        return row;
      }));
    };
    panel.addEventListener('pointerdown', e => {
      const b = e.target.closest('[data-dl]');
      if (!b || e.button !== 0) return;
      e.preventDefault();
      const [what, track] = b.dataset.dl.split(':'), id = Number(b.closest('.pocDlRow')?.dataset.id);
      if (what === 'close') return toggle(false);
      if (what === 'expand') { expanded.has(id) ? expanded.delete(id) : expanded.add(id); return window.__downloads(lastItems); }
      post(['downloads', what, ...(id ? [id] : []), ...(track ? [track] : [])].join(':'));
    });
    for (const t of ['keydown', 'keypress', 'keyup']) panel.addEventListener(t, e => e.stopPropagation());

    const describe = async url => {
      const o = await apiGet('resolve?url=' + encodeURIComponent(url));
      const name = t => [t.user?.username, t.title].filter(Boolean).join(' - ');
      if (o.kind !== 'playlist') return { title: name(o), tracks: [{ id: o.id, title: name(o) }] };
      const full = new Map(o.tracks.filter(t => t.title).map(t => [t.id, t]));
      const missing = o.tracks.filter(t => !t.title).map(t => t.id);
      for (let i = 0; i < missing.length; i += 50) for (const t of await apiGet('tracks?ids=' + missing.slice(i, i + 50).join(','))) full.set(t.id, t);
      const own = t => t.user?.id === o.user?.id ? t.title : name(t);
      return { title: name(o), tracks: o.tracks.map((t, n) => ({ id: t.id, title: full.has(t.id) ? own(full.get(t.id)) : `Track ${n + 1}` })) };
    };
    const start = async url => {
      url = url.split(/[?#]/)[0];
      toggle(true);
      const info = await describe(url).catch(() => ({ title: '', tracks: [] }));
      const token = getSettings().downloadUseAccount === false ? '' : getToken() || '';
      post('download:' + JSON.stringify({ url, token, ...info }));
    };
    return { toggle, start };
  }

  function initSearchSuggestions({ container, input, apiGet, getMe, onPick, leadingSlash = false }) {
    const toItem = (o, src) => {
      if (!o?.permalink_url) return null;
      const user = o.kind === 'user';
      const raw = new URL(o.permalink_url).pathname;
      return {
        title: user ? o.username : o.title,
        sub: [src, user ? '' : o.user?.username].filter(Boolean).join(' · '),
        user,
        art: (o.artwork_url || o.avatar_url || o.user?.avatar_url || '').replace('-large.', '-t50x50.'),
        path: leadingSlash ? raw : raw.replace(/^\//, ''),
      };
    };
    const library = new Map();
    let libraryAt = 0, libraryLoading = false;
    const loadLibrary = async () => {
      const me = getMe();
      if (!me || libraryLoading || Date.now() - libraryAt < 10 * 60e3) return;
      libraryLoading = true;
      libraryAt = Date.now();
      const sources = [
        [`users/${me.id}/tracks`, x => [x, 'Your track']],
        [`users/${me.id}/playlists`, x => [x, x.is_album ? 'Your album' : 'Your playlist']],
        ['me/library/all', x => [x.playlist || x.system_playlist, /like/.test(x.type) ? 'Liked' : 'Yours']],
        [`users/${me.id}/track_likes`, x => [x.track, 'Liked']],
        [`users/${me.id}/followings`, x => [x, 'Following']],
        [`stream/users/${me.id}/reposts`, x => [x.track || x.playlist, 'Reposted']],
      ];
      try {
        // sequential bounded fetch (15 pages/source, 8k cap) prevents JSON heap spikes
        for (const [path, pick] of sources) {
          let next = path + '?limit=200&linked_partitioning=1';
          for (let n = 0; next && n < 15 && library.size < 8000; n++) {
            if (document.hidden) return;
            const page = await apiGet(next).catch(() => null);
            if (!page) break;
            for (const x of page.collection || []) {
              if (library.size >= 8000) break;
              const it = toItem(...pick(x));
              if (it && !library.has(it.path)) library.set(it.path, it);
            }
            next = page.next_href;
            if (suggest.classList.contains('open')) renderSuggest();
          }
        }
      } finally {
        libraryLoading = false;
      }
    };
    const matchLibrary = q => {
      const words = q.toLowerCase().split(/\s+/).filter(Boolean), out = [];
      for (const it of library.values()) {
        const t = it.title.toLowerCase(), hay = t + ' ' + it.sub.toLowerCase();
        if (words.every(w => hay.includes(w))) out.push([t.startsWith(words[0]) ? 0 : t.includes(' ' + words[0]) ? 1 : 2, it]);
      }
      return out.sort((a, b) => a[0] - b[0]).slice(0, 6).map(x => x[1]);
    };
    const suggest = container.appendChild(Object.assign(make('div', 'pocSuggest'), { role: 'listbox' }));
    let remote = { q: '', items: [], queries: [] }, remoteTimer, remoteSeq = 0;
    const row = (path, title, sub, art, round) => {
      const r = make(leadingSlash ? 'a' : 'div', 'pocSuggestRow');
      if (!leadingSlash) r.setAttribute('role', 'option');
      r.dataset.path = path;
      r.append(art === null ? make('span', 'pocSuggestIcon') : Object.assign(make('img', round ? 'round' : ''), art ? { src: art } : {}));
      const text = r.appendChild(make('span', 'pocSuggestText'));
      text.append(make('span', 'pocSuggestTitle', title));
      if (sub) text.append(make('span', 'pocSuggestSub', sub));
      return r;
    };
    const searchPrefix = leadingSlash ? '/search?q=' : 'search?q=';
    function renderSuggest() {
      const q = input.value.trim();
      suggest.replaceChildren();
      if (!q) return suggest.classList.remove('open');
      suggest.append(row(searchPrefix + encodeURIComponent(q), `Search for “${q}”`, '', null));
      const mine = matchLibrary(q), seen = new Set(mine.map(it => it.path));
      const section = (label, items) => { if (items.length) { suggest.append(make('div', 'pocSuggestHead', label)); items.forEach(it => suggest.append(it)); } };
      section('In your library', mine.map(it => row(it.path, it.title, it.sub, it.art, it.user)));
      if (remote.q === q) {
        section('On SoundCloud', remote.items.filter(it => !seen.has(it.path)).map(it => row(it.path, it.title, it.sub, it.art, it.user)));
        section('Suggestions', remote.queries.filter(s => s.toLowerCase() !== q.toLowerCase()).slice(0, 4).map(s => row(searchPrefix + encodeURIComponent(s), s, '', null)));
      }
      suggest.classList.add('open');
    }
    const fetchRemote = q => {
      const seq = ++remoteSeq, e = encodeURIComponent(q);
      Promise.all([apiGet(`search?q=${e}&limit=6`).catch(() => ({})), apiGet(`search/queries?q=${e}&limit=6`).catch(() => ({}))]).then(([r, s]) => {
        if (seq !== remoteSeq) return;
        remote = { q, items: (r.collection || []).map(o => toItem(o, o.kind === 'user' ? 'Profile' : o.kind === 'playlist' ? (o.is_album ? 'Album' : 'Playlist') : '')).filter(Boolean), queries: (s.collection || []).map(x => x.output) };
        renderSuggest();
      });
    };
    const pickRow = r => { onPick(r.dataset.path); input.blur(); };
    input.addEventListener('focus', () => { loadLibrary(); renderSuggest(); });
    input.addEventListener('input', () => {
      renderSuggest();
      clearTimeout(remoteTimer);
      const q = input.value.trim();
      if (q) remoteTimer = setTimeout(() => fetchRemote(q), 150);
    });
    input.addEventListener('blur', () => suggest.classList.remove('open'));
    input.addEventListener('keydown', e => {
      const rows = [...suggest.querySelectorAll('.pocSuggestRow')], i = rows.findIndex(r => r.classList.contains('active'));
      if (e.key === 'Escape') input.blur();
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        rows[i]?.classList.remove('active');
        const n = rows[(i + (e.key === 'ArrowDown' ? 1 : rows.length - (i < 0 ? 0 : 1))) % rows.length];
        n?.classList.add('active'); n?.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter' && i >= 0) { e.preventDefault(); pickRow(rows[i]); }
    });
    suggest.addEventListener('mousedown', e => e.preventDefault());
    suggest.addEventListener('click', e => { const r = e.target.closest('.pocSuggestRow'); if (r) pickRow(r); });
  }

  window.__scShell = { icon, make, DL_ICON, initTabs, hookTabActions, initScrollbar, initSink, initUpdates, initToast, renderAccountRows, initDownloads, initSearchSuggestions };
})();
