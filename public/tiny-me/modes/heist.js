// Heist (solo / co-op): sneak the grinder off the bookshelf and out the hallway. A big guard bug walks a loop with a
// vision cone; while it sees you a meter fills (fast if you hold the loot, slower otherwise, and it stops to stare:
// that's how a teammate distracts it). Full meter = caught. Under furniture (shadows) it only sees you up close.
// Stars: escaped, fast (under par), never spotted. Rooms without heist data: loot on a high reachable spot, exit = where you started.
import { roomData, surfaces, spread, snap, players, inMatch, place, fmt, disposeAll, end, myId, makeBeacon, setWeapons } from './lib.js';
import { gridPath, los, floorPts } from './bots.js';

export default function (TM) {
  const { THREE, CANNON, G } = TM;
  let S = null, objs = [];
  const pk = v => [v.x, v.y, -v.z];
  function layout() {
    const D = roomData(TM).heist || {}, out = { par: D.par || 70, exitR: D.exitR || 0.3 };
    const g = TM.dynamics.find(d => /grinder/i.test(d.name || ''));
    if (g) { out.real = g; out.loot = snap(TM, pk(g.mesh.position), 0.05, 0.3); }
    else { const s = surfaces(TM).pts.filter(p => p[1] > 0.3 && p[1] < 0.9); out.loot = s.length ? TM.pick(s) : TM.pick(floorPts(TM)); }
    out.start = D.start ? snap(TM, D.start) : snap(TM, TM.spawns[0].slice(0, 3));
    out.exit = D.exit ? snap(TM, D.exit) : out.start.slice();
    if (!D.exit) { const far = floorPts(TM).filter(p => Math.hypot(p[0] - out.loot[0], p[2] - out.loot[2]) > 1.5); if (far.length) out.exit = TM.pick(far); }
    let route = D.route ? D.route.map(p => snap(TM, p)) : null;
    if (!route) {   // a loop around the loot
      const near = floorPts(TM).filter(p => { const d = Math.hypot(p[0] - out.loot[0], p[2] - out.loot[2]); return d > 0.5 && d < 2.0; });
      route = spread(near.length ? near : floorPts(TM), 5, 0.8);
      const c = out.loot; route.sort((a, b) => Math.atan2(a[2] - c[2], a[0] - c[0]) - Math.atan2(b[2] - c[2], b[0] - c[0]));
    }
    // the guard's full walk: floor paths between the waypoints
    out.walk = [];
    for (let i = 0; i < route.length; i++) out.walk.push(...gridPath(TM, route[i], route[(i + 1) % route.length]).map(p => [p[0], 0, p[2]]));
    return out;
  }
  function coneMesh() {
    const geo = new THREE.CircleGeometry(1.4, 24, -0.6, 1.2).rotateX(-Math.PI / 2);
    const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0xffd24a, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide }));
    TM.scene.add(m); objs.push(m); return m;
  }
  const mode = {
    id: 'heist', name: 'Heist', icon: '🕵️', kind: 'coop', badges: ['solo', 'coop'], minPlayers: 1, maxPlayers: 4,
    blurb: 'Steal the grinder off the bookshelf and sneak it out the hallway. A guard bug patrols with a vision cone; hide behind the couch and in shadows. Co-op: one distracts, one grabs.',
    options: [{ key: 'diff', label: 'Guard', choices: [['Sleepy', 0.75], ['Alert', 1], ['Paranoid', 1.3]], def: 1 }],
    debug: () => S,
    start(opts = {}) {
      const L = layout(), diff = opts.diff || 1;
      S = { ...L, diff, coop: inMatch(TM), t: 0, time: 240, meter: 0, maxM: 0, by: null, lootPos: L.loot.slice(), done: false, gi: 0, gpos: L.walk[0].slice(), gf: 0, stare: 0 };
      if (L.real) { L.real.mesh.visible = false; S.realColl = L.real.body.collisionResponse; L.real.body.collisionResponse = false; }
      // loot: a teal grinder copy with a glow
      const g = new THREE.Group(), mat = new THREE.MeshStandardMaterial({ color: 0x1a9e9e, roughness: 0.35, metalness: 0.4, emissive: 0x0a3a3a });
      const body = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, 0.045, 18), mat); body.position.y = 0.0225; g.add(body);
      const glow = new THREE.Mesh(new THREE.SphereGeometry(0.05, 16, 10), new THREE.MeshBasicMaterial({ color: 0x7ff0e0, transparent: true, opacity: 0.15, depthWrite: false })); glow.position.y = 0.025; g.add(glow);
      TM.scene.add(g); objs.push(g); S.lootM = g;
      S.exitM = makeBeacon(TM, 0x7bd36a); S.exitM.position.copy(TM.toV(L.exit)); S.exitM.scale.setScalar(L.exitR / 0.065); objs.push(S.exitM);
      const a = TM.makeAntMesh('brute'); a.g.scale.setScalar(2.2); TM.scene.add(a.g); objs.push(a.g); S.guard = a;
      S.cone = coneMesh();
      setWeapons(TM, [1, 0, 0]); TM.noFire = true;   // no shooting the guard: it's a heist
      place(TM, L.start);
      TM.toast('Grab the grinder and get it out the hallway. Stay out of the yellow cone!', 3000);
    },
    seen(p, isCarrier) {   // p: three Vector3 (body centre)
      const eye = TM.toV([S.gpos[0], 0.14, S.gpos[2]]), d = p.clone().sub(eye), L = Math.hypot(d.x, d.z);
      const res = new CANNON.RaycastResult(); let range = 1.4 * S.diff;
      if (TM.world.raycastClosest(new CANNON.Vec3(p.x, p.y + 0.05, p.z), new CANNON.Vec3(p.x, p.y + 0.7, p.z), { collisionFilterMask: G.WORLD | G.RIG }, res)) range *= 0.4;   // under something: in shadow
      if (L > range) return 0;
      const f = S.gf, ang = (-Math.sin(f) * d.x - Math.cos(f) * d.z) / (L || 1);
      if (ang < Math.cos(0.6) && L > 0.12) return 0;
      if (!los(TM, eye, p)) return 0;
      return (isCarrier ? 0.9 : 0.3) * (1.2 - L / range) * S.diff;
    },
    update(dt) {
      if (!S || S.done) return;
      S.t += dt;
      const ps = players(TM);
      // loot: touch to pick up; follows the carrier
      if (!S.by) for (const p of ps) { const q = [p.pose.p[0], p.pose.p[1] - TM.HALF, -p.pose.p[2]]; if (Math.hypot(q[0] - S.lootPos[0], q[2] - S.lootPos[2]) < 0.1 && Math.abs(q[1] - S.lootPos[1]) < 0.15) { S.by = p.id; TM.toast(`${p.me ? 'You' : p.name} grabbed the grinder! Out the hallway!`, 2000); } }
      const carrier = ps.find(p => p.id === S.by);
      if (S.by && !carrier) S.by = null;
      if (carrier) S.lootPos = [carrier.pose.p[0], carrier.pose.p[1] - TM.HALF, -carrier.pose.p[2]];
      TM.speedMul = S.by === myId(TM) ? 0.8 : 1;
      // guard: walk the loop, or stop and stare at whoever it half-sees
      let fill = 0, who = null;
      if (S.t > 3) for (const p of ps) { const v = this.seen(new THREE.Vector3(...p.pose.p), p.id === S.by); if (v > fill) { fill = v; who = p; } }
      if (who) { S.stare = 1.2; S.look = [who.pose.p[0], -who.pose.p[2]]; }
      if (S.stare > 0) {
        S.stare -= dt; const want = Math.atan2(-(S.look[0] - S.gpos[0]), S.look[1] - S.gpos[2]);
        let d = want - S.gf; d = Math.atan2(Math.sin(d), Math.cos(d)); S.gf += d * Math.min(1, dt * 3);
      } else {
        const t = S.walk[S.gi], dx = t[0] - S.gpos[0], dz = t[2] - S.gpos[2], dl = Math.hypot(dx, dz);
        if (dl < 0.03) S.gi = (S.gi + 1) % S.walk.length;
        else { const s = Math.min(dl, 0.28 * S.diff * dt); S.gpos[0] += dx / dl * s; S.gpos[2] += dz / dl * s; const want = Math.atan2(-dx, dz); let d = want - S.gf; d = Math.atan2(Math.sin(d), Math.cos(d)); S.gf += d * Math.min(1, dt * 5); }
      }
      S.meter = Math.max(0, Math.min(1, S.meter + (fill > 0 ? fill * dt : -0.12 * dt)));
      S.maxM = Math.max(S.maxM, S.meter);
      this.visual();
      if (S.meter >= 1) { S.over = { win: false, title: 'Caught!', sub: 'The guard bug saw too much. Stay in the shadows and out of the cone.' }; return this.endMatch(S.over); }
      if (carrier && Math.hypot(S.lootPos[0] - S.exit[0], S.lootPos[2] - S.exit[2]) < S.exitR) {
        const stars = 1 + (S.t <= S.par ? 1 : 0) + (S.maxM < 0.2 ? 1 : 0);
        S.over = { win: true, stars, title: 'Clean getaway!', sub: `Out in ${fmt(S.t)} (par ${S.par} s). ${S.maxM < 0.2 ? 'Never spotted.' : `Got spotted (${Math.round(S.maxM * 100)}% alert).`}` };
        return this.endMatch(S.over);
      }
      if (S.t >= S.time) { S.over = { win: false, title: 'Too slow', sub: 'Time ran out before you got the grinder out.' }; this.endMatch(S.over); }
    },
    visual() {
      S.lootM.position.copy(TM.toV(S.by ? [S.lootPos[0], S.lootPos[1] + 0.16, S.lootPos[2]] : S.lootPos));
      const a = S.guard; a.g.position.copy(TM.toV(S.gpos)); a.g.rotation.y = S.gf + Math.PI;
      const ph = TM.simTime * 9; a.legs.forEach((l, k) => { l.rotation.y = l.userData.base + Math.sin(ph + (k % 2 ? Math.PI : 0) + Math.floor(k / 2) * 2.1) * (S.stare > 0 ? 0.05 : 0.3); });
      S.cone.position.copy(TM.toV([S.gpos[0], 0.012, S.gpos[2]])); S.cone.rotation.y = S.gf + Math.PI / 2; S.cone.scale.setScalar(S.diff);
      S.cone.material.color.setHex(S.meter > 0.5 ? 0xe0533b : S.meter > 0.05 ? 0xffa040 : 0xffd24a); S.cone.material.opacity = 0.14 + S.meter * 0.2;
    },
    endMatch(o) { S.done = true; end(TM, { win: o.win, title: o.title, sub: o.sub, stars: o.stars || 0 }); },
    clientUpdate(dt) { if (S && !S.done) { S.t += dt; this.visual(); } },
    getState() { return S && S.coop ? { t: +S.t.toFixed(1), m: +S.meter.toFixed(2), by: S.by, l: S.lootPos.map(v => +v.toFixed(2)), g: [+S.gpos[0].toFixed(2), +S.gpos[2].toFixed(2), +S.gf.toFixed(2)], st: +S.stare.toFixed(1), over: S.over || null } : null; },
    setState(s) {
      if (!S || !s) return;
      Object.assign(S, { t: s.t, meter: s.m, by: s.by, lootPos: s.l, stare: s.st }); S.gpos[0] = s.g[0]; S.gpos[2] = s.g[1]; S.gf = s.g[2];
      TM.speedMul = S.by === myId(TM) ? 0.8 : 1;
      if (s.over && !S.done) this.endMatch(s.over);
    },
    hud() {
      if (!S) return {};
      const mine = S.by === myId(TM);
      return { title: `Heist · ${fmt(S.t)} (par ${S.par}s)`, goal: `${mine ? 'You have it! Get to the green exit' : S.by ? 'Cover the carrier, distract the guard' : 'Grab the grinder'} · Alert ${Math.round(S.meter * 100)}%`, frac: 1 - S.meter, color: S.meter > 0.5 ? '#e0533b' : '#7bd36a' };
    },
    stop() {
      if (S && S.real) { S.real.mesh.visible = true; S.real.body.collisionResponse = S.realColl; }
      TM.speedMul = 1; TM.noFire = false;
      disposeAll(TM, objs); S = null;
    },
  };
  TM.registerMode(mode);
}
