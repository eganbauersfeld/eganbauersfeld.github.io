// Tiny-Me engine core (lead-owned). Loads a room pack (packs/<name>/layout.json + tex/) and runs the game in it.
// Room packs come out of the scan pipeline; everything game-specific in a pack is tags + the "game" block.
//
// MODULES (each owned by one agent; they talk to the core only through window.TM / the TM export):
//   engine/toys.js        Playground: register(TM) -> part handlers for tagged parts (e.g. "spin:"), toy updates via TM.on('frame')
//   engine/modes/*.js     Modes and levels: each mode registers with TM.registerMode({...}); modes/index.js imports them all
//   engine/ui/menu.js     Modes and levels: init(TM) builds the main menu inside #start
//   engine/net.js         Multiplayer: init(TM) lobby + host-authoritative sync
//
// TM API (stable contract):
//   TM.THREE, TM.CANNON, TM.scene, TM.world, TM.camera, TM.renderer, TM.G (collision groups), TM.toV/toQ/cv (pack->three coords)
//   TM.lay, TM.GAME, TM.PACK, TM.PACKS, TM.toast(msg, ms), TM.$(sel), TM.settings (+ TM.saveSettings())
//   TM.on(event, fn) / TM.emit(event, ...args). Events: 'frame'(dt, now) after physics, 'preFrame'(dt), 'start'(modeId, opts),
//       'stop', 'antKilled'(ant), 'playerDown', 'waveCleared'(wave), 'lose'(msg), 'win'(info), 'settings'
//   TM.registerMode(mode) where mode = { id, name, blurb, kind:'solo'|'coop'|'pvp'|'any', minPlayers, maxPlayers,
//       usesAnts?, start(opts), update(dt) [host/solo], clientUpdate?(dt) [clients], stop(), hud?() -> {title, goal, frac},
//       getState?() / setState?(s) [net.js syncs these host -> clients], onNet?(topic, data, fromId) }
//   TM.start(modeId, opts) / TM.stop() / TM.showMenu() / TM.finish({win, title, sub}) shows the end card
//   TM.ants (array), TM.spawnAnt(type, targetKey, mult, entry, lane), TM.hurt(ant, dmg, vel), TM.killAnt(ant), TM.makeAntMesh(type)
//   TM.game (wave state), TM.startWave(n), TM.waveConfig(n), TM.clearAnts(), TM.resetTargets()
//   TM.player (cannon body), TM.HALF, TM.local (pose/hp/weapons getters), TM.teleport(i), TM.damagePlayer(d), TM.hp
//   TM.makeRobot(colorHex) -> { group, setPose({p:[x,y,z] three coords, f:facing, v:speed, air, held, zip}) , dispose() }
//   TM.makeRemoteBody(id) -> kinematic CANNON body in the PLAYER group that can push rigs (counts as a robot)
//   TM.dynamics (loose props), TM.rigs, TM.doors, TM.projectiles, TM.ziplines, TM.climbs
//   TM.netRole: 'solo' | 'host' | 'client' (client: ants AI and waves don't run locally; net.js mirrors them)
//   TM.hooks.hurtOverride(ant, dmg, vel) -> true to swallow a hit (clients forward hits to the host)
//   TM.hooks.tractorPlayer() -> three Vector3 of a robot it pulled, or null (Melee tractor with no ant aimed; net.js, PvP)
//   'ability'(kind, pos|ant, yaw, life) event for kit effects net.js syncs: 'wall', 'decoy', 'blast', 'slam', 'pull'(ant), 'heal'(life = hp / 5), 'turret'
//   Characters: TM.WEAPONS (one per role: id = weapon, kit = role, piece = role name, unlock = level), TM.setKit(i), TM.xp { info(), add(n), unlocked(i), bar(el) }
//   TM.healAt(p, hp) (heals the local player near p), TM.placeTurret(p, yaw, t, owner) (visual copy), TM.input.melee() = F toothpick sword
//   TM.placeWall(p, yaw, t, owner) / TM.placeDecoy(p, yaw, t) / TM.explode(p, true) (visual only) / TM.knockAnt(a, vel), TM.xDecoys
//   TM.net (set by net.js): { role, myId, isHost, players: Map(id -> {id, name, color, pose, robot, body, score}), send(topic, data), on(topic, fn) }
//   Mode hooks: TM.lights {hemi, sun, spots, lamps}, TM.hideSelf (hide my robot), robot.group.userData.veil (hide a remote robot),
//       TM.speedMul (walk speed factor), TM.noFire (no gun; sword still works). Modes reset these in stop().
//   TM.noRender = true skips rendering (headless tests run the sim much faster)
//   Debug: window.__view([x,y,z,yawDeg,pitchDeg,third]), window.__doors(open)
import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// Which room to load: #<pack> in the URL, else the default from packs/index.json, else room1.
let PACKS = [];
try { PACKS = (await (await fetch('packs/index.json')).json()).packs || []; } catch {}
const PACK = (location.hash.slice(1).match(/^[a-z0-9-]+$/) || [(PACKS.find(p => p.default) || PACKS[0] || { id: 'room1' }).id])[0];
const $ = s => document.querySelector(s);
const canvas = $('#c');
let toastT = 0;
const toast = (msg, ms = 2000) => { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), ms); };
const rand = (a, b) => a + Math.random() * (b - a);
const pick = a => a[Math.floor(Math.random() * a.length)];
// ---------------- TM: the shared API for the engine modules ----------------
const SETTINGS_DEFAULT = { sens: 1, invertY: false, fov: 75, quality: 'high', name: '', color: '#e8834a' };
let settings = { ...SETTINGS_DEFAULT };
try { settings = { ...SETTINGS_DEFAULT, ...JSON.parse(localStorage.getItem('tinyme-settings') || '{}') }; } catch {}
export const TM = {
  THREE, CANNON, $, toast, rand, pick, PACK, PACKS, settings, netRole: 'solo', modes: {}, mode: null, modeOpts: null,
  listeners: {}, hooks: {},
  on(ev, fn) { (this.listeners[ev] ||= []).push(fn); return () => { this.listeners[ev] = this.listeners[ev].filter(f => f !== fn); }; },
  emit(ev, ...a) { for (const f of this.listeners[ev] || []) { try { f(...a); } catch (e) { console.error('TM ' + ev, e); } } },
  saveSettings() { try { localStorage.setItem('tinyme-settings', JSON.stringify(settings)); } catch {} applySettings(); this.emit('settings', settings); },
  registerMode(m) { this.modes[m.id] = m; },
};
if (typeof window !== 'undefined') window.TM = TM;

// ---------------- renderer / scene ----------------
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x16110d);
const camera = new THREE.PerspectiveCamera(75, 1, 0.005, 25);
camera.rotation.order = 'YXZ';
scene.add(camera);   // so the first-person weapon (a child of the camera) renders
// ---------------- graphics quality (High: reflections, soft contact shadows, glow; Low: lighter for hot laptops) ----------------
let quality = 'high';
try { quality = localStorage.getItem('tinyme-quality') || 'high'; } catch {}
let composer = null, gtao = null;
function buildComposer() {
  if (composer) return composer;
  try {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    const rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: 4 });
    composer = new EffectComposer(renderer, rt);
    composer.addPass(new RenderPass(scene, camera));
    gtao = new GTAOPass(scene, camera, w, h);
    gtao.updateGtaoMaterial({ radius: 0.16, distanceExponent: 1.2, thickness: 1.0, scale: 1.4 });
    gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6 });
    gtao.blendIntensity = 1.0;
    composer.addPass(gtao);
    composer.addPass(new UnrealBloomPass(new THREE.Vector2(w, h), 0.22, 0.45, 0.88));
    composer.addPass(new OutputPass());
  } catch (e) { composer = null; }
  return composer;
}
const perf = { t: 0, n: 0, slow: 0, lowRes: false };
function resize() {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  renderer.setPixelRatio(quality === 'high' && !perf.lowRes ? Math.min(devicePixelRatio, 1.5) : 1);
  renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
  if (composer) { composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(w, h); }
}
addEventListener('resize', resize); resize();
// image-based lighting: soft reflections on wood, leather, glass and the ants' shells
try { const pm = new THREE.PMREMGenerator(renderer); scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture; scene.environmentIntensity = 0.26; } catch {}

// ---------------- physics ----------------
const world = new CANNON.World({ gravity: new CANNON.Vec3(0, -9.81, 0) });
world.broadphase = new CANNON.SAPBroadphase(world);
world.allowSleep = true;
world.defaultContactMaterial.friction = 0.45;
world.defaultContactMaterial.restitution = 0.05;
const WM = world.defaultMaterial;
const playerMat = new CANNON.Material('player'), rigMat = new CANNON.Material('rig');
world.addContactMaterial(new CANNON.ContactMaterial(playerMat, WM, { friction: 0, restitution: 0 }));
world.addContactMaterial(new CANNON.ContactMaterial(playerMat, rigMat, { friction: 0, restitution: 0 }));
world.addContactMaterial(new CANNON.ContactMaterial(rigMat, WM, { friction: 0.0, restitution: 0 }));
// collision groups
const G = { WORLD: 1, PLAYER: 2, SHARD: 4, ANT: 8, PROJ: 16, RIG: 32, LEAF: 64, INVIS: 128 };
// INVIS: collider-only blockers (parts tagged "invisible"): stop robots, props and rigs, but not the camera, shots or ants
const MASK_WORLD = G.WORLD | G.PLAYER | G.SHARD | G.ANT | G.PROJ | G.RIG | G.INVIS;

// Unity (left-handed, pack coords) -> three (right-handed): flip Z
const S = new THREE.Matrix4().makeScale(1, 1, -1);
const toV = p => new THREE.Vector3(p[0], p[1], -p[2]);
function toQ(e) {
  const [x, y, z] = e.map(THREE.MathUtils.degToRad);
  const R = new THREE.Matrix4().makeRotationY(y).multiply(new THREE.Matrix4().makeRotationX(x)).multiply(new THREE.Matrix4().makeRotationZ(z));
  return new THREE.Quaternion().setFromRotationMatrix(S.clone().multiply(R).multiply(S));
}
const cv = v => new CANNON.Vec3(v.x, v.y, v.z);
Object.assign(TM, { scene, world, camera, renderer, G, toV, toQ, cv });

// ---------------- mesh builders (pack data is in Unity winding; three wants CCW, so triangles are reversed) ----------------
function geom(v, t, uv) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(v.flatMap(p => [p[0], p[1], -p[2]]), 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv.flat(), 2));
  const ccw = []; for (let i = 0; i < t.length; i += 3) ccw.push(t[i], t[i+2], t[i+1]);
  g.setIndex(ccw); g.computeVertexNormals(); return g;
}
const dot3 = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
function boxGeo(size, tile, uv01) {
  const h = size.map(s => s / 2), v = [], t = [], uv = [];
  for (const n of [[1,0,0],[-1,0,0],[0,0,1],[0,0,-1],[0,1,0],[0,-1,0]]) {
    let u, w;
    if (n[1]) { u = [1,0,0]; w = n[1] > 0 ? [0,0,1] : [0,0,-1]; } else { u = [-n[2], 0, n[0]]; w = [0,1,0]; }
    const c = n.map((x, i) => x * h[i]), du = dot3(u.map(Math.abs), h), dw = dot3(w.map(Math.abs), h), b = v.length;
    for (const [su, sw] of [[-1,-1],[-1,1],[1,1],[1,-1]]) {
      const p = c.map((x, i) => x + u[i]*du*su + w[i]*dw*sw); v.push(p);
      uv.push(uv01 ? [(su+1)/2, (sw+1)/2] : [dot3(p, u)/tile, dot3(p, w)/tile]);
    }
    t.push(b, b+1, b+2, b, b+2, b+3);
  }
  return geom(v, t, uv);
}
function latheGeo(prof, seg, tile, uv01) {
  const pts = []; for (let i = 0; i < prof.length; i += 2) pts.push([prof[i], prof[i+1]]);
  const acc = [0]; for (let i = 1; i < pts.length; i++) acc.push(acc[i-1] + Math.hypot(pts[i][0]-pts[i-1][0], pts[i][1]-pts[i-1][1]));
  const rmax = Math.max(...pts.map(p => p[0])) || 1, v = [], t = [], uv = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const b = v.length;
    for (const k of [i, i+1]) for (let j = 0; j <= seg; j++) {
      const a = 2*Math.PI*j/seg, [r, y] = pts[k];
      v.push([r*Math.cos(a), y, r*Math.sin(a)]);
      uv.push(uv01 ? [j/seg, acc[k]/acc[acc.length-1]] : [j/seg*2*Math.PI*rmax/tile, acc[k]/tile]);
    }
    for (let j = 0; j < seg; j++) { const bl = b+j, br = bl+1, tl = bl+seg+1, tr = tl+1; t.push(bl, tl, tr, bl, tr, br); }
  }
  return geom(v, t, uv);
}
function roundedBoxGeo(size, tile, r) {
  const h = size.map(x => x / 2);
  r = Math.min(r, ...h.map(x => x * 0.98));
  const steps = 4, pos = [], nrm = [], uv = [], idx = [];
  const coords = hh => { const L = []; for (let i = 0; i <= steps; i++) L.push(-hh + r - r * Math.cos(i / steps * Math.PI / 2)); return [...L, ...L.map(x => -x).reverse()]; };
  for (const n of [[1,0,0],[-1,0,0],[0,0,1],[0,0,-1],[0,1,0],[0,-1,0]]) {
    let u, w;
    if (n[1]) { u = [1,0,0]; w = n[1] > 0 ? [0,0,1] : [0,0,-1]; } else { u = [-n[2], 0, n[0]]; w = [0,1,0]; }
    const ku = u.findIndex(x => x), kw = w.findIndex(x => x), cu = coords(h[ku]), cw = coords(h[kw]), base = pos.length / 3;
    for (const a of cu) for (const b of cw) {
      const p = [0,1,2].map(i => n[i] * h[i] + (i === ku ? u[i] * a : 0) + (i === kw ? w[i] * b : 0));
      const inner = p.map((x, i) => Math.max(-h[i] + r, Math.min(h[i] - r, x)));
      let d = p.map((x, i) => x - inner[i]); const len = Math.hypot(...d);
      d = len > 1e-7 ? d.map(x => x / len) : n;
      const q = inner.map((x, i) => x + d[i] * r);
      pos.push(q[0], q[1], -q[2]); nrm.push(d[0], d[1], -d[2]);
      uv.push(dot3(q, u) / tile, dot3(q, w) / tile);
    }
    const M = cw.length;
    for (let i = 0; i < cu.length - 1; i++) for (let j = 0; j < M - 1; j++) { const a = base + i*M + j; idx.push(a, a + M + 1, a + 1, a, a + M, a + M + 1); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx); return g;
}
// Upholstery: a rounded box whose faces crown outward (puff), so cushions bulge in the middle and pinch at the corners.
function softBoxGeo(size, tile, r, puff) {
  const h = size.map(x => x / 2);
  r = Math.min(r, ...h.map(x => x * 0.98));
  const steps = 4, inner = 8, pos = [], nrm = [], uv = [], idx = [];
  const coords = hh => {
    const L = []; for (let i = 0; i <= steps; i++) L.push(-hh + r - r * Math.cos(i / steps * Math.PI / 2));
    const M = []; for (let i = 1; i < inner; i++) M.push(-hh + r + (2 * (hh - r)) * i / inner);
    return [...L, ...M, ...L.map(x => -x).reverse()];
  };
  for (const n of [[1,0,0],[-1,0,0],[0,0,1],[0,0,-1],[0,1,0],[0,-1,0]]) {
    let u, w;
    if (n[1]) { u = [1,0,0]; w = n[1] > 0 ? [0,0,1] : [0,0,-1]; } else { u = [-n[2], 0, n[0]]; w = [0,1,0]; }
    const ku = u.findIndex(x => x), kw = w.findIndex(x => x), cu = coords(h[ku]), cw = coords(h[kw]), base = pos.length / 3;
    const pf = n[1] < 0 ? puff * 0.3 : puff;   // bottoms stay flatter
    for (const a of cu) for (const b of cw) {
      const p = [0,1,2].map(i => n[i] * h[i] + (i === ku ? u[i] * a : 0) + (i === kw ? w[i] * b : 0));
      const inn = p.map((x, i) => Math.max(-h[i] + r, Math.min(h[i] - r, x)));
      let d = p.map((x, i) => x - inn[i]); const len = Math.hypot(...d);
      d = len > 1e-7 ? d.map(x => x / len) : n;
      const su = a / h[ku], sw = b / h[kw], f = (1 - su * su) * (1 - sw * sw);
      const dfa = -2 * su / h[ku] * (1 - sw * sw), dfb = -2 * sw / h[kw] * (1 - su * su);
      const q = inn.map((x, i) => x + d[i] * r + n[i] * pf * f);
      let nn = d.map((x, i) => x - pf * (dfa * u[i] + dfb * w[i])); const nl = Math.hypot(...nn); nn = nn.map(x => x / nl);
      pos.push(q[0], q[1], -q[2]); nrm.push(nn[0], nn[1], -nn[2]);
      uv.push(dot3(q, u) / tile, dot3(q, w) / tile);
    }
    const M = cw.length;
    for (let i = 0; i < cu.length - 1; i++) for (let j = 0; j < M - 1; j++) { const a = base + i*M + j; idx.push(a, a + M + 1, a + 1, a, a + M, a + M + 1); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx); return g;
}
// Leaves: a real outline (pointed leaflet, split monstera, heart), bent and cupped. Local frame: base at origin, tip toward +X, face up (+Y).
function leafGeo(shape, L, W, bend, cup) {
  const sh = new THREE.Shape(), N = 28;
  const half = t => shape === 'heart' ? W / 2 * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.75)), 0.9) * (1 + 0.25 * (1 - t))
                  : shape === 'monstera' ? W / 2 * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.8)), 0.6)
                  : W / 2 * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.9)), 0.85);
  sh.moveTo(0, 0);
  if (shape === 'heart' || shape === 'monstera') sh.lineTo(-L * 0.08, W * 0.18);   // lobes behind the stem
  for (let i = 1; i <= N; i++) { const t = i / N; sh.lineTo(t * L, half(t)); }
  for (let i = N - 1; i >= 1; i--) { const t = i / N; sh.lineTo(t * L, -half(t)); }
  if (shape === 'heart' || shape === 'monstera') sh.lineTo(-L * 0.08, -W * 0.18);
  sh.lineTo(0, 0);
  if (shape === 'monstera') {   // the splits and holes
    for (const side of [-1, 1]) for (let k = 0; k < 5; k++) {
      const t = 0.2 + k * 0.14, edge = half(t), hole = new THREE.Path();
      const x0 = t * L, y0 = side * edge * 0.25, x1 = (t + 0.04) * L, y1 = side * edge * 0.97, wdt = L * 0.012;
      hole.moveTo(x0 - wdt, y0); hole.lineTo(x1 - wdt, y1); hole.lineTo(x1 + wdt, y1); hole.lineTo(x0 + wdt, y0); hole.lineTo(x0 - wdt, y0);
      sh.holes.push(hole);
      if (k % 2 === 0) { const e = new THREE.Path(); const cx = (t + 0.07) * L, cy = side * edge * 0.45, rx = L * 0.025, ry = edge * 0.09;
        e.absellipse(cx, cy, rx, ry, 0, Math.PI * 2, true); sh.holes.push(e); }
    }
  }
  const g = new THREE.ShapeGeometry(sh, 4), P = g.attributes.position;
  for (let i = 0; i < P.count; i++) {
    const x = P.getX(i), y = P.getY(i), t = Math.max(0, x / L);
    P.setXYZ(i, x, -bend * t * t + cup * Math.pow(y / (W / 2), 2) * W * 0.5 - Math.abs(y) * 0.06, -y);
  }
  g.computeVertexNormals(); return g;
}
// Books: two covers + spine around a cream page block (two materials).
function bookGeo(size) {
  const [sx, sy, sz] = size, t = Math.min(0.0025, sy * 0.15), parts = [];
  const add = (w, hgt, d, x, y, z, grp) => { const b = new THREE.BoxGeometry(w, hgt, d); b.translate(x, y, z); parts.push([b, grp]); };
  add(sx, t, sz, 0, sy / 2 - t / 2, 0, 0); add(sx, t, sz, 0, -sy / 2 + t / 2, 0, 0); add(t, sy, sz, -sx / 2 + t / 2, 0, 0, 0);
  add(sx - t - 0.003, sy - 2 * t, sz - 0.004, t / 2 - 0.0015 + 0.0005, 0, 0, 1);
  const pos = [], nrm = [], uvs = [], idx = [], g = new THREE.BufferGeometry(); let off = 0, start = 0;
  for (const grp of [0, 1]) {
    const s0 = idx.length;
    for (const [b, gg] of parts) if (gg === grp) {
      pos.push(...b.attributes.position.array); nrm.push(...b.attributes.normal.array); uvs.push(...b.attributes.uv.array);
      for (const i of b.index.array) idx.push(i + off); off += b.attributes.position.count;
    }
    g.addGroup(s0, idx.length - s0, grp);
  }
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2)); g.setIndex(idx); return g;
}
const pagesMat = new THREE.MeshStandardMaterial({ color: 0xefe6d2, roughness: 0.9 });
function roundness(p) {
  const m = p.mat, g = p.group;
  // real furniture has eased edges, not puffy ones
  if (m === 'Pictionary') return 0.004;
  if (m === 'ChairWood' || g === 'DiningTable' || g === 'CoffeeTable') return 0.004;
  if (g === 'Hutch') return 0.003;
  return 0;
}
const sphereGeo = new THREE.SphereGeometry(0.5, 12, 8);
function latheShapes(prof) {
  const pts = []; for (let i = 0; i < prof.length; i += 2) pts.push(prof.slice(i, i+2));
  const out = []; let vol = 0, my = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const [r0, y0] = pts[i], [r1, y1] = pts[i+1], lo = Math.min(y0, y1), hi = Math.max(y0, y1);
    if (hi - lo < 0.003) continue;
    const rb = Math.max(0.003, y0 < y1 ? r0 : r1), rt = Math.max(0.003, y0 < y1 ? r1 : r0);
    out.push({ shape: new CANNON.Cylinder(rt, rb, hi - lo, 12), y: (lo + hi) / 2 });
    const v = Math.PI * ((rb + rt) / 2) ** 2 * (hi - lo); vol += v; my += v * (lo + hi) / 2;
  }
  if (!out.length) {
    const ys = pts.map(p => p[1]), r = Math.max(0.005, ...pts.map(p => p[0]));
    const lo = Math.min(...ys), hi = Math.max(lo + 0.004, Math.max(...ys));
    out.push({ shape: new CANNON.Cylinder(r, r, hi - lo, 16), y: (lo + hi) / 2 }); vol = 1; my = (lo + hi) / 2;
  }
  return { shapes: out, com: my / vol };
}

// ---------------- load the room pack ----------------
const lay = await (await fetch(`packs/${PACK}/layout.json`)).json();
const GAME = lay.game;
const loader = new THREE.TextureLoader(), tex = {};
const texNames = new Set(lay.materials.map(m => m.texture).filter(Boolean));
for (const m of lay.materials) if (m.texture && m.normal > 0) texNames.add(m.texture + '_n');
await Promise.all([...texNames].map(async n => {
  const res = await fetch(`packs/${PACK}/tex/${n}.png`); if (res.ok === false) return;
  const blob = await res.blob();
  const tx = await loader.loadAsync(URL.createObjectURL(blob));
  tx.colorSpace = n.endsWith('_n') ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  tx.wrapS = tx.wrapT = (n === 'Painting' || /^(Img_|Label_|Spine_|Can_)/.test(n)) ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  tx.anisotropy = renderer.capabilities.getMaxAnisotropy();
  tex[n] = tx;
}));
const mats = {};
const glassMats = [];
for (const m of lay.materials) {
  const physical = m.clearcoat > 0 || m.glass;
  const mat = physical ? new THREE.MeshPhysicalMaterial({ roughness: 1 - m.smoothness * 0.85, metalness: 0 })
                       : new THREE.MeshStandardMaterial({ roughness: 1 - m.smoothness * 0.85, metalness: 0 });
  mat.color.setRGB(m.color[0], m.color[1], m.color[2], THREE.SRGBColorSpace);
  if (m.texture) mat.map = tex[m.texture];
  if (m.normal > 0 && tex[m.texture + '_n']) { mat.normalMap = tex[m.texture + '_n']; mat.normalScale.setScalar(m.normal); }
  if (m.clearcoat > 0) { mat.clearcoat = m.clearcoat; mat.clearcoatRoughness = 0.25; }
  if (m.doubleSide) mat.side = THREE.DoubleSide;
  if (m.glass) { glassMats.push({ mat, opacity: Math.max(m.color[3], 0.14) }); mat.ior = 1.5; mat.thickness = 0.004; mat.roughness = 0.03; }
  else if (m.transparent) { mat.transparent = true; mat.opacity = Math.max(m.color[3], 0.14); mat.depthWrite = false; mat.roughness = 0.05; }
  const em = Math.max(...m.emission);
  if (em > 0) { mat.emissive.setRGB(...m.emission.map(x => x / Math.max(em, 1)), THREE.SRGBColorSpace); mat.emissiveIntensity = Math.max(em, 1); }
  mats[m.name] = { mat, def: m };
}

