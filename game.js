// ================================================================
//  TANK DUEL — PewPlay
//  @bg #2a2418
//  @accent #8bd450
//  @files art.js
//  Duello di carri armati in un'arena con muri e casse: i colpi
//  rimbalzano una volta. Vince chi arriva per primo a tre round.
// ================================================================
(function () {
  'use strict';
  const { clamp, sfx, store, lerp, rand } = PP;
  const A = PP.art;

  const GAME_ID = 'tank-duel';
  const GW = 15, GH = 10;
  const LEVELS = [{ label: 'Rookie', desc: 'Slow to aim, misses often' }, { label: 'Veteran', desc: 'Hunts you down' }, { label: 'Ace', desc: 'Uses bank shots' }];
  const MAPS = [
    ['###############', '#.............#', '#..##.....##..#', '#..#..ccc..#..#', '#.....#.#.....#', '#.....#.#.....#', '#..#..ccc..#..#', '#..##.....##..#', '#.............#', '###############'],
    ['###############', '#......#......#', '#.cc...#...cc.#', '#......c......#', '#.###.....###.#', '#.###.....###.#', '#......c......#', '#.cc...#...cc.#', '#......#......#', '###############'],
    ['###############', '#.............#', '#.#.#.#.#.#.#.#', '#......c......#', '#.#c#.#.#.#c#.#', '#.#c#.#.#.#c#.#', '#......c......#', '#.#.#.#.#.#.#.#', '#.............#', '###############'],
  ];

  let level = 1;
  let grid, tanks, shells, wins, round, roundOver, roundT, over, msg, tracks, mapIdx;
  let geo = {};

  function setupRound() {
    mapIdx = (round - 1) % MAPS.length;
    grid = MAPS[mapIdx].map(r => [...r]);
    tanks = [
      { x: 1.5, y: 4.5 + (Math.random() < 0.5 ? 0 : 1), a: 0, ta: 0, hp: 3, cd: 0, me: true, col: '#6aa84f' },
      { x: GW - 1.5, y: 4.5 + (Math.random() < 0.5 ? 0 : 1), a: Math.PI, ta: Math.PI, hp: 3, cd: 1.2, me: false, col: '#c0603a', think: 0, path: [] },
    ];
    shells = []; tracks = []; roundOver = false; roundT = 0; msg = '';
  }
  function start() { wins = [0, 0]; round = 1; over = false; setupRound(); store.set('played', store.get('played', 0) + 1); }
  const solid = (x, y) => { const c = grid[Math.floor(y)] && grid[Math.floor(y)][Math.floor(x)]; return c === '#' || c === 'c' || c === undefined; };
  function canBe(x, y) { const r = 0.34; return !solid(x - r, y - r) && !solid(x + r, y - r) && !solid(x - r, y + r) && !solid(x + r, y + r); }

  function fire(t) {
    if (t.cd > 0 || roundOver) return;
    t.cd = t.me ? 0.45 : [1.4, 0.9, 0.7][level];
    const a = t.ta;
    shells.push({ x: t.x + Math.cos(a) * 0.6, y: t.y + Math.sin(a) * 0.6, vx: Math.cos(a) * 7, vy: Math.sin(a) * 7, bounces: 1, owner: t, life: 3 });
    sfx.noise(0.12, 0.12, 900); sfx.tone(140, 0.1, 'square', 0.05, 80);
    t.recoil = 0.15;
  }
  function los(a, b) {
    const d = Math.hypot(b.x - a.x, b.y - a.y), n = Math.ceil(d * 4);
    for (let k = 1; k < n; k++) { const t = k / n; if (solid(lerp(a.x, b.x, t), lerp(a.y, b.y, t))) return false; }
    return true;
  }
  function pathTo(t, tx, ty) {
    const sx = Math.floor(t.x), sy = Math.floor(t.y), gx = Math.floor(tx), gy = Math.floor(ty);
    const prev = new Map([[sy * GW + sx, -1]]), q = [[sx, sy]];
    for (let k = 0; k < q.length; k++) {
      const [x, y] = q[k]; if (x === gx && y === gy) break;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const nx = x + dx, ny = y + dy, key = ny * GW + nx; if (prev.has(key) || solid(nx + 0.5, ny + 0.5)) continue; prev.set(key, y * GW + x); q.push([nx, ny]); }
    }
    const path = []; let k = gy * GW + gx; if (!prev.has(k)) return [];
    while (k !== -1 && k !== sy * GW + sx) { path.unshift([k % GW + 0.5, Math.floor(k / GW) + 0.5]); k = prev.get(k); }
    return path;
  }
  function angDiff(a, b) { let d = b - a; while (d > Math.PI) d -= Math.PI * 2; while (d < -Math.PI) d += Math.PI * 2; return d; }

  function update(dt) {
    if (!grid || over) return;
    dt = Math.min(dt, 1 / 30);
    if (roundOver) { roundT += dt; if (roundT > 2 && Math.max(...wins) < 3) { round++; setupRound(); } return; }
    const [me, foe] = tanks;
    for (const t of tanks) { t.cd -= dt; t.recoil = Math.max(0, (t.recoil || 0) - dt); }
    // giocatore: frecce = muovi e ruota; mouse/dito = mira della torretta
    if (me.hp > 0 && !auto) {
      let mv = 0, rot = 0;
      if (PP.keys.ArrowUp || PP.keys.KeyW) mv = 1; if (PP.keys.ArrowDown || PP.keys.KeyS) mv = -0.7;
      if (PP.keys.ArrowLeft || PP.keys.KeyA) rot = -1; if (PP.keys.ArrowRight || PP.keys.KeyD) rot = 1;
      if (stick.on) { const m = Math.hypot(stick.dx, stick.dy); if (m > 8) { const want = Math.atan2(stick.dy, stick.dx), d = angDiff(me.a, want); rot = clamp(d * 4, -1, 1); mv = Math.abs(d) < 1.2 ? Math.min(1, m / 50) : 0; } }
      me.a += rot * 2.8 * dt;
      drive(me, mv * 2.6 * dt);
      if (aim) me.ta = Math.atan2(aim.y - me.y, aim.x - me.x);
      else me.ta = me.ta + angDiff(me.ta, me.a) * Math.min(1, dt * 8);
      if (PP.keys.Space || fireHeld) fire(me);
    } else if (auto) brain(me, foe, dt);
    if (foe.hp > 0) brain(foe, me, dt);
    // proiettili con un rimbalzo
    for (const s of shells) {
      s.life -= dt;
      const nx = s.x + s.vx * dt, ny = s.y + s.vy * dt;
      if (solid(nx, ny)) {
        const cx = Math.floor(nx), cy = Math.floor(ny);
        if (grid[cy][cx] === 'c') { grid[cy][cx] = '.'; s.dead = true; boom(cx + 0.5, cy + 0.5, '#c8954f', 18); sfx.noise(0.2, 0.1, 1200); continue; }
        if (s.bounces-- <= 0) { s.dead = true; boom(s.x, s.y, '#ffd27a', 8); continue; }
        if (solid(nx, s.y)) s.vx *= -1; if (solid(s.x, ny)) s.vy *= -1;
        sfx.tone(900, 0.03, 'triangle', 0.04);
      } else { s.x = nx; s.y = ny; }
      for (const t of tanks) if (t.hp > 0 && (t !== s.owner || s.bounces < 1) && Math.hypot(t.x - s.x, t.y - s.y) < 0.42) {
        s.dead = true; t.hp--; boom(s.x, s.y, '#ff8a3a', 20); PP.shake = 6; sfx.noise(0.3, 0.15, 700);
        if (t.hp <= 0) { boom(t.x, t.y, '#ff6a2a', 60); PP.shake = 14; sfx.tone(90, 0.5, 'sawtooth', 0.08, 40); endRound(t.me ? 1 : 0); }
        break;
      }
      if (s.life <= 0) s.dead = true;
    }
    shells = shells.filter(s => !s.dead);
    tracks = tracks.filter(tr => (tr.t -= dt) > 0);
  }
  function drive(t, d) {
    if (!d) return;
    const nx = t.x + Math.cos(t.a) * d, ny = t.y + Math.sin(t.a) * d;
    if (canBe(nx, t.y)) t.x = nx; if (canBe(t.x, ny)) t.y = ny;
    t.odo = (t.odo || 0) + Math.abs(d);
    if (t.odo > 0.25) { t.odo = 0; tracks.push({ x: t.x, y: t.y, a: t.a, t: 4 }); }
  }
  function brain(t, enemy, dt) {
    t.think -= dt;
    const see = los(t, enemy);
    const want = Math.atan2(enemy.y - t.y, enemy.x - t.x);
    const err = [0.35, 0.12, 0.05][level];
    t.ta += angDiff(t.ta, want + (t.wobble || 0)) * Math.min(1, dt * [2.2, 4, 6][level]);
    if (t.think <= 0) { t.think = 0.6; t.wobble = rand(-err, err); if (!see) t.path = pathTo(t, enemy.x, enemy.y); else t.path = []; }
    if (see && Math.abs(angDiff(t.ta, want)) < 0.12 && enemy.hp > 0) fire(t);
    // movimento: segue il percorso, oppure si sposta di lato quando ha linea di tiro
    const tgt = t.path && t.path[0];
    if (tgt) {
      if (Math.hypot(tgt[0] - t.x, tgt[1] - t.y) < 0.3) t.path.shift();
      else { const a = Math.atan2(tgt[1] - t.y, tgt[0] - t.x), d = angDiff(t.a, a); t.a += clamp(d * 5, -2.8, 2.8) * dt; if (Math.abs(d) < 0.6) drive(t, 2.2 * dt); }
    } else if (see) {
      const side = want + Math.PI / 2 * (Math.sin(PP.time * 0.7 + t.x) > 0 ? 1 : -1), d = angDiff(t.a, side);
      t.a += clamp(d * 4, -2.8, 2.8) * dt; if (Math.abs(d) < 0.8) drive(t, 1.4 * dt);
    }
  }
  function boom(x, y, col, n) { PP.burst(sx(x), sy(y), [col, '#fff', '#555'], n, 220 * geo.c / 50, 3, 0.7, 0); }
  function endRound(w) {
    if (auto) { setupRound(); return; }
    roundOver = true; roundT = 0; wins[w]++;
    msg = w === 0 ? 'Round won!' : 'Round lost';
    if (w === 0) sfx.win(); else sfx.lose();
    if (Math.max(...wins) >= 3) setTimeout(finish, 1200);
  }
  function finish() {
    if (over) return; over = true;
    const win = wins[0] >= 3, st = store.get('stats', { w: 0, g: 0 }); st.g++; if (win) st.w++; store.set('stats', st);
    PP.game.overDelay = 200;
    PP.result({ title: win ? 'Victory!' : 'Defeated', score: `${wins[0]} – ${wins[1]}`, label: 'rounds', record: false, stats: [{ label: 'Duels won', value: st.w }, { label: 'Played', value: st.g }] });
  }

  // ── DISEGNO ─────────────────────────────────────
  function layout() {
    const W = PP.W, H = PP.H, top = 50, padB = touchUI ? 120 : 12;
    const c = Math.min((W - 16) / GW, (H - top - padB) / GH);
    geo = { W, H, c, x0: (W - c * GW) / 2, y0: top + (H - top - padB - c * GH) / 2 };
  }
  const sx = x => geo.x0 + x * geo.c, sy = y => geo.y0 + y * geo.c;
  function tank(ctx, t) {
    const c = geo.c;
    ctx.save(); ctx.translate(sx(t.x), sy(t.y));
    A.shadow(ctx, 3, 5, c * 0.45, c * 0.4, 0.4);
    ctx.rotate(t.a);
    // cingoli
    ctx.fillStyle = '#2a2a2e';
    for (const sd of [-1, 1]) { ctx.beginPath(); ctx.roundRect(-c * 0.4, sd * c * 0.3 - c * 0.1, c * 0.8, c * 0.2, c * 0.06); ctx.fill(); }
    ctx.strokeStyle = '#4a4a50'; ctx.lineWidth = 1;
    const off = ((t.odo || 0) * 40) % 6;
    for (const sd of [-1, 1]) for (let k = -c * 0.38 + off; k < c * 0.38; k += 6) { ctx.beginPath(); ctx.moveTo(k, sd * c * 0.3 - c * 0.1); ctx.lineTo(k, sd * c * 0.3 + c * 0.1); ctx.stroke(); }
    // scafo
    const g = ctx.createLinearGradient(0, -c * 0.25, 0, c * 0.25); g.addColorStop(0, A.shade(t.col, 0.25)); g.addColorStop(1, A.shade(t.col, -0.3));
    ctx.fillStyle = g; ctx.beginPath(); ctx.roundRect(-c * 0.34, -c * 0.22, c * 0.68, c * 0.44, c * 0.08); ctx.fill();
    ctx.strokeStyle = A.shade(t.col, -0.5); ctx.lineWidth = 1.2; ctx.stroke();
    ctx.rotate(t.ta - t.a);
    // cannone e torretta
    const rc = (t.recoil || 0) * c * 0.8;
    ctx.fillStyle = '#3a3a40'; ctx.fillRect(c * 0.05 - rc, -c * 0.05, c * 0.48, c * 0.1);
    A.ball(ctx, 0, 0, c * 0.17, t.col, { light: 0.35 });
    ctx.restore();
    // energia
    if (t.hp < 3 && t.hp > 0) for (let k = 0; k < 3; k++) { ctx.fillStyle = k < t.hp ? '#8bd450' : 'rgba(0,0,0,.4)'; ctx.fillRect(sx(t.x) - c * 0.3 + k * c * 0.21, sy(t.y) - c * 0.62, c * 0.18, 4); }
  }
  function draw(ctx, W, H) {
    if (!grid) { round = 1; wins = [0, 0]; setupRound(); }
    layout();
    ctx.fillStyle = '#1d1a14'; ctx.fillRect(0, 0, W, H);
    const { c } = geo;
    A.fillTex(ctx, ['sand', 'grass', 'stone'][mapIdx], { color: ['#c9ad7a', '#6c8f47', '#4f4a44'][mapIdx], seed: 5, scale: 0.7 }, geo.x0, geo.y0, c * GW, c * GH);
    for (const tr of tracks) { ctx.save(); ctx.translate(sx(tr.x), sy(tr.y)); ctx.rotate(tr.a); ctx.fillStyle = `rgba(40,30,20,${0.12 * tr.t / 4})`; ctx.fillRect(-2, -c * 0.38, 4, c * 0.16); ctx.fillRect(-2, c * 0.22, 4, c * 0.16); ctx.restore(); }
    for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) {
      const ch = grid[y][x]; if (ch === '.') continue;
      const X = sx(x), Y = sy(y);
      if (ch === '#') {
        ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.fillRect(X + 3, Y + 5, c, c);
        ctx.save(); ctx.beginPath(); ctx.rect(X, Y, c, c); ctx.clip(); A.fillTex(ctx, 'stone', { color: '#7a746a', seed: 9 }, X, Y, c, c, -X, -Y); ctx.restore();
        ctx.fillStyle = 'rgba(255,255,255,.12)'; ctx.fillRect(X, Y, c, 3); ctx.strokeStyle = 'rgba(0,0,0,.3)'; ctx.strokeRect(X + 0.5, Y + 0.5, c - 1, c - 1);
      } else {
        ctx.fillStyle = 'rgba(0,0,0,.3)'; ctx.fillRect(X + 4, Y + 6, c - 4, c - 4);
        ctx.save(); ctx.beginPath(); ctx.rect(X + 2, Y + 2, c - 4, c - 4); ctx.clip(); A.fillTex(ctx, 'wood', { color: '#b8813f', dark: '#7a4a1e', rings: 20, seed: 6, warp: 0.5 }, X, Y, c, c); ctx.restore();
        ctx.strokeStyle = '#5a3412'; ctx.lineWidth = 2; ctx.strokeRect(X + 3, Y + 3, c - 6, c - 6); ctx.beginPath(); ctx.moveTo(X + 4, Y + 4); ctx.lineTo(X + c - 4, Y + c - 4); ctx.stroke();
      }
    }
    for (const t of tanks) if (t.hp > 0) tank(ctx, t);
    for (const s of shells) { A.glow(ctx, sx(s.x), sy(s.y), c * 0.35, '#ffd27a', 0.6); A.ball(ctx, sx(s.x), sy(s.y), Math.max(2.5, c * 0.07), '#3a3a40'); }
    PP.drawFx();
    PP.text(`Round ${round}`, 14, 22, 16, '#fff', 'left', 850);
    PP.text(`You ${wins[0]} – ${wins[1]} CPU · ${LEVELS[level].label}`, 14, 41, 11.5, 'rgba(255,255,255,.75)', 'left', 650);
    if (roundOver && msg) PP.text(msg, W / 2, H / 2, 28, '#fff', 'center', 900);
    if (touchUI) {
      const r = 46, bx = 70, by = H - 66;
      ctx.fillStyle = 'rgba(255,255,255,.1)'; ctx.beginPath(); ctx.arc(bx, by, r, 0, 7); ctx.fill();
      const kx = stick.on ? clamp(stick.dx, -r, r) : 0, ky = stick.on ? clamp(stick.dy, -r, r) : 0;
      A.ball(ctx, bx + kx, by + ky, 22, '#8a929c', { light: 0.4 });
      tbFire = A.button(ctx, W - 130, H - 92, 110, 56, 'Fire', { primary: true, color: '#e8463c', text: '#fff', size: 17 });
    }
    A.vignette(ctx, W, H, 0.4);
  }

  // ── INPUT ───────────────────────────────────────
  let aim = null, fireHeld = false, touchUI = false, tbFire = null, auto = false;
  const stick = { on: false, dx: 0, dy: 0, id: null };
  function pointerDown(p) {
    if (!grid) return;
    if (p.type === 'touch') touchUI = true;
    if (touchUI) {
      if (A.hit(p, tbFire)) { fireHeld = true; fireId = p.id; return; }
      if (p.x < PP.W / 2) { stick.on = true; stick.id = p.id; stick.ox = 70; stick.oy = PP.H - 66; stick.dx = p.x - 70; stick.dy = p.y - (PP.H - 66); return; }
      aim = { x: (p.x - geo.x0) / geo.c, y: (p.y - geo.y0) / geo.c }; fire(tanks[0]); return;
    }
    aim = { x: (p.x - geo.x0) / geo.c, y: (p.y - geo.y0) / geo.c }; fireHeld = true;
  }
  let fireId = null;
  function pointerMove(p) {
    if (stick.on && p.id === stick.id) { stick.dx = p.x - 70; stick.dy = p.y - (PP.H - 66); return; }
    if (!touchUI && geo.c) aim = { x: (p.x - geo.x0) / geo.c, y: (p.y - geo.y0) / geo.c };
  }
  function pointerUp(p) {
    if (p.id === stick.id) { stick.on = false; stick.id = null; }
    if (!touchUI || p.id === fireId) fireHeld = false;
  }
  function keyDown(code) { if (code.startsWith('Arrow') || 'KeyWKeyAKeySKeyD'.includes(code)) { if (!touchUI) aim = null; } }

  function demo(n) {
    start(); auto = true;
    round = [1, 2, 3, 1][n]; wins = [[0, 0], [1, 0], [2, 1], [0, 0]][n]; setupRound();
    for (let k = 0; k < [0, 140, 200, 30][n]; k++) update(1 / 60);
    if (roundOver) { setupRound(); }
    PP.clearFx();
  }
  const _start = start;

  function icon(c, S) {
    A.fillTex(c, 'sand', { color: '#c9ad7a', seed: 5 }, 0, 0, S, S);
    geo = { c: S / 3.2, x0: 0, y0: 0 };
    tank(c, { x: 1.1, y: 2.1, a: -0.6, ta: -0.4, hp: 3, col: '#6aa84f' });
    tank(c, { x: 2.3, y: 1.0, a: 2.5, ta: 2.6, hp: 3, col: '#c0603a' });
    A.glow(c, S * 0.55, S * 0.5, S * 0.08, '#ffd27a', 0.8);
  }

  PP.run({
    id: GAME_ID,
    title: 'Tank Duel',
    intro: 'Face an enemy tank in a walled arena. Shells bounce once off walls — use that to hit around corners.\nBlow up crates for cover. First to three rounds wins.',
    stats: () => { const st = store.get('stats', { w: 0, g: 0 }); return [{ label: 'Duels won', value: st.w, hi: true }, { label: 'Played', value: st.g }]; },
    choices: () => [{ label: 'Enemy', style: 'cards', value: level, options: LEVELS, onChange: i => { level = i; store.set('level', i); } }],
    pauseText: () => `Round ${round} · ${wins[0]} – ${wins[1]}`,
    init() { level = store.get('level', 1); touchUI = 'ontouchstart' in window && matchMedia('(pointer: coarse)').matches; },
    start() { auto = false; aim = null; _start(); }, update, draw, pointerDown, pointerMove, pointerUp, keyDown, demo, icon,
  });
})();
