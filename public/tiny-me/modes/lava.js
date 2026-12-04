// Floor is lava: spilled juice floods the room in steps. Get up high and stay out of it.
// Solo or co-op (2-4 robots survive together). Lava height comes from the room's own furniture heights.
import { surfaces, players, inMatch, send, place, fmt, makeBeacon, disposeAll, end, scoreboard, myId } from './lib.js';

const DIFF = { easy: { hold: 15, steps: 4, top: 0.9, lives: 3, dps: 30, lower: true }, normal: { hold: 12, steps: 5, top: 0.92, lives: 2, dps: 40 }, hard: { hold: 9, steps: 6, top: 0.92, lives: 1, dps: 55 } };

export default function (TM) {
  const { THREE } = TM;
  let S = null, objs = [], beacons = [];
  // lava levels: the robot has to keep finding higher ground, ending where only a few spots are still dry
  function levels(cfg) {
    // tiers = heights with a decent amount of standing room (couch seats, tables...). The last level stays just under
    // the highest big tier you can reach, so there's always somewhere to go; easy keeps one tier lower dry too.
    const s = surfaces(TM), cellA = s.step * s.step, bins = new Map();
    for (const p of s.pts) if (p[1] > 0.08 && p[1] < 1.25) { const k = Math.round(p[1] / 0.04); bins.set(k, (bins.get(k) || 0) + cellA); }
    const tiers = [...bins.entries()].filter(([, a]) => a >= 1.0).map(([k]) => k * 0.04).filter(h => h <= cfg.top).sort((a, b) => a - b);
    let fin = tiers.length ? tiers[tiers.length - 1] - 0.07 : 0.4;
    if (cfg.lower && tiers.length > 1) fin = tiers[tiers.length - 2] - 0.07;
    fin = Math.max(0.2, fin);
    const out = [];
    for (let k = 0; k < cfg.steps; k++) out.push(+(0.035 + (fin - 0.035) * k / (cfg.steps - 1)).toFixed(3));
    S_tiers = tiers;
    return out;
  }
  let S_tiers = [];
  function safeSpots(level, near, n = 4) {
    const pts = surfaces(TM).pts.filter(p => p[1] > level + 0.04 && p[1] < level + 0.75);
    pts.sort((a, b) => Math.hypot(a[0] - near[0], a[2] - near[2]) - Math.hypot(b[0] - near[0], b[2] - near[2]));
    const out = [];
    for (const p of pts) { if (out.every(o => Math.hypot(o[0] - p[0], o[2] - p[2]) > 0.6)) out.push(p); if (out.length >= n) break; }
    return out;
  }
  function highest() { const pts = surfaces(TM).pts.filter(p => p[1] < 1.25); let b = pts[0]; for (const p of pts) if (p[1] > b[1]) b = p; return b || [0, 0.5, 0]; }
  function build() {
    const s = surfaces(TM), [x0, x1, z0, z1] = s.box, w = x1 - x0 + 2, d = z1 - z0 + 2;
    const mat = new THREE.MeshStandardMaterial({ color: 0xff7a1c, emissive: 0xff4a00, emissiveIntensity: 0.55, roughness: 0.15, metalness: 0, transparent: true, opacity: 0.82 });
    const geo = new THREE.PlaneGeometry(w, d, 48, 48).rotateX(-Math.PI / 2);
    const lava = new THREE.Mesh(geo, mat); lava.position.set((x0 + x1) / 2, -0.05, -(z0 + z1) / 2); lava.receiveShadow = true; lava.renderOrder = 2;
    TM.scene.add(lava); objs.push(lava);
    const base = geo.attributes.position.array.slice();
    const bub = [];
    const bm = new THREE.MeshStandardMaterial({ color: 0xffb04a, emissive: 0xff6a10, emissiveIntensity: 0.8, transparent: true, opacity: 0.9 });
    for (let i = 0; i < 26; i++) { const b = new THREE.Mesh(new THREE.SphereGeometry(0.012, 8, 6), bm); b.visible = false; TM.scene.add(b); objs.push(b); bub.push({ m: b, t: Math.random() * 2, life: 1 }); }
    return { lava, geo, base, bub, mat };
  }
  const mode = {
    id: 'lava', name: 'Floor is lava', icon: '🧃', kind: 'any', badges: ['solo', 'coop'], minPlayers: 1, maxPlayers: 4,
    blurb: 'Spilled juice floods the room in waves. Jump to higher ground before it rises, and keep your feet dry.',
    options: [{ key: 'diff', label: 'Difficulty', choices: [['Easy', 'easy'], ['Normal', 'normal'], ['Hard', 'hard']], def: 'normal' }],
    debug: () => S,   // tests and QA: live mode state
    tiers: () => S_tiers,
    start(opts = {}) {
      const cfg = { ...DIFF[opts.diff] || DIFF.normal };
      if (opts.hold) cfg.hold = opts.hold; if (opts.steps) cfg.steps = opts.steps; if (opts.lives) cfg.lives = opts.lives;
      const lv = levels(cfg);
      S = { cfg, lv, t: 0, grace: 7, rise: 4, level: -0.05, step: -1, lives: cfg.lives, lost: 0, hopT: 0, out: {}, wasDown: false, dur: 7 + lv.length * (4 + cfg.hold), vis: build(), done: false, nextBeacon: -1 };
      TM.toast('The juice is spilling! Get off the floor!', 3000);
    },
    // lava height over time (host decides, clients mirror)
    levelAt(t) {
      const { lv, grace, rise, cfg } = S;
      if (t < grace) return { h: -0.05, step: -1, next: lv[0], tNext: grace - t };
      const k = Math.floor((t - grace) / (rise + cfg.hold)), u = (t - grace) - k * (rise + cfg.hold);
      if (k >= lv.length) return { h: lv[lv.length - 1], step: lv.length - 1, next: null, tNext: 0 };
      const from = k ? lv[k - 1] : -0.05, h = u < rise ? from + (lv[k] - from) * (u / rise) : lv[k];
      return { h, step: k, next: lv[k + 1] ?? null, tNext: rise + cfg.hold - u };
    },
    tick(dt, host) {
      if (!S || S.done) return;
      S.t += dt;   // clients run the clock too; the host's snapshots correct it
      const L = this.levelAt(S.t); S.level = L.h;
      if (L.step !== S.step) {
        S.step = L.step;
        if (L.step >= 0) TM.toast(L.step === S.lv.length - 1 ? 'Last rise! Hold on!' : `The juice is rising to ${Math.round(S.lv[L.step] * 100)} cm`, 2200);
      }
      // visuals: wobbling surface + bubbles
      const v = S.vis, now = TM.simTime, pa = v.geo.attributes.position;
      v.lava.position.y = S.level;
      for (let i = 0; i < pa.count; i++) { const x = v.base[i * 3], z = v.base[i * 3 + 2]; pa.array[i * 3 + 1] = Math.sin(x * 9 + now * 2.1) * 0.0025 + Math.cos(z * 7 - now * 1.7) * 0.0025; }
      pa.needsUpdate = true; v.mat.emissiveIntensity = 0.5 + Math.sin(now * 3) * 0.08;
      const me = TM.player.position;
      for (const b of v.bub) {
        b.t -= dt;
        if (b.t <= 0) { b.life = b.t = 0.6 + Math.random() * 1.4; b.m.position.set(me.x + (Math.random() - 0.5) * 3, S.level, me.z + (Math.random() - 0.5) * 3); }
        const k = 1 - b.t / b.life; b.m.visible = S.level > 0 && k < 0.95; b.m.scale.set(0.4 + k * 0.9, 0.25 + k * 0.5, 0.4 + k * 0.9); b.m.position.y = S.level + 0.002;
      }
      // beacons: dry spots for the NEXT level near me, shown while the juice is holding
      const nextH = L.next != null ? L.next : null, nb = nextH != null && L.tNext < S.cfg.hold + 1 ? S.step : -2;
      if (nb !== S.nextBeacon) {
        S.nextBeacon = nb; disposeAll(TM, beacons);
        if (nextH != null) for (const p of safeSpots(nextH, [me.x, 0, -me.z])) { const b = makeBeacon(TM); b.position.copy(TM.toV(p)); beacons.push(b); }
      }
      for (const b of beacons) { b.userData.gem.rotation.y += dt * 2; b.userData.gem.position.y = 0.09 + Math.sin(now * 3) * 0.01; }
      // my feet in the juice: burn + hot-foot hop
      const ft = me.y - TM.HALF;
      S.hopT -= dt;
      if (!S.out[myId(TM)] && TM.hp.down <= 0 && S.level > 0 && ft < S.level + 0.006 && !TM.zip) {
        TM.damagePlayer(S.cfg.dps * dt);
        if (S.hopT <= 0 && TM.hp.down <= 0) { TM.damagePlayer(S.cfg.dps * 0.3); TM.player.velocity.y = Math.max(TM.player.velocity.y, 2.1); S.hopT = 0.35; TM.puff(new THREE.Vector3(me.x, S.level + 0.01, me.z), 0xff9a3a, 1.2); }
      }
      // knocked out in the juice
      const down = TM.hp.down > 0;
      if (down && !S.wasDown) {
        S.lives--; S.lost++;
        if (S.lives <= 0) {
          if (!inMatch(TM)) return this.lose('You melted in the juice');
          S.out[myId(TM)] = true; send(TM, { k: 'out' }); TM.toast('Out! Watch your team finish', 2500);
        } else TM.toast(`Melted! ${S.lives} ${S.lives === 1 ? 'life' : 'lives'} left`, 2000);
      }
      if (!down && S.wasDown) { place(TM, highest()); }   // reboot on the highest dry spot
      S.wasDown = down;
      if (S.out[myId(TM)]) { TM.hp.cur = TM.hp.max; place(TM, highest()); }   // spectating from the top
      if (!host) return;
      // host: win / lose
      const alive = players(TM).filter(p => !S.out[p.id]);
      if (inMatch(TM) && !alive.length) return this.lose('Everyone melted');
      if (S.t >= S.dur) {
        const stars = S.lost === 0 ? (TM.hp.cur / TM.hp.max > 0.5 ? 3 : 2) : 1;
        S.done = true;
        send(TM, { k: 'end', win: true });
        end(TM, { win: true, title: 'High and dry!', sub: inMatch(TM) ? `${alive.length} of ${players(TM).length} buddies stayed dry.` : `You survived ${fmt(S.dur)} of rising juice${S.lost ? ` (melted ${S.lost}×)` : ' without melting once'}.`, stars });
      }
    },
    lose(msg) { S.done = true; send(TM, { k: 'end', win: false }); end(TM, { win: false, title: msg, sub: `The juice got you at ${Math.round(S.level * 100)} cm, ${fmt(S.dur - S.t)} from the end.` }); },
    update(dt) { this.tick(dt, true); if (inMatch(TM)) scoreboard(TM, players(TM).map(p => ({ name: p.name, me: p.me, score: S && S.out[p.id] ? 'out' : 'dry' })), 'Robots'); },
    clientUpdate(dt) { this.tick(dt, false); },
    onNet(topic, data, from) { if (!S || !data) return; if (data.k === 'out' && TM.netRole === 'host') S.out[from] = true; },
    getState() { return S && { t: +S.t.toFixed(2), out: Object.keys(S.out), done: S.done }; },
    setState(s) { if (!S || !s) return; S.t = +s.t || 0; for (const id of s.out || []) S.out[id] = true; },
    hud() {
      if (!S) return {};
      const L = this.levelAt(S.t);
      const goal = L.step < 0 ? `Juice spills in ${Math.ceil(L.tNext)}… get up high!` : L.next != null ? `Juice at ${Math.round(S.level * 100)} cm · rising to ${Math.round(L.next * 100)} cm in ${Math.ceil(L.tNext)}s` : `Final level! Hold on ${Math.ceil(S.dur - S.t)}s`;
      return { title: `Floor is lava · ${'♥'.repeat(Math.max(0, S.lives))}`, goal, frac: 1 - S.t / S.dur, color: '#ff8a3a' };
    },
    stop() { disposeAll(TM, objs); disposeAll(TM, beacons); scoreboard(TM, null); S = null; },
  };
  TM.registerMode(mode);
}