// ---------------- build ----------------
const geoCache = new Map(), dynamics = [], glassDefs = [];
const pendingShatter = [], pendingRemove = [];
function partGeo(p) {
  const def = mats[p.mat].def;
  if (p.kind === 'sphere') return sphereGeo;
  const o = p.opt || {};
  if (p.kind === 'soft') { const k = `s${p.size}|${def.tile}|${o.r}|${o.puff}`; let g = geoCache.get(k); if (!g) { g = softBoxGeo(p.size, def.tile, o.r || 0.03, o.puff || 0); geoCache.set(k, g); } return g; }
  if (p.kind === 'leaf') { const k = `f${o.shape}|${p.size}|${o.bend}|${o.cup}`; let g = geoCache.get(k); if (!g) { g = leafGeo(o.shape, p.size[0], p.size[2], o.bend || 0, o.cup || 0); geoCache.set(k, g); } return g; }
  if (p.kind === 'book') { const k = `k${p.size}`; let g = geoCache.get(k); if (!g) { g = bookGeo(p.size); geoCache.set(k, g); } return g; }
  const rr = p.kind === 'box' && !p.uv01 ? roundness(p) : 0;
  const key = p.kind === 'box' ? `b${p.size}|${def.tile}|${p.uv01}|${rr}` : `l${p.profile}|${p.segments}|${def.tile}|${p.uv01}`;
  let g = geoCache.get(key);
  if (!g) { g = p.kind === 'box' ? (rr > 0 ? roundedBoxGeo(p.size, def.tile, rr) : boxGeo(p.size, def.tile, p.uv01)) : latheGeo(p.profile, p.segments, def.tile, p.uv01); geoCache.set(key, g); }
  return g;
}
function partMesh(p) {
  const { mat, def } = mats[p.mat];
  const mesh = new THREE.Mesh(partGeo(p), p.kind === 'book' ? [mat, pagesMat] : mat);
  if (p.kind === 'sphere') mesh.scale.set(p.size[0], p.size[1], p.size[2]);
  mesh.position.copy(toV(p.pos)); mesh.quaternion.copy(toQ(p.euler));
  mesh.castShadow = !def.transparent && def.name !== 'CanLight' && def.name !== 'Night';
  mesh.receiveShadow = !def.transparent;
  return mesh;
}
const leafBodies = [];
// static batching: meshes of parts that never move are merged per material after the room is built (far fewer draw calls)
const staticQueue = []; let staticDone = false;
function addPart(p) {
  const mesh = partMesh(p);
  const invis = (p.tags || []).includes('invisible');
  if (invis) { mesh.visible = false; mesh.castShadow = mesh.receiveShadow = false; }
  if (!staticDone && !(p.mass > 0) && !invis && !p.breakable && mesh.isMesh && !(p.tags || []).includes('nobatch')) staticQueue.push(mesh); else scene.add(mesh);
  if (p.collider === 'none') return mesh;
  if (p.collider === 'leaf') {   // a thin plank along the leaf blade so the robot can stand on it (camera and shots pass through)
    const L = p.size[0], W = p.size[2], bend = p.opt?.bend || 0;
    const body = new CANNON.Body({ mass: 0, type: CANNON.Body.STATIC, collisionFilterGroup: G.LEAF, collisionFilterMask: G.PLAYER, material: WM });
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -Math.atan(bend / L));
    body.addShape(new CANNON.Box(new CANNON.Vec3(L * 0.42, 0.004, W * 0.3)), new CANNON.Vec3(L * 0.5, -bend * 0.28 - 0.002, 0), new CANNON.Quaternion(q.x, q.y, q.z, q.w));
    body.position.set(mesh.position.x, mesh.position.y, mesh.position.z);
    body.quaternion.set(mesh.quaternion.x, mesh.quaternion.y, mesh.quaternion.z, mesh.quaternion.w);
    body.leaf = mesh; leafBodies.push(body); world.addBody(body);
    return mesh;
  }
  const dyn = p.mass > 0, tags = p.tags || [];
  const body = new CANNON.Body({ mass: dyn ? p.mass : 0, type: dyn ? CANNON.Body.DYNAMIC : CANNON.Body.STATIC,
    collisionFilterGroup: invis ? G.INVIS : G.WORLD, collisionFilterMask: invis ? G.PLAYER | G.WORLD | G.SHARD | G.RIG : MASK_WORLD, material: WM });
  if (p.collider === 'box' && (p.kind === 'box' || p.kind === 'soft' || p.kind === 'book')) body.addShape(new CANNON.Box(new CANNON.Vec3(p.size[0]/2, p.size[1]/2, p.size[2]/2)));
  else if (p.kind === 'lathe' && dyn) {   // loose round props (cans, bottles, balls): one cheap box or sphere instead of a stack of convex slices
    let r = 0, h = 0; for (let i = 0; i < p.profile.length; i += 2) { r = Math.max(r, p.profile[i]); h = Math.max(h, p.profile[i + 1]); }
    const com = h / 2;
    body.addShape(tags.includes('ball') ? new CANNON.Sphere(r) : new CANNON.Box(new CANNON.Vec3(r * 0.88, h / 2, r * 0.88)));
    mesh.geometry = mesh.geometry.clone().translate(0, -com, 0); mesh.position.y += com;
  } else if (p.kind === 'lathe') {
    const L = latheShapes(p.profile), com = dyn ? L.com : 0;
    for (const s of L.shapes) body.addShape(s.shape, new CANNON.Vec3(0, s.y - com, 0));
    if (com) { mesh.geometry = mesh.geometry.clone().translate(0, -com, 0); mesh.position.y += com; }
  } else return mesh;
  body.position.set(mesh.position.x, mesh.position.y, mesh.position.z);
  body.quaternion.set(mesh.quaternion.x, mesh.quaternion.y, mesh.quaternion.z, mesh.quaternion.w);
  body.bouncy = tags.includes('bouncy');
  if (dyn) {
    body.linearDamping = 0.05; body.angularDamping = 0.2; body.sleepSpeedLimit = 0.04; body.sleepTimeLimit = 0.3;
    const half = p.kind === 'box' || p.kind === 'soft' || p.kind === 'book' ? p.size[1] / 2 : 0.05;
    const d = { mesh, body, breakable: p.breakable, grab: tags.includes('grab'), dead: false, half, name: p.name };
    body.prop = d;
    body.addEventListener('collide', e => { if (d.live && e.body !== player && !e.body.remoteId) d.live = false; });   // hit the floor/furniture: no longer a live throw
    if (p.breakable) body.addEventListener('collide', e => {
      if (!d.dead && !d.held && Math.abs(e.contact.getImpactVelocityAlongNormal()) > 2.4) { d.dead = true; pendingShatter.push(d); }
    });
    dynamics.push(d);
  }
  world.addBody(body);
  if (dyn && !p.breakable) body.sleep();   // props rest until something touches them
  return mesh;
}
// rigs: several parts that move as one heavy body (chairs)
const rigs = [];
function buildRig(name, parts) {
  const cfg = GAME.rigs[name];
  let tw = 0; const o = new THREE.Vector3();
  for (const p of parts) { const w = p.kind === 'lathe' ? 0.0005 : Math.max(1e-6, p.size[0]*p.size[1]*p.size[2]); o.addScaledVector(toV(p.pos), w); tw += w; }
  o.divideScalar(tw);
  const group = new THREE.Group(); group.position.copy(o); scene.add(group);
  const body = new CANNON.Body({ mass: cfg.mass, material: rigMat, collisionFilterGroup: G.RIG, collisionFilterMask: G.WORLD | G.PLAYER | G.PROJ | G.RIG | G.INVIS });
  for (const p of parts) {
    const m = partMesh(p); m.position.sub(o); group.add(m);
    if (p.collider === 'box') body.addShape(new CANNON.Box(new CANNON.Vec3(p.size[0]/2, p.size[1]/2, p.size[2]/2)), cv(m.position), new CANNON.Quaternion(m.quaternion.x, m.quaternion.y, m.quaternion.z, m.quaternion.w));
    else if (p.kind === 'lathe' && p.collider !== 'none') for (const sh of latheShapes(p.profile).shapes) {
      const off = new THREE.Vector3(0, sh.y, 0).applyQuaternion(m.quaternion).add(m.position);
      body.addShape(sh.shape, cv(off), new CANNON.Quaternion(m.quaternion.x, m.quaternion.y, m.quaternion.z, m.quaternion.w));
    }
  }
  if ((cfg.need || 2) <= 1) {   // light chairs/stools: a low invisible skirt around the leg footprint, so a 15 cm robot bumps it instead of walking between the legs
    // the skirt follows the rig's own yaw (taken from its biggest flat box part, e.g. the seat). An axis-aligned skirt on a
    // 45-degree stool was ~40% too big and spawned inside the bar and the next stool, so stools got shot out and tipped over at load.
    let big = null, ba = 0; for (const p of parts) if (p.kind === 'box' && p.size && p.size[0] * p.size[2] > ba) { ba = p.size[0] * p.size[2]; big = p; }
    const yawQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), big ? new THREE.Euler().setFromQuaternion(partMesh(big).quaternion, 'YXZ').y : 0), inv = yawQ.clone().invert();
    let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
    for (const p of parts) {   // only the parts that reach the floor (legs, base): their footprint, not the seat/back overhang
      if (p.kind === 'leaf') continue; const lat = p.kind === 'lathe', bot = lat ? p.pos[1] : p.pos[1] - (p.size ? p.size[1] / 2 : 0); if (bot > 0.08) continue;
      const v = toV(p.pos).sub(o).applyQuaternion(inv), r = lat ? Math.max(...p.profile.filter((_, i) => i % 2 === 0)) : Math.max(p.size[0], p.size[2]) / 2;
      x0 = Math.min(x0, v.x - r); x1 = Math.max(x1, v.x + r); z0 = Math.min(z0, v.z - r); z1 = Math.max(z1, v.z + r); }
    if (x1 > x0) { const yb = 0.03 - o.y, yt = 0.17 - o.y, c = new THREE.Vector3((x0 + x1) / 2, (yb + yt) / 2, (z0 + z1) / 2).applyQuaternion(yawQ);
      body.addShape(new CANNON.Box(new CANNON.Vec3((x1 - x0) / 2, (yt - yb) / 2, (z1 - z0) / 2)), cv(c), new CANNON.Quaternion(yawQ.x, yawQ.y, yawQ.z, yawQ.w)); }
  }
  body.position.copy(cv(o)); body.angularDamping = 0.3; body.linearDamping = 0.1;
  body.angularFactor.set(0, 1, 0);   // slide and turn, never tip: a sprinting 15 cm robot was knocking chairs and stools onto their sides
  body.sleepSpeedLimit = 0.03; world.addBody(body);
  const rig = { group, body, name, need: cfg.need || (cfg.mass >= 8 ? 3 : 2), touch: new Map() };
  body.rig = rig; rigs.push(rig);
}
Object.assign(TM, { lay, GAME, mats, tex, partMesh, partGeo, addPart, dynamics, pendingRemove, latheShapes, WM, rigMat, MASK_WORLD });
// Playground's toys.js can claim tagged parts before the core builds them: register(TM) returns
// [{ tag: 'spin:', build(name, parts) }]; every part with a tag starting with <tag> goes to build(), grouped by the rest of the tag.
let toys = null, partHandlers = [];
try { toys = await import('./toys.js'); partHandlers = (await toys.register?.(TM)) || []; } catch (e) { console.error('toys.js failed to load', e); }
const handled = new Map();
const rigParts = {}, doorParts = {};
for (const p of lay.parts) {
  const rt = (p.tags || []).find(t => t.startsWith('rig:')), dt_ = (p.tags || []).find(t => t.startsWith('door:'));
  const ht = partHandlers.length && (p.tags || []).map(t => [t, partHandlers.find(h => t.startsWith(h.tag))]).find(x => x[1]);
  if (ht) { const key = ht[1].tag + '|' + ht[0].slice(ht[1].tag.length); if (!handled.has(key)) handled.set(key, { h: ht[1], name: ht[0].slice(ht[1].tag.length), parts: [] }); handled.get(key).parts.push(p); }
  else if (rt) (rigParts[rt.slice(4)] ||= []).push(p);
  else if (dt_) (doorParts[dt_.slice(5)] ||= []).push(p);
  else if (p.breakable) glassDefs.push(p);
  else addPart(p);
}
for (const [n, parts] of Object.entries(rigParts)) buildRig(n, parts);
for (const { h, name, parts } of handled.values()) { try { h.build(name, parts); } catch (e) { console.error('toy build failed', name, e); parts.forEach(addPart); } }
function flushStatic() {
  const groups = new Map();
  for (const m of staticQueue) {
    m.updateMatrixWorld(true); const g = m.geometry;
    const key = [m.material.uuid, m.castShadow, m.receiveShadow, !!g.index, Object.keys(g.attributes).sort().join()].join('|');
    (groups.get(key) || groups.set(key, []).get(key)).push(m);
  }
  let merged = 0;
  for (const list of groups.values()) {
    if (list.length < 2) { scene.add(list[0]); continue; }
    try {
      const geos = list.map(m => { const g = m.geometry.clone(); g.applyMatrix4(m.matrixWorld); for (const k of Object.keys(g.morphAttributes)) delete g.morphAttributes[k]; return g; });
      const mg = mergeGeometries(geos, false); geos.forEach(g => g.dispose());
      if (!mg) { list.forEach(m => scene.add(m)); continue; }
      const mm = new THREE.Mesh(mg, list[0].material); mm.castShadow = list[0].castShadow; mm.receiveShadow = list[0].receiveShadow; mm.matrixAutoUpdate = false; mm.updateMatrix();
      scene.add(mm); merged += list.length;
    } catch (e) { console.warn('batch failed', e); list.forEach(m => scene.add(m)); }
  }
  staticQueue.length = 0; staticDone = true; TM.batched = merged;
}
flushStatic();
// broadphase: sweep along the room's longest axis (sweeping across a narrow axis checks far more pairs)
{ const sap = world.broadphase; if (sap.autoDetectAxis) { sap.autoDetectAxis(); } }
// hinged doors (the hutch): every part swings around a vertical hinge on a kinematic body
const doors = [];
function buildDoor(name, parts) {
  const cfg = (GAME.doors || {})[name]; if (!cfg) { parts.forEach(addPart); return; }
  const pivot = new THREE.Group(); pivot.position.copy(toV([cfg.hinge[0], 0, cfg.hinge[1]])); scene.add(pivot);
  const body = new CANNON.Body({ mass: 0, type: CANNON.Body.KINEMATIC, material: WM, collisionFilterGroup: G.WORLD, collisionFilterMask: G.PLAYER | G.WORLD | G.PROJ | G.RIG | G.SHARD });
  body.position.copy(cv(pivot.position));
  let y0 = 9, y1 = -9, far = 0, farPt = null;
  for (const p of parts) {
    const m = partMesh(p); m.position.sub(pivot.position); pivot.add(m);
    if (p.collider === 'box') body.addShape(new CANNON.Box(new CANNON.Vec3(p.size[0] / 2, p.size[1] / 2, p.size[2] / 2)), cv(m.position), new CANNON.Quaternion(m.quaternion.x, m.quaternion.y, m.quaternion.z, m.quaternion.w));
    if (p.kind === 'box') { y0 = Math.min(y0, m.position.y - p.size[1] / 2); y1 = Math.max(y1, m.position.y + p.size[1] / 2); }
    const d = Math.hypot(m.position.x, m.position.z); if (d > far) { far = d; farPt = new THREE.Vector3(m.position.x, 0, m.position.z).normalize(); }
  }
  world.addBody(body);
  doors.push({ name, pivot, body, ang: 0, target: 0, open: -THREE.MathUtils.degToRad(cfg.open), y0, y1, width: far + 0.03, dir: farPt || new THREE.Vector3(0, 0, -1) });
}
for (const [n, parts] of Object.entries(doorParts)) buildDoor(n, parts);
function doorNear(hands) {   // closest door panel to the robot's hands
  let best = null, bd = 0.16, ghost = false;
  const rel = new THREE.Vector3();
  for (const d of doors) {
    if (hands.y < d.y0 - 0.12 || hands.y > d.y1 + 0.05) continue;
    rel.copy(hands).sub(d.pivot.position).setY(0);
    for (const a of d.ang ? [d.ang, 0] : [0]) {   // an open door can be grabbed where it is, or where it closes to
      const dir = d.dir.clone().applyAxisAngle(UP0, a);
      const t = THREE.MathUtils.clamp(rel.dot(dir), 0, d.width), dist = rel.distanceTo(dir.multiplyScalar(t)) + (a !== d.ang ? 0.03 : 0);
      if (dist < bd) { bd = dist; best = d; ghost = a !== d.ang; }
    }
  }
  return best && { door: best, dist: bd, ghost };
}
function updateDoors(dt) {
  for (const d of doors) {
    const prev = d.ang, step = 2.6 * dt;
    d.ang += THREE.MathUtils.clamp(d.target - d.ang, -step, step);
    d.pivot.rotation.y = d.ang;
    const q = d.pivot.quaternion; d.body.quaternion.set(q.x, q.y, q.z, q.w);
    d.body.angularVelocity.set(0, dt > 0 ? (d.ang - prev) / dt : 0, 0);
    d.body.collisionFilterMask = d.ang !== prev ? G.WORLD | G.PROJ | G.RIG | G.SHARD : G.PLAYER | G.WORLD | G.PROJ | G.RIG | G.SHARD;   // swings through the robot instead of shoving it across the room
    if (d.ang !== prev) for (const o of world.bodies) if (o.sleepState && o.prop && o.position.distanceTo(d.body.position) < d.width + 0.1) o.wakeUp();
  }
}
function placeGlasses() {
  for (const d of dynamics.filter(d => d.breakable)) { scene.remove(d.mesh); world.removeBody(d.body); d.dead = true; }
  for (let i = dynamics.length - 1; i >= 0; i--) if (dynamics[i].breakable) dynamics.splice(i, 1);
  glassDefs.forEach(addPart);
}
placeGlasses();

// lights
// per-pack look (packs may set "look" in layout.json; room1 uses the defaults):
//   look = { exposure, hemi: {sky:[r,g,b], ground:[r,g,b], intensity}, sun: null | {pos:[x,y,z], target:[x,y,z], color:[r,g,b], intensity}  (pack coords),
//            spots: [light indices that become shadow-casting spotlights] (default [1, 4]), envIntensity, background:[r,g,b] }
// each pack light may also carry  dir:[x,y,z] (spot aim, pack coords), angle (rad), penumbra, spot:true
const LOOK = lay.look || {};
if (LOOK.exposure) renderer.toneMappingExposure = LOOK.exposure;
if (LOOK.envIntensity != null) scene.environmentIntensity = LOOK.envIntensity;
if (LOOK.background) scene.background = new THREE.Color().setRGB(...LOOK.background, THREE.SRGBColorSpace);
const hemi = new THREE.HemisphereLight(0xfff1df, 0x5a3c26, 0.9); scene.add(hemi);
if (LOOK.hemi) { if (LOOK.hemi.sky) hemi.color.setRGB(...LOOK.hemi.sky, THREE.SRGBColorSpace); if (LOOK.hemi.ground) hemi.groundColor.setRGB(...LOOK.hemi.ground, THREE.SRGBColorSpace); if (LOOK.hemi.intensity != null) hemi.intensity = LOOK.hemi.intensity; }
const spots = [], lamps = [], SPOT_IDX = LOOK.spots || [1, 4];
lay.lights.forEach((l, i) => {
  const col = new THREE.Color().setRGB(...l.color, THREE.SRGBColorSpace);
  if (SPOT_IDX.includes(i) || l.spot) {   // recessed cans / track heads become real spotlights that throw soft shadows
    const sp = new THREE.SpotLight(col, l.intensity * 5, l.range * 1.6, l.angle || 1.1, l.penumbra ?? 0.7, 1.2);
    sp.position.copy(toV(l.pos)); if (l.dir) sp.target.position.copy(sp.position).add(toV(l.dir)); else sp.target.position.copy(sp.position).setY(0); scene.add(sp, sp.target);
    sp.shadow.mapSize.set(1024, 1024); sp.shadow.camera.near = 0.05; sp.shadow.bias = -0.0005; sp.shadow.normalBias = 0.02; sp.shadow.radius = 5;
    spots.push(sp);
  } else {
    const pl = new THREE.PointLight(col, l.intensity * 2.2, l.range * 1.4, 1.2);
    pl.position.copy(toV(l.pos)); scene.add(pl); lamps.push(pl);
  }
});
const sun = new THREE.DirectionalLight(0xffe7cc, 1.2);
sun.position.set(1.0, 6, -7.5); sun.target.position.set(3, 0, -3.8);
if (LOOK.sun === null) sun.intensity = 0;
else if (LOOK.sun) { const S_ = LOOK.sun; if (S_.pos) sun.position.copy(toV(S_.pos)); if (S_.target) sun.target.position.copy(toV(S_.target)); if (S_.color) sun.color.setRGB(...S_.color, THREE.SRGBColorSpace); if (S_.intensity != null) sun.intensity = S_.intensity; }
sun.castShadow = LOOK.sun !== null; sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -0.0008; sun.shadow.normalBias = 0.03; sun.shadow.radius = 4;
Object.assign(sun.shadow.camera, { left: -5.5, right: 5.5, top: 5.5, bottom: -5.5, near: 0.5, far: 16 });
scene.add(sun, sun.target);
TM.lights = { hemi, sun, spots, lamps };   // modes may dim these (hide and seek); they restore what they change
function applyQuality(q) {
  quality = q; try { localStorage.setItem('tinyme-quality', q); } catch {}
  const hi = q === 'high';
  for (const s of spots) s.castShadow = hi;
  sun.shadow.mapSize.set(hi ? 2048 : 1024, hi ? 2048 : 1024); if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
  for (const g of glassMats) {   // real refraction on High, plain see-through on Low
    g.mat.transmission = hi ? 1 : 0; g.mat.transparent = !hi; g.mat.opacity = hi ? 1 : g.opacity; g.mat.depthWrite = hi; g.mat.needsUpdate = true;
  }
  const hb_ = LOOK.hemi && LOOK.hemi.intensity != null ? LOOK.hemi.intensity : 0.9; hemi.intensity = hi && scene.environment ? hb_ * 0.61 : hb_;
  if (hi) buildComposer();
  resize();
  const b = document.getElementById ? document.getElementById('gfx') : null; if (b) b.textContent = 'Graphics: ' + (hi ? 'High' : 'Low');
}
applyQuality(quality);

// ---------------- shards ----------------
const shardGeo = new THREE.BoxGeometry(1, 1, 1), shards = [];
function shatter(d) {
  scene.remove(d.mesh); world.removeBody(d.body);
  const i = dynamics.indexOf(d); if (i >= 0) dynamics.splice(i, 1);
  const c = d.body.position, v = d.body.velocity;
  for (let k = 0; k < 14; k++) {
    const sx = 0.008 + Math.random() * 0.02, sz = 0.008 + Math.random() * 0.02;
    const m = new THREE.Mesh(shardGeo, (mats.WineGlass || Object.values(mats).find(x => x && x.mat && x.mat.transparent) || { mat: new THREE.MeshStandardMaterial({ color: 0xdfefff, transparent: true, opacity: 0.5 }) }).mat); m.scale.set(sx, 0.002, sz); scene.add(m);
    const b = new CANNON.Body({ mass: 0.004, shape: new CANNON.Box(new CANNON.Vec3(sx/2, 0.002, sz/2)), collisionFilterGroup: G.SHARD, collisionFilterMask: G.WORLD, material: WM });
    b.position.set(c.x + rand(-.03, .03), c.y + rand(0, .12), c.z + rand(-.03, .03));
    b.quaternion.setFromEuler(rand(0, 6), rand(0, 6), rand(0, 6));
    b.velocity.set(v.x*0.4 + rand(-.8, .8), rand(0, 1.2), v.z*0.4 + rand(-.8, .8));
    world.addBody(b); shards.push({ m, b, life: 12 + Math.random() * 3 });
  }
  // a crash is loud and the glass splashes nearby ants
  game.noise += 18;
  for (const a of ants) if (a.alive && a.pos.distanceTo(new THREE.Vector3(c.x, c.y, c.z)) < 0.14) hurt(a, 2.5);
  toast('Crash!', 900);
}

// ---------------- player + bean robot ----------------
const R = 0.035, HALF = 0.075, EYE = 0.13, UP0 = new THREE.Vector3(0, 1, 0);
const player = new CANNON.Body({ mass: 0.6, material: playerMat, fixedRotation: true, allowSleep: false,
  collisionFilterGroup: G.PLAYER, collisionFilterMask: G.WORLD | G.RIG | G.LEAF | G.INVIS });
player.addShape(new CANNON.Sphere(R), new CANNON.Vec3(0, -HALF + R, 0));
player.addShape(new CANNON.Sphere(R), new CANNON.Vec3(0, HALF - R, 0));
player.updateMassProperties(); world.addBody(player);
let heavyHintT = 0;
// items that hit you hard enough hurt: damage grows with impact speed and the item's weight (thrown, knocked off a shelf, falling)
function propHitDmg(d, speed) {
  const m = d.body.mass || 0.05;
  return Math.min(35, Math.max(0, speed - 1.6) * 10 * THREE.MathUtils.clamp(m / 0.05, 0.4, 3));
}
TM.propHitDmg = propHitDmg;
player.addEventListener('collide', e => {
  // a thrown item only hurts if another player threw it and it hits you before touching anything else
  const d = e.body && e.body.prop;
  if (d && d.live && d.thrownBy && d.thrownBy !== 'me') {
    const v = e.body.velocity, rel = Math.hypot(v.x - player.velocity.x, v.y - player.velocity.y, v.z - player.velocity.z), dmg = propHitDmg(d, rel);
    d.live = false; if (dmg >= 1) TM.emit('itemHit', d.thrownBy, 'me', dmg, d);
  }
  const r = e.body && e.body.rig; if (!r) return;
  r.touch.set('me', simTime);
  if (r.pushers < r.need && simTime > heavyHintT && Math.hypot(player.velocity.x, player.velocity.z) > 0.2 && e.contact.ni && Math.abs(e.contact.ni.y) < 0.5) {
    heavyHintT = simTime + 6; toast(`Too heavy: takes ${r.need} of you pushing together`, 1600);
  }
});
TM.makeRemoteBody = (id) => {
  const b = new CANNON.Body({ mass: 0, type: CANNON.Body.KINEMATIC, material: playerMat, collisionFilterGroup: G.PLAYER, collisionFilterMask: G.WORLD | G.RIG });
  b.addShape(new CANNON.Sphere(R), new CANNON.Vec3(0, -HALF + R, 0)); b.addShape(new CANNON.Sphere(R), new CANNON.Vec3(0, HALF - R, 0));
  b.remoteId = id; world.addBody(b);
  b.addEventListener('collide', e => {
    const r = e.body && e.body.rig; if (r) r.touch.set(id, simTime);
    const d = e.body && e.body.prop;   // a live throw hitting another player's robot (the host decides the damage)
    if (d && d.live && d.thrownBy && d.thrownBy !== id) { const v = e.body.velocity, dmg = propHitDmg(d, Math.hypot(v.x, v.y, v.z)); d.live = false; if (dmg >= 1) TM.emit('itemHit', d.thrownBy, id, dmg, d); }
  });
  return b;
};
const JUMP = 0.2, DOUBLE = 0.7, G_UP = 6.0, G_DOWN = 4.9, FALL_MAX = 2.25, ACC_GROUND = 7, ACC_AIR = 5;   // Dec 4: fall at 75% (jump height unchanged)
let yaw = 0, pitch = -0.25, airJumps = 1, zip = null, climb = null;
// Heavy furniture: a rig only slides when enough robots are pushing it at once (each robot = one entry in rig.touch).
world.addEventListener('preStep', () => {
  for (const r of rigs) {
    let n = 0; for (const t of r.touch.values()) if (simTime - t < 0.12) n++;
    r.pushers = n;
    // one-robot rigs (need 1) are never locked; they just have floor drag
    if (n < r.need && r.need > 1 && r.body.position.y < 1.5) { r.body.velocity.x = 0; r.body.velocity.z = 0; r.body.angularVelocity.y = 0; }
    else { const k = Math.exp(-4 / 120); r.body.velocity.x *= k; r.body.velocity.z *= k; r.body.angularVelocity.y *= k; }   // floor drag (contact friction is off for rigs)
  }
});
world.addEventListener('preStep', () => {
  if (zip || climb) return;
  const g = player.velocity.y > 0 ? G_UP : G_DOWN;
  player.force.y += player.mass * (9.81 - g);
  if (player.velocity.y < -FALL_MAX) player.velocity.y = -FALL_MAX;
});
// ---------------- weapon models: little toy-scale props built in the "gun frame" ----------------
// Grip at the origin, barrel toward -z, +y up; helpers take millimetres (f = distance forward). Third person hangs each model
// off the right hand through an attach group; first person hangs a fresh copy off the camera. userData.sightY (mm) is the
// height of the sight line above the grip, so aiming down sights can line it up with the crosshair.
const WMAT = (() => {
  const s = (c, r = 0.5, m = 0, o = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: r, metalness: m, side: THREE.DoubleSide, ...o });
  return { steel: s(0xe2e8ec, 0.28, 0.5), dark: s(0x3b4248, 0.4, 0.35), poly: s(0x2c3136, 0.62, 0.05), wood: s(0x9a6236, 0.5), woodL: s(0xc98f58, 0.48),
    brass: s(0xe0b04c, 0.32, 0.55), orange: s(0xf08a3a, 0.45), red: s(0xd2362a, 0.35, 0.25), white: s(0xf4f1ea, 0.6), yellow: s(0xf2c230, 0.42),
    pink: s(0xff6f8e, 0.55), green: s(0x4d6138, 0.6), leather: s(0x4a2f1c, 0.7), blue: s(0x3a68c8, 0.5), pick: s(0xead6a8, 0.62),
    glass: s(0x8fd0ff, 0.05, 0.2, { emissive: 0x2a6aa0, emissiveIntensity: 0.9 }), dot: s(0xff3030, 0.3, 0, { emissive: 0xff2020, emissiveIntensity: 4 }), black: s(0x1c1a18, 0.6) };
})();
const wLathe = (prof, seg = 14) => new THREE.LatheGeometry(prof.map(([r, f]) => new THREE.Vector2(r / 1000, f / 1000)), seg).rotateX(-Math.PI / 2);
const wPoly = pts => new THREE.Shape(pts.map(([f, y]) => new THREE.Vector2(f / 1000, y / 1000)));
function wRect(f0, y0, l, h, r) {   // rounded rectangle side profile, f0..f0+l, centered on y0
  const s = new THREE.Shape(), k = 0.001, a = f0 * k, b = (y0 - h / 2) * k, L = l * k, H = h * k, R = Math.min(r, l / 2, h / 2) * k;
  s.moveTo(a + R, b); s.lineTo(a + L - R, b); s.quadraticCurveTo(a + L, b, a + L, b + R); s.lineTo(a + L, b + H - R); s.quadraticCurveTo(a + L, b + H, a + L - R, b + H);
  s.lineTo(a + R, b + H); s.quadraticCurveTo(a, b + H, a, b + H - R); s.lineTo(a, b + R); s.quadraticCurveTo(a, b, a + R, b); return s;
}
function wExt(shape, thick, bev = 0.5) {   // a side silhouette with soft edges, thick mm across x
  const g = new THREE.ExtrudeGeometry(shape, { depth: thick / 1000, bevelEnabled: bev > 0, bevelThickness: bev / 1000, bevelSize: bev / 1000, bevelSegments: 2, curveSegments: 6 });
  g.translate(0, 0, -thick / 2000); g.rotateY(Math.PI / 2); return g;
}
const wRing = (r, t, s = 16) => new THREE.TorusGeometry(r / 1000, t / 1000, 6, s);
function wPut(g, geo, mat, x = 0, y = 0, f = 0) { const m = new THREE.Mesh(geo, mat); m.position.set(x / 1000, y / 1000, -f / 1000); m.castShadow = true; g.add(m); return m; }
function wLink(m, a, b) { const d = b.clone().sub(a), l = d.length() || 1e-6; m.position.copy(a).addScaledVector(d, 0.5); m.quaternion.setFromUnitVectors(UP0, d.divideScalar(l)); m.scale.set(1, l, 1); }
const WMODEL = {
  rifle() {   // Assault: pea AR with a red-dot sight, orange handguard, curved mag
    const g = new THREE.Group(), M = WMAT;
    wPut(g, wExt(wRect(-12, 6, 34, 11, 3), 8), M.poly);
    wPut(g, wExt(wRect(-10, 12.4, 30, 2.4, 0.8), 5), M.dark);
    wPut(g, wLathe([[0, 20], [4.4, 20], [4.4, 40], [3.4, 42.5], [0, 42.5]]), M.orange, 0, 6);
    for (const f of [24, 29, 34, 39]) wPut(g, wRing(4.5, 0.6), M.dark, 0, 6, f);
    wPut(g, wLathe([[0, 40], [1.6, 40], [1.6, 54], [2.5, 54], [2.5, 59], [0, 59]]), M.dark, 0, 6);
    wPut(g, wExt(wPoly([[-12, 10], [-35, 8.5], [-36, -4], [-30, -5], [-12, 1]]), 6), M.poly);
    wPut(g, wExt(wRect(-38, 2, 3, 13, 1.2), 6.6), M.orange);
    wPut(g, wExt(wPoly([[-3, 1], [4, 1], [2, -12], [-5, -12], [-6, -9]]), 6.4), M.poly);
    wPut(g, wExt(wPoly([[8, 1], [15, 1], [18, -7], [17, -16], [10, -16], [10, -7]]), 5.6), M.dark);
    wPut(g, wExt(wRect(-1, 14.6, 10, 3, 1), 4.5), M.dark);
    wPut(g, wLathe([[2.5, -1], [3.4, -1], [3.4, 8], [2.5, 8], [2.5, -1]], 18), M.dark, 0, 19);
    wPut(g, new THREE.SphereGeometry(0.00055, 8, 6), M.dot, 0, 19, 7);
    g.userData.sightY = 19; return g;
  },
  musket() {   // Scout: light pea musket, wood stock, brass bands, iron sights
    const g = new THREE.Group(), M = WMAT;
    wPut(g, wExt(wPoly([[-34, -7], [-34, 6], [-14, 7], [-6, 8.5], [44, 8.5], [46, 5.5], [40, 3.5], [0, 3.5], [-5, 0], [-13, -2]]), 6.5), M.wood);
    wPut(g, wLathe([[0, -6], [2, -6], [1.8, 58], [2.3, 58], [2.3, 60], [0, 60]]), M.dark, 0, 10);
    for (const f of [18, 38]) wPut(g, wRing(2.7, 0.7), M.brass, 0, 9, f);
    wPut(g, wRing(2.3, 0.8), M.red, 0, 10, 29);
    wPut(g, wExt(wPoly([[-7, 9], [-3, 9], [-5, 15], [-9, 14.5]]), 2), M.dark, 3);
    wPut(g, wExt(wPoly([[-1, 3.5], [7, 3.5], [6, -1], [3, -2.5], [0, -1]]), 1.2, 0.3), M.brass);
    wPut(g, wExt(wRect(54.5, 13.4, 1.6, 3.4, 0.5), 1.1, 0.2), M.brass);
    for (const x of [-1.7, 1.7]) wPut(g, wExt(wRect(-3, 13.4, 2, 3.4, 0.5), 1.2, 0.2), M.dark, x);
    g.userData.sightY = 14; return g;
  },
  stapler() {   // Engineer: yellow staple gun with a battery pack
    const g = new THREE.Group(), M = WMAT;
    wPut(g, wExt(wPoly([[-22, 0], [-22, 10], [-18, 14], [34, 14], [36, 10], [36, 2], [6, 2], [4, -12], [-4, -13], [-6, -2], [-14, 0]]), 9, 1), M.yellow);
    wPut(g, wExt(wRect(20, 7.5, 17, 11, 2), 10), M.poly);
    wPut(g, wLathe([[0, 36], [2.6, 36], [2, 44], [0, 44]]), M.steel, 0, 6);
    wPut(g, wExt(wRect(-10, 3, 40, 2.4, 1), 5), M.steel);
    wPut(g, wExt(wRect(-32, 7, 10, 12, 2), 10.5), M.orange);
    for (const y of [4, 10]) wPut(g, wLathe([[0, -34], [1, -34], [1, -32], [0, -32]], 8), M.steel, 0, y);
    wPut(g, wExt(wPoly([[1, 2], [5, 2], [4, -6], [2, -6]]), 3), M.poly);
    wPut(g, wExt(wRect(31, 15.5, 1.6, 3, 0.5), 1.2, 0.2), M.dark);
    for (const x of [-1.8, 1.8]) wPut(g, wExt(wRect(-17, 15.5, 2, 3, 0.5), 1.2, 0.2), M.dark, x);
    g.userData.sightY = 16; return g;
  },
  sniper() {   // Sniper: long rubber-band rifle with a big obvious scope
    const g = new THREE.Group(), M = WMAT;
    wPut(g, wExt(wPoly([[-42, -6], [-42, 7], [-16, 8], [30, 8], [32, 4.5], [0, 2.5], [-6, -3], [-14, -1], [-30, -4]]), 6), M.green);
    wPut(g, wExt(wRect(-43, 0.5, 2.5, 13, 1), 6.6), M.black);
    wPut(g, wLathe([[0, -4], [1.9, -4], [1.7, 78], [2.6, 78], [2.6, 82], [0, 82]]), M.dark, 0, 10);
    for (const x of [-1.3, 1.3]) wPut(g, wLathe([[0, -6], [0.55, -6], [0.55, 80], [0, 80]], 6), M.pink, x, 12.6);
    wPut(g, wExt(wRect(78, 13.6, 4, 3, 1), 4), M.brass); wPut(g, wLathe([[0, -8], [1.3, -8], [1.3, -5], [0, -5]], 8), M.brass, 0, 12.6);
    wPut(g, wLathe([[4.6, -14], [5.6, -14], [5.6, -8], [4.2, -4], [4.2, 14], [6.2, 18], [6.2, 25], [5.3, 25], [5.3, 18.5], [3.4, 14.5], [3.4, -3.5], [4.6, -8], [4.6, -14]], 20), M.dark, 0, 22);
    wPut(g, new THREE.CircleGeometry(0.0047, 18), M.glass, 0, 22, 13.6);
    wPut(g, new THREE.CircleGeometry(0.0052, 18), M.glass, 0, 22, -24.6);
    wPut(g, new THREE.CylinderGeometry(0.0017, 0.0017, 0.003, 10), M.brass, 0, 27.4, 5);
    wPut(g, new THREE.CylinderGeometry(0.0017, 0.0017, 0.003, 10), M.brass, 5.4, 22, 5).rotation.z = Math.PI / 2;
    for (const f of [-1, 11]) { wPut(g, wRing(4.5, 0.9), M.steel, 0, 22, f); wPut(g, wExt(wRect(f - 1.5, 15.5, 3, 6, 0.6), 3), M.steel); }
    for (const x of [-2, 2]) wPut(g, new THREE.CylinderGeometry(0.0006, 0.0006, 0.02, 5), M.steel, x, 6, 62).rotation.x = Math.PI / 2;
    g.userData.sightY = 22; return g;
  },
  shotgun() {   // Heavy: side-by-side double pea shotgun, shells on the stock
    const g = new THREE.Group(), M = WMAT;
    for (const x of [-2.6, 2.6]) { wPut(g, wLathe([[0, -4], [2.5, -4], [2.5, 50], [1.6, 50], [1.6, 47], [0, 47]]), M.dark, x, 8); wPut(g, wRing(2.6, 0.6), M.steel, x, 8, 49); }
    wPut(g, wExt(wRect(-4, 10.8, 54, 1.2, 0.5), 1.6), M.steel);
    wPut(g, wExt(wRect(-13, 6, 13, 12, 3), 9.5), M.steel);
    wPut(g, wExt(wRect(6, 3.6, 24, 6, 2.5), 9.5), M.wood);
    wPut(g, wExt(wPoly([[-12, 10], [-40, 7], [-41, -6], [-34, -7], [-12, 0]]), 7.5), M.wood);
    wPut(g, wExt(wRect(-43, 0.5, 2.5, 14, 1), 8), M.red);
    wPut(g, wExt(wPoly([[-1, 0], [6, 0], [5, -3], [2, -4], [0, -3]]), 1.2, 0.3), M.brass);
    for (let i = 0; i < 4; i++) { const f = -22 - i * 3.4; wPut(g, new THREE.CylinderGeometry(0.0014, 0.0014, 0.0065, 8), M.red, 4.6, 3, f); wPut(g, new THREE.CylinderGeometry(0.00145, 0.00145, 0.0016, 8), M.brass, 4.6, -0.6, f); }
    wPut(g, new THREE.SphereGeometry(0.0009, 8, 6), M.brass, 0, 12, 48);
    g.userData.sightY = 12.5; return g;
  },
  bow() {   // Medic: recurve toothpick bow with a red-and-white grip; setDraw(k) pulls the string and shows a nocked arrow
    const g = new THREE.Group(), M = WMAT, V = (x, y, z) => new THREE.Vector3(x / 1000, y / 1000, z / 1000);
    const curve = new THREE.CatmullRomCurve3([V(0, -37, 12), V(0, -31, 5), V(0, -16, 1), V(0, 0, 0), V(0, 16, 1), V(0, 31, 5), V(0, 37, 12)]);
    wPut(g, new THREE.TubeGeometry(curve, 36, 0.0015, 6), M.woodL);
    for (const y of [-37, 37]) wPut(g, new THREE.SphereGeometry(0.0017, 8, 6), M.brass, 0, y, -12);
    wPut(g, new THREE.CylinderGeometry(0.0023, 0.0023, 0.013, 10), M.red);
    wPut(g, new THREE.CylinderGeometry(0.00245, 0.00245, 0.0035, 10), M.white);
    const sGeo = new THREE.CylinderGeometry(0.00035, 0.00035, 1, 4), s1 = wPut(g, sGeo, M.white), s2 = wPut(g, sGeo, M.white);
    const arrow = new THREE.Group(); g.add(arrow); arrow.visible = false;
    wPut(arrow, wLathe([[0, 0], [0.7, 0], [0.7, 46], [1.5, 46], [0, 53]], 6), M.pick);
    for (const r of [0, Math.PI / 2]) { const fl = wPut(arrow, new THREE.PlaneGeometry(0.0022, 0.008), M.red, 0, 0, 5); fl.rotation.set(-Math.PI / 2, 0, r); }
    const tipA = V(0, -37, 12), tipB = V(0, 37, 12), nock = new THREE.Vector3();
    g.userData.setDraw = k => { nock.set(0, 0, (12 + 20 * k) / 1000); wLink(s1, tipA, nock); wLink(s2, nock, tipB); arrow.visible = k > 0.02; arrow.position.z = nock.z; };
    g.userData.setDraw(0); g.userData.sightY = 2; return g;
  },
  sword() {   // Melee: greatsword with a fuller, brass crossguard and a red gem
    const g = new THREE.Group(), M = WMAT;
    wPut(g, wExt(wPoly([[14, -4.4], [112, -4.4], [133, 0], [112, 4.4], [14, 4.4]]), 1.6, 0.6), M.steel);
    wPut(g, wExt(wRect(18, 0, 82, 1.4, 0.7), 2.6, 0), M.dark);
    wPut(g, wExt(wRect(10, 0, 4.5, 28, 1.6), 5.5), M.brass);
    for (const x of [-3.2, 3.2]) wPut(g, new THREE.SphereGeometry(0.0015, 8, 6), M.red, x, 0, 12.2);
    wPut(g, wLathe([[0, -12], [2.3, -12], [2.3, 10], [0, 10]], 10), M.leather);
    for (const f of [-7, -2, 3, 8]) wPut(g, wRing(2.4, 0.45, 10), M.brass, 0, 0, f);
    wPut(g, new THREE.SphereGeometry(0.0034, 12, 8), M.brass, 0, 0, -15);
    for (const c of g.children) { c.position.set(-c.position.y, c.position.x, c.position.z); c.rotation.z += Math.PI / 2; }   // flat of the blade sideways
    g.userData.sightY = 0; return g;
  },
  pick() {   // everyone's sidearm: a toothpick sword with a button guard and a thread-wrapped grip
    const g = new THREE.Group(), M = WMAT;
    wPut(g, wLathe([[0, 4], [1.05, 4], [0.95, 30], [0.5, 44], [0, 48]], 8), M.pick);
    const b = wPut(g, new THREE.CylinderGeometry(0.0043, 0.0043, 0.0014, 16), M.red, 0, 0, 4); b.rotation.x = Math.PI / 2;
    for (const y of [-1.3, 1.3]) wPut(g, new THREE.SphereGeometry(0.0006, 6, 4), M.black, 0, y, 3.2);
    wPut(g, wLathe([[0, -9], [1.5, -9], [1.5, 3], [0, 3]], 8), M.blue);
    for (const f of [-6, -1]) wPut(g, wRing(1.55, 0.35, 8), M.white, 0, 0, f);
    wPut(g, new THREE.SphereGeometry(0.0019, 8, 6), M.red, 0, 0, -10);
    g.userData.sightY = 0; return g;
  },
  turret() {   // Engineer's spool turret: a thread spool base, a swivel head, a pen barrel
    const g = new THREE.Group(), M = WMAT, head = new THREE.Group();
    const spool = new THREE.LatheGeometry([[0, 0], [9, 0], [9, 2.6], [6, 2.6], [6, 14], [9, 14], [9, 16.6], [0, 16.6]].map(([r, y]) => new THREE.Vector2(r / 1000, y / 1000)), 18);
    wPut(g, spool, M.woodL); const th = wPut(g, new THREE.CylinderGeometry(0.0068, 0.0068, 0.0112, 18), M.blue); th.position.y = 0.0083;
    head.position.y = 0.0175; g.add(head);
    wPut(head, new THREE.CylinderGeometry(0.0045, 0.005, 0.004, 14), M.dark).position.y = 0.002;
    wPut(head, wLathe([[0, -8], [2.7, -8], [2.7, 16], [1.2, 22], [0, 23]], 10), M.white, 0, 6);
    wPut(head, wRing(2.8, 0.6, 10), M.blue, 0, 6, 10);
    wPut(head, new THREE.SphereGeometry(0.0011, 6, 4), M.dot, 0, 9.3, -4);
    g.userData.head = head; return g;
  },
};

