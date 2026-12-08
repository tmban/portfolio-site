// The gate. Given a villager's profile and where a conversation has got to, this
// decides which real phrases are available - and, just as importantly, records
// which were withheld and why.
//
// CONCEPT.md names Amara and Nnamdi as the two NPCs that exist to prove the gate
// WITHHOLDS rather than only grants. A gate that only ever adds is untestable by
// looking at it, so `withheld()` below returns the negative result with a reason
// per phrase, and the game surfaces it. That is the only way "the husband
// question did not fire" is distinguishable from "the husband question is broken".

const norm = (s) => (s || '').normalize('NFC').trim();

// Every reason a phrase can be unavailable. One string per gate so the UI never
// has to guess why something is missing.
export const REASON = {
  ok: null,
  gender: 'profile: gender',
  occupation: 'profile: occupation',
  spouse: 'profile: hasSpouse',
  children: 'profile: hasChildren',
  ageBand: 'profile: ageBand',
  stage: 'conversation stage',
  timeOfDay: 'time of day',
  use: 'not a dialogue line',
  blocked: 'held: an open question gates this phrase',
  unverified: 'held: translated, not verified',
};

// Returns null if the phrase is allowed for this NPC, or a REASON string if not.
// `stage` and `time` are optional - pass them to also test those locks.
export function gateFor(entry, npc, stage = null, time = null) {
  if (!entry) return REASON.use;
  const g = entry.gate || {};
  const t = entry.tag || {};

  // Real lesson content whose NPC gating is an open question never enters a
  // conversation. Guessing the gate is exactly what CONCEPT.md says not to do.
  if (entry.state === 'blocked') return REASON.blocked;
  // Translated words are never spoken by an NPC. Dialogue is recorded frames
  // only - until a word is confirmed through the intake UI, at which point it
  // becomes lesson-sourced and this stops applying to it.
  if (entry.source !== 'lesson') return REASON.unverified;
  if (g.use !== 'dialogue' && g.use !== 'naming') return REASON.use;

  if (t.genderReq && t.genderReq !== npc.gender) return REASON.gender;
  if (t.occupationReq && t.occupationReq !== npc.occupation) return REASON.occupation;
  if (t.hasChildrenReq === true && npc.hasChildren !== true) return REASON.children;
  if (g.hasChildrenReq === true && npc.hasChildren !== true) return REASON.children;
  if (g.hasSpouseReq === true && npc.hasSpouse !== true) return REASON.spouse;
  if (g.occupationReq && g.occupationReq !== npc.occupation) return REASON.occupation;
  if (Array.isArray(g.ageBandOnly) && !g.ageBandOnly.includes(npc.ageBand)) return REASON.ageBand;
  if (Array.isArray(g.ageBandExclude) && g.ageBandExclude.includes(npc.ageBand)) return REASON.ageBand;

  // Stage locks are real and confirmed: Kee kwanụ? is opening-only and
  // Gịnwa kwanụ? is mid-only, and the two cannot be swapped.
  if (stage && g.stage && g.stage !== stage) return REASON.stage;

  // Time-of-day lock. Igbo has three separate greetings in this deck and they
  // are not interchangeable, so greeting someone with Kachifo at noon is wrong
  // in the same way asking an unmarried woman about her husband is.
  if (time && Array.isArray(g.timeOfDay) && !g.timeOfDay.includes(time)) return REASON.timeOfDay;

  return REASON.ok;
}

export function allows(entry, npc, stage = null, time = null) {
  return gateFor(entry, npc, stage, time) === REASON.ok;
}

export class PhraseIndex {
  constructor(corpus) {
    this.corpus = corpus;
    // The current time of day. Set by main.js; the gate reads it so callers do
    // not have to thread it through every prompts() call.
    this.time = null;
    this.rebuild();
  }

  // Called again whenever words are added or confirmed through the intake UI,
  // so a new phrase becomes conversational without a reload.
  rebuild() {
    const c = this.corpus;
    this.dialogue = c.entries.filter((e) => e.gate && e.gate.use === 'dialogue');
    this.naming = c.entries.filter((e) => e.gate && e.gate.use === 'naming');
    this.blocked = c.entries.filter((e) => e.state === 'blocked');
    this.vocab = c.entries.filter((e) => e.gate && e.gate.use === 'vocab');
  }

  get(igbo) { return this.corpus.byIgbo.get(norm(igbo)) || null; }

