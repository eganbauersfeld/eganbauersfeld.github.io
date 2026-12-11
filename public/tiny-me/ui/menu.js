// Main menu (owned by the Modes and levels agent). init(TM) builds the menu inside #start, adds "Main menu" to the
// pause card, and "Main menu" / "Next level" to the game-over card.
const CSS = `
#tl[hidden],#tr[hidden],#hp[hidden],#bar[hidden]{display:none}
#start .tm-menu{width:min(940px,100%);background:var(--card);border:1px solid rgba(208,121,58,.45);border-radius:20px;padding:20px 22px 18px;text-align:left;display:grid;gap:14px;max-height:calc(100vh - 32px);grid-template-rows:auto auto 1fr}
.tm-head{display:flex;align-items:center;gap:14px;flex-wrap:wrap}
.tm-head h1{font-size:40px;margin:0}
.tm-head .tm-sub{color:var(--muted);font-size:14px;flex:1;min-width:200px}
.tm-chip{font:700 12px Nunito,sans-serif;border-radius:999px;padding:3px 10px;background:rgba(90,163,168,.18);color:#bfe6e8;border:1px solid rgba(90,163,168,.45);white-space:nowrap}
.tm-chip.star{background:rgba(255,210,74,.14);border-color:rgba(255,210,74,.5);color:#ffe08a}
.tm-tabs{display:flex;gap:6px;flex-wrap:wrap;border-bottom:1px solid rgba(255,255,255,.1);padding-bottom:10px}
.tm-tabs button{min-height:36px;font-size:15px;padding:0 14px;background:transparent;color:var(--muted);border:1px solid transparent}
.tm-tabs button[aria-selected=true]{background:rgba(208,121,58,.16);color:var(--ink);border-color:rgba(208,121,58,.6)}
.tm-panel{overflow:auto;min-height:0;padding-right:4px}
.tm-panel h3{font:600 20px Fredoka,sans-serif;margin:4px 0 8px}
.tm-hero{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:14px}
.tm-hero .big{min-height:54px;font-size:18px;display:flex;flex-direction:column;align-items:flex-start;justify-content:center;line-height:1.15;padding:6px 20px}
.tm-hero .big small{font:600 12px Nunito,sans-serif;opacity:.75}
.tm-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:10px}
.tm-lv{position:relative;text-align:left;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.12);border-radius:14px;padding:10px 12px;color:var(--ink);font:14px/1.35 Nunito,sans-serif;min-height:112px;display:flex;flex-direction:column;gap:3px}
.tm-lv:hover{border-color:var(--wood)}
.tm-lv .n{font:600 13px Fredoka,sans-serif;color:#1b120b;background:var(--wood);border-radius:8px;padding:0 7px;align-self:flex-start}
.tm-lv .ic{position:absolute;right:10px;top:8px;font-size:22px}
.tm-lv b{font:600 17px Fredoka,sans-serif}
.tm-lv .rm{font-size:12px;color:var(--muted)}
.tm-lv .st{color:#ffd24a;letter-spacing:2px;margin-top:auto}
.tm-lv.next{border-color:var(--teal);box-shadow:0 0 0 2px rgba(90,163,168,.35) inset}
.tm-lv.locked{opacity:.45;cursor:not-allowed}
.tm-lv.locked .st::before{content:"🔒 ";letter-spacing:0}
.tm-mode{background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.12);border-radius:14px;padding:12px 14px;display:flex;flex-direction:column;gap:8px}
.tm-mode .top{display:flex;align-items:center;gap:8px}
.tm-mode .top .ic{font-size:24px}
.tm-mode .top b{font:600 19px Fredoka,sans-serif;flex:1}
.tm-badge{font:800 10px Nunito,sans-serif;letter-spacing:.04em;text-transform:uppercase;border-radius:6px;padding:1px 6px}
.tm-badge.solo{background:#5aa3a8;color:#0f1d1e}.tm-badge.coop{background:#7bd36a;color:#13240f}.tm-badge.pvp{background:#e0533b;color:#fff}
.tm-mode p{margin:0;color:var(--muted);font-size:14px}
.tm-seg{display:flex;gap:4px;flex-wrap:wrap;align-items:center;font-size:12px;color:var(--muted)}
.tm-seg span{min-width:72px}
.tm-seg button{min-height:28px;font:600 13px Nunito,sans-serif;padding:0 9px;border-radius:8px;background:rgba(255,255,255,.07);color:var(--ink);border:1px solid rgba(255,255,255,.16)}
.tm-seg button[aria-pressed=true]{background:var(--teal);color:#0f1d1e;border-color:var(--teal)}
.tm-mode .go{align-self:flex-end;min-height:38px;font-size:15px}
.tm-rooms{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px}
.tm-room{border-radius:16px;padding:16px;border:1px solid rgba(255,255,255,.14);background:linear-gradient(160deg,rgba(208,121,58,.18),rgba(90,163,168,.10));display:flex;flex-direction:column;gap:8px;min-height:170px}
.tm-room.cur{border-color:var(--teal)}
.tm-room .ic{font-size:34px}
.tm-room b{font:600 21px Fredoka,sans-serif}
.tm-room p{margin:0;color:var(--muted);font-size:14px;flex:1}
.tm-set{display:grid;grid-template-columns:minmax(130px,auto) 1fr;gap:12px 16px;align-items:center;max-width:620px}
.tm-set label{font-weight:700}
.tm-set input[type=range]{width:100%;accent-color:var(--wood)}
.tm-set input[type=text]{font:inherit;color:inherit;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.2);border-radius:10px;padding:6px 10px;max-width:240px}
.tm-sw{display:flex;gap:8px;flex-wrap:wrap}
.tm-sw button{width:34px;height:34px;min-height:0;padding:0;border-radius:50%;border:3px solid transparent}
.tm-sw button[aria-pressed=true]{border-color:#fff}
.tm-how{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:14px}
.tm-how .keys{margin:0;max-width:none}
.tm-ml{display:grid;gap:6px;font-size:14px;color:var(--muted)}
.tm-ml div{display:grid;grid-template-columns:28px 1fr;gap:6px}
.tm-ml b{color:var(--ink)}
.tm-ready{display:grid;justify-items:center;gap:10px;text-align:center;padding:18px 0}
.tm-ready .ic{font-size:54px;line-height:1}
.tm-xp{display:flex;align-items:center;gap:8px;font:700 12px Nunito,sans-serif;color:#ffe08a;white-space:nowrap}
.tm-xp .b{width:110px;height:8px;border-radius:8px;background:rgba(255,255,255,.12);overflow:hidden}.tm-xp .b i{display:block;height:100%;background:linear-gradient(90deg,#f0c04a,#ffe08a)}
.tm-xp small{color:var(--muted);font-weight:600}
.tm-ml .ri{font-size:20px;color:var(--rc,var(--ink));display:grid;place-items:center}
.tm-ml .lk{opacity:.55}
.tm-net-missing{border:1px dashed rgba(255,255,255,.25);border-radius:14px;padding:18px;color:var(--muted)}
@media (max-width:600px){.tm-head h1{font-size:32px}#start .tm-menu{padding:14px}}
`;
const ROOM_INFO = {
  apartment: { ic: '🛋️', name: 'Apartment', text: "Egan's apartment living room: cream couch, swivel chairs, the bar, the bookshelf, glass table and the fireplace. The main stage." },
  room1: { ic: '🏠', name: 'Home lab', text: 'The home living + dining room where Tiny-Me started: hanging plant, ceiling fan, long ziplines and a sleeping cat.' },
};
const COLORS = ['#e8834a', '#5aa3a8', '#7bd36a', '#ffd24a', '#b05a90', '#e0533b', '#6a8cff', '#f4f1ea'];