// ---------------- the player character: a wooden artist's mannequin, 15 cm tall (Egan's pick, Dec 4) ----------------
// Smooth light wood, ball joints at the neck, shoulders, elbows, hips and knees, an egg head with no face, mitten hands with a thumb.
// Contract: { bot, botBody, botTip, botFeet, botArms, shell, hipSword, dress(kit) }. Arms are shoulder pivots (hand ~5.4 cm down),
// feet are whole-leg groups stepped via position.z. `shell` is the scarf material = the player color, so players stay easy to tell
// apart. dress(kit) puts on a role's outfit (kit ids from WEAPONS: 'assault', 'scout', ...; null = bare wood, e.g. decoys).
const woodGrain = (() => {
  const c = document.createElement('canvas'); c.width = 64; c.height = 256; const x = c.getContext('2d');
  x.fillStyle = '#ddb27c'; x.fillRect(0, 0, 64, 256);
  for (let i = 0; i < 34; i++) {
    x.strokeStyle = `rgba(${140 + Math.random() * 30 | 0},${88 + Math.random() * 25 | 0},50,${0.1 + Math.random() * 0.16})`; x.lineWidth = 1 + Math.random() * 2.5;
    x.beginPath(); let px = Math.random() * 64; x.moveTo(px, 0); for (let y = 16; y <= 256; y += 16) { px += (Math.random() - 0.5) * 4; x.lineTo(px, y); } x.stroke();
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; return t;
})();
const BOT_MAT = (() => {
  const s = (c, r = 0.6, m = 0, o = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: r, metalness: m, ...o });
  return { wood: s(0xffffff, 0.5, 0, { map: woodGrain }), joint: s(0xc48c58, 0.42), olive: s(0x5f6d3a, 0.75), oliveD: s(0x414b28, 0.8), red: s(0xd8452e, 0.6),
    redM: s(0xd2362a, 0.3, 0.6), white: s(0xf4f1ea, 0.7), yellow: s(0xf2c230, 0.45), brown: s(0x7a4a26, 0.7), leather: s(0x4e3220, 0.75), dark: s(0x2a2826, 0.6),
    steel: s(0xc4ccd2, 0.32, 0.45), gun: s(0x76828b, 0.4, 0.35), beanie: s(0x3c5a2e, 0.95), maroon: s(0x7a2030, 0.8, 0, { side: THREE.DoubleSide }),
    paper: s(0xf7f3e8, 0.85, 0, { side: THREE.DoubleSide }), glass: s(0x9ad8ff, 0.1, 0.2, { emissive: 0x2a6aa0, emissiveIntensity: 0.6 }),
    leaves: [0x4f7a32, 0x6a8f3a, 0x3d6128, 0x7a8a3a].map(c => s(c, 0.8, 0, { side: THREE.DoubleSide })) };
})();
const halfS = (r, k = 0.5, w = 20) => new THREE.SphereGeometry(r, w, 10, 0, Math.PI * 2, 0, Math.PI * k);
const leafGeo2 = (() => { const s = new THREE.Shape(); s.moveTo(0, 0); s.quadraticCurveTo(0.004, 0.006, 0, 0.014); s.quadraticCurveTo(-0.004, 0.006, 0, 0); return new THREE.ShapeGeometry(s, 4); })();
// role outfits: put(geo, mat, x, y, z, sx, sy, sz, parent) where parent is 'body' (default), 'armL', 'armR'
const OUTFITS = {
  assault(put, M) {
    put(halfS(0.0176), M.olive, 0, 0.1365, -0.0005, 0.98, 0.95, 1.06);
    put(new THREE.TorusGeometry(0.0172, 0.0012, 6, 24), M.oliveD, 0, 0.1366, -0.0005, 0.98, 1.06, 1).rotation.x = Math.PI / 2;
    put(new THREE.CapsuleGeometry(0.0172, 0.006, 6, 16), M.oliveD, 0, 0.092, 0, 1.28, 1, 0.94);
    for (const x of [-0.0085, 0, 0.0085]) put(new THREE.CapsuleGeometry(0.0026, 0.003, 4, 8), M.olive, x, 0.087, -0.0168, 1.1, 1, 0.75);
    put(new THREE.CylinderGeometry(0.0054, 0.0054, 0.0055, 12), M.olive, 0, -0.012, 0, 1, 1, 1, 'armL');
  },
  scout(put, M) {
    put(halfS(0.0166), M.red, 0, 0.1385, 0, 1, 0.92, 1.02);
    put(new THREE.CylinderGeometry(0.0105, 0.0105, 0.0012, 18), M.red, 0, 0.1388, -0.0145, 1, 1, 0.85);
    put(new THREE.SphereGeometry(0.0022, 8, 6), M.white, 0, 0.1545, 0);
    put(new THREE.CapsuleGeometry(0.0085, 0.01, 4, 12), M.brown, 0, 0.091, 0.0175, 1.35, 1, 0.72);
    put(new THREE.CapsuleGeometry(0.0042, 0.004, 4, 8), M.leather, 0, 0.098, 0.0235, 1.9, 0.7, 0.6);
    for (const s of [-1, 1]) { const w = put(new THREE.ShapeGeometry(wPoly([[0, 0], [34, 7], [5, -11]])), M.paper, s * 0.006, 0.101, 0.022); w.rotation.set(0.25, s > 0 ? Math.PI : 0, s * 0.35); w.scale.x = s * -1; }
  },
  medic(put, M) {
    put(new THREE.TorusGeometry(0.0146, 0.0022, 8, 24), M.white, 0, 0.1405, 0, 0.94, 1.02, 1).rotation.x = Math.PI / 2;
    put(new THREE.BoxGeometry(0.006, 0.0018, 0.001), M.red, 0, 0.1405, -0.0164); put(new THREE.BoxGeometry(0.0018, 0.006, 0.001), M.red, 0, 0.1405, -0.0164);
    put(new THREE.CapsuleGeometry(0.005, 0.006, 4, 10), M.white, 0.0215, 0.066, -0.002, 0.7, 1, 1.25);
    put(new THREE.BoxGeometry(0.001, 0.005, 0.0015), M.red, 0.0252, 0.066, -0.002); put(new THREE.BoxGeometry(0.001, 0.0015, 0.005), M.red, 0.0252, 0.066, -0.002);
    put(new THREE.BoxGeometry(0.0022, 0.05, 0.0012), M.white, 0.003, 0.09, -0.0158).rotation.z = 0.62;
    put(new THREE.BoxGeometry(0.0022, 0.05, 0.0012), M.white, 0.003, 0.09, 0.0158).rotation.z = 0.62;
    put(new THREE.CylinderGeometry(0.0053, 0.0053, 0.006, 12), M.white, 0, -0.012, 0, 1, 1, 1, 'armL');
    put(new THREE.BoxGeometry(0.0035, 0.0012, 0.001), M.red, 0, -0.012, -0.0055, 1, 1, 1, 'armL'); put(new THREE.BoxGeometry(0.0012, 0.0035, 0.001), M.red, 0, -0.012, -0.0055, 1, 1, 1, 'armL');
  },
  engineer(put, M) {
    put(halfS(0.0176), M.yellow, 0, 0.138, 0, 1, 0.95, 1.04);
    put(new THREE.CylinderGeometry(0.0215, 0.0215, 0.0013, 24), M.yellow, 0, 0.1385, -0.002, 1, 1, 1.05);
    put(new THREE.BoxGeometry(0.0034, 0.0025, 0.03), M.yellow, 0, 0.1545, 0);
    for (const x of [-0.0058, 0.0058]) { const l = put(new THREE.CylinderGeometry(0.0034, 0.0034, 0.0026, 12), M.dark, x, 0.1445, -0.0155); l.rotation.x = Math.PI / 2 - 0.4; put(new THREE.CircleGeometry(0.0027, 12), M.glass, x, 0.1440, -0.017).rotation.x = -0.4; }
    put(new THREE.TorusGeometry(0.0175, 0.0028, 6, 24), M.brown, 0, 0.065, 0, 1.12, 0.86, 1).rotation.x = Math.PI / 2;
    put(new THREE.BoxGeometry(0.0055, 0.0075, 0.004), M.leather, -0.0175, 0.061, -0.006);
    put(new THREE.BoxGeometry(0.0012, 0.014, 0.0012), M.steel, 0.0195, 0.061, -0.004).rotation.z = 0.2;
    put(new THREE.BoxGeometry(0.0055, 0.0055, 0.004), M.yellow, 0.0165, 0.092, -0.0145);
  },
  sniper(put, M) {
    put(halfS(0.0168, 0.56), M.beanie, 0, 0.1365, 0, 1, 1.12, 1.02);
    put(new THREE.TorusGeometry(0.0163, 0.0026, 6, 24), M.beanie, 0, 0.1385, 0, 1, 1.05, 1).rotation.x = Math.PI / 2;
    put(new THREE.SphereGeometry(0.0046, 10, 8), M.beanie, 0, 0.158, 0);
    let n = 0;
    for (const [x, y, z, rx, rz] of [[-0.018, 0.108, 0.002, -0.6, 0.9], [0.018, 0.108, 0.002, -0.6, -0.9], [-0.012, 0.11, 0.012, -1.2, 0.5], [0.012, 0.11, 0.012, -1.2, -0.5],
      [0, 0.106, 0.016, -1.4, 0], [-0.008, 0.094, 0.0175, -2.6, 0.3], [0.008, 0.094, 0.0175, -2.6, -0.3], [0, 0.084, 0.0175, -2.9, 0], [-0.019, 0.1, -0.006, 0.4, 1.3],
      [0.019, 0.1, -0.006, 0.4, -1.3], [-0.006, 0.112, -0.012, 0.9, 0.6], [0.006, 0.112, -0.012, 0.9, -0.6]])
      put(leafGeo2, M.leaves[n++ % 4], x, y, z).rotation.set(rx, 0, rz);
    for (const p of ['armL', 'armR']) { put(leafGeo2, M.leaves[1], 0, -0.008, 0.004, 1, 1, 1, p).rotation.set(-2.8, 0, 0.3); put(leafGeo2, M.leaves[2], 0, -0.012, -0.004, 1, 1, 1, p).rotation.set(2.8, 0, -0.3); }
  },
  heavy(put, M) {
    put(halfS(0.0192, 0.54), M.gun, 0, 0.1355, 0, 1.04, 1, 1.1);
    put(new THREE.BoxGeometry(0.004, 0.004, 0.036), M.red, 0, 0.1545, 0);
    put(new THREE.CapsuleGeometry(0.0182, 0.006, 6, 16), M.gun, 0, 0.093, 0, 1.3, 1, 0.98);
    const cap = put(new THREE.CylinderGeometry(0.0108, 0.0118, 0.0038, 21), M.redM, 0, 0.094, -0.0185); cap.rotation.x = Math.PI / 2;
    put(new THREE.TorusGeometry(0.0072, 0.0009, 6, 20), M.white, 0, 0.094, -0.0206);
    for (const x of [-0.0235, 0.0235]) put(halfS(0.0108), M.gun, x, 0.106, 0, 1.2, 0.9, 1.25);
    put(new THREE.TorusGeometry(0.0182, 0.0022, 6, 24), M.leather, 0, 0.065, 0, 1.12, 0.86, 1).rotation.x = Math.PI / 2;
    for (let i = 0; i < 5; i++) put(new THREE.CylinderGeometry(0.0013, 0.0013, 0.0055, 8), M.red, -0.012 + i * 0.006, 0.063, -0.0175);
  },
  melee(put, M) {
    put(new THREE.CylinderGeometry(0.0166, 0.0158, 0.022, 22), M.steel, 0, 0.133, 0);
    put(halfS(0.0166), M.steel, 0, 0.144, 0);
    put(new THREE.BoxGeometry(0.02, 0.0016, 0.004), M.dark, 0, 0.137, -0.0148);
    for (let i = 0; i < 4; i++) put(new THREE.CapsuleGeometry(0.0022, 0.008, 4, 8), M.red, 0, 0.162 - i * 0.0012, -0.006 + i * 0.0055).rotation.x = 0.9 + i * 0.25;
    const cape = new THREE.PlaneGeometry(0.038, 0.072, 1, 6), cp = cape.attributes.position;
    for (let i = 0; i < cp.count; i++) { const y = cp.getY(i); cp.setZ(i, Math.pow((0.036 - y) / 0.072, 1.6) * 0.012); }
    cape.computeVertexNormals(); put(cape, M.maroon, 0, 0.074, 0.0165).rotation.x = 0.06;
    for (const x of [-0.0235, 0.0235]) put(halfS(0.0098), M.steel, x, 0.106, 0, 1.15, 0.85, 1.2);
    put(new THREE.TorusGeometry(0.0175, 0.0018, 6, 24), M.leather, 0, 0.065, 0, 1.12, 0.86, 1).rotation.x = Math.PI / 2;
  },
};
function makeBotMesh(color = 0xe8834a) {
  const bot = new THREE.Group(), botBody = new THREE.Group(), botArms = [], botFeet = [], W = BOT_MAT;
  const shell = new THREE.MeshStandardMaterial({ color, roughness: 0.85 });
  const add = (geo, mat, x, y, z, sx = 1, sy = 1, sz = 1, parent = botBody) => {
    const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.scale.set(sx, sy, sz); m.castShadow = true; parent.add(m); return m; };
  const S = (r, w = 16, h = 12) => new THREE.SphereGeometry(r, w, h), C = (r0, r1, l, s = 12) => new THREE.CylinderGeometry(r0, r1, l, s);
  // pelvis, waist joint, chest, neck, egg head (no face)
  add(S(0.0155), W.wood, 0, 0.066, 0, 1.15, 0.78, 0.82);
  add(S(0.0074), W.joint, 0, 0.078, 0);
  add(S(0.019, 20, 14), W.wood, 0, 0.0935, 0, 1.12, 1.12, 0.78);
  add(C(0.0042, 0.005, 0.013), W.wood, 0, 0.117, 0);
  add(S(0.0155, 22, 16), W.wood, 0, 0.134, -0.001, 0.92, 1.22, 1);
  // scarf in the player color, with a tail that flaps (botTip)
  add(new THREE.TorusGeometry(0.0076, 0.0033, 8, 20), shell, 0, 0.1135, 0).rotation.x = Math.PI / 2;
  const botTip = new THREE.Group(); botTip.position.set(0, 0.112, 0.008); botBody.add(botTip);
  add(new THREE.BoxGeometry(0.0065, 0.024, 0.0022), shell, 0.002, -0.011, 0.002, 1, 1, 1, botTip).rotation.set(0.35, 0, 0.12);
  add(new THREE.BoxGeometry(0.006, 0.018, 0.0022), shell, -0.003, -0.008, 0.001, 1, 1, 1, botTip).rotation.set(0.25, 0, -0.2);
  // arms: shoulder ball, upper arm, elbow, forearm, mitten hand with a thumb (pivot at the shoulder)
  for (const x of [-0.0225, 0.0225]) {
    const pivot = new THREE.Group(); pivot.position.set(x, 0.104, 0); botBody.add(pivot);
    add(S(0.0062), W.joint, 0, 0, 0, 1, 1, 1, pivot);
    add(C(0.0046, 0.0041, 0.02), W.wood, 0, -0.013, 0, 1, 1, 1, pivot);
    add(S(0.0046), W.joint, 0, -0.0255, 0, 1, 1, 1, pivot);
    add(C(0.004, 0.0034, 0.019), W.wood, 0, -0.037, 0, 1, 1, 1, pivot);
    add(S(0.0058, 14, 10), W.wood, 0, -0.0525, -0.0005, 0.72, 1.3, 1, pivot);
    add(new THREE.CapsuleGeometry(0.0019, 0.004, 4, 8), W.wood, x > 0 ? -0.0035 : 0.0035, -0.049, -0.0038, 1, 1, 1, pivot).rotation.x = 0.4;
    botArms.push(pivot);
  }
  bot.add(botBody);
  // legs: hip ball, thigh, knee, shin, foot (one group per leg, stepped by the walk cycle)
  for (const x of [-0.0095, 0.0095]) {
    const f = new THREE.Group(); f.position.set(x, 0, 0.002); bot.add(f);
    add(S(0.0064), W.joint, 0, 0.06, 0, 1, 1, 1, f);
    add(C(0.0062, 0.005, 0.024), W.wood, 0, 0.046, 0, 1, 1, 1, f);
    add(S(0.0052), W.joint, 0, 0.032, 0, 1, 1, 1, f);
    add(C(0.0049, 0.0038, 0.022), W.wood, 0, 0.019, 0, 1, 1, 1, f);
    add(S(0.0058, 14, 10), W.wood, 0, 0.0045, -0.004, 0.95, 0.6, 1.65, f);
    botFeet.push(f);
  }
  // the toothpick sword everyone carries, on the left hip
  const hipSword = WMODEL.pick(); hipSword.position.set(-0.0195, 0.072, 0.004); hipSword.rotation.set(-2.45, 0.2, 0); hipSword.scale.setScalar(0.85); botBody.add(hipSword);
  const outfits = {}; let worn = null;
  function dress(kit) {
    if (kit === worn) return; if (worn && outfits[worn]) for (const m of outfits[worn]) m.visible = false; worn = kit || null;
    if (!worn || !OUTFITS[worn]) return;
    if (!outfits[worn]) {
      const list = outfits[worn] = [], par = { body: botBody, armL: botArms[0], armR: botArms[1] };
      OUTFITS[worn]((geo, mat, x, y, z, sx = 1, sy = 1, sz = 1, p = 'body') => { const m = add(geo, mat, x, y, z, sx, sy, sz, par[p]); list.push(m); return m; }, BOT_MAT);
    }
    for (const m of outfits[worn]) m.visible = true;
  }
  scene.add(bot);
  return { bot, botBody, botTip, botFeet, botArms, shell, hipSword, dress, get kit() { return worn; } };
}
const myBot = makeBotMesh(new THREE.Color(settings.color || '#e8834a').getHex());
const { bot, botBody, botTip, botFeet, botArms } = myBot;
let facing = 0, phase = 0, squash = 0, spin = 0, third = true;
// a remote robot: same mesh, posed from network snapshots (smoothly)
TM.makeRobot = (color = 0x5aa3a8, label = '') => {
  const m = makeBotMesh(new THREE.Color(color).getHex()); let ph = 0; const tgt = new THREE.Vector3(), cur = new THREE.Vector3(); let f = 0, init = false, tag = null;
  if (label) {
    const c = document.createElement('canvas'); c.width = 256; c.height = 64; const x = c.getContext('2d');
    x.font = '600 34px Fredoka, sans-serif'; x.textAlign = 'center'; x.fillStyle = 'rgba(0,0,0,.55)'; x.fillRect(0, 8, 256, 48); x.fillStyle = '#fff'; x.fillText(label.slice(0, 14), 128, 44);
    tag = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthWrite: false, transparent: true })); tag.scale.set(0.12, 0.03, 1); tag.position.y = 0.21; m.bot.add(tag);
  }
  const rg = {};   // gear copies on the right arm; the pose's weapon id picks which one shows
  for (const [k, g] of Object.entries(gear)) { const c = g.clone(true); c.visible = false; m.botArms[1].add(c); rg[k] = c; }
  if (rg.sword) rg.sword.rotation.x = SWORD_REST;
  return {
    group: m.bot,
    setPose(pose) { tgt.set(pose.p[0], pose.p[1] - HALF, pose.p[2]); if (!init) { cur.copy(tgt); init = true; } m.bot.userData.pose = pose; },
    update(dt) {
      const pose = m.bot.userData.pose; if (!pose) return;
      cur.lerp(tgt, Math.min(1, dt * 14)); m.bot.position.copy(cur);
      let d = pose.f - f; d = Math.atan2(Math.sin(d), Math.cos(d)); f += d * Math.min(1, dt * 12); m.bot.rotation.y = f;
      const hv = pose.v || 0; ph += dt * hv * 55;
      m.botBody.position.y = pose.air ? 0 : Math.abs(Math.sin(ph)) * 0.006 * Math.min(1, hv / 0.5);
      m.botFeet.forEach((ft, i) => { ft.position.z = 0.002 + (pose.air ? 0.006 : Math.sin(ph + i * Math.PI) * 0.012 * Math.min(1, hv / 0.5)); });
      const up = pose.held || pose.zip, wid = pose.weapon, gun = !up && wid && wid !== 'sword', ax = Math.PI / 2 + THREE.MathUtils.clamp(pose.pitch || 0, -0.9, 0.9) * 0.85;
      m.botArms.forEach((a, i) => {
        let tz = up ? (i ? 2.6 : -2.6) : (i ? 0.2 : -0.2), tx = 0;
        if (gun) { if (i) { tx = ax; tz = 0.12; } else if (wid !== 'bow') { tx = ax - 0.05; tz = 0.55; } }   // guns held level, two hands
        if (!up && wid === 'sword' && i) { tx = 0.5; tz = 0.35; }   // greatsword over the shoulder
        const k = Math.min(1, dt * 12); a.rotation.z = THREE.MathUtils.lerp(a.rotation.z, tz, k); a.rotation.x = THREE.MathUtils.lerp(a.rotation.x, tx, k);
      });
      const kit = (WEAPONS.find(w => w.id === wid) || {}).kit; if (kit && kit !== m.kit) m.dress(kit);   // the outfit follows the weapon (one per role)
      m.bot.visible = !pose.hidden && !m.bot.userData.veil;   // veil: a mode hides the robot (disguise)
      for (const k in rg) rg[k].visible = pose.weapon === k && !up;
    },
    setColor(c) { m.shell.color.set(c); },
    dispose() { scene.remove(m.bot); },
  };
};
const spawns = lay.spawns.map(s => s.p);
function teleport(i) {
  const s = spawns[i] || spawns[0];
  zip = null; climb = null; player.collisionResponse = true;
  player.position.set(s[0], s[1] + HALF + 0.005, -s[2]); player.velocity.setZero();
  yaw = THREE.MathUtils.degToRad(-s[3]); pitch = -0.25; facing = yaw;
}
teleport(0);
const puffs = [], puffGeo = new THREE.RingGeometry(0.02, 0.03, 20).rotateX(-Math.PI / 2);
function puff(pos, color = 0xffe2c4, size = 1) {
  const m = new THREE.Mesh(puffGeo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.8, depthWrite: false, side: THREE.DoubleSide }));
  m.position.copy(pos); m.scale.setScalar(size); scene.add(m); puffs.push({ m, life: 0.35, size });
}

// ---------------- zipline ----------------
const ziplines = (GAME.ziplines || []).map(z => {
  const a = toV(z.a), b = toV(z.b), len = a.distanceTo(b);
  const cord = new THREE.MeshStandardMaterial({ color: 0xd8d2c4, roughness: 0.6 }), post = new THREE.MeshStandardMaterial({ color: 0x8a5a3b, roughness: 0.5 });
  const line = new THREE.Mesh(new THREE.CylinderGeometry(0.0025, 0.0025, len, 6), cord);
  line.position.copy(a).lerp(b, 0.5); line.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize()); scene.add(line);
  for (const [p, base] of [[a, z.aBase], [b, z.bBase]]) {
    const h = p.y - base, m = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.009, h, 8), post);
    m.position.set(p.x, base + h / 2, p.z); m.castShadow = true; scene.add(m);
    const knob = new THREE.Mesh(new THREE.SphereGeometry(0.01, 10, 8), post); knob.position.copy(p); scene.add(knob);
  }
  return { a, b, len, dir: b.clone().sub(a).normalize() };
});
function zipNear(hands) {
  let best = null;
  for (const z of ziplines) {
    const t = THREE.MathUtils.clamp(hands.clone().sub(z.a).dot(z.dir) / z.len, 0.02, 0.98);
    const d = z.a.clone().addScaledVector(z.dir, t * z.len).distanceTo(hands);
    if (d < 0.08 && (!best || d < best.d)) best = { z, t, d };
  }
  return best;
}

