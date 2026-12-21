// Run with playwright-core and its Chromium installed: node --test tests/custom-ui.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright-core');

const src = name => fs.readFileSync(__dirname + '/../src/' + name, 'utf8');
const html = src('custom.html')
  .replace('/*SHELL_CSS*/', () => src('shell.css'))
  .replace('/*HLS_JS*/', () => src('shell.js'));
const artists = [2, 3].map(id => ({ kind: 'user', id, urn: 'soundcloud:users:' + id, username: 'Artist ' + id, permalink: 'artist' + id }));
const tracks = [11, 12, 13].map((id, i) => ({
  kind: 'track', id, user: artists[i < 2 ? 0 : 1], title: 'Track ' + id, duration: 90000,
  permalink_url: 'https://soundcloud.com/artist2/song' + id, likes_count: 24, reposts_count: 2,
  media: { transcodings: [{ url: '/stream-test', format: { protocol: 'progressive' } }] },
}));

test('custom window links, New Tracks and first messages', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1360, height: 850 } });
  page.setDefaultTimeout(3500);
  const errors = [], writes = [];
  page.on('pageerror', err => errors.push(err.message));
  let existing = false, failSend = true, failLookup = true;
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (path === '/__app') return route.fulfill({ contentType: 'text/html', body: html });
    if (url.origin !== 'https://api-v2.soundcloud.com') return route.abort();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: {
      'access-control-allow-origin': 'https://soundcloud.com', 'access-control-allow-credentials': 'true',
      'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST, PUT',
    } });
    let json = { collection: [] }, status = 200;
    if (req.method() !== 'GET') {
      writes.push([req.method(), path, req.postData()]);
      if (failSend) status = 503;
    }
    else if (path === '/me') json = { id: 1, username: 'Listener' };
    else if (path === '/me/artist-shortcuts') json.collection = artists.map(user => ({ user }));
    else if (path.startsWith('/me/artist-shortcuts/stories/')) json = {
      stories: (path.endsWith(':2') ? [11, 12] : [13]).map(id => ({
        target_urn: 'soundcloud:tracks:' + id,
        snippeted_track: id === 13 ? null : tracks.find(x => x.id === id),
      })),
    };
    else if (path === '/tracks') json = tracks.filter(x => url.searchParams.get('ids').split(',').includes(String(x.id))).reverse();
    else if (path === '/stream-test') json = { url: 'https://example.invalid/silent' };
    else if (path === '/resolve') json = artists[0];
    else if (path === '/users/1/conversations/2/messages') {
      if (failLookup) status = 502;
      else if (existing) json.collection = [{ user: artists[0], content: 'Hello' }];
    }
    else if (path === '/users/1/conversations/2') {
      if (!existing) status = 502;
      json = { id: '1:2', users: artists.slice(0, 1) };
    }
    else if (path === '/search') json.collection = tracks;
    await route.fulfill({ status, json, headers: { 'access-control-allow-origin': 'https://soundcloud.com', 'access-control-allow-credentials': 'true' } });
  });
  await page.addInitScript(rev => {
    Object.defineProperty(navigator, 'platform', { value: 'Win32' });
    document.cookie = 'oauth_token=fixture';
    localStorage.setItem('scpoc:clientId', '"fixture"');
    localStorage.setItem('scpoc:assets', '{"css":[]}');
    window.__scStylesVersion = rev;
    window.__scIcons = { play: '<svg></svg>' };
    window.__tabId = 4;
    window.sent = [];
    window.ipc = { postMessage: msg => sent.push(msg) };
    Object.defineProperty(HTMLMediaElement.prototype, 'src', { set() {} });
    HTMLMediaElement.prototype.play = async function () { this.dispatchEvent(new Event('play')); };
  }, html.match(/const HARVEST_REV = '([^']+)'/)[1]);
  await page.goto('https://soundcloud.com/__app');
  await page.waitForSelector('.artistShortcutTile__button');
  const feed = page.locator('a[data-href=feed]').first();
  await feed.click({ button: 'right' });
  await page.getByText('Open Link in New Tab', { exact: true }).click();
  await feed.dispatchEvent('click', { ctrlKey: true });
  await feed.click({ button: 'middle' });
  assert.equal(await page.evaluate(() => sent.filter(s => s === 'tab:open:https://soundcloud.com/feed').length), 3);
  assert.equal(await page.textContent('#tabPath'), 'discover');
  await page.evaluate(() => __tabs({ tabs: [{ id: 2, info: { title: 'Other' } }, { id: 4, info: {} }] }));
  await page.keyboard.press('Control+t');
  await page.keyboard.press('Control+Tab');
  assert.deepEqual(await page.evaluate(() => sent.slice(-2)), ['tab:new', 'tab:cycle:1']);
  await page.click('.tab-switch');
  await page.click('.tab.active .tab-close');
  assert.deepEqual(await page.evaluate(() => sent.slice(-2)), ['tab:switch:2', 'tab:close:4']);
  await feed.click({ button: 'right' });
  await page.getByText('Open Link', { exact: true }).click();
  await page.waitForSelector('#feed', { state: 'attached' });
  assert.equal(await page.textContent('#tabPath'), 'feed');
  assert.equal(page.url(), 'https://soundcloud.com/__app');
  assert.ok(await page.isVisible('#closeBtn'));

  await page.click('.artistShortcutTile__button');
  const story = id => page.waitForFunction(id => document.querySelector('#storyTitle a')?.textContent === 'Track ' + id
    && !document.querySelector('#storyPlay').disabled, id);
  await story(11);
  await page.evaluate(() => document.querySelector('#storyAudio').dispatchEvent(new Event('ended')));
  await story(12);
  assert.equal(await page.evaluate(() => __poc.queue.length), 0);
  await page.keyboard.press('ArrowRight');
  await story(13);
  assert.equal(await page.evaluate(() => __poc.current.id), 13);
  await page.click('#storyPrev');
  await story(12);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#pocStories').count(), 0);
  await page.evaluate(() => __poc.go('artist2'));
  await page.click('#profMessage');
  await page.waitForSelector('.pocToast');
  assert.equal(await page.locator('.pocNewMessage').count(), 0);
  failLookup = false;
  await page.click('#profMessage');
  await page.waitForSelector('#msgRecipient');
  assert.equal(await page.textContent('#tabPath'), 'artist2');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'msgText');
  assert.ok(await page.isDisabled('#msgSend'));
  await page.fill('#msgText', 'Test');
  await page.click('#msgAdd');
  await page.fill('#msgPicker input', 'Track');
  await page.locator('.msgChoice').first().click();
  assert.deepEqual(writes, []);
  const contents = 'Test\n' + tracks[0].permalink_url;
  await page.click('#msgSend');
  await page.waitForSelector('#msgError:not(:empty)');
  assert.equal(await page.inputValue('#msgText'), contents);
  failSend = false;
  await page.click('#msgSend');
  await page.waitForSelector('.pocNewMessage', { state: 'detached' });
  const send = ['POST', '/users/1/conversations/2', JSON.stringify({ contents })];
  assert.deepEqual(writes, [send, send]);
  existing = true;
  await page.click('#profMessage');
  await page.waitForSelector('#conv[data-other="2"]');
  assert.equal(await page.textContent('#tabPath'), 'messages/2');
  assert.deepEqual(errors, []);
});
