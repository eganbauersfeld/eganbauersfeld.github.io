// Bolt hunt: spare robot parts are scattered around the room: on shelves, under chairs, on the couch arms.
// Find them all before the timer runs out. Solo or co-op (shared parts list).
import { roomData, surfaces, spread, snap, players, inMatch, send, fmt, disposeAll, end, scoreboard, myId } from './lib.js';

const DIFF = { easy: { n: 8, time: 180 }, normal: { n: 10, time: 150 }, hard: { n: 12, time: 120 } };

export default function (TM) {
  const { THREE } = TM;
  let S = null, objs = [];
  function boltMesh(kind) {
    const g = new THREE.Group();
    const gold = new THREE.MeshStandardMaterial({ color: 0xffc24a, emissive: 0x7a4a00, emissiveIntensity: 0.6, metalness: 0.9, roughness: 0.25 });
    if (kind === 0) {   // hex nut
      const nut = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.014, 6), gold); nut.rotation.x = Math.PI / 2; g.add(nut);
      const hole = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.011, 0.016, 16), new THREE.MeshStandardMaterial({ color: 0x2a1c0c })); hole.rotation.x = Math.PI / 2; g.add(hole);
    } else if (kind === 1) {   // battery
      const b = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.045, 16), new THREE.MeshStandardMaterial({ color: 0x5aa3a8, emissive: 0x1a4a4c, metalness: 0.5, roughness: 0.3 })); g.add(b);
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.006, 12), gold); cap.position.y = 0.025; g.add(cap);
    } else {   // gear
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.018, 0.006, 8, 20), gold); g.add(ring);
      for (let i = 0; i < 8; i++) { const t = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.01, 0.008), gold); const a = i * Math.PI / 4; t.position.set(Math.cos(a) * 0.026, Math.sin(a) * 0.026, 0); t.rotation.z = a; g.add(t); }
    }
    const glow = new THREE.Mesh(new THREE.SphereGeometry(0.045, 16, 10), new THREE.MeshBasicMaterial({ color: 0xffe08a, transparent: true, opacity: 0.16, depthWrite: false }));
    g.add(glow); g.traverse(o => { if (o.isMesh) o.castShadow = true; });
    return g;
  }
  function spots(n, seed) {
    const hide = (roomData(TM).hide || []).map(p => snap(TM, p));
    const cand = surfaces(TM).pts.filter(p => p[1] < 1.0);
    // mostly up on things (that's the fun part), some on the floor in corners and under furniture
    const high = cand.filter(p => p[1] > 0.12), low = cand.filter(p => p[1] <= 0.12);
    const want = Math.max(0, n - hide.length);
    const pick = [...hide.sort(() => Math.random() - 0.5).slice(0, Math.ceil(n * 0.4)), ...spread(high, Math.ceil(want * 0.65), 0.7), ...spread(low, n, 0.9)];
    const out = []; for (const p of pick) { if (out.length >= n) break; if (out.every(o => Math.hypot(o[0] - p[0], o[2] - p[2]) + Math.abs(o[1] - p[1]) > 0.45)) out.push(p); }
    return out;
  }
  const mode = {
    id: 'hunt', name: 'Bolt hunt', icon: '🔩', kind: 'any', badges: ['solo', 'coop'], minPlayers: 1, maxPlayers: 4,
    blurb: 'Your spare parts got scattered all over the room. Climb, search and collect every glowing bolt before time runs out.',
    options: [{ key: 'diff', label: 'Difficulty', choices: [['Easy', 'easy'], ['Normal', 'normal'], ['Hard', 'hard']], def: 'normal' }],
    debug: () => S,   // tests and QA: live mode state
    start(opts = {}) {
      const cfg = DIFF[opts.diff] || DIFF.normal, n = opts.n || cfg.n;
      S = { time: opts.time || cfg.time, t: 0, pts: opts.pts || spots(n), got: [], by: {}, done: false, meshes: [] };
      S.key = JSON.stringify(S.pts.map(p => p.map(v => +v.toFixed(3))));
      S.pts.forEach((p, i) => { const m = boltMesh(i % 3); m.position.copy(TM.toV(p)).add(new THREE.Vector3(0, 0.035, 0)); TM.scene.add(m); objs.push(m); S.meshes.push(m); S.got.push(false); });
      TM.toast(`Find all ${S.pts.length} spare parts!`, 2500);
    },
    collect(i, who) {
      if (S.got[i]) return; S.got[i] = true; S.by[who] = (S.by[who] || 0) + 1;
      const m = S.meshes[i]; TM.puff(m.position.clone(), 0xffe08a, 2); m.visible = false;
      const left = S.got.filter(g => !g).length;
      TM.toast(left ? `Got one! ${left} to go` : 'Got them all!', 1200);
    },
    tick(dt, host) {
      if (!S || S.done) return;
      S.t += dt;
      const now = TM.simTime, me = TM.player.position, mv = new THREE.Vector3(me.x, me.y - 0.02, me.z);
      S.meshes.forEach((m, i) => {
        if (S.got[i]) return;
        m.rotation.y = now * 1.6 + i; m.children[0].position.y = Math.sin(now * 2.5 + i) * 0.006;
        if (m.position.distanceTo(mv) < 0.1) { if (host) this.collect(i, myId(TM)); else { send(TM, { k: 'got', i }); this.collect(i, myId(TM)); } }
      });
      if (!host) return;
      if (inMatch(TM)) for (const p of players(TM)) if (!p.me) {
        const q = new THREE.Vector3(p.pose.p[0], p.pose.p[1] - 0.02, p.pose.p[2]);
        S.meshes.forEach((m, i) => { if (!S.got[i] && m.position.distanceTo(q) < 0.1) this.collect(i, p.id); });
      }
      if (S.got.every(Boolean)) {
        const left = S.time - S.t, stars = left > S.time * 0.4 ? 3 : left > S.time * 0.15 ? 2 : 1;
        S.over = { win: true, title: 'All parts found!', sub: `${S.pts.length} parts in ${fmt(S.t)}.` + (inMatch(TM) ? ' ' + players(TM).map(p => `${p.name} ${S.by[p.id] || 0}`).join(' · ') : ''), stars };
        this.endNow(S.over);
      } else if (S.t >= S.time) {
        S.over = { win: false, title: 'Out of time', sub: `Found ${S.got.filter(Boolean).length} of ${S.pts.length} parts.` };
        this.endNow(S.over);
      }
    },
    endNow(o) { S.done = true; end(TM, o); },
    update(dt) { this.tick(dt, true); if (S && inMatch(TM)) scoreboard(TM, players(TM).map(p => ({ name: p.name, me: p.me, score: S.by[p.id] || 0 })), 'Parts found'); },
    clientUpdate(dt) { this.tick(dt, false); },
    onNet(topic, d, from) { if (S && d && d.k === 'got' && TM.netRole === 'host' && S.got[d.i] === false) this.collect(d.i | 0, from); },
    getState() { return S && { t: +S.t.toFixed(1), pts: S.pts.map(p => p.map(v => +v.toFixed(3))), got: S.got.map(g => (g ? 1 : 0)).join(''), by: S.by, over: S.over || null }; },
    setState(s) {
      if (!s) return;
      const key = s.pts && JSON.stringify(s.pts);
      if (S && key && key !== S.key) this.stop();
      if (!S && s.pts) this.start({ pts: s.pts, time: TM.modeOpts?.time });
      if (!S) return;
      S.t = +s.t || S.t; S.by = s.by || S.by;
      String(s.got || '').split('').forEach((c, i) => { if (c === '1' && !S.got[i]) this.collect(i, '?'); });
      if (s.over && !S.done) this.endNow(s.over);
    },
    hud() {
      if (!S) return {};
      const me = TM.player.position; let nd = Infinity;
      S.meshes.forEach((m, i) => { if (!S.got[i]) nd = Math.min(nd, Math.hypot(m.position.x - me.x, m.position.z - me.z)); });
      const hint = nd < 0.6 ? 'very warm!' : nd < 1.2 ? 'warm' : nd < 2.2 ? 'cool' : 'cold';
      return { title: `Bolt hunt · ${fmt(S.time - S.t)}`, goal: `${S.got.filter(Boolean).length} / ${S.pts.length} parts · nearest is ${hint}`, frac: 1 - S.t / S.time, color: '#ffc24a' };
    },
    stop() { disposeAll(TM, objs); scoreboard(TM, null); S = null; },
  };
  TM.registerMode(mode);
}
