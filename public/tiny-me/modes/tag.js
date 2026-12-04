// Tag. PvP: one robot is "it" (the red cone). Touch someone to pass it on. Least time as "it" wins.
// Solo: catch the golden ant. It runs around the floor and gets faster every time you tag it.
import { surfaces, players, inMatch, fmt, disposeAll, end, scoreboard, myId, setWeapons } from './lib.js';

export default function (TM) {
  const { THREE } = TM;
  let S = null, objs = [];
  function cone() {
    const m = new THREE.Mesh(new THREE.ConeGeometry(0.02, 0.045, 12), new THREE.MeshStandardMaterial({ color: 0xe0533b, emissive: 0xe0533b, emissiveIntensity: 1.3 }));
    m.rotation.x = Math.PI; TM.scene.add(m); objs.push(m); return m;
  }
  // floor points the golden ant can run to in a straight line
  function floorPts() { return surfaces(TM).pts.filter(p => p[1] < 0.03); }
  function clear(a, b) {   // straight floor line between pack points a and b?
    const s = surfaces(TM), n = Math.ceil(Math.hypot(b[0] - a[0], b[2] - a[2]) / 0.05);
    for (let k = 0; k <= n; k++) { const t = k / n; if (!s.walk(a[0] + (b[0] - a[0]) * t, a[2] + (b[2] - a[2]) * t)) return false; }
    return true;
  }
  const mode = {
    id: 'tag', name: 'Tag', icon: '🔴', kind: 'pvp', badges: ['solo', 'pvp'], minPlayers: 1, maxPlayers: 4,
    blurb: 'PvP: whoever wears the red cone is "it". Tag someone to pass it on; the least time as "it" wins. Solo: catch the golden ant 6 times.',
    options: [{ key: 'time', label: 'Length', choices: [['90 s', 90], ['2 min', 120], ['3 min', 180]], def: 120 }],
    debug: () => S,   // tests and QA: live mode state
    start(opts = {}) {
      const pvp = inMatch(TM);
      S = { pvp, t: 0, time: pvp ? (opts.time || 120) : (opts.soloTime || 90), done: false, itT: {}, it: null, safe: 0, cone: cone(), tags: 0, passes: 0, need: opts.need || 6 };
      setWeapons(TM, [1, 0, 0]);
      if (pvp) { const ps = players(TM); S.it = ps[Math.floor(Math.random() * ps.length)].id; TM.toast(`${ps.find(p => p.id === S.it).name} is it!`, 2200); }
      else this.makeGold();
    },
    makeGold() {
      const m = TM.makeAntMesh('worker'), gold = new THREE.MeshStandardMaterial({ color: 0xffc94a, emissive: 0x8a5a00, emissiveIntensity: 0.7, metalness: 0.85, roughness: 0.25 });
      m.body.traverse(o => { if (o.isMesh) { o.material = gold; o.userData.m0 = gold; } });
      m.g.scale.setScalar(1.5); TM.scene.add(m.g); objs.push(m.g);
      const pts = floorPts(), me = TM.player.position;
      const far = pts.filter(p => Math.hypot(p[0] - me.x, p[2] + me.z) > 1.5);
      const p = TM.pick(far.length ? far : pts);
      S.gold = { m, pos: p.slice(), to: p.slice(), speed: 0.42, ph: 0 };
    },
    runGold(dt) {
      const G = S.gold, me = TM.player.position, mp = [me.x, 0, -me.z];
      const dMe = Math.hypot(G.pos[0] - mp[0], G.pos[2] - mp[2]);
      const atGoal = Math.hypot(G.to[0] - G.pos[0], G.to[2] - G.pos[2]) < 0.03;
      G.re = (G.re || 0) - dt;
      if (atGoal || (dMe < 0.7 && G.re <= 0)) {   // pick a new spot, away from the robot when it's close
        const pts = floorPts(); let best = null, bs = -Infinity;
        for (let k = 0; k < 40; k++) {
          const q = TM.pick(pts), d = Math.hypot(q[0] - G.pos[0], q[2] - G.pos[2]);
          if (d < 0.3 || d > 1.8 || !clear(G.pos, q)) continue;
          const away = Math.hypot(q[0] - mp[0], q[2] - mp[2]) - dMe, sc = (dMe < 1.2 ? away * 3 : 0) + Math.random();
          if (sc > bs) { bs = sc; best = q; }
        }
        if (best) G.to = best.slice(); G.re = 0.6;
      }
      const dx = G.to[0] - G.pos[0], dz = G.to[2] - G.pos[2], dl = Math.hypot(dx, dz), sp = G.speed * (dMe < 0.5 ? 1.25 : 1);
      if (dl > 1e-4) { const s = Math.min(dl, sp * dt); G.pos[0] += dx / dl * s; G.pos[2] += dz / dl * s; G.m.g.rotation.y = Math.atan2(dx, -dz); }
      G.m.g.position.copy(TM.toV(G.pos));
      G.ph += dt * sp * 140; G.m.legs.forEach((l, k) => { l.rotation.y = l.userData.base + Math.sin(G.ph + (k % 2 ? Math.PI : 0) + Math.floor(k / 2) * 2.1) * 0.35; });
      // tagged? touch it (or land on it)
      if (Math.hypot(G.pos[0] - mp[0], G.pos[2] - mp[2]) < 0.075 && me.y - TM.HALF < 0.09) {
        S.tags++; TM.puff(G.m.g.position.clone(), 0xffe08a, 2.5);
        if (S.tags >= S.need) return this.soloWin();
        TM.toast(`Tagged! ${S.need - S.tags} to go`, 1200);
        const pts = floorPts().filter(p => Math.hypot(p[0] - mp[0], p[2] - mp[2]) > 1.6); if (pts.length) { G.pos = TM.pick(pts).slice(); G.to = G.pos.slice(); }
        G.speed *= 1.12;
      }
    },
    soloWin() {
      S.done = true; const stars = S.t < S.time * 0.5 ? 3 : S.t < S.time * 0.8 ? 2 : 1;
      end(TM, { win: true, title: 'Caught the golden ant!', sub: `${S.need} tags in ${fmt(S.t)}.`, stars });
    },
    update(dt) {
      if (!S || S.done) return;
      S.t += dt;
      if (!S.pvp) {
        this.runGold(dt); if (S.done) return;
        S.cone.visible = false;
        if (S.t >= S.time) { S.done = true; end(TM, { win: false, title: 'It got away', sub: `You tagged the golden ant ${S.tags} of ${S.need} times.` }); }
        return;
      }
      const ps = players(TM); S.safe -= dt;
      if (!ps.find(p => p.id === S.it)) S.it = ps[0].id;
      S.itT[S.it] = (S.itT[S.it] || 0) + dt;
      if (S.safe <= 0) {
        const it = ps.find(p => p.id === S.it);
        for (const p of ps) if (p.id !== S.it) {
          const a = it.pose.p, b = p.pose.p;
          if (Math.hypot(a[0] - b[0], a[2] - b[2]) < 0.12 && Math.abs(a[1] - b[1]) < 0.18) { S.it = p.id; S.safe = 2; S.passes++; TM.toast(`${p.name} is it!`, 1400); break; }
        }
      }
      this.visual(); this.board();
      if (S.t >= S.time) {
        const order = ps.slice().sort((a, b) => (S.itT[a.id] || 0) - (S.itT[b.id] || 0));
        S.over = { title: `${order[0].name} wins tag!`, sub: order.map(p => `${p.name} ${fmt(S.itT[p.id] || 0)} as it`).join(' · '), winners: [order[0].id] };
        this.endMatch(S.over);
      }
    },
    visual() {
      const it = players(TM).find(p => p.id === S.it); if (!it) return;
      S.cone.visible = true; S.cone.position.set(it.pose.p[0], it.pose.p[1] + 0.14 + Math.sin(TM.simTime * 5) * 0.01, it.pose.p[2]);
      S.cone.material.emissiveIntensity = S.safe > 0 ? 0.4 : 1.3;
    },
    board() { scoreboard(TM, players(TM).map(p => ({ name: p.name, me: p.me, score: fmt(S.itT[p.id] || 0), tag: S.it === p.id ? '🔴' : '' })), 'Time as "it"'); },
    endMatch(o) { S.done = true; end(TM, { win: o.winners.includes(myId(TM)), title: o.title, sub: o.sub, stars: 3 }); },
    clientUpdate(dt) { if (!S || S.done || !S.pvp) return; S.t += dt; this.visual(); this.board(); },
    getState() { return S && S.pvp ? { it: S.it, t: +S.t.toFixed(1), safe: +S.safe.toFixed(1), itT: Object.fromEntries(Object.entries(S.itT).map(([k, v]) => [k, +v.toFixed(1)])), over: S.over || null } : null; },
    setState(s) {
      if (!S || !s) return;
      if (s.it !== S.it && s.it === myId(TM)) TM.toast("You're it! Tag someone", 1600);
      Object.assign(S, { it: s.it, t: s.t, safe: s.safe, itT: s.itT || {}, pvp: true });
      if (s.over && !S.done) this.endMatch(s.over);
    },
    hud() {
      if (!S) return {};
      if (!S.pvp) return { title: `Tag the golden ant · ${fmt(S.time - S.t)}`, goal: `${S.tags} / ${S.need} tags. It's faster every time!`, frac: S.tags / S.need, color: '#ffc94a' };
      const me = S.it === myId(TM);
      return { title: `Tag · ${fmt(S.time - S.t)}`, goal: me ? (S.safe > 0 ? "You're it! (no tag-backs for a sec)" : "You're it! Tag someone!") : 'Run! Stay away from the red cone', frac: 1 - S.t / S.time, color: me ? '#e0533b' : null };
    },
    stop() { disposeAll(TM, objs); scoreboard(TM, null); S = null; },
  };
  TM.registerMode(mode);
}
