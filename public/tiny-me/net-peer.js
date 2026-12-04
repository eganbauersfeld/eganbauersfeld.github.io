// PeerJS transport for multiplayer off claude.ai (Multiplayer agent). Same API surface as the artifact `room`
// (and net-mock.js): emit / on / presence / peers / onPeers / connected / onConnection / join(name, {host}) / leave.
// The lobby room is local only (just you). A match room `tm-<code>` is a star around the host: the host registers
// PeerJS id `tinyme-<code>` on the public broker (0.peerjs.com), joiners connect to it, and the host relays every
// emit and presence change to the other joiners, so every page sees the same traffic the artifact room gave.
// Wire format (JSON over a reliable DataConnection):
//   joiner -> host: {y:'h', id, p} hello   {y:'e', t, d} emit   {y:'p', p} presence   {y:'b'} heartbeat
//   host -> joiner: {y:'w', id, peers:[[id, presence]]} welcome   {y:'e', f, t, d}   {y:'p', f, p}   {y:'l', f} left   {y:'b'}
// Ids in messages are logical (random per tab), not PeerJS ids. Errors from join() carry .code:
//   'taken' (host code in use, pick another), 'notfound' (no match with that code), 'net' (couldn't connect), 'broker'.
// URL options (self-hosted broker / tests): ?peerHost=&peerPort=&peerPath=&peerSecure=0|1
const PEERJS_URL = 'https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js';
const Q = new URLSearchParams(location.search);
const ABC = 'abcdefghjkmnpqrstvwxyz23456789';
const PEER = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => ABC[b % 30]).join('');
const err = (code, message) => Object.assign(new Error(message), { code });
const frz = Object.freeze;
let libP = null;
export function loadPeerJS() {
  if (window.peerjs && window.peerjs.Peer) return Promise.resolve(window.peerjs.Peer);
  return libP ||= new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = PEERJS_URL; s.async = true;
    s.onload = () => (window.peerjs && window.peerjs.Peer ? res(window.peerjs.Peer) : rej(err('broker', 'PeerJS did not load')));
    s.onerror = () => { libP = null; rej(err('broker', "Couldn't load the multiplayer library")); };
    document.head.append(s);
  });
}
function peerOpts() {
  const o = { debug: 0, config: { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }] } };
  if (Q.get('peerHost')) { o.host = Q.get('peerHost'); o.port = +Q.get('peerPort') || 443; o.path = Q.get('peerPath') || '/'; o.secure = Q.get('peerSecure') !== '0'; }
  return o;
}
const sender = peer => ({ peer, by: null, isMe: peer === PEER, sameTab: peer === PEER, kind: 'viewer', guest: false });
const peerObj = (peer, presence, updatedAt) => frz({ ...sender(peer), presence: frz({ ...(presence || {}) }), updatedAt });

