// Shared helpers for the game modes (Modes and levels agent).
// Pack coords (Unity, meters) are what room data uses; TM.toV() turns them into three coords (z flipped).

// ---------- per-room mode data ----------
// room1 has no game.py of ours, so its mode data lives here. Other rooms put it in GAME.modes (rooms/<room>/game.py).
export const ROOM_DATA = {
  room1: {
    // race: checkpoints in order [x, y, z] (pack coords); y is snapped to the surface below at runtime
    race: { par: 38, points: [
      [1.15, 0.0, 4.75], [2.10, 0.0, 3.40], [2.95, 0.47, 4.62], [3.45, 0.56, 5.40], [3.95, 0.0, 4.30],
      [3.30, 0.0, 2.10], [2.60, 0.762, 1.40], [3.80, 0.762, 0.70], [4.60, 0.0, 1.60], [1.80, 0.0, 2.40], [0.70, 0.0, 4.40],
    ] },
    hide: [[0.55, 0.0, 5.30], [3.21, 0.762, 0.82], [2.95, 0.47, 4.62], [4.80, 0.0, 6.60], [0.20, 0.0, 2.20]],
    hills: [[3.20, 0.762, 1.05], [2.95, 0.47, 4.80], [1.20, 0.0, 2.20], [3.90, 0.47, 5.60]],
  },
};
export const roomData = TM => ({ ...(ROOM_DATA[TM.PACK] || {}), ...((TM.GAME && TM.GAME.modes) || {}) });

// ---------- surfaces: everything the robot can stand on, found by raycasting down on a grid ----------
let SURF = null;
export function surfaces(TM, step = 0.08) {
  if (SURF && SURF.step === step) return SURF;
  const { CANNON, G } = TM, N = TM.GAME.nav, pts = [];
  const res = new CANNON.RaycastResult();
  let bx0 = Infinity, bx1 = -Infinity, bz0 = Infinity, bz1 = -Infinity;   // box around the walkable floor
  for (let j = 0; j < N.h; j++) for (let i = 0; i < N.w; i++) if (N.rows[j][i] === '1') {
    const x = N.x0 + (i + 0.5) * N.cell, z = N.z0 + (j + 0.5) * N.cell;
    bx0 = Math.min(bx0, x); bx1 = Math.max(bx1, x); bz0 = Math.min(bz0, z); bz1 = Math.max(bz1, z);
  }
  const idx = (x, z) => { const i = Math.floor((x - N.x0) / N.cell), j = Math.floor((z - N.z0) / N.cell); return i >= 0 && j >= 0 && i < N.w && j < N.h ? j * N.w + i : -1; };
  // reachable floor = the walkable cells connected to the first spawn; near = within ~0.45 m of them (for tops of things)
  const reach = new Uint8Array(N.w * N.h), dist = new Int16Array(N.w * N.h).fill(999), q = [];
  const sp = (TM.spawns && TM.spawns[0]) || [0, 0, 0]; let s0 = idx(sp[0], sp[2]);
  if (s0 < 0 || N.rows[Math.floor(s0 / N.w)][s0 % N.w] !== '1') { let bd = Infinity; for (let j = 0; j < N.h; j++) for (let i = 0; i < N.w; i++) if (N.rows[j][i] === '1') { const d = Math.hypot(N.x0 + (i + 0.5) * N.cell - sp[0], N.z0 + (j + 0.5) * N.cell - sp[2]); if (d < bd) { bd = d; s0 = j * N.w + i; } } }
  if (s0 >= 0) { reach[s0] = 1; q.push(s0); }
  while (q.length) { const c = q.pop(), i = c % N.w, j = (c - i) / N.w; for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const a = i + di, b = j + dj; if (a < 0 || b < 0 || a >= N.w || b >= N.h) continue; const k = b * N.w + a; if (!reach[k] && N.rows[b][a] === '1') { reach[k] = 1; q.push(k); } } }
  const fr = []; for (let k = 0; k < reach.length; k++) if (reach[k]) { dist[k] = 0; fr.push(k); }
  for (let h = 0; fr.length && h < 10; h++) { const nx = []; for (const c of fr) { const i = c % N.w, j = (c - i) / N.w; for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const a = i + di, b = j + dj; if (a < 0 || b < 0 || a >= N.w || b >= N.h) continue; const k = b * N.w + a; if (dist[k] > h + 1) { dist[k] = h + 1; nx.push(k); } } } fr.length = 0; fr.push(...nx); }
  const walk = (x, z) => { const k = idx(x, z); return k >= 0 && reach[k] === 1; };
  const near = (x, z) => { const k = idx(x, z); return k >= 0 && dist[k] <= Math.round(0.45 / N.cell); };
  const top = Math.min(2.2, ((TM.lay && TM.lay.ceilingFlat) || 2.4) - 0.15);
  for (let x = bx0; x <= bx1; x += step) for (let z = bz0; z <= bz1; z += step) {
    res.reset();
    if (!TM.world.raycastClosest(new CANNON.Vec3(x, top, -z), new CANNON.Vec3(x, -0.05, -z), { collisionFilterMask: G.WORLD | G.RIG, skipBackfaces: true }, res)) continue;
    if (res.hitNormalWorld.y < 0.75) continue;
    const y = res.hitPointWorld.y;
    if (y < 0.03 ? !walk(x, z) : !near(x, z)) continue;   // not reachable (behind walls, stairwell, kitchen counter)
    pts.push([x, y, z]);
  }
  SURF = { step, pts, box: [bx0, bx1, bz0, bz1], walk, near };
  return SURF;
}
// snap a pack point onto whatever is right below it (within reach), returns pack coords
export function snap(TM, p, up = 0.12, down = 0.6) {
  const { CANNON, G } = TM, res = new CANNON.RaycastResult();
  if (TM.world.raycastClosest(new CANNON.Vec3(p[0], p[1] + up, -p[2]), new CANNON.Vec3(p[0], p[1] - down, -p[2]), { collisionFilterMask: G.WORLD | G.RIG, skipBackfaces: true }, res))
    return [p[0], res.hitPointWorld.y, p[2]];
  return [p[0], Math.max(0, p[1]), p[2]];
}
// pick n points spread out (farthest-point sampling) from a list
export function spread(list, n, minD = 0.5, rnd = Math.random) {
  const pool = list.slice(), out = [];
  if (!pool.length) return out;
  out.push(pool.splice(Math.floor(rnd() * pool.length), 1)[0]);
  while (out.length < n && pool.length) {
    let best = -1, bd = -1;
    for (let k = 0; k < 60; k++) {
      const i = Math.floor(rnd() * pool.length), q = pool[i];
      const d = Math.min(...out.map(o => Math.hypot(o[0] - q[0], o[2] - q[2]) + Math.abs(o[1] - q[1]) * 0.8));
      if (d > bd) { bd = d; best = i; }
    }
    if (bd < minD * 0.4 && out.length >= n / 2) break;
    out.push(pool.splice(best, 1)[0]);
  }
  return out;
}
export function rng(seed) { let s = seed >>> 0 || 1; return () => ((s = Math.imul(s ^ (s >>> 15), 2246822507) + 0x9e3779b9 >>> 0) / 4294967296); }

