// Pea brawl (PvP): full weapons, eliminations score. First to the target score wins.
// Solo it becomes Ant squash: squash 30 ants from every direction as fast as you can.
import { players, inMatch, fmt, end, scoreboard, myId, setWeapons, antBites, spawnFromAnywhere, isHost } from './lib.js';

export default function (TM) {
  let S = null, off = [];
  const mode = {
    id: 'brawl', name: 'Pea brawl', icon: '🟢', kind: 'pvp', badges: ['solo', 'pvp'], minPlayers: 1, maxPlayers: 4, usesAnts: true,
    blurb: "PvP: every character's weapons, from peas to greatswords. Knock out other players by draining their health; first to the elimination goal wins. Solo: squash 30 ants against the clock.",
    options: [{ key: 'goal', label: 'Eliminations to win', choices: [['5', 5], ['10', 10], ['15', 15]], def: 10 }],
    debug: () => S,   // tests and QA: live mode state
    start(opts = {}) {
      const pvp = inMatch(TM);
      S = { pvp, t: 0, time: 150, goal: Math.min(30, opts.goal || 10), score: {}, kills: 0, need: opts.need || 30, spawnT: 1.5, done: false };
      setWeapons(TM, pvp ? [2, 2, 1] : [2, 2, 1]);
      if (pvp) {
        off.push(TM.on('pvpKO', (from, to) => { if (!S || S.done || !isHost(TM) || from === to) return; S.score[from] = (S.score[from] || 0) + 1; }));   // health-based: you score by eliminating players
        TM.toast(`Pea brawl! First to ${S.goal} eliminations`, 2200);
      } else {
        off.push(TM.on('antKilled', () => { if (S && !S.done) S.kills++; }));
        TM.toast(`Squash ${S.need} ants as fast as you can!`, 2400);
      }
    },
    update(dt) {
      if (!S || S.done) return;
      S.t += dt;
      if (!S.pvp) {
        antBites(TM, dt, 0.6);
        S.spawnT -= dt;
        const alive = TM.ants.filter(a => a.alive).length, left = S.need - S.kills - alive;
        if (S.spawnT <= 0 && alive < 10 && left > 0) {
          const T = Object.keys(TM.GAME.targets), type = Math.random() < 0.2 + S.kills / 100 ? 'soldier' : 'worker';
          spawnFromAnywhere(TM, type, TM.pick(T), 1 + S.kills / 40); S.spawnT = 0.9 + Math.random() * 0.6;
        }
        if (S.kills >= S.need) { S.done = true; const stars = S.t < 75 ? 3 : S.t < 110 ? 2 : 1; return end(TM, { win: true, title: `${S.need} ants squashed!`, sub: `Time: ${fmt(S.t)}. Under 75 s for 3 stars.`, stars }); }
        if (S.t >= 180) { S.done = true; return end(TM, { win: false, title: 'Too slow', sub: `You squashed ${S.kills} of ${S.need} ants in 3 minutes.` }); }
        return;
      }
      this.board();
      const ps = players(TM), top = ps.slice().sort((a, b) => (S.score[b.id] || 0) - (S.score[a.id] || 0))[0];
      if ((S.score[top.id] || 0) >= S.goal || S.t >= S.time) {
        S.over = { title: `${top.name} wins the brawl!`, sub: ps.map(p => `${p.name} ${Math.round(S.score[p.id] || 0)}`).join(' · '), winners: [top.id] };
        this.endMatch(S.over);
      }
    },
    board() { scoreboard(TM, players(TM).map(p => ({ name: p.name, me: p.me, score: Math.round(S.score[p.id] || 0) })).sort((a, b) => b.score - a.score), `First to ${S.goal} eliminations`); },
    endMatch(o) { S.done = true; end(TM, { win: o.winners.includes(myId(TM)), title: o.title, sub: o.sub, stars: 3 }); },
    clientUpdate(dt) { if (S && !S.done) { S.t += dt; this.board(); } },
    getState() { return S && S.pvp ? { t: +S.t.toFixed(1), sc: S.score, over: S.over || null } : null; },
    setState(s) { if (!S || !s) return; S.t = s.t; S.score = s.sc || {}; S.pvp = true; if (s.over && !S.done) this.endMatch(s.over); },
    hud() {
      if (!S) return {};
      if (!S.pvp) return { title: `Ant squash · ${fmt(S.t)}`, goal: `${S.kills} / ${S.need} ants squashed`, frac: S.kills / S.need };
      const mine = Math.round(S.score[myId(TM)] || 0);
      return { title: `Pea brawl · ${fmt(S.time - S.t)}`, goal: `Eliminations: ${mine} / ${S.goal}`, frac: mine / S.goal, color: '#7bd36a' };
    },
    stop() { off.forEach(f => f()); off = []; scoreboard(TM, null); S = null; },
  };
  TM.registerMode(mode);
}
