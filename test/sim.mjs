// Headless soak test: bots only, checks invariants and reports how the AI fares.
import { readFile } from 'node:fs/promises';
import { World, SHAPES, loadWorld } from '../src/world.js';
const read = async (key) => { const b = await readFile(new URL(`../worlds/${key}.bin`, import.meta.url)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
import { Game, MAX_PLAYERS } from '../src/game.js';
let seed = 12345;
const rng = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const only = process.argv.slice(2);
for (const shape of Object.keys(SHAPES)) {
  if (only.length && !only.includes(shape)) continue;
  await loadWorld(shape, read);
  const w = new World(shape);
  const SECONDS = SHAPES[shape].r ? 240 : 120;
  const g = new Game(w, rng);
  g.players[1].isBot = true; g.players[1].respawnAt = 0;
  const deaths = { self: 0, cut: 0 }; let severed = 0, captures = 0, t0 = Date.now(), maxPct = 0;
  // spawning must never take or touch anyone's land: measure the real gap each time
  let minGap = 1e9;
  const realSpawn = g.spawn.bind(g);
  g.spawn = (p) => {
    const before = g.owner.slice(), trailBefore = g.trail.slice();
    const ok = realSpawn(p);
    if (!ok) return ok;
    for (let c = 0; c < w.V; c++) {
      if (before[c] && before[c] !== p.id && g.owner[c] === p.id) throw new Error('spawn took claimed land');
      if (!before[c] && !trailBefore[c]) continue;
      minGap = Math.min(minGap, w.cellsTo(p.pos, c) - 7.3);
    }
    return ok;
  };
  for (let i = 0; i < 60 * SECONDS; i++) {
    g.step(1 / 60);
    for (const q of g.players) {
      if (!q || !q.alive) continue;
      if (!Number.isFinite(q.pos[0] + q.pos[1] + q.pos[2] + q.h[0] + q.h[1] + q.h[2])) throw new Error(`${shape}: player position is not a number`);
      const T = w.tris, t = q.tri * 3;
      if (T[t] !== q.cell && T[t + 1] !== q.cell && T[t + 2] !== q.cell) throw new Error(`${shape}: player's cell is not under the player (t=${g.time.toFixed(1)})`);
    }
    for (const e of g.events) {
      if (e.type === 'death') e.by === e.id ? deaths.self++ : deaths.cut++;
      if (e.type === 'capture') captures++;
      if (e.type === 'severed') severed++;
    }
    g.events.length = 0;
    if (i % 600 === 0) {
      const counts = new Array(MAX_PLAYERS + 1).fill(0);
      for (let c = 0; c < w.V; c++) counts[g.owner[c]]++;
      for (let id = 1; id <= MAX_PLAYERS; id++) {
        const p = g.players[id];
        if (counts[id] !== p.count) throw new Error(`count mismatch p${id} ${counts[id]} vs ${p.count}`);
        if (!p.alive && counts[id]) throw new Error('dead player owns land');
        maxPct = Math.max(maxPct, g.pct(p));
      }
      // every territory must be a single connected piece
      const seen = new Uint8Array(w.V), pieces = new Array(MAX_PLAYERS + 1).fill(0);
      for (let s = 0; s < w.V; s++) {
        if (!g.owner[s] || seen[s]) continue;
        pieces[g.owner[s]]++;
        const st = [s]; seen[s] = 1;
        while (st.length) {
          const c = st.pop();
          for (let j = 0; j < 6; j++) { const n = w.nbr[c * 6 + j]; if (n >= 0 && !seen[n] && g.owner[n] === g.owner[s]) { seen[n] = 1; st.push(n); } }
        }
      }
      pieces.forEach((k, id) => { if (k > g.players[id]?.pieces) throw new Error(`p${id} territory split into ${k} pieces`); });
      for (let c = 0; c < w.V; c++) { const t = g.trail[c]; if (t && !g.players[t].alive) throw new Error('orphan trail'); }
    }
  }
  const top = g.standings().slice(0, 4).map((p) => `${p.name} ${g.pct(p).toFixed(1)}%`).join(', ');
  console.log(`${shape.padEnd(10)} ${Date.now() - t0}ms/${SECONDS}s  captures=${captures} severed=${severed} selfDeaths=${deaths.self} cuts=${deaths.cut} maxPct=${maxPct.toFixed(1)} spawns=${JSON.stringify(g.spawnStats)} minGap=${minGap.toFixed(1)} | ${top}`);
}

// win path: lower the threshold so a bot gets there, then check the planet is fully theirs
{
  const w = new World('orb');
  const g = new Game(w, rng);
  g.players[1].isBot = true; g.players[1].respawnAt = 0;
  g.winAt = 0.25;
  let win = null;
  for (let i = 0; i < 60 * 900 && !win; i++) { g.step(1 / 60); win = g.events.find((e) => e.type === 'win') || null; g.events.length = 0; }
  if (!win) throw new Error('nobody won');
  const p = g.players[win.id];
  if (g.winner !== p || p.count !== w.V || g.pct(p) !== 100) throw new Error('winner does not own 100%');
  if (g.owner.some((o) => o !== p.id) || g.trail.some((t) => t)) throw new Error('planet not fully claimed');
  if (g.players.filter((q) => q && q.alive).length !== 1) throw new Error('rivals still alive');
  const t = g.time, d = p.pos.slice(); g.step(1 / 60);
  if (p.pos.some((v, i) => v !== d[i]) || g.time <= t) throw new Error('world should hold still after a win');
  console.log(`win: ${win.name} conquered the planet at t=${t.toFixed(0)}s -> 100.0%`);
}

// arena wall: a walker pushed at the rim glides round it smoothly -- no bouncing, no slowing, no escape
{
  const w = new World('arena');
  const R = w.extent - w.cellLen * 1.3, step = 0.28 / 60;
  for (const approach of [0, 0.5, 1.2]) { // head-on, angled, glancing
    const o = { pos: [0, 0, 0], h: [1, 0, 0], n: [0, 0, 1], tri: 0, near: 0 };
    w.place(o, w.locate(0, 0, 0, 0)); // start in the middle of the board
    o.h = [Math.cos(approach), Math.sin(approach), 0];
    let onWall = 0, maxTurn = 0, minR = 9, maxR = 0, travelled = 0, reversals = 0, lastOut = 0, lastA = null, swept = 0;
    for (let i = 0; i < 9000; i++) {
      const before = o.pos.slice(), h0 = o.h.slice(), r0 = Math.hypot(o.pos[0], o.pos[1]);
      const want = [o.pos[0] * 0.5 + o.h[0], o.pos[1] * 0.5 + o.h[1], 0]; // keep steering outward and forward, like a player leaning on the wall
      w.turn(o, Math.max(-0.09, Math.min(0.09, w.angleTo(o, want))));
      w.hugWall(o, want);
      w.move(o, step);
      const r = Math.hypot(o.pos[0], o.pos[1]);
      if (!Number.isFinite(r) || r > w.extent) throw new Error('walker escaped the arena');
      travelled += Math.hypot(o.pos[0] - before[0], o.pos[1] - before[1]);
      if (r0 > R - w.cellLen * 0.25) { // settled on the wall: measure how steady the ride is
        onWall++;
        maxTurn = Math.max(maxTurn, Math.acos(Math.min(1, h0[0] * o.h[0] + h0[1] * o.h[1])));
        minR = Math.min(minR, r); maxR = Math.max(maxR, r);
        const out = r - r0;
        if (Math.abs(out) > w.cellLen * 0.02 && Math.sign(out) !== Math.sign(lastOut) && lastOut) reversals++;
        if (Math.abs(out) > w.cellLen * 0.02) lastOut = out;
        const a = Math.atan2(o.pos[1], o.pos[0]);
        if (lastA !== null) swept += ((a - lastA + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
        lastA = a;
      }
    }
    const wobble = (maxR - minR) / w.cellLen;
    if (onWall < 5000) throw new Error(`walker did not stay on the wall (approach ${approach})`);
    if (wobble > 0.3) throw new Error(`walker bounces on the wall: wobbles ${wobble.toFixed(2)} cells (approach ${approach})`);
    if (maxTurn > 0.05) throw new Error(`walker is jerked on the wall: ${(maxTurn * 57.3).toFixed(1)} degrees in one step (approach ${approach})`);
    if (travelled < 9000 * step * 0.98) throw new Error('walker lost speed on the wall');
    console.log(`wall glide (approach ${approach}): ${(Math.abs(swept) / (Math.PI * 2)).toFixed(1)} laps, wobble ${wobble.toFixed(3)} cells, sharpest turn ${(maxTurn * 57.3).toFixed(2)} deg/step, ${reversals} in-out reversals, speed kept ${(travelled / (9000 * step) * 100).toFixed(0)}%`);
  }
}

// arena: a loop that runs out to the wall, along it, and back home claims the land right up to the rim
{
  const w = new World('arena');
  const g = new Game(w, rng);
  for (const q of g.players) if (q && q.isBot) q.respawnAt = 1e9; // nobody else on the board
  const p = g.join('Tester');
  const home = p.pos.slice(), out = Math.atan2(home[1], home[0]) || 0;
  const rim = (a) => [Math.cos(a) * w.extent * 1.5, Math.sin(a) * w.extent * 1.5, 0];
  let phase = 0, a0 = 0, steps = 0;
  const before = p.count;
  for (; steps < 60 * 90 && p.alive; steps++) {
    const r = Math.hypot(p.pos[0], p.pos[1]), a = Math.atan2(p.pos[1], p.pos[0]);
    if (phase === 0) { // straight out to the wall
      p.want = [rim(out)[0] - p.pos[0], rim(out)[1] - p.pos[1], 0];
      if (r > w.extent * 0.985) { phase = 1; a0 = a; }
    } else if (phase === 1) { // lean on the wall and slide round it for a while
      p.want = [rim(a + 0.5)[0] - p.pos[0], rim(a + 0.5)[1] - p.pos[1], 0];
      const da = ((a - a0 + Math.PI * 3) % (Math.PI * 2)) - Math.PI; // signed angle travelled round the rim
      if (da > 0.6) phase = 2;
    } else { // back home
      p.want = [home[0] - p.pos[0], home[1] - p.pos[1], 0];
      if (p.trailCells.length === 0) break;
    }
    g.step(1 / 60);
  }
  if (!p.alive) throw new Error('arena: sliding along the wall killed the player');
  if (p.trailCells.length !== 0) throw new Error('arena: never made it home');
  let rimOwned = 0;
  for (const c of w.border) if (g.owner[c] === p.id) rimOwned++;
  if (rimOwned < 30) throw new Error(`arena: loop against the wall captured only ${rimOwned} rim cells`);
  console.log(`wall capture: out, along the wall and home in ${(steps / 60).toFixed(0)}s -> ${g.pct({ count: before }).toFixed(1)}% to ${g.pct(p).toFixed(1)}%, owning ${rimOwned} cells on the rim`);
}

// arena: a player running straight at the wall can set off round it in EITHER direction by
// steering that way as they arrive. (Doubling back along a line you have just drawn still
// crosses it, as anywhere else.)
for (const dir of [1, -1]) {
  const w = new World('arena');
  const g = new Game(w, () => 0.37); // same start both times
  for (const q of g.players) if (q && q.isBot) q.respawnAt = 1e9;
  const p = g.join('Tester');
  const ang = () => Math.atan2(p.pos[1], p.pos[0]);
  // run straight at the wall and only pick a direction in the last couple of cells
  for (let i = 0; i < 60 * 30 && Math.hypot(p.pos[0], p.pos[1]) < w.extent - w.cellLen * 3; i++) { p.want = [p.pos[0], p.pos[1], 0]; g.step(1 / 60); }
  let total = 0, last = ang();
  for (let i = 0; i < 60 * 4 && p.alive; i++) {
    const a = ang() + dir * 0.6;
    p.want = [Math.cos(a) * 3 - p.pos[0], Math.sin(a) * 3 - p.pos[1], 0]; // "go that way along the wall"
    g.step(1 / 60);
    total += ((ang() - last + Math.PI * 3) % (Math.PI * 2)) - Math.PI; last = ang();
  }
  if (!p.alive) throw new Error('arena: setting off along the wall killed the player');
  if (total * dir < 0.3) throw new Error(`arena: asked to go ${dir > 0 ? 'anticlockwise' : 'clockwise'} round the wall but went ${total.toFixed(2)} rad`);
  console.log(`wall direction: asked for ${dir > 0 ? 'anticlockwise' : 'clockwise'}, travelled ${Math.abs(total).toFixed(2)} rad that way in 4s`);
}

// ---- powers: each one does what it says ----
{
  const { POWERS, usePower, speedMul } = await import('../src/powers.js');
  const setup = (power, rivalAhead = 0, rivalSide = 0) => {
    const w = new World('arena'), g = new Game(w, rng);
    for (const q of g.players) if (q && q.isBot) q.respawnAt = 1e9;
    const p = g.join('Tester', 1, power);
    p.want = null;
    for (let i = 0; i < 60 * 3.3; i++) g.step(1 / 60); // leave home, let the power charge
    if (p.trailCells.length < 5 || p.cd > 0) throw new Error('power test setup failed');
    let q = null;
    if (rivalAhead || rivalSide) { // a rival placed relative to the player: ahead (+) / behind (-), and to the side
      q = g.players[2]; q.isBot = false; q.alive = true; q.name = 'Rival'; q.spawnTime = -99; q.cd = 99; q.trailCells.length = 0;
      const a = rivalAhead * w.cellLen, b = rivalSide * w.cellLen, c = w.locate(p.pos[0] + p.h[0] * a - p.h[1] * b, p.pos[1] + p.h[1] * a + p.h[0] * b, p.pos[2], p.cell);
      w.place(q, c); q.cell = c; q.h = p.h.slice();
      g.owner[c] = q.id; q.count = 1; // a toehold so it counts as a player with land
      for (const n of w.nbr.subarray(c * 6, c * 6 + 6)) if (n >= 0 && !g.owner[n]) { g.owner[n] = q.id; q.count++; }
    }
    return { w, g, p, q };
  };
  const run = (g, seconds) => { for (let i = 0; i < 60 * seconds; i++) g.step(1 / 60); };
  const fail = (m) => { throw new Error('power: ' + m); };
  const done = [];

  for (const k of ['splash', 'blast']) {
    const { g, p } = setup(k), before = p.count;
    if (!usePower(g, p)) fail(k + ' did not fire');
    if (p.count < before + 100) fail(`${k} painted only ${p.count - before} cells`);
    if (usePower(g, p)) fail(k + ' ignored its cooldown');
    done.push(`${k} +${p.count - before} cells`);
  }
  { // paint ball: knocks out the rival it reaches, then bursts into paint
    const { g, p, q } = setup('ball', 14), before = p.count;
    usePower(g, p); run(g, 1.6);
    if (q.alive) fail('paint ball did not knock out the rival ahead');
    if (p.count < before + 60 || g.items.some((i) => i.kind === 'ball')) fail('paint ball did not burst into paint');
    done.push('ball hit + burst');
  }
  { // mine: sits there until a rival touches it
    const { w, g, p, q } = setup('mine', 0, 30);
    usePower(g, p);
    const mine = g.items.find((i) => i.kind === 'mine'), before = p.count;
    run(g, 1);
    if (!g.items.includes(mine) || p.count > before + 40) fail('mine went off with nobody near');
    w.place(q, mine.cell); q.cell = mine.cell; g.step(1 / 60);
    if (g.items.includes(mine) || p.count < before + 60) fail('mine did not burst when a rival touched it');
    done.push('mine waits, then bursts');
  }
  { // drip trail: keeps painting for its duration
    const { g, p } = setup('drip'), before = p.count;
    usePower(g, p); run(g, 2); const mid = p.count; run(g, 3.3);
    if (!(mid > before + 20 && p.count > mid + 20) || p.fxKind) fail('drip trail did not keep painting, or never ended');
    done.push(`drip +${p.count - before} cells over 5s`);
  }
  { // shockwave: rival gone, their land cleared (not handed over)
    const { g, p, q } = setup('shock', 6), mine = p.count;
    usePower(g, p);
    if (q.alive) fail('shockwave did not knock out the nearby rival');
    if (g.owner.some((o) => o === q.id) || p.count !== mine) fail('shockwave should clear rival land, not hand it over');
    done.push('shockwave clears rival + land');
  }
  { // dash: much faster, and paints the ground crossed
    const a = setup('dash'), b = setup('none');
    const a0 = a.p.pos.slice(), b0 = b.p.pos.slice(), before = a.p.count;
    usePower(a.g, a.p); run(a.g, 1); run(b.g, 1);
    const da = Math.hypot(a.p.pos[0] - a0[0], a.p.pos[1] - a0[1]), db = Math.hypot(b.p.pos[0] - b0[0], b.p.pos[1] - b0[1]);
    if (da < db * 1.8 || a.p.count < before + 20) fail(`dash: ${(da / db).toFixed(2)}x speed, +${a.p.count - before} cells`);
    done.push(`dash ${(da / db).toFixed(1)}x speed, paints`);
  }
  { // the three speed powers
    const { g, p } = setup('turf');
    const mul = (power, home) => { p.power = power; p.cell = home ? g.owner.indexOf(p.id) : p.trailCells[p.trailCells.length - 1]; return speedMul(g, p); };
    const got = [mul('turf', true), mul('turf', false), mul('rover', true), mul('rover', false), mul('quick', true), mul('quick', false), mul('none', false)];
    if (!(got[0] > 1.2 && got[1] === 1 && got[2] === 1 && got[3] > 1.2 && got[4] > 1.05 && got[5] > 1.05 && got[6] === 1)) fail('speed powers wrong: ' + got);
    done.push('speed powers');
  }
  { // zap: rivals who come close are knocked out
    const { g, p, q } = setup('zap', 4);
    usePower(g, p); run(g, 0.2);
    if (q.alive || p.kills !== 1) fail('zap did not knock out the rival next to you');
    done.push('zap');
  }
  { // barrier: a ring round the player that a rival cannot get inside
    const { w, g, p, q } = setup('wall', 0, 14);
    const centre = p.pos.slice();
    usePower(g, p);
    const wall = g.items.find((i) => i.kind === 'wall');
    if (!wall || wall.cells.length < 30) fail('barrier was not raised');
    let closest = 99;
    for (let i = 0; i < 75; i++) { // long enough to reach the ring and be turned away
      q.want = [centre[0] - q.pos[0], centre[1] - q.pos[1], 0]; // charge at the middle of the ring
      g.step(1 / 60);
      closest = Math.min(closest, Math.hypot(q.pos[0] - centre[0], q.pos[1] - centre[1]) / w.cellLen);
    }
    if (closest > 9.5) fail('rival never reached the barrier');
    if (closest < 5) fail(`rival got inside the barrier (to ${closest.toFixed(1)} cells from its centre)`);
    q.alive = false; // (out of the way while we wait for the barrier to time out)
    run(g, 6);
    if (g.block.some((b) => b)) fail('barrier never came down');
    done.push(`barrier holds rival at ${closest.toFixed(1)} cells, then expires`);
  }
  { // iron tail: a rival crossing the line bounces off instead of cutting it (and does cut it without the power)
    for (const power of ['tail', 'none']) {
      const { w, g, p, q } = setup(power);
      const mid = p.trailCells[(p.trailCells.length / 2) | 0];
      if (power === 'tail') usePower(g, p);
      const r = g.players[2]; r.isBot = false; r.alive = true; r.spawnTime = -99; r.cd = 99; r.trailCells.length = 0; r.count = 1;
      const side = [-p.h[1], p.h[0], 0], P = w.pos, c = w.locate(P[mid * 3] + side[0] * w.cellLen * 6, P[mid * 3 + 1] + side[1] * w.cellLen * 6, 0, mid);
      w.place(r, c); r.cell = c; g.owner[c] = r.id;
      for (let i = 0; i < 60 * 2 && p.alive; i++) { r.want = [P[mid * 3] - r.pos[0], P[mid * 3 + 1] - r.pos[1], 0]; g.step(1 / 60); }
      if (power === 'tail' && !p.alive) fail('iron tail did not protect the line');
      if (power === 'none' && p.alive) fail('control: an unprotected line should have been cut');
    }
    done.push('iron tail');
  }
  { // orbs: recharge a triggered power; give a burst of speed otherwise
    for (const power of ['splash', 'quick']) {
      const { g, p } = setup(power);
      if (power === 'splash') usePower(g, p);
      g.items.push({ kind: 'orb', owner: 0, pos: p.pos.slice(), n: p.n.slice(), cell: p.cell, until: g.time + 9 });
      g.step(1 / 60);
      if (power === 'splash' ? p.cd !== 0 : !(p.boost > 4)) fail('orb did nothing for ' + power);
    }
    done.push('orbs');
  }
  for (const k of ['eagle', 'radar', 'none']) if (POWERS[k].cd) fail(k + ' should be passive');
  console.log('powers: ' + done.join(' · '));
}
