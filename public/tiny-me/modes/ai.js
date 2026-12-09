// PvP bots that play like real players (Bots agent, Dec 5).
// A bot is a wooden mannequin dressed in its character's kit (TM.makeRobot, like a remote player) with a name tag.
// It moves like the robot (walk / sprint speeds, the same jump + double jump and gravity, climbs the cords at the
// cord speed, rides ziplines), paths over a 3D nav graph (floor grid + every surface + jump / drop / climb / zip links),
// sees only what's in its view and line of sight, hears shots, remembers where it last saw you, and fights with the
// real numbers of its character (TM.GUN, TM.PICK, TM.ABIL cooldowns, mags and reloads, PvP damage like net.js).
//
// Arena (TM.arena): modes/index.js starts it before a PvP mode's start() when the solo menu asks for bots.
// While it's on, lib.players() lists the bots, lib.inMatch() is true and lib.isHost() is true, so the PvP rules
// of every mode run unchanged; BRAINS below tell the bots what each mode wants (hold the zone, carry the can, ...).
import { surfaces, roomData, myId } from './lib.js';

// ---------- numbers shared with the player (core.js) and PvP (net.js) ----------
const JUMP = 0.2, DOUBLE = 0.7, G_UP = 6.0, G_DOWN = 4.9, FALL_MAX = 2.25, ACC_GROUND = 7, ACC_AIR = 5, CLIMB_V = 0.45;
const PVP_K = { ball: 11, arrow: 8, pea: 4, band: 12, staple: 7 }, PVP_SWORD = 6, PVP_SLAM = 25, PVP_BLAST = 30, PVP_STOMP = 20;
const HEAD_Y = 0.042, HEAD_R = 0.03;
// preferred fighting range per weapon (m)
const RANGE = { rifle: 0.9, musket: 1.2, bow: 1.3, stapler: 1.0, sniper: 2.2, shotgun: 0.35, sword: 0.16 };
export const SKILL = {
  easy:   { settle: 0.6, react: 0.8, err: 0.16, turn: 3.5, decide: 0.65, lead: 0.35, burst: 0.4, jump: 0.12, fireMul: 1.8, see: 3.0 },
  normal: { settle: 0.4, react: 0.38, err: 0.045, turn: 7, decide: 0.35, lead: 0.75, burst: 0.7, jump: 0.35, fireMul: 1.15, see: 4.2 },
  hard:   { settle: 0.3, react: 0.2, err: 0.022, turn: 12, decide: 0.18, lead: 0.95, burst: 1, jump: 0.6, fireMul: 1, see: 5.5 },
};
const NAMES = ['Pip', 'Rusty', 'Nib', 'Bolt', 'Moss', 'Tack', 'Juniper', 'Cork'];
const COLORS = [0x4a8fe0, 0xe0533b, 0x7bd36a, 0xb07be0, 0xe8b64a, 0x5aa3a8];
const WALK = 0, JMP = 1, CLB = 2, ZIP = 3;

// ====================================================================================================
// Nav graph: nodes = floor cells (0.1 m) + surface points (0.08 m), links = walk / jump-drop / climb / zip
// ====================================================================================================
let NAV = null;
export function navGraph(TM) {
  if (NAV && NAV.pack === TM.PACK) return NAV;
  const t0 = performance.now();
  const { CANNON, G } = TM, s = surfaces(TM), N = TM.GAME.nav, RR = new CANNON.RaycastResult();
  const hit = (a, b, mask = G.WORLD) => { RR.reset(); return TM.world.raycastClosest(new CANNON.Vec3(a[0], a[1], -a[2]), new CANNON.Vec3(b[0], b[1], -b[2]), { collisionFilterMask: mask, skipBackfaces: true }, RR); };
  const X = [], Y = [], Z = [], E = [];
  const add = (x, y, z) => { X.push(x); Y.push(y); Z.push(z); E.push([]); return X.length - 1; };
  const link = (a, b, c, k, d) => E[a].push({ to: b, c, k, d });
  // floor: every other nav cell that is reachable floor with head room
  const fl = new Map(), FS = 2;
  for (let j = 0; j < N.h; j += FS) for (let i = 0; i < N.w; i += FS) {
    const x = N.x0 + (i + 1) * N.cell, z = N.z0 + (j + 1) * N.cell;
    if (!s.walk(x, z) || hit([x, 0.02, z], [x, 0.17, z], G.WORLD)) continue;
    fl.set(i / FS + ',' + j / FS, add(x, 0, z));
  }
  const nf = X.length;
  for (const [key, a] of fl) {
    const [i, j] = key.split(',').map(Number);
    for (const [di, dj] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
      const b = fl.get((i + di) + ',' + (j + dj)); if (b == null) continue;
      if (di && dj && (fl.get((i + di) + ',' + j) == null || fl.get(i + ',' + (j + dj)) == null)) continue;
      const c = Math.hypot(X[a] - X[b], Z[a] - Z[b]); link(a, b, c, WALK); link(b, a, c, WALK);
    }
  }
  // raised surfaces (one point per column: surfaces() casts top-down)
  const st = s.step, [bx0, , bz0] = s.box, up = new Map();
  for (const p of s.pts) {
    if (p[1] < 0.03) continue;
    if (hit([p[0], p[1] + 0.02, p[2]], [p[0], p[1] + 0.16, p[2]], G.WORLD)) continue;
    up.set(Math.round((p[0] - bx0) / st) + ',' + Math.round((p[2] - bz0) / st), add(p[0], p[1], p[2]));
  }
  for (const [key, a] of up) {
    const [i, j] = key.split(',').map(Number);
    for (const [di, dj] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
      const b = up.get((i + di) + ',' + (j + dj)); if (b == null || Math.abs(Y[a] - Y[b]) > 0.05) continue;
      const c = Math.hypot(X[a] - X[b], Z[a] - Z[b]); link(a, b, c, WALK); link(b, a, c, WALK);
    }
  }
  // edges of each surface: nodes missing a walk neighbour
  const n = X.length, edge = [];
  for (let a = 0; a < n; a++) if (E[a].length < (a < nf ? 8 : 8)) edge.push(a);
  const H = new Map(), HC = 0.25, hk = (x, z) => Math.floor(x / HC) + ',' + Math.floor(z / HC);
  for (const a of edge) { const k = hk(X[a], Z[a]); (H.get(k) || H.set(k, []).get(k)).push(a); }
  let jumps = 0;
  for (const a of edge) {   // a = lower end, b = higher end
    const cand = [], cx = Math.floor(X[a] / HC), cz = Math.floor(Z[a] / HC);
    for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) for (const b of H.get((cx + dx) + ',' + (cz + dz)) || []) {
      const dy = Y[b] - Y[a], hd = Math.hypot(X[b] - X[a], Z[b] - Z[a]);
      if (dy < 0.06 || hd > 0.42 || hd < 0.02) continue;
      cand.push([hd + dy * 0.3, b, hd, dy]);
    }
    cand.sort((p, q) => p[0] - q[0]);
    const took = [];
    for (const [, b, hd, dy] of cand) {
      if (took.length >= 4 || took.some(t => Math.hypot(X[t] - X[b], Z[t] - Z[b]) < 0.16 && Math.abs(Y[t] - Y[b]) < 0.06)) continue;
      // head room straight up from the low end, then a clear line across just over the high end
      if (hit([X[a], Y[a] + 0.04, Z[a]], [X[a], Y[b] + 0.18, Z[a]], G.WORLD | G.RIG)) continue;
      if (hit([X[a], Y[b] + 0.12, Z[a]], [X[b], Y[b] + 0.12, Z[b]], G.WORLD | G.RIG)) continue;
      took.push(b); jumps++;
      if (dy <= 0.8) link(a, b, hd + dy * 1.6 + 0.25, JMP);
      link(b, a, hd + 0.15 + dy * 0.2, JMP);
    }
  }
  // nearest node helper (spatial hash over everything)
  const A = new Map(), AC = 0.2;
  for (let a = 0; a < n; a++) { const k = Math.floor(X[a] / AC) + ',' + Math.floor(Z[a] / AC); (A.get(k) || A.set(k, []).get(k)).push(a); }
  function nearest(p, { below = true, maxD = 1.2, filter = null } = {}) {
    let best = -1, bd = Infinity; const cx = Math.floor(p[0] / AC), cz = Math.floor(p[2] / AC), R = Math.ceil(maxD / AC);
    for (let r = 0; r <= R; r++) {
      for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        for (const a of A.get((cx + dx) + ',' + (cz + dz)) || []) {
          if (filter && !filter(a)) continue;
          const dy = Y[a] - p[1]; if (below && dy > 0.08) continue;
          const d = Math.hypot(X[a] - p[0], Z[a] - p[2]) + Math.abs(dy) * 1.5;
          if (d < bd) { bd = d; best = a; }
        }
      }
      if (best >= 0 && bd < (r - 0.5) * AC) break;
    }
    return best;
  }
  // a patch of nodes on the surface under p (for cord tops / zip posts above the surfaces() scan, e.g. room1's high shelf)
  function patch(p, r = 0.32) {
    const h = hit([p[0], p[1] + 0.05, p[2]], [p[0], p[1] - 0.3, p[2]], G.WORLD | G.RIG); if (!h || RR.hitNormalWorld.y < 0.75) return -1;
    const y0 = RR.hitPointWorld.y, made = new Map(), st2 = 0.08;
    for (let i = -4; i <= 4; i++) for (let j = -4; j <= 4; j++) {
      const x = p[0] + i * st2, z = p[2] + j * st2; if (Math.hypot(i, j) * st2 > r) continue;
      if (!hit([x, y0 + 0.05, z], [x, y0 - 0.05, z], G.WORLD | G.RIG) || RR.hitNormalWorld.y < 0.75 || Math.abs(RR.hitPointWorld.y - y0) > 0.03) continue;
      if (hit([x, y0 + 0.02, z], [x, y0 + 0.16, z], G.WORLD)) continue;
      const a = add(x, RR.hitPointWorld.y, z); made.set(i + ',' + j, a);
      const k = Math.floor(x / AC) + ',' + Math.floor(z / AC); (A.get(k) || A.set(k, []).get(k)).push(a);
    }
    for (const [key, a] of made) { const [i, j] = key.split(',').map(Number); for (const [di, dj] of [[1, 0], [0, 1], [1, 1], [1, -1]]) { const b2 = made.get((i + di) + ',' + (j + dj)); if (b2 != null) { const c = Math.hypot(X[a] - X[b2], Z[a] - Z[b2]); link(a, b2, c, WALK); link(b2, a, c, WALK); } } }
    nav.n = X.length;
    return made.get('0,0') ?? (made.size ? [...made.values()][0] : -1);
  }
  const nav = { n };
  // climbing cords: bottom on the floor (or whatever is under it), top = the surface the cord ends over
  const climbs = (TM.GAME.climbs || []).map((c, ci) => {
    const lo = nearest([c.a[0], c.a[1] + 0.02, c.a[2]], { maxD: 0.35 });
    let top = nearest([c.b[0], c.b[1] - 0.04, c.b[2]], { maxD: 0.45, filter: a => Math.abs(Y[a] - (c.b[1] - 0.085)) < 0.2 });
    if (top < 0) top = patch([c.b[0], c.b[1] - 0.04, c.b[2]]);
    if (lo < 0 || top < 0 || lo === top) return null;
    const len = Math.hypot(c.b[0] - c.a[0], c.b[1] - c.a[1], c.b[2] - c.a[2]);
    link(lo, top, len / CLIMB_V * 0.55 + 0.3, CLB, { ci, up: 1 }); link(top, lo, len / CLIMB_V * 0.5 + 0.3, CLB, { ci, up: 0 });
    return { ci, lo, top };
  }).filter(Boolean);
  // ziplines: from the post's surface at the high end to whatever is under the low end (downhill only)
  const zips = (TM.GAME.ziplines || []).map((z, zi) => {
    let [a, b, aB, bB] = [z.a, z.b, z.aBase, z.bBase]; if (a[1] < b[1]) { [a, b, aB, bB] = [b, a, bB, aB]; }
    let s0 = nearest([a[0], aB + 0.03, a[2]], { maxD: 0.4, filter: q => Math.abs(Y[q] - aB) < 0.15 });
    if (s0 < 0) s0 = patch([a[0], aB + 0.03, a[2]]);
    const s1 = nearest([b[0], b[1] - 0.17, b[2]], { maxD: 0.6 });
    if (s0 < 0 || s1 < 0) return null;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    link(s0, s1, len / 1.6 + 0.4, ZIP, { zi, a, b });
    return { zi, s0, s1 };
  }).filter(Boolean);
  NAV = { pack: TM.PACK, X, Y, Z, E, n: X.length, nf, nearest, climbs, zips, jumps, ms: performance.now() - t0 };
  return NAV;
}

