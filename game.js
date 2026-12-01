// ================================================================
//  CURLING — PewPlay
//  @bg #0e1a26
//  @accent #e5373a
//  @files art.js
//  Curling contro la CPU: si trascina indietro la stele per scegliere
//  direzione e peso, si sceglie la rotazione e si tiene premuto per
//  spazzare. Pietre di granito, ghiaccio granulato, casa regolamentare.
// ================================================================
(function () {
  'use strict';
  const { clamp, sfx, store, lerp, rand } = PP;
  const A = PP.art;
  const GAME_ID = 'curling';

  // misure in metri
  const SW = 4.75, TEE = 34.0, HOG = 27.6, BACK = TEE + 1.83, SR = 0.145, HOUSE = 1.83;
  const MU = 0.105, CURL = 0.002, TS = 2.3;
  const ENDS_OPT = [4, 6, 8], STONES = 4;
  const LEVELS = [{ label: 'Club', s: 0.35, a: 0.018 }, { label: 'National', s: 0.18, a: 0.009 }, { label: 'Olympic', s: 0.08, a: 0.004 }];
  const TEAM = [{ name: 'You', col: '#d8262e' }, { name: 'CPU', col: '#f2c21b' }];

  let endsIdx = 0, level = 1, auto = false, frozen = false;
  let G = null, geo = {};

  function newGame() {
    G = {
      end: 1, ends: ENDS_OPT[endsIdx], score: [0, 0], endScores: [], hammer: 1, thrown: [0, 0], cur: 0,
      stones: [], moving: null, phase: 'aim', spin: 1, aim: null, sweep: false, sweepT: 0,
      camY: 0, msg: '', msgT: 0, msgCol: '#fff', cpuT: 0, over: false, waitT: 0, sparkle: [],
    };
    G.cur = 1 - G.hammer;
  }
  function prep() { newGame(); }
  function start() { prep(); store.set('played', store.get('played', 0) + 1); }
  function say(t, c = '#fff', d = 1.6) { G.msg = t; G.msgT = d; G.msgCol = c; }

  // ── FISICA ──────────────────────────────────────
  function release(vx, vy, spin) {
    const s = { x: 0, y: 0.4, vx, vy, spin, team: G.cur, rot: 0, live: true, thrown: true };
    G.stones.push(s); G.moving = s; G.phase = 'roll'; G.thrown[G.cur]++;
    sfx.noise(0.6, 0.03, 260);
  }
  function stepStones(h) {
    for (const s of G.stones) {
      if (!s.live) continue;
      const v = Math.hypot(s.vx, s.vy);
      if (v > 0) {
        const sweeping = s === G.moving && G.sweep && s.y > 1 && s.y < BACK;
        const mu = MU * (sweeping ? 0.72 : 1), nv = Math.max(0, v - mu * h);
        // l'arricciatura cresce quando la stele rallenta
        const curl = (s.spin || 0) * CURL * (sweeping ? 0.55 : 1) / (0.35 + v) * (s.thrown ? 1 : 0.3);
        const ux = s.vx / v, uy = s.vy / v;
        s.vx = ux * nv + uy * curl * h * 6; s.vy = uy * nv - ux * curl * h * 6 * 0;
        const nv2 = Math.hypot(s.vx, s.vy); if (nv2 > 0) { s.vx *= nv / nv2; s.vy *= nv / nv2; }
        if (nv < 0.01) { s.vx = s.vy = 0; }
        s.x += s.vx * h; s.y += s.vy * h; s.rot += (s.spin || 0) * h * 0.8 * (v > 0.05 ? 1 : 0);
      }
      if (Math.abs(s.x) > SW / 2 - SR * 0.5 || s.y > BACK + SR) { s.live = false; s.out = true; }
    }
    for (let i = 0; i < G.stones.length; i++) for (let j = i + 1; j < G.stones.length; j++) {
      const a = G.stones[i], b = G.stones[j]; if (!a.live || !b.live) continue;
      const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy); if (d >= 2 * SR || d === 0) continue;
      const nx = dx / d, ny = dy / d, ov = 2 * SR - d; a.x -= nx * ov / 2; a.y -= ny * ov / 2; b.x += nx * ov / 2; b.y += ny * ov / 2;
      const rv = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny; if (rv <= 0) continue;
      const j2 = rv * (1 + 0.85) / 2;
      a.vx -= j2 * nx; a.vy -= j2 * ny; b.vx += j2 * nx; b.vy += j2 * ny;
      b.thrown = false; a.thrown = a === G.moving;
      sfx.tone(320 + rand(-30, 30), 0.08, 'triangle', clamp(rv * 0.12, 0.03, 0.25)); sfx.noise(0.06, clamp(rv * 0.08, 0.02, 0.2), 900);
      if (geo.k) { const p = toScr(w2s((a.x + b.x) / 2, (a.y + b.y) / 2)); PP.burst(p.x, p.y, '#e8f6ff', 10, 120, 2, 0.4, 0); }
    }
  }
  function update(dt) {
    if (!G) return;
    G.msgT -= dt;
    if (frozen) return;
    dt = Math.min(dt, 1 / 30);
    if (G.phase === 'roll') {
      for (let i = 0; i < 12; i++) stepStones(dt * TS / 12);
      if (G.sweep) { G.sweepT += dt; if (Math.random() < 0.3) sfx.noise(0.06, 0.02, 3000 + rand(0, 1500)); }
      const m = G.moving;
      if (m) G.camY = lerp(G.camY, m.live ? m.y : TEE, Math.min(1, dt * 4));
      if (G.stones.every(s => !s.live || (s.vx === 0 && s.vy === 0))) afterThrow();
      return;
    }
    if (G.phase === 'end') { G.waitT -= dt; G.camY = lerp(G.camY, TEE, Math.min(1, dt * 3)); if (G.waitT <= 0) nextEnd(); return; }
    if (G.over) return;
    if (G.holdView > 0) G.holdView -= dt; else G.camY = lerp(G.camY, 0, Math.min(1, dt * 2.5));
    if (G.phase === 'aim' && (G.cur === 1 || auto)) { G.cpuT -= dt; if (G.cpuT <= 0) cpuThrow(); }
  }
  function afterThrow() {
    const m = G.moving; G.moving = null; G.sweep = false;
    if (m && m.live && m.y < HOG) { m.live = false; m.out = true; say('Hogged! Stone removed', '#ff9a8a'); }
    G.stones = G.stones.filter(s => s.live);
    if (G.thrown[0] + G.thrown[1] >= STONES * 2) { scoreEnd(); return; }
    G.cur = 1 - G.cur; G.phase = 'aim'; G.cpuT = 1.4; G.viewHouse = false;
    G.camY = TEE; G.holdView = 1.1;
  }
  function counting() {
    const dist = s => Math.hypot(s.x, s.y - TEE);
    const inHouse = G.stones.filter(s => dist(s) < HOUSE + SR).sort((a, b) => dist(a) - dist(b));
    if (!inHouse.length) return { team: -1, n: 0, list: [] };
    const t = inHouse[0].team, oppBest = inHouse.find(s => s.team !== t);
    const list = inHouse.filter(s => s.team === t && (!oppBest || dist(s) < dist(oppBest)));
    return { team: t, n: list.length, list };
  }
  function scoreEnd() {
    const c = counting();
    G.endScores.push(c.team === -1 ? [0, 0] : c.team === 0 ? [c.n, 0] : [0, c.n]);
    if (c.team >= 0) { G.score[c.team] += c.n; G.hammer = 1 - c.team; say(`${TEAM[c.team].name} score${c.team === 0 ? '' : 's'} ${c.n}`, c.team === 0 ? '#ff8a8a' : '#ffe07a', 2.4); c.team === 0 ? sfx.win() : sfx.lose(); }
    else say('Blank end', '#cfe8ff', 2.4);
    G.counted = c.list; G.phase = 'end'; G.waitT = 2.6;
  }
  function nextEnd() {
    G.counted = null;
    if (G.end >= G.ends && G.score[0] !== G.score[1]) return finish();
    G.end++; G.stones = []; G.thrown = [0, 0]; G.cur = 1 - G.hammer; G.phase = 'aim'; G.cpuT = 1.2; G.camY = 0;
    say(G.end > G.ends ? 'Extra end!' : `End ${G.end}`, '#fff', 1.2);
  }
  function finish() {
    G.over = true; G.phase = 'done';
    const won = G.score[0] > G.score[1];
    if (won) store.set('wins', store.get('wins', 0) + 1);
    const margin = G.score[0] - G.score[1], best = store.get('bestMargin', -99), rec = won && margin > best;
    if (rec) store.set('bestMargin', margin);
    PP.game.overDelay = 600;
    PP.result({ title: won ? 'You win the match!' : 'The CPU wins', score: `${G.score[0]}–${G.score[1]}`, label: 'final score', record: rec && best > -99, stats: [{ label: 'Ends', value: G.endScores.length }, { label: 'Ends won', value: G.endScores.filter(e => e[0] > 0).length }] });
  }

  // ── CPU (simula il proprio tiro e corregge) ─────
  function simulate(vx, vy, spin, sweep) {
    let s = { x: 0, y: 0.4, vx, vy, spin, thrown: true };
    for (let t = 0; t < 4000; t++) {
      const v = Math.hypot(s.vx, s.vy); if (v < 0.01) break;
      const h = 1 / 60, mu = MU * (sweep ? 0.72 : 1), nv = Math.max(0, v - mu * h), curl = spin * CURL * (sweep ? 0.55 : 1) / (0.35 + v);
      const ux = s.vx / v, uy = s.vy / v; s.vx = ux * nv + uy * curl * h * 6; s.vy = uy * nv;
      const n2 = Math.hypot(s.vx, s.vy); if (n2 > 0) { s.vx *= nv / n2; s.vy *= nv / n2; }
      s.x += s.vx * h; s.y += s.vy * h;
    }
    return s;
  }
  function solve(tx, ty, spin, fast) {
    // peso: distanza da percorrere; direzione: bisezione sulla deriva laterale
    let v = fast ? 3.6 : Math.sqrt(2 * MU * (ty - 0.4)) * 1.0;
    let ang = 0;
    for (let it = 0; it < 8; it++) {
      let lo = -0.12, hi = 0.12;
      for (let k = 0; k < 18; k++) { const m = (lo + hi) / 2, r = fast ? simTo(v, m, spin, ty) : simulate(Math.sin(m) * v, Math.cos(m) * v, spin); if (r.x < tx) lo = m; else hi = m; }
      ang = (lo + hi) / 2;
      if (fast) break;
      const r = simulate(Math.sin(ang) * v, Math.cos(ang) * v, spin); v *= Math.sqrt(Math.max(0.5, (ty - 0.4) / Math.max(1, r.y - 0.4)));
    }
    return { ang, v };
  }
  function simTo(v, ang, spin, ty) {
    let s = { x: 0, y: 0.4, vx: Math.sin(ang) * v, vy: Math.cos(ang) * v };
    for (let t = 0; t < 4000 && s.y < ty; t++) { const vv = Math.hypot(s.vx, s.vy); const h = 1 / 60, nv = Math.max(0, vv - MU * h), curl = spin * CURL / (0.35 + vv); const ux = s.vx / vv, uy = s.vy / vv; s.vx = ux * nv + uy * curl * h * 6; s.vy = uy * nv; const n2 = Math.hypot(s.vx, s.vy); s.vx *= nv / n2; s.vy *= nv / n2; s.x += s.vx * h; s.y += s.vy * h; }
    return s;
  }
  function cpuThrow() {
    const me = auto ? G.cur : 1, c = counting(), lv = auto ? LEVELS[2] : LEVELS[level];
    const spin = Math.random() < 0.5 ? 1 : -1;
    let plan;
    const opp = c.team !== -1 && c.team !== me ? c.list[0] : null;
    const guard = G.thrown[me] === 0 && G.cur !== G.hammer && Math.random() < 0.5;
    if (opp && Math.hypot(opp.x, opp.y - TEE) < 1.3) plan = solve(opp.x, opp.y, spin, true);
    else if (guard) plan = solve(rand(-0.4, 0.4), TEE - 3.2, spin);
    else plan = solve(rand(-0.25, 0.25), TEE + rand(-0.3, 0.2), spin);
    const g = () => (Math.random() + Math.random() + Math.random() - 1.5) * 0.8;
    const v = plan.v * (1 + g() * lv.s * 0.08), ang = plan.ang + g() * lv.a;
    release(Math.sin(ang) * v, Math.cos(ang) * v, spin);
  }

  // ── DISEGNO ─────────────────────────────────────
  function layout() {
    const RW = PP.W, RH = PP.H, rot = RW > RH;
    // in orizzontale la pista viene disegnata ruotata: si tira da sinistra verso destra
    const sideW = rot ? Math.min(250, RW * 0.26) : 0;
    const W = rot ? RH : RW, H = rot ? RW - sideW : RH;
    const top = rot ? 10 : 64, bottom = rot ? 10 : 74, baseY = H - bottom - (rot ? 50 : 40);
    const k = Math.min((W - 20) / SW, (baseY - top) / 10);
    geo = { W, H, RW, RH, rot, land: rot, sideW, top, bottom, k, cx: W / 2, baseY };
    geo.scx = rot ? sideW + (RW - sideW) / 2 : W / 2;
  }
  const toScr = p => (geo.rot ? { x: geo.RW - p.y, y: p.x } : p);
  // la telecamera mostra il punto camY a 60% dell'altezza
  function w2s(x, y) { return { x: geo.cx + x * geo.k, y: geo.baseY - (y - camOrigin()) * geo.k }; }
  function camOrigin() { const span = (geo.baseY - geo.top) / geo.k; return clamp(G ? G.camY - span * 0.55 : 0, -0.5, BACK + 1.2 - span); }
  function s2w(px, py) { return { x: (px - geo.cx) / geo.k, y: (geo.baseY - py) / geo.k + camOrigin() }; }

  function iceSprite(c, w, h) {
    // ghiaccio "granulato" visto dall'alto
    c.fillStyle = '#eef5fa'; c.fillRect(0, 0, w, h);
    const r = A.rng(11);
    for (let i = 0; i < w * h / 40; i++) { c.fillStyle = r() < 0.5 ? 'rgba(160,190,215,.18)' : 'rgba(255,255,255,.7)'; c.beginPath(); c.arc(r() * w, r() * h, 0.4 + r() * 1.1, 0, 7); c.fill(); }
    for (let i = 0; i < 18; i++) { c.strokeStyle = 'rgba(150,180,205,.12)'; c.lineWidth = 1; c.beginPath(); const y = r() * h; c.moveTo(0, y); c.bezierCurveTo(w * 0.3, y + r() * 20 - 10, w * 0.7, y + r() * 20 - 10, w, y + r() * 10 - 5); c.stroke(); }
  }
  function drawSheet(ctx) {
    const { W, H, k } = geo;
    ctx.fillStyle = '#0e1a26'; ctx.fillRect(0, 0, W, H);
    const pitch = SW + 0.35;
    const n = Math.ceil((W / k) / pitch / 2) + 1;
    for (let i = -n; i <= n; i++) oneSheet(ctx, i * pitch, i === 0);
    // riflessi delle luci del palazzetto
    for (let i = 0; i < 4; i++) { const p = w2s(0, i * 11 + 5); A.glow(ctx, p.x, p.y, SW * k * 0.6, '#ffffff', 0.1); }
  }
  function oneSheet(ctx, ox, main) {
    const { H, k } = geo;
    const l = w2s(ox - SW / 2, 0).x, rgt = w2s(ox + SW / 2, 0).x;
    if (rgt < -20 || l > geo.W + 20) return;
    // tavole divisorie
    ctx.fillStyle = A.pat(ctx, 'wood', { color: '#2b4a63', scale: 0.4 }); ctx.fillRect(l - 0.175 * k, 0, 0.175 * k, H); ctx.fillRect(rgt, 0, 0.175 * k, H);
    const tile = 256, o = camOrigin() * k;
    ctx.save(); ctx.beginPath(); ctx.rect(l, 0, rgt - l, H); ctx.clip();
    const spr = A.sprite('ice', tile, tile, iceSprite);
    for (let y = geo.baseY + (o % tile) - tile * Math.ceil(H / tile + 1); y < H + tile; y += tile) for (let x = l - ((ox * 37) % tile + tile) % tile; x < rgt; x += tile) ctx.drawImage(spr, x, y, tile, tile);
    // casa (a entrambe le estremità della pista)
    for (const ty of [TEE, -3.0]) {
      const t = w2s(ox, ty);
      for (const [r, col] of [[1.83, '#1f5fb8'], [1.22, '#f4f8fb'], [0.61, '#d8262e'], [0.15, '#f4f8fb']]) { ctx.globalAlpha = 0.85; ctx.fillStyle = col; ctx.beginPath(); ctx.arc(t.x, t.y, r * k, 0, 7); ctx.fill(); }
      ctx.globalAlpha = 1;
    }
    ctx.fillStyle = 'rgba(235,245,252,.18)'; ctx.fillRect(l, 0, rgt - l, H);
    const line = (y, col, wdt) => { const p = w2s(ox, y); ctx.fillStyle = col; ctx.fillRect(l, p.y - wdt * k / 2, rgt - l, Math.max(1.5, wdt * k)); };
    line(TEE, '#2a3a4a', 0.02); line(HOG, '#d8262e', 0.1); line(BACK, '#2a3a4a', 0.02); line(HOG - 21.9, '#d8262e', 0.1); line(-3.0, '#2a3a4a', 0.02);
    const a = w2s(ox, -5), b = w2s(ox, BACK + 2); ctx.fillStyle = 'rgba(40,58,74,.45)'; ctx.fillRect(a.x - 1, b.y, 2, a.y - b.y);
    // blocchi di partenza dietro la stele
    const hk = w2s(ox, -0.25); ctx.fillStyle = '#2a2d33'; ctx.beginPath(); ctx.roundRect(hk.x - 0.22 * k, hk.y - 0.07 * k, 0.16 * k, 0.14 * k, 2); ctx.roundRect(hk.x + 0.06 * k, hk.y - 0.07 * k, 0.16 * k, 0.14 * k, 2); ctx.fill();
    ctx.restore();
    if (!main) { ctx.fillStyle = 'rgba(14,26,38,.42)'; ctx.fillRect(l, 0, rgt - l, H); }
  }
  function stoneSprite(team) {
    return (c, w) => {
      const r = w / 2 * 0.92, cx = w / 2, cy = w / 2;
      // granito con sfumatura e puntini
      const g = c.createRadialGradient(cx - r * 0.3, cy - r * 0.35, r * 0.1, cx, cy, r);
      g.addColorStop(0, '#a8adb3'); g.addColorStop(0.7, '#7a8088'); g.addColorStop(1, '#3d4248');
      c.fillStyle = g; c.beginPath(); c.arc(cx, cy, r, 0, 7); c.fill();
      c.save(); c.beginPath(); c.arc(cx, cy, r, 0, 7); c.clip();
      const rr = A.rng(team ? 5 : 9);
      for (let i = 0; i < w * w / 6; i++) { const t = rr(); c.fillStyle = t < 0.4 ? 'rgba(30,30,34,.45)' : t < 0.75 ? 'rgba(230,230,235,.35)' : 'rgba(150,110,110,.3)'; const s = 0.6 + rr() * 1.4; c.fillRect(rr() * w, rr() * w, s, s); }
      c.restore();
      // banda smussata
      c.strokeStyle = 'rgba(255,255,255,.25)'; c.lineWidth = r * 0.07; c.beginPath(); c.arc(cx, cy, r * 0.93, Math.PI * 1.05, Math.PI * 1.75); c.stroke();
      // coperchio colorato
      const col = TEAM[team].col, cr = r * 0.58;
      const cg = c.createRadialGradient(cx - cr * 0.3, cy - cr * 0.4, cr * 0.1, cx, cy, cr); cg.addColorStop(0, A.shade(col, 0.4)); cg.addColorStop(0.6, col); cg.addColorStop(1, A.shade(col, -0.35));
      c.fillStyle = cg; c.beginPath(); c.arc(cx, cy, cr, 0, 7); c.fill();
    };
  }
  function drawStone(ctx, s, alpha = 1) {
    const p = w2s(s.x, s.y), r = SR * geo.k, S = Math.max(8, Math.round(r * 2.2));
    ctx.globalAlpha = alpha;
    A.shadow(ctx, p.x + r * 0.15, p.y + r * 0.25, r * 1.08, r * 0.9, 0.35);
    ctx.drawImage(A.sprite('stone' + s.team, S, S, stoneSprite(s.team)), p.x - S / 2, p.y - S / 2, S, S);
    // maniglia che ruota con la stele
    ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(s.rot || 0);
    const col = TEAM[s.team].col;
    ctx.fillStyle = A.shade(col, -0.45); ctx.beginPath(); ctx.roundRect(-r * 0.12, -r * 0.55, r * 0.24, r * 0.75, r * 0.1); ctx.fill();
    const hg = ctx.createLinearGradient(-r * 0.1, 0, r * 0.1, 0); hg.addColorStop(0, A.shade(col, 0.35)); hg.addColorStop(1, A.shade(col, -0.25));
    ctx.fillStyle = hg; ctx.beginPath(); ctx.roundRect(-r * 0.09, -r * 0.62, r * 0.18, r * 0.78, r * 0.08); ctx.fill();
    ctx.restore(); ctx.globalAlpha = 1;
  }
  function drawBrooms(ctx, s) {
    const p = w2s(s.x, s.y), r = SR * geo.k, t = PP.time * 14;
    for (const side of [-1, 1]) {
      const bx = p.x + side * r * 0.4 + Math.sin(t + side * 1.3) * r * 0.9, by = p.y - r * (2.1 + (side + 1) * 0.6);
      ctx.save(); ctx.translate(bx, by); ctx.rotate(side * 0.25 + Math.sin(t + side) * 0.2);
      ctx.fillStyle = 'rgba(0,0,0,.18)'; ctx.fillRect(-r * 0.7 + 3, -r * 0.18 + 4, r * 1.4, r * 0.36);
      ctx.fillStyle = '#1b2a6b'; ctx.beginPath(); ctx.roundRect(-r * 0.7, -r * 0.18, r * 1.4, r * 0.36, r * 0.1); ctx.fill();
      ctx.fillStyle = '#c9ced6'; ctx.fillRect(-r * 0.06, r * 0.1, r * 0.12, r * 2.6);
      ctx.restore();
      if (Math.random() < 0.3) { const q = toScr({ x: bx, y: by }); PP.burst(q.x, q.y, '#ffffff', 1, 40, 2, 0.3, 0); }
    }
  }
  function drawHud(ctx) {
    const W = geo.RW, land = geo.rot;
    // tabellone stile palazzetto
    const x = land ? 14 : 10, y = land ? 14 : 8, w = land ? geo.sideW - 28 : W - 120, h = land ? 120 : 48;
    A.panel(ctx, x, y, w, h, 10, '#121820', { depth: 3 });
    if (land) {
      PP.text(`END ${Math.min(G.end, 99)} / ${G.ends}`, x + w / 2, y + 18, 12, 'rgba(255,255,255,.6)', 'center', 800);
      TEAM.forEach((t, i) => {
        const yy = y + 46 + i * 34;
        ctx.fillStyle = t.col; ctx.beginPath(); ctx.arc(x + 20, yy, 7, 0, 7); ctx.fill();
        PP.text(t.name, x + 34, yy, 15, '#fff', 'left', 800);
        if (G.hammer === i) PP.text('🔨', x + 84, yy, 12, '#fff', 'left', 400);
        PP.text(`${G.score[i]}`, x + w - 16, yy, 22, '#ffd23f', 'right', 900);
        for (let s = 0; s < STONES - G.thrown[i]; s++) { ctx.fillStyle = A.alpha(t.col, 0.8); ctx.beginPath(); ctx.arc(x + 112 + s * 14, yy, 5, 0, 7); ctx.fill(); }
      });
    } else {
      PP.text(`End ${G.end}/${G.ends}`, x + 12, y + h / 2, 12, 'rgba(255,255,255,.6)', 'left', 800);
      TEAM.forEach((t, i) => {
        const xx = x + w * (0.42 + i * 0.32);
        ctx.fillStyle = t.col; ctx.beginPath(); ctx.arc(xx - 26, y + h / 2, 6, 0, 7); ctx.fill();
        PP.text(`${t.name} ${G.score[i]}`, xx, y + h / 2 - 6, 14, '#fff', 'center', 850);
        for (let s = 0; s < STONES - G.thrown[i]; s++) { ctx.fillStyle = A.alpha(t.col, 0.85); ctx.beginPath(); ctx.arc(xx - 15 + s * 10, y + h / 2 + 12, 3.5, 0, 7); ctx.fill(); }
      });
    }
    if (land) { const R = Math.max(30, Math.min(w * 0.42, (geo.RH - y - h - 130) / 2)); miniHouse(ctx, x + w / 2, y + h + 20 + R, R); }
    else if (G.phase === 'aim' || G.camY < TEE - 8) miniHouse(ctx, W - 62, y + h + 70, 46);
  }
  function miniHouse(ctx, cx, cy, R) {
    A.panel(ctx, cx - R - 10, cy - R - 10, R * 2 + 20, R * 2 + 20, 10, '#121820', { depth: 3 });
    const k = R / (HOUSE + 0.5);
    for (const [r, col] of [[1.83, '#1f5fb8'], [1.22, '#f4f8fb'], [0.61, '#d8262e'], [0.15, '#f4f8fb']]) { ctx.fillStyle = col; ctx.beginPath(); ctx.arc(cx, cy, r * k, 0, 7); ctx.fill(); }
    for (const s of G.stones) if (s.live && Math.abs(s.y - TEE) < HOUSE + 0.5 && Math.abs(s.x) < HOUSE + 0.5) { A.ball(ctx, cx + s.x * k, cy - (s.y - TEE) * k, SR * k * 1.1, TEAM[s.team].col, { light: 0.4 }); }
    PP.text('HOUSE', cx, cy + R + 22, 10, 'rgba(255,255,255,.5)', 'center', 800);
  }
  let spinBtns = [];
  function draw(ctx, W, H) {
    if (!G) prep();
    layout();
    ctx.fillStyle = '#0e1a26'; ctx.fillRect(0, 0, W, H);
    ctx.save();
    if (geo.rot) { ctx.translate(W, 0); ctx.rotate(Math.PI / 2); }
    drawSheet(ctx);
    const counted = G.counted || [];
    for (const s of G.stones) if (s.live) {
      drawStone(ctx, s);
      if (counted.includes(s)) { const p = w2s(s.x, s.y); ctx.strokeStyle = '#ffd23f'; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(p.x, p.y, SR * geo.k * 1.35 + Math.sin(PP.time * 6) * 2, 0, 7); ctx.stroke(); }
    }
    if (G.moving && G.sweep && G.moving.live) drawBrooms(ctx, G.moving);
    const myAim = G.phase === 'aim' && !G.over && G.cur === 0 && !auto;
    let label = null;
    if (G.phase === 'aim' && !G.over) {
      drawStone(ctx, { x: 0, y: 0.4, team: G.cur, rot: 0 });
      if (G.aim) {
        const p = w2s(0, 0.4), v = G.aim.v, ang = G.aim.ang, len = v * geo.k * 1.6;
        ctx.strokeStyle = 'rgba(30,60,90,.55)'; ctx.lineWidth = 3; ctx.setLineDash([8, 8]);
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x + Math.sin(ang) * len * 2.5, p.y - Math.cos(ang) * len * 2.5); ctx.stroke(); ctx.setLineDash([]);
        const stop = 0.4 + v * v / (2 * MU), wt = stop < HOG ? 'Too light' : stop < TEE - HOUSE ? 'Guard' : stop < BACK ? 'Draw' : stop < BACK + 8 ? 'Hit' : 'Takeout';
        label = { t: `${wt} weight`, p: toScr(w2s(geo.rot ? -0.55 : 0.45, geo.rot ? 0.4 : 0.4)) };
      }
    }
    ctx.restore();
    if (label) PP.text(label.t, label.p.x, label.p.y, 14, '#14324f', geo.rot ? 'center' : 'left', 900);
    PP.drawFx();
    drawHud(ctx);
    spinBtns = [];
    const cx = geo.scx;
    if (myAim) {
      const bw = geo.rot ? (geo.sideW - 40) / 2 : Math.min(130, W / 3), by = H - 56;
      const bx0 = geo.rot ? 14 : cx - bw - 6, bx1 = geo.rot ? 26 + bw : cx + 6;
      spinBtns.push(Object.assign(A.button(ctx, bx0, by, bw, 42, '↺ In-turn', { primary: true, color: G.spin === -1 ? '#2b7be0' : '#6b7c8e' }), { v: -1 }));
      spinBtns.push(Object.assign(A.button(ctx, bx1, by, bw, 42, 'Out-turn ↻', { primary: true, color: G.spin === 1 ? '#2b7be0' : '#6b7c8e' }), { v: 1 }));
      if (!G.aim && G.thrown[0] === 0 && G.end === 1) PP.text('Pull back from the stone to aim and set the weight, then release', cx, geo.rot ? H - 20 : by - 18, 12, '#14324f', 'center', 800);
    }
    if (G.phase === 'roll' && G.moving && G.moving.team === 0 && !G.sweep && G.moving.y < TEE) PP.text('Hold to sweep: the stone goes further and curls less', cx, H - 30, 13, '#14324f', 'center', 850);
    if (G.msgT > 0) { ctx.globalAlpha = clamp(G.msgT * 2, 0, 1); A.panel(ctx, cx - 150, H * 0.42 - 26, 300, 52, 14, '#121820', { depth: 3 }); PP.text(G.msg, cx, H * 0.42, 20, G.msgCol, 'center', 850); ctx.globalAlpha = 1; }
  }

  // ── INPUT ───────────────────────────────────────
  let drag = null;
  function pointerDown(p) {
    if (!G || G.over) return;
    if (G.phase === 'roll') { if (G.moving && G.moving.team === 0 && !auto) G.sweep = true; return; }
    if (G.phase !== 'aim' || G.cur !== 0 || auto) return;
    for (const b of spinBtns) if (A.hit(p, b)) { G.spin = b.v; sfx.click(); return; }
    drag = { x: p.x, y: p.y };
  }
  function pointerMove(p) {
    if (!drag) return;
    let dx = p.x - drag.x, dy = p.y - drag.y;
    if (geo.rot) [dx, dy] = [dy, -dx];
    const d = Math.hypot(dx, dy);
    if (dy < 10 || d < 20) { G.aim = null; return; }
    const v = clamp(2.2 + (d - 20) / (Math.min(geo.RW, geo.RH) * 0.5) * 1.8, 2.2, 4.0), ang = clamp(Math.atan2(-dx, dy), -0.09, 0.09);
    G.aim = { v, ang };
  }
  function pointerUp() {
    if (G && G.sweep) { G.sweep = false; return; }
    if (!drag) return; drag = null;
    if (G.aim && G.phase === 'aim' && G.cur === 0) { const { v, ang } = G.aim; G.aim = null; release(Math.sin(ang) * v, Math.cos(ang) * v, G.spin); }
  }
  function keyDown(code) {
    if (!G || G.over) return;
    if (G.phase === 'roll' && code === 'Space' && G.moving && G.moving.team === 0) { G.sweep = true; return; }
    if (G.phase !== 'aim' || G.cur !== 0 || auto) return;
    if (!G.aim) G.aim = { v: 2.66, ang: 0 };
    if (code === 'ArrowLeft') G.aim.ang = clamp(G.aim.ang - 0.004, -0.09, 0.09);
    if (code === 'ArrowRight') G.aim.ang = clamp(G.aim.ang + 0.004, -0.09, 0.09);
    if (code === 'ArrowUp') G.aim.v = clamp(G.aim.v + 0.03, 2.2, 4);
    if (code === 'ArrowDown') G.aim.v = clamp(G.aim.v - 0.03, 2.2, 4);
    if (code === 'KeyQ') G.spin = -1; if (code === 'KeyE') G.spin = 1;
    if (code === 'Enter') { const { v, ang } = G.aim; G.aim = null; release(Math.sin(ang) * v, Math.cos(ang) * v, G.spin); }
  }
  function keyUp(code) { if (code === 'Space' && G) G.sweep = false; }

  function demo(n) {
    start(); frozen = true;
    const st = (team, x, y) => ({ x, y, vx: 0, vy: 0, team, rot: rand(-0.5, 0.5), live: true });
    if (n === 1) {
      G.end = 3; G.score = [2, 1]; G.endScores = [[2, 0], [0, 1]]; G.thrown = [2, 3]; G.cur = 0; G.hammer = 0;
      G.stones = [st(1, 0.25, TEE + 0.3), st(1, -0.6, TEE - 2.9), st(0, 0.9, TEE + 1.1), st(1, -0.4, TEE - 0.7), st(0, 0.1, TEE + 1.5)];
      G.camY = 0; G.aim = { v: 2.68, ang: 0.02 }; G.spin = 1;
    } else if (n === 2) {
      G.end = 2; G.score = [0, 1]; G.thrown = [3, 3]; G.cur = 0;
      G.stones = [st(1, -0.2, TEE + 0.1), st(0, 0.7, TEE - 1.0), st(1, 0.3, TEE - 3.4)];
      const m = { x: -0.35, y: TEE - 6, vx: 0.05, vy: 1.0, spin: 1, team: 0, rot: 1, live: true, thrown: true };
      G.stones.push(m); G.moving = m; G.phase = 'roll'; G.sweep = true; G.camY = TEE - 3.5;
    } else if (n === 3) {
      G.end = 4; G.ends = 6; G.score = [3, 2]; G.endScores = [[2, 0], [0, 1], [1, 0]]; G.thrown = [4, 4];
      G.stones = [st(0, 0.05, TEE - 0.15), st(0, -0.4, TEE + 0.45), st(1, 0.6, TEE + 0.6), st(0, 0.9, TEE - 1.1), st(1, -1.4, TEE + 0.4), st(1, 0.2, TEE - 3)];
      G.counted = counting().list; G.phase = 'end'; G.waitT = 99; G.camY = TEE; say('You score 2', '#ff8a8a', 99);
    }
  }

  function icon(c, S) {
    const saved = geo;
    c.fillStyle = '#eef5fa'; c.fillRect(0, 0, S, S);
    for (const [r, col] of [[0.48, '#1f5fb8'], [0.32, '#f4f8fb'], [0.16, '#d8262e'], [0.05, '#f4f8fb']]) { c.fillStyle = col; c.beginPath(); c.arc(S / 2, S / 2, r * S, 0, 7); c.fill(); }
    const s = Math.round(S * 0.46);
    A.shadow(c, S * 0.56, S * 0.6, s * 0.5, s * 0.42, 0.4);
    c.drawImage(A.sprite('stone0', s, s, stoneSprite(0)), S * 0.52 - s / 2, S * 0.52 - s / 2, s, s);
    const col = TEAM[0].col; c.fillStyle = A.shade(col, 0.1); c.beginPath(); c.roundRect(S * 0.52 - s * 0.05, S * 0.52 - s * 0.28, s * 0.1, s * 0.36, s * 0.04); c.fill();
    geo = saved;
  }

  PP.run({
    id: GAME_ID,
    title: 'Curling',
    intro: 'Slide granite stones down the ice and finish closer to the button than the CPU.\nPull back to aim, pick the turn, and hold to sweep while the stone travels.',
    stats: () => [{ label: 'Wins', value: store.get('wins', 0), hi: true }, { label: 'Matches', value: store.get('played', 0) }],
    choices: () => [
      { label: 'Match', style: 'cards', value: endsIdx, onChange: i => { endsIdx = i; PP.showMain(); },
        options: [{ label: '4 ends', desc: 'A quick match' }, { label: '6 ends', desc: 'The classic club game' }, { label: '8 ends', desc: 'A full championship match' }] },
      { label: 'Opponent', options: LEVELS.map(l => l.label), value: level, onChange: i => { level = i; PP.showMain(); }, descs: ['Learning the weight', 'Reliable draws and hits', 'Almost never misses'] },
    ],
    playLabel: 'Throw',
    pauseText: () => `End ${G.end} · ${G.score[0]}–${G.score[1]}`,
    init() { endsIdx = store.get('ends', 0); level = store.get('level', 1); },
    start() { auto = false; frozen = false; store.set('ends', endsIdx); store.set('level', level); start(); },
    update, draw, pointerDown, pointerMove, pointerUp, keyDown, keyUp, demo, icon,
  });
})();
