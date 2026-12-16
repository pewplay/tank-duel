/* Tank Duel by PewPlay — original PewPlay game, revised.
 * Mechanics kept from the original: 15x10 arenas (desert, grass, stone
 * maze, cycling each round), stone walls, breakable crates, 3 hits per
 * tank, shells at 7 cells/s that bounce once off stone (and can then
 * hurt their owner), drive 2.6 cells/s, hull turn 2.8 rad/s, mouse
 * turret aim, Rookie/Veteran/Ace computer (same pathfinding brain and
 * numbers), first to 3 rounds, old save keys (level/played/stats/muted
 * under "tank-duel:").
 * Added: common pp-start/pp-panel shell, light/dark themes, 2 players
 * on one screen (W A S D + F / arrows + Enter, two sticks on touch)
 * and Online duels.
 *
 * Online is real time and follows the latency rule
 * (multiplayer/README.md): the host runs the authoritative fixed-step
 * simulation (120 steps/s) and streams state through pewplay-net.js
 * (60/s direct, 30/s relay) with the true message age. Your own tank
 * answers in the same frame as the input: the host drives it directly,
 * the guest predicts it locally with the same drive physics and fires
 * a predicted shell at once (reliable event, payload with k: type);
 * the host state then reconciles the prediction (small errors glide
 * out over 80 ms, big ones snap). The rival tank is drawn extrapolated
 * by velocity x message age (cap 100 ms) and shells are predicted
 * locally with the same bounce physics, advanced by the true age.
 * No fixed-constant chases anywhere. Probes p0/p1/ball report tank and
 * shell positions in arena cells on both screens for lag-test.cjs;
 * there is no pointer-follow piece (the pointer only aims the turret,
 * instantly), so no meScreen probe.
 */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var GW = 15, GH = 10, STEP = 1 / 120, WIN_ROUNDS = 3;
  var LEVELS = ['Rookie', 'Veteran', 'Ace'];
  var CPU_CD = [1.4, 0.9, 0.7], HUMAN_CD = 0.45;
  var COL = ['#5d9c46', '#c0603a'], COL_D = ['#3f7030', '#8f4527'];
  var GLYPH = ['●', '■']; // round badge / square badge, never colour alone
  var MAPS = [
    ['###############', '#.............#', '#..##.....##..#', '#..#..ccc..#..#', '#.....#.#.....#', '#.....#.#.....#', '#..#..ccc..#..#', '#..##.....##..#', '#.............#', '###############'],
    ['###############', '#......#......#', '#.cc...#...cc.#', '#......c......#', '#.###.....###.#', '#.###.....###.#', '#......c......#', '#.cc...#...cc.#', '#......#......#', '###############'],
    ['###############', '#.............#', '#.#.#.#.#.#.#.#', '#......c......#', '#.#c#.#.#.#c#.#', '#.#c#.#.#.#c#.#', '#......c......#', '#.#.#.#.#.#.#.#', '#.............#', '###############']
  ];

  /* storage: old keys, same formats */
  var store = {
    get: function (k, fb) {
      try { var v = localStorage.getItem('tank-duel:' + k); return v === null ? fb : JSON.parse(v); }
      catch (e) { return fb; }
    },
    set: function (k, v) { try { localStorage.setItem('tank-duel:' + k, JSON.stringify(v)); } catch (e) {} }
  };
  var level = Math.min(2, Math.max(0, store.get('level', 1) | 0));
  var muted = !!store.get('muted', false);
  var reduced = false;
  try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}

  /* audio: tiny WebAudio bleeps and noise, from code */
  var AC = null;
  function audio() {
    if (muted) return null;
    try {
      AC = AC || new (window.AudioContext || window.webkitAudioContext)();
      if (AC.state === 'suspended') AC.resume();
      return AC;
    } catch (e) { return null; }
  }
  function beep(freq, dur, type, vol, slide) {
    var ac = audio(); if (!ac) return;
    var o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime;
    o.type = type || 'square'; o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, slide), t + dur);
    g.gain.setValueAtTime(vol || 0.05, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(ac.destination); o.start(t); o.stop(t + dur);
  }
  function noise(dur, vol, freq) {
    var ac = audio(); if (!ac) return;
    var n = Math.max(1, Math.floor(ac.sampleRate * dur));
    var buf = ac.createBuffer(1, n, ac.sampleRate), d = buf.getChannelData(0);
    for (var i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
    var src = ac.createBufferSource(); src.buffer = buf;
    var f = ac.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = freq || 900;
    var g = ac.createGain(); g.gain.value = vol || 0.12;
    src.connect(f); f.connect(g); g.connect(ac.destination); src.start();
  }
  function sndFire() { noise(0.12, 0.12, 900); beep(140, 0.1, 'square', 0.05, 80); }
  function sndBounce() { beep(900, 0.03, 'triangle', 0.04); }
  function sndCrate() { noise(0.2, 0.1, 1200); }
  function sndHit() { noise(0.3, 0.15, 700); }
  function sndBoom() { noise(0.45, 0.18, 500); beep(90, 0.5, 'sawtooth', 0.08, 40); }
  function sndRound(win) { beep(win ? 784 : 330, 0.16, 'triangle', 0.06); setTimeout(function () { beep(win ? 1047 : 262, 0.22, 'triangle', 0.06); }, 130); }

  /* rng: Math.random in play, seeded in calibration sims */
  var rng = Math.random;
  function seeded(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      var t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function angDiff(a, b) { var d = b - a; while (d > Math.PI) d -= Math.PI * 2; while (d < -Math.PI) d += Math.PI * 2; return d; }

  /* ---------- state ---------- */
  var mode = null;             // 'cpu' | 'duo' | 'online' | 'sim'
  var phase = 'menu';          // 'count' | 'run' | 'roundover' | 'matchover'
  var grid = null, tanks = [], shells = [], predShells = [], tracks = [], parts = [];
  var wins = [0, 0], round = 1, mapIdx = 0, rid = 0, msg = '', msgSub = '';
  var countT = 0, roundT = 0, acc = 0, paused = false, matchCounted = false, shake = 0;
  var keys = {};
  var aim = null;              // mouse aim in arena cells (solo / online)
  var mouseFire = false;
  var sticks = [
    { on: false, dx: 0, dy: 0, id: null, fire: false },
    { on: false, dx: 0, dy: 0, id: null, fire: false }
  ];

  function names() {
    if (mode === 'duo') return ['Player 1', 'Player 2'];
    if (mode === 'online') return room && room.isHost ? ['You', 'Rival'] : ['Rival', 'You'];
    return ['You', 'CPU'];
  }
  function scoreLine() {
    var nm = names();
    return GLYPH[0] + ' ' + nm[0] + ' ' + wins[0] + ' – ' + wins[1] + ' ' + GLYPH[1] + ' ' + nm[1] + ' · Round ' + round;
  }
  function makeTank(i, y) {
    return {
      i: i, x: i === 0 ? 1.5 : GW - 1.5, y: y,
      a: i === 0 ? 0 : Math.PI, ta: i === 0 ? 0 : Math.PI,
      hp: 3, cd: i === 1 && mode === 'cpu' ? 1.2 : 0,
      cdTime: mode === 'cpu' && i === 1 ? CPU_CD[level] : HUMAN_CD,
      recoil: 0, odo: 0, vx: 0, vy: 0, think: 0, path: [], wobble: 0
    };
  }
  function setupRound(spawnY) {
    rid++;
    mapIdx = (round - 1) % MAPS.length;
    grid = MAPS[mapIdx].map(function (r) { return r.split(''); });
    var y0 = spawnY ? spawnY[0] : 4.5 + (rng() < 0.5 ? 0 : 1);
    var y1 = spawnY ? spawnY[1] : 4.5 + (rng() < 0.5 ? 0 : 1);
    tanks = [makeTank(0, y0), makeTank(1, y1)];
    shells = []; predShells = []; tracks = []; parts = [];
    msg = ''; msgSub = ''; roundT = 0; acc = 0;
    phase = mode === 'sim' ? 'run' : 'count';
    countT = 900;
    corr = { x: 0, y: 0, t: 0 };
    auth0 = null;
  }
  function startMatch(m) {
    mode = m;
    wins = [0, 0]; round = 1; matchCounted = false; paused = false;
    if (m === 'cpu') store.set('played', store.get('played', 0) + 1);
    setupRound();
    showStage();
    updateHud();
  }
  function solid(x, y) {
    var row = grid[Math.floor(y)];
    var c = row && row[Math.floor(x)];
    return c === '#' || c === 'c' || c === undefined;
  }
  function canBe(x, y) {
    var r = 0.34;
    return !solid(x - r, y - r) && !solid(x + r, y - r) && !solid(x - r, y + r) && !solid(x + r, y + r);
  }
  function drive(t, d, dt) {
    if (!d) { t.vx = 0; t.vy = 0; return; }
    var nx = t.x + Math.cos(t.a) * d, ny = t.y + Math.sin(t.a) * d;
    var ox = t.x, oy = t.y;
    if (canBe(nx, t.y)) t.x = nx;
    if (canBe(t.x, ny)) t.y = ny;
    if (dt > 0) { t.vx = (t.x - ox) / dt; t.vy = (t.y - oy) / dt; }
    t.odo += Math.abs(d);
    if (t.odo > 0.25) {
      t.odo = 0;
      if (mode !== 'sim') tracks.push({ x: t.x, y: t.y, a: t.a, t: 4 });
    }
  }
  function boom(x, y, col, n) {
    if (mode === 'sim' || reduced) n = Math.min(n, 6);
    for (var i = 0; i < n; i++) {
      var a = Math.random() * Math.PI * 2, v = 0.6 + Math.random() * 2.4;
      parts.push({ x: x, y: y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, t: 0, life: 0.35 + Math.random() * 0.4, col: col, r: 0.03 + Math.random() * 0.05 });
    }
  }
  function spawnShell(t, ta) {
    shells.push({
      x: t.x + Math.cos(ta) * 0.6, y: t.y + Math.sin(ta) * 0.6,
      vx: Math.cos(ta) * 7, vy: Math.sin(ta) * 7,
      bounces: 1, owner: t.i, life: 3
    });
  }
  function tryFire(t) {
    if (t.cd > 0 || phase !== 'run' || t.hp <= 0) return false;
    t.cd = t.cdTime;
    t.recoil = 0.15;
    spawnShell(t, t.ta);
    if (mode !== 'sim') sndFire();
    return true;
  }
  function los(a, b) {
    var d = Math.hypot(b.x - a.x, b.y - a.y), n = Math.ceil(d * 4);
    for (var k = 1; k < n; k++) {
      var t = k / n;
      if (solid(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t)) return false;
    }
    return true;
  }
  function pathTo(t, tx, ty) {
    var sx = Math.floor(t.x), sy = Math.floor(t.y), gx = Math.floor(tx), gy = Math.floor(ty);
    var prev = new Map([[sy * GW + sx, -1]]), q = [[sx, sy]];
    for (var k = 0; k < q.length; k++) {
      var x = q[k][0], y = q[k][1];
      if (x === gx && y === gy) break;
      var dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
      for (var j = 0; j < 4; j++) {
        var nx = x + dirs[j][0], ny = y + dirs[j][1], key = ny * GW + nx;
        if (prev.has(key) || solid(nx + 0.5, ny + 0.5)) continue;
        prev.set(key, y * GW + x); q.push([nx, ny]);
      }
    }
    var path = [], kk = gy * GW + gx;
    if (!prev.has(kk)) return [];
    while (kk !== -1 && kk !== sy * GW + sx) {
      path.unshift([kk % GW + 0.5, Math.floor(kk / GW) + 0.5]);
      kk = prev.get(kk);
    }
    return path;
  }
  /* computer brain: original numbers, level passed in for sims */
  function brain(t, enemy, dt, lvl) {
    t.vx = 0; t.vy = 0;
    t.think -= dt;
    var see = los(t, enemy);
    var want = Math.atan2(enemy.y - t.y, enemy.x - t.x);
    var err = [0.35, 0.12, 0.05][lvl];
    t.ta += angDiff(t.ta, want + (t.wobble || 0)) * Math.min(1, dt * [2.2, 4, 6][lvl]);
    if (t.think <= 0) {
      t.think = 0.6;
      t.wobble = (rng() * 2 - 1) * err;
      t.path = see ? [] : pathTo(t, enemy.x, enemy.y);
    }
    if (see && Math.abs(angDiff(t.ta, want)) < 0.12 && enemy.hp > 0) tryFire(t);
    var tgt = t.path && t.path[0];
    if (tgt) {
      if (Math.hypot(tgt[0] - t.x, tgt[1] - t.y) < 0.3) t.path.shift();
      else {
        var a = Math.atan2(tgt[1] - t.y, tgt[0] - t.x), d = angDiff(t.a, a);
        t.a += clamp(d * 5, -2.8, 2.8) * dt;
        if (Math.abs(d) < 0.6) drive(t, 2.2 * dt, dt);
      }
    } else if (see) {
      var side = want + Math.PI / 2 * (Math.sin(perfNow() * 0.0007 + t.x) > 0 ? 1 : -1);
      var d2 = angDiff(t.a, side);
      t.a += clamp(d2 * 4, -2.8, 2.8) * dt;
      if (Math.abs(d2) < 0.8) drive(t, 1.4 * dt, dt);
    }
  }
  function perfNow() { return mode === 'sim' ? simClock * 1000 : performance.now(); }
  var simClock = 0;

  /* ---------- human input ---------- */
  function localInput(i) {
    var inp = { mv: 0, rot: 0, sx: 0, sy: 0, stick: false, fire: false, turret: 0 };
    var st = sticks[i];
    if (st.on && Math.hypot(st.dx, st.dy) > 8) {
      inp.stick = true; inp.sx = st.dx; inp.sy = st.dy;
    }
    if (st.fire) inp.fire = true;
    if (mode === 'duo') {
      if (i === 0) {
        if (keys.KeyW) inp.mv = 1;
        if (keys.KeyS) inp.mv = -0.7;
        if (keys.KeyA) inp.rot = -1;
        if (keys.KeyD) inp.rot = 1;
        if (keys.KeyQ) inp.turret = -1;
        if (keys.KeyE) inp.turret = 1;
        if (keys.KeyF) inp.fire = true;
      } else {
        if (keys.ArrowUp) inp.mv = 1;
        if (keys.ArrowDown) inp.mv = -0.7;
        if (keys.ArrowLeft) inp.rot = -1;
        if (keys.ArrowRight) inp.rot = 1;
        if (keys.Comma) inp.turret = -1;
        if (keys.Period) inp.turret = 1;
        if (keys.Enter) inp.fire = true;
      }
    } else {
      if (keys.ArrowUp || keys.KeyW) inp.mv = 1;
      if (keys.ArrowDown || keys.KeyS) inp.mv = -0.7;
      if (keys.ArrowLeft || keys.KeyA) inp.rot = -1;
      if (keys.ArrowRight || keys.KeyD) inp.rot = 1;
      if (keys.Space || mouseFire) inp.fire = true;
    }
    return inp;
  }
  /* drive one human tank from an input sample; returns nothing.
   * Own tank: hull and turret react in this same step/frame. */
  function applyInput(t, inp, dt) {
    var mv = inp.mv, rot = inp.rot;
    if (inp.stick) {
      var m = Math.hypot(inp.sx, inp.sy);
      var want = Math.atan2(inp.sy, inp.sx), d = angDiff(t.a, want);
      rot = clamp(d * 4, -1, 1);
      mv = Math.abs(d) < 1.2 ? Math.min(1, m / 50) : 0;
    }
    var da = rot * 2.8 * dt;
    t.a += da;
    t.vx = 0; t.vy = 0;
    drive(t, mv * 2.6 * dt, dt);
    if (mode === 'duo') {
      t.ta += da + (inp.turret || 0) * 3 * dt;
    } else if (inp.ta != null && isFinite(inp.ta)) {
      t.ta = inp.ta;               // remote guest turret, sent as angle
    } else if (aim) {
      t.ta = Math.atan2(aim.y - t.y, aim.x - t.x);
    } else {
      /* keyboard only: turret swings back to the hull at a capped rate */
      var dd = angDiff(t.ta, t.a);
      t.ta += clamp(dd, -6 * dt, 6 * dt);
    }
  }

  /* ---------- shells ---------- */
  function stepShells(dt, authoritative) {
    for (var si = shells.length - 1; si >= 0; si--) {
      var s = shells[si];
      s.life -= dt;
      var nx = s.x + s.vx * dt, ny = s.y + s.vy * dt;
      if (solid(nx, ny)) {
        var cx = Math.floor(nx), cy = Math.floor(ny);
        var cell = grid[cy] && grid[cy][cx];
        if (cell === 'c') {
          if (authoritative) {
            grid[cy][cx] = '.';
            boom(cx + 0.5, cy + 0.5, '#c8954f', 18);
            sndCrate();
          }
          s.dead = true;
        } else if (s.bounces-- <= 0) {
          s.dead = true;
          if (authoritative) boom(s.x, s.y, '#ffd27a', 8);
        } else {
          if (solid(nx, s.y)) s.vx *= -1;
          if (solid(s.x, ny)) s.vy *= -1;
          if (authoritative && mode !== 'sim') sndBounce();
        }
      } else { s.x = nx; s.y = ny; }
      if (!s.dead && authoritative) {
        for (var ti = 0; ti < tanks.length; ti++) {
          var t = tanks[ti];
          if (t.hp > 0 && (t.i !== s.owner || s.bounces < 1) &&
              Math.hypot(t.x - s.x, t.y - s.y) < 0.42) {
            s.dead = true;
            t.hp--;
            boom(s.x, s.y, '#ff8a3a', 20);
            if (mode !== 'sim') { shake = Math.max(shake, 0.18); sndHit(); }
            if (t.hp <= 0) {
              boom(t.x, t.y, '#ff6a2a', 60);
              if (mode !== 'sim') { shake = Math.max(shake, 0.35); sndBoom(); }
              endRound(t.i === 0 ? 1 : 0);
            }
            break;
          }
        }
      }
      if (s.life <= 0) s.dead = true;
      if (s.dead) shells.splice(si, 1);
    }
  }
  function stepPredShells(dt) {
    for (var i = predShells.length - 1; i >= 0; i--) {
      var s = predShells[i];
      s.life -= dt; s.age += dt;
      var nx = s.x + s.vx * dt, ny = s.y + s.vy * dt;
      if (solid(nx, ny)) {
        var cx = Math.floor(nx), cy = Math.floor(ny);
        var cell = grid[cy] && grid[cy][cx];
        if (cell === 'c' || s.bounces-- <= 0) s.dead = true;
        else {
          if (solid(nx, s.y)) s.vx *= -1;
          if (solid(s.x, ny)) s.vy *= -1;
        }
      } else { s.x = nx; s.y = ny; }
      if (s.life <= 0 || s.age > 0.45) s.dead = true;
      if (s.dead) predShells.splice(i, 1);
    }
  }

  function endRound(w) {
    if (phase !== 'run') return;
    phase = 'roundover'; roundT = 0;
    wins[w]++;
    var nm = names();
    msg = mode !== 'duo' && nm[w] === 'You' ? 'Round won!' :
      mode !== 'duo' && nm[w] !== 'You' ? 'Round lost' : nm[w] + ' wins the round';
    msgSub = scoreLine();
    if (mode !== 'sim') sndRound(nm[w] === 'You');
    updateHud();
    if (mode === 'online' && room && room.isHost && net) {
      net.event('round', { k: 'round', w: w, wins: wins.slice(), rid: rid });
    }
  }
  function matchWinner() {
    for (var i = 0; i < 2; i++) if (wins[i] >= WIN_ROUNDS) return i;
    return -1;
  }
  function nextRoundOrMatch() {
    if (matchWinner() >= 0) { endMatch(); return; }
    round++;
    setupRound();
    updateHud();
    if (mode === 'online' && room && room.isHost && net) {
      net.event('setup', setupPayload());
    }
  }
  function endMatch() {
    if (phase === 'matchover') return;
    phase = 'matchover';
    var w = matchWinner(), nm = names();
    if (mode === 'cpu' && !matchCounted) {
      matchCounted = true;
      var st = store.get('stats', { w: 0, g: 0 });
      st.g++; if (w === 0) st.w++;
      store.set('stats', st);
      updateRecord();
    }
    var title = nm[w] === 'You' ? 'Victory!' : mode === 'duo' ? nm[w] + ' wins!' : 'Defeated';
    var text = 'Final score — ' + scoreLine() + '.';
    if (mode === 'online') {
      againMe = againPeer = false;
      showOverlay('Online duel', title, text, 'Rematch', function () {
        againMe = true;
        ovPrimary.textContent = againPeer ? 'Starting…' : 'Waiting for rival…';
        if (net) net.event('again', { k: 'again' });
        if (room && room.isHost && againPeer) hostRematch();
      });
    } else {
      showOverlay(mode === 'duo' ? '2 players' : 'vs Computer · ' + LEVELS[level], title, text, 'Play again', function () {
        hideOverlay(); startMatch(mode);
      });
    }
  }

  /* ---------- simulation step (fixed 120/s) ---------- */
  var guestInp = null;         // host: latest guest input sample
  function step(dt) {
    if (!grid || phase !== 'run') return;
    var i, t;
    for (i = 0; i < tanks.length; i++) {
      t = tanks[i];
      t.cd -= dt;
      t.recoil = Math.max(0, t.recoil - dt);
    }
    if (mode === 'sim') {
      if (tanks[0].hp > 0) brain(tanks[0], tanks[1], dt, simLevels[0]);
      if (tanks[1].hp > 0) brain(tanks[1], tanks[0], dt, simLevels[1]);
      stepShells(dt, true);
      return;
    }
    if (mode === 'online' && room && !room.isHost) {
      /* guest: predict my own tank with the same physics, shells visual */
      t = tanks[1];
      if (t.hp > 0) {
        var inp = localInput(0);
        applyInput(t, inp, dt);
        if (inp.fire) guestFire();
      }
      stepShells(dt, false);
      stepPredShells(dt);
      return;
    }
    /* authoritative: cpu, duo, online host */
    if (tanks[0].hp > 0) {
      var in0 = localInput(0);
      applyInput(tanks[0], in0, dt);
      if (in0.fire) tryFire(tanks[0]);
    }
    if (tanks[1].hp > 0) {
      if (mode === 'cpu') brain(tanks[1], tanks[0], dt, level);
      else if (mode === 'duo') {
        var in1 = localInput(1);
        applyInput(tanks[1], in1, dt);
        if (in1.fire) tryFire(tanks[1]);
      } else if (mode === 'online' && guestInp) {
        applyInput(tanks[1], guestInp, dt);
      }
    }
    stepShells(dt, true);
  }
  var simLevels = [1, 1];

  /* calibration: computer vs computer with the real brain/physics */
  function simMatch(l0, l1, seed) {
    var saved = {
      mode: mode, phase: phase, grid: grid, tanks: tanks, shells: shells,
      wins: wins, round: round, mapIdx: mapIdx, rid: rid, msg: msg,
      tracks: tracks, parts: parts, rng: rng, simClock: simClock
    };
    mode = 'sim'; simLevels = [l0, l1];
    rng = seeded(seed); simClock = 0;
    wins = [0, 0]; round = 1;
    var replays = 0;
    while (matchWinner() < 0 && replays < 12) {
      setupRound();
      tanks[0].cdTime = CPU_CD[l0]; tanks[1].cdTime = CPU_CD[l1];
      tanks[0].cd = 0.6; tanks[1].cd = 0.6;
      var t = 0;
      while (phase === 'run' && t < 120) {
        step(1 / 60);
        simClock += 1 / 60; t += 1 / 60;
      }
      if (phase === 'run') {           // stalemate cap: more armour wins
        if (tanks[0].hp === tanks[1].hp) { replays++; continue; }
        endRound(tanks[0].hp > tanks[1].hp ? 0 : 1);
      }
      if (matchWinner() < 0) round++;
    }
    var out = { winner: matchWinner(), wins: wins.slice(), seconds: Math.round(simClock) };
    mode = saved.mode; phase = saved.phase; grid = saved.grid; tanks = saved.tanks;
    shells = saved.shells; wins = saved.wins; round = saved.round;
    mapIdx = saved.mapIdx; rid = saved.rid; msg = saved.msg;
    tracks = saved.tracks; parts = saved.parts; rng = saved.rng; simClock = saved.simClock;
    return out;
  }

  /* ---------- online ---------- */
  var room = null, net = null;
  var againMe = false, againPeer = false, waitShown = false;
  var auth0 = null;            // guest: last authoritative rival tank + age
  var corr = { x: 0, y: 0, t: 0 };  // guest: own-tank correction glide
  function setupPayload() {
    return {
      k: 'setup', rid: rid, round: round, wins: wins.slice(),
      cd: Math.round(countT), spawn: [tanks[0].y, tanks[1].y]
    };
  }
  function cratesList() {
    var out = [];
    for (var y = 0; y < GH; y++) for (var x = 0; x < GW; x++) {
      if (grid[y][x] === 'c') out.push(y * GW + x);
    }
    return out;
  }
  function hostState() {
    return {
      ph: phase, rid: rid, round: round, wins: wins.slice(),
      cd: Math.round(countT), cr: cratesList(),
      t: tanks.map(function (t) {
        return [r3(t.x), r3(t.y), r3(t.a), r3(t.ta), t.hp, r3(t.vx), r3(t.vy)];
      }),
      sh: shells.map(function (s) {
        return [r3(s.x), r3(s.y), r3(s.vx), r3(s.vy), s.bounces, s.owner];
      })
    };
  }
  function r3(v) { return Math.round(v * 1000) / 1000; }
  function guestInputSample() {
    var inp = localInput(0);
    var t = tanks[1];
    return {
      inp: {
        mv: inp.mv, rot: inp.rot, stick: inp.stick,
        sx: Math.round(inp.sx), sy: Math.round(inp.sy),
        ta: t ? r3(aim ? Math.atan2(aim.y - t.y, aim.x - t.x) : t.ta) : 0
      }
    };
  }
  function guestFire() {
    var t = tanks[1];
    if (!t || t.cd > 0 || phase !== 'run' || t.hp <= 0) return;
    t.cd = HUMAN_CD;
    t.recoil = 0.15;
    predShells.push({
      x: t.x + Math.cos(t.ta) * 0.6, y: t.y + Math.sin(t.ta) * 0.6,
      vx: Math.cos(t.ta) * 7, vy: Math.sin(t.ta) * 7,
      bounces: 1, owner: 1, life: 3, age: 0
    });
    sndFire();
    if (net) net.event('fire', { k: 'fire', ta: r3(t.ta), rid: rid });
  }
  function guestApplyState(p, age) {
    if (!p || mode !== 'online' || !room || room.isHost || !p.t) return;
    if (waitShown) { waitShown = false; hideOverlay(); }
    if (p.rid !== rid) {
      /* new round on the host (setup event normally beats the state) */
      round = p.round; wins = p.wins.slice();
      setupRound([p.t[0][1], p.t[1][1]]);
      rid = p.rid;
    }
    round = p.round; wins = p.wins.slice();
    /* crates: authoritative */
    var keep = {};
    (p.cr || []).forEach(function (idx) { keep[idx] = true; });
    for (var y = 0; y < GH; y++) for (var x = 0; x < GW; x++) {
      if (grid[y][x] === 'c' && !keep[y * GW + x]) grid[y][x] = '.';
    }
    var ageS = Math.min(age, 250) / 1000;
    /* rival tank: authoritative + velocity, extrapolated when drawn */
    auth0 = {
      x: p.t[0][0], y: p.t[0][1], a: p.t[0][2], ta: p.t[0][3],
      hp: p.t[0][4], vx: p.t[0][5], vy: p.t[0][6],
      at: performance.now() - age
    };
    tanks[0].a = auth0.a; tanks[0].ta = auth0.ta; tanks[0].hp = auth0.hp;
    tanks[0].vx = auth0.vx; tanks[0].vy = auth0.vy;
    /* my tank: reconcile prediction with authoritative position */
    var me = tanks[1];
    var ax = p.t[1][0] + p.t[1][5] * ageS, ay = p.t[1][1] + p.t[1][6] * ageS;
    var err = Math.hypot(ax - me.x, ay - me.y);
    if (err > 0.6) { me.x = ax; me.y = ay; corr = { x: 0, y: 0, t: 0 }; }
    else if (err > 0.02) { corr = { x: ax - me.x, y: ay - me.y, t: 80 }; }
    me.hp = p.t[1][4];
    /* shells: authoritative, advanced by the true age, then predicted */
    shells = (p.sh || []).map(function (s) {
      return { x: s[0], y: s[1], vx: s[2], vy: s[3], bounces: s[4], owner: s[5], life: 3 };
    });
    var adv = ageS;
    while (adv > 0) { var h = Math.min(adv, STEP); stepShells(h, false); adv -= h; }
    /* my predicted shell is replaced by the authoritative one */
    if (predShells.length && shells.some(function (s) { return s.owner === 1; })) {
      predShells = predShells.filter(function (s) { return s.age < 0.05; });
    }
    if (p.ph === 'count' && phase !== 'matchover') {
      phase = 'count';
      countT = Math.max(0, (p.cd || 900) - age);
    } else if (p.ph === 'run' && phase === 'count') {
      phase = 'run';
    } else if (p.ph === 'matchover' && phase !== 'matchover') {
      endMatch();
    }
    updateHud();
  }
  function drawPos(i) {
    var t = tanks[i];
    if (!t) return [0, 0];
    if (mode === 'online' && room && !room.isHost) {
      if (i === 0 && auth0) {
        var ext = Math.min(100, Math.max(0, performance.now() - auth0.at)) / 1000;
        return [auth0.x + auth0.vx * ext, auth0.y + auth0.vy * ext];
      }
      if (i === 1 && corr.t > 0) {
        var k = corr.t / 80;
        return [t.x + corr.x * k, t.y + corr.y * k];
      }
    }
    return [t.x, t.y];
  }
  function onNetEvent(type, d, age) {
    if (mode !== 'online' || !room) return;
    if (type === 'fire' && room.isHost) {
      var t = tanks[1];
      if (d && d.rid === rid && phase === 'run' && t.hp > 0 && isFinite(d.ta)) {
        if (t.cd <= 0.06) { t.ta = d.ta; t.cd = Math.max(t.cd, 0); tryFire(t); }
      }
    } else if (type === 'setup' && !room.isHost) {
      againMe = againPeer = false;
      round = d.round; wins = (d.wins || [0, 0]).slice();
      setupRound(d.spawn);
      rid = d.rid;
      countT = Math.max(150, (d.cd || 900) - age);
      hideOverlay(); showStage(); updateHud();
    } else if (type === 'round' && !room.isHost) {
      wins = d.wins.slice();
      var nm = names();
      msg = nm[d.w] === 'You' ? 'Round won!' : 'Round lost';
      msgSub = scoreLine();
      phase = 'roundover'; roundT = 0;
      sndRound(d.w === 1);
      updateHud();
      if (matchWinner() >= 0) {
        setTimeout(function () { if (mode === 'online' && phase === 'roundover') endMatch(); }, 1600);
      }
    } else if (type === 'again') {
      againPeer = true;
      if (room.isHost && againMe) hostRematch();
      else if (phase === 'matchover') ovPrimary.textContent = 'Rematch — rival is ready!';
    }
  }
  function hostRematch() {
    againMe = againPeer = false;
    hideOverlay();
    startMatch('online');
    if (net) net.event('setup', setupPayload());
  }
  function leaveOnline() {
    if (net) { try { net.destroy(); } catch (e) {} net = null; }
    if (room) { try { room.leave(); } catch (e) {} room = null; }
    guestInp = null; auth0 = null;
    $('ping').classList.add('hidden');
  }
  function startOnline(r) {
    room = r;
    againMe = againPeer = false; waitShown = false; guestInp = null;
    startMatch('online');
    $('ping').classList.remove('hidden');
    net = window.PewPlayNet.create(room, {
      pingEl: $('ping'),
      getState: function () { return room.isHost ? hostState() : guestInputSample(); },
      onState: function (p, age) {
        if (room.isHost) { if (p && p.inp) guestInp = p.inp; }
        else guestApplyState(p, age);
      },
      onEvent: onNetEvent
    });
    net.probe('p0', function () { return drawPos(0); });
    net.probe('p1', function () { return drawPos(1); });
    net.probe('p0a', function () { return tanks[0] ? tanks[0].a : null; });
    net.probe('p1a', function () { return tanks[1] ? tanks[1].a : null; });
    net.probe('p0t', function () { return tanks[0] ? tanks[0].ta : null; });
    net.probe('p1t', function () { return tanks[1] ? tanks[1].ta : null; });
    net.probe('ball', function () {
      var s = shells[0] || predShells[0];
      return s ? [s.x, s.y] : drawPos(1);
    });
    room.on('player-left', function () {
      if (mode === 'online' && phase !== 'matchover') {
        phase = 'matchover';
        showOverlay('Online duel', 'Your rival left', 'The match ended early. Head back and find a new rival!', 'Main menu', openMenu);
      }
    });
    room.on('closed', function () {
      if (mode === 'online' && phase !== 'matchover') {
        phase = 'matchover';
        showOverlay('Online duel', 'Match closed', 'The host closed the match.', 'Main menu', openMenu);
      }
    });
    if (room.isHost) net.event('setup', setupPayload());
  }

  /* ---------- drawing ---------- */
  var canvas = $('game'), ctx = canvas.getContext('2d');
  var geo = { c: 10, x0: 0, y0: 0, w: 0, h: 0, dpr: 1 };
  function isDark() { return document.documentElement.getAttribute('data-theme') === 'dark'; }
  function resize() {
    var r = canvas.parentElement.getBoundingClientRect();
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.max(50, Math.round(r.width * dpr));
    canvas.height = Math.max(50, Math.round(r.height * dpr));
    var c = Math.min(r.width / GW, r.height / GH);
    geo = { c: c, x0: (r.width - c * GW) / 2, y0: (r.height - c * GH) / 2, w: r.width, h: r.height, dpr: dpr };
  }
  window.addEventListener('resize', resize);
  var FLOORS = [
    { light: ['#dec48f', '#d3b67e'], dark: ['#8a744a', '#7d6842'] },   // desert
    { light: ['#86b45c', '#7aa653'], dark: ['#416231', '#39572b'] },   // grass
    { light: ['#918b80', '#857f74'], dark: ['#403d38', '#38352f'] }    // stone
  ];
  function drawTank(t, pos) {
    var c = geo.c, dark = isDark();
    var px = geo.x0 + pos[0] * c, py = geo.y0 + pos[1] * c;
    ctx.save();
    ctx.translate(px, py);
    ctx.fillStyle = 'rgba(0,0,0,.28)';
    ctx.beginPath(); ctx.ellipse(2, c * 0.1, c * 0.42, c * 0.34, 0, 0, 7); ctx.fill();
    ctx.rotate(t.a);
    /* tracks */
    ctx.fillStyle = '#2a2a2e';
    [-1, 1].forEach(function (sd) {
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(-c * 0.4, sd * c * 0.3 - c * 0.1, c * 0.8, c * 0.2, c * 0.06);
      else ctx.rect(-c * 0.4, sd * c * 0.3 - c * 0.1, c * 0.8, c * 0.2);
      ctx.fill();
    });
    ctx.strokeStyle = '#55555e'; ctx.lineWidth = Math.max(1, c * 0.02);
    var off = ((t.odo || 0) * 40) % 6;
    [-1, 1].forEach(function (sd) {
      for (var k = -c * 0.38 + off; k < c * 0.38; k += 6) {
        ctx.beginPath();
        ctx.moveTo(k, sd * c * 0.3 - c * 0.1);
        ctx.lineTo(k, sd * c * 0.3 + c * 0.1);
        ctx.stroke();
      }
    });
    /* hull */
    ctx.fillStyle = COL[t.i];
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(-c * 0.34, -c * 0.22, c * 0.68, c * 0.44, c * 0.08);
    else ctx.rect(-c * 0.34, -c * 0.22, c * 0.68, c * 0.44);
    ctx.fill();
    ctx.strokeStyle = COL_D[t.i]; ctx.lineWidth = Math.max(1.2, c * 0.03); ctx.stroke();
    /* badge: round for tank 0, square for tank 1 (never colour alone) */
    ctx.fillStyle = '#ffffff';
    if (t.i === 0) { ctx.beginPath(); ctx.arc(-c * 0.22, 0, c * 0.07, 0, 7); ctx.fill(); }
    else ctx.fillRect(-c * 0.29, -c * 0.07, c * 0.14, c * 0.14);
    ctx.rotate(t.ta - t.a);
    var rc = (t.recoil || 0) * c * 0.8;
    ctx.fillStyle = '#3a3a40';
    ctx.fillRect(c * 0.05 - rc, -c * 0.05, c * 0.48, c * 0.1);
    ctx.fillStyle = COL_D[t.i];
    ctx.beginPath(); ctx.arc(0, 0, c * 0.17, 0, 7); ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,.35)'; ctx.stroke();
    ctx.restore();
    /* armour pips */
    for (var k = 0; k < 3; k++) {
      ctx.fillStyle = k < t.hp ? COL[t.i] : (dark ? 'rgba(255,255,255,.25)' : 'rgba(0,0,0,.3)');
      ctx.fillRect(px - c * 0.3 + k * c * 0.21, py - c * 0.62, c * 0.18, Math.max(3, c * 0.07));
    }
  }
  function draw() {
    if (!grid) return;
    var dark = isDark(), c = geo.c, x0 = geo.x0, y0 = geo.y0;
    ctx.setTransform(geo.dpr, 0, 0, geo.dpr, 0, 0);
    ctx.clearRect(0, 0, geo.w, geo.h);
    if (shake > 0 && !reduced) {
      ctx.translate((Math.random() - 0.5) * shake * 14, (Math.random() - 0.5) * shake * 14);
    }
    var floor = FLOORS[mapIdx][dark ? 'dark' : 'light'];
    for (var y = 0; y < GH; y++) for (var x = 0; x < GW; x++) {
      ctx.fillStyle = floor[(x + y) % 2];
      ctx.fillRect(x0 + x * c, y0 + y * c, c + 1, c + 1);
    }
    /* track marks */
    tracks.forEach(function (tr) {
      ctx.save();
      ctx.translate(x0 + tr.x * c, y0 + tr.y * c);
      ctx.rotate(tr.a);
      ctx.fillStyle = 'rgba(40,30,20,' + (0.14 * tr.t / 4) + ')';
      ctx.fillRect(-2, -c * 0.38, 4, c * 0.16);
      ctx.fillRect(-2, c * 0.22, 4, c * 0.16);
      ctx.restore();
    });
    for (y = 0; y < GH; y++) for (x = 0; x < GW; x++) {
      var ch = grid[y][x];
      if (ch === '.') continue;
      var X = x0 + x * c, Y = y0 + y * c;
      if (ch === '#') {
        ctx.fillStyle = dark ? '#5b564e' : '#7a746a';
        ctx.fillRect(X, Y, c, c);
        ctx.fillStyle = dark ? '#716c63' : '#98938a';
        ctx.fillRect(X, Y, c, Math.max(2, c * 0.14));
        ctx.strokeStyle = 'rgba(0,0,0,.3)';
        ctx.lineWidth = 1;
        ctx.strokeRect(X + 0.5, Y + 0.5, c - 1, c - 1);
        ctx.beginPath();
        ctx.moveTo(X + c * 0.5, Y + c * 0.14);
        ctx.lineTo(X + c * 0.5, Y + c);
        ctx.stroke();
      } else {
        ctx.fillStyle = dark ? '#9a6a34' : '#b8813f';
        ctx.fillRect(X + 2, Y + 2, c - 4, c - 4);
        ctx.strokeStyle = '#5a3412'; ctx.lineWidth = Math.max(1.5, c * 0.04);
        ctx.strokeRect(X + 3, Y + 3, c - 6, c - 6);
        ctx.beginPath();
        ctx.moveTo(X + 4, Y + 4); ctx.lineTo(X + c - 4, Y + c - 4);
        ctx.moveTo(X + c - 4, Y + 4); ctx.lineTo(X + 4, Y + c - 4);
        ctx.stroke();
      }
    }
    /* aim dots for the mouse turret */
    var myIdx = mode === 'online' && room && !room.isHost ? 1 : 0;
    if (aim && mode !== 'duo' && phase === 'run' && tanks[myIdx] && tanks[myIdx].hp > 0) {
      var mp = drawPos(myIdx), mt = tanks[myIdx];
      ctx.fillStyle = dark ? 'rgba(255,255,255,.55)' : 'rgba(22,22,34,.45)';
      for (var k = 1; k <= 3; k++) {
        var d = 0.75 + k * 0.28;
        ctx.beginPath();
        ctx.arc(x0 + (mp[0] + Math.cos(mt.ta) * d) * c, y0 + (mp[1] + Math.sin(mt.ta) * d) * c, Math.max(1.6, c * 0.035), 0, 7);
        ctx.fill();
      }
    }
    tanks.forEach(function (t) { if (t.hp > 0) drawTank(t, drawPos(t.i)); });
    shells.concat(predShells).forEach(function (s) {
      ctx.strokeStyle = 'rgba(255,210,122,.75)';
      ctx.lineWidth = Math.max(2, c * 0.05);
      ctx.beginPath();
      ctx.moveTo(x0 + (s.x - s.vx * 0.045) * c, y0 + (s.y - s.vy * 0.045) * c);
      ctx.lineTo(x0 + s.x * c, y0 + s.y * c);
      ctx.stroke();
      ctx.fillStyle = '#2e2e34';
      ctx.beginPath(); ctx.arc(x0 + s.x * c, y0 + s.y * c, Math.max(2.5, c * 0.07), 0, 7); ctx.fill();
    });
    parts.forEach(function (p) {
      ctx.globalAlpha = Math.max(0, 1 - p.t / p.life);
      ctx.fillStyle = p.col;
      ctx.beginPath(); ctx.arc(x0 + p.x * c, y0 + p.y * c, Math.max(1.5, p.r * c), 0, 7); ctx.fill();
    });
    ctx.globalAlpha = 1;
    ctx.strokeStyle = dark ? 'rgba(255,255,255,.25)' : 'rgba(22,22,34,.3)';
    ctx.lineWidth = 2;
    ctx.strokeRect(x0, y0, c * GW, c * GH);
    /* centre messages */
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    var cx = x0 + c * GW / 2, cy = y0 + c * GH / 2;
    if (phase === 'count') {
      banner(cx, cy, c, 'Round ' + round,
        mode === 'duo' ? 'Player 1 W A S D + F · Player 2 arrows + Enter'
          : 'Drive with arrows or W A S D, aim with the mouse');
    } else if (phase === 'roundover' && msg) {
      banner(cx, cy, c, msg, msgSub);
    }
  }
  function banner(cx, cy, c, big, small) {
    var dark = isDark();
    ctx.fillStyle = dark ? 'rgba(10,10,16,.68)' : 'rgba(255,255,255,.72)';
    ctx.fillRect(geo.x0, cy - c * 1.05, c * GW, c * 2.1);
    ctx.fillStyle = dark ? '#ffffff' : '#161622';
    ctx.font = '900 ' + Math.round(Math.min(40, c * 0.85)) + 'px system-ui, sans-serif';
    ctx.fillText(big, cx, cy - c * 0.32);
    ctx.font = '700 ' + Math.round(Math.max(12, Math.min(16, c * 0.34))) + 'px system-ui, sans-serif';
    ctx.fillStyle = dark ? 'rgba(255,255,255,.85)' : 'rgba(22,22,34,.8)';
    ctx.fillText(small, cx, cy + c * 0.45);
  }

  /* ---------- main loop: fixed-step simulation ---------- */
  var lastFrame = performance.now();
  function frame(now) {
    requestAnimationFrame(frame);
    var dt = Math.min(0.1, (now - lastFrame) / 1000);
    lastFrame = now;
    if (net && mode === 'online') net.frame(dt);
    if (!mode) return;
    if (corr.t > 0) corr.t = Math.max(0, corr.t - dt * 1000);
    shake = Math.max(0, shake - dt);
    parts = parts.filter(function (p) {
      p.t += dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 3 * dt;
      return p.t < p.life;
    });
    tracks = tracks.filter(function (tr) { return (tr.t -= dt) > 0; });
    if (!paused) {
      if (phase === 'count') {
        countT -= dt * 1000;
        if (countT <= 0) { phase = 'run'; acc = 0; beep(1047, 0.12, 'triangle', 0.05); }
      } else if (phase === 'run') {
        acc += dt;
        var guard = 0;
        while (acc >= STEP && phase === 'run' && guard++ < 24) {
          acc -= STEP;
          step(STEP);
        }
        if (acc > STEP * 8) acc = 0;
      } else if (phase === 'roundover') {
        roundT += dt;
        var guestOnline = mode === 'online' && room && !room.isHost;
        if (!guestOnline && roundT > 2) nextRoundOrMatch();
      }
    }
    if (mode === 'online' && net && phase !== 'matchover') {
      var silence = net.silence();
      if (silence > 15000) {
        phase = 'matchover';
        showOverlay('Online duel', 'Connection lost', 'No word from your rival for 15 seconds, so the match ended.', 'Main menu', openMenu);
      } else if (silence > 4000 && !waitShown && phase === 'run') {
        waitShown = true;
        showOverlay('Online duel', 'Waiting for your rival…', 'The connection went quiet. The arena keeps running.', 'Keep waiting', function () {
          waitShown = false; hideOverlay();
        });
      }
    }
    draw();
  }
  requestAnimationFrame(frame);

  /* ---------- shell / HUD / overlay ---------- */
  var startEl = $('start'), hudEl = $('hud'), stageEl = $('stage'), touchEl = $('touch');
  var overlay = $('overlay'), ovTitle = $('ov-title'), ovName = $('ov-name'), ovText = $('ov-text');
  var ovPrimary = $('ov-primary'), ovSecondary = $('ov-secondary');
  var primaryFn = null;
  function showOverlay(eyebrow, title, text, primaryLabel, fn) {
    ovTitle.textContent = eyebrow;
    ovName.textContent = title;
    ovText.textContent = text;
    ovPrimary.textContent = primaryLabel;
    primaryFn = fn;
    overlay.classList.remove('hidden');
    ovPrimary.focus();
  }
  function hideOverlay() { overlay.classList.add('hidden'); }
  ovPrimary.addEventListener('click', function () { ovPrimary.blur(); if (primaryFn) primaryFn(); });
  ovSecondary.addEventListener('click', function () { ovSecondary.blur(); openMenu(); });
  function updateHud() { $('hud-score').textContent = scoreLine(); }
  function showStage() {
    startEl.classList.add('hidden');
    hudEl.classList.remove('hidden');
    stageEl.classList.remove('hidden');
    touchEl.classList.remove('hidden');
    touchEl.classList.toggle('solo', mode !== 'duo');
    $('pad-p1-label').textContent = mode === 'duo' ? 'Player 1' : 'You';
    $('btn-pause').classList.remove('hidden');
    $('hud-mode').textContent = mode === 'cpu' ? 'vs Computer · ' + LEVELS[level]
      : mode === 'duo' ? '2 players' : 'Online duel';
    resize();
  }
  function openMenu() {
    leaveOnline();
    mode = null; phase = 'menu'; paused = false;
    keys = {}; mouseFire = false;
    sticks.forEach(function (s) { s.on = false; s.fire = false; });
    hideOverlay();
    hudEl.classList.add('hidden');
    stageEl.classList.add('hidden');
    touchEl.classList.add('hidden');
    startEl.classList.remove('hidden');
    $('btn-pause').classList.add('hidden');
    updateRecord();
  }
  function updateRecord() {
    var st = store.get('stats', { w: 0, g: 0 });
    $('record').textContent = st.g
      ? 'Duels vs computer: ' + st.w + ' won of ' + st.g + ' played.'
      : 'First to win 3 rounds takes the duel.';
  }
  function togglePause() {
    if (!mode || phase === 'matchover') return;
    if (mode === 'online') {
      showOverlay('Online duel', 'Paused view', 'The arena keeps running online — your rival is still driving!', 'Back to the arena', hideOverlay);
      return;
    }
    if (paused) { paused = false; hideOverlay(); return; }
    paused = true;
    showOverlay('Paused', 'Take a breath', 'Score — ' + scoreLine() + '. Resume when you are ready.', 'Resume', function () {
      paused = false; hideOverlay();
    });
  }
  $('btn-pause').addEventListener('click', function () { this.blur(); togglePause(); });
  var hiddenAt = 0;
  document.addEventListener('visibilitychange', function () {
    if (document.hidden && mode && mode !== 'online' && phase === 'run' && !paused) togglePause();
    if (document.hidden) hiddenAt = performance.now();
    else if (hiddenAt && performance.now() - hiddenAt > 15000 && room) openMenu();
    if (!document.hidden) hiddenAt = 0;
  });
  window.addEventListener('pagehide', function () { if (room) { try { room.leave(); } catch (e) {} } });

  /* ---------- input devices ---------- */
  function fireNow(i) {
    if (!mode || paused || phase !== 'run') return;
    var t = tanks[i];
    if (!t || t.hp <= 0) return;
    if (mode === 'online' && room && !room.isHost) {
      if (i === 1) {
        if (aim) t.ta = Math.atan2(aim.y - t.y, aim.x - t.x);
        guestFire();
      }
      return;
    }
    if (mode !== 'duo' && i === 0 && aim) t.ta = Math.atan2(aim.y - t.y, aim.x - t.x);
    tryFire(t);
  }
  document.addEventListener('keydown', function (e) {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.code === 'Escape' || e.code === 'KeyP') {
      if (mode && phase !== 'menu') { e.preventDefault(); togglePause(); }
      return;
    }
    if (e.code === 'KeyM') { toggleSound(); return; }
    if (/^(Arrow|Space)/.test(e.code) || (mode === 'duo' && e.code === 'Enter')) e.preventDefault();
    keys[e.code] = true;
    if (!e.repeat) {
      if (mode === 'duo' && e.code === 'KeyF') fireNow(0);
      else if (mode === 'duo' && e.code === 'Enter') fireNow(1);
      else if (mode !== 'duo' && e.code === 'Space') {
        fireNow(mode === 'online' && room && !room.isHost ? 1 : 0);
      }
    }
  });
  document.addEventListener('keyup', function (e) { keys[e.code] = false; });
  window.addEventListener('blur', function () { keys = {}; mouseFire = false; });
  function canvasCell(e) {
    var r = canvas.getBoundingClientRect();
    return {
      x: (e.clientX - r.left - geo.x0) / geo.c,
      y: (e.clientY - r.top - geo.y0) / geo.c
    };
  }
  canvas.addEventListener('pointermove', function (e) {
    if (e.pointerType === 'mouse' && mode !== 'duo') aim = canvasCell(e);
  });
  canvas.addEventListener('pointerdown', function (e) {
    if (!mode || paused || phase !== 'run') return;
    if (e.pointerType === 'mouse') {
      if (mode !== 'duo') {
        aim = canvasCell(e); mouseFire = true;
        fireNow(mode === 'online' && room && !room.isHost ? 1 : 0);
      }
    } else if (mode !== 'duo') {
      /* tap the arena: aim there and fire (original touch behaviour) */
      aim = canvasCell(e);
      var myIdx = mode === 'online' && room && !room.isHost ? 1 : 0;
      var t = tanks[myIdx];
      if (t && t.hp > 0) {
        t.ta = Math.atan2(aim.y - t.y, aim.x - t.x);
        if (mode === 'online' && room && !room.isHost) guestFire();
        else tryFire(t);
      }
    }
  });
  window.addEventListener('pointerup', function () { mouseFire = false; });
  canvas.addEventListener('pointercancel', function () { mouseFire = false; });

  /* touch sticks + fire buttons */
  function wirePad(i) {
    var stickEl = $(i === 0 ? 'stick-p1' : 'stick-p2');
    var knob = stickEl.querySelector('.knob');
    var fireEl = $(i === 0 ? 'fire-p1' : 'fire-p2');
    function setKnob(dx, dy) {
      knob.style.transform = 'translate(calc(-50% + ' + dx + 'px), calc(-50% + ' + dy + 'px))';
    }
    stickEl.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      stickEl.setPointerCapture(e.pointerId);
      var r = stickEl.getBoundingClientRect();
      sticks[i].on = true; sticks[i].id = e.pointerId;
      sticks[i].cx = r.left + r.width / 2; sticks[i].cy = r.top + r.height / 2;
      sticks[i].dx = e.clientX - sticks[i].cx;
      sticks[i].dy = e.clientY - sticks[i].cy;
      setKnob(clamp(sticks[i].dx, -30, 30), clamp(sticks[i].dy, -30, 30));
    });
    stickEl.addEventListener('pointermove', function (e) {
      if (!sticks[i].on || e.pointerId !== sticks[i].id) return;
      sticks[i].dx = e.clientX - sticks[i].cx;
      sticks[i].dy = e.clientY - sticks[i].cy;
      setKnob(clamp(sticks[i].dx, -30, 30), clamp(sticks[i].dy, -30, 30));
    });
    function endStick(e) {
      if (e.pointerId !== sticks[i].id) return;
      sticks[i].on = false; sticks[i].id = null; sticks[i].dx = sticks[i].dy = 0;
      setKnob(0, 0);
    }
    stickEl.addEventListener('pointerup', endStick);
    stickEl.addEventListener('pointercancel', endStick);
    fireEl.addEventListener('pointerdown', function (e) {
      e.preventDefault(); fireEl.blur();
      try { fireEl.setPointerCapture(e.pointerId); } catch (err) {}
      sticks[i].fire = true;
    });
    ['pointerup', 'pointercancel'].forEach(function (ev) {
      fireEl.addEventListener(ev, function () { sticks[i].fire = false; });
    });
  }
  wirePad(0); wirePad(1);

  /* ---------- start screen wiring ---------- */
  function syncSegs() {
    document.querySelectorAll('.seg-btn.lvl').forEach(function (b) {
      b.setAttribute('aria-pressed', String(+b.dataset.level === level));
    });
  }
  document.querySelectorAll('.seg-btn.lvl').forEach(function (b) {
    b.addEventListener('click', function () {
      level = +b.dataset.level; store.set('level', level); syncSegs(); b.blur();
    });
  });
  $('btn-cpu').addEventListener('click', function () { this.blur(); startMatch('cpu'); });
  $('btn-duo').addEventListener('click', function () { this.blur(); startMatch('duo'); });
  $('btn-online').addEventListener('click', function () {
    this.blur();
    if (!window.PewPlayLobby) return;
    window.PewPlayLobby.open({
      game: 'tank-duel', max: 2, title: 'Play online', gameTitle: 'Tank Duel',
      onReady: startOnline, onCancel: openMenu
    });
  });
  var soundBtn = $('btn-sound');
  function syncSound() {
    soundBtn.setAttribute('aria-pressed', String(!muted));
    soundBtn.setAttribute('aria-label', muted ? 'Sound off' : 'Sound on');
  }
  function toggleSound() {
    muted = !muted; store.set('muted', muted); syncSound();
    if (!muted) beep(660, 0.06, 'triangle', 0.04);
  }
  soundBtn.addEventListener('click', function () { toggleSound(); this.blur(); });

  /* scene arrangement for screenshots + state for headless tests */
  function arrange(n) {
    if (n === 1) { startMatch('duo'); round = 2; }
    else { if (n === 2) level = 2; startMatch('cpu'); round = n === 2 ? 3 : 1; }
    setupRound([5.5, 4.5]);
    wins = n === 0 ? [0, 0] : n === 1 ? [1, 1] : [2, 1];
    phase = 'run'; countT = 0;
    var a = tanks[0], b = tanks[1];
    if (n === 0) {
      a.x = 3.4; a.y = 5.5; a.a = -0.25; a.ta = -0.1; a.hp = 3;
      b.x = 11.4; b.y = 4.4; b.a = Math.PI + 0.3; b.ta = Math.PI + 0.12; b.hp = 2; b.cd = 2;
      shells = [{ x: 5.5, y: 5.25, vx: 6.9, vy: -0.7, bounces: 1, owner: 0, life: 3 }];
      grid[3][6] = '.';
      aim = { x: 11.4, y: 4.4 };
    } else if (n === 1) {
      a.x = 3.6; a.y = 3.4; a.a = 0.5; a.ta = 0.5; a.hp = 2;
      b.x = 11.3; b.y = 6.5; b.a = Math.PI - 0.45; b.ta = Math.PI - 0.45; b.hp = 3;
      shells = [
        { x: 6.2, y: 4.6, vx: 6.1, vy: 3.4, bounces: 1, owner: 0, life: 3 },
        { x: 9.6, y: 5.6, vx: -6.4, vy: -2.8, bounces: 0, owner: 1, life: 3 }
      ];
      aim = null;
    } else {
      a.x = 2.6; a.y = 7.5; a.a = -0.7; a.ta = -0.85; a.hp = 2;
      b.x = 12.4; b.y = 2.5; b.a = Math.PI + 0.6; b.ta = Math.PI + 0.75; b.hp = 3; b.cd = 2;
      shells = [{ x: 4.4, y: 6.8, vx: 5.2, vy: -4.7, bounces: 1, owner: 0, life: 3 }];
      aim = { x: 12.4, y: 2.5 };
    }
    showStage(); updateHud();
  }
  window.__tank = {
    state: function () {
      return {
        mode: mode, phase: phase, round: round, map: mapIdx, wins: wins.slice(),
        level: level, paused: paused, countT: Math.round(countT),
        tanks: tanks.map(function (t) {
          var p = drawPos(t.i);
          return { x: t.x, y: t.y, dx: p[0], dy: p[1], a: t.a, ta: t.ta, hp: t.hp, cd: t.cd };
        }),
        shells: shells.map(function (s) { return { x: s.x, y: s.y, owner: s.owner, bounces: s.bounces }; }),
        predShells: predShells.length,
        crates: grid ? cratesList().length : 0,
        online: mode === 'online' ? { host: !!(room && room.isHost) } : null
      };
    },
    arrange: arrange,
    sim: simMatch
  };

  $('btn-pause').classList.add('hidden');
  syncSegs();
  syncSound();
  updateRecord();
  resize();
})();
