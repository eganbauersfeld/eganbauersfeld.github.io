// Shared pieces for the round-2 modes (beer run, hide and seek, heist, sniper nest):
// floor pathing on the nav grid, simple mannequin bots, hit checks (my sword and my shots vs bots),
// prop meshes (Coors can, disguises), darkness + flashlights.
import { surfaces } from './lib.js';

// ---------- floor paths on GAME.nav (pack coords). Elevated goals: the bot hops up at the end ----------
export function gridPath(TM, a, b) {
  const N = TM.GAME.nav, s = surfaces(TM), W = N.w, H = N.h;
  const cell = (x, z) => [Math.floor((x - N.x0) / N.cell), Math.floor((z - N.z0) / N.cell)];
  const ok = (i, j) => i >= 0 && j >= 0 && i < W && j < H && N.rows[j][i] === '1' && s.walk(N.x0 + (i + 0.5) * N.cell, N.z0 + (j + 0.5) * N.cell);
  const nearest = (x, z) => {
    let [i, j] = cell(x, z); if (ok(i, j)) return [i, j];
    for (let r = 1; r < 30; r++) { let best = null, bd = 1e9; for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) { if (Math.max(Math.abs(di), Math.abs(dj)) !== r || !ok(i + di, j + dj)) continue; const d = di * di + dj * dj; if (d < bd) { bd = d; best = [i + di, j + dj]; } } if (best) return best; }
    return null;
  };
  const A = nearest(a[0], a[2]), B = nearest(b[0], b[2]);
  if (!A || !B) return [b.slice()];
  const prev = new Int32Array(W * H).fill(-1), k0 = A[1] * W + A[0], k1 = B[1] * W + B[0];
  const q = [k0]; prev[k0] = k0;
  for (let h = 0; h < q.length && prev[k1] < 0; h++) {
    const c = q[h], i = c % W, j = (c - i) / W;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      const x = i + di, y = j + dj, k = y * W + x;
      if (!ok(x, y) || prev[k] >= 0) continue;
      if (di && dj && (!ok(i + di, j) || !ok(i, j + dj))) continue;
      prev[k] = c; q.push(k);
    }
  }
  if (prev[k1] < 0) return [b.slice()];
  const raw = []; for (let k = k1; ; k = prev[k]) { const i = k % W, j = (k - i) / W; raw.push([N.x0 + (i + 0.5) * N.cell, 0, N.z0 + (j + 0.5) * N.cell]); if (k === k0) break; }
  raw.reverse();
  // string pulling: keep a point only when the straight line past it leaves the walkable floor
  const clear = (p, r) => { const n = Math.ceil(Math.hypot(r[0] - p[0], r[2] - p[2]) / (N.cell * 0.5)); for (let t = 1; t < n; t++) { const [i, j] = cell(p[0] + (r[0] - p[0]) * t / n, p[2] + (r[2] - p[2]) * t / n); if (!ok(i, j)) return false; } return true; };
  const out = []; let cur = raw[0];
  for (let i = 1; i < raw.length; i++) if (!clear(cur, raw[i])) { cur = raw[i - 1]; out.push(cur); }
  out.push(raw[raw.length - 1]); out.push(b.slice());
  return out;
}
export const floorPts = TM => surfaces(TM).pts.filter(p => p[1] < 0.03);

// ---------- a mannequin bot (pack coords; y = feet) ----------
let botN = 0;
export function makeBot(TM, { color = 0x5aa3a8, name = 'Bot', at = [0, 0, 0], speed = 0.42 } = {}) {
  const robot = TM.makeRobot(color, name);
  const b = {
    id: 'bot' + (++botN), name, robot, pos: at.slice(), f: 0, path: [], goal: null, speed, stun: 0, y0: at[1], moving: false, bot: true,
    go(p) { if (b.goal && Math.hypot(b.goal[0] - p[0], b.goal[2] - p[2]) < 0.02 && Math.abs(b.goal[1] - p[1]) < 0.02 && b.path.length) return; b.goal = p.slice(); b.path = gridPath(TM, b.pos, p); },
    // move along the path; true when at the goal
    step(dt, mul = 1) {
      b.moving = false;
      if (b.stun > 0) { b.stun -= dt; return false; }
      if (!b.path.length) return !!b.goal;
      const t = b.path[0], dx = t[0] - b.pos[0], dz = t[2] - b.pos[2], d = Math.hypot(dx, dz);
      const last = b.path.length === 1, want = last && d < 0.3 ? t[1] : (Math.hypot(b.goal[0] - b.pos[0], b.goal[2] - b.pos[2]) < 0.3 ? b.goal[1] : 0);
      b.pos[1] += Math.sign(want - b.pos[1]) * Math.min(Math.abs(want - b.pos[1]), dt * 2.2);
      if (d < 0.03 && Math.abs(want - b.pos[1]) < 0.01) { b.path.shift(); return !b.path.length; }
      if (d > 1e-4) { const s = Math.min(d, b.speed * mul * dt); b.pos[0] += dx / d * s; b.pos[2] += dz / d * s; b.f = Math.atan2(-dx, dz); b.moving = true; }
      return false;
    },
    face(p) { b.f = Math.atan2(-(p[0] - b.pos[0]), p[2] - b.pos[2]); },
    center() { return TM.toV([b.pos[0], b.pos[1] + TM.HALF, b.pos[2]]); },   // three coords, body centre
    pose() { const c = b.center(); return { p: [c.x, c.y, c.z], f: b.f, v: b.moving ? b.speed : 0, air: false, weapon: 'pick', vel: [0, 0, 0] }; },
    sync(dt) { robot.setPose(b.pose()); robot.update(dt); },
    place(p) { b.pos = p.slice(); b.path = []; b.goal = null; },
    dispose() { robot.dispose(); },
  };
  return b;
}