// ---------------- climbable cords ----------------
const climbs = (GAME.climbs || []).map(c => { const a = toV(c.a), b = toV(c.b); return { a, b, len: a.distanceTo(b), dir: b.clone().sub(a).normalize() }; });
function climbNear() {
  for (const c of climbs) {
    const p = new THREE.Vector3(player.position.x, player.position.y, player.position.z);
    const t = THREE.MathUtils.clamp(p.clone().sub(c.a).dot(c.dir) / c.len, 0, 1);
    if (c.a.clone().addScaledVector(c.dir, t * c.len).distanceTo(p) < 0.09) return { c, t };
  }
  return null;
}
// ---------------- ceiling fan: blades you can ride ----------------
let fan = null;
if (GAME.fan) {
  const F = GAME.fan, c = toV(F.pos), wood = new THREE.MeshStandardMaterial({ color: 0x8a5a3b, roughness: 0.5 });
  const group = new THREE.Group(); group.position.copy(c); scene.add(group);
  const body = new CANNON.Body({ mass: 0, type: CANNON.Body.KINEMATIC, material: WM, collisionFilterGroup: G.WORLD, collisionFilterMask: G.PLAYER | G.WORLD | G.PROJ | G.RIG });
  for (let k = 0; k < F.blades; k++) {
    const a = k * Math.PI * 2 / F.blades, q = new THREE.Quaternion().setFromAxisAngle(UP0, a);
    const off = new THREE.Vector3(F.radius / 2 + 0.05, 0, 0).applyQuaternion(q);
    const m = new THREE.Mesh(new THREE.BoxGeometry(F.radius, 0.012, 0.17), wood); m.position.copy(off); m.quaternion.copy(q); m.castShadow = true; group.add(m);
    body.addShape(new CANNON.Box(new CANNON.Vec3(F.radius / 2, 0.006, 0.085)), cv(off), new CANNON.Quaternion(q.x, q.y, q.z, q.w));
  }
  body.position.copy(cv(c)); body.angularVelocity.set(0, F.speed, 0); world.addBody(body);
  fan = { body, group, speed: F.speed, center: c };
}

// ---------------- grab & throw ----------------
let held = null, throwMul = 1, stompMul = 1;
function findGrab() {
  const hand = new THREE.Vector3(player.position.x, player.position.y - HALF + 0.06, player.position.z);
  const look = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
  let best = null, bd = 0.2;
  for (const d of dynamics) {
    if (!d.grab || d.dead || d.held) continue;
    const to = d.mesh.position.clone().sub(hand);
    const dist = to.length() - Math.min(0.12, d.half * 2) - 0.04 * Math.max(0, to.setY(0).normalize().dot(look));
    if (dist < bd) { bd = dist; best = d; }
  }
  return best && { prop: best, dist: bd };
}
function grab() {
  if (held) return throwHeld();
  // anything grabbable within reach; things in front of the camera count as a bit closer
  const hand = new THREE.Vector3(player.position.x, player.position.y - HALF + 0.06, player.position.z);
  const look = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
  const f = findGrab(); if (!f) return false; const best = f.prop;
  held = best; best.held = true;
  best.body.type = CANNON.Body.KINEMATIC; best.body.collisionResponse = false; best.body.velocity.setZero(); best.body.angularVelocity.setZero();
  best.body.updateMassProperties();
  $('#hold').hidden = false; $('#hold').textContent = 'Holding ' + best.name.replace(/\d+$/, '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase() + ' · click or E to throw';
  return true;
}
function throwHeld() {
  const d = held; held = null; d.held = false; $('#hold').hidden = true;
  d.body.type = CANNON.Body.DYNAMIC; d.body.collisionResponse = true; d.body.updateMassProperties(); d.body.wakeUp();
  const v = launchVel(d.mesh.position, 3.2 * throwMul, 9.81);
  d.body.velocity.set(v.x, v.y, v.z);
  d.body.angularVelocity.set(rand(-6, 6), rand(-6, 6), rand(-6, 6));
  d.thrown = performance.now(); d.thrownBy = 'me'; d.live = true;   // live until it touches something
  facing = yaw; spin = 0;
}
function updateHeld() {
  if (!held) return;
  const p = new THREE.Vector3(player.position.x, player.position.y - HALF + 0.17 + held.half + 0.01, player.position.z);
  held.body.position.copy(cv(p));
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, facing, 0));
  held.body.quaternion.set(q.x, q.y, q.z, q.w);
}

// ---------------- aiming ----------------
const aimRay = new CANNON.RaycastResult();
function aimPoint() {
  const f = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
  const from = camera.position.clone().addScaledVector(f, viewThird() ? camDist + 0.02 : 0.02), to = from.clone().addScaledVector(f, 12);
  aimRay.reset();
  if (world.raycastClosest(cv(from), cv(to), { collisionFilterMask: G.WORLD | G.RIG, skipBackfaces: true }, aimRay)) return new THREE.Vector3().copy(aimRay.hitPointWorld);
  return to;
}
function aimDir(from) { return aimPoint().sub(from).normalize(); }
// Aim assist: an ant within ~9 degrees of the crosshair becomes the target.
function assistTarget(deg = 9, range = 5) {
  const f = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
  let best = null, bd = Math.cos(THREE.MathUtils.degToRad(deg));
  for (const a of ants) {
    if (!a.alive) continue;
    const to = a.center().sub(camera.position), d = to.length(); if (d > range + (viewThird() ? camDist : 0)) continue;
    const c = to.normalize().dot(f); if (c > bd) { bd = c; best = a; }
  }
  return best;
}
// Launch velocity that lands on the target at roughly `speed`, given gravity g (ballistic, no drag).
function launchVel(from, speed, g) {
  const a = assistTarget(), target = a ? a.center() : aimPoint();
  const d = target.clone().sub(from), T = Math.max(0.05, d.length() / speed);
  return d.divideScalar(T).add(new THREE.Vector3(0, 0.5 * g * T, 0));
}

// ---------------- characters: seven classic shooter roles on the wooden mannequin. Each = one weapon + its abilities + an outfit ----------------
// TM.WEAPONS keeps its old shape ({ id, name, long, lvl, max, desc }), one entry per character, so modes and net.js keep working.
// ids are weapon ids (net.js sends the index; remote players get the outfit that goes with the weapon). Melee's greatsword keeps
// id 'sword' so net.js's melee PvP check fires for it; every gun shoots projectiles into TM.projectiles (with .dmg).
// kit = role id (outfit + abilities), piece = the role's display name, unlock = player level that unlocks it.
const WEAPONS = [
  { id: 'rifle', kit: 'assault', piece: 'Assault', unlock: 1, name: 'AR', long: 'Pea AR', q: 'Cap grenade', s: 'Sprint', rmb: 'Red dot', skill: 1, hp: 100,
    look: 'Olive helmet, vest and pouches', blurb: 'Full-auto pea AR that shoots fast; spread grows the longer you hold. Lob a bottle-cap grenade that blasts ants and launches you.' },
  { id: 'musket', kit: 'scout', piece: 'Scout', unlock: 1, name: 'Musket', long: 'Pea musket', q: 'Decoy', s: 'Dash', sp: 'Glide', rmb: 'Iron sights', skill: 3, hp: 80, walk: 1.1, sprint: 1.95,
    look: 'Red cap, backpack, paper glider wings', blurb: 'Fastest on its feet. One accurate shot. Dash, sprint, and hold Space while falling to glide on paper wings.' },
  { id: 'bow', kit: 'medic', piece: 'Medic', unlock: 2, name: 'Bow', long: 'Toothpick bow', q: 'Heal', s: 'Sprint', rmb: 'Steady aim', skill: 2, hp: 90, regen: [5, 3],
    look: 'White headband and satchel with red crosses', blurb: 'Hold to draw, release to loose; headshots hit double. Q heals you and every teammate close by.' },
  { id: 'stapler', kit: 'engineer', piece: 'Engineer', unlock: 3, name: 'Staple gun', long: 'Staple gun', q: 'Book wall', s: 'Turret', rmb: 'Iron sights', skill: 2, hp: 100,
    look: 'Yellow hard hat, goggles, tool belt', blurb: 'Steady semi-auto staples. Stand up a book wall that blocks ants, and drop a spool turret that shoots ants for you.' },
  { id: 'sniper', kit: 'sniper', piece: 'Sniper', unlock: 4, name: 'Sniper', long: 'Rubber-band sniper', q: 'Decoy', s: 'Grapple', rmb: 'Scope', skill: 3, hp: 85,
    look: 'Knit beanie and a ghillie of leaves', blurb: 'Right mouse for a real scope; headshots triple. Grapple to high ground, and leave a wooden decoy to pull ants off their path.' },
  { id: 'shotgun', kit: 'heavy', piece: 'Heavy', unlock: 5, name: 'Shotgun', long: 'Double pea shotgun', q: 'Stomp', s: 'Sprint', rmb: 'Aim', skill: 1, hp: 175, walk: 0.85, sprint: 1.2,
    look: 'Steel helmet, bottle-cap chest plate, shoulder pads', blurb: 'A ton of health and a big spread up close, but slower. Stomp knocks back every ant around you (from the air too).' },
  { id: 'sword', kit: 'melee', piece: 'Melee', unlock: 6, name: 'Greatsword', long: 'Greatsword', q: 'Plunge', s: 'Tractor', rmb: 'Guard', skill: 1, hp: 130, regen: [4, 4],
    look: 'Knight helm with a red crest, cape, pauldrons', blurb: 'Huge swings, no range. Right mouse to guard. Plunge into a crowd from the air; tractor yanks the aimed ant to you.' },
];
for (const w of WEAPONS) Object.assign(w, { lvl: 1, max: 4, desc: [w.blurb, 'Level 2: +20% damage, faster cooldowns and reloads', 'Level 3: +40% damage, faster again', 'Level 4: +65% damage, fastest cooldowns'] });
// simple silhouette icons (inline SVG) for the picker, the HUD and How to play
const ROLE_ICON = {
  assault: '<path fill="currentColor" d="M1.5 9.5h4l1-1.2h9.5V7h2v1.3h4.5v2.4h-4.5l-1 1.1h-2.2l-1 4.4H11l.8-4.4H9.2l-1 2.9H5.7l.6-2.9H1.5z"/>',
  scout: '<path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" d="M21.5 2.5 2.5 9.8l7.3 3.4 3.4 7.3zM21.5 2.5 9.8 13.2"/>',
  medic: '<path fill="currentColor" d="M9 2.5h6v6.5h6.5v6H15v6.5H9V15H2.5V9H9z"/>',
  engineer: '<path fill="none" stroke="currentColor" stroke-width="2.3" stroke-linejoin="round" stroke-linecap="round" d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9z"/>',
  sniper: '<g fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="7.5"/><path d="M12 1.5v6M12 16.5v6M1.5 12h6M16.5 12h6"/></g><circle cx="12" cy="12" r="1.6" fill="currentColor"/>',
  heavy: '<path fill="currentColor" d="M12 2 4 5v6c0 5 3.4 9.3 8 11 4.6-1.7 8-6 8-11V5z"/>',
  melee: '<g fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M21 3 10.5 13.5"/><path d="M6.5 11.5l6 6"/><path d="M8.2 15.8 3.5 20.5"/></g>',
};
const roleIcon = i => `<svg viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true">${ROLE_ICON[WEAPONS[i].kit] || ''}</svg>`;
const LV = { dmg: [1, 1.2, 1.4, 1.65], cd: [1, 0.9, 0.82, 0.75] };
// guns: mag (0 = no ammo), reload s, rate s between shots, dmg, head = headshot multiplier, speed m/s, g = gravity, spread rad, n pellets, assist cone deg
const GUN = {
  musket:  { mag: 1, reload: 0.95, rate: 0.25, dmg: 3, head: 2, speed: 16, g: 0.3, spread: 0, n: 1, assist: 4, kind: 'ball' },
  bow:     { mag: 0, charge: 0.7, rate: 0.3, dmg: [1.4, 4.5], head: 2, speed: [5, 13], g: 2.2, assist: 3, kind: 'arrow' },
  shotgun: { mag: 2, reload: 1.4, rate: 0.3, dmg: 0.9, head: 1.5, speed: 6.5, g: 0.6, spread: 0.1, n: 7, assist: 9, kind: 'pea' },
  sniper:  { mag: 1, reload: 1.5, rate: 0.3, dmg: 6, head: 3, speed: 30, g: 0, spread: 0.035, zoomSpread: 0, n: 1, assist: 2, kind: 'band' },
  rifle:   { mag: 30, reload: 1.6, rate: 0.085, dmg: 0.6, head: 1.5, speed: 11, g: 0.4, spread: 0.012, bloom: 0.006, maxSpread: 0.075, n: 1, assist: 6, kind: 'pea' },
  stapler: { mag: 8, reload: 1.3, rate: 0.17, dmg: 1.5, head: 2, speed: 14, g: 0.4, spread: 0.008, n: 1, assist: 5, kind: 'staple' },
  sword:   { mag: 0, rate: 0.62, dmg: 5, range: 0.24, arc: 170, swing: 0.3 },
};
// the toothpick sword every character carries (F): short reach, quick, decent damage (a worker ant is 2 hp, a soldier 4)
const PICK = { dmg: 2.2, range: 0.17, arc: 120, rate: 0.5, swing: 0.22 };
// ability cooldowns (s) for Q and Shift; 0 = none / not a cooldown ability (Shift is then just sprint)
const ABIL = { rifle: { q: 6, s: 0 }, musket: { q: 12, s: 3.5 }, bow: { q: 12, s: 0 }, stapler: { q: 14, s: 18 }, sniper: { q: 12, s: 4 }, shotgun: { q: 8, s: 0 }, sword: { q: 7, s: 6 } };
// right mouse per gun: how much it zooms (fov divisor - 1). The sniper scope is separate (zoomK); the greatsword guards instead.
const AIMZ = { rifle: 0.55, musket: 0.4, stapler: 0.35, shotgun: 0.15, bow: 0.35, sniper: 0, sword: 0 };
const SCOPE_Z = 4.5;
// ---------------- player level: XP from ant kills, waves cleared, mode wins and campaign stars (saved). Characters unlock by level ----------------
const XP_KEY = 'tinyme-xp', xpNeed = L => 60 + 50 * L;   // XP from level L to L+1: 110, 160, 210, 260, 310 ... (a normal session is ~1-2 levels)
let xpTotal = 0, xpGame = 0;
try { xpTotal = Math.max(0, +localStorage.getItem(XP_KEY) || 0); } catch {}
function xpInfo(total = xpTotal) { let L = 1, rest = Math.floor(total); while (rest >= xpNeed(L)) { rest -= xpNeed(L); L++; } return { level: L, into: rest, need: xpNeed(L), frac: rest / xpNeed(L), total: Math.floor(total), game: Math.floor(xpGame) }; }
// Dec 8: Egan is testing with friends, so every character is open. Set UNLOCK_ALL = false to bring back the XP unlocks (they still work underneath).
const UNLOCK_ALL = true;
const unlocked = i => !!WEAPONS[i] && (UNLOCK_ALL || xpInfo().level >= (WEAPONS[i].unlock || 1));
function addXP(n) {
  if (!(n > 0)) return;
  const before = xpInfo().level; xpTotal += n; xpGame += n; try { localStorage.setItem(XP_KEY, String(Math.round(xpTotal * 10) / 10)); } catch {}
  const after = xpInfo().level;
  if (after > before) { const fresh = WEAPONS.map((w, i) => i).filter(i => WEAPONS[i].unlock > before && WEAPONS[i].unlock <= after); if (fresh.length) fresh.forEach(queueUnlock); else toast(`Level ${after}!`, 1800); }
  for (const box of document.querySelectorAll('.xpbox')) xpBar(box.parentElement);
}
function xpBar(parent) {   // "Level N" + XP bar (+ this game's XP, next unlock) inside a card
  if (!parent) return; let d = parent.querySelector(':scope > .xpbox'); if (!d) { d = document.createElement('div'); d.className = 'xpbox'; parent.append(d); }
  const I = xpInfo(), next = WEAPONS.find(w => w.unlock > I.level); d.textContent = '';
  const top = document.createElement('div'); top.className = 'xpl';
  const b = document.createElement('b'); b.textContent = `Level ${I.level}`; const s = document.createElement('span'); s.textContent = `${I.into} / ${I.need} XP`; top.append(b, s);
  if (I.game > 0) { const e = document.createElement('em'); e.textContent = `+${I.game} XP this game`; top.append(e); }
  const bar = document.createElement('div'); bar.className = 'xpb'; const f = document.createElement('i'); f.style.width = (I.frac * 100).toFixed(1) + '%'; bar.append(f);
  d.append(top, bar);
  if (next) { const n = document.createElement('small'); n.textContent = `Next character: ${next.piece} at level ${next.unlock}`; d.append(n); }
  return d;
}
const unlockQ = []; let unlockBusy = false;
function queueUnlock(i) { unlockQ.push(i); if (!unlockBusy) nextUnlock(); }
function nextUnlock() {   // the "New character unlocked!" moment: a banner with the role's icon, one at a time
  const i = unlockQ.shift(); if (i == null) { unlockBusy = false; return; } unlockBusy = true;
  let b = $('#unlock'); if (!b) { b = document.createElement('div'); b.id = 'unlock'; b.className = 'hud'; document.body.append(b); }
  const w = WEAPONS[i]; b.innerHTML = `<div class="ui">${roleIcon(i)}</div><div><small>New character unlocked!</small><b></b><span></span></div>`;
  b.querySelector('b').textContent = `${w.piece} · ${w.long}`; b.querySelector('span').textContent = `Press ${i + 1} in free roam or pick it before a game.`;
  b.classList.remove('go'); void b.offsetWidth; b.classList.add('go'); setTimeout(nextUnlock, 3800);
}
const KIT_KEY = 'tinyme-kit';
let current = 0;
try { const k = +localStorage.getItem(KIT_KEY); if (k >= 0 && k < WEAPONS.length && unlocked(k)) current = k; } catch {}
let aiming = false, aimK = 0, guarding = false, pickCd = 0, pickT = 0;
let fireCd = 0, swingT = 0, firing = false, bowCharge = 0, bowArmed = false, bloom = 0, zoomHeld = false, zoomed = false, zoomK = 0;
let flyFuel = 2.4, flying = false, gliding = false, dashT = 0, grap = null, plunge = null;
const dashV = new THREE.Vector3();
const kst = WEAPONS.map(w => ({ ammo: GUN[w.id].mag, rl: 0, rlMax: 1, reloading: false, q: 0, qMax: 1, s: 0, sMax: 1 }));
const lvIdx = () => Math.max(0, Math.min(3, (WEAPONS[current].lvl || 1) - 1));
const fuelMax = () => 2.4 * (1 + 0.15 * lvIdx());
const viewThird = () => third && !zoomed;
function startReload(i) {
  const w = WEAPONS[i], k = kst[i], G0 = GUN[w.id]; if (!G0.mag || k.reloading || k.ammo >= G0.mag) return;
  k.reloading = true; k.rl = k.rlMax = G0.reload * LV.cd[Math.max(0, w.lvl - 1)];
}
function resetKits() {
  kst.forEach((k, i) => Object.assign(k, { ammo: GUN[WEAPONS[i].id].mag, rl: 0, reloading: false, q: 0, s: 0 }));
  fireCd = 0; swingT = 0; bowCharge = 0; bowArmed = false; bloom = 0; flyFuel = fuelMax(); dashT = 0; grap = null; plunge = null;
  clearDecoy(); clearXDecoys(); clearWalls(); clearTurrets(); pickCd = 0; pickT = 0;
}
function setKit(i, quiet) {
  if (i < 0 || i >= WEAPONS.length) return;
  if (!quiet && !unlocked(i)) { toast(`${WEAPONS[i].piece} unlocks at level ${WEAPONS[i].unlock}`, 1400); return; }
  if (i !== current) { bowCharge = 0; bowArmed = false; grap = null; plunge = null; zoomHeld = false; }
  swordOut = false;
  current = i; try { localStorage.setItem(KIT_KEY, String(i)); } catch {}
  const w = WEAPONS[i]; if (!w.lvl) w.lvl = 1;
  // characters differ in toughness (Heavy takes the most hits)
  const frac = hp.max ? hp.cur / hp.max : 1, base = w.hp + (hp.bonus || 0); hp.max = base; hp.cur = Math.max(1, Math.round(base * frac));
  myBot.dress(w.kit);
  buildBar(); if (!quiet) toast(`${w.piece}: ${w.long}`, 1100);
}
// one-line readiness for the HUD and the reload ring
function readiness(i = current) {
  const w = WEAPONS[i], k = kst[i], G0 = GUN[w.id];
  if (w.id === 'sword') return { k: swingT > 0 ? 1 - fireCd / (G0.rate * LV.cd[lvIdx()]) : 1, busy: fireCd > 0.05 };
  if (w.id === 'bow') return { k: bowCharge / G0.charge, busy: false, charge: bowCharge > 0 };
  if (k.reloading) return { k: 1 - k.rl / k.rlMax, busy: true, reloading: true };
  return { k: 1, busy: false };
}
const projectiles = [];
const peaMat = new THREE.MeshStandardMaterial({ color: 0x9be05a, emissive: 0x5ab52a, emissiveIntensity: 1.4, roughness: 0.4 }), peaGeo = new THREE.SphereGeometry(0.0065, 10, 8);
const ballMat = new THREE.MeshStandardMaterial({ color: 0xffe08a, emissive: 0xc88a2a, emissiveIntensity: 1.2, roughness: 0.3 }), ballGeo = new THREE.SphereGeometry(0.0075, 10, 8);
const arrowGeo = new THREE.CylinderGeometry(0.0015, 0.0015, 0.07, 5).translate(0, -0.035, 0), arrowMat = new THREE.MeshStandardMaterial({ color: 0xe6cf9a, roughness: 0.6 });
const guideMat = new THREE.MeshStandardMaterial({ color: 0x9ad8ff, emissive: 0x3aa0ff, emissiveIntensity: 2 });
const bandMat = new THREE.MeshBasicMaterial({ color: 0xff5a7a }), bandGeo = new THREE.CylinderGeometry(0.0022, 0.0022, 0.05, 5).translate(0, -0.025, 0);
// bottle-cap grenade: a crown cap with a crimped skirt
const capGeo = (() => {
  const sk = new THREE.CylinderGeometry(0.0106, 0.0118, 0.0042, 84, 1, true), p = sk.attributes.position;
  for (let i = 0; i < p.count; i++) { const x = p.getX(i), z = p.getZ(i), a = Math.atan2(z, x), k = 1 + 0.07 * Math.max(0, Math.cos(a * 21)) * (p.getY(i) < 0 ? 1 : 0.3); p.setX(i, x * k); p.setZ(i, z * k); }
  sk.computeVertexNormals(); const top = new THREE.CylinderGeometry(0.0106, 0.0106, 0.0008, 28).translate(0, 0.0021, 0);
  return mergeGeometries([sk.toNonIndexed(), top.toNonIndexed()]);
})(), capMat = new THREE.MeshStandardMaterial({ color: 0xd23a2a, metalness: 0.7, roughness: 0.3, side: THREE.DoubleSide });
const stapleGeo = new THREE.TorusGeometry(0.0026, 0.00055, 4, 8, Math.PI), stapleMat = new THREE.MeshStandardMaterial({ color: 0xe6edf2, metalness: 0.9, roughness: 0.2, emissive: 0x404850 });
const streakGeo = new THREE.CylinderGeometry(0.004, 0.0005, 1, 6, 1, true).translate(0, -0.5, 0);
const streakMat = new THREE.MeshBasicMaterial({ color: 0xd8ff9a, transparent: true, opacity: 0.55, depthWrite: false });
// weapon models (WMODEL, gun frame) ride on the right hand. In third person each sits in an attach group that turns the gun
// frame onto the arm: the arm's -y is "forward" once the arm is raised level, so guns point where the arm points.
const SWORD_REST = 1.8;   // greatsword attach angle at rest: blade up and back over the shoulder (-PI/2 = along the arm, mid-swing)
const gear = {};
const handMount = model => { const a = new THREE.Group(); a.position.set(0, -0.054, -0.001); a.rotation.x = -Math.PI / 2; model.scale.setScalar(0.85); a.add(model); a.userData.model = model; return a; };
for (const w of WEAPONS) { const a = handMount(WMODEL[w.id]()); botArms[1].add(a); gear[w.id] = a; }
gear.sword.rotation.x = SWORD_REST;
const pickGear = handMount(WMODEL.pick()); pickGear.visible = false; botArms[1].add(pickGear);
myBot.dress(WEAPONS[current].kit);
// first-person weapons: fresh copies hung off the camera, drawn on top of everything
const fpGear = {}, fpRoot = new THREE.Group(); camera.add(fpRoot);
const fpify = o => { o.traverse(m => { if (m.isMesh) { m.material = m.material.clone(); m.material.depthTest = false; m.renderOrder = 10; m.castShadow = false; } }); return o; };
const FP_S = 0.65;   // first-person models are drawn a bit smaller so they sit in the corner of the view
for (const w of WEAPONS) { const holder = new THREE.Group(), model = fpify(WMODEL[w.id]()); model.scale.setScalar(FP_S); holder.add(model); holder.userData.model = model; fpRoot.add(holder); fpGear[w.id] = holder; }
const fpPick = new THREE.Group(); fpPick.add(fpify(WMODEL.pick())); fpPick.scale.setScalar(0.8); fpRoot.add(fpPick); fpPick.visible = false;
const V3 = (x, y, z) => new THREE.Vector3(x, y, z);
const FP_REST = { rifle: V3(0.026, -0.026, -0.064), musket: V3(0.025, -0.025, -0.062), stapler: V3(0.026, -0.025, -0.06), sniper: V3(0.026, -0.028, -0.066),
  shotgun: V3(0.026, -0.026, -0.062), bow: V3(0.016, -0.01, -0.056), sword: V3(0.034, -0.036, -0.07) };
// aim down sights: the model's sight line on the crosshair
const FP_ADS = {}; for (const w of WEAPONS) FP_ADS[w.id] = V3(w.id === 'bow' ? 0.004 : 0, -(fpGear[w.id].userData.model.userData.sightY || 0) * FP_S / 1000, w.id === 'bow' ? -0.05 : -0.045);
let recoil = 0;
// where shots come out: the gun muzzle in first person, the hand in third
function muzzlePos() {
  if (viewThird()) return handPos();
  return new THREE.Vector3(0.024, -0.012, -0.085).applyQuaternion(camera.quaternion).add(camera.position);
}
// sword swoosh arc
const swooshMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false });
const swoosh = new THREE.Mesh(new THREE.RingGeometry(0.06, 0.16, 24, 1, -1.45, 2.9).rotateX(-Math.PI / 2), swooshMat);
swoosh.visible = false; scene.add(swoosh);
// hit sparks
const sparkGeo = new THREE.SphereGeometry(0.004, 6, 4), sparks = [];
function spark(p, color = 0xfff2a8, n = 6) {
  for (let i = 0; i < n; i++) {
    const m = new THREE.Mesh(sparkGeo, new THREE.MeshBasicMaterial({ color, transparent: true })); m.position.copy(p); scene.add(m);
    sparks.push({ m, v: new THREE.Vector3(rand(-1, 1), rand(0, 1.2), rand(-1, 1)).multiplyScalar(0.6), life: 0.3 });
  }
}
// beams: grapple band and tractor beam (a stretched cylinder from a to b)
function beamMesh(color, r, op) { const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 1, 6, 1, true).translate(0, 0.5, 0), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: op, depthWrite: false })); m.visible = false; scene.add(m); return m; }
const grapLine = beamMesh(0xff5a7a, 0.0018, 0.95), tractorBeam = beamMesh(0x7ad8ff, 0.01, 0.4);
function stretch(m, a, b) { const d = b.clone().sub(a), l = d.length(); m.position.copy(a); m.quaternion.setFromUnitVectors(UP0, d.divideScalar(l || 1)); m.scale.set(1, l, 1); m.visible = true; }

function handPos() { return new THREE.Vector3(player.position.x - Math.sin(facing) * 0.04 + Math.cos(facing) * 0.03, player.position.y - HALF + 0.085, player.position.z - Math.cos(facing) * 0.04 - Math.sin(facing) * 0.03); }
function aimedDir(from, deg = 9) { const at = deg > 0 && assistTarget(deg); return at ? at.center().sub(from).normalize() : aimDir(from); }
const antHead = a => a.pos.clone().addScaledVector(a.up, 0.0185 * a.scale).addScaledVector(a.fwd, 0.021 * a.scale);

// ---- hits: markers, "+1" pops, kill feed ----
const ui = { hit: 0, head: false, kill: false };
function hitAnt(a, dmg, vel, head = false) {
  if (!a || !a.alive) return;
  hurt(a, dmg * LV.dmg[lvIdx()], vel);
  ui.hit = 0.22; ui.head = head; ui.kill = !a.alive;
  if (!a.alive) { killPop(a, head); addXP(Math.min(12, 1 + Math.ceil(((ANT_TYPES[a.type] || {}).hp || 2) / 2))); }
  else if (TM.netRole === 'client') addXP(0.5);   // clients forward hits to the host, so they earn per hit
}
function killPop(a, head) {
  if (!document.getElementById) return;
  const feed = document.getElementById('feed'); if (!feed) return;
  const d = document.createElement('div'); d.className = 'kf' + (head ? ' hs' : '');
  d.textContent = `${WEAPONS[current].piece} · ${WEAPONS[current].name} ✕ ${a.type} ant${head ? '  HEADSHOT' : ''}`;
  feed.prepend(d); while (feed.children.length > 5) feed.lastChild.remove();
  setTimeout(() => d.classList.add('out'), 2600); setTimeout(() => d.remove(), 3200);
  const pop = document.getElementById('pop'); if (pop) { pop.textContent = head ? '+1 HEADSHOT' : '+1'; pop.classList.remove('go'); void pop.offsetWidth; pop.classList.add('go'); }
}

// ---- ants pushed around by abilities (knocked up, pulled, lured), then they walk back to their route ----
function displace(a) { if (!a.alive || TM.netRole === 'client') return false; if (!a.resume) a.resume = a.state; a.freeT = 0; return true; }
function knockAnt(a, v) { if (a.up.y < 0.6 || !displace(a)) return; a.state = 'free'; a.kv = v.clone(); }
function pullAnt(a) { if (!displace(a)) return; a.state = 'pull'; }
function lureAnt(a, d) { if (a.up.y < 0.7 || !displace(a)) return; a.state = 'lure'; a.lure = d; }
const freeRay = new CANNON.RaycastResult();
function resumePoint(a) {
  if (a.resume === 'act') return a.pts[a.pts.length - 1].p;
  const P = a.pts, i1 = Math.max(0, Math.min(P.length - 1, a.seg + a.dir)); return P[a.seg].p.clone().lerp(P[i1].p, a.t);
}
// returns true if it handled the ant this frame
function antExtra(a, dt) {
  const s = a.state; if (s !== 'free' && s !== 'pull' && s !== 'lure' && s !== 'rejoin') return false;
  a.freeT += dt;
  if (s === 'free') {
    a.kv.y -= 9.81 * dt; const next = a.pos.clone().addScaledVector(a.kv, dt);
    freeRay.reset();
    if (world.raycastClosest(cv(a.pos.clone().setY(a.pos.y + 0.004)), cv(next), { collisionFilterMask: G.WORLD | G.RIG, skipBackfaces: true }, freeRay)) {
      if (freeRay.hitNormalWorld.y > 0.6 && a.kv.y <= 0) { a.pos.copy(freeRay.hitPointWorld); a.state = 'rejoin'; }
      else { a.kv.x *= -0.2; a.kv.z *= -0.2; if (a.kv.y > 0) a.kv.y = 0; }
    } else a.pos.copy(next);
    if (a.freeT > 3 || a.pos.y < -0.5) { a.pos.copy(resumePoint(a)); a.state = 'rejoin'; }
    a.up.lerp(UP, Math.min(1, dt * 6)).normalize();
    return true;
  }
  if (s === 'pull') {
    const me = new THREE.Vector3(player.position.x, player.position.y - HALF + 0.01, player.position.z).addScaledVector(new THREE.Vector3(-Math.sin(facing), 0, -Math.cos(facing)), 0.06);
    const d = me.sub(a.pos), l = d.length();
    if (l < 0.04 || a.freeT > 1.2) { a.state = 'free'; a.kv = new THREE.Vector3(0, 0.3, 0); a.freeT = 0; return true; }
    a.pos.addScaledVector(d, Math.min(1, 2.8 * dt / l)); a.fwd.copy(d).setY(0).normalize().negate();
    stretch(tractorBeam, handPos(), a.center()); tractorBeam.userData.t = 0.05;
    return true;
  }
  const tgtP = s === 'lure' ? (a.lure && a.lure.t > 0 ? a.lure.pos : null) : resumePoint(a);
  if (!tgtP) { a.state = 'rejoin'; return true; }
  const d = tgtP.clone().sub(a.pos), l = d.length();
  if (s === 'lure') { if (l > 0.045) { a.pos.addScaledVector(d, Math.min(1, a.speed * dt / l)); a.fwd.copy(d).setY(0).normalize(); } else a.lure.chew += dt; }
  else if (l < 0.012 || a.freeT > 6) { a.pos.copy(tgtP); a.state = a.resume || 'go'; a.resume = null; }
  else { a.pos.addScaledVector(d, Math.min(1, a.speed * 1.2 * dt / l)); if (Math.abs(d.y) < l * 0.7) a.fwd.copy(d).setY(0).normalize(); }
  a.up.lerp(UP, Math.min(1, dt * 8)).normalize();
  return true;
}