// shared room core: handlers, presence table, coalesced onPeers changes
function roomCore(name) {
  const handlers = new Map(), peerFns = new Set(), connFns = new Set(), others = new Map(), lastLeft = new Map();
  let mine = {}, meObj = peerObj(PEER, mine, Date.now()), snapshot = frz([meObj]), pending = { j: new Set(), l: new Set(), u: new Set() }, flushT = 0, conn = true;
  const rebuild = () => { snapshot = frz([meObj, ...[...others].map(([p, o]) => o.obj ||= peerObj(p, o.presence, o.at))]); };
  function flush() {
    flushT = 0; rebuild();
    const by = p => snapshot.find(x => x.peer === p);
    const ch = { peers: snapshot, joined: frz([...pending.j].map(by).filter(Boolean)), left: frz([...pending.l].map(p => lastLeft.get(p)).filter(Boolean)), updated: frz([...pending.u].map(by).filter(Boolean)) };
    pending = { j: new Set(), l: new Set(), u: new Set() };
    for (const f of peerFns) { try { f(ch); } catch (e) { console.error(e); } }
  }
  const schedule = (k, p) => { if (k === 'l') { if (!pending.j.delete(p)) pending.l.add(p); pending.u.delete(p); } else if (k === 'j') pending.j.add(p); else if (!pending.j.has(p)) pending.u.add(p); if (!flushT) flushT = setTimeout(flush, 16); };
  const core = {
    name, others,
    deliver(from, topic, data) { const fs = handlers.get(topic); if (!fs) return; const m = frz({ ...sender(from), topic, data }); for (const f of fs) { try { f(m); } catch (e) { console.error(e); } } },
    setPeer(p, presence) { const had = others.has(p); others.set(p, { presence: presence && typeof presence === 'object' ? presence : {}, at: Date.now(), seen: Date.now() }); schedule(had ? 'u' : 'j', p); },
    dropPeer(p) { const o = others.get(p); if (!o) return; lastLeft.set(p, peerObj(p, o.presence, o.at)); others.delete(p); schedule('l', p); },
    setMine(patch) { const n = { ...mine }; for (const [k, v] of Object.entries(patch || {})) { if (v === null) delete n[k]; else n[k] = v; } mine = n; meObj = peerObj(PEER, mine, Date.now()); schedule('u', PEER); return mine; },
    get mine() { return mine; },
    setConn(c) { if (c === conn) return; conn = c; for (const f of connFns) { try { f(c); } catch (e) { console.error(e); } } },
    api: {
      name,
      on(topic, fn) { if (!handlers.has(topic)) handlers.set(topic, new Set()); const w = m => fn(m); handlers.get(topic).add(w); return () => handlers.get(topic)?.delete(w); },
      peers() { return snapshot; },
      onPeers(fn, onErr) { peerFns.add(fn); if (onErr) core.onErr = onErr; queueMicrotask(() => { rebuild(); try { fn({ peers: snapshot, joined: snapshot, left: frz([]), updated: frz([]) }); } catch (e) { console.error(e); } }); return () => peerFns.delete(fn); },
      connected() { return conn; },
      onConnection(fn) { connFns.add(fn); queueMicrotask(() => fn(conn)); return () => connFns.delete(fn); },
    },
    clear() { handlers.clear(); peerFns.clear(); connFns.clear(); clearTimeout(flushT); },
  };
  return core;
}

function waitOpen(peer, ms) {
  return new Promise((res, rej) => {
    const t = setTimeout(() => rej(err('net', 'Timed out reaching the match server')), ms);
    peer.once('open', id => { clearTimeout(t); res(id); });
    peer.once('error', e => { clearTimeout(t); rej(e && e.type === 'unavailable-id' ? err('taken', 'code taken') : err(e && /network|server-error|socket/.test(e.type) ? 'broker' : 'net', (e && e.message) || 'peer error')); });
  });
}

async function hostRoom(name, code) {
  const Peer = await loadPeerJS();
  const peer = new Peer('tinyme-' + code, peerOpts());
  await waitOpen(peer, 12000);
  const C = roomCore(name), conns = new Map();   // DataConnection -> { id, seen }
  let left = false, presT = 0;
  const sendAll = (m, except) => { for (const [c, i] of conns) if (i.id && c !== except && c.open) { try { c.send(m); } catch {} } };
  const drop = c => { const i = conns.get(c); conns.delete(c); try { c.close(); } catch {} if (i && i.id) { C.dropPeer(i.id); sendAll({ y: 'l', f: i.id }); } };
  peer.on('connection', c => {
    const info = { id: null, seen: Date.now() }; conns.set(c, info);
    c.on('data', m => {
      if (!m || typeof m !== 'object' || left) return; info.seen = Date.now();
      if (m.y === 'h' && !info.id && typeof m.id === 'string' && /^[a-z0-9]{8,32}$/.test(m.id) && m.id !== PEER && !C.others.has(m.id)) {
        info.id = m.id;
        c.send({ y: 'w', id: PEER, peers: [[PEER, C.mine], ...[...C.others].map(([p, o]) => [p, o.presence])] });
        C.setPeer(m.id, m.p); sendAll({ y: 'p', f: m.id, p: m.p || {} }, c);
      } else if (!info.id) return;
      else if (m.y === 'e' && typeof m.t === 'string') { C.deliver(info.id, m.t, m.d); sendAll({ y: 'e', f: info.id, t: m.t, d: m.d }, c); }
      else if (m.y === 'p') { C.setPeer(info.id, m.p); sendAll({ y: 'p', f: info.id, p: m.p || {} }, c); }
    });
    c.on('close', () => drop(c)); c.on('error', () => drop(c));
  });
  peer.on('disconnected', () => { if (!left) try { peer.reconnect(); } catch {} });   // broker link only; open matches keep running
  const beat = setInterval(() => { sendAll({ y: 'b' }); const t = Date.now(); for (const [c, i] of conns) if (t - i.seen > (i.id ? 9000 : 15000)) drop(c); }, 2000);
  const leave = async () => { if (left) return; left = true; clearInterval(beat); sendAll({ y: 'l', f: PEER }); setTimeout(() => { try { peer.destroy(); } catch {} }, 100); C.clear(); };
  addEventListener('pagehide', leave);
  return frz({ ...C.api, kind: 'peer', role: 'host',
    emit(topic, data) { if (left) return Promise.reject(err('invalid_argument', 'room left')); queueMicrotask(() => C.deliver(PEER, topic, data)); sendAll({ y: 'e', f: PEER, t: topic, d: data }); return Promise.resolve(); },
    presence(patch) { if (left) return Promise.reject(err('invalid_argument', 'room left')); C.setMine(patch); if (!presT) presT = setTimeout(() => { presT = 0; sendAll({ y: 'p', f: PEER, p: C.mine }); }, 33); return Promise.resolve(); },
    leave });
}

