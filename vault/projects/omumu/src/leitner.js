// Leitner boxes 0-7, carried on from the exported deck rather than reinvented.
//
// CONCEPT.md: "correctly recalling a word or completing a dialogue exchange
// advances its box exactly per the existing Leitner rule (Again -> 0, Got it ->
// +1, Easy -> +2)". That rule is implemented literally here.
//
// THE INTERVALS ARE PART MEASURED, PART ASSUMED, AND THE SPLIT IS STATED.
// Only four cards in the export have ever been reviewed, and between them they
// pin the bottom of the ladder exactly:
//     box 0, seen 2026-07-24, due 2026-07-24   -> +0 days
//     box 1, seen 2026-07-22, due 2026-07-24   -> +2 days
//     box 1, seen 2026-07-24, due 2026-07-26   -> +2 days
//     box 2, seen 2026-07-22, due 2026-07-26   -> +4 days
// So 0, 2 and 4 are measured. Boxes 3 to 7 continue the doubling, which fits the
// measured three and is the ordinary Leitner shape, but no card in the export
// has ever reached box 3 so nothing confirms it. If the Ọmụmụ artifact uses a
// different tail, change this one array and the game matches it again.
export const INTERVALS = [0, 2, 4, 8, 16, 32, 64, 128];
export const MAX_BOX = 7;
export const MEASURED_TO_BOX = 2;   // above this the ladder is extrapolated

const STORE_KEY = 'omumu3d.progress.v1';

export function today(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function addDays(iso, days) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + days);
  return today(dt);
}

export class Leitner {
  constructor(corpus) {
    this.corpus = corpus;
    this.state = new Map();     // card id -> { box, reps, lapses, due, seen, met }
    this.listeners = new Set();
    this.seed();
    this.restore();
  }

  // Every card starts from whatever the export said it was. Progress made in
  // the game layers on top; words.json is never written to.
  seed() {
    for (const e of this.corpus.entries) {
      const s = e.seed;
      this.state.set(e.id, {
        box: Math.min(MAX_BOX, Math.max(0, s.box | 0)),
        reps: s.reps | 0,
        lapses: s.lapses | 0,
        due: s.due || today(),
        seen: s.seen || '',
        met: false,          // has the player actually encountered it in the village
        graded: 0,           // how many times it has been graded in this game
      });
    }
  }

  restore() {
    let raw = null;
    try { raw = localStorage.getItem(STORE_KEY); } catch (_) { return; }
    if (!raw) return;
    try {
      const saved = JSON.parse(raw);
      for (const [id, v] of Object.entries(saved.cards || {})) {
        if (!this.state.has(id)) continue;   // a card that left the deck
        this.state.set(id, { ...this.state.get(id), ...v });
      }
    } catch (e) {
      console.warn('[leitner] saved progress could not be read, starting from the export:', e.message);
    }
  }

  save() {
    const cards = {};
    for (const [id, v] of this.state) {
      // Only write cards that have actually moved. Keeps the blob small and
      // means a fresh re-export of words.json still takes effect for the rest.
      if (v.met || v.graded || v.seen !== (this.corpus.entries.find((e) => e.id === id)?.seed.seen || '')) cards[id] = v;
    }
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({ v: 1, saved: new Date().toISOString(), cards }));
    } catch (e) {
      console.warn('[leitner] could not save progress:', e.message);
    }
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(kind, payload) { for (const fn of this.listeners) fn(kind, payload); }

  get(id) { return this.state.get(id); }
  boxOf(entry) { return entry ? (this.state.get(entry.id)?.box ?? 0) : 0; }

  // First sight of a word in the village. Not a grade - CONCEPT.md's rule is
  // about recall, and hearing an NPC say something is exposure, not recall.
  // Tracked separately so the journal can show what you have met versus what you
  // have actually produced.
  meet(entry) {
    if (!entry) return;
    const s = this.state.get(entry.id);
    if (!s || s.met) return;
    s.met = true;
    this.emit('met', { entry, state: s });
    this.save();
  }

  // grade: 'again' | 'got' | 'easy'
  grade(entry, grade) {
    if (!entry) return null;
    const s = this.state.get(entry.id);
    if (!s) return null;
    const before = s.box;

    if (grade === 'again') {
      s.box = 0;
      s.lapses += 1;
    } else if (grade === 'easy') {
      s.box = Math.min(MAX_BOX, s.box + 2);
    } else {
      s.box = Math.min(MAX_BOX, s.box + 1);
    }

    s.reps += 1;
    s.graded += 1;
    s.met = true;
    s.seen = today();
    s.due = addDays(s.seen, INTERVALS[s.box]);
    this.emit('graded', { entry, grade, before, after: s.box, state: s });
    this.save();
    return { before, after: s.box, due: s.due };
  }

  isDue(entry, on = today()) {
    const s = this.state.get(entry.id);
    if (!s) return false;
    return !s.due || s.due <= on;
  }

  // Everything due, hardest first. The daily-drill mode in CONCEPT.md is the
  // consumer for this; v1 surfaces it as a count in the HUD and a filter in the
  // journal rather than as its own game mode.
  due(on = today(), filter = () => true) {
    return this.corpus.entries
      .filter((e) => filter(e) && this.isDue(e, on))
      .sort((a, b) => this.boxOf(a) - this.boxOf(b));
  }

  distribution() {
    const d = new Array(MAX_BOX + 1).fill(0);
    for (const e of this.corpus.entries) d[this.boxOf(e)] += 1;
    return d;
  }

  stats() {
    let met = 0, graded = 0, lesson = 0, unverified = 0;
    for (const e of this.corpus.entries) {
      const s = this.state.get(e.id);
      if (s.met) met += 1;
      if (s.graded) graded += 1;
      if (e.source === 'lesson') lesson += 1; else unverified += 1;
    }
    const dist = this.distribution();
    // The village grows on how much of the deck has actually moved off box 0.
    // CONCEPT.md is explicit that with 97 of 100 cards still at box 0, early
    // play will see very little of this - which is the honest reading of the
    // data, not a reason to fake progress.
    const moved = this.corpus.entries.length - dist[0];
    return {
      total: this.corpus.entries.length,
      met, graded, lesson, unverified, moved,
      dist,
      dueToday: this.due().length,
      mastery: moved / Math.max(1, this.corpus.entries.length),
    };
  }

  // Progress goes home as a words.json-shaped blob so it can be merged back into
  // the Ọmụmụ artifact. Translated-unverified cards are exported separately and
  // stay marked, so a merge cannot quietly promote one into the lesson deck.
  exportProgress() {
    const pick = (e) => {
      const s = this.state.get(e.id);
      return { id: e.id, igbo: e.igbo, box: s.box, reps: s.reps, lapses: s.lapses, due: s.due, seen: s.seen };
    };
    return {
      exported: new Date().toISOString(),
      from: 'Ọmụmụ 3D v1',
      note: 'Box/due/reps/lapses only. Merge by card id. translatedUnverified must not be folded into the lesson deck until a native speaker confirms each word.',
      cards: this.corpus.entries.filter((e) => e.source === 'lesson').map(pick),
      translatedUnverified: this.corpus.entries.filter((e) => e.source !== 'lesson').map(pick),
    };
  }

  reset() {
    try { localStorage.removeItem(STORE_KEY); } catch (_) { /* nothing to clear */ }
    this.seed();
    this.emit('reset', {});
  }
}
