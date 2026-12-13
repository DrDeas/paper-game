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

// arena wall: a walker pushed at the rim stays inside, keeps moving (slides) and reaches rim cells
{
  const w = new World('arena');
  const o = { pos: [0, 0, 0], h: [1, 0, 0], n: [0, 0, 1], tri: 0, near: 0 };
  w.place(o, 0);
  o.h = [1, 0, 0];
  const rim = new Set(w.border), touched = new Set();
  let travelled = 0, slid = 0;
  for (let i = 0; i < 6000; i++) {
    const before = o.pos.slice();
    o.wall = false;
    w.turn(o, Math.max(-0.09, Math.min(0.09, w.angleTo(o, [o.pos[0], o.pos[1], 0])))); // always steer outward
    w.move(o, 0.28 / 60);
    if (o.wall) slid++;
    if (!Number.isFinite(o.pos[0] + o.pos[1]) || Math.hypot(o.pos[0], o.pos[1]) > w.extent + 1e-3) throw new Error('walker escaped the arena');
    travelled += Math.hypot(o.pos[0] - before[0], o.pos[1] - before[1]);
    if (rim.has(o.near)) touched.add(o.near);
  }
  if (!slid || touched.size < 5) throw new Error('walker never reached the wall');
  if (travelled < 6000 * (0.28 / 60) * 0.5) throw new Error('walker got stuck on the wall');
  console.log(`wall: slid on ${slid} of 6000 steps, stayed inside, visited ${touched.size} rim cells, kept ${(travelled / (6000 * 0.28 / 60) * 100).toFixed(0)}% of its speed`);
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
