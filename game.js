/* Tank Duel by PewPlay — original PewPlay game, revised.
 * Mechanics kept from the original: stone walls, breakable crates, 3 hits per
 * tank, shells at 7 cells/s that bounce once off stone (and can then
 * hurt their owner), drive 2.6 cells/s, hull turn 2.8 rad/s, mouse
 * turret aim, Rookie/Veteran/Ace computer (same pathfinding brain and
 * numbers), first to 3 rounds, old save keys (level/played/stats/muted
 * under "tank-duel:").
 * Added: common pp-start/pp-panel shell, light/dark themes, 2 players
 * on one screen (W A S D + F / arrows + Enter, two sticks on touch)
 * and Online duels.
 *
 * 2026-12 restyle (approved renders): bigger 24x16 arenas (three maps,
 * rotationally symmetric so spawns are fair, cycling each round), a
 * zoom camera that follows your tank with a little lookahead (in 2
 * players it frames both tanks and zooms out as they separate), a
 * zero-bar HUD (mode top-left, score top-centre, fullscreen/pause/
 * sound top-right, minimap under them, armour bottom-centre, tiny
 * translucent ping bottom-left online only), a floating Brawl-Stars
 * style joystick that appears where the thumb lands, and a round
 * FIRE button raised off the bottom edge. On touch, simply holding
 * FIRE auto-aims the turret at the rival and fires when aligned;
 * dragging on the right (or on FIRE) is optional manual aim. The fullscreen button lives
 * inside the game, so leaving fullscreen always works even though
 * the site bar is gone. Online the host sends the map index in the
 * setup event and in the state stream; both clients must run this
 * version (the old 15x10 client cannot share an arena with it).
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
  var GW = 24, GH = 16, STEP = 1 / 120, WIN_ROUNDS = 3;
  var LEVELS = ['Rookie', 'Veteran', 'Ace'];
  var CPU_CD = [1.4, 0.9, 0.7], HUMAN_CD = 0.45;
  var COL = ['#5d9c46', '#c0603a'], COL_D = ['#3f7030', '#8f4527'];
  var MAPS = [
    ['########################', '#......................#', '#......................#', '#....###...cc...#......#', '#...............###....#', '#...c..c........c......#', '#.........#..#.........#', '#..#....#c#..#.#....#..#', '#..#....#.#..#c#....#..#', '#.........#..#.........#', '#......c........c..c...#', '#....###...............#', '#......#...cc...###....#', '#......................#', '#......................#', '########################'],
    ['########################', '#......................#', '#..........##..........#', '#...##.....##....c##...#', '#...##..c..##..c..##...#', '#..........##....c.....#', '#......................#', '#..c..####.c..####..c..#', '#..c..####..c.####..c..#', '#......................#', '#.....c....##..........#', '#...##..c..##..c..##...#', '#...##c....##.....##...#', '#..........##..........#', '#......................#', '########################'],
    ['########################', '#......................#', '#......................#', '#....##..##..##..##....#', '#....##c.##..##cc##....#', '#....##..###.##..##....#', '#......................#', '#..c...###..c..........#', '#..........c..###...c..#', '#......................#', '#....##..##.###..##....#', '#....##cc##..##.c##....#', '#....##..##..##..##....#', '#......................#', '#......................#', '########################']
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
  var mouseScreen = null;      // last mouse position in px, aim follows the camera
  var cam = { x: GW / 2, y: GH / 2, c: 60, init: false };  // zoom camera, centre in cells
  var mouseFire = false;
  var sticks = [
    { on: false, dx: 0, dy: 0, id: null, fire: false },
    { on: false, dx: 0, dy: 0, id: null, fire: false }
  ];
  /* turret aim sticks (touch): drag direction = turret direction.
   * ang stays after release so the turret keeps its heading and the
   * move stick never forces it. Index = local player slot, like sticks. */
  var aimSticks = [
    { on: false, id: null, cx: 0, cy: 0, dx: 0, dy: 0, mx: 0, my: 0, sx: 0, sy: 0, ang: null, fromFire: false, t0: 0 },
    { on: false, id: null, cx: 0, cy: 0, dx: 0, dy: 0, mx: 0, my: 0, sx: 0, sy: 0, ang: null, fromFire: false, t0: 0 }
  ];
  /* Touch shooting is one gesture: hold FIRE and the turret turns to
   * the rival by itself, firing once aligned. A real drag (not just
   * landing off-centre on the button) is manual aim and wins while
   * it lasts; releasing it hands control back to the auto-aim. */
  function manualAimActive(i) {
    var st = aimSticks[i];
    return !!(st && st.on && Math.hypot(st.mx, st.my) > 18);
  }
  function autoAimActive(i) {
    return !!(touchUI && sticks[i] && sticks[i].fire && !manualAimActive(i));
  }
  function autoAimTarget(t) {
    var enemy = tanks[1 - t.i];
    if (!enemy) return null;
    var pos = mode === 'online' && room && !room.isHost && enemy.i === 0
      ? drawPos(0) : [enemy.x, enemy.y];
    var dist = Math.hypot(pos[0] - t.x, pos[1] - t.y);
    /* a touch of lead so a moving rival can actually be hit */
    var lead = Math.min(0.45, dist / 7) * 0.85;
    var tx = pos[0] + (enemy.vx || 0) * lead;
    var ty = pos[1] + (enemy.vy || 0) * lead;
    return { enemy: enemy, x: pos[0], y: pos[1], dist: dist,
             ang: Math.atan2(ty - t.y, tx - t.x) };
  }
  /* touch controls only for touch/coarse pointers; a mouse hides them */
  var touchUI = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  function setTouchUI(on) {
    touchUI = !!on;
    document.body.classList.toggle('touch-ui', touchUI);
  }

  function names() {
    if (mode === 'duo') return ['Player 1', 'Player 2'];
    if (mode === 'online') return room && room.isHost ? ['You', 'Rival'] : ['Rival', 'You'];
    return ['You', 'CPU'];
  }
  function scoreLine() {
    var nm = names();
    return nm[0] + ' ' + wins[0] + ' – ' + wins[1] + ' ' + nm[1] + ' · Round ' + round;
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
  function setupRound(spawnY, mapOverride) {
    rid++;
    mapIdx = mapOverride != null && MAPS[mapOverride] ? mapOverride : (round - 1) % MAPS.length;
    grid = MAPS[mapIdx].map(function (r) { return r.split(''); });
    var y0 = spawnY ? spawnY[0] : 7.5 + (rng() < 0.5 ? 0 : 1);
    /* rotationally symmetric spawn: (1.5, y0) mirrors to (GW-1.5, GH-y0),
       so neither side gets a better row */
    var y1 = spawnY ? spawnY[1] : GH - y0;
    cam.init = false;
    aimSticks.forEach(function (st) { st.ang = null; });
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
    if (mode === 'duo' || t.i === 0) hideAimHint();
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
    if (autoAimActive(i)) {
      inp.autoAim = true;
      aimSticks[i].ang = null;   // auto-aim owns the turret while FIRE is held
    } else if (aimSticks[i].ang != null) inp.taTouch = aimSticks[i].ang;
    if (mode === 'duo') {
      if (i === 0) {
        if (keys.KeyW) inp.mv = 1;
        if (keys.KeyS) inp.mv = -0.7;
        if (keys.KeyA) inp.rot = -1;
        if (keys.KeyD) inp.rot = 1;
        if (keys.KeyQ) inp.turret = -1;
        if (keys.KeyE) inp.turret = 1;
        if (inp.turret) { aimSticks[i].ang = null; inp.taTouch = null; }
        if (keys.KeyF) inp.fire = true;
      } else {
        if (keys.ArrowUp) inp.mv = 1;
        if (keys.ArrowDown) inp.mv = -0.7;
        if (keys.ArrowLeft) inp.rot = -1;
        if (keys.ArrowRight) inp.rot = 1;
        if (keys.Comma) inp.turret = -1;
        if (keys.Period) inp.turret = 1;
        if (inp.turret) { aimSticks[i].ang = null; inp.taTouch = null; }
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
    if (inp.autoAim) {
      var tgt = autoAimTarget(t);
      if (tgt) {
        /* fast but visibly turning: 7 rad/s, fire only once aligned.
         * The rival is tracked even behind a wall or off-screen, so
         * holding FIRE always does the same predictable thing. */
        var ad = angDiff(t.ta, tgt.ang);
        t.ta += clamp(ad, -7 * dt, 7 * dt);
        inp.autoAligned = Math.abs(angDiff(t.ta, tgt.ang)) < 0.09;
      } else inp.autoAligned = false;
    } else if (inp.taTouch != null && isFinite(inp.taTouch)) {
      t.ta = inp.taTouch;         // touch aim stick: exact turret heading
    } else if (mode === 'duo') {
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
        if (inp.fire && inp.autoAligned !== false) guestFire();
      }
      stepShells(dt, false);
      stepPredShells(dt);
      return;
    }
    /* authoritative: cpu, duo, online host */
    if (tanks[0].hp > 0) {
      var in0 = localInput(0);
      applyInput(tanks[0], in0, dt);
      if (in0.fire && in0.autoAligned !== false) tryFire(tanks[0]);
    }
    if (tanks[1].hp > 0) {
      if (mode === 'cpu') brain(tanks[1], tanks[0], dt, level);
      else if (mode === 'duo') {
        var in1 = localInput(1);
        applyInput(tanks[1], in1, dt);
        if (in1.fire && in1.autoAligned !== false) tryFire(tanks[1]);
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
      k: 'setup', rid: rid, round: round, map: mapIdx, wins: wins.slice(),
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
      ph: phase, rid: rid, round: round, map: mapIdx, wins: wins.slice(),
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
        /* manual angle while dragging; otherwise the predicted turret
         * angle, which is exactly where the auto-aim has turned it */
        ta: t ? r3(aimSticks[0].ang != null ? aimSticks[0].ang
          : aim && !inp.autoAim ? Math.atan2(aim.y - t.y, aim.x - t.x) : t.ta) : 0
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
    hideAimHint();
    if (net) net.event('fire', { k: 'fire', ta: r3(t.ta), rid: rid });
  }
  function guestApplyState(p, age) {
    if (!p || mode !== 'online' || !room || room.isHost || !p.t) return;
    if (waitShown) { waitShown = false; hideOverlay(); }
    if (p.rid !== rid) {
      /* new round on the host (setup event normally beats the state) */
      round = p.round; wins = p.wins.slice();
      setupRound([p.t[0][1], p.t[1][1]], p.map);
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
      setupRound(d.spawn, d.map);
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
    geo.w = r.width; geo.h = r.height; geo.dpr = dpr;
    cam.init = false;
  }
  /* zoom camera: follows your tank with lookahead; in 2 players it
   * frames both tanks, zooming out as they separate. Tile ~92px at
   * 1280x720 (height / 7.8), scaled with the viewport. */
  function myTankIdx() { return mode === 'online' && room && !room.isHost ? 1 : 0; }
  function updateCamera(dt) {
    if (!grid || !tanks.length) return;
    /* portrait: also cap by width, or the view is only ~4 cells wide */
    var base = Math.max(34, Math.min(geo.h / 7.8, geo.w / 6.2));
    var tx, ty, tc = base;
    if (mode === 'duo' && tanks[0] && tanks[1]) {
      var a = drawPos(0), b = drawPos(1);
      tx = (a[0] + b[0]) / 2; ty = (a[1] + b[1]) / 2;
      var fit = Math.min(geo.w / (Math.abs(a[0] - b[0]) + 6), geo.h / (Math.abs(a[1] - b[1]) + 5));
      /* portrait duo: fitting both spawns (21 cells apart) across a phone
         width would shrink the tanks to ~15px. Keep a sensible minimum
         tile (~11 cells across) and mark off-screen tanks at the edge
         instead; both come into view as they close in. */
      var minTile = geo.h > geo.w ? clamp(geo.w / 11, 30, 40) : 26;
      tc = clamp(Math.min(base * 1.1, fit), minTile, base * 1.1);
    } else {
      var me = tanks[myTankIdx()], pos = drawPos(me.i);
      tx = pos[0] + Math.cos(me.ta) * 1.15 + (me.vx || 0) * 0.22;
      ty = pos[1] + Math.sin(me.ta) * 1.15 + (me.vy || 0) * 0.22;
    }
    if (!cam.init || reduced) { cam.x = tx; cam.y = ty; cam.c = tc; cam.init = true; }
    else {
      var k = 1 - Math.exp(-dt * 5.5), kc = 1 - Math.exp(-dt * 3.5);
      cam.x += (tx - cam.x) * k;
      cam.y += (ty - cam.y) * k;
      cam.c += (tc - cam.c) * kc;
    }
    /* keep the view near the arena, letting a strip of outside show */
    var vw = geo.w / cam.c, vh = geo.h / cam.c;
    cam.x = vw >= GW + 4 ? GW / 2 : clamp(cam.x, vw / 2 - 2, GW - vw / 2 + 2);
    cam.y = vh >= GH + 4 ? GH / 2 : clamp(cam.y, vh / 2 - 2, GH - vh / 2 + 2);
    geo.c = cam.c;
    geo.x0 = geo.w / 2 - cam.x * cam.c;
    geo.y0 = geo.h / 2 - cam.y * cam.c;
  }
  window.addEventListener('resize', resize);
  var FLOORS = [
    ['#5d8a45', '#54803e'],   // field
    ['#57823f', '#4d7538'],   // moss
    ['#638c48', '#597f40']    // glade
  ];
  function hash2(x, y) {
    var n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
    return n - Math.floor(n);
  }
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
    ctx.fillStyle = 'rgba(255,255,255,.16)';
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(-c * 0.34, -c * 0.22, c * 0.68, c * 0.16, c * 0.08);
    else ctx.rect(-c * 0.34, -c * 0.22, c * 0.68, c * 0.16);
    ctx.fill();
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
    ctx.fillStyle = 'rgba(255,255,255,.35)';
    ctx.beginPath(); ctx.arc(-c * 0.05, -c * 0.05, c * 0.06, 0, 7); ctx.fill();
    ctx.restore();
    /* armour pips */
    for (var k = 0; k < 3; k++) {
      ctx.fillStyle = k < t.hp ? COL[t.i] : (dark ? 'rgba(255,255,255,.25)' : 'rgba(0,0,0,.3)');
      ctx.fillRect(px - c * 0.3 + k * c * 0.21, py - c * 0.62, c * 0.18, Math.max(3, c * 0.07));
    }
  }
  function draw() {
    if (!grid) return;
    var c = geo.c, x0 = geo.x0, y0 = geo.y0;
    ctx.setTransform(geo.dpr, 0, 0, geo.dpr, 0, 0);
    if (shake > 0 && !reduced) {
      ctx.translate((Math.random() - 0.5) * shake * 14, (Math.random() - 0.5) * shake * 14);
    }
    /* visible cell range, a little beyond the arena for the outside */
    var vx0 = Math.floor(-x0 / c), vx1 = Math.ceil((geo.w - x0) / c);
    var vy0 = Math.floor(-y0 / c), vy1 = Math.ceil((geo.h - y0) / c);
    /* outside the walls: dark ground with trees */
    ctx.fillStyle = '#2c4a24';
    ctx.fillRect(-20, -20, geo.w + 40, geo.h + 40);
    for (var ty = vy0; ty <= vy1; ty++) for (var tx = vx0; tx <= vx1; tx++) {
      if (tx >= 0 && tx < GW && ty >= 0 && ty < GH) continue;
      var jx = x0 + (tx + 0.2 + hash2(tx, ty) * 0.6) * c;
      var jy = y0 + (ty + 0.2 + hash2(ty, tx + 9) * 0.6) * c;
      var tr = c * (0.2 + hash2(tx + 4, ty) * 0.14);
      ctx.fillStyle = 'rgba(0,0,0,.2)';
      ctx.beginPath(); ctx.arc(jx, jy + tr * 0.25, tr, 0, 7); ctx.fill();
      ctx.fillStyle = '#35602c';
      ctx.beginPath(); ctx.arc(jx, jy, tr, 0, 7); ctx.fill();
      ctx.fillStyle = '#3f7034';
      ctx.beginPath(); ctx.arc(jx - tr * 0.3, jy - tr * 0.35, tr * 0.6, 0, 7); ctx.fill();
    }
    /* chequered grass with a light speckle detail */
    var floor = FLOORS[mapIdx];
    for (var y = Math.max(0, vy0); y <= Math.min(GH - 1, vy1); y++) {
      for (var x = Math.max(0, vx0); x <= Math.min(GW - 1, vx1); x++) {
        var X = x0 + x * c, Y = y0 + y * c;
        ctx.fillStyle = floor[(x + y) % 2];
        ctx.fillRect(X, Y, c + 1, c + 1);
        if (grid[y][x] === '.') {
          ctx.fillStyle = 'rgba(0,0,0,.10)';
          for (var d2 = 0; d2 < 3; d2++) {
            ctx.beginPath();
            ctx.arc(X + (0.15 + hash2(x * 3 + d2, y) * 0.7) * c,
                    Y + (0.15 + hash2(x, y * 3 + d2) * 0.7) * c,
                    Math.max(1.2, c * 0.026), 0, 7);
            ctx.fill();
          }
        }
      }
    }
    /* track marks */
    tracks.forEach(function (tr2) {
      ctx.save();
      ctx.translate(x0 + tr2.x * c, y0 + tr2.y * c);
      ctx.rotate(tr2.a);
      ctx.fillStyle = 'rgba(40,30,20,' + (0.14 * tr2.t / 4) + ')';
      ctx.fillRect(-2, -c * 0.38, 4, c * 0.16);
      ctx.fillRect(-2, c * 0.22, 4, c * 0.16);
      ctx.restore();
    });
    /* brick walls and wooden crates */
    for (y = Math.max(0, vy0); y <= Math.min(GH - 1, vy1); y++) {
      for (x = Math.max(0, vx0); x <= Math.min(GW - 1, vx1); x++) {
        var ch = grid[y][x];
        if (ch === '.') continue;
        var X2 = x0 + x * c, Y2 = y0 + y * c;
        if (ch === '#') {
          var upWall = y > 0 && grid[y - 1][x] === '#';
          var dnWall = y < GH - 1 && grid[y + 1][x] === '#';
          ctx.fillStyle = '#625d54';
          ctx.fillRect(X2, Y2, c + 1, c + 1);
          if (!upWall) { ctx.fillStyle = '#857f73'; ctx.fillRect(X2, Y2, c + 1, c * 0.18); }
          if (!dnWall) { ctx.fillStyle = 'rgba(0,0,0,.3)'; ctx.fillRect(X2, Y2 + c * 0.86, c + 1, c * 0.14); }
          ctx.strokeStyle = 'rgba(0,0,0,.18)';
          ctx.lineWidth = Math.max(1, c * 0.02);
          for (var r2 = 1; r2 < 3; r2++) {
            ctx.beginPath();
            ctx.moveTo(X2, Y2 + c * r2 / 3);
            ctx.lineTo(X2 + c, Y2 + c * r2 / 3);
            ctx.stroke();
          }
          var vx = X2 + c * ((x + y) % 2 ? 0.33 : 0.66);
          ctx.beginPath(); ctx.moveTo(vx, Y2); ctx.lineTo(vx, Y2 + c); ctx.stroke();
        } else {
          var gr = ctx.createLinearGradient(X2, Y2, X2, Y2 + c);
          gr.addColorStop(0, '#c98d47'); gr.addColorStop(1, '#a66a2c');
          ctx.fillStyle = gr;
          ctx.fillRect(X2 + 3, Y2 + 3, c - 6, c - 6);
          ctx.strokeStyle = '#6e4214'; ctx.lineWidth = Math.max(1.5, c * 0.04);
          ctx.strokeRect(X2 + 5, Y2 + 5, c - 10, c - 10);
          ctx.beginPath();
          ctx.moveTo(X2 + 6, Y2 + 6); ctx.lineTo(X2 + c - 6, Y2 + c - 6);
          ctx.moveTo(X2 + c - 6, Y2 + 6); ctx.lineTo(X2 + 6, Y2 + c - 6);
          ctx.stroke();
        }
      }
    }
    /* auto-aim lock: dotted line from the barrel + reticle on the
     * rival while FIRE is held, so it is obvious where it will shoot */
    if (phase === 'run') {
      (mode === 'duo' ? [0, 1] : [0]).forEach(function (slot) {
        if (!autoAimActive(slot)) return;
        var ti = mode === 'duo' ? slot : myTankIdx();
        var me = tanks[ti];
        if (!me || me.hp <= 0) return;
        var tgt = autoAimTarget(me);
        if (!tgt || tgt.enemy.hp <= 0) return;
        var mp2 = drawPos(ti);
        ctx.fillStyle = 'rgba(255,176,46,.85)';
        var reach = Math.min(tgt.dist - 0.55, 4.2);
        for (var dd = 0.85; dd < reach; dd += 0.34) {
          ctx.beginPath();
          ctx.arc(x0 + (mp2[0] + Math.cos(me.ta) * dd) * c,
                  y0 + (mp2[1] + Math.sin(me.ta) * dd) * c,
                  Math.max(1.8, c * 0.04), 0, 7);
          ctx.fill();
        }
        var ep = drawPos(tgt.enemy.i);
        var ex = x0 + ep[0] * c, ey = y0 + ep[1] * c, er = c * 0.52;
        ctx.strokeStyle = 'rgba(255,176,46,.95)';
        ctx.lineWidth = Math.max(2, c * 0.035);
        ctx.beginPath(); ctx.arc(ex, ey, er, 0, 7); ctx.stroke();
        ctx.beginPath();
        [[0, -1], [0, 1], [-1, 0], [1, 0]].forEach(function (v) {
          ctx.moveTo(ex + v[0] * er * 0.72, ey + v[1] * er * 0.72);
          ctx.lineTo(ex + v[0] * er * 1.18, ey + v[1] * er * 1.18);
        });
        ctx.stroke();
      });
    }
    /* aim dots for the mouse / manual turret */
    var myIdx = myTankIdx();
    if (!autoAimActive(0) && (aim || aimSticks[0].ang != null) && mode !== 'duo' && phase === 'run' && tanks[myIdx] && tanks[myIdx].hp > 0) {
      var mp = drawPos(myIdx), mt = tanks[myIdx];
      ctx.fillStyle = 'rgba(255,255,255,.55)';
      for (var k = 1; k <= 3; k++) {
        var d = 0.75 + k * 0.28;
        ctx.beginPath();
        ctx.arc(x0 + (mp[0] + Math.cos(mt.ta) * d) * c, y0 + (mp[1] + Math.sin(mt.ta) * d) * c, Math.max(1.6, c * 0.035), 0, 7);
        ctx.fill();
      }
    }
    tanks.forEach(function (t) { if (t.hp > 0) drawTank(t, drawPos(t.i)); });
    /* duo: a tank outside the camera view gets a coloured edge marker
       pointing its way (portrait zoom cannot frame both spawns) */
    if (mode === 'duo') {
      tanks.forEach(function (t) {
        if (t.hp <= 0) return;
        var pos = drawPos(t.i);
        var sx = x0 + pos[0] * c, sy = y0 + pos[1] * c;
        if (sx > -c * 0.4 && sx < geo.w + c * 0.4 && sy > -c * 0.4 && sy < geo.h + c * 0.4) return;
        var mx = clamp(sx, 26, geo.w - 26), my = clamp(sy, 26, geo.h - 26);
        var ang = Math.atan2(sy - my, sx - mx);
        ctx.save();
        ctx.translate(mx, my);
        ctx.fillStyle = 'rgba(8,14,10,.68)';
        ctx.beginPath(); ctx.arc(0, 0, 16, 0, 7); ctx.fill();
        ctx.rotate(ang);
        ctx.fillStyle = COL[t.i];
        ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(13, 0); ctx.lineTo(-8, -9); ctx.lineTo(-8, 9); ctx.closePath();
        ctx.fill(); ctx.stroke();
        ctx.restore();
      });
    }
    shells.concat(predShells).forEach(function (sh) {
      ctx.strokeStyle = 'rgba(255,210,122,.75)';
      ctx.lineWidth = Math.max(2, c * 0.05);
      ctx.beginPath();
      ctx.moveTo(x0 + (sh.x - sh.vx * 0.045) * c, y0 + (sh.y - sh.vy * 0.045) * c);
      ctx.lineTo(x0 + sh.x * c, y0 + sh.y * c);
      ctx.stroke();
      ctx.fillStyle = '#2e2e34';
      ctx.beginPath(); ctx.arc(x0 + sh.x * c, y0 + sh.y * c, Math.max(2.5, c * 0.07), 0, 7); ctx.fill();
    });
    parts.forEach(function (pt) {
      ctx.globalAlpha = Math.max(0, 1 - pt.t / pt.life);
      ctx.fillStyle = pt.col;
      ctx.beginPath(); ctx.arc(x0 + pt.x * c, y0 + pt.y * c, Math.max(1.5, pt.r * c), 0, 7); ctx.fill();
    });
    ctx.globalAlpha = 1;
    /* soft vignette */
    var vg = ctx.createRadialGradient(geo.w / 2, geo.h / 2, Math.min(geo.w, geo.h) * 0.42,
                                       geo.w / 2, geo.h / 2, Math.max(geo.w, geo.h) * 0.72);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, 'rgba(0,0,0,.3)');
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, geo.w, geo.h);
    /* centre messages */
    if (phase === 'count') {
      banner('Round ' + round,
        mode === 'duo' && touchUI ? 'Each driver: stick to drive · hold FIRE to shoot'
          : mode === 'duo' ? 'Player 1 W A S D + F · Player 2 arrows + Enter'
          : touchUI ? 'Left stick drives · hold FIRE to shoot'
          : 'Drive with arrows or W A S D, aim with the mouse');
    } else if (phase === 'roundover' && msg) {
      banner(msg, msgSub);
    }
    drawMinimap();
  }
  function banner(big, small) {
    var w = Math.min(560, geo.w - 32), h = 104;
    var bx = (geo.w - w) / 2, by = (geo.h - h) / 2;
    ctx.fillStyle = 'rgba(8,14,10,.72)';
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(bx, by, w, h, 14); else ctx.rect(bx, by, w, h);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,.18)'; ctx.lineWidth = 1; ctx.stroke();
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    ctx.font = '900 34px system-ui, sans-serif';
    ctx.fillText(big, geo.w / 2, by + 38);
    ctx.font = '700 14px system-ui, sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,.85)';
    ctx.fillText(small, geo.w / 2, by + 74);
  }
  var minimap = $('minimap'), mctx = minimap ? minimap.getContext('2d') : null;
  function drawMinimap() {
    if (!mctx || !grid) return;
    var W = minimap.width, H = minimap.height;   // 2x backing store
    var pad = 16;                                // inner margin, px
    var iw = W - pad * 2, ih = H - pad * 2;
    var t = Math.min(iw / GW, ih / GH);
    var ox = (W - t * GW) / 2, oy = (H - t * GH) / 2;
    mctx.clearRect(0, 0, W, H);
    /* panel with a complete rounded border, drawn inside the canvas */
    mctx.beginPath();
    if (mctx.roundRect) mctx.roundRect(2, 2, W - 4, H - 4, 22); else mctx.rect(2, 2, W - 4, H - 4);
    mctx.fillStyle = 'rgba(5,10,8,.66)';
    mctx.fill();
    mctx.strokeStyle = 'rgba(255,255,255,.28)';
    mctx.lineWidth = 2;
    mctx.stroke();
    mctx.save();
    mctx.beginPath();
    if (mctx.roundRect) mctx.roundRect(ox, oy, t * GW, t * GH, 8); else mctx.rect(ox, oy, t * GW, t * GH);
    mctx.clip();
    mctx.fillStyle = 'rgba(70,104,54,.9)';
    mctx.fillRect(ox, oy, t * GW, t * GH);
    for (var y = 0; y < GH; y++) for (var x = 0; x < GW; x++) {
      var ch = grid[y][x];
      if (ch === '.') continue;
      mctx.fillStyle = ch === '#' ? 'rgba(214,208,196,.88)' : 'rgba(201,141,71,.95)';
      mctx.fillRect(ox + x * t + 0.75, oy + y * t + 0.75, t - 1.5, t - 1.5);
    }
    /* camera view rectangle, clamped inside the map */
    var vw = geo.w / geo.c, vh = geo.h / geo.c;
    var rx = ox + clamp(cam.x - vw / 2, 0, GW) * t;
    var ry = oy + clamp(cam.y - vh / 2, 0, GH) * t;
    var rx2 = ox + clamp(cam.x + vw / 2, 0, GW) * t;
    var ry2 = oy + clamp(cam.y + vh / 2, 0, GH) * t;
    mctx.strokeStyle = 'rgba(255,255,255,.9)';
    mctx.lineWidth = 3;
    mctx.strokeRect(rx + 1.5, ry + 1.5, Math.max(6, rx2 - rx - 3), Math.max(6, ry2 - ry - 3));
    tanks.forEach(function (tk) {
      if (tk.hp <= 0) return;
      var pos = drawPos(tk.i);
      mctx.fillStyle = tk.i === 0 ? '#57c84b' : '#f0713a';
      mctx.beginPath();
      mctx.arc(ox + pos[0] * t, oy + pos[1] * t, 7, 0, 7);
      mctx.fill();
      mctx.strokeStyle = '#ffffff';
      mctx.lineWidth = 2.5;
      mctx.stroke();
    });
    mctx.restore();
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
    updateCamera(dt);
    if (mouseScreen && mode !== 'duo') {
      aim = { x: (mouseScreen.x - geo.x0) / geo.c, y: (mouseScreen.y - geo.y0) / geo.c };
    }
    updateArmor();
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
  function updateHud() {
    var nm = names();
    $('score-name-0').textContent = nm[0];
    $('score-name-1').textContent = nm[1];
    $('score-num-0').textContent = wins[0];
    $('score-num-1').textContent = wins[1];
    $('score-sub').textContent = 'Round ' + round + ' · First to ' + WIN_ROUNDS;
  }
  var armorCache = '';
  function updateArmor() {
    if (!mode || !tanks.length) return;
    var duo = mode === 'duo';
    var idx = duo ? [0, 1] : [myTankIdx()];
    var key = idx.map(function (i) { return tanks[i] ? tanks[i].hp : 0; }).join(',');
    if (key === armorCache) return;
    armorCache = key;
    idx.forEach(function (tankIdx, row) {
      var hp = tanks[tankIdx] ? Math.max(0, tanks[tankIdx].hp) : 0;
      var pct = Math.round(hp / 3 * 100);
      $('armor-val-' + row).textContent = pct + '%';
      var fill = $('armor-fill-' + row);
      fill.style.width = pct + '%';
      fill.classList.toggle('low', hp <= 1);
    });
  }
  function showStage() {
    startEl.classList.add('hidden');
    hudEl.classList.remove('hidden');
    stageEl.classList.remove('hidden');
    touchEl.classList.remove('hidden');
    touchEl.classList.toggle('duo', mode === 'duo');
    document.body.classList.toggle('duo-mode', mode === 'duo');
    $('fire-p2').classList.toggle('hidden', mode !== 'duo');
    $('armor-row-1').classList.toggle('hidden', mode !== 'duo');
    $('armor-lbl-0').textContent = mode === 'duo' ? 'PLAYER 1' : 'ARMOR';
    $('armor-lbl-1').textContent = 'PLAYER 2';
    armorCache = '';
    cam.init = false;
    $('btn-pause').classList.remove('hidden');
    $('hud-mode').textContent = mode === 'cpu' ? 'vs Computer · ' + LEVELS[level]
      : mode === 'duo' ? '2 players' : 'Online duel';
    resize();
    showAimHint();
  }
  var aimHintTimer = 0;
  function showAimHint() {
    var hint = $('aim-hint');
    if (!hint) return;
    hint.textContent = mode === 'duo'
      ? 'Hold your FIRE to shoot'
      : 'Hold FIRE to shoot';
    hint.classList.toggle('hidden', !touchUI);
    clearTimeout(aimHintTimer);
    aimHintTimer = setTimeout(function () { hint.classList.add('hidden'); }, 5000);
  }
  function hideAimHint() {
    clearTimeout(aimHintTimer);
    var hint = $('aim-hint');
    if (hint) hint.classList.add('hidden');
  }
  function openMenu() {
    leaveOnline();
    mode = null; phase = 'menu'; paused = false;
    keys = {}; mouseFire = false;
    sticks.forEach(function (s) { s.on = false; s.fire = false; });
    aimSticks.forEach(function (s) { s.on = false; s.ang = null; });
    joyEls.forEach(function (el) { el.classList.remove('on'); });
    aimEls.forEach(function (el) { el.classList.remove('on'); });
    hideAimHint();
    hideOverlay();
    hudEl.classList.add('hidden');
    stageEl.classList.add('hidden');
    touchEl.classList.add('hidden');
    document.body.classList.remove('duo-mode');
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
  var fsBtn = $('btn-fullscreen');
  /* Safari on iPhone has no element fullscreen: hide the red button
     there instead of leaving a dead control. webkit-prefixed calls
     cover iPad Safari. If a request is refused (e.g. an iframe without
     allowfullscreen) the button hides itself, with no console error. */
  function fsElement() {
    return document.fullscreenElement || document.webkitFullscreenElement || null;
  }
  function fsSupported() {
    var el = document.documentElement;
    return !!((document.fullscreenEnabled || document.webkitFullscreenEnabled) &&
              (el.requestFullscreen || el.webkitRequestFullscreen));
  }
  var lastFsExit = -1000;
  function syncFullscreen() {
    var on = !!fsElement();
    if (!on) lastFsExit = performance.now();
    document.body.classList.toggle('is-fullscreen', on);
    fsBtn.setAttribute('aria-label', on ? 'Exit fullscreen' : 'Enter fullscreen');
    setTimeout(resize, 60);
  }
  if (!fsSupported()) fsBtn.classList.add('hidden');
  fsBtn.addEventListener('click', function () {
    this.blur();
    try {
      var p;
      if (fsElement()) {
        p = document.exitFullscreen ? document.exitFullscreen()
          : document.webkitExitFullscreen && document.webkitExitFullscreen();
      } else if (document.documentElement.requestFullscreen) {
        p = document.documentElement.requestFullscreen();
      } else if (document.documentElement.webkitRequestFullscreen) {
        p = document.documentElement.webkitRequestFullscreen();
      }
      if (p && p.catch) p.catch(function () { fsBtn.classList.add('hidden'); });
    } catch (e) { fsBtn.classList.add('hidden'); }
  });
  document.addEventListener('fullscreenchange', syncFullscreen);
  document.addEventListener('webkitfullscreenchange', syncFullscreen);
  var hiddenAt = 0;
  document.addEventListener('visibilitychange', function () {
    if (document.hidden && mode && mode !== 'online' && phase === 'run' && !paused) togglePause();
    if (document.hidden) hiddenAt = performance.now();
    else if (hiddenAt && performance.now() - hiddenAt > 15000 && room) openMenu();
    if (!document.hidden) hiddenAt = 0;
  });
  window.addEventListener('pagehide', function () { if (room) { try { room.leave(); } catch (e) {} } });

  /* ---------- input devices ---------- */
  function fireNow(i, force) {
    if (!mode || paused || phase !== 'run') return;
    var t = tanks[i];
    if (!t || t.hp <= 0) return;
    if (!force && autoAimActive(mode === 'duo' ? i : 0)) {
      var tgt = autoAimTarget(t);
      if (!tgt || Math.abs(angDiff(t.ta, tgt.ang)) >= 0.09) return;
    }
    if (mode === 'online' && room && !room.isHost) {
      if (i === 1) {
        if (aimSticks[0].ang != null) t.ta = aimSticks[0].ang;
        else if (aim) t.ta = Math.atan2(aim.y - t.y, aim.x - t.x);
        guestFire();
      }
      return;
    }
    if (mode === 'duo') {
      if (aimSticks[i].ang != null) t.ta = aimSticks[i].ang;
    } else if (i === 0) {
      if (aimSticks[0].ang != null) t.ta = aimSticks[0].ang;
      else if (aim) t.ta = Math.atan2(aim.y - t.y, aim.x - t.x);
    }
    tryFire(t);
  }
  document.addEventListener('keydown', function (e) {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    setTouchUI(false);
    if (e.code === 'Escape' || e.code === 'KeyP') {
      /* Esc while fullscreen only leaves fullscreen (the browser does
         it); it must not also pause. Same for an Esc delivered just
         after the fullscreen exit. */
      if (e.code === 'Escape' &&
          (fsElement() || performance.now() - lastFsExit < 350)) return;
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
  /* floating joystick, Brawl-Stars style: it appears where the thumb
   * lands (left half solo/online; own half each in 2 players), the
   * knob follows within the circle, and it vanishes on release.
   * Multitouch is independent per pointer, so FIRE works meanwhile. */
  var joyEls = [$('joy-p1'), $('joy-p2')];
  function setKnob(i, dx, dy) {
    var knob = joyEls[i].querySelector('.joy-knob');
    knob.style.transform = 'translate(calc(-50% + ' + dx + 'px), calc(-50% + ' + dy + 'px))';
  }
  function startStick(i, e) {
    var st = sticks[i];
    st.on = true; st.id = e.pointerId;
    st.cx = e.clientX; st.cy = e.clientY; st.dx = 0; st.dy = 0;
    joyEls[i].style.left = e.clientX + 'px';
    joyEls[i].style.top = e.clientY + 'px';
    joyEls[i].classList.add('on');
    setKnob(i, 0, 0);
    try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
  }
  function moveStick(i, e) {
    var st = sticks[i];
    if (!st.on || e.pointerId !== st.id) return;
    var dx = e.clientX - st.cx, dy = e.clientY - st.cy;
    var m = Math.hypot(dx, dy), max = 56;
    if (m > max) { dx = dx / m * max; dy = dy / m * max; }
    st.dx = dx; st.dy = dy;
    var km = Math.hypot(dx, dy), kmax = 42;
    setKnob(i, km > kmax ? dx / km * kmax : dx, km > kmax ? dy / km * kmax : dy);
  }
  function endStick(i, e) {
    var st = sticks[i];
    if (!st.on || (e && e.pointerId !== st.id)) return;
    st.on = false; st.id = null; st.dx = st.dy = 0;
    joyEls[i].classList.remove('on');
    setKnob(i, 0, 0);
  }
  /* floating aim stick: drag direction rotates the turret (the cannon).
   * Solo/online it lives on the right half; in 2 players a second touch
   * in your own half (or dragging on FIRE) aims your tank. */
  var aimEls = [$('joy-aim-p1'), $('joy-aim-p2')];
  function setAimKnob(i, dx, dy) {
    var knob = aimEls[i].querySelector('.joy-knob');
    knob.style.transform = 'translate(calc(-50% + ' + dx + 'px), calc(-50% + ' + dy + 'px))';
  }
  function startAim(i, e, fromFire, cx, cy) {
    var st = aimSticks[i];
    st.on = true; st.id = e.pointerId; st.fromFire = !!fromFire;
    st.cx = cx != null ? cx : e.clientX;
    st.cy = cy != null ? cy : e.clientY;
    st.sx = e.clientX; st.sy = e.clientY;
    st.mx = 0; st.my = 0;
    st.dx = e.clientX - st.cx; st.dy = e.clientY - st.cy;
    st.t0 = performance.now();
    aimEls[i].style.left = st.cx + 'px';
    aimEls[i].style.top = st.cy + 'px';
    /* on FIRE the ring only appears once you actually drag to aim;
     * a plain hold is auto-aim and needs no extra circle */
    aimEls[i].classList.toggle('on', !st.fromFire);
    setAimKnob(i, 0, 0);
    if (mode !== 'duo') { aim = null; mouseScreen = null; }
    moveAim(i, e);
  }
  function moveAim(i, e) {
    var st = aimSticks[i];
    if (!st.on || e.pointerId !== st.id) return;
    var dx = e.clientX - st.cx, dy = e.clientY - st.cy;
    var m = Math.hypot(dx, dy), max = 52;
    if (m > max) { dx = dx / m * max; dy = dy / m * max; }
    st.dx = dx; st.dy = dy;
    st.mx = e.clientX - st.sx; st.my = e.clientY - st.sy;
    if (st.fromFire) aimEls[i].classList.toggle('on', manualAimActive(i));
    if (manualAimActive(i) && m > 8) {
      st.ang = Math.atan2(dy, dx);
      hideAimHint();
      /* react in the same frame, not only on the next sim step */
      var ti = mode === 'duo' ? i : myTankIdx();
      if (tanks[ti] && tanks[ti].hp > 0) tanks[ti].ta = st.ang;
    }
    var km = Math.hypot(dx, dy), kmax = 38;
    setAimKnob(i, km > kmax ? dx / km * kmax : dx, km > kmax ? dy / km * kmax : dy);
  }
  function endAim(i, e) {
    var st = aimSticks[i];
    if (!st.on || (e && e.pointerId !== st.id)) return;
    var quickTap = !st.fromFire && e && performance.now() - st.t0 < 300 &&
      Math.hypot(st.dx, st.dy) <= 14 && mode !== 'duo' && phase === 'run' && !paused;
    st.on = false; st.id = null; st.fromFire = false; st.mx = st.my = 0;
    aimEls[i].classList.remove('on');
    setAimKnob(i, 0, 0);
    if (quickTap) {
      /* a short tap on the right still aims at that spot and fires */
      var cell = canvasCell(e), t = tanks[myTankIdx()];
      if (t && t.hp > 0) {
        st.ang = Math.atan2(cell.y - t.y, cell.x - t.x);
        t.ta = st.ang;
        fireNow(myTankIdx(), true);
      }
    }
  }
  /* last input wins: real touch shows the touch controls, mouse hides them */
  window.addEventListener('pointerdown', function (e) {
    if (e.pointerType === 'touch' || e.pointerType === 'pen') setTouchUI(true);
    else if (e.pointerType === 'mouse') setTouchUI(false);
  }, true);
  window.addEventListener('pointermove', function (e) {
    if (e.pointerType === 'mouse') {
      setTouchUI(false);
      aimSticks[0].ang = null;      // mouse aim takes the turret back
      var r = canvas.getBoundingClientRect();
      mouseScreen = { x: e.clientX - r.left, y: e.clientY - r.top };
      if (mode !== 'duo') aim = canvasCell(e);
    } else {
      moveStick(0, e); moveStick(1, e);
      moveAim(0, e); moveAim(1, e);
    }
  });
  canvas.addEventListener('pointerdown', function (e) {
    if (!mode || paused) return;
    if (e.pointerType === 'mouse') {
      var r = canvas.getBoundingClientRect();
      mouseScreen = { x: e.clientX - r.left, y: e.clientY - r.top };
      if (mode !== 'duo' && phase === 'run') {
        aim = canvasCell(e); mouseFire = true;
        fireNow(myTankIdx());
      }
      return;
    }
    /* touch / pen */
    e.preventDefault();
    if (mode === 'duo') {
      var pl = e.clientX < window.innerWidth / 2 ? 0 : 1;
      if (!sticks[pl].on) startStick(pl, e);
      else if (!aimSticks[pl].on || (aimSticks[pl].fromFire && !manualAimActive(pl))) {
        startAim(pl, e, false);
        try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
      }
    } else if (e.clientX < window.innerWidth / 2) {
      startStick(0, e);
    } else if (!aimSticks[0].on || (aimSticks[0].fromFire && !manualAimActive(0))) {
      /* right half: floating aim stick rotates the turret; it can take
       * over from a plain FIRE hold, which is only auto-aiming */
      startAim(0, e, false);
      try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
    }
  });
  function pointerEnd(e) {
    if (e.pointerType === 'mouse') mouseFire = false;
    endStick(0, e); endStick(1, e);
    endAim(0, e); endAim(1, e);
  }
  window.addEventListener('pointerup', pointerEnd);
  window.addEventListener('pointercancel', pointerEnd);
  canvas.addEventListener('contextmenu', function (e) { e.preventDefault(); });

  /* round FIRE buttons: hold to keep firing (cooldown permitting) */
  function wireFire(i) {
    var fireEl = $(i === 0 ? 'fire-p1' : 'fire-p2');
    fireEl.addEventListener('pointerdown', function (e) {
      e.preventDefault(); fireEl.blur();
      try { fireEl.setPointerCapture(e.pointerId); } catch (err) {}
      sticks[i].fire = true;
      sticks[i].fireId = e.pointerId;
      sticks[i].fireX = e.clientX; sticks[i].fireY = e.clientY;
      fireEl.classList.add('held');
      /* holding FIRE auto-aims and fires when aligned; dragging
       * from FIRE takes over with manual aim while you drag */
      var r = fireEl.getBoundingClientRect();
      if (!aimSticks[i].on) startAim(i, e, true, r.left + r.width / 2, r.top + r.height / 2);
      if (mode && !paused && phase === 'run') {
        fireNow(mode === 'duo' ? i : myTankIdx());
      }
    });
    fireEl.addEventListener('pointermove', function (e) {
      if (aimSticks[i].on) { moveAim(i, e); return; }
      /* manual aim was taken over by another finger and released:
       * dragging this FIRE thumb can still take manual aim back */
      if (sticks[i].fire && e.pointerId === sticks[i].fireId &&
          Math.hypot(e.clientX - sticks[i].fireX, e.clientY - sticks[i].fireY) > 18) {
        var r = fireEl.getBoundingClientRect();
        startAim(i, e, true, r.left + r.width / 2, r.top + r.height / 2);
        aimSticks[i].sx = sticks[i].fireX; aimSticks[i].sy = sticks[i].fireY;
        moveAim(i, e);
      }
    });
    ['pointerup', 'pointercancel'].forEach(function (ev) {
      fireEl.addEventListener(ev, function (e) {
        sticks[i].fire = false; sticks[i].fireId = null;
        fireEl.classList.remove('held');
        endAim(i, e);
      });
    });
  }
  wireFire(0); wireFire(1);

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
    setupRound([8.5, 7.5]);
    wins = n === 0 ? [0, 0] : n === 1 ? [1, 1] : [2, 1];
    phase = 'run'; countT = 0;
    var a = tanks[0], b = tanks[1];
    if (n === 0) {
      a.x = 6.5; a.y = 9.5; a.a = -0.25; a.ta = -0.1; a.hp = 2;
      b.x = 12.9; b.y = 8.6; b.a = Math.PI + 0.3; b.ta = Math.PI + 0.12; b.hp = 2; b.cd = 2;
      shells = [{ x: 8.6, y: 9.2, vx: 6.9, vy: -0.7, bounces: 1, owner: 0, life: 3 }];
      aim = { x: 12.9, y: 8.6 };
    } else if (n === 1) {
      a.x = 6.5; a.y = 5.5; a.a = 0.5; a.ta = 0.5; a.hp = 2;
      b.x = 17.5; b.y = 10.5; b.a = Math.PI - 0.45; b.ta = Math.PI - 0.45; b.hp = 3;
      shells = [
        { x: 9.5, y: 7, vx: 6.1, vy: 3.4, bounces: 1, owner: 0, life: 3 },
        { x: 15, y: 9, vx: -6.4, vy: -2.8, bounces: 0, owner: 1, life: 3 }
      ];
      aim = null;
    } else {
      a.x = 4.5; a.y = 12.5; a.a = -0.7; a.ta = -0.85; a.hp = 2;
      b.x = 19.5; b.y = 3.5; b.a = Math.PI + 0.6; b.ta = Math.PI + 0.75; b.hp = 3; b.cd = 2;
      shells = [{ x: 6.5, y: 11.5, vx: 5.2, vy: -4.7, bounces: 1, owner: 0, life: 3 }];
      aim = { x: 19.5, y: 3.5 };
    }
    cam.init = false;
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
        cam: { x: cam.x, y: cam.y, c: geo.c, w: geo.w, h: geo.h },
        online: mode === 'online' ? { host: !!(room && room.isHost) } : null,
        touchUI: touchUI,
        aimAng: aimSticks.map(function (s) { return s.ang; }),
        sticksFire: sticks.map(function (s) { return s.fire; }),
        autoAim: [autoAimActive(0), autoAimActive(1)],
        manualAim: [manualAimActive(0), manualAimActive(1)]
      };
    },
    arrange: arrange,
    sim: simMatch
  };

  $('btn-pause').classList.add('hidden');
  setTouchUI(touchUI);
  syncSegs();
  syncSound();
  updateRecord();
  resize();
})();
