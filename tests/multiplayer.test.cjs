// Automated multiplayer test (two simulated remote users, relay path).
// Run: node tests/multiplayer.test.cjs [--delay ms] [--jitter ms] [--duplicate 0..1] [--seed n]
// See tests/README.md.
// curling online relay, finto Firebase semantica RTDB vera, diretto off.
// --repro: si ferma dopo join + primo tiro host.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const REPRO = process.argv.includes('--repro');
const root = path.join(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
  fs.readFile(path.join(root, p), (e, d) => { if (e) { res.writeHead(404); res.end(); } else { res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'text/plain' }); res.end(d); } });
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const logs = [];

(async () => {
  await new Promise(r => server.listen(0, r));
  const url = 'http://127.0.0.1:' + server.address().port + '/index.html';
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 700, height: 640 }, reducedMotion: 'reduce' });
  const fake = fs.readFileSync(path.join(__dirname, 'fake-firebase.js'), 'utf8');
  await ctx.addInitScript(() => {
    delete window.RTCPeerConnection;
    try { localStorage.setItem('curling:muted', 'true'); localStorage.setItem('curling:ends', '0'); } catch (e) {}
  });
  const __arg=(n,d)=>{const i=process.argv.indexOf('--'+n);return i>=0?+process.argv[i+1]:d;};
  await ctx.addInitScript(o=>{window.__FAKE_FB__=o;},{delay:__arg('delay',0),jitter:__arg('jitter',0),duplicate:__arg('duplicate',0),seed:__arg('seed',12345)});
  await ctx.route('https://www.gstatic.com/firebasejs/**', r => r.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: fake }));
  async function mkPage(name) {
    const p = await ctx.newPage();
    p.on('console', m => { if ((m.type() === 'error' || m.type() === 'warning') && !/AudioContext/.test(m.text())) logs.push(name + ' console.' + m.type() + ': ' + m.text()); });
    p.on('pageerror', e => logs.push(name + ' PAGEERROR: ' + e.message + (e.stack ? ' | ' + e.stack.split('\n').slice(0, 3).join(' ') : '')));
    await p.goto(url);
    return p;
  }
  const host = await mkPage('HOST'), guest = await mkPage('GUEST');
  await sleep(500);
  await host.click('#btn-online');
  await host.waitForSelector('.ppl-btn.primary', { timeout: 20000 });
  await host.click('.ppl-btn.primary');
  await host.waitForSelector('.ppl-code', { timeout: 30000 });
  const code = (await host.$eval('.ppl-code', e => e.textContent)).trim();
  console.log('CODE', code);
  await guest.click('#btn-online');
  await guest.waitForSelector('.ppl-box .ppl-btn', { timeout: 20000 });
  const btns = await guest.$$('.ppl-box .ppl-btn');
  await btns[1].click();
  await guest.fill('.ppl-input', code);
  await guest.keyboard.press('Enter');
  await sleep(2500);

  const dom = p => p.evaluate(() => ({
    sr: document.getElementById('sr-status').textContent,
    aim: !document.getElementById('turnbar').classList.contains('hidden'),
    panel: !document.getElementById('overlay').classList.contains('hidden'),
    panelName: document.getElementById('ov-name').textContent,
    panelText: document.getElementById('ov-text').textContent,
    panelPrimary: document.getElementById('ov-primary').textContent,
  }));
  async function throwStone(p) {
    await p.evaluate(() => { if (document.activeElement) document.activeElement.blur(); });
    await p.keyboard.press('Enter'); // default aim: draw weight v=2.66, ang 0
  }
  async function tapCanvas(p) { // skip rival replay if playing; harmless otherwise
    const box = await p.$eval('#game', e => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
    await p.mouse.click(box.x, box.y).catch(() => {});
  }

  console.log('join HOST', JSON.stringify(await dom(host)));
  console.log('join GUEST', JSON.stringify(await dom(guest)));
  console.log('errors at join', logs.length); logs.slice(0, 5).forEach(l => console.log(l));

  async function playMatch(label, timeoutMs, maxThrows) {
    const t0 = Date.now();
    let throws = 0, lastThrowAt = 0;
    while (Date.now() - t0 < timeoutMs) {
      const h = await dom(host), g = await dom(guest);
      if (h.panel && g.panel && /win/.test(h.panelName + g.panelName)) {
        console.log(label, 'ms', Date.now() - t0, 'throws', throws);
        console.log(label, 'HOST', JSON.stringify(h));
        console.log(label, 'GUEST', JSON.stringify(g));
        return { h, g, throws };
      }
      if (maxThrows && throws >= maxThrows) {
        await sleep(3000);
        console.log(label, 'repro stop after', throws, 'throws');
        console.log(label, 'HOST', JSON.stringify(await dom(host)));
        console.log(label, 'GUEST', JSON.stringify(await dom(guest)));
        return { h, g, throws, repro: true };
      }
      if ((h.aim || g.aim) && Date.now() - lastThrowAt > 3000) {
        await throwStone(h.aim ? host : guest);
        throws++; lastThrowAt = Date.now();
        if (throws % 8 === 0) console.log(label, 'throw', throws, 'HOST sr:', h.sr, '|| GUEST sr:', g.sr, 'errors', logs.length);
        await sleep(1000);
      } else {
        await tapCanvas(host); await tapCanvas(guest); // skip replays
      }
      await sleep(400);
    }
    console.log(label, 'TIMEOUT throws', throws, JSON.stringify(await dom(host)), JSON.stringify(await dom(guest)));
    return null;
  }

  if (REPRO) {
    const r = await playMatch('repro', 180000, 2);
    console.log('ERRORS', logs.length);
    logs.slice(0, 10).forEach(l => console.log(l));
    await browser.close(); server.close();
    process.exit(0);
  }

  const m1 = await playMatch('match1', 900000);
  let m2 = null, rematchStarted = false;
  if (m1) {
    await guest.click('#ov-primary'); // guest accepts first
    await sleep(800);
    const gWait = await dom(guest);
    console.log('rematch guest waiting panel:', gWait.panel, '|', gWait.panelName);
    await host.click('#ov-primary');
    for (let i = 0; i < 60 && !rematchStarted; i++) {
      const h = await dom(host), g = await dom(guest);
      rematchStarted = !h.panel && !g.panel && g.aim && !h.aim
        && /End 1 of 4\. Rival 0, You 0\. You to throw, stone 1/.test(g.sr);
      if (!rematchStarted) { await tapCanvas(guest); await sleep(300); }
    }
    console.log('rematch started (end1, 0-0, guest throws first):', rematchStarted,
      JSON.stringify(await dom(host)), JSON.stringify(await dom(guest)));
    if (rematchStarted) m2 = await playMatch('match2', 900000);
  }

  const scoreOf = t => { const m = t.match(/You (\d+) — (\d+) Rival|Rival (\d+) — (\d+) You/); return m ? [+(m[1] || m[3]), +(m[2] || m[4])] : null; }; // [host, guest] both panels
  const mirrored = m => m && JSON.stringify(scoreOf(m.h.panelText)) === JSON.stringify(scoreOf(m.g.panelText));
  const ok = !!(m1 && m2 && rematchStarted && mirrored(m1) && mirrored(m2));
  console.log('mirrored complete:', ok, 'm1 score', m1 && scoreOf(m1.h.panelText), 'm2 score', m2 && scoreOf(m2.h.panelText));
  console.log('ERRORS', logs.length);
  logs.slice(0, 20).forEach(l => console.log(l));
  await browser.close();
  server.close();
  process.exit(ok && logs.length === 0 ? 0 : 1);
})().catch(e => { console.error('FATAL', e); logs.slice(0, 20).forEach(l => console.log(l)); process.exit(2); });
