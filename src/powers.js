// Powers: one per player, chosen before a round. Some are passive, the rest are
// triggered and then recharge. Also the things powers leave on the board (paint balls,
// mines, barriers) and the orbs that recharge a power when collected.
// Headless-friendly, like the rest of the simulation.

export const POWERS = {
  none: { name: 'Classic', icon: '⭕', text: 'No power. Just you and your line.' },
  splash: { name: 'Splash', icon: '💦', cd: 14, text: 'Paint a circle of land all around you.' },
  blast: { name: 'Blast', icon: '📣', cd: 14, text: 'Paint a wide cone of land in front of you.' },
  ball: { name: 'Paint Ball', icon: '🔴', cd: 16, text: 'Fire a ball that knocks out a rival it hits, then bursts into paint.' },
  mine: { name: 'Mines', icon: '💣', cd: 9, text: 'Drop a mine. A rival who touches it sets off a burst of your paint.' },
  drip: { name: 'Drip Trail', icon: '🫧', cd: 16, dur: 5, text: 'For a few seconds, leave splats of paint along your path.' },
  shock: { name: 'Shockwave', icon: '🌀', cd: 30, text: 'Wipe out nearby rivals and their land.' },
  dash: { name: 'Dash', icon: '💨', cd: 12, dur: 1.2, text: 'Surge forward, painting the ground you cross.' },
  turf: { name: 'Home Turf', icon: '🏠', passive: true, text: 'Always on: move faster on your own land.' },
  rover: { name: 'Explorer', icon: '🧭', passive: true, text: 'Always on: move faster outside your land.' },
  quick: { name: 'Quick Feet', icon: '👟', passive: true, text: 'Always on: move a little faster everywhere.' },
  zap: { name: 'Zap', icon: '⚡', cd: 28, dur: 3, text: 'Electrify the air around you: rivals who come close are knocked out.' },
  wall: { name: 'Barrier', icon: '🛡️', cd: 18, text: 'Raise a ring of barrier around you that rivals cannot cross.' },
  tail: { name: 'Iron Tail', icon: '🔗', cd: 20, dur: 6, text: 'For a few seconds your line is solid: rivals bounce off it.' },
  eagle: { name: 'Eagle Eye', icon: '🦅', passive: true, text: 'Always on: see more of the world around you.' },
  radar: { name: 'Radar', icon: '📡', passive: true, text: 'Always on: beacons show where power orbs are.' },
};
export const POWER_KEYS = Object.keys(POWERS);
export const FX = ['', 'drip', 'dash', 'zap', 'tail']; // timed effects (index is what goes over the network)

// sizes, in cells
const SPLASH_R = 9, BLAST_R = 19, BLAST_COS = Math.cos(0.52), BALL_R = 7, BALL_HIT = 1.7, MINE_R = 8, MINE_TRIGGER = 2.3;
const DRIP_R = 3, DASH_R = 1.6, SHOCK_R = 14, ZAP_R = 6, WALL_R = 7, ORB_GRAB = 1.8;
const MAX_MINES = 3, MAX_ORBS = 5, SPAWN_SHIELD = 2; // seconds of immunity to lethal powers after spawning
export const ZAP_CELLS = ZAP_R;

export function initPowers(game) {
  game.items = [];                                  // balls, mines, barriers, orbs
  game.block = new Uint8Array(game.world.V);        // barrier cells -> owner id
  game.orbAt = 4;                                   // when the next orb appears
}

// how fast this player moves right now, relative to normal
export function speedMul(game, p) {
  let m = 1;
  const home = game.owner[p.cell] === p.id;
  if (p.power === 'turf' && home) m *= 1.25;
  else if (p.power === 'rover' && !home) m *= 1.25;
  else if (p.power === 'quick') m *= 1.12;
  if (p.fxKind === 'dash' && p.fx > 0) m *= 2.3;
  if (p.boost > 0) m *= 1.3;
  return m;
}

// may player p step onto cell c? (barriers and solid tails belonging to others say no)
export function blockedFor(game, p, c) {
  const b = game.block[c];
  if (b && b !== p.id) return true;
  const t = game.trail[c];
  if (t && t !== p.id) { const q = game.players[t]; return q.fxKind === 'tail' && q.fx > 0; }
  return false;
}

// every cell within `radius` cells of a point, flood-filled outward from `start`
function disc(game, pos, start, radius) {
  const w = game.world, N = w.nbr, st = game._stamp, s = ++game._stampN, reach = radius * w.cellLen, out = [start];
  st[start] = s;
  for (let i = 0; i < out.length; i++) {
    const c = out[i];
    for (let j = 0; j < 6; j++) {
      const n = N[c * 6 + j];
      if (n < 0) break;
      if (st[n] !== s && w.dist(pos, n) <= reach) { st[n] = s; out.push(n); }
    }
  }
  return out;
}

