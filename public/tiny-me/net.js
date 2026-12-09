// Multiplayer (owned by the Multiplayer agent): lobby + host-authoritative sync over the artifact `room` capability.
//
// TRANSPORT: `await claude.use('room')` on claude.ai when it resolves and this page may emit (a probe emit on the lobby;
// no Contributor access -> not_permitted). Otherwise ./net-peer.js: PeerJS (WebRTC + public broker), host relays, same API,
// so the game also plays multiplayer off claude.ai (any static host). `?mock` loads ./net-mock.js (BroadcastChannel) for
// tests; `?peer` forces PeerJS. Invite links: `?join=CODE#pack` auto-joins. If nothing loads the game stays solo.
//
// ROOMS: the lobby is the artifact room (presence only: who's here + open matches). A match is the named room
// `tm-<code>` (4-letter code). Everything below happens in the match room.
//
// PRESENCE (match room, every page, ~15 Hz while moving; JSON, untrusted, validated on read):
//   { n: name, c: '#rrggbb', q: pose, hp: int,
//     h: (host only) { ep: epoch, code, pack, mode, opts, ph: 'lobby'|'play', st: startId, max, pl: [peer ids in slot order], ov: {win,t,s,st}|null } }
//   pose q = [x,y,z mm, facing*1000, speed*100, vx,vy,vz cm/s, flags, weaponIdx, pitch*100, shotCount, heldPropId|-1, yaw*1000]
//   flags: 1 air, 2 held, 4 zip, 8 climb, 16 firing, 32 swing, 64 down, 128 hidden.  Positions are three.js coords.
// LOBBY PRESENCE: { tm: { n: name, m: { code, hn: hostName, pack, mode, n: players, max, ph } | null } }
//
// EVENT TOPICS (declare all three as "interact"):
//   tm.snap  host -> all, ~12 Hz, <= ~3.7 KiB: { st, s: seq, g: [state, wave, kills, stolen, charge*10, noise*10, target, countdown*10, toSpawn, mult*1000],
//            a: [[id, type, x,y,z mm, fx,fy,fz *100, ux,uy,uz *100, hp*10, hpMax*10, state, cookie|-1]], ac: 1 (ant list complete),
//            k: cookie states string (p plate, c carried, r returning, g gone), d: door bits string,
//            p: [[pid, x,y,z mm, qx,qy,qz,qw *1000, vx,vy,vz mm/s, wx,wy,wz *100, flags(1 held, 2 asleep)]], r: [[rig, x,y,z, qx,qy,qz,qw, vx,vy,vz]],
//            x: [dead breakable pids], y: TM.toys.getState() (spinners), h: [[peer, totalDamage*10]], ev: [[eventId, kind, ...]], m: mode.getState() }
//            ev kinds: ['ko', attacker, victim]  ['kb', victim, kx*100, kz*100, ky*100]  ['ab', owner, kind, x,y,z mm, yaw*1000, life*10]
//   tm.req   client -> host: { st, k: 'hit', h: [[antId, totalDmg*100, vx*100, vz*100]] } (cumulative, so a dropped message loses nothing)
//                            { st, k: 'pvp', h: [[victim, totalDmg*10, what, kx*100, kz*100, ky*100, hitCount]] } (cumulative; what = kind/'sword'/'slam'/'blast'/'tractor'/'stomp')
//                            { st, k: 'ab', h: [[abId, kind, x,y,z mm, yaw*1000, life*10, antId]] } kit abilities (kind: wall, decoy, blast, slam, pull), resent ~0.6 s, host dedups by abId
//                            { st, k: 'throw', i, p, v, w }   { st, k: 'door', i, o }   { st, k: 'hp', to, d }  (TM.net.hitPlayer from a client)
//   tm.mode  anyone: { t: topic, d: data, to?: peer } -> TM.mode.onNet(topic, data, fromPeer) and TM.net.on(topic) listeners
//
// AUTHORITY: the host runs ants, waves, props, rigs, doors and the mode's update(). Every client simulates its own robot
// (responsive) and publishes its pose. Clients mirror ants (proxy ants in TM.ants so the core's weapons, aim assist,
// arrows and HUD work), apply prop/rig/door transforms, and forward their hits on ants (TM.hooks.hurtOverride).
// Damage to client robots (ant bites, PvP) travels as cumulative totals in the snapshot. Grab/throw: the client grabs
// locally; its pose says which prop it holds, so the host pins that prop to the remote robot; on throw the client
// sends position + velocity and the host throws it the same way (host-authoritative after that).
export async function init(TM) {
  const { THREE, CANNON } = TM;
  const T_SNAP = 'tm.snap', T_REQ = 'tm.req', T_MODE = 'tm.mode';
  const STATES = ['roam', 'count', 'wave', 'upgrade', 'over', 'mode'], TARGETS = ['snack', 'dock', 'cat'], ANT_T = ['worker', 'soldier', 'brute'], ANT_S = ['go', 'back', 'act', 'dead'];
  const PALETTE = ['#e8834a', '#5aa3a8', '#ffd24a', '#b05a90', '#7bd36a', '#6a8cff'];
  const BITE = { worker: 7, soldier: 10, brute: 18 };
  // PvP damage (robots have 100 hp): projectile dmg (TM.GUN numbers) * PVP_K[kind] * level, * p.head on a headshot.
  // musket 33 (66 head), bow 11-36 (x2 head), shotgun pellet 3.6 (x7), sniper 72 (216 head: one-shot), rifle 2.4/shot, guided arrow 40
  const PVP_K = { ball: 11, arrow: 8, pea: 4, band: 12, staple: 7 }, PVP_SWORD = 6, PVP_SLAM = 25, PVP_BLAST = 30, PVP_STOMP = 20;
  const PVP_RANGE = { sword: 0.8, slam: 0.9, blast: 0.9, stomp: 0.8, tractor: 3.4, band: 16 };   // host sanity check, attacker to victim (m)
  const AB_KINDS = ['wall', 'decoy', 'blast', 'slam', 'pull', 'heal', 'turret'];   // append only (indices go over the wire)
  const SNAP_DT = 1 / 12, POSE_DT = 1 / 15, REQ_DT = 1 / 10, MP_COUNTDOWN = 10, SNAP_MAX = 3700;
  const HALF = TM.HALF, R = TM.R || 0.035;
  const now = () => performance.now() / 1000;
  const clampN = (v, lo, hi, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
  const cleanName = s => String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f­​-‏‪-‮⁠-⁯﻿]/g, '').trim().slice(0, 16) || 'Robot';
  const cleanColor = c => (typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c) ? c.toLowerCase() : '#5aa3a8');
  const mm = v => Math.round(v * 1000);
  const $ = s => document.querySelector(s);
  const el = (tag, attrs = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'text') e.textContent = v; else if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (v === false || v == null) continue; else if (v === true) e.setAttribute(k, ''); else e.setAttribute(k, v);
    }
    for (const c of kids) if (c != null) e.append(c);
    return e;
  };

  // ---------------- state ----------------
  let room = null, mr = null, status = 'connecting', connected = false;
  let hostPeer = null, hostInfo = null, myHost = null;          // myHost: the h object I publish when hosting
  let startedSt = 0, overSt = 0, fromNet = false, phase = 'idle', joinT = 0, lastModeState = null, lastPeers = [];
  let lobbyPeers = [], lastSnapAt = 0, snapSeq = 0, poseT = 0, snapT = 0, reqT = 0, lastPoseJson = '', notPermitted = false;
  const listeners = {};
  const stats = { snapsSent: 0, snapsIn: 0, snapsUsed: 0, snapBytes: 0, errors: 0 };
  let renderQ = false, uiReady = false, busy = '';   // the lobby UI is built further down; render() is a no-op until then
  const players = new Map();      // peer -> { id, name, color, pose, poseAt, robot, body, score, me, slot, fx }
  const net = {
    role: 'solo', myId: null, isHost: false, available: false, code: null, players, phase: 'idle',
    send, on, hitPlayer, panel, host: hostMatch, join: joinMatch, leave: () => leaveMatch('You left the match'), debug,
  };
  TM.net = net;

  // ---------------- props / rigs / doors tables (same order on every page: built from the pack) ----------------
  const propNames = [...new Set(TM.lay.parts.filter(p => p.mass > 0).map(p => p.name))].sort();
  const pidOf = new Map(propNames.map((n, i) => [n, i]));
  let byPid = new Map(), dynLen = -1;
  function propMap() {
    if (TM.dynamics.length !== dynLen || [...byPid.values()].some(d => d.dead)) {
      byPid = new Map(); for (const d of TM.dynamics) if (!d.dead && pidOf.has(d.name)) byPid.set(pidOf.get(d.name), d);
      dynLen = TM.dynamics.length;
    }
    return byPid;
  }
  const breakablePids = TM.lay.parts.filter(p => p.mass > 0 && p.breakable).map(p => pidOf.get(p.name));

  // ---------------- helpers ----------------
  const myName = () => cleanName(TM.settings.name || 'Robot');
  function myColor() {   // my chosen color, unless an earlier player in the match already has it
    const want = cleanColor(TM.settings.color || PALETTE[0]);
    if (!mr) return want;
    const pl = (hostInfo && hostInfo.pl) || [], mine = pl.indexOf(net.myId);
    const taken = new Set([...players.values()].filter(p => !p.me && (mine < 0 || pl.indexOf(p.id) < mine)).map(p => p.color));
    if (!taken.has(want)) return want;
    return PALETTE.find(c => !taken.has(c)) || want;
  }
  const slotOf = id => { const pl = (hostInfo && hostInfo.pl) || []; const i = pl.indexOf(id); return i < 0 ? 0 : i; };
  const emitTo = (topic, data) => { if (!mr) return; mr.emit(topic, data).catch(e => { stats.errors++; stats.lastError = e && (e.code + ' ' + e.message); if (e && e.code === 'not_permitted' && !notPermitted) { notPermitted = true; TM.toast("This page can't send game messages yet (needs Contributor access)", 3500); } }); };
  const pvpOn = () => phase === 'play' && TM.mode && (TM.mode.kind === 'pvp' || (TM.modeOpts && TM.modeOpts.pvp));
  function setRole(r) {
    const prev = net.role;
    net.role = r; TM.netRole = r; net.isHost = r === 'host';
    TM.hooks.hurtOverride = r === 'client' ? hurtOverride : null;
    TM.hooks.autoUpgrade = r === 'host' ? autoUpgrade : undefined;
    for (const rig of TM.rigs) {
      if (r === 'client' && rig.body.type !== CANNON.Body.KINEMATIC) { rig._mass = rig.body.mass; rig.body.type = CANNON.Body.KINEMATIC; rig.body.mass = 0; rig.body.updateMassProperties(); rig.body.velocity.setZero(); }
      else if (r !== 'client' && rig._mass) { rig.body.type = CANNON.Body.DYNAMIC; rig.body.mass = rig._mass; rig._mass = 0; rig.body.updateMassProperties(); rig.body.wakeUp(); }
    }
    if (r !== 'client') for (const d of TM.dynamics) unmirrorProp(d);
    if (prev !== r && (prev === 'client' || r === 'client')) clearProxies();
    net.phase = phase; render();
  }

  // ---------------- connect ----------------
  (async () => {
    await Promise.resolve();   // never run the connect code inside init()
    try {
      if (/[?&]mock\b/.test(location.search)) { const m = await import('./net-mock.js'); room = m.createMockRoom(); }
      else if (!/[?&]peer\b/.test(location.search) && typeof window !== 'undefined' && window.claude && typeof window.claude.use === 'function') {
        room = await Promise.race([window.claude.use('room'), new Promise(r => setTimeout(() => r(null), 12000))]);
        // usable only if this page may send game messages (Contributor access); probe once on the lobby
        if (room) await Promise.race([room.emit(T_MODE, { t: '_probe' }), new Promise((_, j) => setTimeout(() => j(new Error('probe timeout')), 6000))])
          .catch(e => { console.info('artifact room not usable, using PeerJS', e && (e.code || e.message)); room = null; });
      }
    } catch (e) { console.warn('room unavailable', e); room = null; }
    if (!room) { try { const m = await import('./net-peer.js'); room = m.createPeerRoom(); } catch (e) { console.warn('PeerJS transport unavailable', e); room = null; } }
    net.transport = room ? (room.kind || 'room') : 'off';
    if (!room) { status = 'off'; render(); return; }
    net.available = true; status = 'on';
    room.onConnection(c => { connected = c; render(); }, () => { status = 'off'; render(); });
    room.onPeers(ch => {
      lobbyPeers = ch.peers; const me = ch.peers.find(p => p.sameTab); if (me) net.myId = me.peer;
      renderLobbyList();
    }, () => { status = 'off'; render(); });
    lobbyPresence();
    // a match we were in before a room switch (hash + reload)
    try {
      const pend = JSON.parse(sessionStorage.getItem('tinyme-net') || 'null');
      sessionStorage.removeItem('tinyme-net');
      if (pend && Date.now() - pend.t < 90000 && /^[A-Z]{4}$/.test(pend.code)) {
        if (pend.as === 'host') await hostMatch(pend.code, pend.cfg); else await joinMatch(pend.code, true);
      }
    } catch (e) { console.warn('rejoin failed', e); }
    // invite link: ?join=CODE
    const inv = (new URLSearchParams(location.search).get('join') || '').toUpperCase();
    if (/^[A-Z]{4}$/.test(inv) && !mr) {
      try { const u = new URL(location.href); u.searchParams.delete('join'); history.replaceState(null, '', u); } catch {}
      const go = () => { try { TM.menuTab && TM.menuTab('multi'); } catch {} joinMatch(inv); };
      if (TM.ready) go(); else TM.on('ready', () => setTimeout(go, 300));
    }
    render();
  })();

  function lobbyPresence() {
    if (!room) return;
    const m = myHost ? { code: net.code, hn: myName(), pack: myHost.pack, mode: myHost.mode, n: (myHost.pl || []).length, max: myHost.max, ph: myHost.ph } : null;
    room.presence({ tm: { n: myName(), m } }).catch(() => {});
  }

  // ---------------- matches ----------------
  const CODE_ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(4)), b => CODE_ABC[b % CODE_ABC.length]).join('');
  const isPeer = () => !!(room && room.kind === 'peer');
  const NET_MSG = { taken: 'That code is in use', notfound: 'No match with code ', net: "Couldn't connect to that match. Try another network (some school or work Wi-Fi blocks it)", broker: "Couldn't reach the match server. Check your internet and try again" };
  async function openRoom(code, host) {
    await leaveMatch(null);
    busy = host ? 'Starting a match…' : `Joining ${code}…`; render();
    try { mr = isPeer() ? await room.join('tm-' + code.toLowerCase(), { host: !!host }) : await room.join('tm-' + code.toLowerCase()); }
    finally { busy = ''; render(); }
    net.code = code; phase = 'lobby'; net.phase = phase; joinT = now();
    mr.on(T_SNAP, onSnap); mr.on(T_REQ, onReq); mr.on(T_MODE, onModeMsg);
    mr.onPeers(onMatchPeers, () => { leaveMatch('Lost the match connection'); });
    lastPoseJson = '';
    myPresence(true);
  }
  async function hostMatch(code, cfg) {
    if (!room) return;
    const fixed = /^[A-Z]{4}$/.test(code || '');
    for (let i = 0; ; i++) {
      if (!fixed) code = newCode();
      try { await openRoom(code, true); break; } catch (e) {
        const again = e && (e.code === 'taken' ? i < (fixed ? 8 : 5) : false);
        if (!again) { console.warn('host failed', e); TM.toast((e && NET_MSG[e.code]) || "Couldn't start a match. Try again", 4000); return; }
        if (fixed) await new Promise(r => setTimeout(r, 2500));   // our old id after a reload: the broker frees it soon
      }
    }
    myHost = { ep: 1, code, pack: TM.PACK, mode: (cfg && cfg.mode) || 'ants', opts: (cfg && cfg.opts) || {}, ph: 'lobby', st: 0, max: 4, pl: [net.myId].filter(Boolean), ov: null };
    hostInfo = myHost; hostPeer = net.myId;
    setRole('host'); myPresence(true); lobbyPresence(); render();
  }
  async function joinMatch(code, auto = false) {
    if (!room) return;
    code = String(code || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
    if (code.length !== 4) { TM.toast('Match codes are 4 letters', 1600); return; }
    for (let i = 0; ; i++) {
      try { await openRoom(code, false); break; } catch (e) {
        if (auto && i < 6 && e && (e.code === 'notfound' || e.code === 'net')) { await new Promise(r => setTimeout(r, 3000)); continue; }   // host is reloading too
        console.warn('join failed', e);
        TM.toast(e && e.code === 'notfound' ? NET_MSG.notfound + code : (e && NET_MSG[e.code]) || "Couldn't join that match", 4500); return;
      }
    }
    hostInfo = null; hostPeer = null; myHost = null;
    setRole('client');
    const t0 = joinT;
    setTimeout(() => { if (mr && joinT === t0 && !hostInfo) leaveMatch(auto ? 'The match host is gone' : `No match with code ${code}`); }, auto ? 9000 : 4500);
    render();
  }
  async function leaveMatch(msg) {
    const was = mr; mr = null;
    if (was) { try { await was.leave(); } catch {} }
    for (const p of players.values()) disposePlayer(p);
    players.clear();
    const wasPlaying = phase === 'play';
    hostInfo = null; hostPeer = null; myHost = null; phase = 'idle'; net.code = null; startedSt = 0;
    if (net.role !== 'solo') setRole('solo');
    overButtons(false); hideGo();
    if (msg) TM.toast(msg, 2600);
    if (was && wasPlaying && msg) TM.showMenu();
    lobbyPresence(); render();
  }

  function myPresence(force) {
    if (!mr) return;
    const patch = { n: myName(), c: myColor(), h: myHost ? { ...myHost } : null };
    if (force || JSON.stringify(patch) !== myPresence.last) { myPresence.last = JSON.stringify(patch); mr.presence(patch).catch(e => console.warn('presence', e && e.message)); }
  }
  function pushHost() { if (myHost) { hostInfo = myHost; myPresence(true); lobbyPresence(); render(); } }

  function validHost(h) {
    if (!h || typeof h !== 'object' || !Number.isFinite(h.ep) || typeof h.mode !== 'string' || typeof h.pack !== 'string') return null;
    return { ep: h.ep | 0, code: String(h.code || ''), pack: h.pack.replace(/[^a-z0-9-]/g, '').slice(0, 40), mode: h.mode.slice(0, 40), opts: h.opts && typeof h.opts === 'object' ? h.opts : {},
      ph: h.ph === 'play' ? 'play' : 'lobby', st: +h.st || 0, max: clampN(h.max, 2, 4, 4), pl: Array.isArray(h.pl) ? h.pl.filter(x => typeof x === 'string').slice(0, 4) : [],
      ov: h.ov && typeof h.ov === 'object' ? { win: !!h.ov.win, t: cleanName16(h.ov.t, 80), s: cleanName16(h.ov.s, 200), st: +h.ov.st || 0 } : null };
  }
  function cleanName16(s, n) { return String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁯﻿]/g, '').slice(0, n); }

  function onMatchPeers(ch) {
    if (!mr) return;
    const peers = ch.peers; lastPeers = peers;
    const me = peers.find(p => p.sameTab); if (me) net.myId = me.peer;
    // who hosts: highest epoch, then lowest peer id
    let best = null;
    for (const p of peers) { const h = validHost(p.presence && p.presence.h); if (!h) continue; if (!best || h.ep > best.h.ep || (h.ep === best.h.ep && p.peer < best.peer)) best = { peer: p.peer, h }; }
    if (myHost && best && best.peer !== net.myId) { console.warn('another host took over', best.peer, net.myId, JSON.stringify(best.h)); myHost = null; setRole('client'); }
    if (best && !myHost) { hostPeer = best.peer; hostInfo = best.h; }
    if (myHost) { hostPeer = net.myId; if (!myHost.pl.includes(net.myId) && net.myId) myHost.pl.unshift(net.myId); }
    // host: admit newcomers in arrival order, drop leavers
    if (myHost) {
      let changed = false;
      const here = new Set(peers.map(p => p.peer));
      const before = myHost.pl.length; myHost.pl = myHost.pl.filter(id => here.has(id)); if (myHost.pl.length !== before) changed = true;
      for (const p of peers) if (!myHost.pl.includes(p.peer) && p.presence && p.presence.n && myHost.pl.length < myHost.max) { myHost.pl.push(p.peer); changed = true; }
      if (changed) pushHost();
    }
    // players
    const admitted = hostInfo ? new Set(hostInfo.pl) : null;
    const seen = new Set();
    for (const p of peers) {
      if (!p.presence || !p.presence.n) continue;
      if (admitted && !admitted.has(p.peer)) continue;
      seen.add(p.peer);
      let P = players.get(p.peer);
      if (!P) { P = { id: p.peer, name: '', color: '', pose: null, poseAt: 0, robot: null, body: null, score: 0, me: p.sameTab, fx: {} }; players.set(p.peer, P); }
      const name = cleanName(p.presence.n), color = cleanColor(p.presence.c);
      if (P.robot && P.name !== name) { disposeVisual(P); }
      P.name = name;
      if (P.color !== color) { P.color = color; if (P.robot) P.robot.setColor(color); }
      if (P.me) { P.pose = TM.localPose(); continue; }
      const pose = decPose(p.presence.q);
      if (pose && p.presence.q !== P.rawQ) { P.rawQ = p.presence.q; P.prevDown = P.pose && P.pose.down; P.pose = pose; P.poseAt = now(); P.hp = clampN(p.presence.hp, 0, 999, 100); onRemotePose(P); }
    }
    for (const [id, P] of players) if (!seen.has(id)) { disposePlayer(P); players.delete(id); releaseOwned(id); }
    // host left?
    for (const L of ch.left) if (L.peer === hostPeer && !myHost && !hostLeft.timer) {   // give a reconnecting host a moment first
      const gone = hostPeer;
      hostLeft.timer = setTimeout(() => { hostLeft.timer = 0; if (mr && hostPeer === gone && !lastPeers.some(p => p.peer === gone)) hostLeft(); }, 2500);
      break;
    }
    if (!myHost && hostInfo) clientFollowHost();
    if (!myHost && hostInfo && net.myId && now() - joinT > 3 && !hostInfo.pl.includes(net.myId)) { leaveMatch('That match is full'); return; }
    myColorCheck();
    render();
  }
  function myColorCheck() { const c = myColor(); if (TM.myBot && TM.myBot.shell && '#' + TM.myBot.shell.color.getHexString() !== c) TM.myBot.shell.color.set(c); myPresence(); }

  // the host's presence drives clients: room, start, finish, back to menu
  function clientFollowHost() {
    const h = hostInfo;
    if (h.pack && h.pack !== TM.PACK) {
      try { sessionStorage.setItem('tinyme-net', JSON.stringify({ code: net.code, as: 'join', t: Date.now() })); } catch {}
      TM.toast('Switching to the host\'s room…', 2000); const code = net.code; mr && mr.leave().catch(() => {}); mr = null;
      setTimeout(() => { location.hash = h.pack; location.reload(); }, 300); void code; return;
    }
    if (h.ph === 'play' && h.st && h.st !== startedSt) startFromNet(h);
    else if (h.ph === 'lobby' && phase === 'play') { phase = 'lobby'; net.phase = phase; fromNet = true; try { TM.showMenu(); } finally { fromNet = false; } }
    if (h.ov && h.ov.st === startedSt && startedSt) {
      if (overSt !== startedSt) {
        overSt = startedSt;
        const card = $('#over'); if (card && card.hidden && $('#start').hidden) { fromNet = true; try { TM.finish({ win: h.ov.win, title: h.ov.t, sub: h.ov.s }); } finally { fromNet = false; } }
      }
      overButtons(true);
    }
  }
  function startFromNet(h, keepLoadout = false) {
    const m = TM.modes[h.mode]; if (!m) { leaveMatch("The host picked a mode this game doesn't have"); return; }
    const keep = keepLoadout || (h.opts && h.opts._resume) ? loadout() : null;
    startedSt = h.st; phase = 'play'; net.phase = phase; resetMatchState();
    fromNet = true;
    try { TM.start(h.mode, { ...h.opts, noLock: true }); } catch (e) { console.error('net start', e); } finally { fromNet = false; }
    if (keep) setLoadout(keep);
    placeAtSlot(); overButtons(false); showGo(m.name || h.mode);
  }
  function placeAtSlot() {
    const s = slotOf(net.myId), n = TM.spawns.length || 1;
    if (TM.mode && TM.mode.id !== 'ants' && TM.mode.id !== 'roam') return;   // custom modes place robots themselves
    TM.teleport(s % n); if (s >= n) TM.player.position.x += 0.12 * Math.floor(s / n);
  }
  const loadout = () => ({ w: TM.WEAPONS.map(w => w.lvl), cur: TM.current, max: TM.hp.max, armor: TM.hp.armor });
  function setLoadout(L) { TM.WEAPONS.forEach((w, i) => { w.lvl = L.w[i] ?? w.lvl; }); if (TM.setKit) TM.setKit(L.cur, true); else TM.current = L.cur; TM.hp.max = L.max; TM.hp.cur = L.max; TM.hp.armor = L.armor; TM.buildBar(); }

  // host left: no handoff (Egan's call), the match ends with a friendly message
  function hostLeft() {
    const old = hostInfo; if (!old || old.pack !== TM.PACK) return;   // a host switching rooms is followed, not mourned
    const left = players.get(hostPeer);
    leaveMatch(`${left ? left.name : 'The host'} left, so the match ended`);
  }

  // ---------------- TM events ----------------
  TM.on('start', (id, opts) => {
    if (!mr) return;
    if (net.role === 'host' && myHost) {
      const o = {}; for (const [k, v] of Object.entries(opts || {})) if (k !== 'noLock' && ['number', 'string', 'boolean'].includes(typeof v)) o[k] = v;
      myHost.mode = id; myHost.opts = o; myHost.ph = 'play'; myHost.st = Date.now(); myHost.ov = null;
      startedSt = myHost.st; phase = 'play'; net.phase = phase; resetMatchState(); pushHost();
      if (!o._resume) placeAtSlot();
    } else if (net.role === 'client' && !fromNet) leaveMatch('You left the match to play on your own');
  });
  TM.on('menu', () => {
    hideGo();
    if (!mr || fromNet) return;
    if (myHost) { myHost.ph = 'lobby'; myHost.ov = null; phase = 'lobby'; net.phase = phase; pushHost(); }
  });
  const hostOver = (win, title, sub) => { if (!myHost || !mr || myHost.ph !== 'play') return; myHost.ov = { win: !!win, t: String(title || '').slice(0, 80), s: String(sub || '').slice(0, 200), st: myHost.st }; pushHost(); };
  TM.on('lose', () => setTimeout(() => hostOver(false, $('#overTitle') && $('#overTitle').textContent, $('#overSub') && $('#overSub').textContent), 0));
  TM.on('finishedWin', i => { if (!fromNet) hostOver(true, i && i.title, i && i.sub); });
  TM.on('finishedLose', i => { if (!fromNet) hostOver(false, i && i.title, i && i.sub); });
  TM.on('settings', () => { myColorCheck(); myPresence(); lobbyPresence(); render(); });
  TM.on('playerDown', () => { if (net.role === 'host') sawDown(net.myId); });

  // ---------------- poses ----------------
  let shots = 0;
  function encPose() {
    const lp = TM.localPose();
    for (const p of TM.projectiles) if (!p._seen) { p._seen = true; if (!encPose.fresh) { shots++; encPose.fresh = true; } }
    encPose.fresh = false;
    const fl = (lp.air ? 1 : 0) | (lp.held ? 2 : 0) | (lp.zip ? 4 : 0) | (lp.climb ? 8 : 0) | (lp.firing ? 16 : 0) | (lp.swing ? 32 : 0) | (lp.down ? 64 : 0) | (lp.hidden ? 128 : 0);
    const held = TM.held && pidOf.has(TM.held.name) ? pidOf.get(TM.held.name) : -1;
    return [mm(lp.p[0]), mm(lp.p[1]), mm(lp.p[2]), Math.round(lp.f * 1000), Math.round(lp.v * 100), ...lp.vel.map(v => Math.round(v * 100)), fl,
      Math.max(0, TM.WEAPONS.findIndex(w => w.id === lp.weapon)), Math.round(TM.pitch * 100), shots % 1000, held, Math.round(TM.yaw * 1000)];
  }
  function decPose(q) {
    if (!Array.isArray(q) || q.length < 14 || !q.every(v => typeof v === 'number' && Number.isFinite(v))) return null;
    const p = [q[0] / 1000, q[1] / 1000, q[2] / 1000]; if (p.some(x => Math.abs(x) > 60)) return null;
    const fl = q[8] | 0;
    return { p, f: q[3] / 1000, v: clampN(q[4] / 100, 0, 20), vel: [q[5], q[6], q[7]].map(v => clampN(v / 100, -20, 20)),
      air: !!(fl & 1), held: !!(fl & 2), zip: !!(fl & 4), climb: !!(fl & 8), firing: !!(fl & 16), swing: !!(fl & 32), down: !!(fl & 64), hidden: !!(fl & 64) || !!(fl & 128),
      weapon: (TM.WEAPONS[clampN(q[9], 0, 9) | 0] || {}).id, pitch: clampN(q[10] / 100, -2, 2), shots: q[11] | 0, heldPid: q[12] | 0, yaw: q[13] / 1000 };
  }
  function onRemotePose(P) {
    if (net.role === 'host' && P.pose.down && !P.prevDown) sawDown(P.id);
    if (net.role === 'host') hostHeldFromPose(P);
  }
  const _v = new THREE.Vector3();
  function updateRemotes(dt) {
    for (const P of players.values()) {
      if (P.me || !P.pose) continue;
      if (!P.robot) { P.robot = TM.makeRobot(new THREE.Color(P.color).getHex(), P.name); P.body = TM.makeRemoteBody(P.id); }
      const age = Math.min(0.15, now() - P.poseAt), pz = P.pose;
      const ext = [pz.p[0] + pz.vel[0] * age, pz.p[1] + (pz.air ? 0 : pz.vel[1] * age), pz.p[2] + pz.vel[2] * age];
      P.robot.setPose({ ...pz, p: ext }); P.robot.update(dt);
      const g = P.robot.group.position;
      if (pz.hidden) P.body.position.set(g.x, -50, g.z); else P.body.position.set(g.x, g.y + HALF, g.z);
      P.body.velocity.set(pz.vel[0], pz.vel[1], pz.vel[2]);
      remoteFx(P, dt);
    }
  }
  // what other robots are doing with their weapons: muzzle puff, sword swish
  function remoteFx(P, dt) {
    const pz = P.pose, fx = P.fx, g = P.robot.group.position;
    const hand = new THREE.Vector3(g.x - Math.sin(pz.f) * 0.04, g.y + 0.085, g.z - Math.cos(pz.f) * 0.04);
    if (fx.shots !== undefined && pz.shots !== fx.shots) TM.puff(hand.clone(), 0xfff0c0, 0.5);
    fx.shots = pz.shots;
    if (pz.swing && !fx.swing) TM.puff(new THREE.Vector3(g.x - Math.sin(pz.f) * 0.1, g.y + 0.06, g.z - Math.cos(pz.f) * 0.1), 0xffffff, 0.7);
    fx.swing = pz.swing;
  }
  function disposeVisual(P) { if (P.robot) { P.robot.dispose(); P.robot = null; } if (P.body) { TM.world.removeBody(P.body); P.body = null; } }
  function disposePlayer(P) { disposeVisual(P); }

  // ---------------- frame ----------------
  TM.on('frame', (dt) => {
    if (!mr) return;
    const t = now();
    const meP = net.myId && players.get(net.myId); if (meP) { meP.pose = TM.localPose(); meP.color = myColor(); meP.name = myName(); }
    updateRemotes(dt);
    if (net.role === 'client') { mirrorFrame(dt); clientWatch(); }
    if (net.role === 'host' && phase === 'play') { hostBites(dt); hostHeldFrame(); }
    if (phase === 'play' && TM.playing) pvpDetect(dt);
    poseT += dt; if (poseT >= POSE_DT) { poseT = 0; const q = encPose(), js = JSON.stringify(q); if (js !== lastPoseJson) { lastPoseJson = js; mr.presence({ q, hp: Math.ceil(TM.hp.cur) }).catch(() => {}); } }
    reqT += dt; if (reqT >= REQ_DT) { reqT = 0; flushReq(); }
    if (net.role === 'host' && phase === 'play') { snapT += dt; if (snapT >= SNAP_DT) { snapT = 0; if (players.size > 1) sendSnap(); } }
    if (net.role === 'client' && phase === 'play' && lastSnapAt && t - lastSnapAt > 6 && !clientWatch.warned) { clientWatch.warned = true; TM.toast('Waiting for the host…', 2000); }
    pickerFrame();
  });

  // ---------------- host: snapshots ----------------
  const dmgTot = {};               // peer -> damage sent so far (this start)
  const events = [];               // [id, kind, ...] kept ~1.5 s
  let evId = 1, sweep = 0, propRot = 0;
  const asleepSent = new Map();    // pid -> snapshots left to send after it fell asleep
  const propOwner = new Map();     // pid -> peer holding it
  const applied = {};              // peer -> { antId: dmg applied } / pvp
  const pvpApplied = {};
  const lastHitBy = {};
  function resetMatchState() {
    for (const k of Object.keys(dmgTot)) delete dmgTot[k];
    for (const k of Object.keys(applied)) delete applied[k];
    for (const k of Object.keys(pvpApplied)) delete pvpApplied[k];
    events.length = 0; propOwner.clear(); asleepSent.clear();
    hitTot.clear(); pvpTot.clear(); abQ = []; for (const k of Object.keys(abSeen)) delete abSeen[k]; lastDmg = 0; lastDmgSt = 0; seenEv.clear(); thrownAt.clear(); doorPending.clear();
    lastSnapAt = 0; clientWatch.warned = false; lastModeState = null;
  }
  function pushEvent(kind, ...a) { events.push({ t: now(), e: [evId++, kind, ...a] }); }
  function sendSnap() {
    const G = TM.game, cnt = [];
    const g = [STATES.indexOf(G.state), G.wave | 0, G.kills | 0, G.stolen | 0, Math.round((G.charge || 0) * 10), Math.round((G.noise || 0) * 10), Math.max(0, TARGETS.indexOf(G.target)), Math.round((G.countdown || 0) * 10), (G.toSpawn || []).length, Math.round((G.mult || 1) * 1000)];
    const ants = [];
    for (const a of TM.ants) {
      const hpMax = a.maxHp * (1 + 0.1 * ((G.mult || 1) - 1));
      ants.push([a.id, Math.max(0, ANT_T.indexOf(a.type)), mm(a.pos.x), mm(a.pos.y), mm(a.pos.z), ...[a.fwd.x, a.fwd.y, a.fwd.z, a.up.x, a.up.y, a.up.z].map(v => Math.round(v * 100)),
        Math.round(Math.max(0, a.hp) * 10), Math.round(hpMax * 10), a.alive ? Math.max(0, ANT_S.indexOf(a.state)) : 3, a.carrying ? TM.tgt.cookies.indexOf(a.carrying) : -1]);
    }
    const cookies = TM.tgt.cookies.map(c => !c.mesh.parent ? 'g' : c.state === 'carried' ? 'c' : c.state === 'returning' ? 'r' : 'p').join('');
    const doors = TM.doors.map(d => (d.target ? '1' : '0')).join('');
    const t = now(); while (events.length && t - events[0].t > 1.5) events.shift();
    const snap = { st: startedSt, s: ++snapSeq, g, a: ants, ac: 1, k: cookies, d: doors, h: Object.entries(dmgTot).map(([id, v]) => [id, Math.round(v * 10), (lastHitBy[id] && now() - lastHitBy[id].t < 1.5) ? lastHitBy[id].a : 0]), ev: events.map(e => e.e) };
    const map = propMap(); const dead = breakablePids.filter(pid => !map.has(pid)); if (dead.length) snap.x = dead;
    if (TM.mode && TM.mode.getState && G.state === 'mode') { try { const m = TM.mode.getState(); if (m != null) { const n = JSON.stringify(m).length; if (n < 2200) snap.m = m; else if (!sendSnap.warned) { sendSnap.warned = true; console.warn('mode state too big for a snapshot', n); } } } catch (e) { console.error('getState', e); } }
    if (TM.toys && TM.toys.getState) { try { const y = TM.toys.getState(); if (y && JSON.stringify(y).length < 600) snap.y = y; } catch (e) { console.error('toys getState', e); } }
    let size = JSON.stringify(snap).length;
    if (size > SNAP_MAX) { snap.a = ants.filter(a => a[13] !== 3).slice(0, 40); snap.ac = 0; size = JSON.stringify(snap).length; }
    // rigs: moving ones every time, all of them now and then
    sweep++;
    const rigs = [];
    TM.rigs.forEach((r, i) => { const b = r.body; if (b.sleepState !== CANNON.Body.SLEEPING || sweep % 12 === i % 12) rigs.push([i, mm(b.position.x), mm(b.position.y), mm(b.position.z), ...[b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w].map(v => Math.round(v * 1000)), ...[b.velocity.x, b.velocity.y, b.velocity.z].map(v => Math.round(v * 1000))]); });
    if (rigs.length) { snap.r = rigs; size += JSON.stringify(rigs).length + 5; }
    // props: awake (fastest first), just-fell-asleep, then a slow sweep of resting ones
    const awake = [], rest = [];
    for (const [pid, d] of map) {
      const b = d.body, sleeping = b.sleepState === CANNON.Body.SLEEPING && !d.held;
      if (!sleeping) { awake.push([pid, d, b.velocity.length() + (d.held ? 10 : 0)]); asleepSent.set(pid, 3); }
      else if (asleepSent.get(pid) > 0) { awake.push([pid, d, -1]); asleepSent.set(pid, asleepSent.get(pid) - 1); }
      else rest.push([pid, d, -2]);
    }
    awake.sort((a, b) => b[2] - a[2]);
    if (rest.length) for (let k = 0; k < 3; k++) awake.push(rest[(propRot++) % rest.length]);
    const props = [];
    for (const [pid, d] of awake) {
      const b = d.body, e = [pid, mm(b.position.x), mm(b.position.y), mm(b.position.z), ...[b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w].map(v => Math.round(v * 1000)),
        ...[b.velocity.x, b.velocity.y, b.velocity.z].map(v => Math.round(v * 1000)), ...[b.angularVelocity.x, b.angularVelocity.y, b.angularVelocity.z].map(v => Math.round(v * 100)),
        (d.held ? 1 : 0) | (b.sleepState === CANNON.Body.SLEEPING ? 2 : 0)];
      const n = JSON.stringify(e).length + 1; if (size + n > SNAP_MAX) break;
      props.push(e); size += n;
    }
    if (props.length) snap.p = props;
    void cnt;
    stats.snapsSent++; stats.snapBytes = JSON.stringify(snap).length;
    emitTo(T_SNAP, snap);
  }
  // ant bites on remote robots (the core only bites the host's own robot)
  function hostBites(dt) {
    if (TM.game.state !== 'wave') return;
    for (const P of players.values()) {
      if (P.me || !P.pose || P.pose.down || P.pose.zip || now() - P.poseAt > 1.5) continue;
      const q = P.pose.p;
      for (const a of TM.ants) {
        if (!a.alive) continue;
        const c = a.center();
        if (Math.hypot(c.x - q[0], c.y - (q[1] - HALF + 0.05), c.z - q[2]) < 0.075 + a.radius) dmgTot[P.id] = (dmgTot[P.id] || 0) + (BITE[a.type] || 8) * dt;
      }
    }
  }
  // props held by remote robots ride above their heads on the host
  function hostHeldFromPose(P) {
    const want = P.pose.heldPid;
    if (P.owned != null && P.owned !== want) { if (!P.releaseAt) P.releaseAt = now(); }
    if (want >= 0 && P.owned !== want) {
      const d = propMap().get(want);
      if (d && !d.held && !propOwner.has(want)) {
        if (P.owned != null) releaseProp(P.owned, null);
        propOwner.set(want, P.id); P.owned = want; P.releaseAt = 0; d.held = true; d.netOwner = P.id;
        d.body.type = CANNON.Body.KINEMATIC; d.body.collisionResponse = false; d.body.velocity.setZero(); d.body.angularVelocity.setZero(); d.body.updateMassProperties();
      }
    }
  }
  function releaseProp(pid, thr) {
    const d = propMap().get(pid); propOwner.delete(pid);
    for (const P of players.values()) if (P.owned === pid) { P.owned = null; P.releaseAt = 0; }
    if (!d) return;
    d.held = false; d.netOwner = null; d.body.type = CANNON.Body.DYNAMIC; d.body.collisionResponse = true; d.body.updateMassProperties(); d.body.wakeUp();
    if (thr) { d.body.position.set(thr.p[0], thr.p[1], thr.p[2]); d.body.velocity.set(thr.v[0], thr.v[1], thr.v[2]); d.body.angularVelocity.set(thr.w[0], thr.w[1], thr.w[2]); d.thrown = performance.now(); }
    else d.body.velocity.setZero();
  }
  function releaseOwned(peer) { for (const [pid, o] of [...propOwner]) if (o === peer) releaseProp(pid, null); }
  function hostHeldFrame() {
    const t = now();
    for (const [pid, owner] of [...propOwner]) {
      const P = players.get(owner), d = propMap().get(pid);
      if (!P || !d || !P.robot) { releaseProp(pid, null); continue; }
      if (P.releaseAt && t - P.releaseAt > 0.35) { releaseProp(pid, null); continue; }
      const g = P.robot.group.position;
      d.body.position.set(g.x, g.y + 0.17 + d.half + 0.01, g.z);
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, P.pose.f, 0)); d.body.quaternion.set(q.x, q.y, q.z, q.w);
    }
  }
  function sawDown(victim) {
    const lh = lastHitBy[victim];
    if (lh && now() - lh.t < 2.5 && pvpOn()) { TM.emit('pvpKO', lh.a, victim); pushEvent('ko', lh.a, victim); delete lastHitBy[victim]; }
  }

  // ---------------- host: requests from clients ----------------
  function onReq(msg) {
    if (net.role !== 'host' || msg.sameTab || !players.has(msg.peer)) return;
    const d = msg.data; if (!d || typeof d !== 'object' || d.st !== startedSt) return;
    const P = players.get(msg.peer);
    if (d.k === 'hit' && Array.isArray(d.h)) {
      const A = applied[msg.peer] ||= {};
      for (const e of d.h.slice(0, 60)) {
        if (!Array.isArray(e)) continue;
        const id = e[0] | 0, tot = clampN(e[1] / 100, 0, 1e5), a = TM.ants.find(x => x.id === id);
        const delta = Math.min(20, tot - (A[id] || 0)); if (!(delta > 0)) continue;
        A[id] = tot; if (!a || !a.alive) continue;
        TM.hurt(a, delta, new THREE.Vector3(clampN(e[2] / 100, -20, 20), 0, clampN(e[3] / 100, -20, 20)));
      }
    } else if (d.k === 'pvp' && Array.isArray(d.h)) {
      const A = pvpApplied[msg.peer] ||= {};
      for (const e of d.h.slice(0, 8)) {
        if (!Array.isArray(e) || typeof e[0] !== 'string') continue;
        const a0 = A[e[0]] ||= { tot: 0, n: 0 }, tot = clampN(e[1] / 10, 0, 1e5), n = clampN(e[6], 0, 1e6) | 0, delta = tot - a0.tot;
        if (!(delta > 0) && !(n > a0.n)) continue;
        a0.tot = Math.max(a0.tot, tot); a0.n = Math.max(a0.n, n);
        hostPvp(msg.peer, e[0], Math.min(250, Math.max(0, delta)), String(e[2] || '').slice(0, 8), e[3] / 100, e[4] / 100, e[5] / 100);
      }
    } else if (d.k === 'ab' && Array.isArray(d.h)) {
      const S = abSeen[msg.peer] ||= new Set();
      for (const e of d.h.slice(0, 6)) { if (!Array.isArray(e) || S.has(e[0])) continue; S.add(e[0]); if (S.size > 100) S.delete(S.values().next().value); hostAbility(msg.peer, e); }
    } else if (d.k === 'throw' && Number.isInteger(d.i) && Array.isArray(d.p) && Array.isArray(d.v)) {
      if (propOwner.get(d.i) !== msg.peer && P.lastOwned !== d.i) return;
      const p = d.p.map(v => clampN(v / 1000, -60, 60)), v = d.v.map(v => clampN(v / 1000, -8, 8)), w = (Array.isArray(d.w) ? d.w : [0, 0, 0]).map(v => clampN(v / 100, -30, 30));
      if (P.pose && Math.hypot(p[0] - P.pose.p[0], p[1] - P.pose.p[1], p[2] - P.pose.p[2]) > 0.8) return;
      if (propOwner.get(d.i) === msg.peer) { releaseProp(d.i, { p, v, w }); const pd = propMap().get(d.i); if (pd) { pd.thrownBy = msg.peer; pd.live = true; } }
    } else if (d.k === 'door' && Number.isInteger(d.i) && TM.doors[d.i]) {
      const door = TM.doors[d.i]; door.target = d.o ? door.open : 0;
    } else if (d.k === 'hp' && typeof d.to === 'string') hitPlayer(d.to, clampN(d.d, 0, 30));
  }
  function posOf(id) {
    if (id === net.myId) { const p = TM.player.position; return [p.x, p.y, p.z]; }
    const P = players.get(id); return P && P.pose ? P.pose.p : null;
  }
  function hostPvp(att, vic, dmg, w, kx, kz, ky) {
    if (!pvpOn() || att === vic || !players.has(att) || !players.has(vic)) return;
    const pa = posOf(att), pv = posOf(vic); if (!pa || !pv) return;
    const V = players.get(vic); if (vic === net.myId ? TM.hp.down > 0 : V.pose && V.pose.down) return;
    const dist = Math.hypot(pa[0] - pv[0], pa[1] - pv[1], pa[2] - pv[2]);
    if (dist > (PVP_RANGE[w] || 8)) return;
    const A = players.get(att), t = now();   // rough rate cap: 260 damage per second per attacker (a sniper headshot is 216)
    if (!A.rate || t - A.rate.t > 1) A.rate = { t, n: 0 };
    if (A.rate.n + dmg > 260) return; A.rate.n += dmg;
    const kb = [clampN(+kx, -4, 4), clampN(+kz, -4, 4), clampN(+ky, 0, 4)], hasKb = kb[0] || kb[1] || kb[2];
    if (dmg > 0) { lastHitBy[vic] = { a: att, t }; TM.emit('pvpHit', att, vic, dmg, w); }
    if (TM.mode && TM.mode.pvpDamage === false) { if (hasKb) knock(vic, kb); return; }
    if (dmg > 0) { if (vic === net.myId) { const AP = players.get(att); if (AP) TM.killedBy = { name: AP.name, t: performance.now() }; TM.damagePlayer(dmg, srcOf(att)); } else dmgTot[vic] = (dmgTot[vic] || 0) + dmg; }
    if (hasKb) knock(vic, kb);
  }
  // thrown items (core emits itemHit when a live throw hits a robot): the host turns it into a PvP hit
  TM.on('itemHit', (by, vic, dmg) => {
    if (!mr || net.role !== 'host') return;
    const att = by === 'me' ? net.myId : by, v = vic === 'me' ? net.myId : vic;
    hostPvp(att, v, Math.min(35, dmg), 'item', 0, 0, 0);
  });
  function knock(vic, kb) {
    if (vic === net.myId) knockMe(kb[0], kb[1], kb[2]);
    else pushEvent('kb', vic, Math.round(kb[0] * 100), Math.round(kb[1] * 100), Math.round(kb[2] * 100));
  }
  function knockMe(kx, kz, ky) { const v = TM.player.velocity; v.x += kx; v.z += kz; v.y = Math.max(v.y, ky || 0.6); }

  // ---------------- client: hits, throws, doors ----------------
  const hitTot = new Map();   // antId -> { tot, at, vx, vz }
  const pvpTot = new Map();   // victim -> { tot, at, w, kx, kz }
  const thrownAt = new Map(), doorPending = new Map(), abSeen = {};
  let abQ = [], abId = 1;
  let lastHeld = null, doorSeen = [];
  function hurtOverride(a, dmg, vel) {
    if (!a || !a.proxy) return false;
    const h = hitTot.get(a.id) || { tot: 0 }; h.tot += dmg; h.at = now(); h.vx = vel ? vel.x : 0; h.vz = vel ? vel.z : 0; hitTot.set(a.id, h);
    a.hp = Math.max(0.01, a.hp - dmg);
    return true;
  }
  function flushReq() {
    if (net.role !== 'client' || phase !== 'play' || !hostPeer) { if (net.role === 'host') flushHostPvp(); return; }
    const t = now();
    const h = []; for (const [id, x] of hitTot) { if (t - x.at < 0.6) h.push([id, Math.round(x.tot * 100), Math.round(x.vx * 100), Math.round(x.vz * 100)]); else if (t - x.at > 10) hitTot.delete(id); }
    if (h.length) emitTo(T_REQ, { st: startedSt, k: 'hit', h });
    const pv = []; for (const [id, x] of pvpTot) if (t - x.at < 0.6) pv.push([id, Math.round(x.tot * 10), x.w, Math.round(x.kx * 100), Math.round(x.kz * 100), Math.round(x.ky * 100), x.n]);
    if (pv.length) emitTo(T_REQ, { st: startedSt, k: 'pvp', h: pv });
    const ab = abQ.filter(x => t - x.at < 0.6).map(x => x.e); abQ = abQ.filter(x => t - x.at < 0.6);
    if (ab.length) emitTo(T_REQ, { st: startedSt, k: 'ab', h: ab });
  }
  function flushHostPvp() {   // the host's own hits on other robots apply directly
    for (const [id, x] of pvpTot) { const done = x.done || 0, dn = x.dn || 0; if (x.tot > done || x.n > dn) { hostPvp(net.myId, id, Math.max(0, x.tot - done), x.w, x.kx, x.kz, x.ky); x.done = x.tot; x.dn = x.n; } }
  }
  function clientWatch() {
    const t = now();
    // throws: the core let go of a prop this page held
    const held = TM.held;
    if (lastHeld && lastHeld !== held && pidOf.has(lastHeld.name)) {
      const pid = pidOf.get(lastHeld.name), b = lastHeld.body;
      emitTo(T_REQ, { st: startedSt, k: 'throw', i: pid, p: [b.position.x, b.position.y, b.position.z].map(mm), v: [b.velocity.x, b.velocity.y, b.velocity.z].map(mm), w: [b.angularVelocity.x, b.angularVelocity.y, b.angularVelocity.z].map(v => Math.round(v * 100)) });
      thrownAt.set(pid, t);
    }
    lastHeld = held;
    // doors this page opened or closed
    TM.doors.forEach((d, i) => { const s = d.target ? 1 : 0; if (doorSeen[i] !== undefined && doorSeen[i] !== s) { emitTo(T_REQ, { st: startedSt, k: 'door', i, o: s }); doorPending.set(i, t); } doorSeen[i] = s; });
  }

  // ---------------- client: applying snapshots ----------------
  let lastDmg = 0, lastDmgSt = 0;
  const seenEv = new Set();
  const flashMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xff6a4a, emissiveIntensity: 1 });
  function onSnap(msg) {
    stats.snapsIn++;
    if (net.role !== 'client' || msg.peer !== hostPeer) return;
    const s = msg.data; if (!s || typeof s !== 'object' || s.st !== startedSt) return;
    if (s.s <= (onSnap.seq || 0) && onSnap.st === s.st) return;
    stats.snapsUsed++; onSnap.seq = s.s; onSnap.st = s.st;
    lastSnapAt = now(); clientWatch.warned = false;
    const G = TM.game;
    if (Array.isArray(s.g) && s.g.length >= 10) {
      const prev = G.state, st = STATES[s.g[0]] || G.state;
      if (G.state !== 'over') G.state = st;
      G.wave = s.g[1] | 0; G.kills = s.g[2] | 0; G.stolen = s.g[3] | 0; G.charge = s.g[4] / 10; G.noise = s.g[5] / 10; G.target = TARGETS[s.g[6]] || G.target;
      G.countdown = s.g[7] / 10; G.mult = s.g[9] / 1000 || 1;
      const n = clampN(s.g[8], 0, 500) | 0; if ((G.toSpawn || []).length !== n) G.toSpawn = new Array(n).fill('worker');
      if (prev === 'wave' && st === 'count' && G.wave >= 1) showPicker(G.wave);
    }
    if (Array.isArray(s.a)) applyAnts(s.a, s.ac === 1);
    if (typeof s.k === 'string') TM.tgt.cookies.forEach((c, i) => {
      const k = s.k[i]; if (!k) return;
      const st = k === 'c' ? 'carried' : k === 'r' ? 'returning' : 'plate';
      if (k === 'g') { if (c.mesh.parent) TM.scene.remove(c.mesh); c.state = 'carried'; return; }
      if (!c.mesh.parent) TM.scene.add(c.mesh);
      if (st === 'plate' && c.state !== 'plate') c.mesh.position.copy(c.home);
      c.state = st; c.back = 99; c.mesh.visible = true;
    });
    if (typeof s.d === 'string') TM.doors.forEach((d, i) => { if (now() - (doorPending.get(i) || -9) < 0.8) return; const o = s.d[i] === '1'; d.target = o ? d.open : 0; doorSeen[i] = o ? 1 : 0; });
    if (Array.isArray(s.p)) applyProps(s.p);
    if (Array.isArray(s.r)) for (const e of s.r) { const r = Array.isArray(e) && TM.rigs[e[0]]; if (!r || e.length < 11) continue; r._net = { p: [e[1] / 1000, e[2] / 1000, e[3] / 1000], q: [e[4], e[5], e[6], e[7]].map(v => v / 1000), v: [e[8], e[9], e[10]].map(v => v / 1000), at: now() }; }
    if (Array.isArray(s.x)) { const map = propMap(); for (const pid of s.x) { const d = map.get(pid); if (d && d.breakable) { d.dead = true; TM.scene.remove(d.mesh); TM.pendingRemove.push(d.body); const i = TM.dynamics.indexOf(d); if (i >= 0) TM.dynamics.splice(i, 1); TM.puff(d.mesh.position.clone(), 0xdfefff, 0.8); } } }
    if (Array.isArray(s.h)) {
      if (lastDmgSt !== s.st) { lastDmgSt = s.st; lastDmg = 0; }
      const mine = s.h.find(e => Array.isArray(e) && e[0] === net.myId);
      if (mine) { const tot = clampN(mine[1] / 10, 0, 1e6), d = tot - lastDmg; if (d > 0) { lastDmg = tot; const AP = mine[2] && players.get(mine[2]); if (AP) TM.killedBy = { name: AP.name, t: performance.now() }; TM.damagePlayer(Math.min(60, d), srcOf(mine[2])); } }
    }
    if (Array.isArray(s.ev)) for (const e of s.ev) {
      if (!Array.isArray(e) || seenEv.has(e[0])) continue; seenEv.add(e[0]); if (seenEv.size > 200) seenEv.delete(seenEv.values().next().value);
      if (e[1] === 'ko') koToast(e[2], e[3]);
      else if (e[1] === 'kb' && e[2] === net.myId) knockMe(clampN(e[3] / 100, -4, 4), clampN(e[4] / 100, -4, 4), clampN(e[5] / 100, 0, 4));
      else if (e[1] === 'ab' && e[2] !== net.myId) showAbility(e.slice(3), String(e[2]).slice(0, 40));
    }
    if (s.y !== undefined && TM.toys && TM.toys.setState) { try { TM.toys.setState(s.y); } catch (e) { console.error('toys setState', e); } }
    if (s.m !== undefined) { lastModeState = s.m; if (TM.mode && TM.mode.setState && G.state === 'mode') { try { TM.mode.setState(s.m); } catch (e) { console.error('setState', e); } } }
  }
  function koToast(a, v) {
    const an = (players.get(a) || {}).name || 'Someone', vn = (players.get(v) || {}).name || 'someone';
    TM.toast(v === net.myId ? `${an} eliminated you` : a === net.myId ? `You eliminated ${vn}` : `${an} eliminated ${vn}`, 1800);
  }
  TM.on('pvpKO', (a, v) => { if (net.role === 'host') koToast(a, v); });

  // proxy ants: what the host's ants look like here
  const antById = new Map();
  function applyAnts(list, complete) {
    const seen = new Set();
    for (const e of list) {
      if (!Array.isArray(e) || e.length < 15) continue;
      const id = e[0] | 0; seen.add(id);
      let a = antById.get(id);
      if (!a) { if (e[13] === 3) continue; a = makeProxy(id, ANT_T[e[1]] || 'worker'); }
      const p = new THREE.Vector3(e[2] / 1000, e[3] / 1000, e[4] / 1000);
      if (a.tp) { const dtn = Math.max(0.03, now() - a.tAt); a.tv.copy(p).sub(a.tp).divideScalar(dtn); if (a.tv.length() > 2) a.tv.setScalar(0); } else a.pos.copy(p);
      a.tp = p; a.tAt = now();
      a.tf.set(e[5], e[6], e[7]).divideScalar(100); a.tu.set(e[8], e[9], e[10]).divideScalar(100);
      const hp = e[11] / 10; if (hp < a.hpSeen - 0.01) a.flash = 0.12; a.hpSeen = hp;
      const pend = hitTot.get(id); a.hp = pend && now() - pend.at < 0.4 ? Math.min(a.hp, hp) : hp;
      a.maxHpNet = Math.max(0.1, e[12] / 10);
      a.state = ANT_S[e[13]] || 'go';
      a.cookie = e[14] | 0;
      if (a.state === 'dead' && a.alive) killProxy(a);
    }
    if (complete) for (const a of [...antById.values()]) if (!seen.has(a.id)) { if (a.alive) removeProxy(a); }
  }
  function makeProxy(id, type) {
    const T = TM.ANT_TYPES[type] || TM.ANT_TYPES.worker, mesh = TM.makeAntMesh(type); TM.scene.add(mesh.g);
    const body = new CANNON.Body({ mass: 0, type: CANNON.Body.KINEMATIC, shape: new CANNON.Sphere(0.022 * T.scale), collisionFilterGroup: TM.G.ANT, collisionFilterMask: TM.G.WORLD | TM.G.PROJ });
    TM.world.addBody(body);
    const bg = new THREE.Sprite(new THREE.SpriteMaterial({ color: 0x1b120b, depthWrite: false })), fg = new THREE.Sprite(new THREE.SpriteMaterial({ color: 0xe0533b, depthWrite: false }));
    bg.center.set(0, 0.5); fg.center.set(0, 0.5); bg.scale.set(0.05 * T.scale, 0.008, 1); fg.scale.set(0.05 * T.scale, 0.006, 1); bg.visible = fg.visible = false; TM.scene.add(bg, fg);
    const a = { id, type, proxy: true, hp: T.hp, hpSeen: T.hp, maxHp: T.hp, maxHpNet: T.hp, scale: T.scale, radius: 0.026 * T.scale, alive: true, state: 'go', mesh, body, flash: 0, carrying: null, cookie: -1,
      pos: new THREE.Vector3(), up: new THREE.Vector3(0, 1, 0), fwd: new THREE.Vector3(0, 0, 1), tp: null, tv: new THREE.Vector3(), tf: new THREE.Vector3(0, 0, 1), tu: new THREE.Vector3(0, 1, 0), tAt: 0, deadT: 0,
      bar: { bg, fg, w: 0.05 * T.scale }, thread: null, target: TM.game.target,
      center() { return this.pos.clone().addScaledVector(this.up, 0.016 * this.scale); } };
    TM.ants.push(a); antById.set(id, a);
    return a;
  }
  function killProxy(a) {
    a.alive = false; a.state = 'dead'; a.deadT = 0; TM.pendingRemove.push(a.body);
    TM.puff(a.pos.clone(), 0xffb08a, a.scale); TM.emit('antKilled', a);
  }
  function removeProxy(a) {
    if (a.alive) TM.pendingRemove.push(a.body);
    a.alive = false; TM.scene.remove(a.mesh.g); if (a.bar) TM.scene.remove(a.bar.bg, a.bar.fg);
    const i = TM.ants.indexOf(a); if (i >= 0) TM.ants.splice(i, 1); antById.delete(a.id);
  }
  function clearProxies() { for (const a of [...antById.values()]) removeProxy(a); antById.clear(); }
  TM.on('start', () => { if (net.role === 'client') antById.clear(); });   // the core's clearAnts emptied TM.ants

  const _q = new THREE.Quaternion();
  function mirrorFrame(dt) {
    const t = now();
    for (const a of [...antById.values()]) {
      if (!TM.ants.includes(a)) { antById.delete(a.id); continue; }
      if (!a.alive) {
        a.deadT += dt; a.mesh.body.rotation.z = Math.min(Math.PI, a.deadT * 10); a.mesh.g.position.y -= dt * 0.01;
        if (a.bar) { TM.scene.remove(a.bar.bg, a.bar.fg); a.bar = null; }
        if (a.deadT > 1.4) removeProxy(a);
        continue;
      }
      const age = Math.min(0.2, t - a.tAt), goal = a.tp ? a.tp.clone().addScaledVector(a.tv, age) : a.pos;
      a.pos.lerp(goal, Math.min(1, dt * 15)); a.fwd.lerp(a.tf, Math.min(1, dt * 12)).normalize(); a.up.lerp(a.tu, Math.min(1, dt * 12)).normalize();
      a.mesh.g.position.copy(a.pos); TM.orientAnt(a, a.fwd, a.up);
      const ph = performance.now() / 1000 * (a.tv.length() > 0.02 ? 0.4 : 0) * 140;
      a.mesh.legs.forEach((l, k) => { l.rotation.y = l.userData.base + Math.sin(ph + (k % 2 ? Math.PI : 0) + Math.floor(k / 2) * 2.1) * 0.35 * (ph ? 1 : 0); });
      a.flash = Math.max(0, a.flash - dt);
      if (a.flash > 0 || a.flashing) { a.flashing = a.flash > 0; a.mesh.body.traverse(o => { if (o.isMesh) o.material = a.flash > 0 ? flashMat : o.userData.m0; }); }
      a.body.position.copy(TM.cv(a.center()));
      const c = a.cookie >= 0 && TM.tgt.cookies[a.cookie]; a.carrying = c || null;
      if (c) { c.mesh.visible = true; c.mesh.position.copy(a.center()).addScaledVector(a.up, 0.028 * a.scale); }
      if (a.bar) {
        const frac = a.hp / a.maxHpNet, show = frac < 0.999; a.bar.bg.visible = a.bar.fg.visible = show;
        if (show) {
          const top = a.center().addScaledVector(a.up, 0.04 * a.scale), side = new THREE.Vector3(1, 0, 0).applyQuaternion(TM.camera.quaternion);
          a.bar.bg.position.copy(top).addScaledVector(side, -a.bar.w / 2); a.bar.fg.position.copy(a.bar.bg.position).addScaledVector(side, 0.0005);
          a.bar.fg.scale.x = Math.max(0.001, a.bar.w * Math.max(0, frac)); a.bar.fg.material.color.setHex(frac > 0.5 ? 0x7bd36a : frac > 0.25 ? 0xf0c04a : 0xe0533b);
        }
      }
    }
    // rigs (kinematic here), eased toward the host's pose
    for (const r of TM.rigs) {
      const n = r._net; if (!n) continue;
      const age = Math.min(0.2, t - n.at), b = r.body, k = Math.min(1, dt * 15);
      b.position.set(b.position.x + (n.p[0] + n.v[0] * age - b.position.x) * k, b.position.y + (n.p[1] + n.v[1] * age - b.position.y) * k, b.position.z + (n.p[2] + n.v[2] * age - b.position.z) * k);
      _q.set(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w).slerp(new THREE.Quaternion(...n.q).normalize(), k); b.quaternion.set(_q.x, _q.y, _q.z, _q.w);
      b.velocity.set(n.v[0], n.v[1], n.v[2]);
      r.group.position.copy(b.position); r.group.quaternion.copy(b.quaternion);
    }
    // props someone else holds (kinematic here)
    for (const d of propMap().values()) {
      const n = d._net; if (!n || !d._netKin) continue;
      const k = Math.min(1, dt * 18), b = d.body;
      b.position.set(b.position.x + (n.p[0] - b.position.x) * k, b.position.y + (n.p[1] - b.position.y) * k, b.position.z + (n.p[2] - b.position.z) * k);
      b.quaternion.set(...n.q);
    }
  }
  function unmirrorProp(d) {
    if (!d._netKin) return;
    d._netKin = false; d.held = false; d.body.type = CANNON.Body.DYNAMIC; d.body.collisionResponse = true; d.body.updateMassProperties(); d.body.wakeUp();
  }
  function applyProps(list) {
    const map = propMap(), t = now();
    for (const e of list) {
      if (!Array.isArray(e) || e.length < 15) continue;
      const d = map.get(e[0]); if (!d || d === TM.held) continue;
      if (t - (thrownAt.get(e[0]) || -9) < 0.4) continue;
      const p = [e[1] / 1000, e[2] / 1000, e[3] / 1000], q = [e[4], e[5], e[6], e[7]].map(v => v / 1000), fl = e[14] | 0, b = d.body;
      if (fl & 1) {   // held by someone: follow the host, can't be grabbed here
        if (!d._netKin) { d._netKin = true; d.held = true; b.type = CANNON.Body.KINEMATIC; b.collisionResponse = false; b.velocity.setZero(); b.angularVelocity.setZero(); b.updateMassProperties(); }
        d._net = { p, q }; continue;
      }
      unmirrorProp(d);
      const err = Math.hypot(b.position.x - p[0], b.position.y - p[1], b.position.z - p[2]);
      if (fl & 2) { if (err > 0.004 || b.sleepState !== CANNON.Body.SLEEPING) { b.position.set(...p); b.quaternion.set(...q); b.velocity.setZero(); b.angularVelocity.setZero(); b.sleep(); } continue; }
      b.position.set(...p); b.quaternion.set(...q);
      b.velocity.set(e[8] / 1000, e[9] / 1000, e[10] / 1000); b.angularVelocity.set(e[11] / 100, e[12] / 100, e[13] / 100); b.wakeUp();
    }
  }

  // ---------------- PvP: this page detects its own hits on other robots ----------------
  const losRay = new CANNON.RaycastResult(), _a = new THREE.Vector3(), _b = new THREE.Vector3();
  const lvMul = () => { const L = TM.LV ? TM.LV.dmg : [1, 1.2, 1.4, 1.65]; return L[Math.max(0, Math.min(3, ((TM.kit && TM.kit.lvl) || 1) - 1))]; };
  // closest distance between segments p0-p1 and q0-q1 (so a 30 m/s sniper band can't step over a robot)
  function segSeg(p0, p1, q0, q1) {
    const d1 = _a.copy(p1).sub(p0), d2 = _b.copy(q1).sub(q0), r = p0.clone().sub(q0);
    const a = d1.dot(d1), e = d2.dot(d2), f = d2.dot(r); let s = 0, t = 0;
    if (a < 1e-12 && e < 1e-12) return r.length();
    if (a < 1e-12) t = THREE.MathUtils.clamp(f / e, 0, 1);
    else {
      const c = d1.dot(r);
      if (e < 1e-12) s = THREE.MathUtils.clamp(-c / a, 0, 1);
      else { const b = d1.dot(d2), den = a * e - b * b; s = den > 1e-12 ? THREE.MathUtils.clamp((b * f - c * e) / den, 0, 1) : 0; t = (b * s + f) / e; if (t < 0) { t = 0; s = THREE.MathUtils.clamp(-c / a, 0, 1); } else if (t > 1) { t = 1; s = THREE.MathUtils.clamp((b - c) / a, 0, 1); } }
    }
    return p0.clone().addScaledVector(d1, s).distanceTo(q0.clone().addScaledVector(d2, t));
  }
  function segPoint(p0, p1, c) { const d = p1.clone().sub(p0), t = THREE.MathUtils.clamp(c.clone().sub(p0).dot(d) / (d.lengthSq() || 1), 0, 1); return p0.clone().addScaledVector(d, t).distanceTo(c); }
  const HEAD_Y = 0.042, HEAD_R = 0.03;   // clay buddy's head: 4.2 cm above the body center, 3 cm round
  function clear(from, to) { losRay.reset(); return !TM.world.raycastClosest(TM.cv(from), TM.cv(to), { collisionFilterMask: TM.G.WORLD | TM.G.RIG, skipBackfaces: true }, losRay); }
  function addPvp(victim, dmg, w, kb) {
    const x = pvpTot.get(victim) || { tot: 0, done: 0, n: 0, dn: 0 }; x.tot += dmg; x.n++; x.at = now(); x.w = w;
    x.kx = kb ? +kb.x.toFixed(2) : 0; x.kz = kb ? +kb.z.toFixed(2) : 0; x.ky = kb ? +Math.max(0, kb.y).toFixed(2) : 0;
    pvpTot.set(victim, x);
    const P = players.get(victim); if (P && P.robot && dmg > 0) TM.spark(P.robot.group.position.clone().setY(P.robot.group.position.y + 0.08), 0xff8a7a, 4);
  }
  function pvpTargets() {
    const out = [];
    for (const P of players.values()) if (!P.me && P.pose && !P.pose.hidden && !P.pose.down && P.robot) { const g = P.robot.group.position; out.push([P, new THREE.Vector3(g.x, g.y + HALF, g.z)]); }
    return out;
  }
  let lastSwing = false, lastPoke = false; const stompCd = {};
  function pvpDetect(dt) {
    if (!pvpOn() || TM.hp.down > 0) { lastSwing = false; return; }
    const lp = TM.localPose(), me = TM.player.position, targets = pvpTargets();
    if (!targets.length) { lastSwing = lp.swing; lastPoke = !!lp.poke; return; }
    // King's greatsword: same reach and arc as against ants (TM.GUN.sword), on a new swing
    if (lp.swing && !lastSwing && lp.weapon === 'sword') {
      const G0 = (TM.GUN && TM.GUN.sword) || { range: 0.24, arc: 170, dmg: 5 }, L = Math.max(0, ((TM.kit && TM.kit.lvl) || 1) - 1);
      const c = new THREE.Vector3(me.x, me.y - HALF + 0.06, me.z), f = new THREE.Vector3(-Math.sin(TM.yaw), 0, -Math.cos(TM.yaw));
      const cosA = Math.cos(THREE.MathUtils.degToRad(G0.arc / 2)), range = G0.range * (1 + 0.08 * L);
      for (const [P, cc] of targets) {
        const d = cc.clone().setY(cc.y - HALF + 0.06).sub(c); if (Math.abs(d.y) > 0.13) continue;
        const dist = d.length(); if (dist > range + R) continue;
        if (d.setY(0).normalize().dot(f) < cosA && dist > R) continue;
        addPvp(P.id, G0.dmg * PVP_SWORD * lvMul(), 'sword', d.multiplyScalar(1.4).setY(0.9));
      }
    }
    lastSwing = lp.swing;
    // everyone's toothpick sword (F): shorter reach, about half the greatsword's hit
    if (lp.poke && !lastPoke) {
      const G0 = TM.PICK || { range: 0.17, arc: 120, dmg: 2.2 };
      const c = new THREE.Vector3(me.x, me.y - HALF + 0.07, me.z), f = new THREE.Vector3(-Math.sin(TM.yaw), 0, -Math.cos(TM.yaw)), cosA = Math.cos(THREE.MathUtils.degToRad(G0.arc / 2));
      for (const [P, cc] of targets) {
        const d = cc.clone().setY(cc.y - HALF + 0.07).sub(c); if (Math.abs(d.y) > 0.12) continue;
        const dist = d.length(); if (dist > G0.range + R) continue;
        if (d.setY(0).normalize().dot(f) < cosA && dist > R) continue;
        addPvp(P.id, G0.dmg * PVP_SWORD * lvMul(), 'sword', d.multiplyScalar(1.2).setY(0.7));
      }
    }
    lastPoke = !!lp.poke;
    // my projectiles: segment vs the robot's capsule (and its head), through clear air only
    for (const p of TM.projectiles) {
      if (p.life <= 0 || !p.mine || p.fuse || !PVP_K[p.kind]) continue;
      const next = p.pos.clone().addScaledVector(p.vel, dt);
      let best = null;
      for (const [P, c] of targets) {
        const lo = c.clone().setY(c.y - HALF + R), hi = c.clone().setY(c.y + HALF - R);
        if (segSeg(p.pos, next, lo, hi) > R + 0.006) continue;
        const head = p.head > 1 && segPoint(p.pos, next, c.clone().setY(c.y + HEAD_Y)) < HEAD_R + 0.004;
        const along = c.clone().sub(p.pos).dot(p.vel);
        if (!best || along < best.along) best = { P, c, head, along };
      }
      if (!best || !clear(p.pos, best.c)) continue;
      p.life = -1;
      const dmg = (p.dmg || 0) * PVP_K[p.kind] * lvMul() * (best.head ? p.head : 1);
      addPvp(best.P.id, dmg, p.kind, p.vel.clone().setY(0).normalize().multiplyScalar(p.kind === 'band' ? 0.4 : 0.15));
      if (best.head) TM.toast('Headshot!', 700);
    }
    // stomp: landing on someone's head
    if (TM.player.velocity.y < -0.4) {
      const feet = me.y - HALF;
      for (const [P, c] of targets) {
        const top = c.y + HALF; if (now() - (stompCd[P.id] || 0) < 0.5) continue;
        if (Math.hypot(c.x - me.x, c.z - me.z) < 0.06 && Math.abs(feet - top) < 0.03) { stompCd[P.id] = now(); addPvp(P.id, PVP_STOMP, 'stomp', null); TM.player.velocity.y = 1.9; TM.puff(new THREE.Vector3(me.x, feet, me.z), 0xff8a7a); }
      }
    }
  }
  // area abilities against robots (my grenade blast, my King slam)
  function pvpArea(kind, pos) {
    if (!pvpOn()) return;
    for (const [P, c] of pvpTargets()) {
      const feet = c.clone().setY(c.y - HALF + 0.03), d = feet.clone().sub(pos), l = d.length();
      if (kind === 'blast' && l < 0.34) addPvp(P.id, PVP_BLAST * (1 - 0.5 * l / 0.34), 'blast', d.setY(0).normalize().multiplyScalar(1.0).setY(3.0 * (1 - l / 0.34 * 0.5)));
      if (kind === 'slam' && Math.abs(d.y) < 0.15 && d.clone().setY(0).length() < 0.34 + R) addPvp(P.id, PVP_SLAM * lvMul() * (1 - 0.4 * l / 0.34), 'slam', d.setY(0).normalize().multiplyScalar(1.2).setY(1.6));
    }
  }
  // King's tractor beam on a robot (the core asks when no ant is in the crosshair): pull them toward me
  TM.hooks.tractorPlayer = () => {
    if (!mr || !pvpOn()) return null;
    const cam = TM.camera, dir = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion), me = TM.player.position, cosA = Math.cos(THREE.MathUtils.degToRad(11));
    let best = null;
    for (const [P, c] of pvpTargets()) {
      const to = c.clone().sub(cam.position), l = to.length(), dm = c.distanceTo(me); if (dm > 2.6) continue;
      if (to.normalize().dot(dir) < cosA || !clear(me, c)) continue;
      if (!best || dm < best.dm) best = { P, c, dm };
    }
    if (!best) return null;
    const pull = new THREE.Vector3(me.x, me.y, me.z).sub(best.c).setY(0), d = pull.length();
    addPvp(best.P.id, 0, 'tractor', pull.normalize().multiplyScalar(Math.min(3.2, 0.6 + d * 2.2)).setY(1.0));
    return best.c.clone();
  };

  // ---------------- kit abilities that change the world: book walls, decoys, grenade blasts, slams, ant pulls ----------------
  // The acting page does its own effect at once; the host applies it to its sim (walls block ants, decoys lure them,
  // blasts/slams knock ants, a client's tractor flings the ant toward it) and relays it to everyone else in the snapshot.
  TM.on('ability', (kind, a, yaw, life) => {
    if (!mr || phase !== 'play') return;
    const k = AB_KINDS.indexOf(kind); if (k < 0) return;
    if (kind === 'blast' || kind === 'slam') pvpArea(kind, a);
    let e;
    if (kind === 'pull') { if (net.role !== 'client' || !a || !a.proxy) return; const p = TM.player.position; e = [abId++, k, mm(p.x), mm(p.y - HALF), mm(p.z), 0, 0, a.id]; }
    else e = [abId++, k, mm(a.x), mm(a.y), mm(a.z), Math.round((yaw || 0) * 1000), Math.round((life || 0) * 10), -1];
    if (net.role === 'host') pushEvent('ab', net.myId, ...e.slice(1, 7));
    else if (net.role === 'client') { abQ.push({ at: now(), e }); flushReq(); reqT = 0; }
  });
  function hostAbility(peer, e) {
    const P = players.get(peer); if (!P || !P.pose || !Array.isArray(e) || e.length < 8 || !e.every(v => typeof v === 'number' && Number.isFinite(v))) return;
    const kind = AB_KINDS[e[1] | 0]; if (!kind) return;
    const p = new THREE.Vector3(e[2] / 1000, e[3] / 1000, e[4] / 1000), yaw = clampN(e[5] / 1000, -100, 100), life = clampN(e[6] / 10, 0, 12);
    if (p.distanceTo(new THREE.Vector3(...P.pose.p)) > (kind === 'blast' ? 4 : 1.8)) return;   // roughly where that robot could have put it
    if (kind === 'wall') TM.placeWall(p, yaw, life || 8, peer);
    else if (kind === 'decoy') TM.placeDecoy(p, yaw, life || 5);
    else if (kind === 'heal') { if (TM.healAt) TM.healAt(p, Math.min(60, life * 5)); }
    else if (kind === 'turret') { if (TM.placeTurret) TM.placeTurret(p, yaw, life || 12, peer); }
    else if (kind === 'blast' || kind === 'slam') {
      if (kind === 'blast') TM.explode(p, true); else TM.puff(p.clone(), 0xffe2c4, 2.6);
      for (const a of TM.ants) {
        if (!a.alive) continue; const d = a.center().sub(p), l = d.length();
        if (kind === 'blast' && l < 0.3 + a.radius) TM.knockAnt(a, d.setY(0).normalize().multiplyScalar(1.1).add(new THREE.Vector3(0, 2.0, 0)));
        if (kind === 'slam' && Math.abs(d.y) < 0.15 && d.setY(0).length() < 0.34 + a.radius) TM.knockAnt(a, d.normalize().multiplyScalar(1.0).add(new THREE.Vector3(0, 1.6, 0)));
      }
    } else if (kind === 'pull') {
      const a = TM.ants.find(x => x.id === (e[7] | 0)); if (!a || !a.alive) return;
      const d = p.clone().sub(a.pos), l = d.length(); if (l > 3.2) return;
      TM.knockAnt(a, d.setY(0).normalize().multiplyScalar(Math.min(2.4, 0.5 + l * 2)).add(new THREE.Vector3(0, 1.1, 0)));
      return;   // nothing for the other pages to show
    }
    pushEvent('ab', peer, ...e.slice(1, 7));
  }
  // clients: someone else's ability, from the snapshot ([kind, x,y,z, yaw, life]); the owner already has its own
  function showAbility(e, owner) {
    if (!Array.isArray(e) || e.length < 6 || !e.every(v => typeof v === 'number' && Number.isFinite(v))) return;
    const kind = AB_KINDS[e[0] | 0], p = new THREE.Vector3(e[1] / 1000, e[2] / 1000, e[3] / 1000), yaw = clampN(e[4] / 1000, -100, 100), life = clampN(e[5] / 10, 0, 12);
    if (p.length() > 60) return;
    if (kind === 'wall') TM.placeWall(p, yaw, life || 8, owner);
    else if (kind === 'decoy') TM.placeDecoy(p, yaw, life || 5);
    else if (kind === 'blast') TM.explode(p, true);
    else if (kind === 'slam') { TM.puff(p.clone(), 0xffe2c4, 2.6); TM.spark(p.clone(), 0xffffff, 12); }
    else if (kind === 'heal') { if (TM.healAt) TM.healAt(p, Math.min(60, life * 5)); }
    else if (kind === 'turret') { if (TM.placeTurret) TM.placeTurret(p, yaw, life || 12, 'o' + owner); }
  }

  // ---------------- upgrades between waves (everyone picks their own while the next wave counts down) ----------------
  function autoUpgrade() { TM.game.state = 'count'; TM.game.countdown = MP_COUNTDOWN; showPicker(TM.game.wave); }
  let picker = null;
  function fallbackOptions() {   // only if the core has no upgradeOptions (it does): a plain health upgrade
    return TM.hp.max < 175 ? [{ tag: 'Upgrade', title: 'Armor plating', text: '+25 max health and bites hurt 15% less.', apply: () => { TM.hp.max += 25; TM.hp.cur = TM.hp.max; TM.hp.armor *= 0.85; } }] : [];
  }
  function showPicker(wave) {
    const up = $('#upgrade'), cards = $('#cards'); if (!up || !cards) return;
    let opts = []; try { opts = typeof TM.upgradeOptions === 'function' ? TM.upgradeOptions() : fallbackOptions(); } catch (e) { console.error('upgradeOptions', e); opts = fallbackOptions(); }
    if (!opts.length) return;
    $('#upTitle').textContent = `Wave ${wave} cleared!`;
    $('#upSub').textContent = `Pick one upgrade. The next wave starts in ${MP_COUNTDOWN} seconds, ready or not.`;
    cards.textContent = '';
    const done = o => { if (!picker) return; picker = null; try { o.apply(); } catch (e) { console.error(e); } up.hidden = true; const p = $('#pause'); if (p) p.hidden = true; TM.buildBar(); if (TM.playing) TM.lockPointer(); };
    for (const o of opts) {
      const b = el('button', { class: 'up', onclick: () => done(o) }, el('span', { class: 'tag', text: o.tag }), el('b', { text: o.title }), el('small', { text: o.text }));
      cards.append(b);
    }
    picker = { opts, done, wave }; up.hidden = false; document.exitPointerLock && document.exitPointerLock();
  }
  function pickerFrame() { if (picker && TM.game.state === 'wave') picker.done(picker.opts[0]); }

  // ---------------- mode messages ----------------
  function send(topic, data, to) { if (!mr) return; emitTo(T_MODE, { t: String(topic).slice(0, 40), d: data, ...(to ? { to } : {}) }); }
  function on(topic, fn) { (listeners[topic] ||= []).push(fn); return () => { listeners[topic] = listeners[topic].filter(f => f !== fn); }; }
  function onModeMsg(msg) {
    if (msg.sameTab || !players.has(msg.peer)) return;
    const m = msg.data; if (!m || typeof m !== 'object' || typeof m.t !== 'string') return;
    if (m.to && m.to !== net.myId) return;
    if (TM.mode && TM.mode.onNet) { try { TM.mode.onNet(m.t, m.d, msg.peer); } catch (e) { console.error('onNet', e); } }
    for (const f of listeners[m.t] || []) { try { f(m.d, msg.peer); } catch (e) { console.error(e); } }
  }
  // damage a robot without it counting as a PvP hit (ant bites in custom modes, lava...). Host: applies; client: asks the host.
  // where a hit came from (for the HUD's direction marker): the attacker's last pose
  function srcOf(id) { const P = id && players.get(id); return P && P.pose && P.pose.p ? { x: P.pose.p[0], y: P.pose.p[1], z: P.pose.p[2] } : null; }
  function hitPlayer(id, dmg) {
    dmg = clampN(+dmg, 0, 100); if (!dmg) return;
    if (id === net.myId || (!mr && id === 'me')) { TM.damagePlayer(dmg); return; }
    if (net.role === 'host') dmgTot[id] = (dmgTot[id] || 0) + dmg;
    else if (net.role === 'client') emitTo(T_REQ, { st: startedSt, k: 'hp', to: id, d: dmg });
  }

  // ---------------- lobby UI ----------------
  const css = `
.mp{text-align:left;display:grid;gap:12px}
.mp h3{font:600 20px Fredoka,sans-serif;margin:0}
.mp .mp-sub{color:var(--muted);margin:0;font-size:14px}
.mp .mp-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.mp input,.mp select{font:600 15px Nunito,sans-serif;min-height:42px;border-radius:10px;padding:0 12px;background:rgba(255,255,255,.08);color:inherit;border:1px solid rgba(255,255,255,.22)}
.mp select option{color:#111}
.mp input.code{width:7.5em;text-transform:uppercase;letter-spacing:.2em;font-family:Fredoka,sans-serif}
.mp .mp-box{border:1px solid rgba(255,255,255,.14);border-radius:14px;padding:12px;display:grid;gap:8px}
.mp .mp-code{font:600 34px/1 Fredoka,sans-serif;letter-spacing:.18em;color:var(--wood)}
.mp .mp-pl{display:flex;align-items:center;gap:8px;font-size:15px}
.mp .mp-dot{width:14px;height:14px;border-radius:50%;flex:none;box-shadow:0 0 0 2px rgba(0,0,0,.35)}
.mp .mp-badge{font:700 11px Nunito,sans-serif;background:rgba(255,255,255,.12);border-radius:6px;padding:1px 7px;color:var(--muted)}
.mp .mp-open{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:8px 0;border-top:1px solid rgba(255,255,255,.08)}
.mp .mp-st{font-size:12px;color:var(--muted)}
.mp .mp-st i{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:5px;background:#7bd36a}
.mp .mp-st.off i{background:#e0533b}
.mp label{font-size:13px;color:var(--muted);display:grid;gap:3px}
#mpGo .card{width:min(380px,100%)}
`;
  if (!document.getElementById('mpCss')) document.head.append(el('style', { id: 'mpCss', text: css }));
  const root = el('div', { class: 'mp', id: 'mpPanel' });
  function render() { if (!uiReady || renderQ) return; renderQ = true; setTimeout(() => { renderQ = false; draw(); }, 50); }
  function panel() { draw(); return root; }
  const modeList = () => Object.values(TM.modes).filter(m => m.id !== 'campaign' && (m.badges ? m.badges.some(b => b === 'coop' || b === 'pvp') : m.kind !== 'solo') && (!m.maxPlayers || m.maxPlayers >= 2));
  const packName = id => ((TM.PACKS || []).find(p => p.id === id) || {}).name || id;
  let codeInput = null, drawnKey = '';
  function draw() {
    const key = [status, busy, connected, !!mr, net.role, phase, hostInfo && JSON.stringify([hostInfo.mode, hostInfo.opts, hostInfo.pack, hostInfo.ph, hostInfo.pl]), [...players.values()].map(p => p.id + p.name + p.color).join()].join('|');
    if (key === drawnKey && root.childNodes.length) { renderLobbyList(); return; }
    drawnKey = key;
    const keepCode = codeInput ? codeInput.value : '';
    root.textContent = '';
    if (status === 'off') {
      root.append(el('h3', { text: 'Play with friends' }), el('p', { class: 'mp-sub', text: "Multiplayer couldn't start on this page. Check your internet connection and reload. One robot hosts a match and up to 3 friends join with its 4-letter code." }));
      return;
    }
    if (busy && !mr) { root.append(el('h3', { text: 'Play with friends' }), el('p', { class: 'mp-sub', text: busy })); return; }
    if (status === 'connecting') { root.append(el('h3', { text: 'Play with friends' }), el('p', { class: 'mp-sub', text: 'Connecting…' })); return; }
    const st = el('div', { class: 'mp-st' + (connected ? '' : ' off') }, el('i'), connected ? 'Connected' : 'Reconnecting…');
    if (!mr) {
      codeInput = el('input', { class: 'code', maxlength: 4, placeholder: 'CODE', 'aria-label': 'Match code', value: keepCode, onkeydown: e => { if (e.key === 'Enter') joinMatch(codeInput.value); } });
      root.append(
        el('div', { class: 'mp-row', style: 'justify-content:space-between' }, el('h3', { text: 'Play with friends' }), st),
        el('p', { class: 'mp-sub', text: `You're ${myName()}. Change your name and color in Settings.` }),
        el('div', { class: 'mp-box' }, el('b', { text: 'Host a match' }), el('p', { class: 'mp-sub', text: 'You pick the mode and room. Friends join with your code. 2 to 4 robots.' }),
          el('div', { class: 'mp-row' }, el('button', { text: 'Host a match', onclick: () => hostMatch() }))),
        el('div', { class: 'mp-box' }, el('b', { text: 'Join with a code' }), el('div', { class: 'mp-row' }, codeInput, el('button', { class: 'alt', text: 'Join', onclick: () => joinMatch(codeInput.value) }))),
        isPeer() ? null : el('div', { class: 'mp-box' }, el('b', { text: 'Open matches' }), el('div', { id: 'mpOpenList' })));
      renderLobbyList();
      return;
    }
    // in a match
    const h = hostInfo || {}, hostP = players.get(hostPeer), isHost = net.role === 'host';
    const list = el('div', { style: 'display:grid;gap:6px' });
    const order = (h.pl && h.pl.length ? h.pl : [...players.keys()]).map(id => players.get(id)).filter(Boolean);
    for (const P of order) list.append(el('div', { class: 'mp-pl' }, el('span', { class: 'mp-dot', style: `background:${P.me ? myColor() : P.color}` }), el('span', { text: P.me ? myName() : P.name }),
      P.id === hostPeer ? el('span', { class: 'mp-badge', text: 'host' }) : null, P.me ? el('span', { class: 'mp-badge', text: 'you' }) : null));
    root.append(el('div', { class: 'mp-row', style: 'justify-content:space-between' }, el('div', {}, el('div', { class: 'mp-sub', text: 'Match code' }), el('div', { class: 'mp-code', text: net.code })), st),
      el('p', { class: 'mp-sub', text: isHost ? 'Friends open the game, go to Multiplayer and type this code, or send them the invite link.' : hostInfo ? `Hosted by ${hostP ? hostP.name : 'the host'}.` : 'Looking for the host…' }),
      isHost ? el('div', { class: 'mp-row' }, el('button', { class: 'alt', text: 'Copy invite link', onclick: e => copyInvite(e.target) })) : null,
      el('div', { class: 'mp-box' }, el('b', { text: `Robots (${order.length}/${h.max || 4})` }), list));
    const m = TM.modes[h.mode] || {};
    if (isHost && phase !== 'play') {
      const box = el('div', { class: 'mp-box' }, el('b', { text: 'Game' }));
      const modeSel = el('select', { 'aria-label': 'Mode', onchange: e => { myHost.mode = e.target.value; myHost.opts = {}; pushHost(); } });
      for (const mm_ of modeList()) modeSel.append(el('option', { value: mm_.id, selected: mm_.id === h.mode, text: (mm_.icon ? mm_.icon + ' ' : '') + mm_.name + (mm_.kind === 'pvp' ? ' (PvP)' : ' (co-op)') }));
      const row = el('div', { class: 'mp-row' }, el('label', {}, 'Mode', modeSel));
      if ((TM.PACKS || []).length > 1) {
        const roomSel = el('select', { 'aria-label': 'Room', onchange: e => switchRoomAsHost(e.target.value) });
        for (const p of TM.PACKS) roomSel.append(el('option', { value: p.id, selected: p.id === TM.PACK, text: p.name || p.id }));
        row.append(el('label', {}, 'Room', roomSel));
      }
      for (const o of m.options || []) {
        const sel = el('select', { 'aria-label': o.label, onchange: e => { myHost.opts = { ...myHost.opts, [o.key]: o.choices[+e.target.value][1] }; pushHost(); } });
        const cur = myHost.opts[o.key] !== undefined ? myHost.opts[o.key] : o.def;
        o.choices.forEach(([l, v], i) => sel.append(el('option', { value: i, selected: v === cur, text: l })));
        row.append(el('label', {}, o.label, sel));
      }
      if (m.kind !== 'pvp') {
        const cb = el('input', { type: 'checkbox', checked: !!myHost.opts.pvp, style: 'min-height:0;width:18px;height:18px', onchange: e => { myHost.opts = { ...myHost.opts, pvp: e.target.checked }; pushHost(); } });
        row.append(el('label', { style: 'display:flex;gap:6px;align-items:center' }, cb, 'Robots can hit each other'));
      }
      box.append(row, el('p', { class: 'mp-sub', text: m.blurb || '' }));
      const need = Math.max(1, m.minPlayers || 1), ok = order.length >= need;
      box.append(el('div', { class: 'mp-row' }, el('button', { text: ok ? 'Start match' : `Needs ${need} robots`, disabled: !ok, onclick: hostStart }), el('button', { class: 'alt', text: 'Leave', onclick: () => leaveMatch('You left the match') })));
      root.append(box);
    } else {
      const box = el('div', { class: 'mp-box' }, el('b', { text: (m.icon ? m.icon + ' ' : '') + (m.name || h.mode || 'Game') }),
        el('p', { class: 'mp-sub', text: `${packName(h.pack || TM.PACK)}${h.opts && h.opts.pvp ? ' · robots can hit each other' : ''}` }),
        el('p', { class: 'mp-sub', text: phase === 'play' ? 'Match in progress.' : 'Waiting for the host to start…' }));
      const row = el('div', { class: 'mp-row' });
      if (phase === 'play') row.append(el('button', { text: 'Back to the game', onclick: backToGame }));
      if (isHost && phase === 'play') row.append(el('button', { class: 'alt', text: 'End match', onclick: () => TM.showMenu() }));
      row.append(el('button', { class: 'alt', text: 'Leave', onclick: () => leaveMatch('You left the match') }));
      box.append(row); root.append(box);
    }
  }
  function inviteUrl() { const u = new URL(location.href); u.searchParams.delete('mock'); u.searchParams.set('join', net.code); u.hash = TM.PACK; return u.href; }
  function copyInvite(btn) {
    const url = inviteUrl(), done = ok => { btn.textContent = ok ? 'Link copied!' : url; setTimeout(() => { if (btn.isConnected) btn.textContent = 'Copy invite link'; }, 2500); };
    try { navigator.clipboard.writeText(url).then(() => done(true), () => done(false)); } catch { done(false); }
  }
  function renderLobbyList() {
    const box = root.querySelector('#mpOpenList'); if (!box) return;
    const open = lobbyPeers.filter(p => !p.sameTab && p.presence && p.presence.tm && p.presence.tm.m && /^[A-Z]{4}$/.test(p.presence.tm.m.code));
    const sig = JSON.stringify(open.map(p => p.presence.tm.m)); if (box.dataset.sig === sig) return; box.dataset.sig = sig;
    box.textContent = '';
    if (!open.length) { box.append(el('p', { class: 'mp-sub', text: 'No open matches right now. Host one!' })); return; }
    for (const p of open) {
      const m = p.presence.tm.m, n = clampN(m.n, 0, 4), max = clampN(m.max, 2, 4, 4), mode = TM.modes[String(m.mode)];
      box.append(el('div', { class: 'mp-open' },
        el('div', {}, el('b', { text: `${cleanName(m.hn)}'s match` }), el('div', { class: 'mp-sub', text: `${mode ? mode.name : 'Game'} · ${packName(String(m.pack))} · ${n}/${max}${m.ph === 'play' ? ' · playing' : ''}` })),
        el('button', { class: 'alt', disabled: n >= max, text: n >= max ? 'Full' : 'Join', onclick: () => joinMatch(m.code) })));
    }
  }
  function hostStart() {
    if (!myHost) return;
    const m = TM.modes[myHost.mode]; if (!m) return;
    const opts = {}; for (const o of m.options || []) opts[o.key] = myHost.opts[o.key] !== undefined ? myHost.opts[o.key] : o.def;
    if (myHost.opts.pvp) opts.pvp = true;
    const ov = $('#mpOverlay'); if (ov) ov.hidden = true;
    TM.start(myHost.mode, opts);
  }
  function backToGame() {
    const ov = $('#mpOverlay'); if (ov) ov.hidden = true;
    if (net.role === 'client' && hostInfo && hostInfo.ph === 'play') { startFromNet(hostInfo, true); return; }
    $('#start').hidden = true; TM.playing = true; TM.showHud && TM.showHud(true); TM.lockPointer();
  }
  function switchRoomAsHost(pack) {
    if (!myHost || pack === TM.PACK) return;
    myHost.pack = pack; pushHost();
    try { sessionStorage.setItem('tinyme-net', JSON.stringify({ code: net.code, as: 'host', cfg: { mode: myHost.mode, opts: myHost.opts }, t: Date.now() })); } catch {}
    TM.toast('Moving the match to another room…', 1500);
    setTimeout(() => { location.hash = pack; location.reload(); }, 700);
  }

  // "match started" card (a start that came over the network can't lock the mouse by itself)
  function showGo(name) {
    let g = $('#mpGo');
    if (!g) {
      g = el('div', { class: 'overlay', id: 'mpGo', hidden: true }, el('div', { class: 'card' }, el('h2', { id: 'mpGoT', text: 'Match on!' }), el('p', { class: 'sub', id: 'mpGoS', text: '' }),
        el('button', { text: 'Play', onclick: () => { hideGo(); TM.lockPointer(); } })));
      ($('#game') || document.body).append(g);
      document.addEventListener('pointerlockchange', () => { if (document.pointerLockElement) hideGo(); });
    }
    $('#mpGoS').textContent = `${name || 'The match'} is starting. Click Play to jump in.`;
    g.hidden = false;
  }
  function hideGo() { const g = $('#mpGo'); if (g) g.hidden = true; }
  // game-over card: clients wait for the host instead of restarting on their own
  function overButtons(client) {
    const card = $('#over .card'); if (!card) return;
    let row = $('#mpOverRow');
    if (!row) { row = el('div', { id: 'mpOverRow', class: 'row', hidden: true }, el('p', { class: 'sub', style: 'margin:0;width:100%', text: 'Waiting for the host to start the next round…' }), el('button', { class: 'alt', text: 'Leave match', onclick: () => leaveMatch('You left the match') })); card.append(row); }
    row.hidden = !client;
    for (const id of ['#again', '#overRoam', '#tmNext', '#tmOverMenu']) { const b = $(id); if (b) b.style.display = client ? 'none' : ''; }
  }
  // fallback entry point when no menu mounts the panel
  TM.on('ready', () => setTimeout(() => {
    if (root.isConnected || $('#mpOpen') || $('.tm-tabs')) return;
    const row = $('#start .row'); if (!row) return;
    const ov = el('div', { class: 'overlay', id: 'mpOverlay', hidden: true }, el('div', { class: 'card', style: 'width:min(520px,100%)' }, root, el('button', { class: 'alt', style: 'margin-top:12px', text: 'Close', onclick: () => { ov.hidden = true; } })));
    ($('#game') || document.body).append(ov);
    row.append(el('button', { class: 'alt', id: 'mpOpen', text: 'Multiplayer', onclick: () => { ov.hidden = false; draw(); } }));
  }, 400));
  TM.on('start', () => { const ov = $('#mpOverlay'); if (ov) ov.hidden = true; });

  uiReady = true; render();

  function debug() {
    return { role: net.role, myId: net.myId, code: net.code, phase, hostPeer, host: hostInfo, st: startedSt, ants: TM.ants.filter(a => a.alive).length, proxies: antById.size,
      players: [...players.values()].map(p => ({ id: p.id, name: p.name, color: p.color, me: p.me, p: p.pose && p.pose.p.map(v => +v.toFixed(3)), down: p.pose && p.pose.down })),
      peers: lastPeers.map(p => ({ peer: p.peer, me: p.sameTab, n: p.presence && p.presence.n, h: p.presence && p.presence.h && { ep: p.presence.h.ep, pl: p.presence.h.pl } })), lastSnapAge: lastSnapAt ? +(now() - lastSnapAt).toFixed(2) : null, stats: { ...stats }, budget: room && room._stats ? { ...room._stats } : null, transport: net.transport, dmgTot: { ...dmgTot } };
  }
}
