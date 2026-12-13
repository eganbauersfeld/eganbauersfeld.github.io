// Beer run (PvP capture the flag). Two teams, each with a Coors can at its base (apartment: coffee table vs bar top).
// Grab the other team's can, carry it home to score. Carriers walk slower and can't shoot. A hit drops the can;
// touch your own dropped can to send it home. First to 3 or most after the timer. Solo: you + a bot vs 2 bots.
import { roomData, surfaces, spread, snap, players, inMatch, send, place, fmt, disposeAll, end, scoreboard, myId, makeBeacon, setWeapons, isHost } from './lib.js';
import { makeBot, swingWatch, inSwing, shotHits, shotsSeen, canMesh } from './bots.js';

const TEAM = [{ name: 'Blue', col: 0x4a8fe0, css: '#4a8fe0' }, { name: 'Orange', col: 0xe8834a, css: '#e8834a' }];
const TOUCH = 0.11;

export default function (TM) {
  const { THREE } = TM;
  let S = null, objs = [], off = [];
  function bases() {
    const D = roomData(TM).beer;
    if (D && D.bases && D.bases.length >= 2) return D.bases.map(p => snap(TM, p));
    const c = surfaces(TM).pts.filter(p => p[1] < 0.8); let best = null, bd = -1;   // no beer data: two reachable spots far apart
    for (let k = 0; k < 300; k++) { const a = TM.pick(c), b = TM.pick(c), d = Math.hypot(a[0] - b[0], a[2] - b[2]); if (d > bd) { bd = d; best = [a, b]; } }
    return best;
  }
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]) + Math.abs(a[1] - b[1]) * 0.6;
  // everyone in the match as {id, name, team, pos (pack feet), bot?}
  function members() {
    const out = [];
    for (const p of players(TM)) out.push({ id: p.id, name: p.name, me: p.me, team: S.team[p.id] ?? 0, pos: [p.pose.p[0], p.pose.p[1] - TM.HALF, -p.pose.p[2]] });
    for (const b of S.bots) out.push({ id: b.id, name: b.name, team: b.team, pos: b.pos, bot: b });
    return out;
  }
  function drop(f, at) { f.st = 'drop'; f.by = null; f.pos = snap(TM, [at[0], at[1] + 0.05, at[2]], 0.1, 1.5); f.t = 25; TM.toast(`${TEAM[f.team].name} beer dropped!`, 1200); }
  const mode = {
    id: 'beer', name: 'Beer run', icon: '🍺', kind: 'pvp', badges: ['solo', 'pvp'], minPlayers: 1, maxPlayers: 4,
    blurb: "Capture the flag with Coors cans. Steal the other team's beer and carry it to your base. Carriers are slow and can't shoot; one hit drops it. First to 3.",
    options: [{ key: 'time', label: 'Length', choices: [['3 min', 180], ['5 min', 300]], def: 180 }, { key: 'caps', label: 'Captures', choices: [['3', 3], ['5', 5]], def: 3 }],
    debug: () => S,
    start(opts = {}) {
      const pvp = inMatch(TM), B = bases();
      S = { pvp, t: 0, time: opts.time || 180, caps: opts.caps || 3, sc: [0, 0], team: {}, bots: [], done: false, bases: B, hp0: TM.hp.cur, cd: {} };
      const ps = players(TM).slice().sort((a, b) => (a.id < b.id ? -1 : 1));
      ps.forEach((p, i) => { S.team[p.id] = i % 2; });
      S.flags = [0, 1].map(t => ({ team: t, st: 'home', by: null, pos: B[t].slice(), t: 0 }));
      S.cans = [0, 1].map(t => { const c = canMesh(TM, 0xc9ced6, TEAM[t].col); TM.scene.add(c); objs.push(c); return c; });
      S.rings = [0, 1].map(t => { const r = makeBeacon(TM, TEAM[t].col); r.position.copy(TM.toV(B[t])); objs.push(r); return r; });
      if (!pvp) {   // solo: you + one bot (Blue) vs two bots (Orange)
        S.team[myId(TM)] = 0;
        [['Buddy', 0], ['Rusty', 1], ['Pip', 1]].forEach(([n, t], i) => {
          const at = snap(TM, [B[t][0] + (i - 1) * 0.15, B[t][1], B[t][2] + 0.12]);
          const b = makeBot(TM, { color: TEAM[t].col, name: n, at, speed: 0.4 }); b.team = t; b.role = i === 1 ? 'def' : 'atk'; b.hitCd = 0; S.bots.push(b);
        });
      }
      const mine = S.team[myId(TM)] ?? 0;
      place(TM, snap(TM, [B[mine][0] + 0.12, B[mine][1], B[mine][2] - 0.1]));
      setWeapons(TM, [2, 1, 1]);
      S.swing = swingWatch(TM);
      off.push(TM.on('pvpHit', (from, to) => { if (!S || S.done || !isHost(TM)) return; const f = S.flags.find(f => f.st === 'carry' && f.by === to); if (f) { const m = members().find(m => m.id === to); if (m) drop(f, m.pos); } }));
      TM.toast(`You're on ${TEAM[mine].name}! Steal the ${TEAM[1 - mine].name} beer`, 2600);
    },
    botAI(b, dt, all) {
      b.hitCd -= dt;
      const enemyFlag = S.flags[1 - b.team], myFlag = S.flags[b.team];
      const carrying = enemyFlag.st === 'carry' && enemyFlag.by === b.id;
      let goal;
      if (carrying) goal = S.bases[b.team];
      else if (myFlag.st === 'drop') goal = myFlag.pos;
      else if (myFlag.st === 'carry') goal = (all.find(m => m.id === myFlag.by) || {}).pos;
      else if (enemyFlag.st === 'carry') goal = (all.find(m => m.id === enemyFlag.by) || {}).pos;   // escort
      else if (b.role === 'def') { const foe = all.filter(m => m.team !== b.team).sort((x, y) => dist(x.pos, S.bases[b.team]) - dist(y.pos, S.bases[b.team]))[0]; goal = foe && dist(foe.pos, S.bases[b.team]) < 1.4 ? foe.pos : S.bases[b.team]; }
      else goal = enemyFlag.pos;
      if (goal) { if (!b.goal || dist(b.goal, goal) > 0.15 || (!b.path.length && dist(b.pos, goal) > 0.08)) b.go(goal); b.step(dt, carrying ? 0.7 : 1); }
      // bonk enemies in reach
      if (b.hitCd <= 0) for (const m of all) if (m.team !== b.team && dist(m.pos, b.pos) < 0.16) {
        b.hitCd = 1.1; b.face(m.pos); TM.puff(TM.toV([m.pos[0], m.pos[1] + 0.08, m.pos[2]]), 0xffffff, 1.2);
        if (m.me) TM.damagePlayer(7, TM.toV([b.pos[0], b.pos[1] + 0.08, b.pos[2]]));
        else if (m.bot) { m.bot.stun = 1.2; }
        const f = S.flags.find(f => f.st === 'carry' && f.by === m.id); if (f) drop(f, m.pos);
        break;
      }
    },
    update(dt) {
      if (!S || S.done) return;
      S.t += dt;
      const all = members(), me = myId(TM);
      for (const b of S.bots) { this.botAI(b, dt, all); b.sync(dt); }
      // my hits on bots (sword or shots) stun them and drop what they carry
      const sw = S.swing();
      for (const b of S.bots) {
        if (b.team === S.team[me]) continue;
        const c = b.center();
        if (shotHits(TM, c) > 0 || (sw && inSwing(TM, c))) { b.stun = 2; TM.puff(c, 0xffe08a, 1.5); const f = S.flags.find(f => f.st === 'carry' && f.by === b.id); if (f) drop(f, b.pos); }
      }
      shotsSeen(TM);
      // I got hurt while carrying: drop it
      if (TM.hp.cur < S.hp0 - 0.5) { const f = S.flags.find(f => f.st === 'carry' && f.by === me); const m = all.find(m => m.id === me); if (f && m) drop(f, m.pos); }
      S.hp0 = TM.hp.cur;
      // touches
      for (const f of S.flags) {
        if (f.st === 'drop') { f.t -= dt; if (f.t <= 0) { f.st = 'home'; f.pos = S.bases[f.team].slice(); } }
        if (f.st === 'carry') { const c = all.find(m => m.id === f.by); if (!c) { f.st = 'home'; f.pos = S.bases[f.team].slice(); continue; } f.pos = c.pos.slice(); }
        for (const m of all) {
          if (m.bot && m.bot.stun > 0) continue;
          if (f.st !== 'carry' && dist(m.pos, f.pos) < TOUCH) {
            if (m.team === f.team) { if (f.st === 'drop') { f.st = 'home'; f.pos = S.bases[f.team].slice(); TM.toast(`${m.name} returned the ${TEAM[f.team].name} beer`, 1300); } }
            else if (!S.flags.some(o => o.st === 'carry' && o.by === m.id)) { f.st = 'carry'; f.by = m.id; TM.toast(`${m.name} grabbed the ${TEAM[f.team].name} beer!`, 1500); }
          }
        }
        if (f.st === 'carry') { const c = all.find(m => m.id === f.by); if (c && dist(c.pos, S.bases[c.team]) < TOUCH + 0.03) {
          S.sc[c.team]++; f.st = 'home'; f.by = null; f.pos = S.bases[f.team].slice();
          TM.toast(`${c.name} scores for ${TEAM[c.team].name}! ${S.sc[0]} : ${S.sc[1]}`, 2000);
        } }
      }
      this.visual(dt); this.board();
      if (S.sc[0] >= S.caps || S.sc[1] >= S.caps || S.t >= S.time) {
        const w = S.sc[0] === S.sc[1] ? -1 : S.sc[0] > S.sc[1] ? 0 : 1;
        S.over = { w, title: w < 0 ? 'Draw!' : `${TEAM[w].name} wins the beer run!`, sub: `${TEAM[0].name} ${S.sc[0]} : ${S.sc[1]} ${TEAM[1].name}` };
        this.endMatch(S.over);
      }
    },
    visual(dt) {
      const me = myId(TM), carrying = S.flags.some(f => f.st === 'carry' && f.by === me);
      TM.speedMul = carrying ? 0.65 : 1; TM.noFire = carrying;
      const ps = players(TM);
      S.flags.forEach((f, i) => {
        const c = S.cans[i]; let p = f.pos;
        if (f.st === 'carry') { const pl = ps.find(q => q.id === f.by), b = S.bots.find(q => q.id === f.by); p = pl ? [pl.pose.p[0], pl.pose.p[1] - TM.HALF, -pl.pose.p[2]] : b ? b.pos : p; c.position.copy(TM.toV([p[0], p[1] + 0.16, p[2]])); c.scale.setScalar(0.6); c.rotation.z = 0.3; }
        else { c.position.copy(TM.toV(p)); c.scale.setScalar(f.st === 'drop' ? 0.8 : 0.75); c.rotation.z = f.st === 'drop' ? Math.PI / 2 : 0; c.rotation.y += dt * 1.5; }
      });
    },
    board() { const me = S.team[myId(TM)] ?? 0; scoreboard(TM, [0, 1].map(t => ({ name: TEAM[t].name + (t === me ? ' (you)' : ''), me: t === me, score: S.sc[t], tag: S.flags[1 - t].st === 'carry' ? '🍺' : '' })), `First to ${S.caps}`); },
    endMatch(o) { S.done = true; const mine = S.team[myId(TM)] ?? 0; end(TM, { win: o.w === mine, title: o.title, sub: o.sub, stars: o.w === mine ? (S.sc[1 - mine] === 0 ? 3 : 2) : 0 }); },
    clientUpdate(dt) { if (!S || S.done) return; S.t += dt; this.visual(dt); this.board(); },
    getState() { return S && S.pvp ? { t: +S.t.toFixed(1), sc: S.sc, tm: S.team, f: S.flags.map(f => [f.st, f.by, f.pos.map(v => +v.toFixed(2))]), over: S.over || null } : null; },
    setState(s) {
      if (!S || !s) return;
      S.t = s.t; S.sc = s.sc; S.team = s.tm || S.team;
      (s.f || []).forEach((a, i) => Object.assign(S.flags[i], { st: a[0], by: a[1], pos: a[2] }));
      if (s.over && !S.done) this.endMatch(s.over);
    },
    hud() {
      if (!S) return {};
      const mine = S.team[myId(TM)] ?? 0, me = myId(TM), carry = S.flags.some(f => f.st === 'carry' && f.by === me), lost = S.flags[mine].st !== 'home';
      return { title: `Beer run · ${fmt(S.time - S.t)} · ${S.sc[0]} : ${S.sc[1]}`, goal: carry ? 'You have the beer! Get it home (slow, no gun)' : lost ? 'They took your beer! Hit the carrier or touch it to return it' : `Steal the ${TEAM[1 - mine].name} beer`, frac: S.sc[mine] / S.caps, color: TEAM[mine].css };
    },
    stop() { off.forEach(f => f()); off = []; if (S) S.bots.forEach(b => b.dispose()); disposeAll(TM, objs); scoreboard(TM, null); TM.speedMul = 1; TM.noFire = false; S = null; },
  };
  TM.registerMode(mode);
}
