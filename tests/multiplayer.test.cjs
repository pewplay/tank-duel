// Automated multiplayer test (two simulated remote users, relay path).
// Run: node tests/multiplayer.test.cjs [--delay ms] [--jitter ms] [--duplicate 0..1] [--seed n]
// See tests/README.md.
// tank-duel online relay, finto Firebase semantica RTDB vera, diretto off.
// Due match completi (primo a 3 round, 3 colpi per carro) + rivincita
// doppio consenso (ospite accetta per primo) giocata fino in fondo,
// vincitore invertito. Il vincitore guida da tastiera (BFS sulle mappe
// note, angolo scafo stimato e corretto dalla posizione) fino a linea
// di vista libera e spara col mouse mirato sul rivale parcheggiato:
// match 1 vince l'host (shell autoritative nello stato relay viste
// dall'ospite), match 2 vince l'ospite (input stick/tastiera in relay
// + evento fire in relay esercitati davvero).
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const root = path.join(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
  fs.readFile(path.join(root, p), (e, d) => { if (e) { res.writeHead(404); res.end(); } else { res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'text/plain' }); res.end(d); } });
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const logs = [];
let errCount = 0;
function logErr(s) { errCount++; if (logs.length < 25) logs.push(s); }

(async () => {
  await new Promise(r => server.listen(0, r));
  const url = 'http://127.0.0.1:' + server.address().port + '/index.html';
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 760 }, reducedMotion: 'reduce' });
  const fake = fs.readFileSync(path.join(__dirname, 'fake-firebase.js'), 'utf8');
  await ctx.addInitScript(() => { delete window.RTCPeerConnection; });
  const __arg=(n,d)=>{const i=process.argv.indexOf('--'+n);return i>=0?+process.argv[i+1]:d;};
  await ctx.addInitScript(o=>{window.__FAKE_FB__=o;},{delay:__arg('delay',0),jitter:__arg('jitter',0),duplicate:__arg('duplicate',0),seed:__arg('seed',12345)});
  await ctx.route('https://www.gstatic.com/firebasejs/**', r => r.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: fake }));
  async function mkPage(name) {
    const p = await ctx.newPage();
    p.on('console', m => { if ((m.type() === 'error' || m.type() === 'warning') && !/AudioContext/.test(m.text())) logErr(name + ' console.' + m.type() + ': ' + m.text()); });
    p.on('pageerror', e => logErr(name + ' PAGEERROR: ' + e.message + (e.stack ? ' | ' + e.stack.split('\n').slice(0, 3).join(' ') : '')));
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

  const dom = p => p.evaluate(() => ({
    overlay: !document.getElementById('overlay').classList.contains('hidden'),
    eyebrow: document.getElementById('ov-title').textContent,
    name: document.getElementById('ov-name').textContent,
    text: document.getElementById('ov-text').textContent,
    primary: document.getElementById('ov-primary').textContent,
    hud: document.getElementById('score-panel').innerText.replace(/\s+/g, ' '),
    stats: window.__pewplayNetStats ? window.__pewplayNetStats() : null,
    p0: window.__pewplayNetProbes && window.__pewplayNetProbes.p0 ? window.__pewplayNetProbes.p0() : null,
    p1: window.__pewplayNetProbes && window.__pewplayNetProbes.p1 ? window.__pewplayNetProbes.p1() : null,
    p0a: window.__pewplayNetProbes && window.__pewplayNetProbes.p0a ? window.__pewplayNetProbes.p0a() : null,
    p1a: window.__pewplayNetProbes && window.__pewplayNetProbes.p1a ? window.__pewplayNetProbes.p1a() : null,
    p0t: window.__pewplayNetProbes && window.__pewplayNetProbes.p0t ? window.__pewplayNetProbes.p0t() : null,
    p1t: window.__pewplayNetProbes && window.__pewplayNetProbes.p1t ? window.__pewplayNetProbes.p1t() : null,
    ball: window.__pewplayNetProbes && window.__pewplayNetProbes.ball ? window.__pewplayNetProbes.ball() : null,
  }));
  // (la mira del bot e' da tastiera: la torretta segue lo scafo)

  let joinH = null, joinG = null;
  for (let i = 0; i < 80; i++) {
    const [h, g] = await Promise.all([dom(host), dom(guest)]);
    if (h.p0 && h.p1 && g.p0 && g.p1 && h.stats && g.stats) { joinH = h; joinG = g; break; }
    await sleep(150);
  }
  console.log('join HOST p0', JSON.stringify(joinH && joinH.p0), 'p1', JSON.stringify(joinH && joinH.p1), 'hud', joinH && joinH.hud,
    'GUEST p0', JSON.stringify(joinG && joinG.p0), 'p1', JSON.stringify(joinG && joinG.p1), 'hud', joinG && joinG.hud, 'errors', errCount);
  logs.slice(0, 5).forEach(l => console.log(l));
  for (const p of [host, guest]) await p.evaluate(() => { if (document.activeElement) document.activeElement.blur(); });

  const MAPS = [
    ['########################', '#......................#', '#......................#', '#....###...cc...#......#', '#...............###....#', '#...c..c........c......#', '#.........#..#.........#', '#..#....#c#..#.#....#..#', '#..#....#.#..#c#....#..#', '#.........#..#.........#', '#......c........c..c...#', '#....###...............#', '#......#...cc...###....#', '#......................#', '#......................#', '########################'],
    ['########################', '#......................#', '#..........##..........#', '#...##.....##....c##...#', '#...##..c..##..c..##...#', '#..........##....c.....#', '#......................#', '#..c..####.c..####..c..#', '#..c..####..c.####..c..#', '#......................#', '#.....c....##..........#', '#...##..c..##..c..##...#', '#...##c....##.....##...#', '#..........##..........#', '#......................#', '########################'],
    ['########################', '#......................#', '#......................#', '#....##..##..##..##....#', '#....##c.##..##cc##....#', '#....##..###.##..##....#', '#......................#', '#..c...###..c..........#', '#..........c..###...c..#', '#......................#', '#....##..##.###..##....#', '#....##cc##..##.c##....#', '#....##..##..##..##....#', '#......................#', '#......................#', '########################']
  ];
  const solidAt = (map, x, y) => { const r = map[Math.floor(y)]; const c = r && r[Math.floor(x)]; return c === '#' || c === 'c' || c === undefined; };
  const losClear = (map, a, b) => {
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.ceil(d * 10));
    for (let k = 1; k < n; k++) { const t = k / n; if (solidAt(map, a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)) return false; }
    return true;
  };
  function bfs(map, from, to) {
    // Dijkstra with clearance penalty: tight 1-cell corridors between
    // crates/walls wedge the hull, prefer open routes.
    const key = (x, y) => y * 24 + x;
    const prev = new Map(), dist = new Map([[key(from[0], from[1]), 0]]);
    const q = [[0, from]];
    while (q.length) {
      q.sort((a, b) => a[0] - b[0]);
      const [d, [x, y]] = q.shift();
      if (d > dist.get(key(x, y))) continue;
      if (x === to[0] && y === to[1]) break;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx > 23 || ny > 15) continue;
        if (solidAt(map, nx + 0.5, ny + 0.5) && !(nx === to[0] && ny === to[1])) continue;
        let pen = 0;
        for (const [ax, ay] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]])
          if (solidAt(map, nx + ax + 0.5, ny + ay + 0.5)) pen += 0.7;
        const nd = d + 1 + pen;
        if (nd < (dist.get(key(nx, ny)) ?? Infinity)) {
          dist.set(key(nx, ny), nd); prev.set(key(nx, ny), [x, y]); q.push([nd, [nx, ny]]);
        }
      }
    }
    if (!prev.has(key(to[0], to[1]))) return [];
    const path = []; let cur = to;
    while (cur) { path.unshift([cur[0] + 0.5, cur[1] + 0.5]); cur = prev.get(key(cur[0], cur[1])); }
    return path.slice(1);
  }
  const angDiff = (a, b) => { let d = b - a; while (d > Math.PI) d -= Math.PI * 2; while (d < -Math.PI) d += Math.PI * 2; return d; };

  async function playMatch(label, winner) {
    const t0 = Date.now();
    const winPage = winner === 'host' ? host : guest;
    let shellSeen = false, shots = 0, winnerMoved = false;
    let est = winner === 'host' ? 0 : Math.PI, lastRound = 0, spawnPos = null;
    let held = null, lastTick = Date.now(), posHist = [], fireTicks = 0, repositionUntil = 0, driveTarget = null, driveTargetAt = 0;
    let heldTurn = null;
    const setKey = async k => {
      if (heldTurn) { await winPage.keyboard.up(heldTurn); heldTurn = null; }
      if (held === k) return;
      if (held) await winPage.keyboard.up(held);
      held = k;
      if (held) await winPage.keyboard.down(held);
    };
    const setDrive = async turn => {
      if (held !== 'ArrowUp') await setKey('ArrowUp');
      if (heldTurn !== turn) {
        if (heldTurn) await winPage.keyboard.up(heldTurn);
        heldTurn = turn;
        if (heldTurn) await winPage.keyboard.down(heldTurn);
      }
    };
    for (let i = 0; i < 2400; i++) {
      const now = Date.now(), dt = Math.min(0.3, (now - lastTick) / 1000); lastTick = now;
      if (held === 'ArrowRight') est += 2.8 * dt;
      if (held === 'ArrowLeft') est -= 2.8 * dt;
      const [h, g] = await Promise.all([dom(host), dom(guest)]);
      if (h.overlay && g.overlay && h.primary === 'Rematch' && g.primary === 'Rematch' &&
          /Victory!|Defeated/.test(h.name) && /Victory!|Defeated/.test(g.name)) {
        await setKey(null);
        console.log(label, 'finished in', ((Date.now() - t0) / 1000).toFixed(1), 's shots', shots,
          'shellSeen', shellSeen, 'winnerMoved', winnerMoved,
          'HOST', h.name, '|', h.text, ' GUEST', g.name, '|', g.text, 'errors', errCount);
        return { h, g, shellSeen, shots, winnerMoved };
      }
      if (h.ball && h.p1 && Math.hypot(h.ball[0] - h.p1[0], h.ball[1] - h.p1[1]) > 0.5) shellSeen = true;
      if (h.overlay || g.overlay || !h.p0 || !h.p1) { await setKey(null); await sleep(150); continue; }
      const round = +(h.hud.match(/Round (\d)/i) || [0, 1])[1];
      const me = winner === 'host' ? h.p0 : h.p1;
      const heading = winner === 'host' ? h.p0a : h.p1a;
      if (typeof heading === 'number') est = heading; // true hull angle, no drift
      const foe = winner === 'host' ? h.p1 : h.p0;
      if (round !== lastRound) { lastRound = round; est = winner === 'host' ? 0 : Math.PI; spawnPos = me; posHist = []; driveTarget = null; await setKey(null); }
      if (spawnPos && Math.hypot(me[0] - spawnPos[0], me[1] - spawnPos[1]) > 2) winnerMoved = true;
      const map = MAPS[(round - 1) % 3];
      const dist = Math.hypot(foe[0] - me[0], foe[1] - me[1]);
      if (i % 100 === 0) console.log(label, 'tick', i, 'round', round, 'me', me.map(v => v.toFixed(2)).join(','),
        'foe', foe.map(v => v.toFixed(2)).join(','), 'est', est.toFixed(2), 'held', held, 'shots', shots, 'ball', h.ball && h.ball.map(v => v.toFixed(2)).join(','), 'hud', h.hud, 'errors', errCount);
      if (dist < 1.3 && losClear(map, me, foe)) { // wall between: keep driving, not point-blank
        // point-blank: shells spawn past the foe / tanks overlap; back off
        await setKey('ArrowDown'); await sleep(900); await setKey(null);
        posHist = []; lastTick = Date.now();
        continue;
      }
      if (dist < 1.3 && losClear(map, me, foe)) {
        // Too close: shell spawns into walls/corners and bounces back.
        await setKey('ArrowDown'); await sleep(700); await setKey(null);
        posHist = []; lastTick = Date.now();
        continue;
      }
      const perp = dist ? [-(foe[1] - me[1]) / dist * 0.22, (foe[0] - me[0]) / dist * 0.22] : [0, 0];
      const shotClear = losClear(map, me, foe) &&
        losClear(map, [me[0] + perp[0], me[1] + perp[1]], [foe[0] + perp[0], foe[1] + perp[1]]) &&
        losClear(map, [me[0] - perp[0], me[1] - perp[1]], [foe[0] - perp[0], foe[1] - perp[1]]);
      if (dist <= 6 && dist >= 3 && shotClear && Date.now() > repositionUntil) {
        if (++fireTicks > 60) { fireTicks = 0; repositionUntil = Date.now() + 2500; console.log(label, 'firing stall, repositioning'); }
        await setKey(null);
        // exact mouse aim at the foe through the zoom camera
        const scr = await winPage.evaluate(([fx, fy]) => {
          const st = window.__tank.state(), r = document.getElementById('game').getBoundingClientRect();
          return [r.left + st.cam.w / 2 + (fx - st.cam.x) * st.cam.c,
                  r.top + st.cam.h / 2 + (fy - st.cam.y) * st.cam.c];
        }, foe);
        await winPage.mouse.move(scr[0], scr[1]);
        await sleep(200);
        await winPage.keyboard.press('Space');
        shots++;
        // dodge sideways at once: a missed shell bounces off the wall
        // behind the foe and comes straight back down the same line
        await setKey(null);
        const turnKey = shots % 2 ? 'ArrowLeft' : 'ArrowRight';
        await winPage.keyboard.down(turnKey); await sleep(520); await winPage.keyboard.up(turnKey);
        await setKey('ArrowUp');
        await sleep(750);
        await setKey(null);
        continue;
      }
      // anti-stallo: fermo da ~4 s mentre dovrebbe guidare -> retromarcia + svolta
      posHist.push(me); if (posHist.length > 30) posHist.shift();
      const xs = posHist.map(q => q[0]), ys = posHist.map(q => q[1]);
      const stuck = posHist.length === 30 && held === 'ArrowUp' &&
        Math.max(...xs) - Math.min(...xs) < 0.6 && Math.max(...ys) - Math.min(...ys) < 0.6;
      if (stuck) {
        // Reverse clear, turn 90deg toward arena centre, drive out.
        await setKey('ArrowDown'); await sleep(900); await setKey(null);
        const turnKey = me[1] > 8 ? 'ArrowLeft' : 'ArrowRight';
        await winPage.keyboard.down(turnKey); await sleep(560); await winPage.keyboard.up(turnKey);
        await setKey('ArrowUp'); await sleep(800); await setKey(null);
        posHist = []; lastTick = Date.now();
        continue;
      }
      fireTicks = 0;
      // Drive to a firing cell (clear shot, 2.5-5.5 away), not onto the foe:
      // shortest path to the foe wedges in 1-cell corridors by its spawn.
      // keep the chosen firing cell until reached: re-picking every tick
      // on the bigger maps makes the bot oscillate between targets
      if (driveTarget && (Math.hypot(driveTarget[0] + 0.5 - me[0], driveTarget[1] + 0.5 - me[1]) < 0.7 || Date.now() - driveTargetAt > 12000)) driveTarget = null;
      let target = driveTarget || [Math.floor(foe[0]), Math.floor(foe[1])], bestScore = Infinity;
      for (let cy = 1; cy < 15 && !driveTarget; cy++) for (let cx = 1; cx < 23; cx++) {
        if (solidAt(map, cx + 0.5, cy + 0.5)) continue;
        const c = [cx + 0.5, cy + 0.5], dc = Math.hypot(foe[0] - c[0], foe[1] - c[1]);
        if (dc < 2.5 || dc > 5.5 || !losClear(map, c, foe)) continue;
        const pp = bfs(map, [Math.floor(me[0]), Math.floor(me[1])], [cx, cy]);
        if (!pp.length && Math.hypot(me[0] - c[0], me[1] - c[1]) > 0.6) continue;
        const score = pp.length + dc * 0.3;
        if (score < bestScore) { bestScore = score; target = [cx, cy]; }
      }
      if (!driveTarget && bestScore < Infinity) { driveTarget = target; driveTargetAt = Date.now(); }
      const path = bfs(map, [Math.floor(me[0]), Math.floor(me[1])], target);
      // lookahead waypoint ~1.3 cells along the path, and drive in an arc
      // instead of turning in place: on the bigger maps the old
      // turn-then-drive bot wedged itself on the first wall corner
      let wp = foe, acc = 0, prevP = me;
      for (const p of path) {
        acc += Math.hypot(p[0] - prevP[0], p[1] - prevP[1]); prevP = p; wp = p;
        if (acc > 1.3) break;
      }
      const want = Math.atan2(wp[1] - me[1], wp[0] - me[0]);
      const diff = angDiff(est, want);
      if (Math.abs(diff) > 1.15) await setKey(diff > 0 ? 'ArrowRight' : 'ArrowLeft');
      else await setDrive(Math.abs(diff) > 0.07 ? (diff > 0 ? 'ArrowRight' : 'ArrowLeft') : null);
      await sleep(90);
    }
    await setKey(null);
    console.log(label, 'TIMEOUT', JSON.stringify(await dom(host)), JSON.stringify(await dom(guest)));
    return null;
  }

  const end1 = await playMatch('match1', 'host');

  let rematchStarted = false, end2 = null;
  if (end1) {
    await guest.click('#ov-primary');
    await sleep(900);
    const gWait = await dom(guest);
    console.log('rematch guest waiting:', gWait.overlay, '|', gWait.primary, 'errors', errCount);
    await host.click('#ov-primary');
    for (const p of [host, guest]) await p.evaluate(() => { if (document.activeElement) document.activeElement.blur(); });
    for (let i = 0; i < 80 && !rematchStarted; i++) {
      const [h, g] = await Promise.all([dom(host), dom(guest)]);
      if (!h.overlay && !g.overlay && / 0 : 0 /.test(h.hud) && / 0 : 0 /.test(g.hud)) {
        rematchStarted = true;
        console.log('rematch hud HOST', h.hud, 'GUEST', g.hud);
      } else await sleep(150);
    }
    console.log('rematch started:', rematchStarted, 'errors', errCount);
    if (rematchStarted) end2 = await playMatch('match2', 'guest');
  }

  const mirrored = (e, winner) => {
    if (!e || !(e.shellSeen || e.shots >= 3) || !e.winnerMoved) return false;
    const mh = e.h.text.match(/^Final score — (You|Rival) (\d) – (\d) (You|Rival) · Round (\d)\.$/);
    const mg = e.g.text.match(/^Final score — (You|Rival) (\d) – (\d) (You|Rival) · Round (\d)\.$/);
    if (!mh || !mg) return false;
    const scoreOk = mh[2] === mg[2] && mh[3] === mg[3] && mh[5] === mg[5];
    const winOk = winner === 'host'
      ? (e.h.name === 'Victory!' && e.g.name === 'Defeated' && mh[2] === '3' && +mh[3] < 3)
      : (e.h.name === 'Defeated' && e.g.name === 'Victory!' && +mh[2] < 3 && mh[3] === '3');
    return scoreOk && winOk;
  };
  const statsH = (await dom(host)).stats, statsG = (await dom(guest)).stats;
  console.log('stats HOST', JSON.stringify(statsH), 'GUEST', JSON.stringify(statsG));
  const ok = !!(joinH && joinG && end1 && end2 && rematchStarted && mirrored(end1, 'host') && mirrored(end2, 'guest')
    && statsH && statsG && statsH.direct === false && statsG.direct === false);
  console.log('complete:', ok, 'mirrored1', mirrored(end1, 'host'), 'mirrored2', mirrored(end2, 'guest'));
  console.log('ERRORS', errCount);
  logs.slice(0, 20).forEach(l => console.log(l));
  await browser.close();
  server.close();
  process.exit(ok && errCount === 0 ? 0 : 1);
})().catch(e => { console.error('FATAL', e); logs.slice(0, 20).forEach(l => console.log(l)); process.exit(2); });