  // Player lines available to open a given topic with this NPC at this stage.
  // Interchangeable phrasings all come back; the caller picks one at random,
  // which is the randomisation CONCEPT.md describes, sourced from the data's own
  // note that kee maka and kedụ maka mean the same thing.
  prompts(npc, stage, topic = null) {
    return this.dialogue.filter((e) => {
      const g = e.gate;
      if (g.role !== 'prompt' && g.role !== 'farewell' && g.role !== 'thanks' && g.role !== 'greeting') return false;
      if (g.speaker === 'npc') return false;
      if (topic && g.topic !== topic) return false;
      return allows(e, npc, stage, this.time);
    });
  }

  // Mid-conversation follow-ups, which only make sense once a topic has been
  // raised. Gịnwa kwanụ? is the one in the deck: "and what about yours?" cannot
  // open anything.
  followups(npc, raisedTopics) {
    return this.dialogue.filter((e) => {
      const g = e.gate;
      if (g.role !== 'followup') return false;
      if (Array.isArray(g.followsTopics) && !g.followsTopics.some((t) => raisedTopics.has(t))) return false;
      return allows(e, npc, 'mid', this.time);
    });
  }

  // The NPC's valid answers to a prompt. The prompt names its own answers in
  // phrase-gates.json; the gate then runs again over each, because a reply can
  // carry its own profile requirement (Di m dị mma needs a husband to exist as
  // much as Di gị kwanụ? does).
  answers(promptEntry, npc, stage = 'mid') {
    if (!promptEntry || !promptEntry.gate) return [];
    // A reply is NOT time-gated even when the prompt is: Kaobo answers Kachifo
    // and inherits its time from the question, so passing `this.time` here would
    // filter out the only recorded greeting pairing in the deck.
    return (promptEntry.gate.answers || [])
      .map((a) => this.get(a))
      .filter((e) => e && allows(e, npc, stage));
  }

  // The topics this villager can actually talk about, in the order the greeting
  // chain walks them. A topic with no available prompt does not appear at all,
  // which is what makes the gate visible in play.
  topics(npc, stage) {
    const order = ['greet', 'howareyou', 'household', 'parents', 'spouse', 'children', 'work', 'study', 'doing', 'plans', 'backatyou', 'farewell'];
    const out = [];
    for (const t of order) {
      const ps = this.prompts(npc, stage, t);
      if (ps.length) out.push({ topic: t, prompts: ps });
    }
    return out;
  }

  // What this NPC's profile denied them, and why. Not a debug feature: it is the
  // only direct evidence the gate withholds, and CONCEPT.md built two of the
  // eight villagers specifically to exercise it.
  withheld(npc) {
    const out = [];
    for (const e of this.dialogue) {
      if (e.gate.speaker === 'npc' && e.gate.role === 'reply') continue;
      const r = gateFor(e, npc, null, this.time);
      if (r && r !== REASON.use) out.push({ entry: e, reason: r });
    }
    return out;
  }

  // Naming beats: the place word for a zone, and the objects standing in it.
  places(zoneId) {
    return this.naming.filter((e) => e.gate.role === 'place' && e.gate.zone === zoneId);
  }
  objects(zoneId) {
    return this.naming.filter((e) => e.gate.role === 'object' && e.gate.zone === zoneId);
  }

  // Wrong options for a recall check. Drawn from real phrases of the same role,
  // preferring ones this NPC could never say - so a wrong pick is wrong for a
  // reason the player can learn from, not just noise.
  distractors(target, npc, n, rng) {
    if (!target || !target.gate) return [];
    const role = target.gate.role;
    const pool = this.dialogue.filter((e) =>
      e.id !== target.id &&
      e.gate.role === role &&
      e.gate.speaker !== 'npc' &&
      e.igbo !== target.igbo);

    const denied = pool.filter((e) => !allows(e, npc, null));
    const allowed = pool.filter((e) => allows(e, npc, null));
    const pick = [];
    const take = (arr) => {
      const bag = arr.slice();
      while (bag.length && pick.length < n) pick.push(bag.splice(Math.floor(rng() * bag.length), 1)[0]);
    };
    take(denied);
    take(allowed);
    // Last resort, so a check never renders with one option: any other phrase.
    if (pick.length < n) {
      take(this.dialogue.filter((e) => e.id !== target.id && !pick.includes(e)));
    }
    return pick;
  }
}

// Deterministic per-NPC randomness. Two conversations with the same villager
// should differ, but a given conversation should replay identically inside a
// session so a wrong answer can be retried against the same options.
export function makeRng(seedStr) {
  let h = 2166136261;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return function rng() {
    h += 0x6D2B79F5;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