// A* (binary heap) from node a to node b; returns [{i, k, d}] (the link used to arrive at each node)
export function astar(nav, a, b, maxIt = 60000) {
  const { X, Y, Z, E, n } = nav;
  if (a < 0 || b < 0) return null;
  if (a === b) return [];
  const g = new Float32Array(n).fill(Infinity), from = new Int32Array(n).fill(-1), via = new Array(n), closed = new Uint8Array(n);
  const heap = [], hf = [];
  const h = i => Math.hypot(X[i] - X[b], Z[i] - Z[b]) + Math.abs(Y[i] - Y[b]) * 0.8;
  const push = (i, f) => { heap.push(i); hf.push(f); let k = heap.length - 1; while (k > 0) { const p = (k - 1) >> 1; if (hf[p] <= hf[k]) break; [heap[p], heap[k]] = [heap[k], heap[p]]; [hf[p], hf[k]] = [hf[k], hf[p]]; k = p; } };
  const pop = () => { const top = heap[0], li = heap.pop(), lf = hf.pop(); if (heap.length) { heap[0] = li; hf[0] = lf; let k = 0; for (;;) { const l = 2 * k + 1, r = l + 1; let m = k; if (l < heap.length && hf[l] < hf[m]) m = l; if (r < heap.length && hf[r] < hf[m]) m = r; if (m === k) break; [heap[m], heap[k]] = [heap[k], heap[m]]; [hf[m], hf[k]] = [hf[k], hf[m]]; k = m; } } return top; };
  g[a] = 0; push(a, h(a));
  for (let it = 0; heap.length && it < maxIt; it++) {
    const c = pop(); if (closed[c]) continue; closed[c] = 1;
    if (c === b) break;
    for (const e of E[c]) { const ng = g[c] + e.c; if (ng < g[e.to]) { g[e.to] = ng; from[e.to] = c; via[e.to] = e; push(e.to, ng + h(e.to)); } }
  }
  if (from[b] < 0) return null;
  const out = []; for (let k = b; k !== a; k = from[k]) out.push({ i: k, k: via[k].k, d: via[k].d });
  return out.reverse();
}

