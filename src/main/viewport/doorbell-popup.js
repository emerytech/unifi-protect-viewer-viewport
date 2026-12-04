'use strict';

const fs = require('node:fs');

// Provision each site's doorbell independently of the application release.
module.exports = function doorbellPopup(win, navigate, log, baseUrl) {
  const configPath = process.env.VIEWPORT_DOORBELL_CONFIG;
  if (!configPath) return navigate;
  const { cameraId, liveviewId } = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  if (![cameraId, liveviewId].every(id => typeof id === 'string' && /^[a-f0-9]{24}$/i.test(id))) {
    throw new Error('Invalid doorbell camera or live view ID');
  }
  const origin = new URL(baseUrl).origin;
  const frontDoor = origin + '/protect/dashboard/' + liveviewId;
  const duration = 30000;
  let assigned;
  let restoreTimer;
  let lastRing = 0;
  let busy = false;
  let healthy;
  let closed = false;
  const started = Date.now();
  let wasFullscreen = false;
  let ownsFullscreen = false;
  async function fillDisplay() {
    if (!restoreTimer || win.webContents.getURL() !== frontDoor) return;
    if (!ownsFullscreen) {
      wasFullscreen = win.isFullScreen();
      ownsFullscreen = true;
      win.setFullScreen(true);
    }
    await win.webContents.executeJavaScript(`(() => {
      const video = [...document.querySelectorAll('video')].find(v=>v.videoWidth && v.getBoundingClientRect().width);
      if (video && !document.fullscreenElement) return video.requestFullscreen();
    })()`, true);
  }
  function leaveDisplay() {
    if (!ownsFullscreen || closed) return;
    ownsFullscreen = false;
    win.webContents.executeJavaScript('document.fullscreenElement && document.exitFullscreen()', true).catch(()=>{});
    if (!wasFullscreen) win.setFullScreen(false);
  }
  function cancel() {
    clearTimeout(restoreTimer);
    restoreTimer = undefined;
  }
  function ring() {
    if (!restoreTimer && assigned !== frontDoor) navigate(frontDoor);
    cancel();
    log('Main Entry doorbell popup started');
    restoreTimer = setTimeout(() => {
      cancel();
      leaveDisplay();
      if (!closed && assigned !== frontDoor) navigate(assigned);
      log('Main Entry doorbell popup ended');
    }, duration);
  }
  async function poll() {
    if (busy || closed || !assigned || !win.webContents.getURL().startsWith(origin + '/')) return;
    busy = true;
    try {
      const stamp = await win.webContents.executeJavaScript(`(async () => {
        if (location.origin !== ${JSON.stringify(origin)}) throw Error('wrong origin');
        const r = await fetch('/proxy/protect/api/cameras/${cameraId}', {cache:'no-store',signal:AbortSignal.timeout(5000)});
        if (!r.ok) throw Error('camera HTTP ' + r.status);
        const c = await r.json();
        if (c.id !== '${cameraId}' || !Object.hasOwn(c, 'lastRing')) throw Error('doorbell lastRing unavailable');
        return c.lastRing;
      })()`);
      if (closed) return;
      if (healthy !== true) log('Main Entry doorbell monitor ready');
      healthy = true;
      const time = Number(stamp);
      if (time > lastRing && time >= started && Math.abs(Date.now()-time) < duration) ring();
      lastRing = Math.max(lastRing, time || 0);
      await fillDisplay();
    } catch (e) {
      if (healthy !== false) log('Main Entry doorbell monitor waiting: ' + e.message);
      healthy = false;
    } finally { busy = false; }
  }
  const pollTimer = setInterval(poll, 2500);
  win.once('closed', () => { closed = true; clearInterval(pollTimer); cancel(); });
  return target => {
    leaveDisplay();
    assigned = target;
    cancel();
    navigate(target);
  };
};
