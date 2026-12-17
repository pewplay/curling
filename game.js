/* ================================================================
   CURLING — PewPlay original
   Slide granite stones down pebbled ice, curl them around guards and
   sweep to the button. Four stones each per end; only the team with
   the stone closest to the button scores. Play vs Computer (Club /
   National / Olympic), 2 players on one device, or Online.

   Turn-based multiplayer: no pewplay-net.js / latency rule 4a and no
   lag-test, because nothing is shared in real time. A throw is an
   intent { v, ang, spin, sweep } where sweep is the list of fixed
   physics steps (120/s) during which the thrower held to sweep, so
   the host re-simulates the guest's throw exactly and broadcasts the
   authoritative state; the rival watches a replay of the same throw.
   Every relay payload carries k: tipo.
   Ice-club look, zero bars: mode panel top-left, big DOM scoreboard
   top-centre (red/yellow bars, stones left, hammer star), red
   fullscreen top-right also in the menu, mini ping bottom-left
   online only (room.netStats, relay shown honestly), mini house
   under the corner buttons on wide screens.
   Graphics and sounds are all drawn/synthesised in code.
   ================================================================ */
(function () {
  'use strict';
  var GAME_ID = 'curling';
  var canvas = document.getElementById('game');
  var ctx = canvas.getContext('2d');
  var startEl = document.getElementById('start');
  var overlayEl = document.getElementById('overlay');
  var cornerEl = document.getElementById('corner');
  var hudModeEl = document.getElementById('hud-mode');
  var scoreboardEl = document.getElementById('scoreboard');
  var pingEl = document.getElementById('ping');
  var pingMsEl = document.getElementById('ping-ms');
  var pauseBtn = document.getElementById('btn-pause');
  var fsBtn = document.getElementById('btn-fullscreen');
  var turnbarEl = document.getElementById('turnbar');
  var recordEl = document.getElementById('record');
  var srEl = document.getElementById('sr-status');
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* measures in metres, as in the original PewPlay game */
  var SW = 4.75, TEE = 34.0, HOG = 27.6, BACK = TEE + 1.83, SR = 0.145, HOUSE = 1.83;
  var MU = 0.105, CURL = 0.002, TS = 3.0;          /* TS: display time scale */
  var ENDS_OPT = [4, 6, 8], STONES = 4;
  var LEVELS = [
    { label: 'Club', s: 0.35, a: 0.018 },
    { label: 'National', s: 0.18, a: 0.009 },
    { label: 'Olympic', s: 0.08, a: 0.004 }
  ];
  var TEAM = [{ col: '#d8262e', mark: '●' }, { col: '#f2c21b', mark: '■' }];
  var STEP = 1 / 120, MAX_STEPS = 120 * 45;

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function rand(a, b) { return a + Math.random() * (b - a); }
  function isDark() { return document.documentElement.getAttribute('data-theme') === 'dark'; }
  function announce(t) { srEl.textContent = t; }

  /* old keys kept: curling:ends/level/played/wins/bestMargin/muted */
  function store(k, v) {
    try {
      if (v === undefined) {
        var s = localStorage.getItem(GAME_ID + ':' + k);
        return s === null ? null : JSON.parse(s);
      }
      localStorage.setItem(GAME_ID + ':' + k, JSON.stringify(v));
    } catch (e) { /* storage full or blocked */ }
    return null;
  }

  /* ---------- sound, synthesised ---------- */
  var audio = null, muted = store('muted') === true;
  function ac() {
    if (!audio) audio = new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
    return audio;
  }
  function beep(freq, dur, type, vol, slideTo) {
    if (muted) return;
    try {
      var a = ac(), o = a.createOscillator(), g = a.createGain(), t = a.currentTime;
      o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t);
      if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
      g.gain.setValueAtTime(vol || 0.08, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(a.destination); o.start(t); o.stop(t + dur + 0.02);
    } catch (e) { /* no audio */ }
  }
  function noise(dur, vol, freq) {
    if (muted) return;
    try {
      var a = ac(), n = Math.max(1, (a.sampleRate * dur) | 0);
      var buf = a.createBuffer(1, n, a.sampleRate), d = buf.getChannelData(0);
      for (var i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
      var src = a.createBufferSource(); src.buffer = buf;
      var f = a.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq || 800; f.Q.value = 0.8;
      var g = a.createGain(); g.gain.value = vol || 0.1;
      src.connect(f); f.connect(g); g.connect(a.destination); src.start();
    } catch (e) { /* no audio */ }
  }
  var sClick = function () { beep(520, 0.06, 'triangle', 0.06); };
  var sRelease = function () { noise(0.5, 0.035, 260); };
  var sClack = function (rv) { beep(320 + rand(-30, 30), 0.08, 'triangle', clamp(rv * 0.12, 0.03, 0.22)); noise(0.06, clamp(rv * 0.08, 0.02, 0.18), 900); };
  var sSweep = function () { noise(0.07, 0.018, 3000 + rand(0, 1500)); };
  var sScore = function () { [659, 784, 1047].forEach(function (f, i) { setTimeout(function () { beep(f, 0.18, 'triangle', 0.08); }, i * 100); }); };
  var sWin = function () { [523, 659, 784, 1047].forEach(function (f, i) { setTimeout(function () { beep(f, 0.22, 'triangle', 0.09); }, i * 110); }); };
  var sLose = function () { beep(330, 0.32, 'triangle', 0.09, 196); };

  /* ---------- match state ---------- */
  var mode = 'cpu';            /* cpu | duo | online */
  var playing = false, paused = false, panelOpen = false, panelKind = '';
  var endsIdx = clamp(store('ends') === null ? 0 : store('ends'), 0, 2);
  var level = clamp(store('level') === null ? 1 : store('level'), 0, 2);
  var G = null;
  var room = null, mySlot = 0;
  var stateSeq = 0, appliedSeq = 0, replayedKey = '', pendingSnap = null;
  var againMe = false, againPeer = false, counted = false;
  var lastPeerSeen = 0, lastPeerBeat = 0, beatTimer = 0, waitingShown = false, hiddenSince = 0;
  var timers = [];
  function after(sec, fn) { timers.push({ t: sec, fn: fn }); }

  function slotName(slot) {
    if (mode === 'cpu') return slot === 0 ? 'You' : 'CPU';
    if (mode === 'duo') return slot === 0 ? 'Player 1' : 'Player 2';
    return slot === mySlot ? 'You' : 'Rival';
  }
  function isCpuTurn() { return mode === 'cpu' && G && G.cur === 1; }
  function isMyTurn() {
    if (!G) return false;
    if (mode === 'online') return G.cur === mySlot;
    if (mode === 'cpu') return G.cur === 0;
    return true;               /* duo: whoever is at the hack */
  }
  function newMatch(ends, hammer) {
    G = {
      end: 1, ends: ends, score: [0, 0], endScores: [], hammer: hammer, firstHammer: hammer,
      thrown: [0, 0], cur: 1 - hammer, stones: [], phase: 'aim', spin: 1, aim: null,
      roll: null, camY: 2.2, camTarget: 2.2, msg: '', msgT: 0, msgCol: '#14324f',
      cpuT: 1.2, waitT: 0, counted: null, over: false, winner: -1, holdView: 0, fx: []
    };
    counted = false;
    announceTurn();
  }
  function announceTurn() {
    if (!G || G.over) return;
    announce('End ' + G.end + ' of ' + G.ends + '. ' + slotName(0) + ' ' + G.score[0] +
      ', ' + slotName(1) + ' ' + G.score[1] + '. ' + slotName(G.cur) + ' to throw, stone ' +
      (G.thrown[G.cur] + 1) + ' of ' + STONES + (G.cur === G.hammer ? ', with the hammer.' : '.'));
  }
  function say(t, c, d) { G.msg = t; G.msgT = d || 1.6; G.msgCol = c || '#14324f'; }

  /* ---------- physics (original numbers, fixed step) ---------- */
  function cloneStones(list) {
    return list.map(function (s) {
      return { x: s.x, y: s.y, vx: s.vx || 0, vy: s.vy || 0, spin: s.spin || 0, team: s.team, rot: s.rot || 0, live: s.live !== false, thrown: !!s.thrown };
    });
  }
  /* one fixed step; moving = index of the thrown stone; returns impacts */
  function stepStones(stones, moving, sweeping, h) {
    var impacts = [];
    for (var i = 0; i < stones.length; i++) {
      var s = stones[i];
      if (!s.live) continue;
      var v = Math.hypot(s.vx, s.vy);
      if (v > 0) {
        var sw = sweeping && i === moving && s.y > 1 && s.y < BACK;
        var mu = MU * (sw ? 0.72 : 1), nv = Math.max(0, v - mu * h);
        var curl = (s.spin || 0) * CURL * (sw ? 0.55 : 1) / (0.35 + v) * (s.thrown ? 1 : 0.3);
        var ux = s.vx / v, uy = s.vy / v;
        s.vx = ux * nv + uy * curl * h * 6; s.vy = uy * nv;
        var nv2 = Math.hypot(s.vx, s.vy);
        if (nv2 > 0) { s.vx *= nv / nv2; s.vy *= nv / nv2; }
        if (nv < 0.01) { s.vx = 0; s.vy = 0; }
        s.x += s.vx * h; s.y += s.vy * h;
        s.rot += (s.spin || 0) * h * 0.8 * (v > 0.05 ? 1 : 0);
      }
      if (Math.abs(s.x) > SW / 2 - SR * 0.5 || s.y > BACK + SR) { s.live = false; s.out = true; }
    }
    for (var a = 0; a < stones.length; a++) for (var b = a + 1; b < stones.length; b++) {
      var p = stones[a], q = stones[b];
      if (!p.live || !q.live) continue;
      var dx = q.x - p.x, dy = q.y - p.y, d = Math.hypot(dx, dy);
      if (d >= 2 * SR || d === 0) continue;
      var nx = dx / d, ny = dy / d, ov = 2 * SR - d;
      p.x -= nx * ov / 2; p.y -= ny * ov / 2; q.x += nx * ov / 2; q.y += ny * ov / 2;
      var rv = (p.vx - q.vx) * nx + (p.vy - q.vy) * ny;
      if (rv <= 0) continue;
      var j = rv * (1 + 0.85) / 2;
      p.vx -= j * nx; p.vy -= j * ny; q.vx += j * nx; q.vy += j * ny;
      q.thrown = false; p.thrown = a === moving;
      impacts.push({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2, rv: rv });
    }
    return impacts;
  }
  function allStopped(stones) {
    return stones.every(function (s) { return !s.live || (s.vx === 0 && s.vy === 0); });
  }
  function inSweep(ranges, step) {
    for (var i = 0; i < ranges.length; i++) if (step >= ranges[i][0] && step < ranges[i][1]) return true;
    return false;
  }
  /* deterministic re-simulation of a whole throw from a stone layout */
  function simulateIntent(preStones, intent, team) {
    var stones = cloneStones(preStones);
    stones.push({
      x: 0, y: 0.4, vx: Math.sin(intent.ang) * intent.v, vy: Math.cos(intent.ang) * intent.v,
      spin: intent.spin, team: team, rot: 0, live: true, thrown: true
    });
    var moving = stones.length - 1, steps = 0;
    while (steps < MAX_STEPS && !allStopped(stones)) {
      stepStones(stones, moving, inSweep(intent.sweep || [], steps), STEP);
      steps++;
    }
    var m = stones[moving], hogged = false;
    if (m.live && m.y < HOG) { m.live = false; m.out = true; hogged = true; }
    return { stones: stones.filter(function (s) { return s.live; }), hogged: hogged, steps: steps };
  }
  function counting(stones) {
    var dist = function (s) { return Math.hypot(s.x, s.y - TEE); };
    var inHouse = stones.filter(function (s) { return dist(s) < HOUSE + SR; })
      .sort(function (a, b) { return dist(a) - dist(b); });
    if (!inHouse.length) return { team: -1, n: 0, list: [] };
    var t = inHouse[0].team;
    var oppBest = inHouse.filter(function (s) { return s.team !== t; })[0];
    var list = inHouse.filter(function (s) { return s.team === t && (!oppBest || dist(s) < dist(oppBest)); });
    return { team: t, n: list.length, list: list };
  }

  /* ---------- CPU (original: simulates its own throw and corrects) ---------- */
  function simulateFree(vx, vy, spin) {
    var s = { x: 0, y: 0.4, vx: vx, vy: vy };
    for (var t = 0; t < 4000; t++) {
      var v = Math.hypot(s.vx, s.vy); if (v < 0.01) break;
      var h = 1 / 60, nv = Math.max(0, v - MU * h), curl = spin * CURL / (0.35 + v);
      var ux = s.vx / v, uy = s.vy / v;
      s.vx = ux * nv + uy * curl * h * 6; s.vy = uy * nv;
      var n2 = Math.hypot(s.vx, s.vy); if (n2 > 0) { s.vx *= nv / n2; s.vy *= nv / n2; }
      s.x += s.vx * h; s.y += s.vy * h;
    }
    return s;
  }
  function simTo(v, ang, spin, ty) {
    var s = { x: 0, y: 0.4, vx: Math.sin(ang) * v, vy: Math.cos(ang) * v };
    for (var t = 0; t < 4000 && s.y < ty; t++) {
      var vv = Math.hypot(s.vx, s.vy), h = 1 / 60, nv = Math.max(0, vv - MU * h);
      var curl = spin * CURL / (0.35 + vv), ux = s.vx / vv, uy = s.vy / vv;
      s.vx = ux * nv + uy * curl * h * 6; s.vy = uy * nv;
      var n2 = Math.hypot(s.vx, s.vy); s.vx *= nv / n2; s.vy *= nv / n2;
      s.x += s.vx * h; s.y += s.vy * h;
    }
    return s;
  }
  function solve(tx, ty, spin, fast) {
    var v = fast ? 3.6 : Math.sqrt(2 * MU * (ty - 0.4));
    var ang = 0;
    for (var it = 0; it < 8; it++) {
      var lo = -0.12, hi = 0.12;
      for (var k = 0; k < 18; k++) {
        var m = (lo + hi) / 2;
        var r = fast ? simTo(v, m, spin, ty) : simulateFree(Math.sin(m) * v, Math.cos(m) * v, spin);
        if (r.x < tx) lo = m; else hi = m;
      }
      ang = (lo + hi) / 2;
      if (fast) break;
      var rr = simulateFree(Math.sin(ang) * v, Math.cos(ang) * v, spin);
      v *= Math.sqrt(Math.max(0.5, (ty - 0.4) / Math.max(1, rr.y - 0.4)));
    }
    return { ang: ang, v: v };
  }
  function cpuPlan() {
    var me = 1, c = counting(G.stones), lv = LEVELS[level];
    var spin = Math.random() < 0.5 ? 1 : -1, plan;
    var opp = c.team !== -1 && c.team !== me ? c.list[0] : null;
    var guard = G.thrown[me] === 0 && G.cur !== G.hammer && Math.random() < 0.5;
    if (opp && Math.hypot(opp.x, opp.y - TEE) < 1.3) plan = solve(opp.x, opp.y, spin, true);
    else if (guard) plan = solve(rand(-0.4, 0.4), TEE - 3.2, spin, false);
    else plan = solve(rand(-0.25, 0.25), TEE + rand(-0.3, 0.2), spin, false);
    var g = function () { return (Math.random() + Math.random() + Math.random() - 1.5) * 0.8; };
    return { v: plan.v * (1 + g() * lv.s * 0.08), ang: plan.ang + g() * lv.a, spin: spin, sweep: [] };
  }

  /* ---------- throw flow ---------- */
  function syncTurnbar() {
    var show = playing && G && G.phase === 'aim' && isMyTurn() && !panelOpen;
    turnbarEl.classList.toggle('hidden', !show);
    document.getElementById('btn-in').setAttribute('aria-pressed', String(G && G.spin === -1));
    document.getElementById('btn-out').setAttribute('aria-pressed', String(G && G.spin === 1));
  }
  /* start animating a throw on this screen (live or replay) */
  function beginRoll(intent, slot, replay) {
    var pre = cloneStones(G.stones);
    G.stones = cloneStones(G.stones);
    G.stones.push({
      x: 0, y: 0.4, vx: Math.sin(intent.ang) * intent.v, vy: Math.cos(intent.ang) * intent.v,
      spin: intent.spin, team: slot, rot: 0, live: true, thrown: true
    });
    G.roll = {
      intent: { v: intent.v, ang: intent.ang, spin: intent.spin, sweep: (intent.sweep || []).map(function (r) { return [r[0], r[1]]; }) },
      slot: slot, replay: !!replay, step: 0, acc: 0, sweepingNow: false, pre: pre
    };
    G.phase = replay ? 'replay' : 'roll';
    G.aim = null;
    sRelease();
    syncTurnbar();
  }
  function throwLive(intent) {
    /* a throw made on this screen: cpu, duo, my online stone */
    G.thrown[G.cur]++;
    beginRoll(intent, G.cur, false);
  }
  function finishRoll() {
    var roll = G.roll;
    G.roll = null;
    var m = G.stones[G.stones.length - 1], hogged = false;
    if (m && m.live && m.y < HOG) { m.live = false; m.out = true; hogged = true; }
    G.stones = G.stones.filter(function (s) { return s.live; });
    if (hogged) say('Hogged! Stone removed', '#c22a20');
    if (roll.replay) { afterReplay(); return; }
    if (mode === 'online' && !room.isHost) {
      /* guest: host re-simulates and broadcasts the authoritative state */
      G.phase = 'waitpeer';
      G.camTarget = TEE;
      sendToHost({ k: 'throw', end: G.end, thrown: G.thrown.slice(), intent: roll.intent });
      announce('Stone thrown. Waiting for your rival.');
      syncTurnbar();
      return;
    }
    applyThrowResult(roll.slot);
    if (mode === 'online' && room.isHost) {
      broadcast({ slot: roll.slot, key: throwKey(roll.slot), intent: roll.intent, pre: roll.pre });
    }
  }
  function throwKey(slot) { return G.end + '-' + (G.thrown[0] + G.thrown[1]) + '-' + slot; }
  /* authoritative advance after a throw has been applied to G.stones;
     G.thrown already counts it. Sets phase aim / end / over. */
  function applyThrowResult(slot) {
    if (G.thrown[0] + G.thrown[1] >= STONES * 2) { scoreEnd(); return; }
    G.cur = 1 - slot;
    G.phase = (mode === 'online' && G.cur !== mySlot) ? 'waitpeer' : 'aim';
    G.cpuT = 1.2;
    G.camTarget = TEE; G.holdView = 1.1;
    announceTurn();
    syncTurnbar();
  }
  function scoreEnd() {
    var c = counting(G.stones);
    G.endScores.push(c.team === -1 ? [0, 0] : c.team === 0 ? [c.n, 0] : [0, c.n]);
    if (c.team >= 0) {
      G.score[c.team] += c.n;
      G.hammer = 1 - c.team;
      say(slotName(c.team) + ' score' + (slotName(c.team) === 'You' ? '' : 's') + ' ' + c.n,
        c.team === 0 ? '#c22a20' : '#9a7200', 2.4);
      if (mode === 'duo' || c.team === (mode === 'online' ? mySlot : 0)) sScore(); else sLose();
    } else say('Blank end', '#1f5fb8', 2.4);
    G.counted = c.list;
    G.phase = 'end'; G.endPhase = true; G.waitT = 2.6; G.camTarget = TEE;
    announce('End ' + G.end + ' complete. ' + (c.team < 0 ? 'Blank end.' :
      slotName(c.team) + ' score ' + c.n + '.') + ' Match score ' + G.score[0] + ' to ' + G.score[1] + '.');
    syncTurnbar();
  }
  function nextEnd() {
    G.counted = null;
    if (G.end >= G.ends && G.score[0] !== G.score[1]) {
      finishMatch();
      if (mode === 'online' && room && room.isHost) broadcast(null);
      return;
    }
    G.end++;
    G.stones = []; G.thrown = [0, 0]; G.cur = 1 - G.hammer;
    G.phase = (mode === 'online' && G.cur !== mySlot) ? 'waitpeer' : 'aim';
    G.cpuT = 1.2; G.camTarget = aimCam();
    say(G.end > G.ends ? 'Extra end!' : 'End ' + G.end, '#14324f', 1.2);
    announceTurn();
    syncTurnbar();
    if (mode === 'online' && room && room.isHost) broadcast(null);
  }
  function finishMatch() {
    G.over = true; G.phase = 'over';
    G.winner = G.score[0] > G.score[1] ? 0 : 1;
    if (mode === 'cpu' && !counted) {
      counted = true;
      if (G.winner === 0) {
        store('wins', (store('wins') || 0) + 1);
        var margin = G.score[0] - G.score[1], best = store('bestMargin');
        if (best === null || margin > best) store('bestMargin', margin);
      }
    }
    var youWon = mode === 'duo' ? null : G.winner === (mode === 'online' ? mySlot : 0);
    if (youWon === null || youWon) sWin(); else sLose();
    gameOverPanel();
    syncTurnbar();
  }
  function gameOverPanel() {
    var title = slotName(G.winner) + ' ' + TEAM[G.winner].mark + ' win' + (slotName(G.winner) === 'You' ? '' : 's') + ' the match!';
    var ends = G.endScores.map(function (e, i) { return 'End ' + (i + 1) + ': ' + e[0] + '–' + e[1]; }).join(' · ');
    var text = slotName(0) + ' ' + G.score[0] + ' — ' + G.score[1] + ' ' + slotName(1) + '. ' + ends + '.';
    if (mode === 'online') {
      showPanel('Match over', title, text, 'Rematch', requestRematch, 'Leave match', openMenu, 'over');
    } else {
      showPanel('Match over', title, text, 'Rematch', function () {
        hidePanel();
        store('played', (store('played') || 0) + 1);
        newMatch(G.ends, 1 - G.firstHammer);   /* first hammer swaps */
        syncTurnbar();
      }, 'Main menu', openMenu, 'over');
    }
    announce(title + ' ' + text);
  }
  function stepRoll(dt) {
    var roll = G.roll;
    if (!roll) return;
    roll.acc += dt * TS;
    var moving = G.stones.length - 1;
    while (roll.acc >= STEP && roll.step < MAX_STEPS) {
      roll.acc -= STEP;
      var sweeping;
      if (roll.replay || isCpuTurn()) sweeping = inSweep(roll.intent.sweep, roll.step);
      else {
        sweeping = roll.sweepingNow;
        if (sweeping) {
          var ranges = roll.intent.sweep, last = ranges[ranges.length - 1];
          if (last && last[1] === roll.step) last[1] = roll.step + 1;
          else if (ranges.length < 60) ranges.push([roll.step, roll.step + 1]);
        }
      }
      var impacts = stepStones(G.stones, moving, sweeping, STEP);
      for (var i = 0; i < impacts.length; i++) {
        sClack(impacts[i].rv);
        if (!reduced) G.fx.push({ x: impacts[i].x, y: impacts[i].y, t: 0 });
      }
      if (sweeping && roll.step % 9 === 0) sSweep();
      roll.step++;
      if (allStopped(G.stones)) break;
    }
    var m = G.stones[moving];
    G.camTarget = m && m.live ? clamp(m.y + 1.5, aimCam(), TEE + 0.6) : TEE;
    if (allStopped(G.stones) || roll.step >= MAX_STEPS) finishRoll();
  }
  function skipReplay() {
    if (!G || G.phase !== 'replay' || !G.roll) return;
    var res = simulateIntent(G.roll.pre, G.roll.intent, G.roll.slot);
    G.stones = res.stones;
    G.roll = null;
    afterReplay();
  }
  function afterReplay() {
    /* authoritative fields were already applied; restore their stones/phase */
    if (G.authStones) { G.stones = G.authStones; G.authStones = null; }
    if (pendingSnap) {
      var snap = pendingSnap; pendingSnap = null;
      applySnapshot(snap, true);
      return;
    }
    if (G.over) { G.phase = 'over'; gameOverPanel(); }
    else if (G.endPhase) { G.phase = 'end'; G.waitT = Math.max(G.waitT, 1.6); }
    else {
      G.phase = (mode === 'online' && G.cur !== mySlot) ? 'waitpeer' : 'aim';
      G.cpuT = 1.2;
      announceTurn();
    }
    G.camTarget = G.phase === 'aim' ? 3.2 : TEE;
    syncTurnbar();
  }

  /* ---------- online: host arbitrates, turn-based ---------- */
  function sendToHost(msg) {
    if (!room.sendDirect(msg, { reliable: true })) room.send(msg.k, msg);
  }
  function snapshot(lastThrow) {
    return {
      seq: ++stateSeq, ends: G.ends, end: G.end, score: G.score.slice(),
      endScores: G.endScores, hammer: G.hammer, firstHammer: G.firstHammer,
      thrown: G.thrown.slice(), cur: G.cur,
      stones: G.stones.map(function (s) { return { x: s.x, y: s.y, team: s.team, rot: s.rot }; }),
      endPhase: G.phase === 'end', over: G.over, winner: G.winner,
      counted: G.counted ? G.counted.map(function (s) { return G.stones.indexOf(s); }) : null,
      lastThrow: lastThrow || null
    };
  }
  function broadcast(lastThrow) { if (room) room.replaceState(snapshot(lastThrow)); }
  /* Firebase RTDB deletes null and empty arrays/objects and stores arrays
     as numeric-keyed objects: everything received in relay is normalized
     on receipt (absent -> [], indices preserved). */
  function asArray(v) {
    if (Array.isArray(v)) return v;
    if (v && typeof v === 'object') {
      var out = [];
      Object.keys(v).forEach(function (k) { if (/^\d+$/.test(k)) out[+k] = v[k]; });
      return out;
    }
    return [];
  }
  function asPair(v) {
    var a = asArray(v);
    return [isFinite(a[0]) ? a[0] : 0, isFinite(a[1]) ? a[1] : 0];
  }
  function asStones(v) {
    return asArray(v).filter(function (s) {
      return s && isFinite(s.x) && isFinite(s.y) && (s.team === 0 || s.team === 1);
    }).map(function (s) {
      return { x: s.x, y: s.y, team: s.team, rot: isFinite(s.rot) ? s.rot : 0 };
    });
  }
  function normalizeSnapshot(snap) {
    snap.ends = isFinite(snap.ends) ? snap.ends : 4;
    snap.end = isFinite(snap.end) ? snap.end : 1;
    snap.score = asPair(snap.score);
    snap.endScores = asArray(snap.endScores).map(asPair);
    snap.hammer = snap.hammer === 0 || snap.hammer === 1 ? snap.hammer : 1;
    snap.firstHammer = snap.firstHammer === 0 || snap.firstHammer === 1 ? snap.firstHammer : snap.hammer;
    snap.thrown = asPair(snap.thrown);
    snap.cur = snap.cur === 0 || snap.cur === 1 ? snap.cur : 0;
    snap.stones = asStones(snap.stones);
    snap.endPhase = !!snap.endPhase;
    snap.over = !!snap.over;
    snap.winner = snap.winner === 0 || snap.winner === 1 ? snap.winner : -1;
    snap.counted = snap.counted ? asArray(snap.counted).filter(function (i) { return isFinite(i); }) : null;
    var lt = snap.lastThrow;
    if (lt && (lt.slot === 0 || lt.slot === 1) && lt.intent &&
        isFinite(lt.intent.v) && isFinite(lt.intent.ang)) {
      lt.key = typeof lt.key === 'string' ? lt.key : '';
      lt.intent.spin = lt.intent.spin === -1 ? -1 : 1;
      lt.intent.sweep = asArray(lt.intent.sweep).filter(function (r) {
        var a = asArray(r); return isFinite(a[0]) && isFinite(a[1]);
      }).map(function (r) { var a = asArray(r); return [a[0], a[1]]; });
      lt.pre = asStones(lt.pre);
    } else snap.lastThrow = null;
    return snap;
  }
  function validIntent(it) {
    if (!it || !isFinite(it.v) || !isFinite(it.ang)) return null;
    if (it.v < 2.0 || it.v > 4.2 || Math.abs(it.ang) > 0.12) return null;
    if (it.spin !== 1 && it.spin !== -1) return null;
    var sweep = asArray(it.sweep).slice(0, 60).map(asArray).filter(function (r) {
      return r && isFinite(r[0]) && isFinite(r[1]) && r[0] >= 0 && r[1] > r[0] && r[1] <= MAX_STEPS;
    }).map(function (r) { return [r[0] | 0, r[1] | 0]; });
    return { v: it.v, ang: it.ang, spin: it.spin, sweep: sweep };
  }
  function hostReceive(msg) {
    if (!room || !room.isHost || !G) return;
    if (msg.k === 'throw') {
      if (G.over || G.cur !== 1 || G.phase !== 'waitpeer' || msg.end !== G.end) return;
      var intent = validIntent(msg.intent);
      if (!intent) return;
      var pre = cloneStones(G.stones);
      var res = simulateIntent(pre, intent, 1);   /* host re-simulates exactly */
      G.stones = res.stones;
      G.thrown[1]++;
      if (res.hogged) say('Hogged! Stone removed', '#c22a20');
      applyThrowResult(1);
      broadcast({ slot: 1, key: throwKey(1), intent: intent, pre: pre });
      /* watch the rival's throw, then aim / end / finish */
      G.endPhase = G.phase === 'end';
      G.stones = cloneStones(pre);
      beginRoll(intent, 1, true);
      /* afterReplay restores authoritative stones from this copy */
      G.authStones = res.stones;
    } else if (msg.k === 'again') { againPeer = true; checkRematch(); }
  }
  function guestReceive(msg) {
    if (!room || room.isHost || !G) return;
    if (msg.k === 'again') { againPeer = true; checkRematch(); }
  }
  function applySnapshot(snap, force) {
    if (!snap || snap.seq <= appliedSeq) return;
    if (room && room.isHost) { appliedSeq = snap.seq; return; }
    if (G && G.phase === 'replay' && !force) { pendingSnap = snap; return; }
    snap = normalizeSnapshot(snap);
    appliedSeq = snap.seq;
    if (!G) newMatch(snap.ends, snap.firstHammer);
    G.ends = snap.ends; G.end = snap.end; G.score = snap.score.slice();
    G.endScores = snap.endScores; G.hammer = snap.hammer; G.firstHammer = snap.firstHammer;
    G.thrown = snap.thrown.slice(); G.cur = snap.cur;
    G.over = snap.over; G.winner = snap.winner; G.endPhase = snap.endPhase;
    var authStones = snap.stones.map(function (s) {
      return { x: s.x, y: s.y, vx: 0, vy: 0, spin: 0, team: s.team, rot: s.rot || 0, live: true, thrown: false };
    });
    G.counted = snap.counted ? snap.counted.map(function (i) { return authStones[i]; }).filter(Boolean) : null;
    var lt = snap.lastThrow;
    if (lt && lt.slot === 0 && replayedKey !== lt.key) {
      replayedKey = lt.key;
      G.authStones = authStones;
      G.stones = cloneStones(lt.pre || []);
      beginRoll(lt.intent, 0, true);
      return;
    }
    G.stones = authStones;
    if (panelKind === 'again-wait') hidePanel();
    againMe = false; againPeer = false;
    if (G.over) { G.phase = 'over'; gameOverPanel(); }
    else if (G.endPhase) { G.phase = 'end'; G.waitT = 2.6; G.camTarget = TEE; }
    else if (G.cur === mySlot) { G.phase = 'aim'; G.camTarget = aimCam(); announceTurn(); }
    else { G.phase = 'waitpeer'; G.camTarget = TEE; announce('Rival to throw.'); }
    syncTurnbar();
  }
  function requestRematch() {
    againMe = true;
    if (room) { if (!room.sendDirect({ k: 'again' }, { reliable: true })) room.send('again', { k: 'again' }); }
    showPanel('Match over', 'Waiting for your rival', 'Waiting for your rival to accept the rematch…',
      'Waiting…', function () {}, 'Leave match', openMenu, 'again-wait');
    checkRematch();
  }
  function checkRematch() {
    if (!room || !room.isHost || !againMe || !againPeer) return;
    againMe = false; againPeer = false;
    hidePanel();
    store('played', (store('played') || 0) + 1);
    newMatch(G.ends, 1 - G.firstHammer);   /* first hammer swaps */
    replayedKey = ''; pendingSnap = null;
    G.phase = G.cur === mySlot ? 'aim' : 'waitpeer';
    broadcast(null);
    syncTurnbar();
  }
  function startOnline(r) {
    room = r; mode = 'online'; mySlot = r.isHost ? 0 : 1;
    playing = true; paused = false; againMe = false; againPeer = false;
    stateSeq = 0; appliedSeq = 0; waitingShown = false; replayedKey = ''; pendingSnap = null;
    lastPeerSeen = performance.now(); lastPeerBeat = 0; beatTimer = 0;
    store('played', (store('played') || 0) + 1);
    startEl.classList.add('hidden');
    showHud(true);
    hidePanel();
    newMatch(ENDS_OPT[endsIdx], 1);        /* guest has the hammer, host throws first */
    if (r.isHost) { G.phase = 'aim'; broadcast(null); }
    else G.phase = 'waitpeer';
    syncTurnbar();
    r.on('state', function (s) { lastPeerSeen = performance.now(); if (s) applySnapshot(s); });
    r.on('event', function (e) {
      if (e.mine) return;
      lastPeerSeen = performance.now();
      var msg = e.d || {}; msg.k = msg.k || e.type;
      if (r.isHost) hostReceive(msg); else guestReceive(msg);
    });
    r.on('direct-message', function (msg) {
      lastPeerSeen = performance.now();
      if (r.isHost) hostReceive(msg); else guestReceive(msg);
    });
    r.on('players-data', function (all) {
      Object.keys(all || {}).forEach(function (uid) {
        if (uid !== r.uid && all[uid] && all[uid].t && all[uid].t !== lastPeerBeat) {
          lastPeerBeat = all[uid].t; lastPeerSeen = performance.now();
        }
      });
    });
    r.on('player-left', function () { leftAlone('Your rival left the game.'); });
    r.on('closed', function (ev) { if (ev && ev.reason !== 'left') leftAlone('The game was closed.'); });
  }
  function leftAlone(text) {
    if (!playing || mode !== 'online') return;
    showPanel('Online', 'Match ended', text, 'Main menu', openMenu, 'Main menu', openMenu, 'left');
  }
  function leaveOnline() {
    if (room) { var r = room; room = null; try { r.leave(); } catch (e) {} }
  }

  /* ---------- HUD (DOM): mode panel + big scoreboard + mini ping ---------- */
  function showHud(on) {
    hudModeEl.classList.toggle('hidden', !on);
    scoreboardEl.classList.toggle('hidden', !on);
    pauseBtn.classList.toggle('hidden', !on);
    if (!on) pingEl.classList.add('hidden');
  }
  var hudSig = '';
  function syncHud() {
    if (!playing || !G) return;
    var sig = [mode, level, mySlot, G.end, G.ends, G.score.join('-'), G.thrown.join('-'),
      G.cur, G.hammer, G.phase, G.over].join('|');
    if (sig === hudSig) return;
    hudSig = sig;
    document.getElementById('hud-mode-name').textContent =
      mode === 'cpu' ? 'vs Computer · ' + LEVELS[level].label :
      mode === 'duo' ? '2 players' : 'Online';
    document.getElementById('hud-mode-sub').textContent = G.over ? 'Match over' :
      'End ' + Math.min(G.end, G.ends) + ' of ' + G.ends + ' · ' + slotName(G.cur) +
      ' to throw · stone ' + Math.min(STONES, G.thrown[G.cur] + 1) + '/' + STONES +
      (G.cur === G.hammer ? ' · hammer' : '');
    document.getElementById('sb-end').textContent =
      G.end > G.ends ? 'EXTRA END' : 'END ' + G.end + ' / ' + G.ends;
    [0, 1].forEach(function (i) {
      document.getElementById('sb-name-' + i).textContent = slotName(i);
      document.getElementById('sb-score-' + i).textContent = G.score[i];
      document.getElementById('sb-hammer-' + i).textContent = G.hammer === i ? '★' : '';
      document.getElementById('sb-side-' + i).classList.toggle('turn',
        !G.over && G.cur === i && (G.phase === 'aim' || G.phase === 'roll' || G.phase === 'waitpeer'));
      var dots = document.getElementById('sb-stones-' + i).children;
      for (var d = 0; d < dots.length; d++)
        dots[d].classList.toggle('on', d < STONES - G.thrown[i]);
    });
  }
  var pingAt = 0;
  function syncPing(now) {
    if (!playing || mode !== 'online' || !room) { pingEl.classList.add('hidden'); return; }
    pingEl.classList.remove('hidden');
    if (now - pingAt < 2000 || !room.netStats) return;
    pingAt = now;
    try {
      room.netStats().then(function (st) {
        if (!playing || mode !== 'online') return;
        if (st && st.rtt != null) {
          pingMsEl.textContent = st.rtt + ' ms';
          pingEl.className = st.rtt <= 100 ? '' : st.rtt <= 200 ? 'warn' : 'bad';
        } else {
          pingMsEl.textContent = 'relay';
          pingEl.className = 'warn';
        }
      }).catch(function () { /* keep last reading */ });
    } catch (e) { /* keep last reading */ }
  }

  /* ---------- drawing ---------- */
  var view = { w: 0, h: 0, dpr: 1, k: 60, cx: 0 };
  function resize() {
    view.dpr = Math.min(window.devicePixelRatio || 1, 2);
    view.w = canvas.clientWidth; view.h = canvas.clientHeight;
    canvas.width = Math.round(view.w * view.dpr);
    canvas.height = Math.round(view.h * view.dpr);
    view.k = Math.min(view.w / (SW + 1.1), view.h / 7.2);
    view.cx = view.w / 2;
  }
  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', function () { setTimeout(resize, 120); });
  function w2s(x, y) {
    return { x: view.cx + x * view.k, y: view.h * 0.55 - (y - G.camY) * view.k };
  }
  function aimCam() { return clamp(0.4 + 0.13 * view.h / view.k, 1.2, 3.2); }
  function rr(x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  function text(t, x, y, size, col, align, weight) {
    ctx.font = (weight || 700) + ' ' + size + 'px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
    ctx.fillStyle = col; ctx.textAlign = align || 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(t, x, y);
  }
  function shade(hex, f) {
    var n = parseInt(hex.slice(1), 16);
    var r = clamp(((n >> 16) & 255) + f * 255, 0, 255) | 0;
    var g = clamp(((n >> 8) & 255) + f * 255, 0, 255) | 0;
    var b = clamp((n & 255) + f * 255, 0, 255) | 0;
    return 'rgb(' + r + ',' + g + ',' + b + ')';
  }
  var iceTile = null;
  function makeIceTile() {
    iceTile = document.createElement('canvas');
    iceTile.width = iceTile.height = 256;
    var c = iceTile.getContext('2d');
    c.fillStyle = '#eef5fa'; c.fillRect(0, 0, 256, 256);
    var seed = 11;
    var rnd = function () { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    for (var i = 0; i < 1600; i++) {
      c.fillStyle = rnd() < 0.5 ? 'rgba(160,190,215,.18)' : 'rgba(255,255,255,.7)';
      c.beginPath(); c.arc(rnd() * 256, rnd() * 256, 0.4 + rnd() * 1.1, 0, 7); c.fill();
    }
    for (var j = 0; j < 8; j++) {
      c.strokeStyle = 'rgba(150,180,205,.12)'; c.lineWidth = 1; c.beginPath();
      var y = rnd() * 256;
      c.moveTo(0, y);
      c.bezierCurveTo(77, y + rnd() * 20 - 10, 179, y + rnd() * 20 - 10, 256, y + rnd() * 10 - 5);
      c.stroke();
    }
  }
  function drawSheet(ox, main) {
    var k = view.k, H = view.h;
    var l = w2s(ox - SW / 2, 0).x, rgt = w2s(ox + SW / 2, 0).x;
    if (rgt < -20 || l > view.w + 20) return;
    ctx.fillStyle = isDark() ? '#1d3a52' : '#5b84a6';
    ctx.fillRect(l - 0.175 * k, 0, 0.175 * k, H);
    ctx.fillRect(rgt, 0, 0.175 * k, H);
    ctx.save();
    ctx.beginPath(); ctx.rect(l, 0, rgt - l, H); ctx.clip();
    if (!iceTile) makeIceTile();
    var off = ((G.camY * k) % 256 + 256) % 256;
    for (var y = -256 + off; y < H + 256; y += 256)
      for (var x = l - 256; x < rgt + 256; x += 256) ctx.drawImage(iceTile, x, y);
    [TEE, -3.0].forEach(function (ty) {
      var t = w2s(ox, ty);
      [[1.83, '#1f5fb8'], [1.22, '#f4f8fb'], [0.61, '#d8262e'], [0.15, '#f4f8fb']].forEach(function (rc) {
        ctx.globalAlpha = 0.88; ctx.fillStyle = rc[1];
        ctx.beginPath(); ctx.arc(t.x, t.y, rc[0] * k, 0, 7); ctx.fill();
      });
      ctx.globalAlpha = 1;
    });
    ctx.fillStyle = 'rgba(235,245,252,.18)'; ctx.fillRect(l, 0, rgt - l, H);
    var line = function (yy, col, wdt) {
      var p = w2s(ox, yy);
      ctx.fillStyle = col;
      ctx.fillRect(l, p.y - wdt * k / 2, rgt - l, Math.max(1.5, wdt * k));
    };
    line(TEE, '#2a3a4a', 0.02); line(HOG, '#d8262e', 0.1); line(BACK, '#2a3a4a', 0.02);
    line(HOG - 21.9, '#d8262e', 0.1); line(-3.0, '#2a3a4a', 0.02);
    var a = w2s(ox, -5), b = w2s(ox, BACK + 2);
    ctx.strokeStyle = 'rgba(40,58,74,.4)'; ctx.lineWidth = 2; ctx.setLineDash([10, 8]);
    ctx.beginPath(); ctx.moveTo(a.x, b.y); ctx.lineTo(a.x, a.y); ctx.stroke(); ctx.setLineDash([]);
    var hk = w2s(ox, -0.25);
    ctx.fillStyle = '#2a2d33';
    rr(hk.x - 0.22 * k, hk.y - 0.07 * k, 0.16 * k, 0.14 * k, 2); ctx.fill();
    rr(hk.x + 0.06 * k, hk.y - 0.07 * k, 0.16 * k, 0.14 * k, 2); ctx.fill();
    ctx.restore();
    if (!main) { ctx.fillStyle = isDark() ? 'rgba(14,31,48,.55)' : 'rgba(120,160,190,.38)'; ctx.fillRect(l, 0, rgt - l, H); }
  }
  function drawStone(s, alpha) {
    var p = w2s(s.x, s.y), r = SR * view.k;
    if (p.y < -r * 2 || p.y > view.h + r * 2) return;
    ctx.globalAlpha = alpha === undefined ? 1 : alpha;
    ctx.fillStyle = 'rgba(20,40,60,.30)';
    ctx.beginPath(); ctx.ellipse(p.x + r * 0.15, p.y + r * 0.28, r * 1.05, r * 0.88, 0, 0, 7); ctx.fill();
    var g = ctx.createRadialGradient(p.x - r * 0.3, p.y - r * 0.35, r * 0.1, p.x, p.y, r);
    g.addColorStop(0, '#a8adb3'); g.addColorStop(0.7, '#7a8088'); g.addColorStop(1, '#3d4248');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 7); ctx.fill();
    ctx.save();
    ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 7); ctx.clip();
    ctx.fillStyle = 'rgba(30,30,34,.35)';
    for (var i = 0; i < 26; i++) {
      var ang = i * 2.39996, rad = r * (0.25 + 0.7 * ((i * 37 % 10) / 10));
      ctx.fillRect(p.x + Math.cos(ang) * rad, p.y + Math.sin(ang) * rad, 1.6, 1.6);
    }
    ctx.restore();
    ctx.strokeStyle = 'rgba(255,255,255,.25)'; ctx.lineWidth = Math.max(1, r * 0.07);
    ctx.beginPath(); ctx.arc(p.x, p.y, r * 0.93, Math.PI * 1.05, Math.PI * 1.75); ctx.stroke();
    var col = TEAM[s.team].col, cr = r * 0.58;
    var cg = ctx.createRadialGradient(p.x - cr * 0.3, p.y - cr * 0.4, cr * 0.1, p.x, p.y, cr);
    cg.addColorStop(0, shade(col, 0.25)); cg.addColorStop(0.6, col); cg.addColorStop(1, shade(col, -0.22));
    ctx.fillStyle = cg;
    ctx.beginPath(); ctx.arc(p.x, p.y, cr, 0, 7); ctx.fill();
    /* handle, rotating with the stone */
    ctx.save();
    ctx.translate(p.x, p.y); ctx.rotate(s.rot || 0);
    ctx.fillStyle = shade(col, -0.3);
    rr(-r * 0.12, -r * 0.55, r * 0.24, r * 0.75, r * 0.1); ctx.fill();
    ctx.fillStyle = shade(col, 0.18);
    rr(-r * 0.09, -r * 0.62, r * 0.18, r * 0.78, r * 0.08); ctx.fill();
    ctx.restore();
    /* shape badge so teams differ by shape, not only colour:
       red ● white dot, yellow ■ black square */
    if (s.team === 0) {
      ctx.fillStyle = '#ffffff';
      ctx.beginPath(); ctx.arc(p.x, p.y + cr * 0.62, Math.max(2, r * 0.14), 0, 7); ctx.fill();
    } else {
      ctx.fillStyle = '#161622';
      var bs = Math.max(3.5, r * 0.24);
      ctx.fillRect(p.x - bs / 2, p.y + cr * 0.62 - bs / 2, bs, bs);
    }
    ctx.globalAlpha = 1;
  }
  function drawBrooms(s, tNow) {
    var p = w2s(s.x, s.y), r = SR * view.k, t = tNow * 14;
    [-1, 1].forEach(function (side) {
      var bx = p.x + side * r * 0.4 + Math.sin(t + side * 1.3) * r * 0.9;
      var by = p.y - r * (2.1 + (side + 1) * 0.6);
      ctx.save();
      ctx.translate(bx, by); ctx.rotate(side * 0.25 + Math.sin(t + side) * 0.2);
      ctx.fillStyle = 'rgba(0,0,0,.18)';
      ctx.fillRect(-r * 0.7 + 3, -r * 0.18 + 4, r * 1.4, r * 0.36);
      ctx.fillStyle = '#1b2a6b';
      rr(-r * 0.7, -r * 0.18, r * 1.4, r * 0.36, r * 0.1); ctx.fill();
      ctx.fillStyle = '#c9ced6';
      ctx.fillRect(-r * 0.06, r * 0.1, r * 0.12, r * 2.6);
      ctx.restore();
    });
  }
  function panel(x, y, w, h, fill) {
    ctx.fillStyle = 'rgba(20,50,79,.3)';
    rr(x, y + 3, w, h, 8); ctx.fill();
    ctx.fillStyle = fill || (isDark() ? 'rgba(18,38,56,.95)' : 'rgba(248,252,255,.96)');
    rr(x, y, w, h, 8); ctx.fill();
  }
  function drawHud() {
    /* mini house, top right under the corner buttons (wide screens;
       on phones the scoreboard takes that row and the camera shows
       the real house). Light ice panel, barely rounded. */
    if (view.w < 700 || view.h <= 420) return;
    var R = 52;
    var cx = view.w - R - 22, cy = 84 + R;
    ctx.fillStyle = 'rgba(20,50,79,.28)';
    rr(cx - R - 8, cy - R - 5, R * 2 + 16, R * 2 + 30, 8); ctx.fill();
    ctx.fillStyle = isDark() ? 'rgba(18,38,56,.94)' : 'rgba(248,252,255,.95)';
    rr(cx - R - 8, cy - R - 8, R * 2 + 16, R * 2 + 30, 8); ctx.fill();
    var k = R / (HOUSE + 0.6);
    [[1.83, '#1f5fb8'], [1.22, '#f4f8fb'], [0.61, '#d8262e'], [0.15, '#f4f8fb']].forEach(function (rc) {
      ctx.fillStyle = rc[1];
      ctx.beginPath(); ctx.arc(cx, cy, rc[0] * k, 0, 7); ctx.fill();
    });
    ctx.strokeStyle = 'rgba(20,50,79,.35)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(cx, cy, 1.83 * k, 0, 7); ctx.stroke();
    G.stones.forEach(function (s) {
      if (!s.live || Math.abs(s.y - TEE) > HOUSE + 0.6 || Math.abs(s.x) > HOUSE + 0.6) return;
      ctx.fillStyle = TEAM[s.team].col;
      ctx.beginPath(); ctx.arc(cx + s.x * k, cy - (s.y - TEE) * k, Math.max(3, SR * k * 1.15), 0, 7); ctx.fill();
      ctx.strokeStyle = 'rgba(20,40,60,.5)'; ctx.lineWidth = 1; ctx.stroke();
    });
    text('HOUSE', cx, cy + R + 12, 9, isDark() ? 'rgba(238,245,250,.65)' : 'rgba(20,50,79,.6)', 'center', 800);
  }
  function draw(tNow) {
    ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
    ctx.fillStyle = isDark() ? '#0e1f30' : '#9fc3dd';
    ctx.fillRect(0, 0, view.w, view.h);
    if (!G) return;
    var pitch = SW + 0.35;
    var n = Math.ceil((view.w / view.k) / pitch / 2) + 1;
    for (var i = -n; i <= n; i++) drawSheet(i * pitch, i === 0);
    for (var j = 0; j < 4; j++) {
      var gp = w2s(0, j * 11 + 5);
      var grad = ctx.createRadialGradient(gp.x, gp.y, 0, gp.x, gp.y, SW * view.k * 0.6);
      grad.addColorStop(0, 'rgba(255,255,255,.10)');
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(gp.x - SW * view.k * 0.6, gp.y - SW * view.k * 0.6, SW * view.k * 1.2, SW * view.k * 1.2);
    }
    var counted = G.counted || [];
    G.stones.forEach(function (s) {
      if (!s.live) return;
      drawStone(s);
      if (counted.indexOf(s) >= 0) {
        var p = w2s(s.x, s.y);
        ctx.strokeStyle = '#ffd23f'; ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(p.x, p.y, SR * view.k * 1.4 + (reduced ? 0 : Math.sin(tNow * 6) * 2), 0, 7);
        ctx.stroke();
      }
    });
    G.fx = G.fx.filter(function (f) { return f.t < 0.45; });
    G.fx.forEach(function (f) {
      var p = w2s(f.x, f.y);
      ctx.strokeStyle = 'rgba(232,246,255,' + (0.8 * (1 - f.t / 0.45)) + ')';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(p.x, p.y, 6 + f.t * 60, 0, 7); ctx.stroke();
    });
    var rolling = (G.phase === 'roll' || G.phase === 'replay') && G.roll;
    if (rolling) {
      var m = G.stones[G.stones.length - 1];
      var sweeping = G.roll.replay || isCpuTurn()
        ? inSweep(G.roll.intent.sweep, G.roll.step) : G.roll.sweepingNow;
      if (m && m.live && sweeping) drawBrooms(m, tNow);
    }
    if ((G.phase === 'aim' || G.phase === 'waitpeer') && !G.over) {
      drawStone({ x: 0, y: 0.4, team: G.cur, rot: 0, live: true });
      if (G.phase === 'aim' && G.aim && isMyTurn()) {
        var p0 = w2s(0, 0.4), v = G.aim.v, ang = G.aim.ang;
        ctx.strokeStyle = 'rgba(30,60,90,.55)'; ctx.lineWidth = 3;
        ctx.setLineDash([8, 8]);
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p0.x + Math.sin(ang) * view.k * 4, p0.y - Math.cos(ang) * view.k * 4);
        ctx.stroke();
        ctx.setLineDash([]);
        var stop = simulateFree(Math.sin(ang) * v, Math.cos(ang) * v, G.spin);
        var wt = stop.y < HOG ? 'Too light' : stop.y < TEE - HOUSE ? 'Guard' :
          stop.y < BACK ? 'Draw' : stop.y < BACK + 8 ? 'Hit' : 'Takeout';
        text(wt + ' weight', p0.x + SR * view.k + 10, p0.y, 14, '#14324f', 'left', 900);
      }
    }
    if (playing) drawHud();
    var cx = view.cx;
    if (playing && G.phase === 'aim' && isMyTurn() && !G.aim && G.thrown[G.cur] === 0 && G.end === 1) {
      text('Pull back to aim and set the weight, then release',
        cx, view.h - 84, Math.min(13, view.w / 30), '#14324f', 'center', 800);
    }
    if (playing && G.phase === 'roll' && isMyTurn() && G.roll && !G.roll.sweepingNow) {
      var mm = G.stones[G.stones.length - 1];
      if (mm && mm.live && mm.y < TEE) {
        text('Hold to sweep: further and straighter',
          cx, view.h - 30, Math.min(13, view.w / 30), '#14324f', 'center', 850);
      }
    }
    if (playing && G.phase === 'replay') {
      text('Rival throw — tap to skip', cx, view.h - 30, 13, '#14324f', 'center', 850);
    }
    if (playing && G.phase === 'waitpeer') {
      text('Waiting for ' + slotName(G.cur) + '…', cx, view.h - 30, 13, '#14324f', 'center', 850);
    }
    if (G.msgT > 0 && playing) {
      ctx.globalAlpha = clamp(G.msgT * 2, 0, 1);
      panel(cx - 160, view.h * 0.42 - 26, 320, 52);
      text(G.msg, cx, view.h * 0.42, 20, isDark() && G.msgCol === '#14324f' ? '#eef5fa' : G.msgCol, 'center', 850);
      ctx.globalAlpha = 1;
    }
  }

  /* ---------- screens ---------- */
  var primaryFn = null, secondaryFn = null;
  function showPanel(eyebrow, title, txt, primary, pf, secondary, sf, kind) {
    document.getElementById('ov-title').textContent = eyebrow;
    document.getElementById('ov-name').textContent = title;
    document.getElementById('ov-text').textContent = txt;
    var p = document.getElementById('ov-primary'), s = document.getElementById('ov-secondary');
    p.textContent = primary; s.textContent = secondary;
    primaryFn = pf; secondaryFn = sf; panelKind = kind || '';
    /* pp-sec-dup: niente secondo pulsante uguale al primo */
    document.getElementById('ov-secondary').style.display = (!secondary || secondary === primary) ? 'none' : '';
    overlayEl.classList.remove('hidden'); panelOpen = true;
    p.focus();
    syncTurnbar();
  }
  function hidePanel() {
    overlayEl.classList.add('hidden'); panelOpen = false; panelKind = ''; paused = false;
    syncTurnbar();
  }
  document.getElementById('ov-primary').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); if (primaryFn) primaryFn(); });
  document.getElementById('ov-secondary').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); if (secondaryFn) secondaryFn(); });

  function startLocal(m) {
    leaveOnline();
    mode = m; playing = true; paused = false;
    store('ends', endsIdx); store('level', level);
    store('played', (store('played') || 0) + 1);
    startEl.classList.add('hidden');
    showHud(true);
    hidePanel();
    newMatch(ENDS_OPT[endsIdx], 1);   /* second team has the hammer, as in the original */
    syncTurnbar();
  }
  function openMenu() {
    leaveOnline();
    playing = false; paused = false; timers = [];
    hidePanel();
    showHud(false);
    turnbarEl.classList.add('hidden');
    startEl.classList.remove('hidden');
    updateRecord();
  }
  function updateRecord() {
    var parts = [];
    var wins = store('wins') || 0, played = store('played') || 0, best = store('bestMargin');
    if (played) parts.push(played + ' matches played');
    if (wins) parts.push(wins + ' wins vs Computer' + (best !== null && best > 0 ? ' · best margin +' + best : ''));
    recordEl.textContent = parts.join('  ·  ');
  }
  function pauseGame() {
    if (!playing || panelOpen || (G && G.over)) return;
    if (mode === 'online') {
      showPanel('Paused', 'Curling', 'Online matches keep going — your rival will not wait for you.',
        'Resume', hidePanel, 'Leave game', openMenu, 'pause');
    } else {
      paused = true;
      showPanel('Paused', 'Curling',
        'End ' + G.end + ' of ' + G.ends + ' · ' + slotName(0) + ' ' + G.score[0] +
        ' — ' + G.score[1] + ' ' + slotName(1) + ' · ' + slotName(G.cur) + ' to throw.',
        'Resume', hidePanel, 'Main menu', openMenu, 'pause');
    }
  }

  /* ---------- input ---------- */
  var drag = null, sweepPointer = null;
  canvas.addEventListener('pointerdown', function (e) {
    if (!playing || !G || panelOpen || paused) return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    if (G.phase === 'replay') { skipReplay(); return; }
    if (G.phase === 'roll') {
      if (isMyTurn() && G.roll) { G.roll.sweepingNow = true; sweepPointer = e.pointerId; }
      return;
    }
    if (G.phase !== 'aim' || !isMyTurn()) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
  });
  canvas.addEventListener('pointermove', function (e) {
    if (!drag || e.pointerId !== drag.id || !G) return;
    var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    var d = Math.hypot(dx, dy);
    if (dy < 10 || d < 20) { G.aim = null; return; }
    var v = clamp(2.2 + (d - 20) / (Math.min(view.w, view.h) * 0.5) * 1.8, 2.2, 4.0);
    var ang = clamp(Math.atan2(-dx, dy), -0.09, 0.09);
    G.aim = { v: v, ang: ang };
  });
  function pointerEnd(e) {
    if (sweepPointer === e.pointerId) {
      sweepPointer = null;
      if (G && G.roll) G.roll.sweepingNow = false;
      return;
    }
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    if (G && G.aim && G.phase === 'aim' && isMyTurn()) {
      var intent = { v: G.aim.v, ang: G.aim.ang, spin: G.spin, sweep: [] };
      G.aim = null;
      throwLive(intent);
    } else if (G) G.aim = null;
  }
  canvas.addEventListener('pointerup', pointerEnd);
  canvas.addEventListener('pointercancel', pointerEnd);

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && fsElement()) return; /* Esc exits fullscreen, no pause */
    if (e.key === 'Escape' || e.key.toLowerCase() === 'p') {
      if (panelOpen && panelKind === 'pause') { hidePanel(); e.preventDefault(); return; }
      if (playing && !panelOpen) { pauseGame(); e.preventDefault(); }
      return;
    }
    if (!playing || !G || panelOpen || paused) return;
    if (e.key === ' ') {
      e.preventDefault();
      if (G.phase === 'roll' && isMyTurn() && G.roll) G.roll.sweepingNow = true;
      return;
    }
    if (G.phase !== 'aim' || !isMyTurn()) return;
    if (!G.aim) G.aim = { v: 2.66, ang: 0 };
    var used = true;
    if (e.key === 'ArrowLeft') G.aim.ang = clamp(G.aim.ang - 0.004, -0.09, 0.09);
    else if (e.key === 'ArrowRight') G.aim.ang = clamp(G.aim.ang + 0.004, -0.09, 0.09);
    else if (e.key === 'ArrowUp') G.aim.v = clamp(G.aim.v + 0.03, 2.2, 4.0);
    else if (e.key === 'ArrowDown') G.aim.v = clamp(G.aim.v - 0.03, 2.2, 4.0);
    else if (e.key.toLowerCase() === 'q') { G.spin = -1; syncTurnbar(); }
    else if (e.key.toLowerCase() === 'e') { G.spin = 1; syncTurnbar(); }
    else if (e.key === 'Enter') {
      var intent = { v: G.aim.v, ang: G.aim.ang, spin: G.spin, sweep: [] };
      G.aim = null;
      throwLive(intent);
    } else used = false;
    if (used) e.preventDefault();
  });
  document.addEventListener('keyup', function (e) {
    if (e.key === ' ' && G && G.roll) G.roll.sweepingNow = false;
  });

  function segGroup(selector, attr, current, apply) {
    document.querySelectorAll(selector).forEach(function (b) {
      var val = +b.dataset[attr];
      b.setAttribute('aria-pressed', String(val === current));
      b.classList.toggle('on', val === current);
      b.addEventListener('click', function () {
        apply(val); sClick();
        document.querySelectorAll(selector).forEach(function (x) {
          var xv = +x.dataset[attr];
          x.classList.toggle('on', xv === val);
          x.setAttribute('aria-pressed', String(xv === val));
        });
        b.blur();
      });
    });
  }
  segGroup('.seg-btn.ends', 'ends', endsIdx, function (v) { endsIdx = v; store('ends', v); });
  segGroup('.seg-btn.lvl', 'level', level, function (v) { level = v; store('level', v); });
  document.getElementById('btn-cpu').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); startLocal('cpu'); });
  document.getElementById('btn-duo').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); startLocal('duo'); });
  document.getElementById('btn-online').addEventListener('click', function (e) {
    e.currentTarget.blur(); sClick();
    if (!window.PewPlayLobby) return;
    window.PewPlayLobby.open({ game: GAME_ID, max: 2, title: 'Play online', gameTitle: 'Curling', onReady: startOnline, onCancel: openMenu });
  });
  document.getElementById('btn-in').addEventListener('click', function (e) {
    e.currentTarget.blur(); if (G) { G.spin = -1; sClick(); syncTurnbar(); }
  });
  document.getElementById('btn-out').addEventListener('click', function (e) {
    e.currentTarget.blur(); if (G) { G.spin = 1; sClick(); syncTurnbar(); }
  });
  document.getElementById('btn-pause').addEventListener('click', function (e) { e.currentTarget.blur(); pauseGame(); });
  var soundBtn = document.getElementById('btn-sound');
  function syncSound() {
    soundBtn.setAttribute('aria-pressed', String(!muted));
    soundBtn.setAttribute('aria-label', muted ? 'Sound off' : 'Sound on');
  }
  soundBtn.addEventListener('click', function (e) {
    e.currentTarget.blur(); muted = !muted; store('muted', muted); syncSound();
    if (!muted) sClick();
  });
  syncSound(); updateRecord();

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      hiddenSince = performance.now();
      if (playing && mode !== 'online' && !panelOpen && !(G && G.over)) pauseGame();
    } else hiddenSince = 0;
  });
  window.addEventListener('pagehide', leaveOnline);

  /* ---------- update loop ---------- */
  function update(dt) {
    if (!G) return;
    G.msgT -= dt;
    G.fx.forEach(function (f) { f.t += dt; });
    if (G.holdView > 0) {
      G.holdView -= dt;
      if (G.holdView <= 0 && G.phase === 'aim') G.camTarget = aimCam();
    }
    G.camY = lerp(G.camY, G.camTarget, Math.min(1, dt * 3.2));
    if (G.phase === 'roll' || G.phase === 'replay') { stepRoll(dt); return; }
    if (G.phase === 'end') {
      G.waitT -= dt;
      if (G.waitT <= 0 && !(mode === 'online' && room && !room.isHost)) nextEnd();
      return;
    }
    if (G.phase === 'aim' && isCpuTurn()) {
      G.cpuT -= dt;
      if (G.cpuT <= 0) throwLive(cpuPlan());
    }
  }
  var last = performance.now();
  function frame(now) {
    requestAnimationFrame(frame);
    var dt = Math.min(0.05, (now - last) / 1000); last = now;
    if (playing && (!paused || mode === 'online') && (!panelOpen || mode === 'online')) {
      for (var i = timers.length - 1; i >= 0; i--) {
        timers[i].t -= dt;
        if (timers[i].t <= 0) { var fn = timers[i].fn; timers.splice(i, 1); fn(); }
      }
      update(dt);
    }
    if (mode === 'online' && room && playing) {
      beatTimer -= dt;
      if (beatTimer <= 0) { beatTimer = 2; try { room.setMine({ t: Date.now() }); } catch (e) {} }
      var silent = (now - lastPeerSeen) / 1000;
      if (silent > 30 && G && !G.over) { leftAlone('Your rival lost the connection or closed the game.'); lastPeerSeen = now; }
      else if (silent > 9 && !panelOpen && G && !G.over && !waitingShown) {
        waitingShown = true;
        showPanel('Online', 'Waiting…', 'Waiting for your rival…', 'Keep waiting', hidePanel, 'Leave game', openMenu, 'waiting');
      }
      if (silent <= 9) waitingShown = false;
      if (hiddenSince && now - hiddenSince > 15000) openMenu();
    }
    syncHud();
    syncPing(now);
    draw(now / 1000);
  }

  /* Screenshot/test hook: arrange(n) puts a live scene on screen
     (0 cpu aim, 1 duo sweeping, 2 duo end counting). */
  function arrange(n) {
    mode = n === 0 ? 'cpu' : 'duo';
    playing = true; paused = false;
    startEl.classList.add('hidden');
    showHud(true);
    hidePanel();
    newMatch(6, 1);
    var st = function (team, x, y) {
      return { x: x, y: y, vx: 0, vy: 0, spin: 0, team: team, rot: (x * 7 + y) % 1, live: true, thrown: false };
    };
    if (n === 0) {
      G.end = 3; G.score = [2, 1]; G.endScores = [[2, 0], [0, 1]];
      G.thrown = [2, 3]; G.cur = 0; G.hammer = 0;
      G.stones = [st(1, 0.25, TEE + 0.3), st(1, -0.6, TEE - 2.9), st(0, 0.9, TEE + 1.1), st(1, -0.4, TEE - 0.7), st(0, 0.1, TEE + 1.5)];
      G.camY = G.camTarget = aimCam();
      G.aim = { v: 2.68, ang: 0.02 }; G.spin = 1;
    } else if (n === 1) {
      G.end = 2; G.score = [0, 1]; G.endScores = [[0, 1]];
      G.thrown = [3, 3]; G.cur = 0; G.hammer = 1;
      G.stones = [st(1, -0.2, TEE + 0.1), st(0, 0.7, TEE - 1.0), st(1, 0.3, TEE - 3.4)];
      G.thrown[0]++;
      beginRoll({ v: 2.66, ang: -0.01, spin: 1, sweep: [[0, MAX_STEPS]] }, 0, false);
      G.roll.sweepingNow = true;
      for (var i = 0; i < 60 * 14; i++) {
        stepStones(G.stones, G.stones.length - 1, true, STEP);
        G.roll.step++;
      }
      var ms = G.stones[G.stones.length - 1];
      G.camY = G.camTarget = clamp(ms.y + 1.5, aimCam(), TEE + 0.6);
    } else {
      G.end = 4; G.score = [3, 2]; G.endScores = [[2, 0], [0, 1], [1, 0]];
      G.thrown = [4, 4]; G.cur = 1; G.hammer = 1;
      G.stones = [st(0, 0.05, TEE - 0.15), st(0, -0.4, TEE + 0.45), st(1, 0.6, TEE + 0.6),
        st(0, 0.9, TEE - 1.1), st(1, -1.4, TEE + 0.4), st(1, 0.2, TEE - 3)];
      G.counted = counting(G.stones).list;
      G.phase = 'end'; G.waitT = 99;
      G.camY = G.camTarget = TEE;
      say('Player 1 scores 2', '#c22a20', 99);
    }
    syncTurnbar();
    draw(performance.now() / 1000);
  }
  window.__curling = {
    arrange: arrange,
    state: function () {
      return G ? {
        mode: mode, phase: G.phase, end: G.end, ends: G.ends, score: G.score.slice(),
        endScores: G.endScores.map(function (e) { return e.slice(); }),
        thrown: G.thrown.slice(), cur: G.cur, hammer: G.hammer, over: G.over, winner: G.winner,
        stones: G.stones.map(function (s) { return { x: s.x, y: s.y, team: s.team }; }),
        panel: panelKind, mySlot: mySlot
      } : null;
    },
    throwIntent: function (v, ang, spin, sweep) {
      if (!G || G.phase !== 'aim') return false;
      throwLive({ v: v, ang: ang, spin: spin, sweep: sweep || [] });
      return true;
    },
    cpuThrowNow: function () {
      if (!G || G.phase !== 'aim' || !isCpuTurn()) return false;
      throwLive(cpuPlan());
      return true;
    },
    fastForward: function () {
      var guard = 0;
      while (G && (G.phase === 'roll' || G.phase === 'replay') && guard++ < 4000) stepRoll(0.25);
      if (G && G.phase === 'end') { G.waitT = 0; update(0.01); }
      return guard;
    },
    simulateIntent: simulateIntent,
    counting: counting,
    cpuPlan: cpuPlan,
    setLevel: function (v) { level = v; },
    debugSet: function (o) {
      if (!G) return;
      if (o.stones) G.stones = o.stones.map(function (s) {
        return { x: s.x, y: s.y, vx: 0, vy: 0, spin: 0, team: s.team, rot: 0, live: true, thrown: false };
      });
      if (o.thrown) G.thrown = o.thrown.slice();
      if (o.cur !== undefined) G.cur = o.cur;
      if (o.hammer !== undefined) G.hammer = o.hammer;
      G.phase = 'aim';
    }
  };

  /* fullscreen: red button in-game, also in the menu. Safari iPhone
     has no element fullscreen: button hidden; a refused request
     (iframe without allowfullscreen) hides it too. */
  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function fsSupported() {
    var el = document.documentElement;
    return !!((document.fullscreenEnabled || document.webkitFullscreenEnabled) &&
              (el.requestFullscreen || el.webkitRequestFullscreen));
  }
  function syncFs() { fsBtn.setAttribute('aria-label', fsElement() ? 'Exit fullscreen' : 'Enter fullscreen'); }
  if (!fsSupported()) fsBtn.classList.add('hidden');
  document.addEventListener('fullscreenchange', syncFs);
  document.addEventListener('webkitfullscreenchange', syncFs);
  fsBtn.addEventListener('click', function (e) {
    e.currentTarget.blur();
    try {
      var pr;
      if (fsElement()) pr = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen();
      else {
        var el = document.documentElement;
        pr = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen();
      }
      if (pr && pr.catch) pr.catch(function () { fsBtn.classList.add('hidden'); });
    } catch (err) { fsBtn.classList.add('hidden'); }
  });
  [fsBtn, pauseBtn, soundBtn].forEach(function (b) {
    b.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
  });

  resize();
  newMatch(ENDS_OPT[endsIdx], 1);
  playing = false;
  G.stones = [
    { x: 0.25, y: TEE + 0.3, vx: 0, vy: 0, spin: 0, team: 1, rot: 0.4, live: true },
    { x: -0.4, y: TEE - 0.7, vx: 0, vy: 0, spin: 0, team: 0, rot: -0.3, live: true }
  ];
  G.camY = G.camTarget = TEE - 2;
  requestAnimationFrame(frame);
})();