// ---- Pawn: clay decoy ----
let decoy = null, decoyMesh = null; const xDecoys = [];
function freeDecoy(d) { d.mesh.bot.visible = false; d.t = 0; for (const a of ants) if (a.state === 'lure' && a.lure === d) a.state = 'rejoin'; }
function clearDecoy() { if (decoy) freeDecoy(decoy); decoy = null; }
function clearXDecoys() { for (const d of xDecoys) { freeDecoy(d); scene.remove(d.mesh.bot); } xDecoys.length = 0; }
// a decoy dropped by another player (net.js): lures ants on the host, just a clay statue elsewhere
function placeDecoy(p, yaw, t = 5) {
  const d = { pos: p.clone(), t, chew: 0, mesh: makeBotMesh(0x9a9087) };
  d.mesh.bot.position.copy(p); d.mesh.bot.rotation.y = yaw; d.mesh.bot.scale.setScalar(0.2);
  xDecoys.push(d); while (xDecoys.length > 4) { const o = xDecoys.shift(); freeDecoy(o); scene.remove(o.mesh.bot); }
  puff(p.clone(), 0xcfc6b8, 1.2); return d;
}
function tickDecoy(d, dt) {
  d.t -= dt; const b = d.mesh.bot;
  b.scale.setScalar(Math.min(1, b.scale.x + dt * 6)); b.rotation.z = Math.sin(simTime * 40) * Math.min(0.12, d.chew * 0.05);
  if (TM.netRole !== 'client') for (const a of ants) if (a.alive && (a.state === 'go' || a.state === 'back' || a.state === 'act') && a.pos.distanceTo(d.pos) < 1.0 && Math.abs(a.pos.y - d.pos.y) < 0.25) lureAnt(a, d);
  if (d.t <= 0) puff(d.pos.clone(), 0xcfc6b8, 1.4);
}
function dropDecoy() {
  if (!decoyMesh) { decoyMesh = makeBotMesh(0x9a9087); decoyMesh.bot.visible = false; }
  const f = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw)), p = new THREE.Vector3(player.position.x, player.position.y - HALF + 0.05, player.position.z).addScaledVector(f, 0.14);
  freeRay.reset(); if (world.raycastClosest(cv(p), cv(p.clone().setY(p.y - 1)), { collisionFilterMask: G.WORLD | G.RIG, skipBackfaces: true }, freeRay)) p.copy(freeRay.hitPointWorld); else p.y -= 0.05;
  clearDecoy(); decoy = { pos: p, t: 5 * (1 + 0.1 * lvIdx()), chew: 0, mesh: decoyMesh };
  decoyMesh.bot.position.copy(p); decoyMesh.bot.rotation.y = yaw; decoyMesh.bot.visible = true; decoyMesh.bot.scale.setScalar(0.2);
  puff(p.clone(), 0xcfc6b8, 1.2); TM.emit('ability', 'decoy', p.clone(), yaw, decoy.t); return true;
}
function updateDecoy(dt) {
  if (decoy) { tickDecoy(decoy, dt); if (decoy.t <= 0) clearDecoy(); }
  for (let i = xDecoys.length - 1; i >= 0; i--) { const d = xDecoys[i]; tickDecoy(d, dt); if (d.t <= 0) { freeDecoy(d); scene.remove(d.mesh.bot); xDecoys.splice(i, 1); } }
}

// ---- Rook: book walls ----
const walls = [], bookMats = [0x2f6a8a, 0x9a3a2a, 0x3f7a4a, 0xc8a04a].map(c => new THREE.MeshStandardMaterial({ color: c, roughness: 0.7 })), pageMat = new THREE.MeshStandardMaterial({ color: 0xf2ead8, roughness: 0.9 });
function clearWalls() { for (const w of walls) { scene.remove(w.g); pendingRemove.push(w.body); } walls.length = 0; }
function bookWall() {
  const f = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw)), feet = new THREE.Vector3(player.position.x, player.position.y - HALF, player.position.z);
  let at = aimPoint(), d = at.clone().sub(feet).setY(0).length();
  if (d > 1.2 || d < 0.22) at = feet.clone().addScaledVector(f, d > 1.2 ? 1.2 : 0.25);
  const p = at.clone(); p.y = feet.y + 0.3;
  freeRay.reset(); if (world.raycastClosest(cv(p), cv(p.clone().setY(p.y - 1.5)), { collisionFilterMask: G.WORLD | G.RIG, skipBackfaces: true }, freeRay)) p.copy(freeRay.hitPointWorld); else p.y = feet.y;
  const t = 8 * (1 + 0.1 * lvIdx()); placeWall(p, yaw, t); TM.emit('ability', 'wall', p.clone(), yaw, t); return true;
}
function placeWall(p, yaw, t, owner = 'me') {   // each owner keeps its 2 newest walls
  const W = 0.34, Ht = 0.25, T = 0.045, g = new THREE.Group();
  const cover = new THREE.Mesh(new THREE.BoxGeometry(W, Ht, T), bookMats[walls.length % 4]); cover.castShadow = cover.receiveShadow = true;
  const pages = new THREE.Mesh(new THREE.BoxGeometry(W - 0.012, Ht - 0.012, T + 0.002), pageMat); pages.position.x = 0.004;
  g.add(cover, pages); g.position.set(p.x, p.y + Ht / 2, p.z); g.rotation.y = yaw; g.scale.y = 0.05; scene.add(g);
  const body = new CANNON.Body({ mass: 0, collisionFilterGroup: G.WORLD, collisionFilterMask: G.PLAYER | G.RIG | G.SHARD | G.PROJ | G.WORLD });
  body.addShape(new CANNON.Box(new CANNON.Vec3(W / 2, Ht / 2, T / 2))); body.position.copy(cv(g.position)); body.quaternion.setFromEuler(0, yaw, 0); world.addBody(body);
  walls.push({ g, body, t, owner, c: g.position.clone(), yaw, hw: W / 2, hh: Ht / 2, ht: T / 2 });
  const mine = walls.filter(w => w.owner === owner);
  while (mine.length > 2) { const o = mine.shift(); walls.splice(walls.indexOf(o), 1); scene.remove(o.g); pendingRemove.push(o.body); }
  puff(p.clone(), 0xf2ead8, 1.3);
}
function wallHit(p, r) {
  for (const w of walls) {
    const d = p.clone().sub(w.c), c = Math.cos(-w.yaw), s = Math.sin(-w.yaw), lx = d.x * c + d.z * s, lz = -d.x * s + d.z * c;
    if (Math.abs(lx) < w.hw + r && Math.abs(lz) < w.ht + r && Math.abs(d.y) < w.hh + r) return w;
  }
  return null;
}
function updateWalls(dt) {
  for (let i = walls.length - 1; i >= 0; i--) {
    const w = walls[i]; w.t -= dt; w.g.scale.y = Math.min(1, w.g.scale.y + dt * 8);
    if (w.t < 0.4) w.g.scale.y = Math.max(0.05, w.t / 0.4);
    if (w.t <= 0) { scene.remove(w.g); pendingRemove.push(w.body); walls.splice(i, 1); }
  }
}

// ---- weapon fire ----
function spawnShot(from, dir, o) {
  let m;
  if (o.kind === 'ball') m = new THREE.Mesh(ballGeo, ballMat);
  else if (o.kind === 'arrow') m = new THREE.Mesh(arrowGeo, o.guide ? guideMat : arrowMat);
  else if (o.kind === 'band') m = new THREE.Mesh(bandGeo, bandMat);
  else if (o.kind === 'cap') m = new THREE.Mesh(capGeo, capMat);
  else if (o.kind === 'staple') m = new THREE.Mesh(stapleGeo, stapleMat);
  else m = new THREE.Mesh(peaGeo, peaMat);
  m.position.copy(from); scene.add(m);
  let st = null; if (o.kind === 'pea' || o.kind === 'ball') { st = new THREE.Mesh(streakGeo, streakMat); st.scale.set(1, o.kind === 'ball' ? 0.12 : 0.07, 1); m.add(st); }
  const p = { m, st, pos: from.clone(), vel: dir.clone().multiplyScalar(o.speed), life: o.life || 0.9, dmg: o.dmg, g: o.g, head: o.head || 1, kind: o.kind, guide: o.guide || 0, speed: o.speed, mine: true, spin: o.kind === 'cap' };
  projectiles.push(p); return p;
}
function spreadDir(dir, r) {
  if (!r) return dir.clone();
  const side = new THREE.Vector3().crossVectors(dir, UP).normalize(), up2 = new THREE.Vector3().crossVectors(side, dir).normalize();
  const rr = Math.sqrt(Math.random()) * r, th = Math.random() * Math.PI * 2;
  return dir.clone().addScaledVector(side, Math.cos(th) * rr).addScaledVector(up2, Math.sin(th) * rr).normalize();
}
function swingSword() {
  const G0 = GUN.sword, L = lvIdx();
  swingT = G0.swing; fireCd = G0.rate * LV.cd[L];
  const c = new THREE.Vector3(player.position.x, player.position.y - HALF + 0.06, player.position.z);
  const f = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw)), cosA = Math.cos(THREE.MathUtils.degToRad(G0.arc / 2)), range = G0.range * (1 + 0.08 * L);
  let hits = 0;
  for (const a of ants) {
    if (!a.alive) continue;
    const d = a.center().sub(c); if (Math.abs(d.y) > 0.13) continue;
    const dist = d.length(); if (dist > range + a.radius) continue;
    if (d.setY(0).normalize().dot(f) < cosA && dist > a.radius) continue;
    hitAnt(a, G0.dmg, f.clone().multiplyScalar(2)); hits++;
    if (a.alive) knockAnt(a, d.clone().multiplyScalar(0.9).add(new THREE.Vector3(0, 0.9, 0)));
  }
  for (const dd of dynamics) {   // swat small things too
    if (dd.held || dd.dead) continue;
    const to = dd.mesh.position.clone().sub(c); if (to.length() < range + 0.04 && to.clone().setY(0).normalize().dot(f) > cosA) { dd.body.wakeUp(); dd.body.applyImpulse(cv(f.clone().multiplyScalar(0.16 * Math.min(1, dd.body.mass)).add(new THREE.Vector3(0, 0.04, 0)))); }
  }
  if (hits) spark(c.clone().addScaledVector(f, 0.12), 0xffffff, 10);
  swoosh.position.copy(c); swoosh.rotation.set(0, yaw + Math.PI / 2, 0); swoosh.scale.setScalar(range / 0.16); swoosh.visible = true; swoosh.userData.t = 0.18;
}
function shoot(power = 1) {
  const w = WEAPONS[current], k = kst[current], G0 = GUN[w.id], L = lvIdx();
  if (fireCd > 0) return;
  if (w.id === 'sword') { facing = yaw; return swingSword(); }
  if (G0.mag) { if (k.reloading) return; if (k.ammo <= 0) { startReload(current); return; } k.ammo--; }
  facing = yaw; fireCd = G0.rate * (w.id === 'rifle' ? 1 : LV.cd[L]);
  const from = muzzlePos(), dir = aimedDir(from, zoomed ? 1 : G0.assist);
  if (w.id === 'bow') {
    spawnShot(from, spreadDir(dir, 0.004), { kind: 'arrow', speed: G0.speed[0] + (G0.speed[1] - G0.speed[0]) * power, dmg: G0.dmg[0] + (G0.dmg[1] - G0.dmg[0]) * power, g: G0.g, head: G0.head, life: 1.4 });
  } else {
    const spread = (w.id === 'rifle' ? G0.spread + bloom : w.id === 'sniper' && zoomed ? G0.zoomSpread : G0.spread) * (1 - 0.6 * aimK);
    for (let i = 0; i < G0.n; i++) spawnShot(from, spreadDir(dir, spread), { kind: G0.kind, speed: G0.speed, dmg: G0.dmg, g: G0.g, head: G0.head, life: w.id === 'sniper' ? 0.5 : 0.9 });
    if (w.id === 'rifle') bloom = Math.min(G0.maxSpread - G0.spread, bloom + G0.bloom);
    puff(from.clone(), w.id === 'sniper' ? 0xffc0d0 : 0xfff0c0, w.id === 'shotgun' ? 0.5 : 0.3);
  }
  recoil = w.id === 'rifle' ? Math.max(recoil, 0.45) : 1;
  if (G0.mag && k.ammo <= 0) startReload(current);   // auto reload when empty
}
// ---- abilities ----
function guidedArrow() { const from = muzzlePos(); facing = yaw; spawnShot(from, aimDir(from), { kind: 'arrow', guide: 2.2, speed: 3.6, dmg: 5, g: 0, head: 2, life: 2.6 }); return true; }
function throwCap() {
  const from = handPos(); facing = yaw;
  const v = launchVel(from, 2.6, 4);
  const p = spawnShot(from, v.clone().normalize(), { kind: 'cap', speed: v.length(), dmg: 0, g: 4, life: 1.3 }); p.fuse = true; return true;
}
function explode(pos, remote = false) {
  const L = lvIdx(), r = 0.3, dmg = 6;
  if (!remote) TM.emit('ability', 'blast', pos.clone());
  for (const a of remote ? [] : ants) {
    if (!a.alive) continue; const d = a.center().sub(pos), l = d.length(); if (l > r + a.radius) continue;
    hitAnt(a, dmg * (1 - 0.5 * l / r));
    if (a.alive) knockAnt(a, d.setY(0).normalize().multiplyScalar(1.1).add(new THREE.Vector3(0, 2.0, 0)));
  }
  for (const dd of dynamics) { if (dd.held || dd.dead) continue; const d = dd.mesh.position.clone().sub(pos), l = d.length(); if (l < r) { dd.body.wakeUp(); dd.body.applyImpulse(cv(d.normalize().multiplyScalar(0.12 * Math.min(1, dd.body.mass)).add(new THREE.Vector3(0, 0.08, 0)))); } }
  // rocket jump: the blast throws you up too (no self damage)
  const me = new THREE.Vector3(player.position.x, player.position.y - HALF + 0.03, player.position.z), dm = me.clone().sub(pos), lm = dm.length();
  if (!remote && lm < 0.34 && !zip && !climb) { const k = 1 - lm / 0.34 * 0.5; player.velocity.set(player.velocity.x + dm.x / (lm || 1) * 0.9 * k, 3.3 * k + 0.4, player.velocity.z + dm.z / (lm || 1) * 0.9 * k); airJumps = 1; squash = 0.4; spin = 1; }
  puff(pos.clone(), 0xffb060, 2.2); spark(pos, 0xffd27a, 14);
}
function plungeStart() {
  if (zip || climb || grap) return false;
  if (groundedNow) { player.velocity.y = 2.6; plunge = { phase: 'up', t: 0.3 }; } else plunge = { phase: 'down', t: 0 };
  return true;
}
function slam() {
  const feet = new THREE.Vector3(player.position.x, player.position.y - HALF, player.position.z), r = 0.34;
  for (const a of ants) {
    if (!a.alive) continue; const d = a.center().sub(feet); if (Math.abs(d.y) > 0.15 || d.setY(0).length() > r + a.radius) continue;
    hitAnt(a, 5 * (1 - 0.4 * d.length() / r));
    if (a.alive) knockAnt(a, d.normalize().multiplyScalar(1.0).add(new THREE.Vector3(0, 1.6, 0)));
  }
  for (const dd of dynamics) { if (dd.held || dd.dead) continue; const d = dd.mesh.position.clone().sub(feet); if (d.length() < r) { dd.body.wakeUp(); dd.body.applyImpulse(cv(d.setY(0).normalize().multiplyScalar(0.08 * Math.min(1, dd.body.mass)).add(new THREE.Vector3(0, 0.1, 0)))); } }
  puff(feet.clone(), 0xffe2c4, 2.6); spark(feet.clone().setY(feet.y + 0.01), 0xffffff, 12); squash = 0.5; player.velocity.y = 0.8;
  TM.emit('ability', 'slam', feet.clone());
}
function tractor() {
  const a = assistTarget(11, 2.6);
  if (!a) { const hit = TM.hooks.tractorPlayer && TM.hooks.tractorPlayer(); if (hit) { stretch(tractorBeam, handPos(), hit); tractorBeam.userData.t = 0.25; facing = yaw; } return !!hit; }   // nothing aimed at: Shift just sprints
  pullAnt(a); facing = yaw; spark(a.center(), 0x7ad8ff, 6); TM.emit('ability', 'pull', a); return true;
}
function grapple() {
  const f = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
  const from = camera.position.clone().addScaledVector(f, viewThird() ? camDist + 0.02 : 0.02);
  freeRay.reset();
  if (!world.raycastClosest(cv(from), cv(from.clone().addScaledVector(f, 3.2)), { collisionFilterMask: G.WORLD | G.RIG, skipBackfaces: true }, freeRay)) return false;
  const pt = new THREE.Vector3().copy(freeRay.hitPointWorld), n = new THREE.Vector3().copy(freeRay.hitNormalWorld), feet = player.position.y - HALF;
  if (pt.y < feet + 0.08 && n.y > 0.7) return false;   // aiming at the floor you're on: just sprint
  grap = { pt, target: pt.clone().addScaledVector(n, 0.05).add(new THREE.Vector3(0, n.y > 0.7 ? HALF + 0.01 : 0.03, 0)), t: 0 };
  player.collisionResponse = true; facing = yaw; return true;
}
function dash() {
  const f = wish.lengthSq() > 0.1 ? wish.clone().setY(0).normalize() : new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
  dashV.copy(f).multiplyScalar(3.15 * (1 + 0.05 * lvIdx())); dashT = 0.17; player.velocity.y = Math.max(player.velocity.y, 0.5); puff(bot.position.clone(), 0xe8e0ff, 0.8); return true;
}
// Heavy: stomp where you stand (or drop out of the air and stomp on landing)
function stomp() { if (zip || climb || grap) return false; if (groundedNow) { slam(); player.velocity.y = 1.1; } else plunge = { phase: 'down', t: 0 }; return true; }
// Medic: heal pulse (you + every teammate within reach; net.js relays it as an 'ability' 'heal' event, life = amount / 5)
function healPulse() {
  const p = new THREE.Vector3(player.position.x, player.position.y - HALF + 0.02, player.position.z), amt = Math.min(60, 35 * (1 + 0.15 * lvIdx()));
  healAt(p, amt, true); TM.emit('ability', 'heal', p.clone(), 0, amt / 5); return true;
}
function healAt(p, amt, mine = false) {
  const me = new THREE.Vector3(player.position.x, player.position.y - HALF, player.position.z);
  puff(p.clone(), 0x7bd36a, 3.2); spark(p.clone().setY(p.y + 0.05), 0x9af08a, 10);
  if (hp.down > 0 || (!mine && me.distanceTo(p) > 1.2)) return false;
  hp.cur = Math.min(hp.max, hp.cur + amt); if (!mine) toast('A medic healed you', 1000); return true;
}
// Engineer: a spool turret that shoots peas at the nearest ant for a while (one per player; others see a copy that doesn't shoot)
const turrets = [];
function makeTurret(p, yaw, t, owner = 'me') {
  const g = WMODEL.turret(); g.position.copy(p); g.rotation.y = yaw; g.scale.setScalar(0.2); scene.add(g);
  for (let i = turrets.length - 1; i >= 0; i--) if (turrets[i].owner === owner) { scene.remove(turrets[i].g); turrets.splice(i, 1); }
  turrets.push({ g, head: g.userData.head, p: p.clone(), t, cd: 0.5, owner, live: owner === 'me' }); puff(p.clone(), 0xf2ead8, 1.2);
}
function placeTurret() {
  const f = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw)), p = new THREE.Vector3(player.position.x, player.position.y - HALF + 0.05, player.position.z).addScaledVector(f, 0.12);
  freeRay.reset(); if (world.raycastClosest(cv(p), cv(p.clone().setY(p.y - 1)), { collisionFilterMask: G.WORLD | G.RIG, skipBackfaces: true }, freeRay)) p.copy(freeRay.hitPointWorld); else p.y -= 0.05;
  const t = 12 * (1 + 0.1 * lvIdx()); makeTurret(p, yaw, t); TM.emit('ability', 'turret', p.clone(), yaw, t); return true;
}
function updateTurrets(dt) {
  for (let i = turrets.length - 1; i >= 0; i--) {
    const T = turrets[i]; T.t -= dt; T.g.scale.setScalar(Math.min(1, T.g.scale.x + dt * 6));
    if (T.t <= 0) { puff(T.p.clone(), 0xf2ead8, 1.2); scene.remove(T.g); turrets.splice(i, 1); continue; }
    const muzzle = T.p.clone().setY(T.p.y + 0.024); let best = null, bd = 1.5;
    for (const a of ants) { if (!a.alive) continue; const d = a.center().distanceTo(muzzle); if (d < bd) { bd = d; best = a; } }
    if (!best) continue;
    const to = best.center().sub(muzzle), want = Math.atan2(-to.x, -to.z) - T.g.rotation.y; let d = want - T.head.rotation.y; d = Math.atan2(Math.sin(d), Math.cos(d));
    T.head.rotation.y += d * Math.min(1, dt * 10); T.cd -= dt;
    if (T.live && T.cd <= 0 && Math.abs(d) < 0.3) { T.cd = 0.4; spawnShot(muzzle.addScaledVector(to.clone().normalize(), 0.02), spreadDir(to.normalize(), 0.02), { kind: 'pea', speed: 9, dmg: 0.7, g: 0.2, head: 1.5, life: 0.5 }); }
  }
}
function clearTurrets() { for (const T of turrets) scene.remove(T.g); turrets.length = 0; }
// which ability each role has on Q and Shift
const Q_FN = { assault: throwCap, scout: dropDecoy, medic: healPulse, engineer: bookWall, sniper: dropDecoy, heavy: stomp, melee: plungeStart };
const S_FN = { scout: dash, engineer: placeTurret, sniper: grapple, melee: tractor };
function useAbility(slot) {   // slot 'q' or 's'; returns true if it went off
  const w = WEAPONS[current], k = kst[current], cd = ABIL[w.id][slot]; if (!cd || held) return false;
  if (k[slot] > 0) return false;
  const fn = (slot === 'q' ? Q_FN : S_FN)[w.kit], ok = fn ? fn() : false;
  if (ok) { k[slot] = k[slot + 'Max'] = cd * LV.cd[lvIdx()]; }
  return ok;
}
// F: the toothpick sword (every character). Short reach, quick, then a short cooldown.
function poke() {
  if (pickCd > 0 || held || zip || climb || hp.down > 0) return false;
  pickCd = PICK.rate * LV.cd[lvIdx()]; pickT = PICK.swing; facing = yaw;
  const c = new THREE.Vector3(player.position.x, player.position.y - HALF + 0.07, player.position.z);
  const f = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw)), cosA = Math.cos(THREE.MathUtils.degToRad(PICK.arc / 2)), range = PICK.range;
  let hits = 0;
  for (const a of ants) {
    if (!a.alive) continue;
    const d = a.center().sub(c); if (Math.abs(d.y) > 0.12) continue;
    const dist = d.length(); if (dist > range + a.radius) continue;
    if (d.setY(0).normalize().dot(f) < cosA && dist > a.radius) continue;
    hitAnt(a, PICK.dmg, f.clone().multiplyScalar(1.5)); hits++;
    if (a.alive) knockAnt(a, d.clone().multiplyScalar(0.6).add(new THREE.Vector3(0, 0.6, 0)));
  }
  for (const dd of dynamics) {
    if (dd.held || dd.dead) continue;
    const to = dd.mesh.position.clone().sub(c); if (to.length() < range + 0.03 && to.clone().setY(0).normalize().dot(f) > cosA) { dd.body.wakeUp(); dd.body.applyImpulse(cv(f.clone().multiplyScalar(0.08 * Math.min(1, dd.body.mass)))); }
  }
  if (hits) spark(c.clone().addScaledVector(f, 0.09), 0xffffff, 8);
  swoosh.position.copy(c); swoosh.rotation.set(0, yaw + Math.PI / 2, 0); swoosh.scale.setScalar(range / 0.16 * 0.85); swoosh.visible = true; swoosh.userData.t = 0.14;
  return true;
}
// per frame: timers, held-fire weapons (rifle, bow), reload, zoom
function updateWeapons(dt, active) {
  fireCd = Math.max(0, fireCd - dt);
  for (let i = 0; i < kst.length; i++) {
    const k = kst[i]; k.q = Math.max(0, k.q - dt); k.s = Math.max(0, k.s - dt);
    if (k.reloading) { k.rl -= dt; if (k.rl <= 0) { k.reloading = false; k.ammo = GUN[WEAPONS[i].id].mag; } }
  }
  const w = WEAPONS[current];
  if (!(w.id === 'rifle' && fireHeld && active)) bloom = Math.max(0, bloom - dt * 0.12);
  pickCd = Math.max(0, pickCd - dt); pickT = Math.max(0, pickT - dt);
  zoomed = active && zoomHeld && w.id === 'sniper' && !held;
  zoomK += ((zoomed ? 1 : 0) - zoomK) * Math.min(1, dt * 14);
  // hold right mouse to aim (every gun, each its own way: red dot, iron sights, a slight shotgun zoom, a steady bow draw):
  // tighter shots, slower steps, sights on the crosshair in first person, over-the-shoulder camera in third. The greatsword guards.
  aiming = active && zoomHeld && !swordOut && !held && !zip && !climb && w.id !== 'sword' && w.id !== 'sniper';
  guarding = active && zoomHeld && !held && !zip && !climb && w.id === 'sword' && swingT <= 0;
  aimK += ((aiming ? 1 : 0) - aimK) * Math.min(1, dt * 16);
  const fov = (settings.fov || 75) / (1 + zoomK * SCOPE_Z) / (1 + aimK * (AIMZ[w.id] || 0)); if (Math.abs(camera.fov - fov) > 0.01) { camera.fov = fov; camera.updateProjectionMatrix(); }
  firing = false;
  if (!active || held) { if (!fireHeld) bowArmed = false; bowCharge = 0; return; }
  if (swordOut) { if (fireQ || fireHeld) poke(); bowArmed = false; bowCharge = 0; return; }   // sword out: click (or hold) swings
  if (TM.noFire) { bowArmed = false; bowCharge = 0; return; }   // a mode took your gun away (carrying, runner)
  if (w.id === 'bow') {
    if (fireQ) bowArmed = true;
    if (bowArmed && fireHeld) { bowCharge = Math.min(GUN.bow.charge, bowCharge + dt); firing = true; }
    else if (bowArmed && !fireHeld) { if (fireCd <= 0) shoot(Math.max(0.15, bowCharge / GUN.bow.charge)); bowArmed = false; bowCharge = 0; }
  } else if (w.id === 'rifle') { if (fireHeld) { shoot(); firing = kst[current].ammo > 0; } }
  else if (fireQ) shoot();
}
function updateAbilities(dt) {
  updateDecoy(dt); updateWalls(dt);
  if (tractorBeam.visible) { tractorBeam.userData.t -= dt; if (tractorBeam.userData.t <= 0) tractorBeam.visible = false; }
  const w = WEAPONS[current];
  if (groundedNow && !flying) flyFuel = Math.min(fuelMax(), flyFuel + dt * 0.8);
  if (grap) stretch(grapLine, handPos(), grap.pt); else grapLine.visible = false;
  if (w.id !== 'sniper') grap = null;
  updateTurrets(dt);
}
const segRay = new CANNON.RaycastResult(), _seg = new THREE.Vector3();
function segDist(p0, seg, c) { const t = THREE.MathUtils.clamp(c.clone().sub(p0).dot(seg) / (seg.lengthSq() || 1), 0, 1); return p0.clone().addScaledVector(seg, t).distanceTo(c); }
function updateProjectiles(dt) {
  for (let i = projectiles.length - 1; i >= 0; i--) {
    const p = projectiles[i]; p.life -= dt;
    if (p.guide > 0) {   // guided arrow: turns toward whatever the crosshair is on
      p.guide -= dt; const at = assistTarget(8, 6), want = (at ? at.center() : aimPoint()).sub(p.pos).normalize();
      p.vel.normalize().lerp(want, Math.min(1, dt * 6)).normalize().multiplyScalar(p.speed);
      if (p.guide <= 0) p.g = 1.5;
    }
    p.vel.y -= (p.g ?? 1.2) * dt;
    const next = p.pos.clone().addScaledVector(p.vel, dt), seg = _seg.copy(next).sub(p.pos);
    let done = p.life <= 0, boom = done && p.fuse ? p.pos.clone() : null;
    for (const a of ants) {
      if (!a.alive || done) continue;
      if (segDist(p.pos, seg, a.center()) > a.radius + 0.03) continue;
      const head = p.head > 1 && segDist(p.pos, seg, antHead(a)) < 0.012 * a.scale + 0.003;
      if (head || segDist(p.pos, seg, a.center()) < a.radius + 0.006) {
        if (p.fuse) boom = p.pos.clone(); else { hitAnt(a, p.dmg * (head ? p.head : 1), p.vel, head); spark(head ? antHead(a) : a.center(), head ? 0xff6a4a : 0xfff2a8, head ? 10 : 6); }
        done = true;
      }
    }
    if (!done) {
      segRay.reset();
      if (world.raycastClosest(cv(p.pos), cv(next), { collisionFilterMask: G.WORLD | G.RIG, skipBackfaces: true }, segRay)) {
        const b = segRay.body; if (b && b.mass > 0) { b.wakeUp(); b.applyImpulse(cv(p.vel.clone().multiplyScalar(0.002)), segRay.hitPointWorld); }
        if (p.fuse) boom = new THREE.Vector3().copy(segRay.hitPointWorld).addScaledVector(new THREE.Vector3().copy(segRay.hitNormalWorld), 0.01);
        else spark(new THREE.Vector3().copy(segRay.hitPointWorld), p.kind === 'band' ? 0xff8aa0 : 0xc8f59a, 3);
        done = true;
      }
    }
    if (boom) explode(boom);
    if (done) { scene.remove(p.m); projectiles.splice(i, 1); continue; }
    p.pos.copy(next); p.m.position.copy(next);
    if (p.spin) p.m.rotation.x += dt * 20;
    else p.m.quaternion.setFromUnitVectors(UP, p.vel.clone().normalize());   // streak / shaft trails behind
  }
  for (let i = sparks.length - 1; i >= 0; i--) {
    const k = sparks[i]; k.life -= dt; k.v.y -= 4 * dt; k.m.position.addScaledVector(k.v, dt); k.m.material.opacity = k.life / 0.3;
    if (k.life <= 0) { scene.remove(k.m); k.m.material.dispose(); sparks.splice(i, 1); }
  }
}

