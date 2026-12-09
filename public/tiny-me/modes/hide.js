// Hide and seek in the dark. The room lights go out (restored on stop). The seeker gets a flashlight and tags hiders
// with a sword hit. Hiders get a head start while the seeker is frozen and blind. Hiders can press C (Disguise) to turn
// into a room object (glass, can, ping pong ball, book, remote, grinder, mug); press again for the next one / back to the
// mannequin. Moving while disguised wobbles and ticks. Solo: hide from a bot seeker, or seek disguised bot hiders.
import { roomData, surfaces, spread, snap, players, inMatch, send, place, fmt, disposeAll, end, scoreboard, myId, setWeapons, isHost } from './lib.js';
import { makeBot, swingWatch, inSwing, disguiseMesh, DISGUISES, darken, flashlight, tick, los, hudButton, floorPts } from './bots.js';

export default function (TM) {
  const { THREE } = TM;
  let S = null, objs = [], off = [];
  const HEAD = 20;
  function spots(n) {
    const D = roomData(TM).hide || [], s = surfaces(TM).pts.filter(p => p[1] < 1.2);
    return spread(D.map(p => snap(TM, p)).concat(spread(s, 12, 0.6)), n, 0.8);
  }
  // disguise visuals: one object per id (me, bots, remote players)
  function setDisguise(id, k) {
    S.dg[id] = k;
    const old = S.dgMesh[id]; if (old) { TM.scene.remove(old); delete S.dgMesh[id]; }
    if (k >= 0) { const m = disguiseMesh(TM, DISGUISES[k]); TM.scene.add(m); objs.push(m); S.dgMesh[id] = m; }
    if (id === myId(TM)) { TM.hideSelf = k >= 0; if (k >= 0) TM.third = true; }
    const b = S.bots.find(b => b.id === id); if (b) b.robot.group.visible = k < 0;
  }
  function cycle() {
    if (!S || S.done) return;
    const me = myId(TM); if (S.seeker === me || S.out[me]) return;
    const cur = S.dg[me] ?? -1, next = cur < 0 ? Math.floor(Math.random() * DISGUISES.length) : (cur + 1 + Math.floor(Math.random() * (DISGUISES.length - 1))) % DISGUISES.length;
    const k = cur >= 0 && Math.random() < 0.25 ? -1 : next;   // sometimes back to the mannequin (press again)
    setDisguise(me, k); TM.toast(k < 0 ? 'Back to the mannequin' : `You're a ${DISGUISES[k]}. Stay still!`, 1300);
    send(TM, { dg: k });
  }
  const mode = {
    id: 'hide', name: 'Hide and seek', icon: '🔦', kind: 'pvp', badges: ['solo', 'pvp'], minPlayers: 1, maxPlayers: 4,
    blurb: 'Lights out! The seeker gets a flashlight and a sword. Hiders get a head start and can Disguise (C) as a glass, can, book, remote... Moving gives you away.',
    options: [{ key: 'role', label: 'Solo: you', choices: [['Hide', 'hide'], ['Seek', 'seek']], def: 'hide' }, { key: 'time', label: 'Length', choices: [['2 min', 120], ['3 min', 180]], def: 150 }],
    debug: () => S,
    start(opts = {}) {
      const pvp = inMatch(TM), me = myId(TM);
      S = { pvp, t: 0, time: opts.time || 150, head: opts.head ?? HEAD, done: false, dg: {}, dgMesh: {}, out: {}, bots: [], seeker: null, tickT: 0, lights: {} };
      if (pvp && TM.arena && TM.arena.on) S.seeker = opts.role === 'seek' ? me : TM.arena.bots[0].id;   // solo with bots: the menu's "Solo: you" picks my role
      else if (pvp) { const ps = players(TM); S.seeker = ps[Math.floor(Math.random() * ps.length)].id; }
      else if (opts.role === 'seek') {
        S.seeker = me;
        const sp = spots(4);
        ['Pip', 'Rusty', 'Nib', 'Bolt'].forEach((n, i) => { const b = makeBot(TM, { color: 0x9a9087, name: '', at: sp[i % sp.length] }); b.hider = true; S.bots.push(b); });
      } else {
        const b = makeBot(TM, { color: 0x3a3f4a, name: 'Seeker', at: TM.spawns[0] ? snap(TM, TM.spawns[0].slice(0, 3)) : floorPts(TM)[0], speed: 0.38 });
        b.seeker = true; S.bots.push(b); S.seeker = b.id;
      }
      this.role();
      for (const b of S.bots) { if (b.hider) setDisguise(b.id, Math.floor(Math.random() * DISGUISES.length)); b.sync(0); }
      setWeapons(TM, [1, 0, 0]); TM.swordOut = true;
      S.swing = swingWatch(TM);
      S.key = e => { if (e.code === 'KeyC' && !e.repeat && TM.playing) cycle(); }; addEventListener('keydown', S.key);
      off.push(TM.on('pvpHit', (from, to) => { if (S && !S.done && isHost(TM) && from === S.seeker && S.t > S.head) this.tag(to); }));
      TM.toast(S.seeker === me ? `You're the seeker. Counting to ${S.head}...` : `Hide! The seeker opens their eyes in ${S.head} s`, 2600);
    },
    // lights, flashlight, blindfold and the Disguise button for my role (again if the host's snapshot names another seeker)
    role() {
      const me = myId(TM), seek = S.seeker === me;
      if (S.undo) S.undo(); if (S.fl && S.fl.parent) S.fl.parent.remove(S.fl); if (S.btn) { S.btn.remove(); S.btn = null; } if (S.blind) { S.blind.remove(); S.blind = null; }
      S.undo = darken(TM, seek ? 0.035 : 0.05);
      S.fl = flashlight(TM, !seek); objs.push(S.fl);
      if (seek) { TM.camera.add(S.fl); S.fl.position.set(0.03, -0.02, 0); } else TM.scene.add(S.fl);
      if (!seek) S.btn = hudButton('Disguise (C)', cycle);
      TM.frozen = seek && S.t < S.head;
      if (TM.frozen) { S.blind = document.createElement('div'); Object.assign(S.blind.style, { position: 'fixed', inset: 0, background: '#000', zIndex: 15, pointerEvents: 'none', display: 'grid', placeItems: 'center', color: '#ffd9a8', font: '600 28px Fredoka,sans-serif' }); (document.getElementById('game') || document.body).append(S.blind); }
    },
    tag(id) {
      if (S.out[id] || id === S.seeker) return;
      S.out[id] = true; if (S.dg[id] >= 0) setDisguise(id, -1);
      const b = S.bots.find(b => b.id === id); if (b) { b.robot.group.visible = true; TM.puff(b.center(), 0xfff1c0, 2); }
      const name = b ? 'A hider' : (players(TM).find(p => p.id === id) || {}).name || 'You';
      TM.toast(id === myId(TM) ? 'Found you!' : `${name} was found!`, 1600);
    },
    hiders() { const ids = players(TM).map(p => p.id).concat(S.bots.map(b => b.id)); return ids.filter(id => id !== S.seeker); },
    seekerAI(b, dt) {
      if (S.t < S.head) { b.sync(dt); return; }
      // look for hiders in the flashlight cone
      const eye = b.center(), f = b.f + Math.sin(S.t * 1.7) * 0.5; b.look = f;
      const dir = new THREE.Vector3(-Math.sin(f), 0, -Math.cos(f));
      let seen = null;
      for (const p of players(TM)) {
        if (S.out[p.id]) continue;
        const c = new THREE.Vector3(...p.pose.p), d = c.clone().sub(eye), L = d.length(); if (L > 1.8) continue;
        const ang = d.clone().setY(0).normalize().dot(dir), dg = S.dg[p.id] >= 0, moving = p.pose.v > 0.05;
        const range = dg ? (moving ? 1.0 : 0.22) : 1.8;
        if (L < range && (ang > Math.cos(0.5) || L < 0.14) && los(TM, eye, c)) { seen = { id: p.id, pos: [c.x, c.y - TM.HALF, -c.z] }; break; }
      }
      if (seen) {
        b.chase = seen; b.lost = 2.5;
      } else if (b.chase) { b.lost -= dt; if (b.lost <= 0) b.chase = null; }
      if (b.chase) {
        b.go(b.chase.pos); b.step(dt, 1.35);
        if (Math.hypot(b.pos[0] - b.chase.pos[0], b.pos[2] - b.chase.pos[2]) < 0.15 && Math.abs(b.pos[1] - b.chase.pos[1]) < 0.2) { TM.puff(eye, 0xffffff, 1); this.tag(b.chase.id); b.chase = null; }
      } else {
        if (!b.path.length) { const s = spots(10), p = TM.pick(s.length ? s : floorPts(TM)); b.go(p); }
        b.step(dt);
      }
      b.sync(dt);
    },
    update(dt) {
      if (!S || S.done) return;
      S.t += dt;
      const me = myId(TM);
      if (S.seeker === me && S.t >= S.head && TM.frozen) { TM.frozen = false; if (S.blind) { S.blind.remove(); S.blind = null; } TM.toast('Ready or not! Find them (sword hits tag)', 1800); }
      if (S.blind) S.blind.textContent = `Counting... ${Math.ceil(S.head - S.t)}`;
      for (const b of S.bots) { if (b.seeker) this.seekerAI(b, dt); else b.sync(dt); }
      // I'm the seeker: my sword tags bots (and, on the host, the net's PvP hits tag players)
      if (S.seeker === me && S.t >= S.head && S.swing()) for (const b of S.bots) if (!S.out[b.id] && inSwing(TM, b.center(), 0.26)) this.tag(b.id);
      this.visual(dt);
      const left = this.hiders().filter(id => !S.out[id]);
      if (!left.length || S.t >= S.time) {
        const seekWin = !left.length;
        S.over = { seekWin, title: seekWin ? 'The seeker found everyone!' : 'The hiders win!', sub: seekWin ? `All found in ${fmt(S.t)}.` : `${left.length} still hidden when the time ran out.` };
        this.endMatch(S.over);
      }
    },
    visual(dt) {
      const me = myId(TM), ps = players(TM);
      // seeker's flashlight (not mine): follow the bot / remote robot
      if (S.seeker !== me) {
        const b = S.bots.find(b => b.id === S.seeker), P = ps.find(p => p.id === S.seeker);
        const c = b ? b.center() : P ? new THREE.Vector3(...P.pose.p) : null, f = b ? (b.look ?? b.f) : P ? P.pose.f : 0;
        S.fl.visible = !!c && S.t >= S.head;
        if (c) { S.fl.position.copy(c).add(new THREE.Vector3(0, 0.04, 0)); S.fl.rotation.set(-0.12, f, 0); }
      }
      // disguises follow their owner; wobble + tick when moving
      S.tickT -= dt;
      for (const [id, m] of Object.entries(S.dgMesh)) {
        let p = null, v = 0, f = 0;
        if (id === me) { const lp = TM.localPose(); p = lp.p; v = lp.v; f = lp.f; }
        else { const b = S.bots.find(b => b.id === id), P = ps.find(q => q.id === id); if (b) { const c = b.center(); p = [c.x, c.y, c.z]; v = b.moving ? b.speed : 0; f = b.f; } else if (P) { p = P.pose.p; v = P.pose.v || 0; f = P.pose.f; } }
        if (!p) continue;
        m.position.set(p[0], p[1] - TM.HALF, p[2]); m.rotation.y = f;
        const w = Math.min(1, v / 0.3); m.rotation.z = Math.sin(TM.simTime * 18) * 0.12 * w; m.rotation.x = Math.cos(TM.simTime * 15) * 0.08 * w;
        if (w > 0.2 && S.tickT <= 0) { const d = TM.player.position.distanceTo(new THREE.Vector3(...p)); if (d < 1.6) { tick(0.15 * (1 - d / 1.6) + (id === me ? 0.03 : 0)); S.tickT = 0.35; } }
      }
      // remote robots in disguise are hidden (veil)
      const P = TM.net && TM.net.players; if (P) for (const [id, q] of P) if (q.robot) q.robot.group.userData.veil = (S.dg[id] ?? -1) >= 0;
      if (TM.arena && TM.arena.on) for (const b of TM.arena.bots) b.robot.group.userData.veil = (S.dg[b.id] ?? -1) >= 0;   // disguised bots
      scoreboard(TM, this.hiders().map(id => ({ name: (S.bots.find(b => b.id === id) ? 'Bot' : (ps.find(p => p.id === id) || {}).name || '?'), me: id === me, score: S.out[id] ? 'found' : 'hidden' })), '🔦 Hiders');
    },
    endMatch(o) {
      S.done = true; const me = myId(TM), seeker = S.seeker === me, win = seeker ? o.seekWin : !o.seekWin && !S.out[me];
      end(TM, { win, title: o.title, sub: o.sub, stars: win ? (seeker ? (S.t < S.time * 0.5 ? 3 : 2) : (S.dg[me] >= 0 ? 3 : 2)) : 0 });
    },
    onNet(topic, d, from) { if (S && d && d.dg !== undefined && from !== myId(TM)) setDisguise(from, d.dg); },
    clientUpdate(dt) {
      if (!S || S.done) return; S.t += dt;
      const me = myId(TM); if (S.seeker === me && S.t >= S.head && TM.frozen) { TM.frozen = false; if (S.blind) { S.blind.remove(); S.blind = null; } }
      if (S.blind) S.blind.textContent = `Counting... ${Math.ceil(S.head - S.t)}`;
      this.visual(dt);
    },
    getState() { return S && S.pvp ? { t: +S.t.toFixed(1), sk: S.seeker, out: S.out, dg: S.dg, over: S.over || null } : null; },
    setState(s) {
      if (!S || !s) return;
      S.t = s.t; S.out = s.out || {};
      if (s.sk && s.sk !== S.seeker) { S.seeker = s.sk; if ((S.dg[myId(TM)] ?? -1) >= 0 && s.sk === myId(TM)) setDisguise(myId(TM), -1); this.role(); }   // a client's first snapshot names the host's seeker
      for (const [id, k] of Object.entries(s.dg || {})) if (id !== myId(TM) && (S.dg[id] ?? -1) !== k) setDisguise(id, k);
      if (S.out[myId(TM)] && (S.dg[myId(TM)] ?? -1) >= 0) setDisguise(myId(TM), -1);
      if (s.over && !S.done) this.endMatch(s.over);
    },
    hud() {
      if (!S) return {};
      const me = myId(TM), left = this.hiders().filter(id => !S.out[id]).length;
      if (S.t < S.head) return { title: `Hide and seek · head start ${Math.ceil(S.head - S.t)}`, goal: S.seeker === me ? 'Eyes closed. Counting...' : 'Hide! Press C to disguise as an object', frac: S.t / S.head, color: '#ffd24a' };
      if (S.seeker === me) return { title: `Seek · ${fmt(S.time - S.t)}`, goal: `${left} hiding. Sword-hit anything that looks off`, frac: 1 - S.t / S.time, color: '#ffd24a' };
      return { title: `Hide · ${fmt(S.time - S.t)}`, goal: S.out[me] ? 'You were found. Watch the rest!' : (S.dg[me] ?? -1) >= 0 ? `You're a ${DISGUISES[S.dg[me]]}. Stand still!` : 'Stay out of the light. C = disguise', frac: 1 - S.t / S.time };
    },
    stop() {
      off.forEach(f => f()); off = [];
      if (S) {
        if (S.undo) S.undo(); if (S.key) removeEventListener('keydown', S.key); if (S.btn) S.btn.remove(); if (S.blind) S.blind.remove();
        if (S.fl && S.fl.parent) S.fl.parent.remove(S.fl);
        S.bots.forEach(b => b.dispose());
        const P = TM.net && TM.net.players; if (P) for (const q of P.values()) if (q.robot) q.robot.group.userData.veil = false;
      }
      TM.hideSelf = false; TM.frozen = false; TM.swordOut = false;
      disposeAll(TM, objs); scoreboard(TM, null); S = null;
    },
  };
  TM.registerMode(mode);
}