// ---------- my hits on bots ----------
// sword: true once per new swing (toothpick or greatsword)
export function swingWatch(TM) {
  let was = false;
  return () => { const p = TM.localPose(), now = !!(p.poke || (p.swing && p.weapon === 'sword')); const edge = now && !was; was = now; return edge; };
}
// is the point (three coords) inside my sword arc?
export function inSwing(TM, c, range = 0.24) {
  const me = TM.player.position, f = TM.facing;
  const dx = c.x - me.x, dz = c.z - me.z, dy = c.y - me.y, d = Math.hypot(dx, dz);
  if (d > range || Math.abs(dy) > 0.14) return false;
  return d < 0.06 || (-Math.sin(f) * dx - Math.cos(f) * dz) / d > Math.cos(1.3);
}
// call once per frame after the hit checks so the next check tests the path flown since
export function shotsSeen(TM) { for (const p of TM.projectiles) (p._lp ||= p.pos.clone()).copy(p.pos); }
// my projectiles that pass within r of c (three coords) are used up; returns the damage they carried
export function shotHits(TM, c, r = 0.07) {
  let dmg = 0;
  for (const p of TM.projectiles) {
    if (!p.mine || p.life <= 0) continue;
    const a = p._lp || p.pos.clone().addScaledVector(p.vel, -1 / 60);   // fast shots: test the segment since the last check
    const ab = p.pos.clone().sub(a), t = Math.max(0, Math.min(1, c.clone().sub(a).dot(ab) / (ab.lengthSq() || 1)));
    if (a.clone().addScaledVector(ab, t).distanceTo(c) < r) { dmg += p.dmg || 5; p.life = 0; }
  }
  return dmg;
}

// ---------- props ----------
const MATS = {};
function m(TM, key, o) { return MATS[key] ||= new TM.THREE.MeshStandardMaterial(o); }
export function canMesh(TM, color = 0xc9ced6, band = 0x1d3f8c) {
  const { THREE } = TM, g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.033, 0.033, 0.122, 20), m(TM, 'can' + color, { color, metalness: 0.85, roughness: 0.3 }));
  body.position.y = 0.061; g.add(body);
  const lab = new THREE.Mesh(new THREE.CylinderGeometry(0.0335, 0.0335, 0.04, 20, 1, true), m(TM, 'band' + band, { color: band, roughness: 0.5 }));
  lab.position.y = 0.065; g.add(lab);
  const top = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.033, 0.008, 20), m(TM, 'lid', { color: 0xb8bcc2, metalness: 0.9, roughness: 0.25 }));
  top.position.y = 0.126; g.add(top);
  g.traverse(o => { if (o.isMesh) o.castShadow = true; });
  return g;
}
// things a hider can turn into (all sized like the real ones)
export const DISGUISES = ['glass', 'can', 'ball', 'book', 'remote', 'grinder', 'mug'];
export function disguiseMesh(TM, kind) {
  const { THREE } = TM, g = new THREE.Group();
  const add = (geo, mat, y = 0) => { const k = new THREE.Mesh(geo, mat); k.position.y = y; k.castShadow = true; g.add(k); return k; };
  if (kind === 'can') return canMesh(TM);
  if (kind === 'glass') add(new THREE.CylinderGeometry(0.036, 0.03, 0.1, 20, 1, true), m(TM, 'glassD', { color: 0xdfeef0, transparent: true, opacity: 0.45, roughness: 0.05, side: THREE.DoubleSide }), 0.05);
  if (kind === 'ball') add(new THREE.SphereGeometry(0.02, 16, 12), m(TM, 'ppball', { color: 0xfff6e8, roughness: 0.6 }), 0.02);
  if (kind === 'book') { add(new THREE.BoxGeometry(0.15, 0.03, 0.22), m(TM, 'bookC', { color: 0x8a2f2a, roughness: 0.7 }), 0.015); add(new THREE.BoxGeometry(0.142, 0.026, 0.214), m(TM, 'paper', { color: 0xf2ead8, roughness: 0.9 }), 0.015).position.x = 0.006; }
  if (kind === 'remote') add(new THREE.BoxGeometry(0.045, 0.018, 0.17), m(TM, 'remote', { color: 0x151515, roughness: 0.5 }), 0.009);
  if (kind === 'grinder') { add(new THREE.CylinderGeometry(0.028, 0.028, 0.045, 18), m(TM, 'grinder', { color: 0x1a9e9e, roughness: 0.35, metalness: 0.4 }), 0.0225); }
  if (kind === 'mug') { add(new THREE.CylinderGeometry(0.04, 0.036, 0.095, 18), m(TM, 'mug', { color: 0xe9e2d4, roughness: 0.4 }), 0.0475); const h = add(new THREE.TorusGeometry(0.022, 0.007, 8, 16), m(TM, 'mug', {}), 0.05); h.position.x = 0.045; }
  return g;
}

