// Ring run: a checkpoint race across the furniture. Solo time trial (stars vs par), or a PvP race for 2-4 robots.
import { roomData, surfaces, spread, snap, players, inMatch, send, place, fmt, makeRing, disposeAll, end, scoreboard, myId } from './lib.js';

export default function (TM) {
  const { THREE } = TM;
  let S = null, objs = [];
  function course() {
    const D = roomData(TM).race;
    if (D && D.points && D.points.length > 2) return { pts: D.points.map(p => snap(TM, p)), par: D.par };
    // no authored course: pick spread-out spots the robot can reach (floor + low furniture) and chain them
    const cand = surfaces(TM).pts.filter(p => p[1] < 0.8), pick = spread(cand, 9, 0.9);
    const sp = TM.spawns[0], out = [[sp[0], sp[1], sp[2]]], left = pick.slice();
    while (left.length) { const l = out[out.length - 1]; left.sort((a, b) => Math.hypot(a[0] - l[0], a[2] - l[2]) - Math.hypot(b[0] - l[0], b[2] - l[2])); out.push(left.shift()); }
    let len = 0; for (let i = 1; i < out.length; i++) len += Math.hypot(out[i][0] - out[i - 1][0], out[i][2] - out[i - 1][2]);
    return { pts: out, par: Math.round(len / 0.45 + out.length * 1.5) };
  }
  // rings are 0.11 m around their center: if furniture cuts through one, slide it to the nearest clear spot
  function clearSpot(p) {
    const { CANNON, G } = TM, res = new CANNON.RaycastResult(), m = { collisionFilterMask: G.WORLD | G.RIG };
    const hit = (x, y, z, dx, dy, dz) => { res.reset(); return TM.world.raycastClosest(new CANNON.Vec3(x, y, -z), new CANNON.Vec3(x + dx, y + dy, -(z + dz)), m, res); };
    const ok = (x, z) => { const y = p[1] + 0.11; if (hit(x, p[1] + 0.02, z, 0, 0.22, 0)) return false;
      for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4; if (hit(x, y, z, Math.cos(a) * 0.13, 0, Math.sin(a) * 0.13)) return false; } return true; };
    if (ok(p[0], p[2])) return p;
    for (let r = 0.04; r <= 0.4; r += 0.04) for (let k = 0; k < 12; k++) {
      const a = k * Math.PI / 6, x = p[0] + Math.cos(a) * r, z = p[2] + Math.sin(a) * r, q = snap(TM, [x, p[1], z], 0.05, 0.1);
      if (Math.abs(q[1] - p[1]) < 0.03 && ok(x, z)) return q;
    }
    return p;
  }
  const C = { next: 0x5aa3a8, after: 0xd0793a, finish: 0xffd24a };
  function paint() {
    S.rings.forEach((r, i) => {
      const k = i + 1, on = k === S.cp, soon = k === S.cp + 1, fin = k === S.pts.length - 1;
      r.visible = on || soon;
      const col = fin ? C.finish : on ? C.next : C.after;
      r.userData.mat.color.setHex(col); r.userData.mat.emissive.setHex(col); r.userData.mat.opacity = on ? 0.95 : 0.35;
      r.scale.setScalar(on ? 1 : 0.7);
    });
  }
  const mode = {
    id: 'race', name: 'Ring run', icon: '🏁', kind: 'any', badges: ['solo', 'pvp'], minPlayers: 1, maxPlayers: 4,
    blurb: 'Fly through the glowing rings in order: over the couch, across tables, under chairs. Beat par for 3 stars, or race your friends.',
    options: [{ key: 'laps', label: 'Laps', choices: [['1 lap', 1], ['2 laps', 2]], def: 1 }],
    debug: () => S,   // tests and QA: live mode state
    start(opts = {}) {
      const c = course(), laps = opts.laps || 1; c.pts = c.pts.map((p, i) => i ? clearSpot(p) : p);
      let pts = c.pts.slice(); for (let l = 1; l < laps; l++) pts = pts.concat(c.pts.slice(1), [c.pts[0]]);
      S = { pts, par: (opts.par || c.par || 40) * laps, t: 0, count: 3, cp: 1, done: false, fin: {}, prog: {}, firstFin: null, rings: [] };
      for (let i = 1; i < pts.length; i++) {
        const r = makeRing(TM, C.next, 0.11, 0.009), p = TM.toV(pts[i]), q = TM.toV(pts[Math.min(pts.length - 1, i + 1)]), b = TM.toV(pts[i - 1]);
        r.position.copy(p).add(new THREE.Vector3(0, 0.11, 0));
        const dir = (i < pts.length - 1 ? q.clone().sub(b) : p.clone().sub(b)).setY(0);
        r.rotation.y = Math.atan2(dir.x, dir.z); objs.push(r); S.rings.push(r);
      }
      place(TM, pts[0]);
      const d = TM.toV(pts[1]).sub(TM.toV(pts[0])); TM.yaw = Math.atan2(-d.x, -d.z);
      TM.frozen = true; paint();
      TM.toast('3', 900);
    },
    tick(dt, host) {
      if (!S || S.done) return;
      if (S.count > 0) {
        const c0 = Math.ceil(S.count); S.count -= dt; const c1 = Math.ceil(S.count);
        if (c1 !== c0) TM.toast(c1 > 0 ? String(c1) : 'Go!', 800);
        if (S.count <= 0) TM.frozen = false;
        return;
      }
      S.t += dt;
      const now = TM.simTime;
      for (const r of S.rings) r.userData.ring.rotation.z = now * 0.8;
      if (S.cp < S.pts.length && !S.fin[myId(TM)]) {
        const r = S.rings[S.cp - 1], me = TM.player.position;
        if (r.position.distanceTo(new THREE.Vector3(me.x, me.y, me.z)) < 0.15) {
          TM.puff(r.position.clone(), 0x9ff0f0, 2);
          S.cp++; send(TM, { k: 'cp', i: S.cp });
          if (S.cp >= S.pts.length) {
            S.fin[myId(TM)] = S.t; send(TM, { k: 'fin', t: S.t });
            if (!inMatch(TM)) return this.finishSolo();
            TM.toast(`Finished in ${fmt(S.t)}!`, 2500);
          } else TM.toast(`${S.cp - 1} / ${S.pts.length - 1}`, 700);
          paint();
        }
      }
      if (!host) return;
      S.prog[myId(TM)] = S.cp;
      if (!inMatch(TM) && S.t > S.par * 3) { S.done = true; return end(TM, { win: false, title: 'Out of time', sub: `You reached ring ${S.cp - 1} of ${S.pts.length - 1}. Par is ${fmt(S.par)}.` }); }
      if (inMatch(TM)) {
        const ids = Object.keys(S.fin);
        if (ids.length && S.firstFin == null) S.firstFin = S.t;
        const all = players(TM).every(p => S.fin[p.id] != null);
        if (all || (S.firstFin != null && S.t - S.firstFin > 25) || S.t > S.par * 4) {
          const order = ids.sort((a, b) => S.fin[a] - S.fin[b]), win = order[0];
          const over = { title: win ? `${players(TM).find(p => p.id === win)?.name || 'Someone'} wins the race!` : 'Nobody finished', sub: order.map((id, i) => `${i + 1}. ${players(TM).find(p => p.id === id)?.name || 'Robot'} ${fmt(S.fin[id])}`).join('  ·  '), winners: win ? [win] : [] };
          S.over = over; this.endMatch(over);
        }
      }
    },
    endMatch(over) { S.done = true; TM.frozen = false; end(TM, { win: over.winners.includes(myId(TM)), title: over.title, sub: over.sub, stars: 3 }); },
    finishSolo() {
      S.done = true; const t = S.t, stars = t <= S.par ? 3 : t <= S.par * 1.5 ? 2 : 1;
      let best = 0; const key = 'tinyme-race-' + TM.PACK; try { best = +localStorage.getItem(key) || 0; if (!best || t < best) localStorage.setItem(key, t.toFixed(2)); } catch {}
      end(TM, { win: true, title: `Finished in ${fmt(t)}`, sub: `Par ${fmt(S.par)}.` + (best && best < t ? ` Best ${fmt(best)}.` : ' New best!'), stars });
    },
    update(dt) {
      this.tick(dt, true);
      if (S && inMatch(TM)) scoreboard(TM, players(TM).map(p => ({ name: p.name, me: p.me, score: S.fin[p.id] != null ? fmt(S.fin[p.id]) : `${(S.prog[p.id] || 1) - 1}/${S.pts.length - 1}` })), 'Race');
    },
    clientUpdate(dt) { this.tick(dt, false); },
    onNet(topic, d, from) {
      if (!S || !d || TM.netRole !== 'host') return;
      if (d.k === 'cp') S.prog[from] = Math.min(+d.i || 0, S.pts.length);
      if (d.k === 'fin') S.fin[from] = Math.max(1, +d.t || 0);
    },
    getState() { return S && { prog: S.prog, fin: S.fin, over: S.over || null }; },
    setState(s) {
      if (!S || !s) return;
      S.prog = s.prog || {}; for (const [id, t] of Object.entries(s.fin || {})) if (id !== myId(TM)) S.fin[id] = t;
      if (s.over && !S.done) this.endMatch(s.over);
      scoreboard(TM, players(TM).map(p => ({ name: p.name, me: p.me, score: S.fin[p.id] != null ? fmt(S.fin[p.id]) : `${(S.prog[p.id] || 1) - 1}/${S.pts.length - 1}` })), 'Race');
    },
    hud() {
      if (!S) return {};
      if (S.count > 0) return { title: 'Ring run', goal: `Starting in ${Math.ceil(S.count)}…`, frac: 0 };
      return { title: `Ring run · ${fmt(S.t)}`, goal: `Ring ${Math.min(S.cp, S.pts.length - 1)} of ${S.pts.length - 1} · par ${fmt(S.par)}`, frac: (S.cp - 1) / (S.pts.length - 1), color: S.t > S.par ? '#f0c04a' : null };
    },
    stop() { TM.frozen = false; disposeAll(TM, objs); scoreboard(TM, null); S = null; },
  };
  TM.registerMode(mode);
}