// ---------------- ant navigation (A* on the pack's floor grid, then climb routes) ----------------
const NAV = GAME.nav;
const walk = (i, j) => i >= 0 && j >= 0 && i < NAV.w && j < NAV.h && NAV.rows[j][i] === '1';
const cellOf = (x, z) => [Math.floor((x - NAV.x0) / NAV.cell), Math.floor((z - NAV.z0) / NAV.cell)];
const cellCenter = (i, j) => [NAV.x0 + (i + 0.5) * NAV.cell, NAV.z0 + (j + 0.5) * NAV.cell];
function nearestWalk(i, j) {
  if (walk(i, j)) return [i, j];
  for (let r = 1; r < 20; r++) for (let di = -r; di <= r; di++) for (let dj = -r; dj <= r; dj++)
    if (Math.max(Math.abs(di), Math.abs(dj)) === r && walk(i + di, j + dj)) return [i + di, j + dj];
  return [i, j];
}
function los(a, b) {
  const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) * 2);
  for (let k = 0; k <= n; k++) { const t = k / n; if (!walk(Math.round(a[0] + (b[0] - a[0]) * t), Math.round(a[1] + (b[1] - a[1]) * t))) return false; }
  return true;
}
function astar(from, to) {   // from/to in pack (Unity) x,z
  const s = nearestWalk(...cellOf(from[0], from[1])), g = nearestWalk(...cellOf(to[0], to[1]));
  const key = (i, j) => j * NAV.w + i, open = [[0, s[0], s[1]]], came = new Map(), cost = new Map([[key(...s), 0]]);
  const h = (i, j) => { const dx = Math.abs(i - g[0]), dz = Math.abs(j - g[1]); return Math.max(dx, dz) + 0.414 * Math.min(dx, dz); };
  let found = false, guard = 0;
  while (open.length && guard++ < 60000) {
    let bi = 0; for (let k = 1; k < open.length; k++) if (open[k][0] < open[bi][0]) bi = k;
    const [, i, j] = open.splice(bi, 1)[0];
    if (i === g[0] && j === g[1]) { found = true; break; }
    const c0 = cost.get(key(i, j));
    for (const [di, dj] of [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]]) {
      const ni = i + di, nj = j + dj;
      if (!walk(ni, nj) || (di && dj && (!walk(i + di, j) || !walk(i, j + dj)))) continue;
      const nc = c0 + (di && dj ? 1.414 : 1), k = key(ni, nj);
      if (nc < (cost.get(k) ?? Infinity)) { cost.set(k, nc); came.set(k, [i, j]); open.push([nc + h(ni, nj), ni, nj]); }
    }
  }
  if (!found) return [from, to];
  const cells = [g]; let c = g;
  while (c[0] !== s[0] || c[1] !== s[1]) { c = came.get(key(...c)); cells.push(c); }
  cells.reverse();
  const out = [cells[0]];   // string-pull
  for (let k = 1; k < cells.length; k++) if (!los(out[out.length - 1], cells[k])) out.push(cells[k - 1]);
  out.push(cells[cells.length - 1]);
  return [from, ...out.slice(1, -1).map(c => cellCenter(...c)), to];
}
const routeCache = new Map();
const UP = new THREE.Vector3(0, 1, 0);
// every target has a main climb route plus alternates (other table end, other side of the couch...)
const targetRoutes = k => { const T = GAME.targets[k]; return [{ approach: T.approach, route: T.route }, ...(T.alt || [])]; };
// ceiling drop points become extra one-target "entries": the ant drops on a thread right next to the target
for (const [k, T] of Object.entries(GAME.targets)) for (const [x, y, z, cy] of T.drops || [])
  GAME.entries.push({ name: 'the ceiling', drop: true, direct: k, floor: [x, 0, z], pre: [[x, cy, z, 0, -1, 0], [x, y, z, 0, -1, 0]] });
function routeFor(entryIdx, targetKey, ri = 0) {
  const k = entryIdx + ':' + targetKey + ':' + ri;
  if (routeCache.has(k)) return routeCache.get(k);
  const e = GAME.entries[entryIdx], T = GAME.targets[targetKey], V = targetRoutes(targetKey)[ri] || targetRoutes(targetKey)[0];
  const pts = e.pre.map(r => ({ p: toV(r.slice(0, 3)), n: new THREE.Vector3(r[3], r[4], -r[5]) }));
  if (e.direct) pts.push({ p: pts[pts.length - 1].p.clone(), n: UP.clone() });
  else {
    const floor = astar([e.floor[0], e.floor[2]], [V.approach[0], V.approach[2]]);
    for (const [x, z] of floor) pts.push({ p: toV([x, 0, z]), n: UP.clone() });
    for (const r of V.route) pts.push({ p: toV(r.slice(0, 3)), n: new THREE.Vector3(r[3], r[4], -r[5]) });
  }
  pts.push({ p: toV(T.spot), n: UP.clone() });
  routeCache.set(k, pts); return pts;
}

// ---------------- ants ----------------
const antMat = new THREE.MeshPhysicalMaterial({ color: 0x5a1c10, roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.15, sheen: 0.3, sheenColor: 0x9a4a30 });
const antDark = new THREE.MeshPhysicalMaterial({ color: 0x24100b, roughness: 0.35, clearcoat: 0.9, clearcoatRoughness: 0.2 });
const leafMat = new THREE.MeshStandardMaterial({ color: 0x4f8a2e, roughness: 0.6, side: THREE.DoubleSide });
const hurtMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xff6a4a, emissiveIntensity: 1 });
const legGeo = new THREE.CylinderGeometry(0.0012, 0.0009, 0.026, 4).translate(0, -0.013, 0);
// ants bite the robot when they're right next to it
const BITE = { worker: 7, soldier: 10, brute: 18 };   // damage per second
const ANT_TYPES = {
  worker:  { scale: 1.0, hp: 2,  speed: 0.42, color: antMat },
  soldier: { scale: 1.2, hp: 4,  speed: 0.32, color: antMat, shield: true },
  brute:   { scale: 2.0, hp: 11, speed: 0.2,  color: antDark },
};
const ants = [];
const WANDER = { snack: 0.09, dock: 0.075, cat: 0.12 };
function makeAntMesh(type) {
  // head + mandibles, elbowed antennae, long thorax, pinched waist (petiole), oval gaster, six two-part legs
  const T = ANT_TYPES[type], g = new THREE.Group(), body = new THREE.Group(), mat = T.color;
  const sph = new THREE.SphereGeometry(1, 18, 12);
  const s = (geo, m, x, y, z, sx, sy, sz, rx = 0) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.scale.set(sx, sy, sz); o.rotation.x = rx; o.castShadow = true; body.add(o); return o; };
  s(sph, mat, 0, 0.017, -0.026, 0.0125, 0.0105, 0.0165, 0.25);    // gaster
  s(sph, mat, 0, 0.0155, -0.0085, 0.0032, 0.0045, 0.0035);         // petiole node
  s(sph, mat, 0, 0.0165, 0.0035, 0.0055, 0.0052, 0.0115, -0.1);    // thorax
  s(sph, mat, 0, 0.0185, 0.021, 0.0085, 0.0078, 0.0082);           // head
  for (const x of [-1, 1]) {
    s(sph, antDark, x * 0.0068, 0.021, 0.024, 0.0022, 0.0026, 0.0022);  // eyes
    const md = new THREE.Mesh(new THREE.ConeGeometry(0.0016, 0.008, 5), antDark); md.position.set(x * 0.0028, 0.015, 0.03); md.rotation.set(Math.PI / 2, 0, x * 0.4); body.add(md);
    const scape = new THREE.Mesh(new THREE.CylinderGeometry(0.0006, 0.0007, 0.012, 4).translate(0, 0.006, 0), mat);
    scape.position.set(x * 0.004, 0.025, 0.026); scape.rotation.set(0.5, 0, x * 0.9); body.add(scape);
    const fun = new THREE.Mesh(new THREE.CylinderGeometry(0.0005, 0.0008, 0.014, 4).translate(0, 0.007, 0), mat);
    fun.position.set(0, 0.012, 0); fun.rotation.set(0.9, 0, -x * 0.6); scape.add(fun);       // the elbow
  }
  const legs = [], femurG = new THREE.CylinderGeometry(0.0009, 0.0007, 0.016, 5).translate(0, -0.008, 0), tibG = new THREE.CylinderGeometry(0.0007, 0.0004, 0.018, 5).translate(0, -0.009, 0);
  for (const [z, spread] of [[0.008, 0.5], [0.003, 0.05], [-0.002, -0.45]]) for (const x of [-1, 1]) {
    const hip = new THREE.Group(); hip.position.set(x * 0.004, 0.016, z); hip.rotation.y = x * spread; hip.userData.base = x * spread; body.add(hip);
    const femur = new THREE.Mesh(femurG, antDark); femur.rotation.z = x * 1.9; hip.add(femur);       // up and out
    const knee = new THREE.Group(); knee.position.set(0, -0.016, 0); femur.add(knee);
    const tib = new THREE.Mesh(tibG, antDark); tib.rotation.z = -x * 2.0; knee.add(tib);             // back down to the ground
    legs.push(hip);
  }
  if (T.shield) { const sh = new THREE.Mesh(leafGeo('heart', 0.05, 0.036, 0.004, 0.06).rotateZ(Math.PI / 2).rotateY(Math.PI / 2), leafMat); sh.position.set(0, 0.016, 0.034); sh.rotation.x = -0.2; body.add(sh); }
  g.add(body); g.scale.setScalar(T.scale);
  body.traverse(o => { if (o.isMesh) o.userData.m0 = o.material; });
  return { g, body, legs };
}
let antId = 0;
const threadMat = new THREE.LineBasicMaterial({ color: 0xf2efe6, transparent: true, opacity: 0.7 });
function spawnAnt(type, targetKey, mult, entry = Math.floor(Math.random() * GAME.entries.length), ri = 0) {
  const T = ANT_TYPES[type];
  if (GAME.entries[entry].direct && GAME.entries[entry].direct !== targetKey) entry = 0;
  const path = routeFor(entry, targetKey, ri), m = makeAntMesh(type);
  const off = new THREE.Vector3(rand(-0.025, 0.025), 0, rand(-0.025, 0.025)), npre = GAME.entries[entry].pre.length;
  const pts = path.map((q, i) => ({ p: q.p.clone().add(q.n.y > 0.9 && i >= npre && i < path.length - 1 ? off : new THREE.Vector3()), n: q.n }));
  pts[pts.length - 1].p.add(new THREE.Vector3(rand(-0.05, 0.05), 0, rand(-0.05, 0.05)));
  const body = new CANNON.Body({ mass: 0, type: CANNON.Body.KINEMATIC, shape: new CANNON.Sphere(0.022 * T.scale),
    collisionFilterGroup: G.ANT, collisionFilterMask: G.WORLD | G.PROJ });
  const a = { id: antId++, type, hp: T.hp * (1 + 0.1 * (mult - 1)), maxHp: T.hp, speed: T.speed * mult, scale: T.scale, radius: 0.026 * T.scale,
    pts, seg: 0, t: 0, state: 'go', mesh: m, body, alive: true, flash: 0, carrying: null, timer: 0, dir: 1,
    pos: pts[0].p.clone(), up: UP.clone(), fwd: new THREE.Vector3(0, 0, 1), deadT: 0, target: targetKey,
    wander: null, wanderT: 0, thread: null,
    center() { return this.pos.clone().addScaledVector(this.up, 0.016 * this.scale); } };
  body.position.copy(cv(a.pos)); world.addBody(body);
  body.addEventListener('collide', e => {
    const o = e.body; if (!a.alive || !o || o.mass <= 0 || o.type !== CANNON.Body.DYNAMIC) return;
    const v = Math.abs(e.contact.getImpactVelocityAlongNormal()); if (v < 0.6) return;
    const now = performance.now(); o.hitAnts ||= {}; if (now - (o.hitAnts[a.id] || 0) < 400) return; o.hitAnts[a.id] = now;
    const dmg = Math.min(12, Math.max(0.6, o.mass * v * 9)) * (o.dmgMul || (o.prop ? throwMul : 1));
    hurt(a, dmg, o.velocity);
  });
  { // health bar above the ant, shown once it's hurt
    const bg = new THREE.Sprite(new THREE.SpriteMaterial({ color: 0x1b120b, depthWrite: false })), fg = new THREE.Sprite(new THREE.SpriteMaterial({ color: 0xe0533b, depthWrite: false }));
    bg.center.set(0, 0.5); fg.center.set(0, 0.5); bg.scale.set(0.05 * T.scale, 0.008, 1); fg.scale.set(0.05 * T.scale, 0.006, 1);
    bg.visible = fg.visible = false; scene.add(bg, fg); a.bar = { bg, fg, w: 0.05 * T.scale };
  }
  if (GAME.entries[entry].drop) { a.thread = new THREE.Line(new THREE.BufferGeometry().setFromPoints([pts[0].p, pts[0].p]), threadMat); scene.add(a.thread); }
  scene.add(m.g); ants.push(a);
  return a;
}
function hurt(a, dmg, fromVel) {
  if (!a.alive) return;
  if (TM.hooks.hurtOverride && TM.hooks.hurtOverride(a, dmg, fromVel)) { a.flash = 0.12; return; }
  if (ANT_TYPES[a.type].shield && fromVel && a.state !== 'climb') {    // leaf shield blocks most frontal hits
    const f = new THREE.Vector3(fromVel.x, 0, fromVel.z).normalize();
    if (f.dot(a.fwd) < -0.5) { dmg *= 0.3; puff(a.center(), 0x7fc85a, 0.6); }
  }
  a.hp -= dmg; a.flash = 0.12;
  if (a.hp <= 0) killAnt(a);
}
function killAnt(a) {
  a.alive = false; a.state = 'dead'; a.deadT = 0; pendingRemove.push(a.body);   // never remove bodies mid-step
  game.kills++; puff(a.pos.clone(), 0xffb08a, a.scale); TM.emit('antKilled', a);
  if (a.thread) { scene.remove(a.thread); a.thread = null; }
  if (a.carrying) { const c = a.carrying; a.carrying = null; dropCookie(c); }
}
const _m = new THREE.Matrix4(), _x = new THREE.Vector3();
function orientAnt(a, fwd, up) {
  const f = fwd.clone().normalize(); let u0 = up;
  if (Math.abs(up.dot(f)) > 0.95) u0 = new THREE.Vector3(1, 0, 0);
  const u = u0.clone().addScaledVector(f, -u0.dot(f)).normalize();
  _x.crossVectors(u, f).normalize(); _m.makeBasis(_x, u, f);
  a.mesh.g.quaternion.setFromRotationMatrix(_m);
}
const hp = { max: 100, cur: 100, hurtT: 0, down: 0, armor: 1, bonus: 0 };
function damagePlayer(d, from) {
  if (hp.down > 0 || zip) return;
  if (from) threat(from, Math.min(1, 0.55 + d * 0.02));
  if (guarding) { d *= 0.35; spark(new THREE.Vector3(player.position.x, player.position.y, player.position.z), 0xffffff, 3); }
  hp.cur -= d * hp.armor; hp.hurtT = 0; hurtFlash = Math.min(1, hurtFlash + d * 0.08);
  if (hp.cur <= 0) {
    const pvp = TM.mode && TM.mode.kind === 'pvp' && (TM.netRole !== 'solo' || (TM.arena && TM.arena.on));
    hp.cur = 0; hp.down = pvp ? 4 : 3; deathCard(true); TM.emit('playerDown');
    if (held) throwHeld(); climb = null; player.collisionResponse = true;
  }
}
let hurtFlash = 0, hpLag = 100;
// you're out: big card in the middle with a respawn countdown (who got you comes from TM.killedBy, set by PvP code)
function deathCard(on) {
  const c = document.getElementById && document.getElementById('dead'); if (!c) return;
  c.hidden = !on; if (on) { const by = document.getElementById('deadBy'); if (by) by.textContent = TM.killedBy && performance.now() - TM.killedBy.t < 3000 ? `by ${TM.killedBy.name}` : ''; }
}
// ---- hit direction markers: a red wedge around the crosshair pointing at whoever shot you (fainter for near misses) ----
const threats = [];
function threat(from, k = 1) {
  const box = document.getElementById && document.getElementById('dmgDir'); if (!box || !from) return;
  const src = new THREE.Vector3(from.x, from.y, from.z);
  let t = threats.find(q => q.src.distanceTo(src) < 0.4);
  if (!t) { const el = document.createElement('i'); box.append(el); t = { el, src, k: 0, life: 0 }; threats.push(t); if (threats.length > 6) { const o = threats.shift(); o.el.remove(); } }
  t.src.copy(src); t.k = Math.max(t.k, k); t.life = 1.6;
}
TM.threat = threat;
const _tv = new THREE.Vector3();
function updateThreats(dt) {
  for (let i = threats.length - 1; i >= 0; i--) {
    const t = threats[i]; t.life -= dt;
    if (t.life <= 0) { t.el.remove(); threats.splice(i, 1); continue; }
    _tv.copy(t.src).applyMatrix4(camera.matrixWorldInverse);
    const a = Math.atan2(_tv.x, -_tv.z);
    t.el.style.transform = `rotate(${a}rad)`; t.el.style.opacity = String(Math.min(1, t.life / 0.6) * t.k);
  }
}
function updateHealth(dt) {
  updateThreats(dt);
  hpLag = hpLag > hp.cur ? Math.max(hp.cur, hpLag - (hp.hurtT > 0.5 ? 60 : 0) * dt) : hp.cur;
  const lag = document.getElementById && document.getElementById('hplag'); if (lag) lag.style.width = (100 * hpLag / (hp.max || 100)).toFixed(1) + '%';
  const hb = document.getElementById && document.getElementById('hp'); if (hb) hb.classList.toggle('low', hp.cur > 0 && hp.cur / (hp.max || 100) <= 0.25);
  hp.hurtT += dt;
  if (hp.down > 0) {
    hp.down -= dt;
    const dc = document.getElementById && document.getElementById('deadNum'); if (dc) dc.textContent = String(Math.max(1, Math.ceil(hp.down)));
    if (hp.down <= 0) { hp.cur = hp.max; hpLag = hp.max; deathCard(false); teleport(TM.spawns.length > 1 && TM.mode && TM.mode.kind === 'pvp' ? Math.floor(Math.random() * TM.spawns.length) : 0); }
  } else { const rg = WEAPONS[current].regen; if (rg && hp.hurtT > rg[1] && hp.cur < hp.max) hp.cur = Math.min(hp.max, hp.cur + rg[0] * dt); }   // only some characters regenerate
  hurtFlash = Math.max(0, hurtFlash - dt * 2);
  const v = document.getElementById ? document.getElementById('hurt') : null; if (v) v.style.opacity = String(Math.min(0.8, hurtFlash));
}
function updateAnts(dt) {
  const me = new THREE.Vector3(player.position.x, player.position.y - HALF + 0.05, player.position.z);
  for (let i = ants.length - 1; i >= 0; i--) {
    const a = ants[i];
    if (!a.alive) {
      a.deadT += dt; a.mesh.body.rotation.z = Math.min(Math.PI, a.deadT * 10);
      if (a.bar) { scene.remove(a.bar.bg, a.bar.fg); a.bar = null; }
      a.mesh.g.position.y -= dt * 0.01;
      if (a.deadT > 1.4) { scene.remove(a.mesh.g); ants.splice(i, 1); }
      continue;
    }
    a.flash = Math.max(0, a.flash - dt);
    if (playing && (game.state === 'wave') && a.center().distanceTo(me) < 0.075 + a.radius) damagePlayer(BITE[a.type] * dt);
    if (antExtra(a, dt)) { /* knocked, pulled, lured or walking back to its route */ }
    else if (a.state === 'go' || a.state === 'back') {
      const P = a.pts, i0 = a.seg, i1 = a.seg + a.dir;
      if (i1 < 0 || i1 >= P.length) { arrive(a); continue; }
      const A = P[i0].p, B = P[i1].p, len = Math.max(1e-4, A.distanceTo(B));
      const vertical = Math.abs(B.y - A.y) > len * 0.7;
      const t0 = a.t; a.t += dt * a.speed * (vertical ? 0.6 : 1) / len;
      if (walls.length && wallHit(A.clone().lerp(B, Math.min(1, a.t)), a.radius)) a.t = t0;   // a book wall is in the way
      if (a.t >= 1) { a.seg = i1; a.t = 0; continue; }
      a.pos.copy(A).lerp(B, a.t);
      a.fwd.copy(B).sub(A).normalize();
      const nA = vertical ? (Math.abs(P[i0].n.y) < 0.5 ? P[i0].n : P[i1].n) : P[a.dir > 0 ? i0 : i1].n;   // surface we're on
      a.up.lerp(vertical || nA.y < 0.5 ? nA : UP, Math.min(1, dt * 12)).normalize();
      if (a.state === 'go' && (a.target === 'snack') && a.pos.y > 0.3 && !a.climbed) a.climbed = true;
    } else if (a.state === 'act') {
      // keep moving around the target so you have to chase them
      a.timer += dt; a.wanderT -= dt;
      const home = a.pts[a.pts.length - 1].p, rad = WANDER[a.target] || 0.08;
      if (!a.wander || a.wanderT <= 0 || a.pos.distanceTo(a.wander) < 0.01) {
        const ang = Math.random() * Math.PI * 2, r = rad * Math.sqrt(Math.random());
        a.wander = home.clone().add(new THREE.Vector3(Math.cos(ang) * r, 0, Math.sin(ang) * r)); a.wanderT = rand(0.5, 1.2);
      }
      const step = a.wander.clone().sub(a.pos); const dl = step.length();
      if (dl > 1e-4) { a.fwd.copy(step).setY(0).normalize(); a.pos.addScaledVector(step, Math.min(1, a.speed * 0.55 * dt / dl)); }
      a.up.lerp(UP, Math.min(1, dt * 12)).normalize();
      if (a.target === 'snack' && a.timer > 0.9) {
        const c = takeCookie();
        a.carrying = c; if (c) { c.mesh.visible = true; }
        a.state = 'back'; a.dir = -1; a.seg = a.pts.length - 1; a.t = 0;
        a.pts[a.pts.length - 1] = { p: a.pos.clone(), n: UP.clone() };
      } else if (a.target === 'dock') game.charge -= dt * 1.7;
      else if (a.target === 'cat') game.noise += dt * 2.2;
    }
    // pose
    a.mesh.g.position.copy(a.pos);
    orientAnt(a, a.fwd, a.up);
    if (a.thread) {
      const on = (a.dir > 0 && a.seg === 0 && a.state === 'go') || (a.dir < 0 && a.seg === 1 && a.state === 'back');
      a.thread.visible = on;
      if (on) { const pa = a.thread.geometry.attributes.position; pa.setXYZ(1, a.pos.x, a.pos.y + 0.02 * a.scale, a.pos.z); pa.needsUpdate = true; }
    }
    const moving = a.state === 'go' || a.state === 'back' || a.state === 'act';
    const ph = performance.now() / 1000 * a.speed * 140;
    a.mesh.legs.forEach((l, k) => { l.rotation.y = l.userData.base + (moving ? Math.sin(ph + (k % 2 ? Math.PI : 0) + Math.floor(k / 2) * 2.1) * 0.35 : 0); });
    if (a.flash > 0 || a.flashing) { a.flashing = a.flash > 0; a.mesh.body.traverse(o => { if (o.isMesh) o.material = a.flash > 0 ? hurtMat : o.userData.m0; }); }
    a.body.position.copy(cv(a.center())); a.body.velocity.set(0, 0, 0);
    if (a.carrying) a.carrying.mesh.position.copy(a.center()).addScaledVector(a.up, 0.028 * a.scale);
    const frac = a.hp / (a.maxHp * (1 + 0.1 * ((game.mult || 1) - 1)));
    const showBar = frac < 0.999;
    a.bar.bg.visible = a.bar.fg.visible = showBar;
    if (showBar) {
      const top = a.center().addScaledVector(a.up, 0.04 * a.scale), side = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
      a.bar.bg.position.copy(top).addScaledVector(side, -a.bar.w / 2); a.bar.fg.position.copy(a.bar.bg.position).addScaledVector(side, 0.0005);
      a.bar.fg.scale.x = Math.max(0.001, a.bar.w * Math.max(0, frac)); a.bar.fg.material.color.setHex(frac > 0.5 ? 0x7bd36a : frac > 0.25 ? 0xf0c04a : 0xe0533b);
    }
  }
}
function arrive(a) {
  if (a.state === 'go') {
    a.state = 'act'; a.timer = 0;

  } else {   // reached the entry on the way out
    if (a.carrying) { game.stolen++; scene.remove(a.carrying.mesh); a.carrying = null; toast('An ant got away with a cookie!', 1500); }
    a.alive = false; world.removeBody(a.body); scene.remove(a.mesh.g); if (a.thread) scene.remove(a.thread); if (a.bar) scene.remove(a.bar.bg, a.bar.fg); ants.splice(ants.indexOf(a), 1);
  }
}

// ---------------- wave targets: cookies, charging dock, sleeping cat ----------------
// Every target is optional: a room pack can have any mix of snack / dock / cat.
const tgt = { cookies: [] };
if (GAME.targets.snack) {
  // cookie plate
  const T = GAME.targets.snack, spot = toV(T.spot);
  const plate = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.08, 0.008, 32), new THREE.MeshStandardMaterial({ color: 0xf4f1ea, roughness: 0.25 }));
  plate.position.copy(spot).add(new THREE.Vector3(0, 0.004, 0)); plate.receiveShadow = true; scene.add(plate);
  const cookieMat = new THREE.MeshStandardMaterial({ color: 0xc98a45, roughness: 0.8 }), chipMat = new THREE.MeshStandardMaterial({ color: 0x3a2216 });
  tgt.cookies = [];
  for (let i = 0; i < 8; i++) {
    const g = new THREE.Group(), c = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.007, 18), cookieMat); g.add(c);
    for (let k = 0; k < 5; k++) { const ch = new THREE.Mesh(new THREE.SphereGeometry(0.003, 6, 4), chipMat); ch.position.set(rand(-.014, .014), 0.0035, rand(-.014, .014)); g.add(ch); }
    const a = i * Math.PI * 2 / 7, r = i ? 0.055 : 0;
    const home = spot.clone().add(new THREE.Vector3(Math.cos(a) * r, 0.012 + (i ? 0 : 0.008), Math.sin(a) * r));
    g.position.copy(home); g.traverse(o => o.castShadow = true); scene.add(g);
    tgt.cookies.push({ mesh: g, home, state: 'plate' });
  }
}
if (GAME.targets.dock) {
  // charging dock
  const D = toV(GAME.targets.dock.spot);
  const dock = new THREE.Group();
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.08, 0.012, 32), new THREE.MeshStandardMaterial({ color: 0x23292c, roughness: 0.3 }));
  tgt.ringMat = new THREE.MeshStandardMaterial({ color: 0x6fe6ff, emissive: 0x6fe6ff, emissiveIntensity: 1.6 });
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.06, 0.004, 8, 40).rotateX(Math.PI / 2), tgt.ringMat); ring.position.y = 0.007;
  const bolt = new THREE.Mesh(new THREE.ConeGeometry(0.012, 0.03, 3), tgt.ringMat); bolt.position.y = 0.02; bolt.rotation.z = Math.PI;
  dock.add(base, ring, bolt); dock.position.copy(D).setY(0.006); dock.traverse(o => o.receiveShadow = true); scene.add(dock);
  tgt.bolt = bolt;
}
if (GAME.targets.cat) {
  // sleeping cat (curled up)
  const cat = new THREE.Group(), fur = new THREE.MeshStandardMaterial({ color: 0xd28a46, roughness: 0.9 }), furD = new THREE.MeshStandardMaterial({ color: 0x9a5a2c, roughness: 0.9 });
  const pink = new THREE.MeshStandardMaterial({ color: 0xe9a3a0 });
  const body = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), fur); body.scale.set(0.12, 0.075, 0.1); body.position.y = 0.06;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.052, 20, 14), fur); head.position.set(0.085, 0.07, -0.06);
  for (const s of [-1, 1]) {
    const ear = new THREE.Mesh(new THREE.ConeGeometry(0.02, 0.035, 4), fur); ear.position.set(0.085 + s * 0.026, 0.115, -0.07); ear.rotation.z = -s * 0.3; cat.add(ear);
    const lid = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.0025, 0.003), furD); lid.position.set(0.085 + s * 0.018, 0.075, -0.111); cat.add(lid);
  }
  const nose = new THREE.Mesh(new THREE.SphereGeometry(0.005, 8, 6), pink); nose.position.set(0.085, 0.062, -0.112);
  const tail = new THREE.Mesh(new THREE.TorusGeometry(0.1, 0.017, 10, 30, Math.PI * 1.1), fur); tail.rotation.x = Math.PI / 2; tail.position.set(0, 0.02, 0); tail.rotation.z = 2.2;
  for (let k = 0; k < 4; k++) { const st = new THREE.Mesh(new THREE.TorusGeometry(0.075, 0.006, 6, 20, 0.9), furD); st.rotation.set(Math.PI / 2 - 0.4, 0, k * 0.5 + 2.2); st.position.y = 0.1 - k * 0.012; cat.add(st); }
  cat.add(body, head, nose, tail); cat.traverse(o => o.castShadow = true);
  cat.position.copy(toV(GAME.catPos || GAME.targets.cat.catPos || [GAME.targets.cat.spot[0], GAME.targets.cat.spot[1], GAME.targets.cat.spot[2] + 0.2])); cat.rotation.y = 0.4; scene.add(cat);
  tgt.cat = cat; tgt.catBody = body; tgt.catHead = head;
  const zc = document.createElement('canvas'); zc.width = zc.height = 64; const zx = zc.getContext('2d');
  zx.fillStyle = '#ffffff'; zx.font = 'bold 48px sans-serif'; zx.textAlign = 'center'; zx.textBaseline = 'middle'; zx.fillText('z', 32, 34);
  tgt.zMat = new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(zc), transparent: true, depthWrite: false });
  tgt.zs = [0, 1, 2].map(k => { const s = new THREE.Sprite(tgt.zMat.clone()); s.scale.setScalar(0.04); scene.add(s); return { s, t: k / 3 }; });
}
function takeCookie() { const c = tgt.cookies.find(c => c.state === 'plate'); if (c) c.state = 'carried'; return c || null; }
function dropCookie(c) { c.state = 'returning'; c.back = 2.0; }
function resetTargets() {
  for (const c of tgt.cookies) { c.state = 'plate'; c.mesh.visible = true; c.mesh.position.copy(c.home); if (!c.mesh.parent) scene.add(c.mesh); }
  game.stolen = 0; game.charge = 100; game.noise = 0;
}
function updateTargets(dt, now) {
  for (const c of tgt.cookies) if (c.state === 'returning') { c.back -= dt; c.mesh.position.y += Math.sin(now * 8) * 0.0004; if (c.back <= 0) { c.state = 'plate'; c.mesh.position.copy(c.home); } }
  // dock regen + glow
  const onDock = ants.some(a => a.alive && a.state === 'act' && a.target === 'dock');
  if (!onDock) game.charge = Math.min(100, game.charge + dt * 1.5);
  if (tgt.bolt) {
    const k = game.charge / 100; tgt.ringMat.color.setRGB(1 - k * 0.6, 0.3 + 0.6 * k, 0.35 + 0.65 * k); tgt.ringMat.emissive.copy(tgt.ringMat.color);
    tgt.bolt.rotation.y += dt * 2;
  }
  if (!tgt.cat) return;
  // cat breathes; twitches when noise is high
  game.noise = Math.max(0, game.noise - dt * 1.5);
  const br = 1 + Math.sin(now * 1.6) * 0.04;
  tgt.catBody.scale.set(0.12 * br, 0.075 * br, 0.1);
  tgt.catHead.position.y = 0.07 + (game.noise > 60 ? Math.abs(Math.sin(now * 20)) * 0.004 : 0);
  for (const z of tgt.zs) {
    z.t = (z.t + dt * 0.3) % 1;
    z.s.position.copy(tgt.cat.position).add(new THREE.Vector3(0.05 + z.t * 0.05, 0.13 + z.t * 0.16, -0.02));
    z.s.material.opacity = Math.sin(z.t * Math.PI) * (1 - game.noise / 110);
  }
}