// hand a set of cells to a player. Paint only claims ground: it never cuts a line.
export function paint(game, p, cells, from) {
  const w = game.world, before = p.count;
  for (const c of cells) if (game.owner[c] !== p.id) game._setOwner(c, p, game.time + Math.min(w.dist(from, c) * 1.6, 0.4));
  if (p.count === before) return 0;
  p.pieces += 1;                 // the paint may have landed apart from the rest (trimmed at the sweep)
  game._hurt.add(p.id);
  game._sweepEmpty(p);
  game.dirty = true; game.rev++;
  return p.count - before;
}

const shielded = (game, q) => game.time - q.spawnTime < SPAWN_SHIELD;
const rivalsNear = (game, p, pos, cells) => game.players.filter((q) => q && q.alive && q !== p && game.world.cellsTo(pos, q.cell) <= cells);

function explode(game, item, radius) {
  const p = game.players[item.owner];
  if (p.alive) paint(game, p, disc(game, item.pos, item.cell, radius), item.pos);
  game.events.push({ type: 'boom', id: item.owner, d: item.pos.slice(), n: item.n.slice() });
}

// trigger a player's power. Returns true if it fired.
export function usePower(game, p) {
  const def = POWERS[p.power];
  if (!def || !def.cd || !p.alive || p.cd > 0 || game.winner) return false;
  const w = game.world;
  p.cd = def.cd;
  if (def.dur) { p.fxKind = p.power; p.fx = def.dur; p.fxTick = 0; }
  switch (p.power) {
    case 'splash':
      paint(game, p, disc(game, p.pos, p.cell, SPLASH_R), p.pos);
      break;
    case 'blast': {
      const P = w.pos, o = p.pos, h = p.h;
      const cone = disc(game, o, p.cell, BLAST_R).filter((c) => {
        const x = P[c * 3] - o[0], y = P[c * 3 + 1] - o[1], z = P[c * 3 + 2] - o[2], l = Math.hypot(x, y, z);
        return l < w.cellLen * 2 || (x * h[0] + y * h[1] + z * h[2]) / l > BLAST_COS;
      });
      paint(game, p, cone, o);
      break;
    }
    case 'ball':
      game.items.push({ kind: 'ball', owner: p.id, pos: p.pos.slice(), h: p.h.slice(), n: p.n.slice(), tri: p.tri, near: p.cell, cell: p.cell, until: game.time + 1.5 });
      break;
    case 'mine': {
      const mine = game.items.filter((i) => i.kind === 'mine' && i.owner === p.id);
      if (mine.length >= MAX_MINES) game.items.splice(game.items.indexOf(mine[0]), 1);
      game.items.push({ kind: 'mine', owner: p.id, pos: p.pos.slice(), n: p.n.slice(), cell: p.cell, armed: game.time + 0.8, until: game.time + 45 });
      break;
    }
    case 'shock': {
      // rivals close by are knocked out and lose everything; rival land within the ring is cleared
      for (const q of rivalsNear(game, p, p.pos, SHOCK_R)) if (!shielded(game, q)) { game.kill(q, p, false, 'shock'); }
      for (const c of disc(game, p.pos, p.cell, SHOCK_R)) {
        const o = game.owner[c];
        if (!o || o === p.id) continue;
        game.owner[c] = 0; game.capTime[c] = game.time; game.players[o].count--; game._hurt.add(o);
      }
      game._sweepEmpty(p);
      game.dirty = true; game.rev++;
      break;
    }
    case 'wall': {
      // a ring of barrier cells around where the player stands: a bubble rivals cannot enter
      const cells = disc(game, p.pos, p.cell, WALL_R + 0.8).filter((c) => w.cellsTo(p.pos, c) >= WALL_R - 0.8);
      for (const c of cells) game.block[c] = p.id;
      game.items.push({ kind: 'wall', owner: p.id, cells, until: game.time + 6 });
      break;
    }
    default: // drip, dash, zap, tail: handled over time in stepPowers
  }
  game.events.push({ type: 'power', id: p.id, power: p.power, d: p.pos.slice(), n: p.n.slice() });
  return true;
}

function dropItem(game, item) {
  if (item.kind === 'wall') for (const c of item.cells) if (game.block[c] === item.owner) game.block[c] = 0;
}

// when should a bot press its button?
function botPower(game, p) {
  const ai = p.ai;
  if (game.time < (ai.powAt || 0)) return;
  ai.powAt = game.time + 0.35 + game.rng() * 0.3;
  if (p.cd > 0 || !POWERS[p.power].cd) return;
  const w = game.world, trailing = p.trailCells.length;
  let near = 999, ahead = false;
  for (const q of game.players) {
    if (!q || !q.alive || q === p) continue;
    const d = w.cellsTo(p.pos, q.cell);
    if (d < near) {
      near = d;
      const x = q.pos[0] - p.pos[0], y = q.pos[1] - p.pos[1], z = q.pos[2] - p.pos[2];
      ahead = (x * p.h[0] + y * p.h[1] + z * p.h[2]) / (Math.hypot(x, y, z) || 1) > 0.94;
    }
  }
  const chance = (x) => game.rng() < x;
  let go = false;
  switch (p.power) {
    case 'splash': case 'blast': case 'drip': go = trailing > 6 && chance(0.25); break;
    case 'dash': go = trailing > 4 && (near < 12 || chance(0.15)); break;
    case 'mine': go = trailing > 3 && chance(0.3); break;
    case 'ball': go = near < 24 && ahead; break;
    case 'shock': go = near < SHOCK_R - 3; break;
    case 'zap': go = near < ZAP_R + 4; break;
    case 'wall': case 'tail': go = trailing > 5 && near < 15; break;
    default:
  }
  if (go) usePower(game, p);
}

