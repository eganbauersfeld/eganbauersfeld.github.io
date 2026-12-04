// King of the couch: a glowing zone hops between high spots. Stand in it to score.
// PvP: you only score while you're alone in it, so shove, shoot and stomp the others out. Solo: score attack.
import { roomData, surfaces, spread, snap, players, inMatch, fmt, disposeAll, end, scoreboard, myId, setWeapons } from './lib.js';

export default function (TM) {
  const { THREE } = TM;
  let S = null, objs = [];
  function zones() {
    const D = roomData(TM).hills;
    if (D && D.length >= 2) return D.map(p => snap(TM, p));
    return spread(surfaces(TM).pts.filter(p => p[1] > 0.25 && p[1] < 0.9), 6, 1.2);
  }
  function zoneMesh(r) {
    const g = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({ color: 0xffd24a, emissive: 0xffa000, emissiveIntensity: 1, transparent: true, opacity: 0.85, depthWrite: false, side: THREE.DoubleSide });
    const ring = new THREE.Mesh(new THREE.RingGeometry(r * 0.88, r, 48).rotateX(-Math.PI / 2), mat); ring.position.y = 0.008;
    const fill = new THREE.Mesh(new THREE.CircleGeometry(r * 0.88, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffd24a, transparent: true, opacity: 0.12, depthWrite: false }));
    fill.position.y = 0.006;
    const col = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 0.6, 32, 1, true), new THREE.MeshBasicMaterial({ color: 0xffd24a, transparent: true, opacity: 0.07, depthWrite: false, side: THREE.DoubleSide }));
    col.position.y = 0.3;
    const crown = new THREE.Mesh(new THREE.OctahedronGeometry(0.03), mat); crown.position.y = 0.42;
    g.add(ring, fill, col, crown); g.userData = { mat, crown, col };
    TM.scene.add(g); return g;
  }
  const mode = {
    id: 'hill', name: 'King of the couch', icon: '🛋️', kind: 'pvp', badges: ['solo', 'pvp'], minPlayers: 1, maxPlayers: 4,
    blurb: 'A glowing crown zone hops between the couch, tables and chairs. Stand in it to score. In PvP you only score while you hold it alone.',
    options: [{ key: 'goal', label: 'Points to win', choices: [['30', 30], ['45', 45], ['60', 60]], def: 45 }],
    debug: () => S,   // tests and QA: live mode state
    start(opts = {}) {
      const zs = zones(), pvp = inMatch(TM);
      S = { zs, r: 0.24, i: 0, hopT: 0, hop: pvp ? 20 : 15, t: 0, time: pvp ? 150 : 90, goal: opts.goal || 45, score: {}, holder: null, done: false, z: zoneMesh(0.24), pvp };
      objs.push(S.z);
      if (pvp) setWeapons(TM, [2, 1, 0]);
      this.moveZone(Math.floor(Math.random() * zs.length));
      TM.toast(pvp ? 'Hold the crown zone alone to score!' : 'Stand in the crown zone to score. It moves!', 2600);
    },
    moveZone(i) { S.i = i % S.zs.length; S.hopT = S.hop; S.z.position.copy(TM.toV(S.zs[S.i])); TM.puff(S.z.position.clone(), 0xffd24a, 3); },
    inside(pose) {
      const p = pose.p, c = S.z.position;
      return Math.hypot(p[0] - c.x, p[2] - c.z) < S.r && Math.abs(p[1] - TM.HALF - c.y) < 0.14;
    },
    update(dt) {
      if (!S || S.done) return;
      S.t += dt; S.hopT -= dt;
      if (S.hopT <= 0) { let n = S.i; while (S.zs.length > 1 && n === S.i) n = Math.floor(Math.random() * S.zs.length); this.moveZone(n); TM.toast('The crown moved!', 1200); }
      const inZ = players(TM).filter(p => this.inside(p.pose));
      S.holder = S.pvp ? (inZ.length === 1 ? inZ[0].id : inZ.length ? 'contested' : null) : (inZ.length ? myId(TM) : null);
      if (S.holder && S.holder !== 'contested') S.score[S.holder] = (S.score[S.holder] || 0) + dt;
      this.visual(dt);
      if (S.pvp) {
        scoreboard(TM, players(TM).map(p => ({ name: p.name, me: p.me, score: Math.floor(S.score[p.id] || 0), tag: S.holder === p.id ? '👑' : '' })).sort((a, b) => b.score - a.score), `First to ${S.goal}`);
        const top = players(TM).sort((a, b) => (S.score[b.id] || 0) - (S.score[a.id] || 0))[0];
        if ((S.score[top.id] || 0) >= S.goal || S.t >= S.time) {
          S.over = { title: `${top.name} is king of the couch!`, sub: players(TM).map(p => `${p.name} ${Math.floor(S.score[p.id] || 0)}`).join(' · '), winners: [top.id] };
          return this.endMatch(S.over);
        }
      } else if (S.t >= S.time) {
        const sc = Math.floor(S.score[myId(TM)] || 0), stars = sc >= 60 ? 3 : sc >= 40 ? 2 : 1;
        S.done = true; return end(TM, { win: sc >= 20, title: sc >= 20 ? `${sc} crown points!` : 'Not enough crown time', sub: `Score 20 to win, 40 for 2 stars, 60 for 3. You held the crown for ${sc} s.`, stars });
      }
    },
    visual(dt) {
      const now = TM.simTime, u = S.z.userData, c = S.holder === 'contested' ? 0xff6b4a : S.holder ? 0x7bd36a : 0xffd24a;
      u.mat.color.setHex(c); u.mat.emissive.setHex(c); u.col.material.color.setHex(c);
      u.crown.rotation.y = now * 2; u.crown.position.y = 0.42 + Math.sin(now * 3) * 0.02;
      S.z.scale.setScalar(S.hopT < 3 ? 1 + Math.sin(now * 12) * 0.05 : 1);
    },
    endMatch(o) { S.done = true; end(TM, { win: o.winners.includes(myId(TM)), title: o.title, sub: o.sub, stars: 3 }); },
    clientUpdate(dt) {
      if (!S || S.done) return; S.t += dt; S.hopT -= dt; this.visual(dt);
      scoreboard(TM, players(TM).map(p => ({ name: p.name, me: p.me, score: Math.floor(S.score[p.id] || 0), tag: S.holder === p.id ? '👑' : '' })).sort((a, b) => b.score - a.score), `First to ${S.goal}`);
    },
    getState() { return S && { i: S.i, hopT: +S.hopT.toFixed(1), t: +S.t.toFixed(1), h: S.holder, sc: Object.fromEntries(Object.entries(S.score).map(([k, v]) => [k, +v.toFixed(1)])), over: S.over || null }; },
    setState(s) {
      if (!S || !s) return;
      if (s.i !== S.i) this.moveZone(s.i);
      S.hopT = s.hopT; S.t = s.t; S.holder = s.h; S.score = s.sc || {};
      if (s.over && !S.done) this.endMatch(s.over);
    },
    hud() {
      if (!S) return {};
      const mine = Math.floor(S.score[myId(TM)] || 0), st = S.holder === myId(TM) ? 'You hold the crown!' : S.holder === 'contested' ? 'Contested! Knock them out' : S.holder ? 'Someone else has it!' : 'Get to the crown zone';
      return { title: `King of the couch · ${fmt(S.time - S.t)}`, goal: `${st} · ${mine} pts · moves in ${Math.ceil(S.hopT)}s`, frac: S.pvp ? mine / S.goal : 1 - S.t / S.time, color: '#ffd24a' };
    },
    stop() { disposeAll(TM, objs); scoreboard(TM, null); S = null; },
  };
  TM.registerMode(mode);
}