// ---------------- waves, upgrades, HUD ----------------
const game = { state: 'roam', wave: 0, kills: 0, toSpawn: [], spawnT: 0, stolen: 0, charge: 100, noise: 0, target: 'snack', countdown: 0 };
const TARGET_NAMES = { snack: 'Protect the cookies', dock: 'Protect your charging dock', cat: "Don't wake the cat" };
function waveConfig(w) {
  const order = ['snack', 'dock', 'cat'].filter(k => GAME.targets[k]);
  const target = order[(w - 1) % order.length];
  const O = game.opts || {}, n = Math.round((8 + 3 * (w - 1)) * (O.count || 1)), list = [];
  const soldiers = w >= 2 ? Math.round(n * Math.min(0.45, 0.15 + 0.06 * w)) : 0, brutes = w >= 3 ? Math.floor((w - 1) / 2) : 0;
  for (let i = 0; i < n - soldiers; i++) list.push('worker');
  for (let i = 0; i < soldiers; i++) list.splice(Math.floor(Math.random() * list.length), 0, 'soldier');
  for (let i = 0; i < brutes; i++) list.push('brute');
  if (O.boss && w === O.waves) list.push('brute', 'brute');
  return { target: (O.targets && O.targets[(w - 1) % O.targets.length]) || target, list, interval: Math.max(0.45, (1.6 - 0.1 * w) / (O.count || 1)), mult: (1 + 0.06 * (w - 1)) * (O.diff || 1) };
}
// A lane is one way in: an entry plus a climb route, or a ceiling drop. Each spawn picks a lane
// that comes at the target from a side away from the robot, so camping one spot doesn't work.
function waveLanes(w, target) {
  const lanes = [], nR = targetRoutes(target).length;
  for (const e of game.entries) if (!GAME.entries[e].direct) for (let ri = 0; ri < nR; ri++) lanes.push({ e, ri });
  GAME.entries.forEach((E, i) => { if (E.direct === target) lanes.push({ e: i, ri: 0, drop: true }); });
  for (const L of lanes) {   // the side of the target this lane arrives from
    const E = GAME.entries[L.e], V = targetRoutes(target)[L.ri], T = GAME.targets[target];
    const last = E.direct ? E.pre[1] : (V.route.length ? V.route[0] : V.approach);
    L.from = new THREE.Vector3(last[0] - T.spot[0], 0, -(last[2] - T.spot[2])); if (L.from.lengthSq() < 1e-4) L.from.set(E.floor[0] - T.spot[0], 0, -(E.floor[2] - T.spot[2]));
    L.from.normalize(); L.used = -9;
  }
  return lanes;
}
const camp = { pos: null, t: 0 };
function pickLane() {
  const T = GAME.targets[game.target], spot = toV(T.spot);
  const toBot = new THREE.Vector3(player.position.x - spot.x, 0, player.position.z - spot.z);
  const near = toBot.length() < 1.4; toBot.normalize();
  const camping = camp.t > 6;
  let best = null, sum = 0; const ws = [];
  for (const L of game.lanes) {
    let w = 0.25;
    if (near) w += Math.pow((1 - L.from.dot(toBot)) / 2, 1.5) * 1.6;   // favor the far side from the robot
    if (L.drop) w *= game.wave < 2 ? 0.15 : camping ? 2.5 : 0.6;        // drops get common once you start camping
    if (game.spawnN - L.used < 3) w *= 0.15;                              // don't reuse the same lane back to back
    ws.push(w); sum += w;
  }
  let r = Math.random() * sum;
  for (let i = 0; i < ws.length; i++) { r -= ws[i]; if (r <= 0) { best = game.lanes[i]; break; } }
  best ||= game.lanes[game.lanes.length - 1]; best.used = game.spawnN++;
  return best;
}
function startWave(w) {
  game.wave = w; const cfg = waveConfig(w);
  if (hp.down <= 0) hp.cur = hp.max;   // most characters don't regenerate, so every wave starts at full health
  game.target = cfg.target; game.toSpawn = cfg.list; game.interval = cfg.interval; game.mult = cfg.mult; game.spawnT = 1.5;
  // each wave uses a different mix of directions
  const idx = GAME.entries.map((_, i) => i).sort(() => Math.random() - 0.5);
  game.entries = idx.filter(i => !GAME.entries[i].direct).slice(0, 4 + Math.floor((w - 1) / 2)); game.nextEntry = 0;
  game.lanes = waveLanes(w, cfg.target); game.spawnN = 0;
  resetTargets(); game.state = 'wave';
  toast(`Wave ${w}: ${TARGET_NAMES[cfg.target]}. Watch every side: ants are coming from ${game.entries.length} directions${w >= 2 ? ' and the ceiling' : ''}`, 4200);
}
function lose(msg) {
  TM.emit('lose', msg);
  if (TM.modeOpts && TM.modeOpts.campaign) { game.state = 'over'; return TM.finish({ win: false, title: msg, sub: `Wave ${game.wave}, ${game.kills} ants squashed.` }); }
  game.state = 'over';
  let best = 0; try { best = +localStorage.getItem('tinyme-best') || 0; if (game.wave > best) localStorage.setItem('tinyme-best', game.wave); } catch {}
  $('#overTitle').textContent = msg;
  $('#overSub').textContent = `You made it to wave ${game.wave} and squashed ${game.kills} ants.` + (best ? ` Best so far: wave ${Math.max(best, game.wave)}.` : '');
  xpBar($('#over .card')); $('#over').hidden = false; document.exitPointerLock?.();
}
function upgradeOptions() {
  const opts = [], w = WEAPONS[current], L = w.lvl + 1;
  if (w.lvl < w.max) opts.push({ tag: `Level ${L}`, title: 'Level up every character', text: w.desc[w.lvl], apply: () => WEAPONS.forEach(x => { x.lvl = Math.max(x.lvl, L); }) });
  const more = [];
  if (throwMul < 1.9) more.push({ tag: 'Upgrade', title: 'Strong arms', text: 'Throw things 30% harder and they hit harder.', apply: () => throwMul *= 1.3 });
  if (stompMul < 2.5) more.push({ tag: 'Upgrade', title: 'Stomp boots', text: 'Landing on ants does double damage.', apply: () => stompMul *= 2 });
  if (hp.bonus < 75) more.push({ tag: 'Upgrade', title: 'Armor plating', text: '+25 max health and bites hurt 15% less.', apply: () => { hp.bonus += 25; hp.max += 25; hp.cur = hp.max; hp.armor *= 0.85; } });
  for (let i = more.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [more[i], more[j]] = [more[j], more[i]]; }
  return opts.concat(more).slice(0, 3);
}
// ---- character cards (picker before a mode, and the strip on the between-waves screen). Locked ones show their unlock level ----
function pieceCard(i, mini, onPick) {
  const w = WEAPONS[i], lock = !unlocked(i), b = document.createElement('button');
  b.className = 'piece' + (mini ? ' mini' : '') + (i === current ? ' on' : '') + (lock ? ' locked' : ''); b.setAttribute('aria-disabled', String(lock));
  const g = document.createElement('span'); g.className = 'pg ' + w.kit; g.innerHTML = roleIcon(i);
  const n = document.createElement('b'); n.textContent = w.piece;
  b.append(g, n);
  const k = document.createElement('kbd'); k.textContent = i + 1; b.append(k);
  if (!mini) {
    const wn = document.createElement('span'); wn.className = 'pw'; wn.textContent = w.long;
    const ab = document.createElement('span'); ab.className = 'pa';
    ab.textContent = [w.q && `Q ${w.q}`, `Shift ${w.s}`, w.sp && `Space ${w.sp}`, `Right click ${w.rmb}`, 'F Sword'].filter(Boolean).join(' · ');
    const sk = document.createElement('span'); sk.className = 'ps'; sk.textContent = lock ? `🔒 Unlocks at level ${w.unlock}` : 'Skill ' + '●'.repeat(w.skill) + '○'.repeat(3 - w.skill) + `  ·  ${w.hp} hp`;
    b.title = w.blurb; b.append(wn, ab, sk);
  } else if (lock) { const sk = document.createElement('small'); sk.textContent = '🔒 Lv ' + w.unlock; b.append(sk); }
  b.addEventListener('click', () => lock ? toast(`${w.piece} unlocks at level ${w.unlock}`, 1400) : onPick(i));
  return b;
}
let kitPick = null;
function showKitPicker(onPick) {
  const o = $('#kits'), box = $('#kitCards'); if (!o || !box) return onPick(current);
  box.textContent = ''; document.exitPointerLock?.();
  const done = i => { if (!unlocked(i)) return; kitPick = null; o.hidden = true; onPick(i); };
  WEAPONS.forEach((w, i) => box.append(pieceCard(i, false, done)));
  const info = i => { const w = WEAPONS[i]; $('#kitInfo').textContent = `${w.piece} (${w.look.toLowerCase()}): ${w.blurb}`; };
  info(current);
  for (const b of box.children) b.addEventListener('mouseenter', () => info([...box.children].indexOf(b)));
  xpBar($('#kits .card'));
  kitPick = done; o.hidden = false;
}
function kitStrip(parent) {
  let s = $('#upKits'); if (!s) { s = document.createElement('div'); s.id = 'upKits'; parent.append(s); }
  s.textContent = ''; const lab = document.createElement('small'); lab.textContent = 'Switch character (free):'; s.append(lab);
  WEAPONS.forEach((w, i) => s.append(pieceCard(i, true, j => { setKit(j, true); kitStrip(parent); })));
}
function showUpgrades() {
  TM.emit('waveCleared', game.wave); addXP(15);
  if (game.opts && game.opts.waves && game.wave >= game.opts.waves) { game.state = 'over'; TM.emit('win', { wave: game.wave, kills: game.kills }); return TM.finish({ win: true, title: 'Level cleared!', sub: `All ${game.wave} waves held off. ${game.kills} ants squashed.` }); }
  if (TM.netRole === 'host' && TM.hooks.autoUpgrade) { TM.hooks.autoUpgrade(); return; }
  game.state = 'upgrade'; document.exitPointerLock?.();
  $('#upTitle').textContent = `Wave ${game.wave} cleared!`;
  $('#upSub').textContent = `Next up: ${TARGET_NAMES[waveConfig(game.wave + 1).target]}. Pick one upgrade.`;
  const cards = $('#cards'); cards.textContent = '';
  for (const o of upgradeOptions()) {
    const b = document.createElement('button'); b.className = 'up';
    const t = document.createElement('span'); t.className = 'tag'; t.textContent = o.tag;
    const h = document.createElement('b'); h.textContent = o.title;
    const p = document.createElement('small'); p.textContent = o.text;
    b.append(t, h, p);
    b.addEventListener('click', () => { o.apply(); resetKits(); $('#upgrade').hidden = true; buildBar(); lockPointer(); game.state = 'count'; game.countdown = 3; });
    cards.append(b);
  }
  kitStrip(cards.parentElement); xpBar(cards.parentElement.querySelector('.card') || cards.parentElement);
  $('#upgrade').hidden = false;
}
// ---- HUD: health (bottom left), ammo (bottom right), ability slots (bottom center), crosshair + hit markers ----
const SLOT_KEYS = { q: 'Q', s: 'Shift', sp: 'Space', rmb: 'RMB', f: 'F' };
function buildBar() {
  const bar = $('#bar'); if (!bar) return; bar.textContent = '';
  const w = WEAPONS[current];
  const slots = [['q', w.q], ['s', w.s], ['sp', w.sp], ['rmb', w.rmb], ['f', 'Sword']].filter(x => x[1]);
  for (const [k, name] of slots) {
    const d = document.createElement('div'); d.className = 'ab'; d.id = 'ab_' + k;
    const sw = document.createElement('i'); sw.className = 'sweep';
    const key = document.createElement('kbd'); key.textContent = SLOT_KEYS[k];
    const n = document.createElement('span'); n.textContent = name;
    const c = document.createElement('b'); c.className = 'cdn';
    d.append(sw, key, n, c); bar.append(d);
  }
  const lv = document.createElement('div'); lv.className = 'lvpips'; lv.textContent = 'Lv ' + '●'.repeat(w.lvl) + '○'.repeat(Math.max(0, w.max - w.lvl)); bar.append(lv);
  const ic = $('#pieceIcon'); if (ic) { ic.innerHTML = roleIcon(current); ic.className = w.kit; $('#pieceName').textContent = w.piece; $('#wName').textContent = w.long; }
}
const hudCache = {};
const setTxt = (id, v) => { if (hudCache[id] === v) return; hudCache[id] = v; const e = document.getElementById(id); if (e) e.textContent = v; };
const setSty = (id, k, v) => { const key = id + k; if (hudCache[key] === v) return; hudCache[key] = v; const e = document.getElementById(id); if (e) e.style[k] = v; };
function updateCombatHud(dt) {
  if (!document.getElementById) return;
  const w = WEAPONS[current], k = kst[current], G0 = GUN[w.id];
  // health
  const hf = Math.max(0, hp.cur / hp.max);
  setTxt('hpnum', String(Math.ceil(hp.cur))); setSty('hpfill', 'width', (hf * 100).toFixed(1) + '%');
  setSty('hpfill', 'background', hf > 0.5 ? '#f6efe6' : hf > 0.25 ? '#f0c04a' : '#e0533b'); setSty('hpnum', 'color', hf > 0.25 ? '' : '#ff7a5a');
  // ammo
  if (w.id === 'sword') { setTxt('ammoNum', '∞'); setTxt('ammoMax', 'melee'); setSty('ammoFill', 'width', (readiness().k * 100).toFixed(0) + '%'); }
  else if (w.id === 'bow') { setTxt('ammoNum', '∞'); setTxt('ammoMax', bowCharge > 0 ? (bowCharge >= G0.charge ? 'full draw' : 'drawing') : 'hold to draw'); setSty('ammoFill', 'width', (bowCharge / G0.charge * 100).toFixed(0) + '%'); }
  else { setTxt('ammoNum', String(k.ammo)); setTxt('ammoMax', k.reloading ? 'reloading' : '/ ' + G0.mag); setSty('ammoFill', 'width', ((k.reloading ? 1 - k.rl / k.rlMax : k.ammo / G0.mag) * 100).toFixed(0) + '%'); }
  setSty('ammoFill', 'background', k.reloading ? '#f0c04a' : '#f6efe6');
  // ability slots: cooldown sweep + seconds left; fuel for flight
  for (const slot of ['q', 's', 'f']) {
    if (!document.getElementById('ab_' + slot)) continue;
    let frac = 0, txt = '';
    if (slot === 'f') { frac = pickCd / (PICK.rate * LV.cd[lvIdx()]); }
    else if (ABIL[w.id][slot]) { frac = k[slot] / (k[slot + 'Max'] || 1); txt = k[slot] > 0 ? Math.ceil(k[slot]) + '' : ''; }
    const el = document.getElementById('ab_' + slot);
    setSty('ab_' + slot, 'opacity', frac > 0.001 ? '0.75' : '1'); el.classList.toggle('ready', frac <= 0.001);
    el.firstChild.style.background = frac > 0.001 ? `conic-gradient(rgba(10,7,5,.72) ${(frac * 360).toFixed(0)}deg, transparent 0deg)` : 'transparent';
    setTxt('ab_' + slot + 'c', txt); el.lastChild.textContent = txt;
  }
  const sp = document.getElementById('ab_sp'); if (sp) sp.classList.toggle('ready', gliding);
  const rm = document.getElementById('ab_rmb'); if (rm) rm.classList.toggle('ready', zoomed || aiming || guarding);
  // crosshair: gap shows spread; hit marker; reload / draw ring
  const gap = (1 - 0.45 * aimK) * (w.id === 'rifle' ? 4 + (G0.spread + bloom) * 160 : w.id === 'shotgun' ? 13 : w.id === 'sword' ? 9 : w.id === 'stapler' ? 4 : w.id === 'sniper' && zoomed ? 2 : 5);
  setSty('dot', '--gap', gap.toFixed(1) + 'px');
  ui.hit = Math.max(0, ui.hit - dt);
  setSty('hitm', 'opacity', (ui.hit > 0 ? Math.min(1, ui.hit / 0.12) : 0).toFixed(2));
  setSty('hitm', 'color', ui.kill ? '#ff5a3a' : ui.head ? '#ffb02e' : '#ffffff');
  setSty('hitm', 'transform', `translate(-50%,-50%) scale(${ui.head || ui.kill ? 1.35 : 1})`);
  const r = readiness(), show = playing && (r.busy || r.charge) && w.lvl;
  setSty('rel', 'opacity', show ? '1' : '0');
  if (show) setSty('rel', 'background', `conic-gradient(${r.charge ? (r.k >= 1 ? '#7bd36a' : '#9ad8ff') : '#f0c04a'} ${(r.k * 360).toFixed(0)}deg, rgba(255,255,255,.15) 0deg)`);
  setSty('scope', 'opacity', zoomK > 0.6 ? '1' : '0');
}
let hudT = 0;
function updateHud(dt) {
  hudT -= dt; if (hudT > 0) return; hudT = 0.1;
  const inWave = game.state === 'wave' || game.state === 'count';
  $('#wave').textContent = inWave ? (game.state === 'count' ? `Wave ${game.wave + 1} in ${Math.ceil(game.countdown)}…` : `Wave ${game.wave}`) : game.state === 'roam' ? 'Free roam' : `Wave ${game.wave}`;
  let goal = 'Practice: throw stuff, bounce, zipline', frac = 1;
  if (game.state === 'mode' && TM.mode) {
    const h = (TM.mode.hud && TM.mode.hud()) || (TM.hud && TM.hud()) || {};
    $('#wave').textContent = h.title || TM.mode.name; $('#goal').textContent = h.goal || ''; const m = $('#meter');
    const f = h.frac == null ? 1 : h.frac; m.style.width = Math.max(0, Math.min(1, f)) * 100 + '%'; m.style.background = h.color || (f < 0.3 ? 'var(--ant)' : 'var(--teal)');
    $('#antsLeft').textContent = ants.filter(a => a.alive).length; $('#kills').textContent = game.kills;
    return;
  }
  if (inWave) {
    if (game.target === 'snack') { const left = 8 - game.stolen; goal = `${TARGET_NAMES.snack}: ${left}/8 left`; frac = left / 8; }
    if (game.target === 'dock') { goal = `${TARGET_NAMES.dock}: ${Math.max(0, Math.round(game.charge))}%`; frac = game.charge / 100; }
    if (game.target === 'cat') { goal = `${TARGET_NAMES.cat}: ${Math.round(game.noise)}% awake`; frac = 1 - game.noise / 100; }
  }
  $('#goal').textContent = goal;
  const m = $('#meter'); m.style.width = Math.max(0, Math.min(1, frac)) * 100 + '%'; m.style.background = frac < 0.3 ? 'var(--ant)' : 'var(--teal)';
  $('#antsLeft').textContent = ants.filter(a => a.alive).length + game.toSpawn.length;
  $('#kills').textContent = game.kills;
}
function updateWave(dt) {
  { const p = player.position; if (!camp.pos || Math.hypot(p.x - camp.pos.x, p.z - camp.pos.z) > 0.45) { camp.pos = { x: p.x, z: p.z }; camp.t = 0; } else camp.t += dt; }
  if (game.state === 'count') { game.countdown -= dt; if (game.countdown <= 0) startWave(game.wave + 1); return; }
  if (game.state !== 'wave') return;
  game.spawnT -= dt;
  if (game.spawnT <= 0 && game.toSpawn.length) {
    // later waves send small squads from two different lanes at once
    const squad = Math.min(game.toSpawn.length, game.wave >= 3 && Math.random() < 0.35 ? 2 : 1);
    for (let i = 0; i < squad; i++) { const L = pickLane(); spawnAnt(game.toSpawn.shift(), game.target, game.mult, L.e, L.ri); }
    game.spawnT = game.interval * squad * rand(0.7, 1.3);
  }
  if (game.target === 'snack' && game.stolen >= 8) return lose('The ants stole every cookie');
  if (game.target === 'dock' && game.charge <= 0) return lose('Your dock ran dry');
  if (game.target === 'cat' && game.noise >= 100) return lose('The cat woke up');
  if (!game.toSpawn.length && !ants.some(a => a.alive)) showUpgrades();
}
function clearAnts() { for (const a of ants) { if (a.alive) world.removeBody(a.body); scene.remove(a.mesh.g); if (a.carrying) scene.remove(a.carrying.mesh); if (a.thread) scene.remove(a.thread); if (a.bar) scene.remove(a.bar.bg, a.bar.fg); } ants.length = 0; game.toSpawn = []; }
function newGame() {
  clearAnts(); WEAPONS.forEach(w => w.lvl = 1); resetKits(); throwMul = 1; stompMul = 1;
  game.kills = 0; game.wave = 0; placeGlasses(); resetTargets(); buildBar(); teleport(0);
  hp.armor = 1; hp.down = 0; hp.bonus = 0; hp.cur = hp.max = 100; setKit(current, true); hp.cur = hp.max;
  game.state = 'count'; game.countdown = 3;
}

// ---------------- input ----------------
const keys = new Set();
let swordOut = false;
let locked = false, dragLook = false, playing = false, jumpQ = false, grabQ = false, fireQ = false, fireHeld = false, abilQ = false, abilS = false, meleeQ = false;
const showHud = on => { for (const id of ['#tl', '#tr', '#bar', '#dot', '#hp', '#ammo', '#feed']) { const e = $(id); if (e) e.hidden = !on; } };
addEventListener('keydown', e => {
  if (kitPick && /^Digit[1-7]$/.test(e.code)) { kitPick(+e.code.slice(5) - 1); return; }
  if (e.code === 'KeyK' && !e.repeat && !kitPick && playing && TM.netRole !== 'solo' && matchPickT && performance.now() - matchPickT < 20000) { mpPick(); return; }
  if (!playing) return;
  if (e.code === 'KeyP' && !e.repeat && (game.state === 'wave' || game.state === 'roam' || game.state === 'count' || game.state === 'mode')) {   // P pauses: many iPad keyboards have no Esc
    if (locked) document.exitPointerLock(); else { playing = TM.netRole !== 'solo'; $('#pause').hidden = false; } return;
  }
  keys.add(e.code);
  if (e.code === 'Space') { jumpQ = true; e.preventDefault(); }
  if (e.code === 'KeyE') grabQ = true;
  if (e.code === 'KeyF' && !e.repeat) swordOut = !swordOut;   // F: swap between your gun and the toothpick sword
  if (/^Digit[1-7]$/.test(e.code)) { const i = +e.code.slice(5) - 1; if (game.state === 'roam' || game.state === 'count') setKit(i); else toast('Swap characters in free roam or between waves', 1200); }
  if (e.code === 'KeyR') startReload(current);
  if (e.code === 'KeyT') teleport(0);
  if (e.code === 'KeyQ') abilQ = true;
  if ((e.code === 'ShiftLeft' || e.code === 'ShiftRight') && !e.repeat) abilS = true;
  if (e.code === 'KeyV') { third = !third; toast(third ? 'Third person' : 'First person', 900); }
  if (e.code === 'KeyG' && game.state === 'roam') { placeGlasses(); toast('Table set again', 900); }
});
addEventListener('keyup', e => { keys.delete(e.code); });
addEventListener('blur', () => keys.clear());
const look = (dx, dy, s = 0.0022) => { s *= (settings.sens || 1) * (zoomed ? 0.38 : 1) * (1 - 0.35 * aimK); if (settings.invertY) dy = -dy; yaw -= dx * s; pitch = THREE.MathUtils.clamp(pitch - dy * s, third ? -1.25 : -1.5, third ? 0.7 : 1.5); };
function applySettings() { camera.fov = settings.fov || 75; camera.updateProjectionMatrix(); if (settings.quality && settings.quality !== quality && typeof applyQuality === 'function') applyQuality(settings.quality); myBot.shell.color.set(settings.color || '#e8834a'); }
// Input style: a touch device (phone/iPad) can also have a mouse or trackpad and keyboard plugged in, so go by what was
// last used rather than by the device. The html.touch class shows the on-screen buttons and hides the keyboard hints.
let mouseMode = !matchMedia('(hover:none)').matches;
const setInput = m => { if (m === mouseMode) return; mouseMode = m; document.documentElement.classList.toggle('touch', !m); if (m && playing && !locked) dragLook = false; };
document.documentElement.classList.toggle('touch', !mouseMode);
addEventListener('pointerdown', e => setInput(e.pointerType === 'mouse'), true);
addEventListener('pointermove', e => { if (e.pointerType === 'mouse' && (e.movementX || e.movementY)) setInput(true); }, true);
async function lockPointer() {
  if (!mouseMode) { dragLook = true; return; }
  dragLook = false;
  try { await canvas.requestPointerLock(); } catch { dragLook = true; toast('Click to shoot, drag the mouse to look around'); }
}
document.addEventListener('pointerlockerror', () => { dragLook = true; });
document.addEventListener('pointerlockchange', () => {
  locked = document.pointerLockElement === canvas;
  if (!locked && playing && !dragLook && (game.state === 'wave' || game.state === 'roam' || game.state === 'count' || game.state === 'mode')) { playing = TM.netRole !== 'solo'; $('#pause').hidden = false; }
});
addEventListener('mousemove', e => { if (locked) look(e.movementX, e.movementY); });
let dragging = false;
canvas.addEventListener('mousedown', e => {
  if (locked) { if (e.button === 0) { fireQ = true; fireHeld = true; } else if (e.button === 2) zoomHeld = true; return; }
  if (!playing || !mouseMode) return;
  if (!dragLook) { lockPointer(); return; }   // e.g. a mouse plugged into an iPad mid-game: click to capture it
  dragging = true; if (e.button === 0) { fireQ = true; fireHeld = true; } else if (e.button === 2) zoomHeld = true;   // no pointer lock: drag looks, click still fires
});
addEventListener('mouseup', e => { dragging = false; if (e.button === 2) zoomHeld = false; else fireHeld = false; });
canvas.addEventListener('contextmenu', e => e.preventDefault());
addEventListener('mousemove', e => { if (dragging && !locked) look(e.movementX, e.movementY, 0.004); });
const touchMove = { id: null, x0: 0, y0: 0, dx: 0, dy: 0 }, touchLook = { id: null, x: 0, y: 0 };
canvas.addEventListener('touchstart', e => {
  for (const t of e.changedTouches) {
    if (t.clientX < innerWidth / 2 && touchMove.id === null) Object.assign(touchMove, { id: t.identifier, x0: t.clientX, y0: t.clientY, dx: 0, dy: 0 });
    else if (touchLook.id === null) Object.assign(touchLook, { id: t.identifier, x: t.clientX, y: t.clientY });
  }
}, { passive: true });
canvas.addEventListener('touchmove', e => {
  for (const t of e.changedTouches) {
    if (t.identifier === touchMove.id) { touchMove.dx = (t.clientX - touchMove.x0) / 50; touchMove.dy = (t.clientY - touchMove.y0) / 50; }
    if (t.identifier === touchLook.id) { look(t.clientX - touchLook.x, t.clientY - touchLook.y, 0.005); touchLook.x = t.clientX; touchLook.y = t.clientY; }
  }
}, { passive: true });
canvas.addEventListener('touchend', e => {
  for (const t of e.changedTouches) {
    if (t.identifier === touchMove.id) Object.assign(touchMove, { id: null, dx: 0, dy: 0 });
    if (t.identifier === touchLook.id) touchLook.id = null;
  }
});
$('#tjump').addEventListener('touchstart', e => { jumpQ = true; e.preventDefault(); });
$('#tfire').addEventListener('touchstart', e => { fireQ = true; fireHeld = true; e.preventDefault(); });
$('#tfire').addEventListener('touchend', () => { fireHeld = false; });
$('#tgrab').addEventListener('touchstart', e => { grabQ = true; e.preventDefault(); });
if ($('#tmelee')) $('#tmelee').addEventListener('touchstart', e => { swordOut = !swordOut; e.preventDefault(); });
if ($('#tq')) { $('#tq').addEventListener('touchstart', e => { abilQ = true; e.preventDefault(); }); $('#ts').addEventListener('touchstart', e => { abilS = true; keys.add('ShiftLeft'); e.preventDefault(); }); $('#ts').addEventListener('touchend', () => keys.delete('ShiftLeft')); }
function begin(mode) {
  $('#start').hidden = true; $('#over').hidden = true; playing = true; showHud(true); buildBar();
  if (mode === 'wave') newGame(); else { clearAnts(); game.state = 'roam'; resetTargets(); }
  lockPointer();
}
// ---------------- modes ----------------
// Built-in: 'ants' (wave defense; opts: waves, diff, count, boss, targets) and 'roam'. Others come from engine/modes/*.js.
TM.registerMode({ id: 'ants', name: 'Ant invasion', blurb: 'Hold off waves of ants going after your stuff.', kind: 'any', usesAnts: true, builtin: true });
TM.registerMode({ id: 'roam', name: 'Free roam', blurb: 'Explore, climb, zipline, throw stuff.', kind: 'any', builtin: true });
TM.start = (id, opts = {}) => {
  const m = TM.modes[id]; if (!m) { console.error('no mode', id); return; }
  // pick a character first, unless it's free roam (1-6 there), a test/net start (noLock), or already picked
  if (id !== 'roam' && !opts.kitPicked && (!opts.noLock || opts.pickKit) && TM.netRole === 'solo') {
    if (TM.mode && TM.mode.stop) { try { TM.mode.stop(); } catch (e) { console.error(e); } } TM.mode = null;
    clearAnts(); game.state = 'roam';   // the last game's ants don't keep marching behind the picker
    playing = false; $('#start').hidden = true; $('#over').hidden = true; $('#pause').hidden = true;
    return showKitPicker(i => { setKit(i, true); TM.start(id, { ...opts, kitPicked: true }); });
  }
  if (TM.mode && TM.mode.stop) { try { TM.mode.stop(); } catch (e) { console.error(e); } }
  TM.mode = m; TM.modeOpts = opts; game.opts = opts;
  $('#start').hidden = true; $('#over').hidden = true; $('#pause').hidden = true; if ($('#upgrade')) $('#upgrade').hidden = true;
  playing = true; showHud(true); hp.down = 0; hp.bonus = 0; hp.armor = 1; xpGame = 0; if (!unlocked(current)) current = 0; resetKits(); setKit(current, true); hp.cur = hp.max;
  if (id === 'ants') { newGame(); if (opts.startWave) game.wave = opts.startWave - 1; }
  else if (id === 'roam') { clearAnts(); game.state = 'roam'; resetTargets(); buildBar(); teleport(opts.spawn || 0); }
  else { clearAnts(); resetTargets(); buildBar(); game.state = 'mode'; game.wave = 0; game.kills = 0; teleport(opts.spawn || 0); try { m.start(opts); } catch (e) { console.error('mode start', e); } }
  TM.emit('start', id, opts);
  if (!opts.noLock) lockPointer();
  // multiplayer: everyone picks (or switches) their character at the start of a match; K reopens it for the first 20 s
  matchPickT = 0;
  if (TM.netRole !== 'solo' && id !== 'roam' && !opts._resume) { matchPickT = performance.now(); setTimeout(mpPick, 0); }
};
let matchPickT = 0;
function mpPick() {
  showKitPicker(i => { setKit(i, true); hp.cur = hp.max; buildBar(); if (playing) lockPointer(); toast('Changed your mind? Press K to switch (first 20 s)', 2200); });
}
TM.mpPick = mpPick;
TM.stop = () => { if (TM.mode && TM.mode.stop) { try { TM.mode.stop(); } catch (e) { console.error(e); } } TM.mode = null; clearAnts(); game.state = 'roam'; TM.emit('stop'); };
TM.showMenu = () => { TM.stop(); playing = false; showHud(false); $('#over').hidden = true; $('#pause').hidden = true; $('#start').hidden = false; document.exitPointerLock?.(); TM.emit('menu'); };
TM.finish = ({ win = false, title = '', sub = '' } = {}) => {
  game.state = 'over'; playing = false; document.exitPointerLock?.();
  $('#overTitle').textContent = title || (win ? 'You win!' : 'Game over'); $('#overSub').textContent = sub; $('#over').hidden = false;
  if (win) addXP(40);
  xpBar($('#over .card'));
  TM.emit(win ? 'finishedWin' : 'finishedLose', { title, sub, mode: TM.mode && TM.mode.id, opts: TM.modeOpts });
  // campaign stars are worth XP too (the campaign records them on finishedWin)
  if (win) setTimeout(() => { const st = TM.modeOpts && TM.modeOpts.campaign && TM.modeResult && TM.modeResult.stars; if (st) addXP(20 * st); xpBar($('#over .card')); }, 0);
};
TM.hud = null;   // a mode may set TM.hud = () => ({ title, goal, frac }) or use mode.hud()
$('#play').addEventListener('click', () => TM.start('ants'));
$('#roam').addEventListener('click', () => TM.start('roam'));
$('#again').addEventListener('click', () => TM.start(TM.mode ? TM.mode.id : 'ants', TM.modeOpts || {}));
$('#overRoam').addEventListener('click', () => TM.start('roam'));
$('#resume').addEventListener('click', () => { $('#pause').hidden = true; playing = true; lockPointer(); });
for (const id of ['#play', '#roam']) { $(id).disabled = false; }
$('#play').textContent = 'Start invasion';
{ // room picker on the start card (only when there's more than one room pack)
  const sel = $('#room');
  const me = PACKS.find(p => p.id === PACK); if (me && me.blurb) $('#startSub').textContent = me.blurb;
  if (sel && PACKS.length > 1) {
    for (const p of PACKS) { const o = document.createElement('option'); o.value = p.id; o.textContent = p.name; o.selected = p.id === PACK; sel.append(o); }
    sel.hidden = false;
    sel.addEventListener('change', () => { location.hash = sel.value; location.reload(); });
  }
}
$('#gfx').addEventListener('click', () => applyQuality(quality === 'high' ? 'low' : 'high'));
$('#gfx').textContent = 'Graphics: ' + (quality === 'high' ? 'High' : 'Low');