// advance cooldowns, timed effects, items and orbs by dt
export function stepPowers(game, dt) {
  const w = game.world, now = game.time;
  for (const p of game.players) {
    if (!p) continue;
    if (!p.alive) { p.fx = 0; p.fxKind = ''; p.boost = 0; continue; }
    if (p.cd > 0) p.cd = Math.max(0, p.cd - dt);
    if (p.boost > 0) p.boost = Math.max(0, p.boost - dt);
    if (p.isBot) botPower(game, p);
    if (p.fx <= 0) continue;
    p.fx -= dt;
    if (p.fxKind === 'drip') {
      p.fxTick -= dt;
      if (p.fxTick <= 0) { p.fxTick = 0.3; paint(game, p, disc(game, p.pos, p.cell, DRIP_R), p.pos); }
    } else if (p.fxKind === 'dash') {
      paint(game, p, disc(game, p.pos, p.cell, DASH_R), p.pos);
    } else if (p.fxKind === 'zap') {
      for (const q of rivalsNear(game, p, p.pos, ZAP_R)) if (!shielded(game, q)) game.kill(q, p, false, 'zap');
    }
    if (p.fx <= 0) { p.fx = 0; p.fxKind = ''; }
  }

  for (let i = game.items.length - 1; i >= 0; i--) {
    const it = game.items[i], owner = game.players[it.owner];
    let gone = now >= it.until || (it.owner && !owner.alive);
    if (it.kind === 'ball' && !gone) {
      w.hugWall(it);
      w.move(it, 0.28 * 3 * dt);
      it.cell = it.near;
      const hit = rivalsNear(game, owner, it.pos, BALL_HIT).find((q) => !shielded(game, q));
      if (hit) game.kill(hit, owner, false, 'ball');
      if (hit || now >= it.until - dt || w.nearWall(it.pos[0], it.pos[1], it.pos[2], 2.6)) { explode(game, it, BALL_R); gone = true; }
    } else if (it.kind === 'ball' && owner.alive) {
      explode(game, it, BALL_R);
    } else if (it.kind === 'mine' && !gone && now >= it.armed) {
      if (rivalsNear(game, owner, it.pos, MINE_TRIGGER).length) { explode(game, it, MINE_R); gone = true; }
    } else if (it.kind === 'orb') {
      for (const q of game.players) {
        if (!q || !q.alive || w.cellsTo(it.pos, q.cell) > ORB_GRAB) continue;
        if (POWERS[q.power].cd) q.cd = 0; else q.boost = 5; // triggered powers recharge; the rest get a burst of speed
        game.events.push({ type: 'orb', id: q.id, d: it.pos.slice(), n: it.n.slice() });
        gone = true;
        break;
      }
    }
    if (gone) { dropItem(game, it); game.items.splice(i, 1); }
  }

  // orbs turn up at random spots (away from arena walls)
  if (now >= game.orbAt) {
    game.orbAt = now + 5 + game.rng() * 4;
    if (game.items.filter((i) => i.kind === 'orb').length < MAX_ORBS) {
      for (let tries = 0; tries < 20; tries++) {
        const c = (game.rng() * w.V) | 0, P = w.pos;
        if (w.nearWall(P[c * 3], P[c * 3 + 1], P[c * 3 + 2], 5)) continue;
        game.items.push({ kind: 'orb', owner: 0, pos: [P[c * 3], P[c * 3 + 1], P[c * 3 + 2]], n: [w.normals[c * 3], w.normals[c * 3 + 1], w.normals[c * 3 + 2]], cell: c, until: now + 40 });
        break;
      }
    }
  }
}

export function clearPowers(game) {
  for (const it of game.items) dropItem(game, it);
  game.items.length = 0;
}

// What there is to draw, flattened for the renderer and the network:
// 8 numbers per thing: kind (1 ball, 2 mine, 3 barrier post, 4 orb), owner, position, surface normal.
export const DRAW = 8;
export function drawList(game) {
  const w = game.world, out = [];
  for (const it of game.items) {
    if (it.kind === 'wall') {
      for (const c of it.cells) out.push(3, it.owner, w.pos[c * 3], w.pos[c * 3 + 1], w.pos[c * 3 + 2], w.normals[c * 3], w.normals[c * 3 + 1], w.normals[c * 3 + 2]);
    } else out.push(it.kind === 'ball' ? 1 : it.kind === 'mine' ? 2 : 4, it.owner, it.pos[0], it.pos[1], it.pos[2], it.n[0], it.n[1], it.n[2]);
  }
  return Float32Array.from(out);
}