export async function init(TM) {
  const $ = s => document.querySelector(s), el = (tag, props = {}, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(props)) { if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v === true ? '' : v); } e.append(...kids.flat().filter(k => k != null)); return e; };
  const st = document.createElement('style'); st.textContent = CSS; document.head.append(st);
  const start = $('#start'); if (!start) return;
  const ROOMS = ['apartment', 'room1'], have = id => TM.PACKS.some(p => p.id === id) || id === TM.PACK;
  const roomName = id => (ROOM_INFO[id] || {}).name || id;
  const C = TM.campaign;
  let tab = 'play';
  const modeRoom = {}, modeOpts = {};

  // ---------- shell ----------
  const root = el('div', { class: 'tm-menu', role: 'dialog', 'aria-label': 'Tiny-Me main menu' });
  const tabsEl = el('div', { class: 'tm-tabs', role: 'tablist' }), panel = el('div', { class: 'tm-panel', role: 'tabpanel' });
  const TABS = [['play', 'Play'], ['modes', 'Modes'], ['rooms', 'Rooms'], ['multi', 'Multiplayer'], ['settings', 'Settings'], ['how', 'How to play']];
  const head = () => {
    const h = el('div', { class: 'tm-head' }, el('h1', {}, 'Tiny', el('span', { text: '-' }), 'Me'),
      el('div', { class: 'tm-sub', text: "You're a 15 cm wooden figure. Your home, your stuff, and a LOT of ants." }),
      xpChip(),
      el('span', { class: 'tm-chip', text: '📍 ' + roomName(TM.PACK) }),
      C ? el('span', { class: 'tm-chip star', text: `★ ${C.totalStars()} / ${C.levels.length * 3}` }) : null);
    return h;
  };
  // player level + XP bar (characters unlock as you level up)
  function xpChip() {
    if (!TM.xp) return null; const I = TM.xp.info(), next = TM.WEAPONS.find(w => w.unlock > I.level);
    const fill = el('i'); fill.style.width = (I.frac * 100).toFixed(1) + '%';
    return el('div', { class: 'tm-xp', title: next ? `Next character: ${next.piece} at level ${next.unlock}` : 'Every character unlocked' },
      el('span', { text: `Level ${I.level}` }), el('div', { class: 'b' }, fill), el('small', { text: `${I.into}/${I.need} XP` }));
  }
  function render() {
    root.textContent = '';
    tabsEl.textContent = '';
    for (const [id, label] of TABS) tabsEl.append(el('button', { role: 'tab', 'aria-selected': String(id === tab), class: 'alt', onclick: () => { tab = id; render(); } , text: label }));
    panel.textContent = '';
    ({ play, modes, rooms, multi, settings, how })[tab]();
    root.append(head(), tabsEl, panel);
  }
  start.textContent = ''; start.append(root);

  // ---------- Play: campaign ----------
  function play() {
    if (C) {
      const ni = C.nextIndex(), L = C.levels[ni];
      panel.append(el('div', { class: 'tm-hero' },
        el('button', { class: 'big', onclick: () => tryLevel(ni) }, `▶ ${C.totalStars() ? 'Continue' : 'Start'} campaign`, el('small', { text: `Level ${ni + 1}: ${L.name} · ${roomName(L.room)}` })),
        el('button', { class: 'big alt', onclick: () => TM.launch(TM.PACK, 'ants', {}) }, '🐜 Endless ants', el('small', { text: 'Waves until they win' })),
        el('button', { class: 'big alt', onclick: () => TM.launch(TM.PACK, 'roam', {}) }, '🧭 Free roam', el('small', { text: 'Explore this room' }))));
      panel.append(el('h3', { text: 'Campaign levels' }));
      const g = el('div', { class: 'tm-grid' });
      C.levels.forEach((L, i) => {
        const ok = C.unlocked(i), s = C.stars(L.id), m = TM.modes[L.mode] || {};
        g.append(el('button', { class: 'tm-lv' + (ok ? '' : ' locked') + (i === ni ? ' next' : ''), 'aria-disabled': String(!ok), title: L.blurb, onclick: () => ok ? tryLevel(i) : TM.toast('Finish the level before it to unlock this one', 1600) },
          el('span', { class: 'n', text: String(i + 1) }), el('span', { class: 'ic', text: m.icon || '★' }),
          el('b', { text: L.name }), el('span', { class: 'rm', text: `${m.name || L.mode} · ${roomName(L.room)}` }),
          el('span', { class: 'st', text: '★'.repeat(s) + '☆'.repeat(3 - s) })));
      });
      panel.append(g);
    }
  }
  function tryLevel(i) { const L = C.levels[i]; if (!have(L.room)) return TM.toast(`${roomName(L.room)} isn't built yet`, 1800); C.play(i); }

  // ---------- Modes ----------
  function modes() {
    const g = el('div', { class: 'tm-grid', style: 'grid-template-columns:repeat(auto-fill,minmax(270px,1fr))' });
    const order = ['ants', 'lava', 'queen', 'hunt', 'race', 'hill', 'tag', 'brawl', 'beer', 'hide', 'heist', 'sniper', 'roam'];
    const list = [...order.map(id => TM.modes[id]).filter(Boolean), ...Object.values(TM.modes).filter(m => !order.includes(m.id))];
    for (const m of list) {
      const o = modeOpts[m.id] ||= Object.fromEntries((m.options || []).map(x => [x.key, x.def]));
      const card = el('div', { class: 'tm-mode' },
        el('div', { class: 'top' }, el('span', { class: 'ic', text: m.icon || '🎮' }), el('b', { text: m.name }),
          ...(m.badges || [m.kind === 'pvp' ? 'pvp' : 'solo']).map(b => el('span', { class: 'tm-badge ' + b, text: b === 'coop' ? 'Co-op' : b === 'pvp' ? 'PvP' : 'Solo' }))),
        el('p', { text: m.blurb || '' }));
      for (const opt of m.options || []) {
        const seg = el('div', { class: 'tm-seg' }, el('span', { text: opt.label }));
        for (const [label, v] of opt.choices) seg.append(el('button', { 'aria-pressed': String(o[opt.key] === v), text: label, onclick: () => { o[opt.key] = v; render(); } }));
        card.append(seg);
      }
      const seg = el('div', { class: 'tm-seg' }, el('span', { text: 'Room' }));
      modeRoom[m.id] ||= TM.PACK;
      for (const r of ROOMS) seg.append(el('button', { 'aria-pressed': String(modeRoom[m.id] === r), disabled: !have(r), text: roomName(r), onclick: () => { modeRoom[m.id] = r; render(); } }));
      card.append(seg, el('button', { class: 'go', text: 'Play solo ▶', onclick: () => TM.launch(modeRoom[m.id], m.id, { ...o }) }));
      g.append(card);
    }
    panel.append(el('p', { class: 'sub', style: 'margin:0 0 10px', text: 'Every mode plays solo. Co-op and PvP need friends: open the Multiplayer tab, make a match, and pick the mode there.' }), g);
  }

  // ---------- Rooms ----------
  function rooms() {
    const g = el('div', { class: 'tm-rooms' });
    for (const r of ROOMS) {
      const I = ROOM_INFO[r], cur = r === TM.PACK, ok = have(r);
      g.append(el('div', { class: 'tm-room' + (cur ? ' cur' : '') }, el('span', { class: 'ic', text: I.ic }), el('b', { text: I.name }), el('p', { text: I.text }),
        el('button', { class: cur ? 'alt' : '', disabled: cur || !ok, text: cur ? 'You are here' : ok ? 'Go to this room' : 'Still being built', onclick: () => { location.hash = r; location.reload(); } })));
    }
    panel.append(g);
  }

  // ---------- Multiplayer (panel from net.js) ----------
  function multi() {
    let p = null; try { p = TM.net && TM.net.panel && TM.net.panel(); } catch (e) { console.error('net panel', e); }
    if (p) panel.append(p);
    else panel.append(el('div', { class: 'tm-net-missing' }, el('h3', { text: "Multiplayer isn't available here" }),
      el('p', { style: 'margin:0', text: 'Multiplayer could not start on this page. One player hosts a match and up to 3 friends join with its 4-letter code. Co-op: ants, lava, bolt hunt, the queen. PvP: king of the couch, tag, pea brawl, ring run.' })));
  }

  // ---------- Settings ----------
  function settings() {
    const S = TM.settings, save = () => TM.saveSettings();
    const g = el('div', { class: 'tm-set' });
    const seg = (key, choices) => { const d = el('div', { class: 'tm-seg' }); for (const [l, v] of choices) d.append(el('button', { 'aria-pressed': String((key === 'quality' ? TM.quality : S[key]) === v), text: l, onclick: () => { S[key] = v; if (key === 'quality' && TM.applyQuality) TM.applyQuality(v); save(); render(); } })); return d; };
    const range = (key, min, max, step, fmt) => { const out = el('span', { text: fmt(S[key]) }); const r = el('input', { type: 'range', min, max, step, value: S[key], 'aria-label': key, oninput: e => { S[key] = +e.target.value; out.textContent = fmt(S[key]); save(); } }); return el('div', { style: 'display:flex;gap:10px;align-items:center' }, r, out); };
    const sw = el('div', { class: 'tm-sw' });
    for (const c of COLORS) sw.append(el('button', { 'aria-label': 'Scarf color ' + c, 'aria-pressed': String(S.color === c), style: `background:${c}`, onclick: () => { S.color = c; save(); render(); } }));
    g.append(
      el('label', { text: 'Graphics' }), seg('quality', [['High', 'high'], ['Low (cooler laptop)', 'low']]),
      el('label', { text: 'Mouse sensitivity' }), range('sens', 0.3, 2.5, 0.05, v => v.toFixed(2) + '×'),
      el('label', { text: 'Invert look up/down' }), seg('invertY', [['Off', false], ['On', true]]),
      el('label', { text: 'Field of view' }), range('fov', 55, 100, 1, v => v + '°'),
      el('label', { text: 'Scarf color' }), sw,
      el('label', { for: 'tmName', text: 'Player name' }), el('input', { id: 'tmName', type: 'text', maxlength: 14, placeholder: 'Shown to friends', value: S.name || '', oninput: e => { S.name = e.target.value.replace(/[^\w .'-]/g, '').slice(0, 14); save(); } }));
    panel.append(g);
  }

  // ---------- How to play ----------
  function how() {
    const k = (...a) => a.map(x => el('kbd', { text: x }));
    const keys = el('div', { class: 'keys' },
      el('span', {}, k('W A S D')), el('span', { text: "move · Shift sprints (some characters have a Shift ability)" }),
      el('span', {}, k('Space')), el('span', { text: 'jump · again in the air to double jump' }),
      el('span', {}, k('Click')), el('span', { text: 'shoot or swing (hold: AR, draw the bow) · throw what you hold' }),
      el('span', {}, k('Right click')), el('span', { text: 'aim: red dot, iron sights, a real scope (Sniper) · Melee guards' }),
      el('span', {}, k('F')), el('span', { text: 'switch to the toothpick sword and back (every character); click swings it' }),
      el('span', {}, k('E')), el('span', { text: 'grab, throw, open doors, ride ziplines, climb' }),
      el('span', {}, k('Q')), el('span', { text: "your character's ability · R reloads" }),
      el('span', {}, k('1'), k('-'), k('7')), el('span', { text: 'Assault · Scout · Medic · Engineer · Sniper · Heavy · Melee (free roam, between waves)' }),
      el('span', {}, k('V')), el('span', { text: 'first / third person · T respawn · P or Esc pause' }));
    const icon = i => { const s = el('span', { class: 'ri ' + TM.WEAPONS[i].kit }); s.innerHTML = TM.roleIcon ? TM.roleIcon(i) : ''; return s; };
    const lv = TM.xp ? TM.xp.info().level : 99;
    const pieces = el('div', { class: 'tm-ml' }, el('h3', { text: 'The characters' }),
      ...TM.WEAPONS.map((w, i) => el('div', { class: lv >= w.unlock ? '' : 'lk' }, icon(i), el('span', {}, el('b', { text: `${w.piece}: ` }),
        `${w.long}. ${w.blurb}` + (lv >= w.unlock ? '' : ` (unlocks at level ${w.unlock})`)))));
    const touch = el('div', { class: 'tm-ml' }, el('h3', { text: 'On a phone or tablet' }),
      el('div', {}, el('span', { text: '👈' }), el('span', { text: 'Left half of the screen: drag to move' })),
      el('div', {}, el('span', { text: '👉' }), el('span', { text: 'Right half: drag to look around' })),
      el('div', {}, el('span', { text: '🔘' }), el('span', { text: 'Jump, Fire, Grab, Q and Shift buttons bottom right' })),
      el('div', {}, el('span', { text: '⌨️' }), el('span', { text: 'iPad with a mouse or trackpad and keyboard: use the keyboard controls above' })));
    const ml = el('div', { class: 'tm-ml' }, el('h3', { text: 'The modes' }));
    for (const m of Object.values(TM.modes)) ml.append(el('div', {}, el('span', { text: m.icon || '🎮' }), el('span', {}, el('b', { text: m.name + ': ' }), m.blurb || '')));
    panel.append(el('div', { class: 'tm-how' }, el('div', {}, el('h3', { text: 'Controls' }), keys, touch), el('div', {}, pieces, ml)));
  }

  // ---------- ready card after a room switch ----------
  function ready(p) {
    const m = TM.modes[p.mode] || {}, lvi = p.opts && p.opts.campaign ? C.levels.findIndex(L => L.id === p.opts.campaign) : -1, L = C && C.levels[lvi];
    root.textContent = '';
    root.append(head(), el('div', { class: 'tm-ready' }, el('span', { class: 'ic', text: m.icon || '▶' }),
      el('h2', { text: L ? `Level ${lvi + 1}: ${L.name}` : m.name || p.mode }),
      el('p', { class: 'sub', style: 'max-width:460px', text: L ? L.blurb : m.blurb || '' }),
      el('div', { class: 'row' }, el('button', { text: 'Play ▶', onclick: () => TM.start(p.mode, p.opts || {}) }), el('button', { class: 'alt', text: 'Main menu', onclick: () => render() }))));
    start.hidden = false;
  }
  TM.on('pending', p => { if (p && p.deferred) ready(p); });
  TM.on('menu', () => { tab = tab || 'play'; render(); });
  TM.menuTab = id => { tab = id; render(); };   // net.js opens the Multiplayer tab for ?join=CODE invite links

  // ---------- pause + game over cards ----------
  const pauseCard = $('#pause .card');
  if (pauseCard && !$('#tmPauseMenu')) pauseCard.append(el('div', { class: 'row', style: 'margin-top:10px' }, el('button', { id: 'tmPauseMenu', class: 'alt', text: 'Main menu', onclick: () => TM.showMenu() })));
  const overRow = $('#over .row');
  let nextBtn = null;
  if (overRow) {
    nextBtn = el('button', { id: 'tmNext', text: 'Next level ▶', hidden: true, onclick: () => { const i = C.current(); if (i >= 0 && i + 1 < C.levels.length) tryLevel(i + 1); } });
    overRow.prepend(nextBtn);
    overRow.append(el('button', { id: 'tmOverMenu', class: 'alt', text: 'Main menu', onclick: () => TM.showMenu() }));
  }
  const showNext = win => { if (!nextBtn) return; const i = C ? C.current() : -1; nextBtn.hidden = !(win && i >= 0 && i + 1 < C.levels.length); const again = $('#again'); if (again) again.textContent = win && i >= 0 ? 'Play again' : 'Try again'; };
  TM.on('finishedWin', () => showNext(true));
  TM.on('finishedLose', () => showNext(false));
  TM.on('lose', () => showNext(false));
  TM.on('start', () => { if (nextBtn) nextBtn.hidden = true; });
  render();
}
