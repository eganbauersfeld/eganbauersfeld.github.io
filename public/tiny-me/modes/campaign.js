// Campaign: 12 levels across the apartment and the home test room, mixing every solo mode,
// ending with the queen. Finishing a level unlocks the next; 1-3 stars per level (saved in localStorage).

export const LEVELS = [
  { id: 'a1', room: 'apartment', mode: 'ants', name: 'Party crashers', blurb: 'Ants smelled the snacks on the glass table. Hold them off for 3 waves.', opts: { waves: 3, diff: 0.8, targets: ['snack'] } },
  { id: 'a2', room: 'apartment', mode: 'lava', name: 'Juice spill', blurb: 'Someone knocked over the juice. The floor is lava!', opts: { diff: 'easy' } },
  { id: 'h1', room: 'room1', mode: 'race', name: 'Ring run: home lab', blurb: 'Run the rings around the living room. Beat par for 3 stars.', opts: {} },
  { id: 'a3', room: 'apartment', mode: 'hunt', name: 'Spare parts', blurb: 'Your spare bolts are all over the apartment. Find them.', opts: { diff: 'easy' } },
  { id: 'h2', room: 'room1', mode: 'ants', name: 'Dock defense', blurb: 'They\'re after your charging dock. 4 waves.', opts: { waves: 4, diff: 1, targets: ['dock', 'snack'] } },
  { id: 'a4', room: 'apartment', mode: 'tag', name: 'Golden ant', blurb: 'A golden ant is loose. Tag it 6 times before it escapes.', opts: {} },
  { id: 'a5', room: 'apartment', mode: 'lava', name: 'High tide', blurb: 'More juice, higher and faster. Only the tallest furniture is safe.', opts: { diff: 'normal' } },
  { id: 'h3', room: 'room1', mode: 'ants', name: 'Cat nap', blurb: 'Keep the ants off the sleeping cat and the cookies. 5 waves.', opts: { waves: 5, diff: 1.15, targets: ['cat', 'snack'] } },
  { id: 'a6', room: 'apartment', mode: 'race', name: 'Ring run: bar crawl', blurb: 'Rings over the couch, the coffee table and the bar.', opts: {} },
  { id: 'h4', room: 'room1', mode: 'brawl', name: 'Ant squash', blurb: 'Squash 30 ants as fast as you can.', opts: {} },
  { id: 'a7', room: 'apartment', mode: 'ants', name: 'The swarm', blurb: 'Six huge waves with brutes, ending in a boss wave.', opts: { waves: 6, diff: 1.25, count: 1.25, boss: true, targets: ['dock', 'snack'] } },
  { id: 'a8', room: 'apartment', mode: 'queen', name: 'The queen', blurb: 'The queen ant herself. Save your dock and end the invasion.', opts: { diff: 'normal' } },
];
const KEY = 'tinyme-campaign';

export default function (TM) {
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; } };
  const save = p => { try { localStorage.setItem(KEY, JSON.stringify(p)); } catch {} };
  const C = {
    levels: LEVELS,
    progress: () => { const p = load(); p.stars ||= {}; return p; },
    stars: id => C.progress().stars[id] || 0,
    unlocked: i => i === 0 || C.stars(LEVELS[i - 1].id) > 0 || !!C.progress().all,
    nextIndex: () => { const i = LEVELS.findIndex(L => !C.stars(L.id)); return i < 0 ? LEVELS.length - 1 : i; },
    totalStars: () => LEVELS.reduce((s, L) => s + C.stars(L.id), 0),
    record(id, stars) { const p = C.progress(); p.stars[id] = Math.max(p.stars[id] || 0, stars); save(p); },
    reset() { save({ stars: {} }); },
    unlockAll() { const p = C.progress(); p.all = true; save(p); },
    play(i) { const L = LEVELS[i]; if (!L) return; TM.launch(L.room, L.mode, { ...L.opts, campaign: L.id }); },
    current: () => { const id = TM.modeOpts && TM.modeOpts.campaign; return id ? LEVELS.findIndex(L => L.id === id) : -1; },
  };
  TM.campaign = C;
  // stars for the built-in ant waves (the other modes set TM.modeResult themselves)
  TM.on('finishedWin', info => {
    const id = info && info.opts && info.opts.campaign; if (!id) return;
    let stars = TM.modeResult && TM.modeResult.stars;
    if (!stars) {
      const hpOk = TM.hp.cur / TM.hp.max > 0.5, tgtOk = TM.game.stolen <= 1 && TM.game.charge > 50 && TM.game.noise < 60;
      stars = 1 + (hpOk ? 1 : 0) + (tgtOk ? 1 : 0);
      TM.modeResult = { win: true, stars };
      const s = document.getElementById('overSub'); if (s) s.textContent += '  ' + '★'.repeat(stars) + '☆'.repeat(3 - stars);
    }
    C.record(id, stars);
    TM.emit('campaignProgress', id, stars);
  });
}
