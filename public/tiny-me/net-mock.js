// Mock of the claude.ai artifact `room` capability for local tests (Multiplayer agent).
// Loaded by net.js only when the page URL has ?mock. Every tab of the same origin in one browser
// (or one Playwright context) shares the room over BroadcastChannel, with the same API surface:
// emit / on / presence / peers / onPeers / join / connected / onConnection (+ leave on named rooms).
// Options in the URL: mockLag=<ms> one-way delay, mockDrop=<0..1> chance an emit is lost.
// It also enforces the real limits (4 KiB per emit and per presence object) and warns once
// when this page sends more than ~40 messages a second, so tests catch budget problems.
const Q = new URLSearchParams(location.search);
const LAG = Math.max(0, +Q.get('mockLag') || 0), DROP = Math.min(0.9, Math.max(0, +Q.get('mockDrop') || 0));
const PEER = Array.from(crypto.getRandomValues(new Uint8Array(8)), b => 'abcdefghjkmnpqrstvwxyz23456789'[b % 30]).join('') + Array.from(crypto.getRandomValues(new Uint8Array(8)), b => 'abcdefghjkmnpqrstvwxyz23456789'[b % 30]).join('');
const bytes = v => new TextEncoder().encode(JSON.stringify(v)).length;
const err = (code, message) => Object.assign(new Error(message), { code });
const later = fn => LAG ? setTimeout(fn, LAG) : queueMicrotask(fn);
// send budget, shared by every room of this page like the real one
const budget = { t: 0, n: 0, warned: false, total: 0 };
function spend() {
  const now = performance.now(); if (now - budget.t > 1000) { budget.t = now; budget.n = 0; }
  budget.n++; budget.total++;
  if (budget.n > 40 && !budget.warned) { budget.warned = true; console.warn('[mock room] over 40 messages/s on this page'); }
  return budget.n <= 80;   // past the burst, drop like the real runtime
}
const rooms = new Map();
function makeRoom(name) {
  const ch = new BroadcastChannel('tm-mock-room:' + name);
  const handlers = new Map(), peerFns = new Set(), connFns = new Set();
  const others = new Map();   // peer -> { presence, updatedAt, seen }
  let mine = {}, mineAt = Date.now(), snapshot = Object.freeze([]), pending = { joined: new Map(), left: new Map(), updated: new Map() }, flushT = 0, presT = 0, left = false;
  const sender = (peer) => ({ peer, by: null, isMe: peer === PEER, sameTab: peer === PEER, kind: 'viewer', guest: false });
  const peerObj = (peer, presence, updatedAt) => Object.freeze({ ...sender(peer), presence: Object.freeze({ ...presence }), updatedAt });
  let meObj = peerObj(PEER, mine, mineAt);
  const cache = new Map();
  function rebuild() {
    const list = [meObj];
    for (const [p, o] of others) { let c = cache.get(p); if (!c || c.src !== o) { c = { src: o, obj: peerObj(p, o.presence, o.updatedAt) }; cache.set(p, c); } list.push(c.obj); }
    snapshot = Object.freeze(list);
  }
  function schedule(kind, peer) {
    if (kind === 'left') { if (pending.joined.has(peer)) pending.joined.delete(peer); else pending.left.set(peer, true); pending.updated.delete(peer); }
    else if (kind === 'joined') pending.joined.set(peer, true);
    else if (!pending.joined.has(peer)) pending.updated.set(peer, true);
    if (!flushT) flushT = setTimeout(flush, 16);
  }
  const lastLeft = new Map();
  function flush() {
    flushT = 0; rebuild();
    const by = p => snapshot.find(x => x.peer === p);
    const ch_ = { peers: snapshot, joined: Object.freeze([...pending.joined.keys()].map(by).filter(Boolean)),
      left: Object.freeze([...pending.left.keys()].map(p => lastLeft.get(p)).filter(Boolean)), updated: Object.freeze([...pending.updated.keys()].map(by).filter(Boolean)) };
    pending = { joined: new Map(), left: new Map(), updated: new Map() };
    for (const f of peerFns) { try { f(ch_); } catch (e) { console.error(e); } }
  }
  const post = m => { if (left) return; if (LAG) setTimeout(() => { try { ch.postMessage(m); } catch {} }, LAG); else ch.postMessage(m); };
  ch.onmessage = ev => {
    const m = ev.data; if (!m || m.peer === PEER || left) return;
    if (m.type === 'emit') {
      const fs = handlers.get(m.topic); if (!fs) return;
      const msg = Object.freeze({ ...sender(m.peer), topic: m.topic, data: m.data });
      for (const f of fs) { try { f(msg); } catch (e) { console.error(e); } }
    } else if (m.type === 'pres' || m.type === 'beat') {
      const o = others.get(m.peer), now = Date.now();
      if (!o) { others.set(m.peer, { presence: m.presence || {}, updatedAt: now, seen: now }); schedule('joined', m.peer); post({ type: 'pres', peer: PEER, presence: mine }); }
      else if (m.type === 'pres') { others.set(m.peer, { presence: m.presence || {}, updatedAt: now, seen: now }); schedule('updated', m.peer); }
      else o.seen = now;
    } else if (m.type === 'hello') post({ type: 'pres', peer: PEER, presence: mine });
    else if (m.type === 'bye') dropPeer(m.peer);
  };
  function dropPeer(p) { const o = others.get(p); if (!o) return; lastLeft.set(p, peerObj(p, o.presence, o.updatedAt)); others.delete(p); cache.delete(p); schedule('left', p); }
  const beat = setInterval(() => {
    post({ type: 'beat', peer: PEER });
    const now = Date.now(); for (const [p, o] of others) if (now - o.seen > 10000) dropPeer(p);
  }, 1000);
  post({ type: 'hello', peer: PEER }); post({ type: 'pres', peer: PEER, presence: mine });
  addEventListener('pagehide', () => post({ type: 'bye', peer: PEER }));
  const api = {
    name,
    emit(topic, data) {
      if (left) return Promise.reject(err('invalid_argument', 'room left'));
      if (!/^[a-z][a-z0-9_.-]{0,47}$/.test(topic)) return Promise.reject(err('invalid_argument', 'bad topic'));
      const n = bytes(data ?? null); if (n > 4096) return Promise.reject(err('invalid_argument', `data is ${n} bytes, limit 4096`));
      if (!spend()) return Promise.resolve();
      later(() => { const fs = handlers.get(topic); if (fs) { const msg = Object.freeze({ ...sender(PEER), topic, data }); for (const f of fs) { try { f(msg); } catch (e) { console.error(e); } } } });
      if (Math.random() >= DROP) ch.postMessage({ type: 'emit', peer: PEER, topic, data });
      return Promise.resolve();
    },
    on(topic, fn) {
      if (typeof fn !== 'function') throw new TypeError('handler');
      if (!handlers.has(topic)) handlers.set(topic, new Set());
      const w = m => fn(m); handlers.get(topic).add(w); return () => handlers.get(topic)?.delete(w);
    },
    presence(patch) {
      if (left) return Promise.reject(err('invalid_argument', 'room left'));
      const next = { ...mine }; for (const [k, v] of Object.entries(patch || {})) { if (v === null) delete next[k]; else next[k] = v; }
      const n = bytes(next); if (n > 4096) return Promise.reject(err('invalid_argument', `presence is ${n} bytes, limit 4096`));
      mine = next; mineAt = Date.now(); meObj = peerObj(PEER, mine, mineAt); schedule('updated', PEER);
      if (!presT) presT = setTimeout(() => { presT = 0; spend(); post({ type: 'pres', peer: PEER, presence: mine }); }, 33);
      return Promise.resolve();
    },
    peers() { return snapshot; },
    onPeers(fn) {
      peerFns.add(fn);
      queueMicrotask(() => { rebuild(); try { fn({ peers: snapshot, joined: snapshot, left: Object.freeze([]), updated: Object.freeze([]) }); } catch (e) { console.error(e); } });
      return () => peerFns.delete(fn);
    },
    connected() { return !left; },
    onConnection(fn) { connFns.add(fn); queueMicrotask(() => fn(!left)); return () => connFns.delete(fn); },
    async leave() { if (left) return; post({ type: 'bye', peer: PEER }); left = true; clearInterval(beat); handlers.clear(); peerFns.clear(); setTimeout(() => ch.close(), 50); rooms.delete(name); },
    _stats: budget,
  };
  rebuild();
  return api;
}
export function createMockRoom() {
  const lobby = makeRoom('lobby');
  return Object.freeze({
    ...lobby, leave: undefined,
    async join(name) {
      if (!/^[a-z0-9][a-z0-9_.-]{0,47}$/.test(name)) throw err('invalid_argument', 'bad room name');
      if (!rooms.has(name)) rooms.set(name, makeRoom(name));
      await new Promise(r => setTimeout(r, 30 + LAG));
      return rooms.get(name);
    },
    _peer: PEER, _stats: budget,
  });
}