// ---------- darkness: scale every room light, the sky light and reflections; returns undo() ----------
export function darken(TM, k = 0.06) {
  const L = TM.lights || {}, saved = [];
  const all = [L.hemi, L.sun, ...(L.spots || []), ...(L.lamps || [])].filter(Boolean);
  for (const l of all) { saved.push([l, l.intensity, 'intensity']); l.intensity *= k; }
  TM.scene.traverse(o => { const mt = o.isMesh && o.material; if (mt && mt.emissive && mt.emissiveIntensity > 0 && !mt.userData.dk) { mt.userData.dk = 1; saved.push([mt, mt.emissiveIntensity, 'emissiveIntensity']); mt.emissiveIntensity *= k * 2; } });   // glowing lamp shades, screens
  const env = TM.scene.environmentIntensity, bg = TM.scene.background && TM.scene.background.clone && TM.scene.background.clone(), exp = TM.renderer.toneMappingExposure;
  TM.scene.environmentIntensity = (env || 0) * k; if (TM.scene.background && TM.scene.background.setRGB) TM.scene.background.setRGB(0.01, 0.01, 0.015);
  return () => { for (const [o, v, key] of saved) { o[key] = v; if (o.userData) delete o.userData.dk; } TM.scene.environmentIntensity = env; if (bg) TM.scene.background.copy(bg); TM.renderer.toneMappingExposure = exp; };
}
// a flashlight cone: SpotLight + a faint visible beam. attach(obj) to the camera (mine) or aim it by hand each frame
export function flashlight(TM, beam = true) {
  const { THREE } = TM;
  const sp = new THREE.SpotLight(0xfff1d0, 6, 3.2, 0.42, 0.45, 1.4); sp.castShadow = false;
  const g = new THREE.Group(); g.add(sp); g.add(sp.target); sp.target.position.set(0, 0, -1);
  if (beam) {
    const geo = new THREE.ConeGeometry(0.5, 1.6, 24, 1, true).translate(0, -0.8, 0).rotateX(-Math.PI / 2);
    const cone = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0xfff1c0, transparent: true, opacity: 0.035, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }));
    cone.position.z = 0; g.add(cone); g.userData.cone = cone;
  }
  g.userData.light = sp;
  return g;
}
// one little "tick" sound (disguised hiders moving)
let AC = null;
export function tick(vol = 0.2, f = 900) {
  try {
    AC ||= new (window.AudioContext || window.webkitAudioContext)(); if (AC.state === 'suspended') AC.resume();
    const o = AC.createOscillator(), g = AC.createGain(); o.frequency.value = f + Math.random() * 200; o.type = 'triangle';
    g.gain.setValueAtTime(vol, AC.currentTime); g.gain.exponentialRampToValueAtTime(0.001, AC.currentTime + 0.08);
    o.connect(g).connect(AC.destination); o.start(); o.stop(AC.currentTime + 0.09);
  } catch {}
}
// line of sight between two three points (world only)
export function los(TM, a, b) {
  const { CANNON, G } = TM, r = new CANNON.RaycastResult();
  return !TM.world.raycastClosest(new CANNON.Vec3(a.x, a.y, a.z), new CANNON.Vec3(b.x, b.y, b.z), { collisionFilterMask: G.WORLD, skipBackfaces: true }, r);
}
// an on-screen button (touch + mouse); returns the element (remove it in stop)
export function hudButton(label, onClick, bottom = 150) {
  const b = document.createElement('button'); b.textContent = label; b.className = 'tmModeBtn';
  Object.assign(b.style, { position: 'fixed', right: '18px', bottom: bottom + 'px', zIndex: 20, padding: '10px 16px', borderRadius: '14px', border: '0', background: 'rgba(30,22,16,.82)', color: '#ffd9a8', font: '600 16px Fredoka,sans-serif', cursor: 'pointer' });
  b.addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); onClick(); });
  (document.getElementById('game') || document.body).append(b); return b;
}
