// Playground toys (owned by the Playground agent). Contract: see the TM API comment at the top of core.js.
// register(TM) runs before the room's parts are built and returns part handlers: [{ tag: 'spin:', build(name, parts) }].
// Per-frame toy logic: TM.on('frame', (dt, now) => ...).
//
// Toys:
//   spin:<Name>   swivel-chair tops. GAME.spinners = [{ name, center:[x,z], seatY, radius }]. The tagged parts become one kinematic
//                 body turning around a vertical axis. E next to the chair (or on it) kicks it; landing on it nudges it; friction slows
//                 it down. A robot standing on the seat rides around; spin fast and it slides out and gets flung off (Space = slingshot).
//   GAME.toys entries (data only, built here):
//     { kind: 'cap', pos:[x,y,z], hint? }          golden bottle cap collectible (HUD counter, remembered per room in localStorage)
//     { kind: 'secret', pos:[x,y,z], r, name }      secret spot: a toast the first time you get there (counts on the HUD too)
//     { kind: 'tramp', pos:[x,y,z], r, power? }      mini trampoline, pos = center of the top; power = launch speed (m/s, default 3.2)
// State for multiplayer: TM.toys.getState() / setState(s) (spinner angles + speeds); collectibles are per player.

export function register(TM) {
  const { THREE, CANNON, scene, world, G, toV } = TM;
  const spinners = [], caps = [], secrets = [], tramps = [];
  const GAME = TM.GAME || {};
  const KEY = 'tinyme-found-' + TM.PACK;
  let found = {};
  try { found = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch {}
  const saveFound = () => { try { localStorage.setItem(KEY, JSON.stringify(found)); } catch {} };
  const ray = new CANNON.RaycastResult();
  const under = () => {   // the body right under the robot's feet (null if none)
    const P = TM.player; if (!P) return null;
    ray.reset();
    world.raycastClosest(P.position, new CANNON.Vec3(P.position.x, P.position.y - TM.HALF - 0.015, P.position.z),
      { collisionFilterMask: G.WORLD | G.RIG, skipBackfaces: true }, ray);
    return ray.hasHit ? ray.body : null;
  };

  // ---------------- swivel chairs ----------------
  function buildSpinner(name, parts) {
    const cfg = (GAME.spinners || []).find(s => s.name === name) || {};
    let cx, cz;
    if (cfg.center) { cx = cfg.center[0]; cz = cfg.center[1]; }
    else { cx = parts.reduce((s, p) => s + p.pos[0], 0) / parts.length; cz = parts.reduce((s, p) => s + p.pos[2], 0) / parts.length; }
    const pivot = new THREE.Group(); pivot.position.copy(toV([cx, 0, cz])); scene.add(pivot);
    const body = new CANNON.Body({ mass: 0, type: CANNON.Body.KINEMATIC, material: TM.WM, collisionFilterGroup: G.WORLD,
      collisionFilterMask: G.PLAYER | G.WORLD | G.PROJ | G.RIG | G.SHARD });
    body.position.set(pivot.position.x, 0, pivot.position.z);
    for (const p of parts) {
      const m = TM.partMesh(p); m.position.sub(pivot.position); pivot.add(m);
      const q = new CANNON.Quaternion(m.quaternion.x, m.quaternion.y, m.quaternion.z, m.quaternion.w);
      if (p.collider === 'box' && (p.kind === 'box' || p.kind === 'soft' || p.kind === 'book'))
        body.addShape(new CANNON.Box(new CANNON.Vec3(p.size[0] / 2, p.size[1] / 2, p.size[2] / 2)), TM.cv(m.position), q);
      else if (p.kind === 'lathe' && p.collider !== 'none') for (const sh of TM.latheShapes(p.profile).shapes) {
        const off = new THREE.Vector3(0, sh.y, 0).applyQuaternion(m.quaternion).add(m.position);
        body.addShape(sh.shape, TM.cv(off), q);
      }
      if (p.tags?.includes('bouncy')) body.bouncy = true;
    }
    if (body.shapes.length) world.addBody(body);
    const seatTop = cfg.seatY ?? Math.max(...parts.map(p => p.pos[1] + (p.kind === 'lathe' ? 0 : p.size[1] / 2)));
    const sp = { name, pivot, body, ang: 0, w: 0, center: pivot.position.clone(), seatY: seatTop, radius: cfg.radius || 0.3, rider: false, hinted: false };
    body.spinner = sp; spinners.push(sp);
  }
  const W_MAX = 14, KICK = 4.5;
  function kick(sp, dir) {
    sp.w = THREE.MathUtils.clamp(sp.w + dir * KICK, -W_MAX, W_MAX);
    TM.puff?.(new THREE.Vector3(sp.center.x, sp.seatY + 0.01, sp.center.z), 0xbfd4ff, 2.5);
    if (!sp.hinted) { sp.hinted = true; TM.toast(sp.rider ? 'Wheee! Press E again to go faster' : 'Spin! Hop on and press E to go faster', 1800); }
  }
  function spinnerNear() {
    const P = TM.player; if (!P) return null;
    const feet = P.position.y - TM.HALF;
    let best = null, bd = Infinity;
    for (const sp of spinners) {
      const d = Math.hypot(P.position.x - sp.center.x, P.position.z - sp.center.z);
      if (d < sp.radius + 0.14 && feet < sp.seatY + 0.35 && d < bd) { bd = d; best = sp; }
    }
    return best;
  }
  function onE() {
    if (!TM.playing || TM.held || TM.zip || TM.climb) return;
    const sp = spinnerNear(); if (!sp) return;
    const P = TM.player, rx = P.position.x - sp.center.x, rz = P.position.z - sp.center.z;
    const lx = -Math.sin(TM.yaw), lz = -Math.cos(TM.yaw);
    // push the side you're standing at in the direction you're looking (tangent of +w at r is (rz, -rx))
    let dir = Math.sign(lx * rz - lz * rx);
    if (sp.rider || Math.hypot(rx, rz) < 0.06 || !dir) dir = Math.sign(sp.w) || 1;
    kick(sp, dir);
  }
  if (typeof addEventListener !== 'undefined') {
    addEventListener('keydown', e => { if (e.code === 'KeyE' && !e.repeat) onE(); });
    const tg = document.getElementById && document.getElementById('tgrab'); if (tg) tg.addEventListener('touchstart', onE);
  }
  let lastVy = 0;
  TM.on('preFrame', dt => {
    for (const sp of spinners) {   // friction, then pose the body; the robot riding is moved after physics
      if (sp.ghostT > 0 && (sp.ghostT -= dt) <= 0) sp.body.collisionFilterMask |= G.PLAYER;
      const a = Math.abs(sp.w); if (a > 0) sp.w -= Math.sign(sp.w) * Math.min(a, (0.5 + 0.16 * a) * dt);
      sp.ang += sp.w * dt;
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), sp.ang);
      sp.body.quaternion.set(q.x, q.y, q.z, q.w); sp.body.angularVelocity.set(0, sp.w, 0);
      if (a > 0.05) for (const o of world.bodies) if (o.sleepState && o.prop && o.position.distanceTo(sp.body.position) < sp.radius + sp.seatY) o.wakeUp();
    }
  });
  function updateSpinners(dt) {
    const P = TM.player, below = under(), grounded = TM.grounded;
    for (const sp of spinners) {
      sp.pivot.quaternion.copy(sp.body.quaternion);
      const touching = !!(P && grounded && below === sp.body);
      if (touching) sp.offT = 0; else sp.offT = (sp.offT || 0) + dt;
      // little hops on the seat don't count as leaving it (keep riding for a moment); a real jump or sliding off the edge does
      const jumped = P && P.velocity.y > 0.3;
      const on = touching || (sp.rider && !jumped && sp.offT < 0.12 && P && P.position.y - TM.HALF > sp.seatY - 0.1);
      if (on) {
        if (!sp.rider && lastVy < -0.6) sp.w += (Math.sign(sp.w) || 1) * 1.5;   // landing on the seat nudges it
        const ang = sp.w * dt, ox = P.position.x - sp.center.x, oz = P.position.z - sp.center.z, c = Math.cos(ang), s = Math.sin(ang);
        P.position.x = sp.center.x + ox * c + oz * s; P.position.z = sp.center.z - ox * s + oz * c;
        // spin fast and you start sliding out (the robot's feet only grip about 7 m/s^2)
        const r = Math.hypot(ox, oz), cf = sp.w * sp.w * Math.max(r, 0.04);
        if (cf > 3 && r > 1e-3) { P.velocity.x += ox / r * cf * dt; P.velocity.z += oz / r * cf * dt; }
        sp.riderR = r; sp.riderO = [ox, oz];
      } else if (sp.rider && P && Math.abs(sp.w) > 2) {
        // just left the seat: keep the seat's speed (slingshot); jumping off adds lift
        const [ox, oz] = sp.riderO, r = Math.max(sp.riderR, 0.08), k = THREE.MathUtils.clamp(Math.abs(sp.w) * r, 0, 3.4);
        const tx = sp.w * oz, tz = -sp.w * ox, tl = Math.hypot(tx, tz) || 1, rl = Math.hypot(ox, oz) || 1;
        P.velocity.x += (tx / tl * 0.8 + ox / rl * 0.5) * k; P.velocity.z += (tz / tl * 0.8 + oz / rl * 0.5) * k;
        if (P.velocity.y > 0.3) P.velocity.y += Math.min(1.4, k * 0.45);
        if (k > 1.2) { sp.body.collisionFilterMask &= ~G.PLAYER; sp.ghostT = 0.35; }   // fly out over the chair back instead of smacking into it
        if (k > 1.5) { TM.puff?.(new THREE.Vector3(P.position.x, P.position.y, P.position.z), 0xbfd4ff, 1.5); TM.toast('Yeet!', 700); }
      }
      sp.rider = on;
    }
    if (P) lastVy = P.velocity.y;
  }

  // ---------------- collectibles, secret spots, trampolines ----------------
  const capMat = new THREE.MeshStandardMaterial({ color: 0xe8b84a, metalness: 0.85, roughness: 0.28, emissive: 0x7a5410, emissiveIntensity: 0.55 });
  const capGeo = (() => {   // crown cork: a short disc with a crimped skirt
    const pts = [];
    pts.push(new THREE.Vector2(0, 0.0055), new THREE.Vector2(0.0125, 0.0055), new THREE.Vector2(0.0135, 0.004));
    pts.push(new THREE.Vector2(0.0145, 0.0), new THREE.Vector2(0.0125, 0.0), new THREE.Vector2(0.0115, 0.004), new THREE.Vector2(0, 0.004));
    const g = new THREE.LatheGeometry(pts, 21); const pos = g.attributes.position;
    for (let i = 0; i < pos.count; i++) {   // crimp the skirt
      const x = pos.getX(i), z = pos.getZ(i), r = Math.hypot(x, z); if (r < 0.0128) continue;
      const k = 1 + 0.08 * Math.cos(Math.atan2(z, x) * 21); pos.setX(i, x * k); pos.setZ(i, z * k);
    }
    g.computeVertexNormals(); return g;
  })();
  const glowTex = (() => {
    if (typeof document === 'undefined' || !document.createElement) return null;
    const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d');
    const gr = x.createRadialGradient(32, 32, 0, 32, 32, 32); gr.addColorStop(0, 'rgba(255,220,120,0.9)'); gr.addColorStop(1, 'rgba(255,200,80,0)');
    x.fillStyle = gr; x.fillRect(0, 0, 64, 64); return new THREE.CanvasTexture(c);
  })();
  (GAME.toys || []).forEach((t, i) => {
    if (t.kind === 'cap') {
      const g = new THREE.Group(); g.position.copy(toV(t.pos)); scene.add(g);
      const m = new THREE.Mesh(capGeo, capMat); m.rotation.x = Math.PI / 2.4; m.castShadow = true; g.add(m);
      if (glowTex) { const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, depthWrite: false, transparent: true, opacity: 0.6 })); s.scale.setScalar(0.07); g.add(s); }
      const id = 'cap' + i; caps.push({ id, g, m, base: g.position.y, hint: t.hint || '', got: !!found[id] });
    } else if (t.kind === 'secret') {
      const id = 'secret:' + t.name; secrets.push({ id, p: toV(t.pos), r: t.r || 0.15, name: t.name, got: !!found[id] });
    } else if (t.kind === 'tramp') {
      const r = t.r || 0.07, c = toV(t.pos), g = new THREE.Group(); g.position.copy(c); scene.add(g);
      const rim = new THREE.Mesh(new THREE.TorusGeometry(r, r * 0.12, 8, 28), new THREE.MeshStandardMaterial({ color: t.color ?? 0x2f8fd8, roughness: 0.45 }));
      rim.rotation.x = Math.PI / 2; g.add(rim);
      const mat = new THREE.Mesh(new THREE.CircleGeometry(r * 0.92, 28), new THREE.MeshStandardMaterial({ color: 0x1b1d20, roughness: 0.8, side: THREE.DoubleSide }));
      mat.rotation.x = -Math.PI / 2; mat.position.y = -0.002; g.add(mat);
      const legM = new THREE.MeshStandardMaterial({ color: 0x9aa3ab, metalness: 0.6, roughness: 0.35 });
      const h = Math.max(0.01, c.y - (t.floorY ?? (t.pos[1] - 0.04)));
      for (let k = 0; k < 4; k++) {
        const a = k * Math.PI / 2 + Math.PI / 4, leg = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.05, r * 0.05, h, 6), legM);
        leg.position.set(Math.cos(a) * r * 0.85, -h / 2, Math.sin(a) * r * 0.85); g.add(leg);
      }
      g.traverse(o => { if (o.isMesh) o.castShadow = true; });
      const body = new CANNON.Body({ mass: 0, type: CANNON.Body.STATIC, material: TM.WM, collisionFilterGroup: G.WORLD, collisionFilterMask: G.PLAYER | G.WORLD | G.PROJ | G.RIG | G.SHARD });
      body.addShape(new CANNON.Cylinder(r * 1.05, r * 1.05, 0.012, 16), new CANNON.Vec3(0, -0.006, 0));
      body.position.set(c.x, c.y, c.z); body.tramp = t.power || 3.2; world.addBody(body);
      tramps.push({ g, body, mat, squash: 0 });
    }
  });
  const totalFind = caps.length + secrets.length;
  let hud = null;
  const nFound = () => caps.filter(c => c.got).length + secrets.filter(s => s.got).length;
  function ensureHud() {
    if (hud || !totalFind || typeof document === 'undefined' || !document.createElement) return;
    hud = document.createElement('div'); hud.className = 'hud pill'; hud.id = 'toyfind';
    hud.style.cssText = 'position:absolute;right:12px;top:12px;display:flex;align-items:center;gap:8px;pointer-events:none';
    hud.innerHTML = '<span style="display:inline-block;width:14px;height:14px;border-radius:50%;background:radial-gradient(circle at 35% 35%,#ffe9a8,#d79a2b 60%,#8a5a12);box-shadow:0 0 8px #ffcc5588"></span><span>Bottle caps <b id="toyfindN">0</b> / ' + caps.length + '</span>';
    document.body.appendChild(hud);
  }
  function updateHud() {
    ensureHud(); if (!hud) return;
    const roam = TM.playing && TM.game && TM.game.state === 'roam';
    hud.hidden = !roam; if (!roam) return;
    const tr = document.getElementById('tr'); hud.style.top = (tr && !tr.hidden ? tr.offsetHeight + 20 : 12) + 'px';
    const n = caps.filter(c => c.got).length, s = secrets.filter(x => x.got).length;
    hud.querySelector('#toyfindN').textContent = n;
    hud.title = `${s} / ${secrets.length} secret spots`;
    const extra = hud.querySelector('#toySecrets');
    if (secrets.length) {
      if (!extra) { const e = document.createElement('span'); e.id = 'toySecrets'; e.style.color = 'var(--muted)'; hud.appendChild(e); }
      hud.querySelector('#toySecrets').textContent = ` · secrets ${s} / ${secrets.length}`;
    }
  }
  let hudT = 0;
  function updateFinds(dt, now) {
    const roam = TM.game && TM.game.state === 'roam';
    for (const c of caps) {
      c.g.visible = roam && !c.got;
      if (!c.g.visible) continue;
      c.m.rotation.z = now * 2.2; c.g.position.y = c.base + Math.sin(now * 2.5 + c.base * 7) * 0.006;
    }
    hudT -= dt; if (hudT <= 0) { hudT = 0.25; updateHud(); }
    const P = TM.player; if (!P || !TM.playing || !roam) return;
    const p = new THREE.Vector3(P.position.x, P.position.y, P.position.z);
    for (const c of caps) {
      if (c.got) continue;
      if (c.g.position.distanceTo(p) < 0.095) {
        c.got = true; found[c.id] = 1; saveFound(); TM.puff?.(c.g.position.clone(), 0xffd36a, 1.6);
        const n = caps.filter(x => x.got).length;
        TM.toast(n === caps.length ? `All ${caps.length} bottle caps! You found every one.` : `Bottle cap ${n} / ${caps.length}`, 1500);
        TM.emit('collect', { kind: 'cap', id: c.id, n, total: caps.length }); hudT = 0;
      }
    }
    for (const s of secrets) {
      if (s.got || s.p.distanceTo(p) > s.r) continue;
      s.got = true; found[s.id] = 1; saveFound(); TM.toast('Secret spot: ' + s.name, 2200); TM.emit('collect', { kind: 'secret', id: s.id, name: s.name }); hudT = 0;
    }
  }
  function updateTramps(dt) {
    const P = TM.player;
    for (const t of tramps) { t.squash *= Math.exp(-dt * 9); t.mat.position.y = -0.002 - t.squash * 0.02; }
    if (!P || !TM.grounded || !TM.playing) return;
    const b = under();
    if (b && b.tramp && P.velocity.y <= 0.05) {
      const k = TM.keys && TM.keys.has('Space') ? 1.2 : 1;
      P.velocity.y = b.tramp * k;
      const t = tramps.find(x => x.body === b); if (t) t.squash = 1;
      TM.puff?.(new THREE.Vector3(P.position.x, P.position.y - TM.HALF, P.position.z), 0xa8e0ff, 1.4);
    }
  }

  TM.on('frame', (dt, now) => { updateSpinners(dt); updateTramps(dt); updateFinds(dt, now); });
  TM.toys = {
    spinners, caps, secrets, tramps, kick,
    getState: () => spinners.map(s => [+s.ang.toFixed(3), +s.w.toFixed(3)]),
    setState: st => (st || []).forEach((v, i) => { const s = spinners[i]; if (s) { s.ang = v[0]; s.w = v[1]; } }),
    resetFinds() { found = {}; saveFound(); caps.forEach(c => c.got = false); secrets.forEach(s => s.got = false); },
    found: nFound,
  };
  return [{ tag: 'spin:', build: buildSpinner }];
}