// ---------------- arrows at the screen edge pointing to ants you can't see ----------------
const arrows = [];
for (let i = 0; i < 8; i++) {
  const d = document.createElement('div');
  Object.assign(d.style, { position: 'absolute', width: '0', height: '0', borderLeft: '9px solid transparent', borderRight: '9px solid transparent',
    borderBottom: '16px solid #e0533b', pointerEvents: 'none', display: 'none', filter: 'drop-shadow(0 1px 2px #000)' });
  ($('#game').append ? $('#game') : document.body).append(d); arrows.push(d);
}
let arrowT = 0;
const _v = new THREE.Vector3();
function updateArrows(dt) {
  arrowT -= dt; if (arrowT > 0) return; arrowT = 0.05;
  const W = canvas.clientWidth, H = canvas.clientHeight, list = [];
  if (playing && (game.state === 'wave' || (game.state === 'mode' && TM.mode && TM.mode.usesAnts))) for (const a of ants) {
    if (!a.alive) continue;
    _v.copy(a.center()).applyMatrix4(camera.matrixWorldInverse);
    const behind = _v.z > 0;
    _v.copy(a.center()).project(camera);
    if (!behind && Math.abs(_v.x) < 0.95 && Math.abs(_v.y) < 0.95) continue;
    let x = _v.x, y = _v.y; if (behind) { x = -x; y = -y; }
    list.push({ ang: Math.atan2(y, x), d: a.pos.distanceTo(camera.position) });
  }
  list.sort((p, q) => p.d - q.d);
  arrows.forEach((el, i) => {
    const it = list[i]; if (!it) { el.style.display = 'none'; return; }
    const cx = W / 2 + Math.cos(it.ang) * (W / 2 - 26), cy = H / 2 - Math.sin(it.ang) * (H / 2 - 26);
    el.style.display = 'block'; el.style.left = (Math.max(14, Math.min(W - 14, cx)) - 9) + 'px'; el.style.top = (Math.max(14, Math.min(H - 14, cy)) - 8) + 'px';
    el.style.transform = `rotate(${90 - it.ang * 180 / Math.PI}deg)`; el.style.opacity = String(Math.max(0.35, 1 - it.d / 6));
  });
}

// ---------------- main loop ----------------
const ray = new CANNON.RaycastResult(), camRay = new CANNON.RaycastResult(), ledgeRay = new CANNON.RaycastResult();
let camDist = 0.42, groundedNow = true, prevGrounded = true, airVy = 0, bouncedLast = false, regrabT = 0;
const fwd = new THREE.Vector3(), right = new THREE.Vector3(), wish = new THREE.Vector3();
let last = performance.now(), simTime = 0;

function frame(now) {
  const dt = Math.max(0, Math.min((now - last) / 1000, 0.1)); last = now; simTime += dt;   // up to 10 fps still runs in real time (no slow motion)
  const active = playing && (game.state === 'wave' || game.state === 'roam' || game.state === 'count' || game.state === 'mode') && hp.down <= 0 && !TM.frozen;
  TM.emit('preFrame', dt);
  // --- movement ---
  ray.reset();
  const from = player.position, feet = player.position.y - HALF;
  world.raycastClosest(from, new CANNON.Vec3(from.x, from.y - HALF - 0.012, from.z), { collisionFilterMask: G.WORLD | G.RIG | G.LEAF, skipBackfaces: true }, ray);
  const grounded = ray.hasHit && !zip && !climb; groundedNow = grounded;
  if (active) {
    let mx = 0, mz = 0;
    if (keys.has('KeyW') || keys.has('ArrowUp')) mz += 1;
    if (keys.has('KeyS') || keys.has('ArrowDown')) mz -= 1;
    if (keys.has('KeyD') || keys.has('ArrowRight')) mx += 1;
    if (keys.has('KeyA') || keys.has('ArrowLeft')) mx -= 1;
    mx += THREE.MathUtils.clamp(touchMove.dx, -1, 1); mz -= THREE.MathUtils.clamp(touchMove.dy, -1, 1);
    // speeds (Dec 4: 75% of before): walk 0.71, sprint 1.5 m/s; each role scales them (Scout fastest, Heavy slowest)
    const wr = WEAPONS[current], shift = keys.has('ShiftLeft') || keys.has('ShiftRight');
    const canSprint = wr.s === 'Sprint';   // the Scout dashes instead of sprinting (no point having both)
    const speed = (shift && canSprint && !aiming && !guarding ? 0.71 * (wr.walk || 1) : gliding ? 1.05 : (wr.kit === 'scout' ? 0.6 : 0.47) * (wr.walk || 1)) * (1 - 0.4 * aimK) * (guarding ? 0.6 : 1) * (TM.speedMul ?? 1);   // speedMul: a mode slows you (carrying a flag)
    fwd.set(-Math.sin(yaw), 0, -Math.cos(yaw)); right.set(Math.cos(yaw), 0, -Math.sin(yaw));
    wish.copy(fwd).multiplyScalar(mz).addScaledVector(right, mx); if (wish.lengthSq() > 1) wish.normalize();
    if (zip) {
      // riding the zipline either way: a little motor keeps you moving uphill, gravity speeds you up downhill
      const z = zip.z, down = -(z.dir.y * zip.s);
      zip.v = THREE.MathUtils.clamp(zip.v + (9.81 * down * 0.8 - (zip.v - 1.2) * 1.2) * dt, 0.6, 2.6);
      zip.t += zip.s * zip.v * dt / z.len;
      const hands = z.a.clone().addScaledVector(z.dir, zip.t * z.len);
      const td = z.dir.clone().multiplyScalar(zip.s);
      player.position.set(hands.x, hands.y - 0.17 + HALF, hands.z); player.velocity.set(td.x * zip.v, td.y * zip.v, td.z * zip.v);
      facing = Math.atan2(-td.x, -td.z);
      if (zip.t >= 1 || zip.t <= 0 || jumpQ) {   // let go: gentle at the end of the line, a hop if you jump off
        const end = !jumpQ, v = end ? Math.min(zip.v, 0.3) : zip.v;
        player.collisionResponse = true; player.velocity.set(td.x * v, end ? 0.4 : 1.4, td.z * v);
        zip = null; airJumps = 1; jumpQ = false; regrabT = 0.5; puff(bot.position.clone());
      }
    } else if (climb) {
      // climbing a cord: W/S up and down, Space jumps off
      const c = climb.c; climb.t = THREE.MathUtils.clamp(climb.t + mz * 0.45 * dt / c.len, 0, 1);
      const p = c.a.clone().addScaledVector(c.dir, climb.t * c.len), back = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
      player.position.set(p.x + back.x * 0.03, p.y, p.z + back.z * 0.03); player.velocity.set(0, 0, 0); facing = yaw;
      phase += Math.abs(mz) * dt * 20;
      if (climb.t >= 0.98 && mz > 0 && !jumpQ) {   // at the top: keep pushing forward to step off onto whatever is up there
        const f = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
        player.collisionResponse = true; player.velocity.set(f.x * 0.55, 0.9, f.z * 0.55); climb = null; airJumps = 1; regrabT = 0.8;
      } else if (jumpQ || grabQ) {
        const f = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
        player.collisionResponse = true; player.velocity.set(f.x * 0.7, jumpQ ? 1.5 : 0, f.z * 0.7); climb = null; airJumps = 1; jumpQ = grabQ = false; regrabT = 0.5;
      }
    } else if (grap) {
      // Rook grapple: reel in toward the hook point, pop up at the end (or Space to let go)
      grap.t += dt; const d = grap.target.clone().sub(player.position), l = d.length();
      if (l < 0.05 || grap.t > 1.3 || jumpQ || (grap.t > 0.2 && grap.last - l < 0.002)) {
        player.velocity.set(d.x / (l || 1) * 0.6, 1.5, d.z / (l || 1) * 0.6); grap = null; airJumps = 1; jumpQ = false; regrabT = 0.3;
      } else { player.velocity.set(d.x / l * 3.6, d.y / l * 3.6 + 0.1, d.z / l * 3.6); grap.last = l; facing = Math.atan2(-d.x, -d.z); }
    } else {
      // capped acceleration: one robot can't shove a chair alone, two can
      if (dashT > 0) { dashT -= dt; player.velocity.x = dashV.x; player.velocity.z = dashV.z; }
      else {
        const acc = (grounded ? ACC_GROUND : ACC_AIR * ((gliding || flying) ? 1.4 : 1)) * dt;
        const dvx = wish.x * speed - player.velocity.x, dvz = wish.z * speed - player.velocity.z, dl = Math.hypot(dvx, dvz);
        const k = dl > acc && dl > 0 ? acc / dl : 1;
        player.velocity.x += dvx * k; player.velocity.z += dvz * k;
      }
      // cushions bounce you once; the next landing on one is a normal landing so you can fight up there
      if (grounded && !prevGrounded && airVy < -0.6 && ray.body && ray.body.bouncy && !bouncedLast) {
        player.velocity.y = Math.min(3.8, -airVy * 1.25 + 1.3) * (keys.has('Space') ? 1.25 : 1); squash = 0.4; puff(bot.position.clone(), 0xfff0a0); bouncedLast = true;
      } else if (grounded && player.velocity.y <= 0.05) { airJumps = 1; if (!prevGrounded) bouncedLast = false; }
      // standing on the fan: ride around with it
      if (grounded && fan && ray.body === fan.body) {
        const ang = fan.speed * dt, ox = player.position.x - fan.center.x, oz = player.position.z - fan.center.z;
        const c = Math.cos(ang), s2 = Math.sin(ang);
        player.position.x = fan.center.x + ox * c + oz * s2; player.position.z = fan.center.z - ox * s2 + oz * c; facing += ang;
      }
      if (jumpQ) {
        if (grounded) { player.velocity.y = Math.sqrt(2 * G_UP * JUMP); squash = -0.25; }
        else if (airJumps > 0) { airJumps--; player.velocity.y = Math.sqrt(2 * G_UP * DOUBLE); puff(bot.position.clone()); spin = 1; }
      }
      // Scout: hold Space while falling to glide on paper wings
      flying = false;
      gliding = wr.kit === 'scout' && keys.has('Space') && !grounded && player.velocity.y < 0;
      if (gliding) player.velocity.y = Math.max(player.velocity.y, -0.32);
      // Melee plunge / Heavy stomp from the air (hop up, then slam down where you're looking)
      if (plunge) {
        if (plunge.phase === 'up') { plunge.t -= dt; if (plunge.t <= 0) plunge.phase = 'down'; }
        else if (grounded) { slam(); plunge = null; }
        else { const f = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw)); player.velocity.set(f.x * 1.3, -FALL_MAX, f.z * 1.3); plunge.t += dt; if (plunge.t > 2) plunge = null; }
      }
      if (!grounded && wish.lengthSq() > 0.1) {   // ledge assist
        const fx = player.position.x + wish.x * 0.06, fz = player.position.z + wish.z * 0.06;
        ledgeRay.reset();
        if (world.raycastClosest(new CANNON.Vec3(fx, feet + 0.075, fz), new CANNON.Vec3(fx, feet - 0.005, fz), { collisionFilterMask: G.WORLD | G.RIG | G.LEAF, skipBackfaces: true }, ledgeRay) && ledgeRay.hitNormalWorld.y > 0.7) {
          const lift = ledgeRay.hitPointWorld.y - feet;
          if (lift > 0.005 && lift < 0.075 && player.velocity.y < 1.2) player.velocity.y = Math.max(player.velocity.y, Math.sqrt(2 * G_UP * (lift + 0.015)));
        }
      }
      // grab a zipline, a climbing cord, or a prop
      const look = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
      const startZip = zn => { const s = look.dot(zn.z.dir) >= 0 ? 1 : -1; zip = { z: zn.z, t: zn.t, s, v: Math.max(0.6, Math.hypot(player.velocity.x, player.velocity.z)) }; player.collisionResponse = false; };
      if (grabQ) {
        const hands = new THREE.Vector3(player.position.x, feet + 0.17, player.position.z), zn = !held && zipNear(hands), cn = !held && !zn && climbNear();
        const dn = !held && !zn && !cn && doorNear(hands), gb = dn && findGrab();
        if (zn) startZip(zn);
        else if (cn) { climb = cn; player.collisionResponse = false; }
        else if (dn && !(gb && (dn.ghost || gb.dist < dn.dist - 0.04))) { const d = dn.door; d.target = d.target ? 0 : d.open; toast(d.target ? 'Door open' : 'Door closed', 700); }
        else grab();
      } else if (!grounded && !held && player.velocity.y < 0.5 && regrabT <= 0) {   // jumping into a line grabs it too
        const zn = zipNear(new THREE.Vector3(player.position.x, feet + 0.17, player.position.z));
        if (zn) startZip(zn);
        else { const cn = climbNear(); if (cn) { climb = cn; player.collisionResponse = false; } }
      }
      // stomp
      if (!grounded && player.velocity.y < -0.4) for (const a of ants) {
        if (!a.alive) continue;
        const c = a.center(), dh = Math.hypot(c.x - player.position.x, c.z - player.position.z), top = c.y + 0.012 * a.scale;
        if (dh < R + a.radius && feet - top < 0.03 && feet - top > -0.03) { hurt(a, 2 * stompMul); player.velocity.y = 1.9; squash = 0.35; puff(bot.position.clone(), 0xffb08a); break; }
      }
    }
    if (fireQ && held) { throwHeld(); fireQ = false; }
    if (abilQ) useAbility('q');
    if (abilS) useAbility('s');
    if (meleeQ) poke();
    updateWeapons(dt, true);
    jumpQ = grabQ = fireQ = abilQ = abilS = meleeQ = false;
    if (player.position.y < -3) teleport(0);
  } else { updateWeapons(dt, false); jumpQ = grabQ = fireQ = abilQ = abilS = meleeQ = false; flying = gliding = false; }
  if (!grounded && !zip && !climb) airVy = player.velocity.y;
  prevGrounded = grounded;
  regrabT = Math.max(0, regrabT - dt); if (typeof document !== 'undefined' && document.getElementById) updateCombatHud(dt);
  if (!active) firing = false;

  updateDoors(dt);
  world.step(1 / 90, dt, 9);
  while (pendingShatter.length) shatter(pendingShatter.pop());
  while (pendingRemove.length) world.removeBody(pendingRemove.pop());
  updateHeld();
  for (const d of dynamics) { d.mesh.position.copy(d.body.position); d.mesh.quaternion.copy(d.body.quaternion); }
  for (const r of rigs) { r.group.position.copy(r.body.position); r.group.quaternion.copy(r.body.quaternion); }
  for (let i = shards.length - 1; i >= 0; i--) {
    const s = shards[i]; s.life -= dt; s.m.position.copy(s.b.position); s.m.quaternion.copy(s.b.quaternion);
    if (s.life < 0) { scene.remove(s.m); world.removeBody(s.b); shards.splice(i, 1); }
  }
  for (let i = puffs.length - 1; i >= 0; i--) {
    const p = puffs[i]; p.life -= dt; const k = 1 - p.life / 0.35;
    p.m.scale.setScalar(p.size * (1 + k * 4)); p.m.material.opacity = 0.8 * (1 - k);
    if (p.life <= 0) { scene.remove(p.m); p.m.material.dispose(); puffs.splice(i, 1); }
  }
  if (playing) {
    if (TM.netRole !== 'client') { if (game.state !== 'mode' || (TM.mode && TM.mode.usesAnts)) updateWave(dt); updateAnts(dt); }
    updateHealth(dt);
    if (game.state === 'mode' && TM.mode) { const fn = TM.netRole === 'client' ? TM.mode.clientUpdate : TM.mode.update; if (fn) { try { fn.call(TM.mode, dt); } catch (e) { console.error('mode update', e); } } }
  }
  TM.emit('frame', dt, simTime);
  updateProjectiles(dt); updateAbilities(dt); updateTargets(dt, simTime); updateHud(dt); updateArrows(dt);
  if (fan) { fan.group.position.copy(fan.body.position); fan.group.quaternion.copy(fan.body.quaternion); }

  // --- robot pose ---
  const feetY = player.position.y - HALF, hv = Math.hypot(player.velocity.x, player.velocity.z);
  bot.position.set(player.position.x, feetY, player.position.z);
  if (hv > 0.05 && !zip && !grap && fireCd <= 0.15 && dashT <= 0) { const target = Math.atan2(-player.velocity.x, -player.velocity.z); let dA = target - facing; dA = Math.atan2(Math.sin(dA), Math.cos(dA)); facing += dA * Math.min(1, dt * 12); }
  spin = Math.max(0, spin - dt * 2.5);
  bot.rotation.y = facing + (spin > 0 ? (1 - spin) * Math.PI * 2 : 0);
  phase += dt * hv * 55;
  squash *= Math.exp(-dt * 10);
  const bob = groundedNow ? Math.abs(Math.sin(phase)) * 0.006 * Math.min(1, hv / 0.5) : 0;
  botBody.position.y = bob; botBody.scale.set(1 + squash * 0.35, 1 - squash * 0.45, 1 + squash * 0.35);
  botFeet.forEach((f, i) => { f.position.z = 0.002 + (groundedNow ? Math.sin(phase + i * Math.PI) * 0.012 * Math.min(1, hv / 0.5) : 0.006); });
  const armsUp = held || zip || climb, w = WEAPONS[current];
  swingT = Math.max(0, swingT - dt);
  const aimX = Math.PI / 2 + THREE.MathUtils.clamp(pitch, -0.9, 0.9) * 0.85, poking = pickT > 0, ps = poking ? 1 - pickT / PICK.swing : 0;
  const gun = !armsUp && w.id !== 'sword', SW = GUN.sword.swing, k12 = Math.min(1, dt * (swingT > 0 || poking ? 40 : 12));
  botArms.forEach((a, i) => {
    let tz = armsUp ? (i ? 2.6 : -2.6) : (i ? 0.2 : -0.2), tx = 0;
    if (gun) {   // guns level with the view; the left hand reaches across to the foregrip (the bow hand draws the string)
      if (i) { tx = aimX; tz = 0.12; }
      else if (w.id === 'bow') { tx = aimX - 0.15; tz = 0.35 + bowCharge * 0.3; }
      else { tx = aimX - 0.05; tz = 0.55; }
    }
    if (i === 1 && !armsUp && w.id === 'sword') {
      if (swingT > 0) { tx = 0.6 + (1 - swingT / SW) * 1.6; tz = 1.4 - (1 - swingT / SW) * 2.2; }
      else if (guarding) { tx = 1.25; tz = -0.45; }
      else { tx = 0.5; tz = 0.35; }   // greatsword resting over the shoulder
    }
    if (i === 1 && poking && !armsUp) { tx = 1.1 + ps * 0.5; tz = 0.9 - ps * 1.9; }   // toothpick slash, right to left
    if (grap || flying) { tz = i ? 2.4 : -2.4; }
    if (climb) tz += Math.sin(phase + i * Math.PI) * 0.3;
    a.rotation.z = THREE.MathUtils.lerp(a.rotation.z, tz, k12);
    a.rotation.x = THREE.MathUtils.lerp(a.rotation.x, tx, k12);
  });
  gear.sword.rotation.x = THREE.MathUtils.lerp(gear.sword.rotation.x, swingT > 0 ? -Math.PI / 2 : guarding ? -0.2 : SWORD_REST, Math.min(1, dt * (swingT > 0 ? 30 : 10)));
  const showGear = k => !held && !zip && !climb && w.id === k && w.lvl > 0 && hp.down <= 0;
  const swordUp = poking || (swordOut && !held && !zip && !climb && hp.down <= 0);
  for (const [k, g] of Object.entries(gear)) g.visible = showGear(k) && !swordUp;
  pickGear.visible = swordUp && !armsUp; myBot.hipSword.visible = !swordUp;
  gear.bow.userData.model.userData.setDraw(bowCharge / GUN.bow.charge);
  recoil = Math.max(0, recoil - dt * 6);
  for (const [k, g] of Object.entries(fpGear)) {
    g.visible = !viewThird() && !zoomed && showGear(k) && !swordUp;
    if (!g.visible) continue;
    const ads = aimK, bobA = groundedNow ? Math.sin(phase) * 0.0015 * Math.min(1, hv / 0.5) * (1 - 0.8 * ads) : 0;
    g.position.copy(FP_REST[k]).lerp(FP_ADS[k], ads).add(new THREE.Vector3(bobA, -Math.abs(bobA), recoil * 0.012 * (1 - 0.5 * ads)));
    if (k === 'sword') {
      const s = swingT > 0 ? 1 - swingT / GUN.sword.swing : 0;   // swing from upper right to lower left
      if (swingT > 0) { g.rotation.set(0.9 - Math.sin(s * Math.PI) * 0.6, 0.3 - s * 0.6, 0.9 - s * 2.4); g.position.x -= s * 0.05; }
      else if (guarding) { g.rotation.set(0.3, 0, 1.45); g.position.set(0.012, -0.03, -0.07); }
      else g.rotation.set(0.85, 0.1, 0.25);
    } else g.rotation.set(recoil * 0.25 * (1 - 0.6 * ads) - (k === 'bow' ? bowCharge * 0.15 * (1 - ads) : 0), 0, k === 'bow' ? 0.3 * (1 - ads) : 0);
    if (k === 'bow') { g.position.z += bowCharge * 0.012; g.userData.model.userData.setDraw(bowCharge / GUN.bow.charge); }
  }
  fpPick.visible = swordUp && !viewThird() && !zoomed;
  if (fpPick.visible) { fpPick.position.set(0.035 - ps * 0.06, -0.028 + Math.sin(ps * Math.PI) * 0.008, -0.055 - Math.sin(ps * Math.PI) * 0.015); fpPick.rotation.set(0.35, 0.5 - ps * 1.0, 0.9 - ps * 2.0); }
  if (swoosh.visible) { swoosh.userData.t -= dt; swooshMat.opacity = Math.max(0, swoosh.userData.t / 0.15) * 0.5; if (swoosh.userData.t <= 0) swoosh.visible = false; }
  botTip.position.x = -Math.sin(phase) * 0.002 * Math.min(1, hv);
  bot.visible = viewThird() && !TM.hideSelf;   // hideSelf: a mode swapped the robot for something else (disguise)

  // --- camera ---
  // third person: the camera looks over the right shoulder from just above the head, so the crosshair sits clear of the character;
  // right-mouse aim swings it further over the shoulder and in closer
  const vT = viewThird(), eye = new THREE.Vector3(player.position.x, feetY + (vT ? 0.152 : EYE), player.position.z);
  if (vT) eye.add(new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw)).multiplyScalar(0.048 + 0.06 * aimK)).y += 0.006 * aimK;
  if (!playing && game.state === 'roam') yaw += dt * 0.08;
  if (vT) {
    const f = new THREE.Vector3(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
    let dist = 0.42 - 0.15 * aimK;
    camRay.reset();
    if (world.raycastClosest(cv(eye), cv(eye.clone().addScaledVector(f, -dist)), { collisionFilterMask: G.WORLD, skipBackfaces: true }, camRay))
      dist = Math.max(0.06, camRay.distance - 0.025);
    camDist += (dist - camDist) * Math.min(1, dt * (dist < camDist ? 30 : 6));
    camera.position.copy(eye).addScaledVector(f, -camDist);
  } else camera.position.copy(eye);
  camera.rotation.set(pitch, yaw, 0);
  if (TM.noRender) { requestAnimationFrame(frame); return; }   // headless tests: simulate only
  if (quality === 'high' && composer) {
    try { composer.render(dt); } catch (e) { console.error('High graphics failed, using Low', e); composer = null; applyQuality('low'); renderer.render(scene, camera); }
  } else renderer.render(scene, camera);
  // if High can't hold ~30 fps while playing, drop to Low automatically
  if (playing && quality === 'high') {
    perf.t += dt; perf.n++;
    // High eases off in steps before giving up: sharpness, then ambient shadows, then Low (each after ~7 s of slow frames)
    if (perf.t > 2.5) { const fps = perf.n / perf.t; perf.slow = fps < 24 ? perf.slow + 1 : 0; perf.t = 0; perf.n = 0;
      if (perf.slow >= 3 && quality === 'high') { perf.slow = 0;
        if (!perf.lowRes && devicePixelRatio > 1) { perf.lowRes = true; resize(); toast('High graphics: lowered sharpness to keep it smooth', 2200); }
        else if (gtao && gtao.enabled) { gtao.enabled = false; toast('High graphics: turned off soft shadows to keep it smooth', 2200); }
        else { applyQuality('low'); toast('High graphics is too heavy right now, switched to Low (Settings to change)', 3500); } } }
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// debug hook for screenshots: __view([x, y, z, yawDeg, pitchDeg, third])  (Unity-style coords)
if (typeof window !== 'undefined') window.__view = v => {
  const p = toV([v[0], v[1], v[2]]); player.position.set(p.x, p.y, p.z); player.velocity.set(0, 0, 0);
  yaw = THREE.MathUtils.degToRad(-(v[3] || 0)); pitch = THREE.MathUtils.degToRad(v[4] || 0); if (v[5] !== undefined) third = !!v[5];
};
if (typeof window !== 'undefined') window.__doors = (open = true) => doors.forEach(d => d.target = open ? d.open : 0);

// ---------------- TM: live state for the modules ----------------
Object.assign(TM, {
  ants, spawnAnt, hurt, killAnt, makeAntMesh, ANT_TYPES, orientAnt, game, startWave, waveConfig, clearAnts, resetTargets, newGame, lose, tgt,
  player, HALF, R, teleport, damagePlayer, hp, spawns, rigs, doors, projectiles, ziplines, climbs, puff, spark, WEAPONS, buildBar, showHud,
  makeBotMesh, myBot, lockPointer, applyQuality,
  // characters (roles): GUN/ABIL tables, per-character state, abilities, player level/XP; TM.input drives them in tests and touch
  GUN, ABIL, kst, setKit, useAbility, walls, showKitPicker, upgradeOptions, LV, PICK, AIMZ, WMODEL, roleIcon, poke, healAt, makeTurret, turrets,
  xp: { info: () => xpInfo(), add: n => addXP(n), unlocked: i => unlocked(i), bar: el => xpBar(el), reset() { xpTotal = 0; xpGame = 0; try { localStorage.removeItem(XP_KEY); } catch {} } },
  placeWall, placeDecoy, placeTurret: (p, yaw, t, owner = 'remote') => makeTurret(p, yaw, t, owner), explode, knockAnt, xDecoys, handPos: () => handPos(), aimPoint: () => aimPoint(),
  input: { fire(down) { if (down) { fireQ = true; fireHeld = true; } else fireHeld = false; }, q() { abilQ = true; }, melee() { swordOut = !swordOut; }, shift(down) { if (down) { abilS = true; keys.add('ShiftLeft'); } else keys.delete('ShiftLeft'); }, zoom(on) { zoomHeld = !!on; }, space(down) { if (down) { jumpQ = true; keys.add('Space'); } else keys.delete('Space'); } },
});
Object.defineProperties(TM, {
  playing: { get: () => playing, set: v => { playing = v; } },
  yaw: { get: () => yaw, set: v => { yaw = v; } }, pitch: { get: () => pitch, set: v => { pitch = v; } },
  facing: { get: () => facing }, third: { get: () => third, set: v => { third = v; } },
  held: { get: () => held }, zip: { get: () => zip }, climb: { get: () => climb }, grounded: { get: () => groundedNow },
  current: { get: () => current, set: v => { current = v; } }, quality: { get: () => quality }, simTime: { get: () => simTime },
  keys: { get: () => keys },
  kit: { get: () => WEAPONS[current] }, decoy: { get: () => decoy }, grap: { get: () => grap }, flying: { get: () => flying }, gliding: { get: () => gliding },
  swordOut: { get: () => swordOut, set: v => { swordOut = !!v; } },
  pickCd: { get: () => pickCd },
  flyFuel: { get: () => flyFuel }, zoomed: { get: () => zoomed }, plunge: { get: () => plunge }, bowCharge: { get: () => bowCharge },
});
// what the local robot looks like right now (three coords), for multiplayer
TM.localPose = () => ({ p: [player.position.x, player.position.y, player.position.z], f: facing, v: Math.hypot(player.velocity.x, player.velocity.z),
  vel: [player.velocity.x, player.velocity.y, player.velocity.z], air: !groundedNow, held: !!held, zip: !!zip, climb: !!climb,
  weapon: WEAPONS[current].id, firing, swing: swingT > 0, poke: pickT > 0, down: hp.down > 0, hidden: false });
applySettings();
// optional modules: modes, menu, multiplayer (each fails soft so the game still runs)
for (const [path, label] of [['./modes/index.js', 'modes'], ['./ui/menu.js', 'menu'], ['./net.js', 'net']]) {
  try { const m = await import(path); if (m.init) await m.init(TM); } catch (e) { console.error(label + ' module failed', e); }
}
// a menu choice that needed a different room reloads the page; start what was picked
try {
  const pend = JSON.parse(sessionStorage.getItem('tinyme-pending') || 'null');
  if (pend && (!pend.room || pend.room === PACK)) { sessionStorage.removeItem('tinyme-pending'); TM.emit('pending', pend); if (!pend.deferred) TM.start(pend.mode, { ...(pend.opts || {}), noLock: true, pickKit: true }); }
} catch {}
TM.ready = true; TM.emit('ready');