// ---------- players (solo = just me; multiplayer = TM.net.players + me). pose.p is three coords (body center) ----------
export function myId(TM) { return (TM.net && TM.net.myId) || 'me'; }
export function players(TM) {
  const me = myId(TM), out = [{ id: me, name: TM.settings.name || 'You', color: TM.settings.color, pose: TM.localPose(), me: true }];
  const P = TM.net && TM.net.players;
  if (P && P.size) for (const [id, p] of P) if (id !== me && p && p.pose && p.pose.p) out.push({ id, name: p.name || 'Robot', color: p.color, pose: p.pose, me: false });
  const A = TM.arena; if (A && A.on) for (const b of A.bots) if (b.pose) out.push({ id: b.id, name: b.name, color: b.color, pose: b.pose, me: false, bot: true });   // PvP bots (modes/ai.js)
  return out;
}
// solo with bots counts as a match (the bots are the other players) and this page is its host
export const inMatch = TM => TM.netRole === 'host' || TM.netRole === 'client' || !!(TM.arena && TM.arena.on);
export const isHost = TM => TM.netRole === 'host' || (TM.netRole === 'solo' && !!(TM.arena && TM.arena.on));
export const nameOf = (TM, id) => (players(TM).find(p => p.id === id) || {}).name || 'Robot';
export function send(TM, data) { try { if (TM.arena && TM.arena.on) TM.arena.modeMsg(data); } catch (e) { console.error(e); } try { TM.net && TM.net.send && TM.net.send('mode', { m: TM.mode && TM.mode.id, ...data }); } catch {} }
export const feet = (TM, pose) => pose.p[1] - TM.HALF;
export const fmt = s => { s = Math.max(0, s); const m = Math.floor(s / 60), r = s - m * 60; return m ? `${m}:${String(Math.floor(r)).padStart(2, '0')}` : r.toFixed(1); };

// put my robot at a pack point
export function place(TM, p, yawDeg) {
  TM.player.position.set(p[0], p[1] + TM.HALF + 0.01, -p[2]); TM.player.velocity.set(0, 0, 0);
  if (yawDeg != null) TM.yaw = -yawDeg * Math.PI / 180;
}