// ====================================================================================================
// The arena: bots, their projectiles, my hits on them
// ====================================================================================================
export function makeArena(TM) {
  const { THREE, CANNON, G } = TM;
  const RR = new CANNON.RaycastResult();
  const rayHit = (a, b, mask = G.WORLD) => { RR.reset(); return TM.world.raycastClosest(new CANNON.Vec3(a[0], a[1], -a[2]), new CANNON.Vec3(b[0], b[1], -b[2]), { collisionFilterMask: mask, skipBackfaces: true }, RR) ? RR : null; };
  const los3 = (a, b) => { RR.reset(); return !TM.world.raycastClosest(new CANNON.Vec3(a.x, a.y, a.z), new CANNON.Vec3(b.x, b.y, b.z), { collisionFilterMask: G.WORLD | G.RIG, skipBackfaces: true }, RR); };
  const HALF = TM.HALF, R = TM.R || 0.035;
  const A = { on: false, bots: [], shots: [], skill: SKILL.normal, mode: null, brain: null, t: 0, plans: 0, stats: { shots: 0, hits: 0, plans: 0, planMs: 0 } };
  const shotGeo = new THREE.SphereGeometry(0.006, 6, 4), shotMat = {};
  const sm = c => shotMat[c] ||= new THREE.MeshBasicMaterial({ color: c });
  const KIND_COL = { ball: 0x333333, arrow: 0xc8a06a, pea: 0x7bd36a, band: 0xe8b64a, staple: 0xcfd6dd, cap: 0xd0453a };

  // ---------- who's who ----------
  const teamOf = id => (A.brain && A.brain.team ? A.brain.team(id) : null);
  const foes = (a, b) => a !== b && (teamOf(a) == null || teamOf(a) !== teamOf(b));
  const meId = () => myId(TM);
  let evT = -1, evList = null;
  function everyone() {   // [{id, bot?, me?, c (three center), vel (three), down, pose}] (once per tick)
    if (evT === A.t && evList) return evList;
    const out = [], lp = TM.localPose(); evT = A.t; evList = out;
    out.push({ id: meId(), me: true, c: new THREE.Vector3(...lp.p), vel: new THREE.Vector3(...lp.vel), down: TM.hp.down > 0 || !TM.playing, pose: lp });
    for (const b of A.bots) out.push({ id: b.id, bot: b, c: b.c3(), vel: new THREE.Vector3(b.vel[0], b.vel[1], -b.vel[2]), down: b.down > 0, pose: b.pose });
    return out;
  }

  // ---------- damage ----------
  // your live throws hitting a bot's body (core emits itemHit from the body's collision)
  TM.on('itemHit', (by, vic, dmg) => { if (!A.on || by !== 'me') return; const b = A.bots.find(q => q.body && q.body.remoteId === vic); if (b) hurt(b.id, Math.min(35, dmg), meId(), 'item', null); });
  // thrown or falling items hit bots too (bot bodies don't collide with props, so check distance)
  function propHits() {
    const t = performance.now();
    for (const d of TM.dynamics) {
      if (d.held || d.dead || !d.live || d.thrownBy !== 'me') continue; const v = d.body.velocity, sp = Math.hypot(v.x, v.y, v.z); if (sp < 1.6) continue;   // only live throws from you
      const p = d.mesh.position;
      for (const b of A.bots) {
        if (b.down > 0 || b.gone) continue; const c = b.c3(); if (Math.abs(p.x - c.x) > 0.12 || Math.abs(p.z - c.z) > 0.12) continue;
        if (Math.hypot(p.x - c.x, Math.max(0, Math.abs(p.y - c.y) - HALF + R), p.z - c.z) > R + 0.03) continue;
        d.hitBots = d.hitBots || {}; if (d.hitBots[b.id] && t - d.hitBots[b.id] < 600) continue; d.hitBots[b.id] = t;
        const dmg = TM.propHitDmg ? TM.propHitDmg(d, sp) : 0; d.live = false; if (dmg < 1) continue;
        hurt(b.id, dmg, meId(), 'item', v.x || v.z ? new THREE.Vector3(v.x, 0, v.z).normalize().multiplyScalar(0.3) : null);
      }
    }
  }
  function hurt(victim, dmg, from, kind, kb) {
    if (!(dmg >= 0)) return;
    if (victim === meId()) {
      if (TM.hp.down > 0) return;
      const fb = A.find(from); if (fb) TM.killedBy = { name: fb.name, t: performance.now() };
      TM.damagePlayer(dmg, fb ? fb.body.position : null);
      if (TM.hp.down > 0 && fb) { TM.emit('pvpKO', from, victim); TM.toast(`${fb.name} eliminated you`, 1800); }
      if (kb) { const v = TM.player.velocity; v.x += kb.x; v.z += kb.z; v.y = Math.max(v.y, kb.y || 0); }
    } else {
      const b = A.bots.find(q => q.id === victim); if (!b || b.down > 0) return;
      b.hit(dmg, from, kb);
    }
    if (dmg > 0) TM.emit('pvpHit', from, victim, dmg, kind);
  }

  // ---------- bot projectiles (same speeds, drop and damage as the player's guns) ----------
  function fire(b, dir, gun, o = {}) {
    const m0 = b.muzzle(dir), n = gun.n || 1;
    for (let k = 0; k < n; k++) {
      const d = dir.clone(); const sp = o.spread ?? gun.spread ?? 0;
      if (sp) { d.x += (Math.random() - 0.5) * 2 * sp; d.y += (Math.random() - 0.5) * 2 * sp; d.z += (Math.random() - 0.5) * 2 * sp; d.normalize(); }
      const speed = o.speed || gun.speed, mesh = new THREE.Mesh(shotGeo, sm(KIND_COL[o.kind || gun.kind] || 0xffffff));
      mesh.position.copy(m0); TM.scene.add(mesh);
      A.shots.push({ pos: m0.clone(), vel: d.multiplyScalar(speed), g: o.g ?? gun.g ?? 0, dmg: (o.dmg ?? gun.dmg) * (PVP_K[o.kind || gun.kind] || 1), head: gun.head || 1, kind: o.kind || gun.kind, owner: b.id, life: 2.5, mesh, fuse: o.fuse });
    }
    A.stats.shots++;
    hearShot(b.id, m0);
  }
  function segSeg(p0, p1, q0, q1) {
    const d1 = p1.clone().sub(p0), d2 = q1.clone().sub(q0), r = p0.clone().sub(q0), a = d1.dot(d1), e = d2.dot(d2), f = d2.dot(r);
    let s, t; const c = d1.dot(r), bb = d1.dot(d2), den = a * e - bb * bb;
    s = den > 1e-9 ? THREE.MathUtils.clamp((bb * f - c * e) / den, 0, 1) : 0;
    t = (bb * s + f) / (e || 1);
    if (t < 0) { t = 0; s = THREE.MathUtils.clamp(-c / (a || 1), 0, 1); } else if (t > 1) { t = 1; s = THREE.MathUtils.clamp((bb - c) / (a || 1), 0, 1); }
    return p0.clone().addScaledVector(d1, s).distanceTo(q0.clone().addScaledVector(d2, t));
  }
  const segPoint = (p0, p1, c) => { const d = p1.clone().sub(p0), t = THREE.MathUtils.clamp(c.clone().sub(p0).dot(d) / (d.lengthSq() || 1), 0, 1); return p0.clone().addScaledVector(d, t).distanceTo(c); };
  function blast(pos, owner) {   // a bot's bottle-cap grenade
    TM.explode(pos, true);
    for (const t of everyone()) {
      if (t.down || !foes(owner, t.id) && t.id !== owner) continue;
      const feet = t.c.clone().setY(t.c.y - HALF + 0.03), d = feet.clone().sub(pos), l = d.length(); if (l > 0.34) continue;
      hurt(t.id, t.id === owner ? 0 : PVP_BLAST * (1 - 0.5 * l / 0.34), owner, 'blast', d.setY(0).normalize().multiplyScalar(1.0).setY(3.0 * (1 - l / 0.34 * 0.5)));
    }
  }
  function stepShots(dt) {
    const ppl = everyone();
    for (const s of A.shots) {
      if (s.life <= 0) continue;
      s.life -= dt; s.fuse != null && (s.fuse -= dt);
      s.vel.y -= s.g * dt;
      const next = s.pos.clone().addScaledVector(s.vel, dt);
      // world
      RR.reset();
      const wh = TM.world.raycastClosest(TM.cv(s.pos), TM.cv(next), { collisionFilterMask: G.WORLD | G.RIG, skipBackfaces: true }, RR);
      const wd = wh ? RR.distance : Infinity;
      // robots (capsule + head)
      let best = null;
      for (const t of ppl) {
        if (t.down || t.id === s.owner || !foes(s.owner, t.id)) continue;
        const lo = t.c.clone().setY(t.c.y - HALF + R), hi = t.c.clone().setY(t.c.y + HALF - R);
        if (segSeg(s.pos, next, lo, hi) > R + 0.006) continue;
        const along = t.c.clone().sub(s.pos).length(); if (along > wd + 0.02) continue;
        if (!best || along < best.along) best = { t, along, head: s.head > 1 && segPoint(s.pos, next, t.c.clone().setY(t.c.y + HEAD_Y)) < HEAD_R + 0.004 };
      }
      if (s.kind === 'cap') {
        if (best || wh || s.fuse <= 0 || s.life <= 0) { blast(best ? best.t.c.clone().setY(best.t.c.y - HALF) : wh ? new THREE.Vector3(RR.hitPointWorld.x, RR.hitPointWorld.y, RR.hitPointWorld.z) : s.pos, s.owner); s.life = 0; }
      } else if (best) {
        const dmg = s.dmg * (best.head ? s.head : 1); A.stats.hits++;
        hurt(best.t.id, dmg, s.owner, s.kind, s.vel.clone().setY(0).normalize().multiplyScalar(s.kind === 'band' ? 0.4 : 0.15));
        TM.spark(best.t.c.clone(), 0xff8a7a, 4); s.life = 0;
      } else if (wh) { if (A.debugShots) A.debugShots.push([s.kind, +RR.distance.toFixed(2), +(2.5 - s.life).toFixed(2)]); TM.spark(new THREE.Vector3(RR.hitPointWorld.x, RR.hitPointWorld.y, RR.hitPointWorld.z), 0xfff2a8, 3); s.life = 0; }
      // near miss on me: the HUD shows where it came from
      if (s.life > 0 && !s.whiz && TM.threat && s.owner !== meId() && foes(s.owner, meId())) { const me = TM.player.position, mc = new THREE.Vector3(me.x, me.y, me.z);
        if (segPoint(s.pos, next, mc) < 0.22) { s.whiz = true; const ob = A.find(s.owner); if (ob) TM.threat(ob.body.position, 0.45); } }
      if (s.life > 0) { s.pos.copy(next); s.mesh.position.copy(next); }
    }
    for (let i = A.shots.length - 1; i >= 0; i--) if (A.shots[i].life <= 0) { TM.scene.remove(A.shots[i].mesh); A.shots.splice(i, 1); }
  }

  // ---------- hearing: shots within earshot tell bots where the shooter is ----------
  function hearShot(id, p3) {
    for (const b of A.bots) if (b.id !== id && foes(b.id, id) && b.c3().distanceTo(p3) < 2.6) b.heard(id, [p3.x, p3.y - HALF, -p3.z]);
  }
  let myShotsSeen = new WeakSet();
  function hearMine() {
    for (const p of TM.projectiles) if (p.mine && !myShotsSeen.has(p)) { myShotsSeen.add(p); const me = TM.player.position; hearShot(meId(), new THREE.Vector3(me.x, me.y, me.z)); }
  }

  // ---------- my hits on bots (the same checks net.js runs against remote robots) ----------
  let lastSwing = false, lastPoke = false; const stompCd = {};
  const lvMul = () => { const L = TM.LV ? TM.LV.dmg : [1, 1.2, 1.4, 1.65]; return L[Math.max(0, Math.min(3, ((TM.kit && TM.kit.lvl) || 1) - 1))]; };
  function myHits(dt) {
    const lp = TM.localPose(), me = TM.player.position, my = meId();
    const targets = A.bots.filter(b => b.down <= 0 && !b.hidden && foes(my, b.id)).map(b => [b, b.c3()]);
    if (TM.hp.down > 0 || !targets.length) { lastSwing = lp.swing; lastPoke = !!lp.poke; return; }
    const f = new THREE.Vector3(-Math.sin(TM.yaw), 0, -Math.cos(TM.yaw));
    const melee = (G0, up, dmg, kbk, kby) => {
      const c = new THREE.Vector3(me.x, me.y - HALF + up, me.z), cosA = Math.cos(THREE.MathUtils.degToRad(G0.arc / 2));
      for (const [b, cc] of targets) {
        const d = cc.clone().setY(cc.y - HALF + up).sub(c); if (Math.abs(d.y) > 0.13) continue;
        const dist = d.length(); if (dist > G0.range + R) continue;
        if (d.setY(0).normalize().dot(f) < cosA && dist > R) continue;
        hurt(b.id, dmg, my, 'sword', d.multiplyScalar(kbk).setY(kby));
      }
    };
    if (lp.swing && !lastSwing && lp.weapon === 'sword') { const G0 = TM.GUN.sword; melee({ range: G0.range * (1 + 0.08 * Math.max(0, ((TM.kit && TM.kit.lvl) || 1) - 1)), arc: G0.arc }, 0.06, G0.dmg * PVP_SWORD * lvMul(), 1.4, 0.9); }
    lastSwing = lp.swing;
    if (lp.poke && !lastPoke) melee(TM.PICK, 0.07, TM.PICK.dmg * PVP_SWORD * lvMul(), 1.2, 0.7);
    lastPoke = !!lp.poke;
    for (const p of TM.projectiles) {
      if (p.life <= 0 || !p.mine || p.fuse || !PVP_K[p.kind]) continue;
      const next = p.pos.clone().addScaledVector(p.vel, dt);
      let best = null;
      for (const [b, c] of targets) {
        const lo = c.clone().setY(c.y - HALF + R), hi = c.clone().setY(c.y + HALF - R);
        if (segSeg(p.pos, next, lo, hi) > R + 0.006) continue;
        const along = c.clone().sub(p.pos).dot(p.vel);
        if (!best || along < best.along) best = { b, c, along, head: p.head > 1 && segPoint(p.pos, next, c.clone().setY(c.y + HEAD_Y)) < HEAD_R + 0.004 };
      }
      if (!best || !los3(p.pos, best.c)) continue;
      p.life = -1;
      hurt(best.b.id, (p.dmg || 0) * PVP_K[p.kind] * lvMul() * (best.head ? p.head : 1), my, p.kind, p.vel.clone().setY(0).normalize().multiplyScalar(p.kind === 'band' ? 0.4 : 0.15));
      TM.spark(best.c.clone(), 0xff8a7a, 4);
      if (best.head) TM.toast('Headshot!', 700);
    }
    if (TM.player.velocity.y < -0.4) {   // stomp: landing on a bot's head
      const feet = me.y - HALF;
      for (const [b, c] of targets) {
        if (TM.simTime - (stompCd[b.id] || 0) < 0.5) continue;
        if (Math.hypot(c.x - me.x, c.z - me.z) < 0.06 && Math.abs(feet - (c.y + HALF)) < 0.03) { stompCd[b.id] = TM.simTime; hurt(b.id, PVP_STOMP, my, 'stomp', null); TM.player.velocity.y = 1.9; }
      }
    }
  }
  function myArea(kind, pos) {   // my grenade / King slam
    if (!A.on || !pos || !pos.isVector3) return;
    for (const b of A.bots) {
      if (b.down > 0 || !foes(meId(), b.id)) continue;
      const c = b.c3(), feet = c.clone().setY(c.y - HALF + 0.03), d = feet.clone().sub(pos), l = d.length();
      if (kind === 'blast' && l < 0.34) hurt(b.id, PVP_BLAST * (1 - 0.5 * l / 0.34), meId(), 'blast', d.setY(0).normalize().multiplyScalar(1.0).setY(3.0 * (1 - l / 0.34 * 0.5)));
      if (kind === 'slam' && Math.abs(d.y) < 0.15 && d.clone().setY(0).length() < 0.34 + R) hurt(b.id, PVP_SLAM * lvMul() * (1 - 0.4 * l / 0.34), meId(), 'slam', d.setY(0).normalize().multiplyScalar(1.2).setY(1.6));
    }
  }
  function myTractor() {   // King's tractor beam on a bot in the crosshair
    const cam = TM.camera, dir = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion), me = TM.player.position, cosA = Math.cos(THREE.MathUtils.degToRad(11));
    let best = null;
    for (const b of A.bots) {
      if (b.down > 0 || !foes(meId(), b.id)) continue;
      const c = b.c3(), to = c.clone().sub(cam.position), dm = c.distanceTo(me); if (dm > 2.6 || to.normalize().dot(dir) < cosA || !los3(me, c)) continue;
      if (!best || dm < best.dm) best = { b, c, dm };
    }
    if (!best) return null;
    const pull = new THREE.Vector3(me.x, me.y, me.z).sub(best.c).setY(0), d = pull.length();
    best.b.knock(pull.normalize().multiplyScalar(Math.min(3.2, 0.6 + d * 2.2)).setY(1.0));
    return best.c.clone();
  }

  // ====================================================================================================
  // one bot
  // ====================================================================================================
  let nBot = 0;
  function makeBot({ name, color, kit, at }) {
    const nav = navGraph(TM), W = TM.WEAPONS[kit], gun = TM.GUN[W.id], ab = TM.ABIL[W.id] || {};
    const robot = TM.makeRobot(color, name), body = TM.makeRemoteBody('ai' + (nBot + 1));
    const b = {
      id: 'ai' + (++nBot), name, color: '#' + new THREE.Color(color).getHexString(), robot, body, kitI: kit, W, gun, ab,
      pos: at.slice(), vel: [0, 0, 0], mv: 'walk', f: 0, yaw: 0, pitch: 0, airJumps: 1, air: null, climb: null, zip: null,
      hp: W.hp || 100, hpMax: W.hp || 100, hurtT: 9, down: 0, hidden: false, pose: null,
      ammo: gun.mag, reload: 0, fireCd: 0, burst: 0, rest: 0, bloom: 0, charge: 0, scope: 0, pickCd: 0, pickT: 0, swingT: 0, qCd: 1 + Math.random() * 3, sCd: Math.random() * 2, dashT: 0,
      path: [], goalN: -1, goal: null, replanT: 0, stuckT: 0, lastD: Infinity, wishSprint: false, mul: 1,
      mem: {}, target: null, reactT: 0, err: [0, 0], errTo: [0, 0], errT: 0, decideT: Math.random() * 0.3, strafe: Math.random() < 0.5 ? 1 : -1, strafeT: 0, state: 'roam', seeT: Math.random() * 0.12,
      cover: null, searchT: 0, wanderT: 0, noGun: false, fight: true, look: null,
      c3() { return new THREE.Vector3(b.pos[0], b.pos[1] + HALF, -b.pos[2]); },
      eye() { return new THREE.Vector3(b.pos[0], b.pos[1] + 0.13, -b.pos[2]); },   // camera height, like the player's EYE
      muzzle(dir) { return b.eye().add(new THREE.Vector3(0, -0.012, 0)).addScaledVector(dir, 0.085); },   // like the first-person muzzle
      place(p) { b.pos = p.slice(); b.vel = [0, 0, 0]; b.mv = 'walk'; b.air = b.climb = b.zip = null; b.path = []; b.goalN = -1; b.stuckT = 0; },
      knock(v3) { b.vel[0] += v3.x; b.vel[2] -= v3.z; b.vel[1] = Math.max(b.vel[1], v3.y || 0); if (b.mv !== 'down') { b.mv = 'air'; b.air = null; b.climb = b.zip = null; b.path = []; } },
      hit(dmg, from, kb) {
        b.hp -= dmg; b.hurtT = 0;
        if (kb) b.knock(kb);
        const f = everyone().find(t => t.id === from); if (f && foes(b.id, from)) b.mem[from] = { pos: [f.c.x, f.c.y - HALF, -f.c.z], t: A.t, seen: false };
        if (b.hp <= 0) { b.hp = 0; b.down = 3; b.mv = 'down'; b.path = []; TM.puff(b.c3(), 0xcfc6b8, 2.2); TM.emit('botDown', b.id, from); if (from != null) { TM.emit('pvpKO', from, b.id); const fb = A.find(from); TM.toast(from === meId() ? `You eliminated ${b.name}` : `${fb ? fb.name : 'Someone'} eliminated ${b.name}`, 1600); } }
      },
      heard(id, p) { const m = b.mem[id]; if (!m || A.t - m.t > 0.6) b.mem[id] = { pos: p, t: A.t, seen: false, heard: true }; },
      dispose() { robot.dispose(); TM.world.removeBody(body); },
    };
    return b;
  }

  // ---------- movement ----------
  function ground(x, y, z, up = 0.07, down = 0.12) { const h = rayHit([x, y + up, z], [x, y - down, z], G.WORLD | G.RIG); return h && h.hitNormalWorld.y > 0.5 ? h.hitPointWorld.y : null; }
  function blocked(b, dx, dz, h = 0.03) {
    const l = Math.hypot(dx, dz); if (l < 1e-6) return false;
    const ux = dx / l, uz = dz / l, y = b.pos[1] + h;
    return !!rayHit([b.pos[0], y, b.pos[2]], [b.pos[0] + ux * (R + l), y, b.pos[2] + uz * (R + l)], G.WORLD | G.INVIS);
  }
  const speedOf = (b, sprint) => (sprint ? 0.71 * (b.W.walk || 1) : (b.W.kit === 'scout' ? 0.6 : 0.47) * (b.W.walk || 1)) * b.mul * (b.scope > 0 ? 0.55 : 1);
  function startJump(b, toNode, drop) {
    const nav = navGraph(TM);
    b.mv = 'air'; b.airJumps = 1; b.vel[1] = drop ? Math.sqrt(2 * G_UP * 0.06) : Math.sqrt(2 * G_UP * JUMP);
    b.air = toNode != null ? { n: toNode, x: nav.X[toNode], y: nav.Y[toNode], z: nav.Z[toNode] } : null;
  }
  function stepAir(b, dt) {
    const a = b.air;
    // double jump at the top when the ledge is still above us
    if (a && b.airJumps > 0 && b.vel[1] <= 0.25 && b.pos[1] < a.y + 0.04 && a.y > b.pos[1] + 0.02) { b.airJumps = 0; b.vel[1] = Math.sqrt(2 * G_UP * DOUBLE); TM.puff(b.c3().setY(b.pos[1]), 0xffe2c4, 0.6); }
    b.vel[1] -= (b.vel[1] > 0 ? G_UP : G_DOWN) * dt; if (b.vel[1] < -FALL_MAX) b.vel[1] = -FALL_MAX;
    if (a) {   // steer toward the landing spot (only over it once we're higher than it)
      const dx = a.x - b.pos[0], dz = a.z - b.pos[2], d = Math.hypot(dx, dz), over = b.pos[1] > a.y + 0.01;
      const sp = Math.min(over ? 0.7 : 0.3, d / Math.max(dt, 0.02) * 0.5), tx = d > 1e-4 ? dx / d * sp : 0, tz = d > 1e-4 ? dz / d * sp : 0;
      const k = Math.min(1, ACC_AIR * 1.6 * dt); b.vel[0] += (tx - b.vel[0]) * k; b.vel[2] += (tz - b.vel[2]) * k;
    }
    let mx = b.vel[0] * dt, mz = b.vel[2] * dt;
    if (blocked(b, mx, mz, 0.02) || blocked(b, mx, mz, 0.11)) { if (!blocked(b, mx, 0, 0.02) && !blocked(b, mx, 0, 0.11)) mz = 0; else if (!blocked(b, 0, mz, 0.02) && !blocked(b, 0, mz, 0.11)) mx = 0; else { mx = mz = 0; } }
    b.pos[0] += mx; b.pos[2] += mz;
    const ny = b.pos[1] + b.vel[1] * dt;
    if (b.vel[1] > 0 && rayHit([b.pos[0], b.pos[1] + 0.14, b.pos[2]], [b.pos[0], ny + 0.16, b.pos[2]], G.WORLD)) b.vel[1] = 0;   // head bump
    if (b.vel[1] <= 0) {
      const gy = ground(b.pos[0], b.pos[1], b.pos[2], 0.03, b.pos[1] - ny + 0.005);
      if (gy != null && gy >= ny - 0.005) {
        b.pos[1] = gy; b.vel[1] = 0; b.mv = 'walk'; b.airT = 0;
        const nav = navGraph(TM);
        if (a && b.path.length && b.path[0].i === a.n && Math.hypot(a.x - b.pos[0], a.z - b.pos[2]) < 0.16 && Math.abs(gy - a.y) < 0.07) b.path.shift();
        else if (a) b.path = [];   // missed: plan again from here
        b.air = null; void nav; return;
      }
    }
    b.pos[1] = ny;
    // wedged in the air (resting on a corner the down-ray misses): settle onto the nearest node
    b.airT = (b.airT || 0) + dt; if (b.vel[1] > -0.5 || Math.abs(mx) + Math.abs(mz) > 1e-4) b.airT = Math.min(b.airT, 0.5);
    if (b.airT > 1.5 || b.pos[1] < -1) { const nav = navGraph(TM), i = nav.nearest(b.pos, { maxD: 1 }); b.airT = 0; if (i >= 0 && b.pos[1] > -1) b.place([nav.X[i], nav.Y[i], nav.Z[i]]); else respawn(b); }
  }
  function stepClimb(b, dt) {
    const C = b.climb, c = TM.GAME.climbs[C.ci], len = Math.hypot(c.b[0] - c.a[0], c.b[1] - c.a[1], c.b[2] - c.a[2]);
    if (C.grab < 1) {   // hop onto the cord
      C.grab = Math.min(1, C.grab + dt / 0.25);
      const t = C.up ? 0 : 1, p = [c.a[0] + (c.b[0] - c.a[0]) * t, c.a[1] + (c.b[1] - c.a[1]) * t - HALF, c.a[2] + (c.b[2] - c.a[2]) * t];
      for (let k = 0; k < 3; k++) b.pos[k] += (p[k] - b.pos[k]) * Math.min(1, C.grab * 0.9 + dt * 8);
      if (C.grab >= 1) C.t = t;
      return;
    }
    C.t = Math.max(0, Math.min(1, C.t + (C.up ? 1 : -1) * CLIMB_V * dt / len));
    b.pos = [c.a[0] + (c.b[0] - c.a[0]) * C.t, c.a[1] + (c.b[1] - c.a[1]) * C.t - HALF, c.a[2] + (c.b[2] - c.a[2]) * C.t];
    b.f = C.face;
    if ((C.up && C.t >= 0.999) || (!C.up && C.t <= 0.001)) {   // step off toward the node at the end
      const nav = navGraph(TM), n = C.n, dx = nav.X[n] - b.pos[0], dz = nav.Z[n] - b.pos[2], d = Math.hypot(dx, dz) || 1;
      b.climb = null; b.mv = 'air'; b.airJumps = 1; b.vel = [dx / d * 0.55, C.up ? 0.9 : 0.2, dz / d * 0.55]; b.air = { n, x: nav.X[n], y: nav.Y[n], z: nav.Z[n] };
    }
  }
  function stepZip(b, dt) {
    const Z = b.zip, a = Z.a, c = Z.b, len = Math.hypot(c[0] - a[0], c[1] - a[1], c[2] - a[2]), dir = [(c[0] - a[0]) / len, (c[1] - a[1]) / len, (c[2] - a[2]) / len];
    if (Z.grab < 1) { Z.grab = Math.min(1, Z.grab + dt / 0.3); const p = [a[0] + dir[0] * len * 0.03, a[1] + dir[1] * len * 0.03 - 0.17, a[2] + dir[2] * len * 0.03]; for (let k = 0; k < 3; k++) b.pos[k] += (p[k] - b.pos[k]) * Math.min(1, Z.grab); return; }
    Z.v = Math.max(0.6, Math.min(2.6, Z.v + (9.81 * -dir[1] * 0.8 - (Z.v - 1.2) * 1.2) * dt));
    Z.t += Z.v * dt / len;
    const h = [a[0] + dir[0] * len * Z.t, a[1] + dir[1] * len * Z.t, a[2] + dir[2] * len * Z.t];
    b.pos = [h[0], h[1] - 0.17, h[2]]; b.f = Math.atan2(-dir[0], dir[2]);
    if (Z.t >= 0.98) { b.zip = null; b.mv = 'air'; b.airJumps = 1; b.vel = [dir[0] * 0.3, 0.4, dir[2] * 0.3]; const nav = navGraph(TM), n = Z.n; b.air = { n, x: nav.X[n], y: nav.Y[n], z: nav.Z[n] }; }
  }
  // walking: wish = [vx, vz] (pack); returns nothing
  function stepWalk(b, dt, wish) {
    const k = Math.min(1, ACC_GROUND * dt); b.vel[0] += (wish[0] - b.vel[0]) * k; b.vel[2] += (wish[1] - b.vel[2]) * k;
    let mx = b.vel[0] * dt, mz = b.vel[2] * dt;
    if (blocked(b, mx, mz)) { if (!blocked(b, mx, 0)) { mz = 0; b.vel[2] = 0; } else if (!blocked(b, 0, mz)) { mx = 0; b.vel[0] = 0; } else { mx = mz = 0; b.vel[0] = b.vel[2] = 0; } }
    const gy = ground(b.pos[0] + mx, b.pos[1], b.pos[2] + mz);
    if (gy == null) {   // walked off an edge
      b.pos[0] += mx; b.pos[2] += mz; b.mv = 'air'; b.vel[1] = 0; b.airJumps = 1;
      const nx = b.path[0]; b.air = nx ? (() => { const nav = navGraph(TM); return { n: nx.i, x: nav.X[nx.i], y: nav.Y[nx.i], z: nav.Z[nx.i] }; })() : null;
      return;
    }
    b.pos[0] += mx; b.pos[2] += mz; b.pos[1] = gy; b.vel[1] = 0;
  }
  // follow the path; returns the wish velocity for walking, or null if the bot took a special link this frame
  function follow(b, dt, sprint) {
    const nav = navGraph(TM);
    while (b.path.length) {
      const s = b.path[0], x = nav.X[s.i], z = nav.Z[s.i], y = nav.Y[s.i], dx = x - b.pos[0], dz = z - b.pos[2], d = Math.hypot(dx, dz);
      if (s.k === WALK) {
        const nxt = b.path[1];
        if (d < (nxt && nxt.k === WALK ? 0.07 : 0.035) && Math.abs(y - b.pos[1]) < 0.1) { b.path.shift(); continue; }
        const sp = speedOf(b, sprint), v = Math.min(sp, d / Math.max(dt, 0.016));
        return [dx / (d || 1) * v, dz / (d || 1) * v];
      }
      if (s.k === JMP) {
        const drop = y < b.pos[1] - 0.04;
        if (d > 0.5) { b.path = []; return [0, 0]; }
        // face it and go: up-jumps leave from where we are; drops hop off toward it
        b.f = Math.atan2(-dx, dz);
        startJump(b, s.i, drop); if (drop || d > 0.1) { const sp = Math.min(drop ? 0.55 : 0.35, d * 3); b.vel[0] = dx / (d || 1) * sp; b.vel[2] = dz / (d || 1) * sp; }
        return null;
      }
      if (s.k === CLB) { const c = TM.GAME.climbs[s.d.ci]; b.mv = 'climb'; b.climb = { ci: s.d.ci, up: s.d.up, t: s.d.up ? 0 : 1, grab: 0, n: s.i, face: Math.atan2(-(c.a[0] - b.pos[0]), c.a[2] - b.pos[2]) }; b.path.shift(); return null; }
      if (s.k === ZIP) { b.mv = 'zip'; b.zip = { a: s.d.a, b: s.d.b, t: 0.03, v: 0.8, grab: 0, n: s.i }; b.path.shift(); return null; }
    }
    return undefined;
  }
  function plan(b, goal) {
    const nav = navGraph(TM); b.goal = goal.slice();
    const g = nav.nearest(goal, { maxD: 1.5 }), s = nav.nearest(b.pos, { maxD: 1.0 });
    b.goalN = g; b.replanT = 1.2 + Math.random() * 0.6;
    if (g < 0 || s < 0) { b.path = []; return false; }
    const t0 = performance.now(), p = astar(nav, s, g); A.stats.plans++; A.stats.planMs += performance.now() - t0; A.plans++;
    b.path = p || [];
    // first node: skip it if we're already past it toward the second
    if (b.path.length > 1 && b.path[0].k === WALK && b.path[1].k === WALK) { const a = b.path[1].i; if (Math.hypot(nav.X[a] - b.pos[0], nav.Z[a] - b.pos[2]) < Math.hypot(nav.X[a] - nav.X[b.path[0].i], nav.Z[a] - nav.Z[b.path[0].i])) b.path.shift(); }
    // straight walk to the actual goal at the end, if it's on the same surface
    return !!p;
  }
  // go toward a goal (pack); re-plans when it moved or we got stuck. Returns distance left.
  function goTo(b, goal, dt, sprint) {
    const nav = navGraph(TM);
    b.replanT -= dt;
    // close and on our level with floor all the way: just walk there (also reaches spots that aren't nav nodes, like the nest)
    const hd = Math.hypot(goal[0] - b.pos[0], goal[2] - b.pos[2]);
    if (hd < 0.5 && Math.abs(goal[1] - b.pos[1]) < 0.05) {
      let ok = true; for (let k = 1; k <= 4 && ok; k++) { const t = k / 4, y = ground(b.pos[0] + (goal[0] - b.pos[0]) * t, b.pos[1], b.pos[2] + (goal[2] - b.pos[2]) * t, 0.05, 0.06); ok = y != null && Math.abs(y - b.pos[1]) < 0.05; }
      if (ok && !blocked(b, goal[0] - b.pos[0], goal[2] - b.pos[2])) {
        b.path = []; const v = Math.min(speedOf(b, sprint), hd * 4); const wish = hd > 0.01 ? [(goal[0] - b.pos[0]) / hd * v, (goal[2] - b.pos[2]) / hd * v] : [0, 0];
        if (hd > 0.01) b.f = Math.atan2(-wish[0], wish[1]);
        stepWalk(b, dt, wish); b.stuckT = 0; return dist(b.pos, goal);
      }
    }
    const moved = !b.goal || Math.hypot(goal[0] - b.goal[0], goal[2] - b.goal[2]) > 0.15 || Math.abs(goal[1] - b.goal[1]) > 0.1;
    if ((moved || (!b.path.length && dist(b.pos, goal) > 0.08) || b.replanT <= 0) && A.plans < 2) plan(b, goal);
    let wish = follow(b, dt, sprint);
    if (wish === undefined) {   // last bit: straight to the goal if it's on our level
      const dx = goal[0] - b.pos[0], dz = goal[2] - b.pos[2], d = Math.hypot(dx, dz);
      if (Math.abs(goal[1] - b.pos[1]) < 0.06 && d > 0.02) { const v = Math.min(speedOf(b, sprint), d * 4); wish = [dx / d * v, dz / d * v]; } else wish = [0, 0];
    }
    if (!wish) return dist(b.pos, goal);
    if (wish[0] || wish[1]) b.f = Math.atan2(-wish[0], wish[1]);
    // stuck? hop, then re-plan
    // stuck = no progress toward the next waypoint (paths can lead away from the goal for a while)
    const d = dist(b.pos, goal), wp = b.path[0] ? b.path[0].i : -1, dn = wp >= 0 ? dist(b.pos, [nav.X[wp], nav.Y[wp], nav.Z[wp]]) : d;
    if (wp !== b.lastWp) { b.lastWp = wp; b.lastD = Infinity; }
    b.stuckT = (dn < b.lastD - 0.004 || d < 0.08) ? 0 : b.stuckT + dt; b.lastD = Math.min(dn, b.lastD + dt * 0.02);
    if (b.stuckT > 0.8) { b.stuckT = 0; b.lastD = Infinity; if (Math.random() < 0.6) startJump(b, b.path[0] ? b.path[0].i : null); b.path = []; b.goal = null; return d; }
    stepWalk(b, dt, wish);
    void nav; return d;
  }
  const dist = (a, c) => Math.hypot(a[0] - c[0], a[2] - c[2]) + Math.abs(a[1] - c[1]) * 0.6;

  // ---------- perception ----------
  function perceive(b) {
    const eye = b.eye(), fwd = new THREE.Vector3(-Math.sin(b.yaw), 0, -Math.cos(b.yaw));
    for (const t of everyone()) {
      if (t.id === b.id || t.down || !foes(b.id, t.id)) continue;
      if (A.brain && A.brain.visible && !A.brain.visible(b, t)) continue;
      const to = t.c.clone().sub(eye), L = to.length();
      if (L > A.skill.see * (b.seeK || 1)) continue;
      const inView = L < 0.35 || to.clone().setY(0).normalize().dot(fwd) > Math.cos(1.1);   // ~125° view
      if (!inView || (!los3(eye, t.c) && !los3(eye, t.c.clone().setY(t.c.y + HEAD_Y)))) continue;   // body or head showing
      const m = b.mem[t.id];
      if (!m || !m.seen || A.t - m.t > 1.0) { if (!b.target || b.target === t.id || !m || !m.seen) b.reactT = A.skill.react * (0.7 + Math.random() * 0.6); }
      b.mem[t.id] = { pos: [t.c.x, t.c.y - HALF, -t.c.z], t: A.t, seen: true, vel: [t.vel.x, t.vel.y, -t.vel.z] };
    }
  }
  function pickTarget(b) {
    let best = null, bs = Infinity;
    for (const [id, m] of Object.entries(b.mem)) {
      const age = A.t - m.t; if (age > 7) { delete b.mem[id]; continue; }
      const t = everyone().find(q => q.id === id); if (!t || t.down) { delete b.mem[id]; continue; }
      const hpk = t.bot ? t.bot.hp / t.bot.hpMax : TM.hp.cur / TM.hp.max;
      const sc = dist(b.pos, m.pos) + age * 0.6 + hpk * 0.6 - (id === b.target ? 0.4 : 0) + (m.seen ? 0 : 0.8);
      if (sc < bs) { bs = sc; best = id; }
    }
    b.target = best;
    return best;
  }

  // ---------- aim + shoot ----------
  function aimAndShoot(b, dt, t, m) {
    const S = A.skill, eye = b.eye(), gun = b.gun, wid = b.W.id;
    const tc = t.c.clone(); if (t.bot && t.bot.hidden) return;
    const d0 = eye.distanceTo(tc);
    // lead moving targets for projectiles; aim a touch high for drop
    const speed = Array.isArray(gun.speed) ? gun.speed[1] : gun.speed || 30, tf = d0 / speed;
    const aim = tc.clone().addScaledVector(t.vel.clone().setY(0), tf * S.lead).add(new THREE.Vector3(0, 0.5 * (gun.g || 0) * tf * tf + (b.aimHead ? HEAD_Y : 0.01), 0));
    const to = aim.sub(eye), yawI = Math.atan2(-to.x, -to.z), pitchI = Math.atan2(to.y, Math.hypot(to.x, to.z));
    // human error: wanders, bigger at range and on the move, settles while you keep tracking
    b.errT -= dt;
    const moving = Math.hypot(b.vel[0], b.vel[2]) > 0.15, tMoving = t.vel.length() > 0.2;
    b.trackT = b.trackId === t.id ? (b.trackT || 0) + dt : 0; b.trackId = t.id;   // aim settles the longer you track the same target
    const e = S.err * (1 + 0.15 * d0) * (moving ? 1.5 : 1) * (tMoving ? 1.25 : 1) * (b.scope > 0.3 ? 0.35 : 1) * Math.max(S.settle, 1 / (1 + b.trackT * 1.5));
    if (b.errT <= 0) { b.errT = 0.25 + Math.random() * 0.3; b.aimHead = Math.random() < (wid === 'sniper' || wid === 'bow' || wid === 'musket' ? 0.4 : 0.15); b.errTo = [(Math.random() - 0.5) * 2 * e, (Math.random() - 0.5) * 1.4 * e]; }
    b.err[0] += (b.errTo[0] - b.err[0]) * Math.min(1, dt * 4); b.err[1] += (b.errTo[1] - b.err[1]) * Math.min(1, dt * 4);
    // follow the target's motion (like a player tracking with the mouse), then close the gap at the skill's turn speed
    if (b.trackId === t.id && b.lastYawI != null && b.trackT > 0.15) { const dI = Math.atan2(Math.sin(yawI - b.lastYawI), Math.cos(yawI - b.lastYawI)); b.yaw += dI; b.pitch += pitchI - b.lastPitchI; }
    b.lastYawI = yawI; b.lastPitchI = pitchI;
    let dy = yawI + b.err[0] - b.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    const turn = S.turn * dt; b.yaw += Math.max(-turn, Math.min(turn, dy * Math.min(1, dt * 10)));
    b.pitch += Math.max(-turn, Math.min(turn, (pitchI + b.err[1] - b.pitch) * Math.min(1, dt * 10)));
    b.f = b.yaw;
    const off = Math.abs(Math.atan2(Math.sin(yawI - b.yaw), Math.cos(yawI - b.yaw))) + Math.abs(pitchI - b.pitch);
    if (b.reactT > 0 || !m.seen || A.t - m.t > 0.25) { b.charge = 0; return; }
    const dir = new THREE.Vector3(-Math.sin(b.yaw) * Math.cos(b.pitch), Math.sin(b.pitch), -Math.cos(b.yaw) * Math.cos(b.pitch));
    // toothpick sword up close (everyone), greatsword for Melee
    if (d0 < TM.PICK.range + R + 0.02 && b.pickCd <= 0 && wid !== 'sword') { b.pickCd = TM.PICK.rate * S.fireMul; b.pickT = TM.PICK.swing; melee(b, t, TM.PICK, TM.PICK.dmg * PVP_SWORD, 0.07, 1.2, 0.7); return; }
    if (wid === 'sword') { if (d0 < gun.range + R + 0.02 && b.fireCd <= 0) { b.fireCd = gun.rate * S.fireMul; b.swingT = gun.swing; melee(b, t, gun, gun.dmg * PVP_SWORD, 0.06, 1.4, 0.9); } return; }
    if (b.noGun || b.reload > 0) return;
    if (b.fireCd > 0 || off > 0.35) return;
    // a rim or a table edge right in front of the gun: step up to the edge instead of shooting it
    const m0 = b.muzzle(dir); RR.reset();
    b.peek = TM.world.raycastClosest(TM.cv(m0), TM.cv(m0.clone().addScaledVector(dir, 0.3)), { collisionFilterMask: G.WORLD | G.RIG, skipBackfaces: true }, RR) && RR.distance < Math.min(0.3, d0 - 0.05) ? dir.clone() : null;
    if (b.peek) return;
    if (wid === 'shotgun' && d0 > 1.1) return;
    if (wid === 'sniper') { b.scope += dt; if (b.scope < 0.45 + (1 - S.lead) * 0.6) return; }
    if (wid === 'rifle') {   // bursts: hold, then let the bloom settle
      if (b.rest > 0) return;
      b.burst += gun.rate; if (b.burst > 0.35 + S.burst * 0.6) { b.burst = 0; b.rest = 0.25 + (1 - S.burst) * 0.5 + Math.random() * 0.2; }
      fire(b, dir, gun, { spread: Math.min(gun.maxSpread, gun.spread + b.bloom) }); b.bloom = Math.min(gun.maxSpread, b.bloom + gun.bloom);
      b.fireCd = gun.rate * S.fireMul; b.ammo--; if (b.ammo <= 0) b.reload = gun.reload;
      return;
    }
    if (wid === 'bow') {   // draw, then loose
      b.charge += dt; if (b.charge < gun.charge * (0.75 + 0.25 * S.lead)) return;
      const k = Math.min(1, b.charge / gun.charge); b.charge = 0;
      fire(b, dir, gun, { speed: gun.speed[0] + (gun.speed[1] - gun.speed[0]) * k, dmg: gun.dmg[0] + (gun.dmg[1] - gun.dmg[0]) * k, spread: 0.004 });
      b.fireCd = gun.rate * S.fireMul + 0.15; return;
    }
    fire(b, dir, gun, { spread: wid === 'sniper' ? (b.scope > 0.3 ? gun.zoomSpread || 0 : gun.spread) : gun.spread });
    b.fireCd = gun.rate * S.fireMul + (wid === 'musket' || wid === 'stapler' ? 0.12 * Math.random() + 0.08 : 0.1);
    if (gun.mag) { b.ammo--; if (b.ammo <= 0) b.reload = gun.reload; }
    if (wid === 'sniper') b.scope = 0;
  }
  function melee(b, t, G0, dmg, up, kbk, kby) {
    const c = b.c3().setY(b.pos[1] + up), tc = t.c.clone().setY(t.c.y - HALF + up), d = tc.clone().sub(c);
    TM.puff(c.clone().addScaledVector(d.clone().normalize(), 0.08), 0xffffff, 0.8);
    if (Math.abs(d.y) > 0.13 || d.length() > G0.range + R + 0.02) return;
    hurt(t.id, dmg, b.id, 'sword', d.setY(0).normalize().multiplyScalar(kbk * 0.15).setY(kby));
  }
  // Q / Shift with the character's own cooldowns
  function abilities(b, dt, t, m) {
    const kit = b.W.kit, d0 = t ? b.c3().distanceTo(t.c) : 9, low = b.hp < b.hpMax * 0.45, cd = sl => (b.ab[sl] || 8) * (1 + (1 - A.skill.lead) * 0.4);
    if (b.qCd <= 0) {
      if (kit === 'assault' && t && m.seen && d0 > 0.5 && d0 < 2.4) {   // lob a bottle cap
        const to = t.c.clone().sub(b.eye()), hd = Math.hypot(to.x, to.z), v = 3.0, tf = hd / (v * 0.8);
        const dir = new THREE.Vector3(to.x / hd * 0.8, (to.y + 0.5 * 4 * tf * tf) / (v * tf), to.z / hd * 0.8).normalize();
        fire(b, dir, { speed: v, g: 4, dmg: 0, n: 1, kind: 'cap' }, { kind: 'cap', fuse: 1.4, spread: 0.02 }); b.qCd = cd('q');
      } else if (kit === 'medic' && b.hp < b.hpMax * 0.65) {
        b.hp = Math.min(b.hpMax, b.hp + 30); TM.puff(b.c3().setY(b.pos[1]), 0x7bd36a, 2.5);
        for (const o of A.bots) if (o !== b && !foes(b.id, o.id) && o.c3().distanceTo(b.c3()) < 1.2) o.hp = Math.min(o.hpMax, o.hp + 30);
        if (!foes(b.id, meId())) TM.healAt(b.c3().setY(b.pos[1]), 30);
        b.qCd = cd('q');
      } else if (kit === 'engineer' && t && m.seen && low && b.mv === 'walk') {
        const f = new THREE.Vector3(-Math.sin(b.yaw), 0, -Math.cos(b.yaw)); TM.placeWall(b.c3().setY(b.pos[1]).addScaledVector(f, 0.1), b.yaw, 6, b.id); b.qCd = cd('q');
      } else if ((kit === 'scout' || kit === 'sniper') && t && low) { TM.placeDecoy(b.c3().setY(b.pos[1]), b.yaw, 5); b.qCd = cd('q'); }
      else if ((kit === 'heavy' || kit === 'melee') && t && d0 < 0.32 && Math.abs(t.c.y - b.c3().y) < 0.15) {   // stomp / plunge slam
        TM.puff(b.c3().setY(b.pos[1]), 0xcfc6b8, 2.2);
        const c = b.c3().setY(b.pos[1] + 0.03), dd = t.c.clone().setY(t.c.y - HALF + 0.03).sub(c), l = dd.length();
        hurt(t.id, PVP_SLAM * (1 - 0.4 * l / 0.34), b.id, 'slam', dd.setY(0).normalize().multiplyScalar(1.2).setY(1.6)); b.qCd = cd('q');
      }
    }
    if (b.sCd <= 0 && t) {
      if (kit === 'scout' && (low || d0 > 1.4) && b.mv === 'walk') { b.dashT = 0.25; b.sCd = cd('s'); }
      else if (kit === 'melee' && m.seen && d0 > 0.4 && d0 < 2.2 && los3(b.eye(), t.c)) {   // tractor: yank them in
        const pull = b.c3().sub(t.c).setY(0), d = pull.length(), v = pull.normalize().multiplyScalar(Math.min(3.2, 0.6 + d * 2.2)).setY(1.0);
        hurt(t.id, 0, b.id, 'tractor', v); b.sCd = cd('s');
      }
    }
  }

  // ---------- the brain loop ----------
  function respawn(b) {
    if (!b.gone) b.place((A.brain && A.brain.spawn && A.brain.spawn(b)) || farSpawn(b));
    b.gone = false; b.mv = 'walk'; b.hp = b.hpMax; b.down = 0; b.ammo = b.gun.mag; b.reload = 0; b.mem = {}; b.target = null; b.hidden = false;
    TM.puff(b.c3().setY(b.pos[1]), 0xffe2c4, 1.5);
  }
  function farSpawn(b) {
    const nav = navGraph(TM), others = everyone().filter(t => t.id !== b.id).map(t => [t.c.x, t.c.y - HALF, -t.c.z]);
    let best = null, bs = -1;
    for (let k = 0; k < 30; k++) { const i = Math.floor(Math.random() * nav.nf), p = [nav.X[i], nav.Y[i], nav.Z[i]], d = Math.min(9, ...others.map(o => dist(o, p))); if (d > bs) { bs = d; best = p; } }
    return best || [nav.X[0], nav.Y[0], nav.Z[0]];
  }
  // a nearby spot the threat can't see (for reloading / healing)
  function coverFrom(b, threat) {
    const nav = navGraph(TM), te = new THREE.Vector3(threat[0], threat[1] + HALF + 0.04, -threat[2]);
    let best = null, bs = Infinity;
    for (let k = 0; k < 14; k++) {
      const i = nav.nearest([b.pos[0] + (Math.random() - 0.5) * 1.6, b.pos[1] + 0.3, b.pos[2] + (Math.random() - 0.5) * 1.6], { maxD: 0.5 }); if (i < 0) continue;
      const p = [nav.X[i], nav.Y[i], nav.Z[i]], c = new THREE.Vector3(p[0], p[1] + HALF, -p[2]);
      if (los3(te, c)) continue;
      const sc = dist(b.pos, p) - dist(threat, p) * 0.5; if (sc < bs) { bs = sc; best = p; }
    }
    return best;
  }
  function roamSpot(b) {
    const nav = navGraph(TM);
    for (let k = 0; k < 10; k++) { const i = Math.floor(Math.random() * nav.n); if (nav.E[i].length >= 3) return [nav.X[i], nav.Y[i], nav.Z[i]]; }
    return [nav.X[0], nav.Y[0], nav.Z[0]];
  }
  function think(b, dt) {
    const S = A.skill;
    // timers
    b.fireCd = Math.max(0, b.fireCd - dt); b.pickCd = Math.max(0, b.pickCd - dt); b.pickT = Math.max(0, b.pickT - dt); b.swingT = Math.max(0, b.swingT - dt);
    b.qCd -= dt; b.sCd -= dt; b.rest -= dt; b.reactT -= dt; b.bloom = Math.max(0, b.bloom - dt * 0.06); b.dashT -= dt;
    if (b.reload > 0) { b.reload -= dt; if (b.reload <= 0) b.ammo = b.gun.mag; }
    b.hurtT += dt; { const rg = b.W.regen; if (rg && b.hurtT > rg[1] && b.hp < b.hpMax) b.hp = Math.min(b.hpMax, b.hp + rg[0] * dt); }   // only some characters regenerate
    // what the mode wants: { goal, fight, sprint, hold (stay near goal), noGun, look }
    const want = (A.brain && A.brain.want && A.brain.want(b, dt)) || {};
    b.fight = want.fight !== false; b.noGun = !!want.noGun; b.mul = want.speed || 1; b.seeK = want.see || 1;
    if (want.place) { b.place(want.place); return; }
    if (want.frozen) { b.vel = [0, 0, 0]; return; }
    b.seeT -= dt; if (b.seeT <= 0 && b.fight) { b.seeT = 0.12; perceive(b); }
    const tid = b.fight ? pickTarget(b) : null, m = tid && b.mem[tid], t = tid && everyone().find(q => q.id === tid);
    // decisions (slower on Easy)
    b.decideT -= dt;
    if (b.decideT <= 0) {
      b.decideT = S.decide * (0.7 + Math.random() * 0.6);
      const low = b.hp < b.hpMax * 0.35;
      if (!b.fight || !t) b.state = 'goal';
      else if ((low || (b.reload > 0.5 && m.seen && dist(b.pos, m.pos) < 1.0)) && !want.hold && b.state !== 'cover') { b.cover = coverFrom(b, m.pos); b.state = b.cover ? 'cover' : 'fight'; }
      else if (b.state === 'cover' && b.hp > b.hpMax * 0.7 && b.reload <= 0) b.state = m.seen ? 'fight' : 'hunt';
      else if (b.state !== 'cover') b.state = m.seen && A.t - m.t < 0.6 ? 'fight' : 'hunt';
      if (b.state === 'fight' && !want.hold && Math.random() < S.jump * 0.3 && b.mv === 'walk') startJump(b, null);   // hop to throw off aim
      b.strafeT -= S.decide; if (b.strafeT <= 0) { b.strafe = -b.strafe; b.strafeT = 0.5 + Math.random() * 1.0; }
    }
    if (b.mv !== 'walk' && b.mv !== 'air') return;
    if (t && m && b.fight) {
      abilities(b, dt, t, m);
      if (m.seen && A.t - m.t < 0.5) aimAndShoot(b, dt, t, m);
      else { b.scope = 0; b.charge = 0; const dx = m.pos[0] - b.pos[0], dz = m.pos[2] - b.pos[2]; if (b.state !== 'hunt') b.yaw = Math.atan2(-dx, dz); }
    } else { b.scope = 0; b.charge = 0; if (b.reload <= 0 && b.gun.mag && b.ammo < b.gun.mag && Math.random() < dt) b.reload = b.gun.reload; }
    if (b.mv === 'air') return;
    // movement
    const sprint = want.sprint || b.state === 'cover' || b.state === 'hunt';
    const mul0 = b.mul; if (b.dashT > 0) b.mul = mul0 * 2.2;
    if (b.state === 'cover' && b.cover) { if (goTo(b, b.cover, dt, true) < 0.06) stepWalk(b, dt, [0, 0]); }
    else if (b.state === 'fight' && t) {
      const pref = RANGE[b.W.id] || 1, d = dist(b.pos, m.pos);
      if (want.goal && (want.hold ? dist(b.pos, want.goal) > (want.r || 0.15) : true)) goTo(b, want.goal, dt, want.sprint);   // the objective comes first
      else if (want.still) {   // stay put; edge forward to peek over a rim
        let w = [0, 0];
        if (b.peek) { const px = b.peek.x, pz = -b.peek.z, l = Math.hypot(px, pz) || 1, ux = px / l, uz = pz / l, gy = ground(b.pos[0] + ux * 0.05, b.pos[1], b.pos[2] + uz * 0.05, 0.04, 0.04);
          if (gy != null && Math.abs(gy - b.pos[1]) < 0.03 && (!want.goal || Math.hypot(b.pos[0] + ux * 0.05 - want.goal[0], b.pos[2] + uz * 0.05 - want.goal[2]) < (want.r || 0.15))) w = [ux * 0.15, uz * 0.15]; }
        stepWalk(b, dt, w); b.path = [];
      }
      else if (!want.hold && (d > pref * 1.4 || Math.abs(m.pos[1] - b.pos[1]) > 0.25)) goTo(b, m.pos, dt, d > pref * 2.5);
      else {   // strafe at range, back off when too close, keep off edges
        const dx = m.pos[0] - b.pos[0], dz = m.pos[2] - b.pos[2], l = Math.hypot(dx, dz) || 1, ux = dx / l, uz = dz / l;
        const inout = d < pref * 0.6 ? -0.8 : d > pref * 1.1 ? 0.6 : 0, sp = speedOf(b, false) * 0.85;
        let wx = (-uz * b.strafe + ux * inout) * sp, wz = (ux * b.strafe + uz * inout) * sp;
        if (want.hold && want.goal) { const gx = want.goal[0] - b.pos[0], gz = want.goal[2] - b.pos[2]; if (Math.hypot(gx, gz) > (want.r || 0.15) * 0.6) { wx = gx * 3; wz = gz * 3; } }
        const ahead = ground(b.pos[0] + wx * 0.25, b.pos[1], b.pos[2] + wz * 0.25, 0.05, 0.06);
        if (ahead == null || blocked(b, wx * 0.15, wz * 0.15)) { b.strafe = -b.strafe; wx = 0; wz = 0; }
        stepWalk(b, dt, [wx, wz]); b.path = []; b.goal = null;
      }
    } else if (b.state === 'hunt' && m && !want.hold) {
      if (goTo(b, m.pos, dt, true) < 0.12) { b.mem[tid].t -= 2; b.state = 'goal'; b.yaw += dt * 2; }
      if (!m.seen) b.yaw = b.f;
    } else {
      const goal = want.goal || (b.wander && dist(b.pos, b.wander) > 0.1 ? b.wander : (b.wander = roamSpot(b)));
      const left = goTo(b, goal, dt, want.sprint);
      if (left < (want.r || 0.06) && want.goal) { stepWalk(b, dt, [0, 0]); }
      if (want.look != null) b.yaw = want.look; else if (Math.hypot(b.vel[0], b.vel[2]) > 0.05) b.yaw = b.f; else b.yaw += dt * 0.6;
    }
    b.mul = mul0;
  }

  function tick(dt) {
    if (!A.on || A.paused) return;   // paused: tests and screenshots
    propHits();
    const md = TM.mode && TM.mode.debug && TM.mode.debug();
    if (!TM.playing || !TM.mode || (md && md.done)) { for (const b of A.bots) sync(b, dt); stepShots(dt); return; }
    dt = Math.min(dt, 0.05); A.t += dt; A.plans = 0;
    hearMine(); myHits(dt);
    for (const b of A.bots) {
      if (b.down > 0) {   // knocked out: off the field (so it doesn't hold zones or block), back after 3 s like the player
        if (!b.gone) { b.gone = true; b.place((A.brain && A.brain.spawn && A.brain.spawn(b)) || farSpawn(b)); b.mv = 'down'; }
        b.down -= dt; b.hidden = true; if (b.down <= 0) respawn(b); sync(b, dt); continue;
      }
      think(b, dt);
      if (b.mv === 'air') stepAir(b, dt);
      else if (b.mv === 'climb') stepClimb(b, dt);
      else if (b.mv === 'zip') stepZip(b, dt);
      sync(b, dt);
    }
    stepShots(dt);
  }
  function sync(b, dt) {
    const c = b.c3(), hv = Math.hypot(b.vel[0], b.vel[2]);
    b.pose = { p: [c.x, c.y, c.z], f: b.mv === 'walk' || b.mv === 'air' ? b.yaw : b.f, v: b.mv === 'walk' ? hv : 0, vel: [b.vel[0], b.vel[1], -b.vel[2]], air: b.mv === 'air', held: false,
      zip: b.mv === 'zip' || b.mv === 'climb', climb: b.mv === 'climb', weapon: b.W.id, pitch: b.pitch, firing: b.fireCd > 0, swing: b.swingT > 0, poke: b.pickT > 0, down: b.down > 0, hidden: b.hidden || b.down > 0, bot: true };
    b.robot.setPose(b.pose); b.robot.update(dt);
    b.body.position.set(c.x, c.y, c.z);
  }

  // ---------- lifecycle ----------
  let offFrame = null, offAb = null, prevTractor = null;
  A.begin = (mode, opts = {}) => {
    A.end();
    const n = Math.max(0, Math.min(5, +opts.bots || 0)); if (!n || TM.netRole !== 'solo') return false;
    A.skill = SKILL[opts.skill] || SKILL.normal; A.mode = mode; A.brain = BRAINS[mode.id] ? BRAINS[mode.id](TM, A) : BRAINS.brawl(TM, A); A.t = 0;
    navGraph(TM);
    const kits = TM.WEAPONS.map((w, i) => i).sort(() => Math.random() - 0.5), names = NAMES.slice().sort(() => Math.random() - 0.5);
    for (let i = 0; i < n; i++) {
      const kit = A.brain.kit ? A.brain.kit(i) : kits[i % kits.length];
      const b = makeBot({ name: names[i], color: COLORS[i % COLORS.length], kit, at: [0, 0, 0] });
      A.bots.push(b);
    }
    A.on = true;
    for (const b of A.bots) { b.place((A.brain.spawn && A.brain.spawn(b, true)) || farSpawn(b)); sync(b, 0); }
    offFrame = TM.on('frame', dt => { try { tick(dt); } catch (e) { console.error('bots', e); } });
    offAb = TM.on('ability', (kind, a) => { if (kind === 'blast' || kind === 'slam') myArea(kind, a); });
    prevTractor = TM.hooks.tractorPlayer; TM.hooks.tractorPlayer = () => myTractor() || (prevTractor ? prevTractor() : null);
    return true;
  };
  A.end = () => {
    if (offFrame) { offFrame(); offFrame = null; } if (offAb) { offAb(); offAb = null; }
    if (A.on) TM.hooks.tractorPlayer = prevTractor;
    for (const b of A.bots) b.dispose(); A.bots = [];
    for (const s of A.shots) TM.scene.remove(s.mesh); A.shots = [];
    A.on = false; A.brain = null; A.mode = null;
  };
  // lib.send() hands mode messages here while bots are on ({reset: id} -> put that bot back)
  A.modeMsg = d => { if (!d) return; const b = d.reset && A.bots.find(q => q.id === d.reset); if (b) { const p = A.brain && A.brain.reset && A.brain.reset(b); b.place(p || farSpawn(b)); } };
  A.find = id => A.bots.find(b => b.id === id);
  A.perceive = perceive; A.goTo = goTo; A.stepWalk = stepWalk; A.everyone = everyone; A.hurt = hurt; A.los3 = los3; A.dist = dist; A.roamSpot = roamSpot; A.melee = melee;
  return A;
}