async function joinRoom(name, code) {
  const Peer = await loadPeerJS();
  const peer = new Peer(peerOpts());
  await waitOpen(peer, 12000).catch(e => { try { peer.destroy(); } catch {} throw e.code === 'taken' ? err('net', 'id clash') : e; });
  const C = roomCore(name);
  let left = false, presT = 0, hostId = null, seen = Date.now(), c = null;
  const send = m => { if (c && c.open) { try { c.send(m); } catch {} } };
  await new Promise((res, rej) => {
    const fail = e => { clearTimeout(t); try { peer.destroy(); } catch {} rej(e); };
    const t = setTimeout(() => fail(err('net', 'timeout')), 15000);
    peer.on('error', e => { if (!hostId) fail(e && e.type === 'peer-unavailable' ? err('notfound', 'no such match') : err('net', (e && e.message) || 'peer error')); });
    c = peer.connect('tinyme-' + code, { reliable: true, serialization: 'json' });
    c.on('open', () => send({ y: 'h', id: PEER, p: C.mine }));
    c.on('iceStateChanged', s => { if (s === 'failed' && !hostId) fail(err('net', 'ice failed')); });
    c.on('data', m => {
      if (!m || typeof m !== 'object' || left) return; seen = Date.now();
      if (m.y === 'w' && !hostId && typeof m.id === 'string') {
        hostId = m.id; clearTimeout(t);
        for (const [p, pr] of Array.isArray(m.peers) ? m.peers : []) if (typeof p === 'string' && p !== PEER) C.setPeer(p, pr);
        res();
      } else if (!hostId) return;
      else if (m.y === 'e' && typeof m.t === 'string' && typeof m.f === 'string' && m.f !== PEER) C.deliver(m.f, m.t, m.d);
      else if (m.y === 'p' && typeof m.f === 'string' && m.f !== PEER) C.setPeer(m.f, m.p);
      else if (m.y === 'l' && typeof m.f === 'string') { C.dropPeer(m.f); if (m.f === hostId) lost(); }
    });
    c.on('close', () => { if (hostId) lost(); else fail(err('net', 'closed')); });
  });
  function lost() { if (left) return; for (const p of [...C.others.keys()]) C.dropPeer(p); C.setConn(false); }
  const beat = setInterval(() => { send({ y: 'b' }); if (Date.now() - seen > 9000 && !left) { lost(); } }, 2000);
  const leave = async () => { if (left) return; left = true; clearInterval(beat); try { c.close(); } catch {} setTimeout(() => { try { peer.destroy(); } catch {} }, 100); C.clear(); };
  addEventListener('pagehide', leave);
  return frz({ ...C.api, kind: 'peer', role: 'client',
    emit(topic, data) { if (left) return Promise.reject(err('invalid_argument', 'room left')); queueMicrotask(() => C.deliver(PEER, topic, data)); send({ y: 'e', t: topic, d: data }); return Promise.resolve(); },
    presence(patch) { if (left) return Promise.reject(err('invalid_argument', 'room left')); C.setMine(patch); if (!presT) presT = setTimeout(() => { presT = 0; send({ y: 'p', p: C.mine }); }, 33); return Promise.resolve(); },
    leave });
}

export function createPeerRoom() {
  const L = roomCore('lobby');
  return frz({ ...L.api, kind: 'peer', _peer: PEER,
    emit() { return Promise.resolve(); },
    presence(patch) { L.setMine(patch); return Promise.resolve(); },
    async join(name, o = {}) {
      const m = /^tm-([a-z]{4})$/.exec(String(name)); if (!m) throw err('invalid_argument', 'bad room name');
      return o.host ? hostRoom(name, m[1]) : joinRoom(name, m[1]);
    },
  });
}
