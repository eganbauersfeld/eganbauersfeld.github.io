// Game modes (owned by the Modes and levels agent). Each mode file registers itself with TM.registerMode({...}).
// init(TM) is called by the core after the room is built. Built-in modes 'ants' and 'roam' live in core.js;
// this file adds menu info to them, the shared launcher (TM.launch) and co-op scaling for ant waves.
import lava from './lava.js';
import race from './race.js';
import hunt from './hunt.js';
import queen from './queen.js';
import hill from './hill.js';
import tag from './tag.js';
import brawl from './brawl.js';
import beer from './beer.js';
import hide from './hide.js';
import heist from './heist.js';
import sniper from './sniper.js';
import campaign from './campaign.js';
import { players, inMatch } from './lib.js';
import { makeArena } from './ai.js';

export const ROOMS = ['apartment', 'room1'];   // rooms the menu offers (template stays hidden)

export async function init(TM) {
  // built-ins: menu info
  Object.assign(TM.modes.ants, {
    icon: '🐜', badges: ['solo', 'coop'], minPlayers: 1, maxPlayers: 4,
    blurb: 'Ants pour in from doors, windows, vents and the ceiling to steal the snacks and drain your dock. Hold off the waves and upgrade between them.',
    options: [
      { key: 'waves', label: 'Waves', choices: [['Endless', 0], ['5 waves', 5], ['8 waves', 8]], def: 0 },
      { key: 'diff', label: 'Difficulty', choices: [['Easy', 0.8], ['Normal', 1], ['Hard', 1.3]], def: 1 },
      { key: 'boss', label: 'Boss wave', choices: [['Off', false], ['On', true]], def: false },
    ],
  });
  Object.assign(TM.modes.roam, { icon: '🧭', badges: ['solo', 'coop'], blurb: 'No ants, no timer. Explore, climb, zipline and throw stuff around.', maxPlayers: 4 });
  for (const m of [lava, race, hunt, queen, hill, tag, brawl, beer, hide, heist, sniper]) { try { m(TM); } catch (e) { console.error('mode failed to load', e); } }

  // PvP bots (modes/ai.js): every PvP mode gets "Bots" + "Bot skill" in the solo menu. With bots on, the arena starts
  // before the mode so the mode sees them as players and runs its normal PvP rules; Off keeps the old solo variant.
  try {
    TM.arena = makeArena(TM);
    for (const id of ['brawl', 'hill', 'tag', 'beer', 'hide', 'sniper']) {
      const m = TM.modes[id]; if (!m) continue;
      m.options = [...(m.options || []),
        { key: 'bots', label: 'Bots', choices: [['Off', 0], ['1', 1], ['2', 2], ['3', 3]], def: 3 },
        { key: 'skill', label: 'Bot skill', choices: [['Easy', 'easy'], ['Normal', 'normal'], ['Hard', 'hard']], def: 'normal' }];
      const s0 = m.start, st0 = m.stop;
      m.start = function (opts = {}) { try { TM.arena.begin(m, opts); } catch (e) { console.error('bots', e); TM.arena.end(); } return s0.call(this, opts); };
      m.stop = function () { try { return st0.call(this); } finally { TM.arena.end(); } };
    }
  } catch (e) { console.error('bots failed to load', e); }

  // co-op: ant waves get bigger with more robots (count scales with players) unless the caller set count
  const start0 = TM.start;
  TM.start = (id, opts = {}) => {
    TM.modeResult = null;
    if (id === 'ants' && inMatch(TM) && opts.count == null) { const n = players(TM).length; opts = { ...opts, count: 1 + 0.5 * (n - 1) }; }
    if (opts && opts.waves === 0) { opts = { ...opts }; delete opts.waves; }
    return start0(id, opts);
  };
  // start a mode in a room. A different room means a reload: the choice waits in sessionStorage and the menu
  // shows a "ready" card when the new room has loaded (so the click that starts it can lock the mouse).
  TM.launch = (room, mode, opts = {}) => {
    room = room || TM.PACK;
    if (room !== TM.PACK) {
      try { sessionStorage.setItem('tinyme-pending', JSON.stringify({ room, mode, opts, deferred: true })); } catch {}
      location.hash = room; location.reload(); return;
    }
    TM.start(mode, opts);
  };
  campaign(TM);
}