// ====================================================================================================
// BRAINS: what each mode wants from a bot. want(b, dt) -> { goal (pack), fight, sprint, hold, r, noGun, speed, look, frozen, place }
// ====================================================================================================
const HALFP = 0.075;
const posOf = p => [p.pose.p[0], p.pose.p[1] - HALFP, -p.pose.p[2]];
const jit = (p, r = 0.15) => [p[0] + (Math.random() - 0.5) * 2 * r, p[1], p[2] + (Math.random() - 0.5) * 2 * r];
export const BRAINS = {
  brawl: () => ({ want: () => ({ fight: true }) }),
  hill: TM => ({
    want(b) {
      const S = TM.mode.debug(); if (!S || !S.z) return {};
      const z = S.z.position, goal = [z.x, z.y, -z.z];
      if (!b.hillSpot || Math.hypot(b.hillSpot[0] - goal[0], b.hillSpot[2] - goal[2]) > 0.2) b.hillSpot = jit(goal, 0.08);
      return { goal: b.hillSpot, fight: true, hold: true, r: S.r * 0.7, sprint: Math.hypot(b.pos[0] - goal[0], b.pos[2] - goal[2]) > 0.6 };
    },
  }),
  tag: (TM, A) => ({
    want(b, dt) {
      const S = TM.mode.debug(); if (!S || !S.it) return { fight: false };
      const all = A.everyone();
      if (S.it === b.id) {   // chase the closest one
        if (S.safe > 0) return { fight: false, frozen: S.safe > 1.6 };
        const prey = all.filter(t => t.id !== b.id && !t.down).map(t => [A.dist(b.pos, [t.c.x, t.c.y - HALFP, -t.c.z]), t]).sort((x, y) => x[0] - y[0])[0];
        return prey ? { goal: [prey[1].c.x, prey[1].c.y - HALFP, -prey[1].c.z], fight: false, sprint: true } : { fight: false };
      }
      const it = all.find(t => t.id === S.it); if (!it) return { fight: false };
      const ip = [it.c.x, it.c.y - HALFP, -it.c.z], d = A.dist(b.pos, ip);
      b.fleeT = (b.fleeT || 0) - dt;
      if (d < 1.6 && (b.fleeT <= 0 || !b.flee)) {   // run somewhere far from "it" (high spots are great)
        let best = null, bs = -Infinity;
        for (let k = 0; k < 16; k++) { const p = A.roamSpot(b), sc = A.dist(p, ip) - A.dist(p, b.pos) * 0.5 + p[1] * 0.8; if (A.dist(p, b.pos) > 0.3 && sc > bs) { bs = sc; best = p; } }
        b.flee = best; b.fleeT = 1.2;
      } else if (d >= 2.2) b.flee = null;
      return { goal: b.flee || undefined, fight: false, sprint: d < 1.2 };
    },
  }),
  beer: (TM, A) => {
    const dist = (a, c) => Math.hypot(a[0] - c[0], a[2] - c[2]) + Math.abs(a[1] - c[1]) * 0.6;
    return {
      team: id => { const S = TM.mode && TM.mode.debug(); return S && S.team ? S.team[id] ?? null : null; },
      spawn(b) { const S = TM.mode && TM.mode.debug(); const t = S && S.team ? S.team[b.id] : null; return t != null && S.bases ? jit(S.bases[t], 0.12) : null; },
      want(b) {
        const S = TM.mode.debug(); if (!S || !S.flags) return {};
        const t = S.team[b.id] ?? 0, ef = S.flags[1 - t], mf = S.flags[t], carrying = ef.st === 'carry' && ef.by === b.id;
        const mates = Object.keys(S.team).filter(id => S.team[id] === t).sort(), role = mates.indexOf(b.id) % 2 === 1 ? 'def' : 'atk';
        const pos = id => { const q = A.everyone().find(x => x.id === id); return q ? [q.c.x, q.c.y - HALFP, -q.c.z] : null; };
        if (carrying) return { goal: S.bases[t], fight: false, noGun: true, speed: 0.65, sprint: true };
        if (mf.st === 'drop') return { goal: mf.pos, fight: true, sprint: true };
        if (mf.st === 'carry') return { goal: pos(mf.by), fight: true, sprint: true };
        if (ef.st === 'carry') return { goal: pos(ef.by), fight: true };
        if (role === 'def') { const foe = A.everyone().filter(q => (S.team[q.id] ?? 0) !== t).map(q => [q.c.x, q.c.y - HALFP, -q.c.z]).sort((x, y) => dist(x, S.bases[t]) - dist(y, S.bases[t]))[0]; return { goal: foe && dist(foe, S.bases[t]) < 1.4 ? foe : S.bases[t], fight: true, hold: !foe || dist(foe, S.bases[t]) >= 1.4, r: 0.3 }; }
        return { goal: ef.pos, fight: true, sprint: true };
      },
    };
  },
  sniper: (TM, A) => ({
    kit() { return TM.WEAPONS.findIndex(w => w.id === 'sniper'); },
    spawn(b) { const S = TM.mode && TM.mode.debug(); return S && S.start ? jit(S.start) : null; },
    reset() { const S = TM.mode.debug(); return S && jit(S.start); },
    visible(b) { const S = TM.mode.debug(); return S && S.sniper === b.id; },
    want(b, dt) {
      const S = TM.mode.debug(); if (!S || !S.nest) return {};
      if (b.round !== S.round) { b.round = S.round; return { place: S.sniper === b.id ? S.nest : jit(S.start) }; }
      if (S.sniper === b.id) {   // scan the runners' lane, from the start to the fridge
        const y1 = Math.atan2(-(S.start[0] - S.nest[0]), S.start[2] - S.nest[2]), y2 = Math.atan2(-(S.goal[0] - S.nest[0]), S.goal[2] - S.nest[2]), h = Math.atan2(Math.sin(y2 - y1), Math.cos(y2 - y1)) / 2;
        return { fight: true, goal: S.nest, hold: true, still: true, r: 0.2, see: 2, look: y1 + h + Math.sin(A.t * 0.8) * (Math.abs(h) + 0.25) };
      }
      if (b.waitT == null || b.round2 !== S.round) { b.round2 = S.round; b.waitT = Math.random() * 3; }
      if ((b.waitT -= dt) > 0) return { fight: false, frozen: true };
      b.weave = (b.weave || 0) + 0.05; const g = S.goal;
      return { goal: [g[0] + Math.sin(b.weave + b.id.length) * 0.05, g[1], g[2]], fight: false, noGun: true, sprint: Math.sin(A.t * 1.3 + b.pos[0]) > -0.3 };
    },
  }),
  hide: (TM, A) => {
    const spots = () => { const D = roomData(TM).hide; return D && D.length ? D : null; };
    return {
      visible: (b, t) => { const S = TM.mode.debug(); return S && S.seeker === b.id; },
      want(b, dt) {
        const S = TM.mode.debug(); if (!S) return {};
        const me = b.id;
        if (S.out[me]) return { fight: false, goal: b.pos, frozen: true };
        if (S.seeker === me) return seeker(b, S, dt);
        // hider: run to a hiding spot during the head start, then disguise and keep still
        if (!b.spot) { const L = spots(); b.spot = L ? jit(TM.pick(L), 0.06) : A.roamSpot(b); }
        const d = A.dist(b.pos, b.spot);
        const sk = A.everyone().find(q => q.id === S.seeker), skp = sk && [sk.c.x, sk.c.y - HALFP, -sk.c.z];
        if (skp && S.t > S.head && A.dist(b.pos, skp) < 0.3 && sk.pose && sk.pose.v > 0.1 && !b.fled) {   // spotted up close: bolt for another spot
          b.fled = true; if ((S.dg[me] ?? -1) >= 0) TM.mode.onNet('mode', { dg: -1 }, me);
          const L = spots(); b.spot = L ? jit(TM.pick(L), 0.06) : A.roamSpot(b);
        }
        if (d < 0.08) { b.fled = false; if ((S.dg[me] ?? -1) < 0) TM.mode.onNet('mode', { dg: Math.floor(Math.random() * 7) }, me); return { fight: false, frozen: true }; }
        return { goal: b.spot, fight: false, sprint: true };
      },
    };
    function seeker(b, S, dt) {
      if (S.t < S.head) return { fight: false, frozen: true };
      // sweep the flashlight; spot hiders like the solo seeker did
      const eye = b.eye(), f = b.f + Math.sin(S.t * 1.7) * 0.5; b.look = f;
      const dir = new TM.THREE.Vector3(-Math.sin(f), 0, -Math.cos(f));
      for (const t of A.everyone()) {
        if (t.id === b.id || S.out[t.id] || t.down) continue;
        const d = t.c.clone().sub(eye), L = d.length(); if (L > 1.8) continue;
        const dg = (S.dg[t.id] ?? -1) >= 0, moving = (t.pose && t.pose.v) > 0.05, range = dg ? (moving ? 1.0 : 0.22) : 1.8;
        if (L < range && (d.clone().setY(0).normalize().dot(dir) > Math.cos(0.5) || L < 0.14) && A.los3(eye, t.c)) { b.chase = t.id; b.lost = 2.5; break; }
      }
      if (b.chase) {
        const t = A.everyone().find(q => q.id === b.chase); b.lost -= dt;
        if (!t || S.out[b.chase] || b.lost <= 0) { b.chase = null; return { fight: false }; }
        const tp = [t.c.x, t.c.y - HALFP, -t.c.z];
        if (b.c3().distanceTo(t.c) < 0.19 && b.pickCd <= 0) { b.pickCd = 0.5; b.pickT = 0.22; A.melee(b, t, { range: 0.19 }, 6, 0.07, 1, 0.5); }
        return { goal: tp, fight: false, sprint: true };
      }
      if (!b.sweep || A.dist(b.pos, b.sweep) < 0.1 || (b.sweepT = (b.sweepT || 0) - dt) <= 0) { const D = roomData(TM).hide; b.sweep = D && Math.random() < 0.6 ? TM.pick(D) : A.roamSpot(b); b.sweepT = 9; }
      return { goal: b.sweep, fight: false, look: f };
    }
  },
};
