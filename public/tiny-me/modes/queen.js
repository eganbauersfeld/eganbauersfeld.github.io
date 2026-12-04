// Queen ant boss: a huge winged queen marches on your charging dock with escorts pouring in from every entry.
// Take her down before she drains the dock. Solo or co-op (the campaign finale).
import { players, inMatch, antBites, spawnFromAnywhere, setWeapons, end, scoreboard, myId } from './lib.js';

const DIFF = { easy: { hp: 45, every: 3.0, cap: 10 }, normal: { hp: 70, every: 2.3, cap: 14 }, hard: { hp: 100, every: 1.7, cap: 18 } };

export default function (TM) {
  const { THREE } = TM;
  let S = null, off = [];
  function crown(a) {
    const gold = new THREE.MeshStandardMaterial({ color: 0xffc94a, emissive: 0x6a4200, emissiveIntensity: 0.6, metalness: 0.9, roughness: 0.25 });
    const g = new THREE.Group(); g.position.set(0, 0.027, 0.021);
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.0062, 0.0068, 0.003, 14, 1, true), gold); g.add(band);
    for (let i = 0; i < 5; i++) { const t = new THREE.Mesh(new THREE.ConeGeometry(0.0016, 0.0045, 4), gold); const ang = i * Math.PI * 2 / 5; t.position.set(Math.cos(ang) * 0.0063, 0.003, Math.sin(ang) * 0.0063); g.add(t); }
    const wingM = new THREE.MeshStandardMaterial({ color: 0xdfe8ff, transparent: true, opacity: 0.35, side: THREE.DoubleSide, roughness: 0.1, depthWrite: false });
    for (const s of [-1, 1]) {
      const w = new THREE.Mesh(new THREE.CircleGeometry(1, 20), wingM); w.scale.set(0.009, 0.026, 1); w.position.set(s * 0.008, 0.024, -0.016);
      w.rotation.set(-Math.PI / 2 + 0.15, s * 0.35, 0); a.mesh.body.add(w);
    }
    a.mesh.body.add(g);
    const plum = new THREE.MeshPhysicalMaterial({ color: 0x4a1636, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.12, sheen: 0.4, sheenColor: 0xb05a90 });
    a.mesh.body.traverse(o => { if (o.isMesh && o.material !== gold && o.material !== wingM && o.userData.m0 && o.userData.m0.color && o.userData.m0.color.getHex() === 0x5a1c10) { o.material = plum; o.userData.m0 = plum; } });
  }
  function makeQueen(target, hp) {
    const W = TM.GAME.entries.map((e, i) => (e.direct ? -1 : i)).filter(i => i >= 0);
    const a = TM.spawnAnt('brute', target, 1, TM.pick(W), 0);
    const k = 3.4; a.scale = k; a.mesh.g.scale.setScalar(k); a.radius = 0.026 * k;
    const sh = a.body.shapes[0]; sh.radius = 0.022 * k; sh.updateBoundingSphereRadius(); a.body.updateBoundingRadius(); a.body.aabbNeedsUpdate = true;
    a.hp = a.maxHp = hp; a.speed = 0.075; a.queen = true; a.bite = 26; a.bar.w = 0.05 * k;
    crown(a); return a;
  }
  const mode = {
    id: 'queen', name: 'Queen ant', icon: '👑', kind: 'any', badges: ['solo', 'coop'], minPlayers: 1, maxPlayers: 4, usesAnts: true,
    blurb: 'The queen herself marches on your charging dock, with escorts from every door, window and vent. Bring her down.',
    options: [{ key: 'diff', label: 'Difficulty', choices: [['Easy', 'easy'], ['Normal', 'normal'], ['Hard', 'hard']], def: 'normal' }],
    debug: () => S,   // tests and QA: live mode state
    start(opts = {}) {
      const cfg = { ...(DIFF[opts.diff] || DIFF.normal) }, n = inMatch(TM) ? players(TM).length : 1;
      const T = TM.GAME.targets, target = opts.target && T[opts.target] ? opts.target : T.dock ? 'dock' : Object.keys(T)[0];
      setWeapons(TM, opts.weapons || [2, 2, 1]);
      TM.game.mult = 1; TM.game.charge = 100; TM.game.stolen = 0; TM.game.noise = 0;
      S = { cfg, target, n, t: 0, spawnT: 4, queen: null, sitT: 0, rage: 0, done: false, mult: (opts.mult || 1) * (1 + 0.15 * (n - 1)) };
      S.hp = cfg.hp * (1 + 0.6 * (n - 1));
      off.push(TM.on('antKilled', a => { if (S && a.queen && !S.done) this.win(); }));
      TM.toast('The queen is coming for your dock!', 3000);
    },
    update(dt) {
      if (!S || S.done) return;
      S.t += dt;
      if (!S.queen && S.t > 2.5) S.queen = makeQueen(S.target, S.hp);
      antBites(TM, dt);
      // escorts: a steady stream from everywhere, faster as she gets hurt
      const alive = TM.ants.filter(a => a.alive && !a.queen).length, q = S.queen;
      S.spawnT -= dt;
      if (S.spawnT <= 0 && alive < S.cfg.cap * (1 + 0.5 * (S.n - 1))) {
        const r = Math.random(), type = r < 0.25 + 0.1 * S.rage ? 'soldier' : 'worker';
        const tgt = TM.GAME.targets.snack && Math.random() < 0.3 ? 'snack' : S.target;
        spawnFromAnywhere(TM, type, tgt, S.mult);
        S.spawnT = S.cfg.every * (1 - 0.18 * S.rage) / Math.sqrt(S.n);
      }
      if (q && q.alive) {
        const f = q.hp / q.maxHp;
        if (S.rage < 1 && f < 0.66) { S.rage = 1; TM.toast('The queen calls in the brutes!', 2200); for (let i = 0; i < 2; i++) spawnFromAnywhere(TM, 'brute', S.target, S.mult); }
        if (S.rage < 2 && f < 0.33) { S.rage = 2; q.speed *= 1.6; TM.toast('She\'s furious! Finish her!', 2200); for (let i = 0; i < 2 + S.n; i++) spawnFromAnywhere(TM, 'brute', S.target, S.mult); }
        if (q.state === 'act') { S.sitT += dt; TM.game.charge -= dt * 2.5; }
      }
      if (TM.game.charge <= 0 || S.sitT > 18) return this.lose('The queen drained your dock');
      if (TM.game.stolen >= 8) return this.lose('The ants stole every snack');
    },
    win() {
      S.done = true; for (const a of TM.ants) if (a.alive) TM.killAnt(a);
      const ch = TM.game.charge, stars = ch > 70 && TM.hp.cur > 40 ? 3 : ch > 35 ? 2 : 1;
      S.over = { win: true, title: 'The queen is down!', sub: `Long live the clay buddy. Dock at ${Math.round(ch)}%, ${TM.game.kills} ants squashed.`, stars };
      end(TM, S.over);
    },
    lose(msg) { S.done = true; S.over = { win: false, title: msg, sub: `The queen had ${Math.round(100 * (S.queen ? Math.max(0, S.queen.hp) / S.queen.maxHp : 1))}% health left.` }; end(TM, S.over); },
    clientUpdate() {},
    getState() { return S && { q: S.queen ? +(Math.max(0, S.queen.hp) / S.queen.maxHp).toFixed(3) : 1, ch: Math.round(TM.game.charge), over: S.over || null }; },
    setState(s) { if (!S || !s) return; S.qf = s.q; TM.game.charge = s.ch; if (s.over && !S.done) { S.done = true; end(TM, s.over); } },
    hud() {
      if (!S) return {};
      const qf = S.queen ? Math.max(0, S.queen.hp) / S.queen.maxHp : S.qf ?? 1;
      return { title: `Queen ant · ${Math.round(qf * 100)}%`, goal: `Dock charge ${Math.max(0, Math.round(TM.game.charge))}%${S.queen && S.queen.state === 'act' ? ' · SHE\'S ON THE DOCK!' : ''}`, frac: qf, color: '#b05a90' };
    },
    stop() { off.forEach(f => f()); off = []; scoreboard(TM, null); S = null; },
  };
  TM.registerMode(mode);
}
