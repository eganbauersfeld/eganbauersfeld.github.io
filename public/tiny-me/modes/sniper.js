// Sniper nest: one player perches in the nest on the stair post with the sniper; everyone else crosses the floor and
// touches the mini fridge. Runners score per touch (then start again); the sniper scores per hit and gets a bonus
// if nobody touches the fridge. The sniper rotates every round. Solo: round 1 you snipe AI runners, round 2 you run
// against an AI sniper. Rooms without sniper data: nest = a high reachable spot, goal = a floor spot far from the start.
import { roomData, surfaces, snap, players, inMatch, send, place, fmt, disposeAll, end, scoreboard, myId, makeBeacon, setWeapons, isHost } from './lib.js';
import { makeBot, shotHits, shotsSeen, los, floorPts } from './bots.js';

export default function (TM) {
  const { THREE } = TM;
  let S = null, objs = [], off = [];
  function layout() {
    const D = roomData(TM).sniper;
    if (D && D.nest) return { nest: snap(TM, D.nest), start: snap(TM, D.start), goal: snap(TM, D.goal), goalR: D.goalR || 0.15 };
    const s = surfaces(TM).pts, hi = s.slice().sort((a, b) => b[1] - a[1]).slice(0, 40), nest = TM.pick(hi);
    const fl = floorPts(TM), start = fl.slice().sort((a, b) => Math.hypot(b[0] - nest[0], b[2] - nest[2]) - Math.hypot(a[0] - nest[0], a[2] - nest[2]))[0];
    const goal = fl.filter(p => Math.hypot(p[0] - start[0], p[2] - start[2]) > 2.2).sort(() => Math.random() - 0.5)[0] || TM.pick(fl);
    return { nest, start, goal, goalR: 0.15 };
  }
  const jit = p => [p[0] + (Math.random() - 0.5) * 0.3, p[1], p[2] + (Math.random() - 0.5) * 0.3];
  const mode = {
    id: 'sniper', name: 'Sniper nest', icon: '🎯', kind: 'pvp', badges: ['solo', 'pvp'], minPlayers: 1, maxPlayers: 4,
    blurb: 'One sniper in the nest on the stair post, everyone else runs for the mini fridge. Runners score per touch, the sniper per hit. The sniper rotates each round.',
    options: [{ key: 'round', label: 'Round', choices: [['45 s', 45], ['60 s', 60], ['90 s', 90]], def: 60 }],
    debug: () => S,
    start(opts = {}) {
      const pvp = inMatch(TM), L = layout(), ps = players(TM).map(p => p.id).sort();
      S = { ...L, pvp, order: pvp ? ps : ['me', 'ai'], round: -1, rlen: opts.round || 60, t: 0, rt: 0, sc: {}, touches: 0, done: false, bots: [], won: 0, hp0: TM.hp.cur, shotT: 2 };
      S.goalM = makeBeacon(TM, 0x5aa3a8); S.goalM.position.copy(TM.toV(L.goal)); S.goalM.scale.setScalar(2.4); objs.push(S.goalM);
      S.tracer = new THREE.Mesh(new THREE.CylinderGeometry(0.002, 0.002, 1, 6).translate(0, 0.5, 0), new THREE.MeshBasicMaterial({ color: 0xffe08a, transparent: true, opacity: 0.9 }));
      S.tracer.visible = false; TM.scene.add(S.tracer); objs.push(S.tracer);
      if (pvp) off.push(TM.on('pvpHit', (from, to) => { if (!S || S.done || !isHost(TM) || from !== S.sniper || to === from) return; S.sc[from] = (S.sc[from] || 0) + 1; send(TM, { reset: to }); if (to === myId(TM)) this.reset(); }));
      this.next();
    },
    sniperId() { const id = S.order[S.round % S.order.length]; return id === 'me' ? myId(TM) : id; },
    next() {
      if (S.round >= 0 && !S.pvp) { const mine = S.sniper === myId(TM); const ok = mine ? S.touches === 0 || S.touches <= 1 : S.touches >= 2; if (ok) S.won++; }
      if (S.round >= 0 && S.touches === 0 && S.pvp) S.sc[S.sniper] = (S.sc[S.sniper] || 0) + 3;
      S.round++; S.rt = 0; S.touches = 0;
      if (S.round >= S.order.length) return this.finishAll();
      S.bots.forEach(b => b.dispose()); S.bots = [];
      S.sniper = this.sniperId();
      if (!S.pvp && S.sniper !== myId(TM)) {   // AI sniper: a bot in the nest
        const b = makeBot(TM, { color: 0x2e3a2e, name: 'Sniper', at: S.nest }); b.ai = true; S.bots.push(b); S.sniper = b.id;
      }
      if (!S.pvp && S.sniper === myId(TM)) ['Pip', 'Rusty', 'Nib'].forEach((n, i) => { const b = makeBot(TM, { color: [0x4a8fe0, 0xe8834a, 0x7bd36a][i], name: n, at: jit(S.start), speed: 0.36 + i * 0.04 }); b.runner = true; b.wait = i * 2.5; S.bots.push(b); });
      this.placeMe();
      TM.toast(S.sniper === myId(TM) ? `Round ${S.round + 1}: you're the sniper! Stop them reaching the fridge` : `Round ${S.round + 1}: run for the fridge! Don't get sniped`, 2600);
    },
    placeMe() {
      const me = myId(TM);
      if (S.sniper === me) { place(TM, S.nest); setWeapons(TM, [2, 1, 1], { kit: 'sniper' }); TM.noFire = false; const d = TM.toV(S.goal).sub(TM.toV(S.nest)); TM.yaw = Math.atan2(-d.x, -d.z); }
      else { this.reset(); TM.noFire = true; }
    },
    reset() { place(TM, jit(S.start)); const d = TM.toV(S.goal).sub(TM.toV(S.start)); TM.yaw = Math.atan2(-d.x, -d.z); },
    finishAll() {
      if (S.pvp) {
        const ps = players(TM), top = ps.slice().sort((a, b) => (S.sc[b.id] || 0) - (S.sc[a.id] || 0))[0];
        S.over = { title: `${top.name} wins Sniper nest!`, sub: ps.map(p => `${p.name} ${S.sc[p.id] || 0}`).join(' · '), winners: [top.id] };
      } else S.over = { title: S.won ? 'Nest cleared!' : 'Outplayed', sub: `Sniping: ${S.snipeHits || 0} hits. Running: ${S.myTouches || 0} fridge touches. Rounds won ${S.won} / 2.`, winners: S.won ? [myId(TM)] : [], stars: 1 + S.won };
      this.endMatch(S.over);
    },
    endMatch(o) { S.done = true; const w = o.winners.includes(myId(TM)); end(TM, { win: w, title: o.title, sub: o.sub, stars: w ? (o.stars || 3) : 0 }); },
    touch(id, name) {
      S.touches++; S.sc[id] = (S.sc[id] || 0) + 1;
      TM.toast(`${name} touched the fridge!`, 1200);
    },
    aiSniper(b, dt) {
      b.place(S.nest); const me = TM.player.position, eye = b.center().add(new THREE.Vector3(0, 0.05, 0));
      b.face([me.x, 0, -me.z]); b.sync(dt);
      S.shotT -= dt; if (S.shotT > 0) return;
      const tgt = new THREE.Vector3(me.x, me.y, me.z);
      if (!los(TM, eye, tgt)) { S.shotT = 0.4; return; }
      S.shotT = 2.0 + Math.random() * 0.8;
      const v = Math.hypot(TM.player.velocity.x, TM.player.velocity.z), d = eye.distanceTo(tgt);
      const hit = Math.random() < Math.max(0.12, 0.75 - v * 0.6 - d * 0.06);
      const aim = hit ? tgt : tgt.clone().add(new THREE.Vector3((Math.random() - 0.5) * 0.3, 0.1, (Math.random() - 0.5) * 0.3));
      this.tracer(eye, aim);
      if (hit) { TM.puff(tgt, 0xffe08a, 2); TM.toast('Sniped! Back to the start', 1300); S.sc[b.id] = (S.sc[b.id] || 0) + 1; this.reset(); }
    },
    tracer(a, b) { const d = b.clone().sub(a), l = d.length(); S.tracer.position.copy(a); S.tracer.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.divideScalar(l)); S.tracer.scale.set(1, l, 1); S.tracer.visible = true; S.tracer.userData.t = 0.12; },
    update(dt) {
      if (!S || S.done) return;
      S.t += dt; S.rt += dt;
      const me = myId(TM), ps = players(TM);
      if (S.tracer.visible && (S.tracer.userData.t -= dt) <= 0) S.tracer.visible = false;
      for (const b of S.bots) {
        if (b.ai) { this.aiSniper(b, dt); continue; }
        if (b.wait > 0) { b.wait -= dt; b.sync(dt); continue; }
        if (!b.goal) b.go(jit(S.goal));
        const c = b.center(); if (shotHits(TM, c, 0.08) > 0) { TM.puff(c, 0xffe08a, 2); S.snipeHits = (S.snipeHits || 0) + 1; b.place(jit(S.start)); b.wait = 1.5; b.sync(dt); continue; }
        // weave a little so they're not sitting ducks
        if (b.step(dt, 1 + 0.3 * Math.sin(S.t * 3 + b.speed * 40)) || Math.hypot(b.pos[0] - S.goal[0], b.pos[2] - S.goal[2]) < S.goalR) { this.touch(b.id, b.name); b.place(jit(S.start)); b.wait = 0.8; }
        b.sync(dt);
      }
      shotsSeen(TM);
      // runners (players) touching the fridge
      for (const p of ps) {
        if (p.id === S.sniper) continue;
        const q = [p.pose.p[0], p.pose.p[1] - TM.HALF, -p.pose.p[2]];
        if (Math.hypot(q[0] - S.goal[0], q[2] - S.goal[2]) < S.goalR && q[1] < 0.3) { this.touch(p.id, p.me ? 'You' : p.name); if (p.me) { S.myTouches = (S.myTouches || 0) + 1; this.reset(); } else send(TM, { reset: p.id }); }
      }
      this.board();
      if (S.rt >= S.rlen) this.next();
    },
    board() { const names = { ...Object.fromEntries(players(TM).map(p => [p.id, p.name])), ...Object.fromEntries(S.bots.map(b => [b.id, b.name])) }; scoreboard(TM, Object.keys(names).map(id => ({ name: names[id], me: id === myId(TM), score: S.sc[id] || 0, tag: id === S.sniper ? '🎯' : '' })), `Round ${S.round + 1} / ${S.order.length}`); },
    onNet(topic, d) { if (S && d && d.reset === myId(TM)) { this.reset(); TM.toast('Back to the start', 1000); } },
    clientUpdate(dt) { if (S && !S.done) { S.t += dt; S.rt += dt; this.board(); } },
    getState() { return S && S.pvp ? { r: S.round, rt: +S.rt.toFixed(1), sc: S.sc, over: S.over || null } : null; },
    setState(s) {
      if (!S || !s) return;
      if (s.r !== S.round && s.r < S.order.length) { S.round = s.r; S.sniper = this.sniperId(); this.placeMe(); }
      S.rt = s.rt; S.sc = s.sc || {};
      if (s.over && !S.done) this.endMatch(s.over);
    },
    hud() {
      if (!S) return {};
      const mine = S.sniper === myId(TM);
      return { title: `Sniper nest · round ${S.round + 1} · ${fmt(S.rlen - S.rt)}`, goal: mine ? `Snipe the runners! Fridge touches: ${S.touches}` : `Touch the fridge (teal ring). Touches: ${S.touches}`, frac: 1 - S.rt / S.rlen, color: mine ? '#e0533b' : '#5aa3a8' };
    },
    stop() { off.forEach(f => f()); off = []; if (S) S.bots.forEach(b => b.dispose()); TM.noFire = false; disposeAll(TM, objs); scoreboard(TM, null); S = null; },
  };
  TM.registerMode(mode);
}
