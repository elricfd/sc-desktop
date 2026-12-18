// output device for the page's audio (windows); runs in every frame before page scripts
(() => {
  const md = navigator.mediaDevices, M = HTMLMediaElement.prototype;
  if (!md || !M.setSinkId) return;
  // mic permission is only there so device ids show, the page never opens the mic
  // shortcut: a frame made from script before this runs keeps the real getUserMedia
  const denied = () => new DOMException('Permission denied', 'NotAllowedError');
  md.getUserMedia = () => Promise.reject(denied());
  navigator.getUserMedia = navigator.webkitGetUserMedia = (c, ok, err) => err?.(denied());
  const play = M.play, AC = window.AudioContext;
  // soundcloud's player routes the element through an AudioContext when fading, which then decides the device
  const hookContexts = track => {
    if (AC?.prototype.setSinkId) window.AudioContext = class AudioContext extends AC { constructor(...a) { super(...a); track(this); } };
  };
  if (window !== top) {
    // same-origin frames (custom ui's /n/ pages) play through the top window's choice; cross-origin ones throw and keep the default
    const viaTop = x => { try { top.__sink?.track(x); } catch {} };
    M.play = function () { viaTop(this); return play.apply(this, arguments); };
    hookContexts(viaTop);
    return;
  }

  const seen = new Set(); // shortcut: holds every element and context that played, few per session
  let sink = '', allowed = null;
  // elements and contexts; a device that's gone falls back to the default rather than going silent
  const current = x => typeof x.sinkId === 'string' ? x.sinkId : '';
  const apply = x => { if (current(x) !== sink && x.state !== 'closed') x.setSinkId(sink).catch(() => x.setSinkId('').catch(() => {})); };
  const track = x => { seen.add(x); apply(x); };
  M.play = function () { track(this); return play.apply(this, arguments); };
  hookContexts(track);

  const allow = () => allowed ||= new Promise(r => { window.__audioAllowed = r; window.ipc?.postMessage('audio:allow'); });
  const list = async () => {
    await allow();
    return (await md.enumerateDevices()).filter(d => d.kind === 'audiooutput' && d.deviceId && !['default', 'communications'].includes(d.deviceId));
  };
  // saved: {id, label} or empty for the system default; ids change with the profile, labels don't
  const use = async saved => {
    if (!saved?.id) {
      if (allowed) window.ipc?.postMessage('audio:reset');
      allowed = null;
      sink = '';
    } else {
      const all = await list();
      sink = (all.find(d => d.deviceId === saved.id) || all.find(d => d.label === saved.label))?.deviceId || '';
    }
    seen.forEach(apply);
    return sink;
  };
  window.__sink = { list, use, track };
})();