// ---------- ants inside custom modes: the core only bites during 'wave', so modes bite here ----------
const BITE = { worker: 7, soldier: 10, brute: 18 };
let biteAcc = {};
export function antBites(TM, dt, mul = 1) {
  const me = TM.player.position;
  for (const a of TM.ants) {
    if (!a.alive) continue;
    const c = a.center(), r = 0.075 + a.radius;
    if (Math.hypot(c.x - me.x, c.y - (me.y - TM.HALF + 0.05), c.z - me.z) < r) TM.damagePlayer((a.bite || BITE[a.type] || 8) * mul * dt);
    if (TM.netRole === 'host' && TM.net && TM.net.hitPlayer) for (const p of players(TM)) {
      if (p.me) continue;
      const q = p.pose.p;
      if (Math.hypot(c.x - q[0], c.y - (q[1] - TM.HALF + 0.05), c.z - q[2]) < r) biteAcc[p.id] = (biteAcc[p.id] || 0) + (a.bite || BITE[a.type] || 8) * mul * dt;
    }
  }
  if (TM.netRole === 'host' && TM.net && TM.net.hitPlayer) for (const [id, d] of Object.entries(biteAcc)) if (d > 2) { try { TM.net.hitPlayer(id, d); } catch {} biteAcc[id] = 0; }
}
// entries the ants can walk in from (not ceiling drops)
export const walkEntries = TM => TM.GAME.entries.map((e, i) => (e.direct ? -1 : i)).filter(i => i >= 0);
export function routeCount(TM, key) { const T = TM.GAME.targets[key]; return 1 + ((T && T.alt) ? T.alt.length : 0); }
export function spawnFromAnywhere(TM, type, target, mult = 1) {
  const W = walkEntries(TM), drops = TM.GAME.entries.map((e, i) => (e.direct === target ? i : -1)).filter(i => i >= 0);
  const useDrop = drops.length && Math.random() < 0.22;
  const e = useDrop ? TM.pick(drops) : TM.pick(W);
  return TM.spawnAnt(type, target, mult, e, useDrop ? 0 : Math.floor(Math.random() * routeCount(TM, target)));
}

// ---------- weapons for a mode ----------
// Characters (roles) replaced the old sword/shotgun/laser unlocks: the player keeps the character they picked.
// lv is still an array (old callers pass [sword, shotgun, laser] levels): the highest number is the
// level every piece plays at. Pass { kit: 'sniper' } (a role id, weapon id or index) as the third argument to force a character.
export function setWeapons(TM, lv, opts = {}) {
  const L = Math.max(1, Math.min(4, ...(Array.isArray(lv) ? lv : [lv]).map(n => +n || 0)));
  TM.WEAPONS.forEach(w => { w.lvl = L; });
  if (opts.kit != null) { const i = typeof opts.kit === 'number' ? opts.kit : TM.WEAPONS.findIndex(w => w.kit === opts.kit || w.id === opts.kit); if (i >= 0 && TM.setKit) { TM.setKit(i, true); return; } }
  TM.buildBar();
}

// ---------- little 3D markers ----------
export function makeRing(TM, color = 0x5aa3a8, r = 0.1, tube = 0.008) {
  const { THREE } = TM, g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 1.4, roughness: 0.4, transparent: true, opacity: 0.95 });
  const ring = new THREE.Mesh(new THREE.TorusGeometry(r, tube, 10, 40), mat); g.add(ring);
  g.userData.mat = mat; g.userData.ring = ring; TM.scene.add(g); return g;
}
export function makeBeacon(TM, color = 0x7bd36a) {
  const { THREE } = TM, g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 1.2, transparent: true, opacity: 0.9, depthWrite: false });
  const disc = new THREE.Mesh(new THREE.RingGeometry(0.05, 0.065, 32).rotateX(-Math.PI / 2), mat); disc.position.y = 0.006;
  const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.018), mat); gem.position.y = 0.09; gem.scale.y = 1.6;
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.003, 0.003, 0.07, 6), mat); beam.position.y = 0.045;
  g.add(disc, gem, beam); g.userData.gem = gem; g.userData.mat = mat; TM.scene.add(g); return g;
}
export function disposeAll(TM, list) { for (const o of list) { if (!o) continue; TM.scene.remove(o); o.traverse && o.traverse(m => { if (m.geometry) m.geometry.dispose(); }); } list.length = 0; }

// ---------- small scoreboard (PvP) in the top-right ----------
let board = null;
export function scoreboard(TM, rows, title = 'Scores') {
  if (!rows) { if (board) { board.remove(); board = null; } return; }
  if (!board) {
    board = document.createElement('div'); board.className = 'hud pill'; board.id = 'tmScore';
    Object.assign(board.style, { top: '84px', right: '12px', minWidth: '150px', textAlign: 'left' });
    (document.getElementById('game') || document.body).append(board);
  }
  board.textContent = '';
  const h = document.createElement('b'); h.textContent = title; h.style.font = '600 15px Fredoka,sans-serif'; board.append(h);
  for (const r of rows) {
    const d = document.createElement('div'); d.style.display = 'flex'; d.style.justifyContent = 'space-between'; d.style.gap = '10px';
    const n = document.createElement('span'); n.textContent = (r.tag ? r.tag + ' ' : '') + r.name; if (r.me) n.style.color = 'var(--wood)';
    const s = document.createElement('b'); s.textContent = r.score; d.append(n, s); board.append(d);
  }
}

// ---------- result + stars for the campaign and the menu ----------
export function end(TM, { win, title, sub, stars = 0 }) {
  TM.modeResult = { win, stars: win ? Math.max(1, Math.min(3, stars)) : 0, mode: TM.mode && TM.mode.id };
  TM.finish({ win, title, sub: sub + (win && stars ? '  ' + '★'.repeat(TM.modeResult.stars) + '☆'.repeat(3 - TM.modeResult.stars) : '') });
}
