// The conversation engine.
//
// Shape of a conversation, which is the real greeting chain from the lesson data
// rather than an invented game structure:
//
//   opening   greet -> how are you -> (optionally, ask them back)
//   mid       whatever this villager's profile actually opens: household,
//             parents, spouse, children, work, what they are doing, plans,
//             or naming the place they are standing in
//   closing   a farewell, gated too - Kaọdị na ọrụ only exists at work
//
// TWO RULES HOLD THROUGHOUT AND ARE ASSERTED, NOT ASSUMED:
//
//   1. Every line spoken is an exact string from the deck. Nothing is assembled
//      from parts. `assertReal()` below throws if a line ever reaches the queue
//      that is not a corpus entry, which is what keeps the still-open na +
//      time-of-day question from being trippable by accident: you cannot build
//      "Aga m eje ọrụ na ụtụtụ" out of pieces if you can only say whole cards.
//   2. A phrase whose gating is an open question never enters a conversation.
//      It is held in the journal in its own state instead.
//
// The player's turn is a recall check rather than a free choice, because
// CONCEPT.md is explicit that a villager conversation IS the recall challenge.
// Multiple choice specifically: typing tone-marked Igbo on a phone is named in
// the same doc as unreliable input, so a chooser is the only honest option until
// open question 3 gets a real answer.

import { makeRng, allows, gateFor, REASON } from './phrases.js';

const TOPIC_LABEL = {
  greet: 'Greet them',
  howareyou: 'Ask how they are',
  backatyou: 'Ask them back',
  household: 'Ask about everyone at home',
  parents: 'Ask about their parents',
  spouse: 'Ask about their husband or wife',
  children: 'Ask about their children',
  followup: 'And what about yours?',
  work: 'Ask about work',
  study: 'Ask what this place is called',
  doing: 'Ask what they are doing',
  plans: 'Ask what they are planning',
  farewell: 'Say goodbye',
};

// English prompts for the recall check. These describe the MOVE, not a
// translation of the target, so the check is "produce the Igbo for this
// intention" rather than "match these two strings".
const TOPIC_INTENT = {
  greet: 'Greet them.',
  howareyou: 'Say you are fine.',
  backatyou: 'Ask how they are, in return.',
  household: 'Ask after everyone at their home.',
  parents: 'Ask after their parents.',
  spouse: (npc) => (npc.gender === 'f' ? 'Ask after her husband.' : 'Ask after his wife.'),
  children: 'Ask after their children.',
  work: 'Ask how work is.',
  study: 'Name this place.',
  doing: 'Ask what they are doing right now.',
  plans: 'Ask what they are going to do.',
  followup: 'Ask them the same back, mid conversation.',
  farewell: 'Say goodbye.',
};

export class Conversation {
  constructor({ npc, index, leitner, audio, zone, seed }) {
    this.npc = npc;
    this.index = index;
    this.leitner = leitner;
    this.audio = audio;
    this.zone = zone;
    this.rng = makeRng(seed || `${npc.id}:${Math.floor(Date.now() / 1000)}`);
    this.queue = [];
    this.log = [];              // everything said, in order
    this.doneTopics = new Set();
    this.stage = 'opening';
    this.attempts = 0;          // wrong picks on the current recall
    this.finished = false;
    this.listeners = new Set();
    this.begin();
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit() { for (const fn of this.listeners) fn(this); }

  // A line must be a real corpus entry, allowed for this NPC. Anything else is a
  // bug that would put words in a villager's mouth they cannot say.
  assertReal(entry, where) {
    if (!entry || !entry.igbo) throw new Error(`[dialogue] ${where}: not a corpus entry`);
    if (entry.state === 'blocked') throw new Error(`[dialogue] ${where}: "${entry.igbo}" is held on an open question and must not be spoken`);
    if (entry.source !== 'lesson') throw new Error(`[dialogue] ${where}: "${entry.igbo}" is not lesson-sourced and must not be spoken`);
    return entry;
  }

  pick(arr) { return arr.length ? arr[Math.floor(this.rng() * arr.length)] : null; }

  current() { return this.queue[0] || { kind: 'end' }; }

  push(beat) { this.queue.push(beat); return beat; }
  shift() { this.queue.shift(); this.emit(); }

  begin() {
    this.pushRecall('greet');
  }

  // ---- beats ------------------------------------------------------------

  pushSay(speaker, entry, note) {
    this.assertReal(entry, 'say');
    this.leitner.meet(entry);
    this.push({ kind: 'say', speaker, entry, note: note || null });
    this.log.push({ speaker, entry });
  }

  // A recall check on one topic. The target is picked at random from the valid
  // phrasings, which is where "Kee maka ọrụ?" and "Kedụ maka ọrụ?" alternate -
  // the data itself says they are interchangeable.
  pushRecall(topic) {
    const stage = topic === 'greet' || topic === 'howareyou' || topic === 'backatyou'
      ? 'opening'
      : topic === 'farewell' ? 'closing' : 'mid';

    let target;
    if (topic === 'howareyou') {
      // The one player turn that is an ANSWER rather than a question.
      target = this.index.get('Adị m mma');
    } else if (topic === 'backatyou') {
      target = this.index.get('Kee kwanụ?');
    } else if (topic === 'study') {
      target = this.pick(this.index.places(this.zone ? this.zone.id : ''));
    } else if (topic === 'followup') {
      target = this.pick(this.index.followups(this.npc, this.doneTopics));
    } else {
      // Greetings are the one topic where the TIME OF DAY decides which of
      // three real phrases is correct, and the index applies that.
      const opts = this.index.prompts(this.npc, stage, topic);
      target = this.pick(opts);
    }
    if (!target) return false;

    const distractors = this.index.distractors(target, this.npc, 2, this.rng);
    const options = [target, ...distractors];
    // Fisher-Yates on the local rng so the same conversation replays the same
    // order when a wrong pick sends the player back to it.
    for (let i = options.length - 1; i > 0; i--) {
      const j = Math.floor(this.rng() * (i + 1));
      [options[i], options[j]] = [options[j], options[i]];
    }

    const intent = TOPIC_INTENT[topic];
    this.attempts = 0;
    this.push({
      kind: 'recall',
      topic,
      stage,
      target,
      options,
      intent: typeof intent === 'function' ? intent(this.npc) : intent,
      wrong: new Set(),
    });
    return true;
  }

  pushMenu() {
    const opts = [];
    for (const { topic, prompts } of this.index.topics(this.npc, 'mid')) {
      if (topic === 'farewell' || topic === 'greet' || topic === 'howareyou') continue;
      opts.push({ topic, label: TOPIC_LABEL[topic] || topic, count: prompts.length, done: this.doneTopics.has(topic) });
    }
    // Naming the place is its own move, not a question frame - the deck has no
    // school or university question anywhere, only the nouns.
    if (this.zone && this.index.places(this.zone.id).length) {
      opts.push({ topic: 'study', label: TOPIC_LABEL.study, count: 1, done: this.doneTopics.has('study') });
    }
    // A follow-up only appears once a topic it can follow has actually been
    // raised. "And what about yours?" cannot open a conversation, which is what
    // its confirmed mid-only stage tag means in practice.
    const follow = this.index.followups(this.npc, this.doneTopics);
    if (follow.length && !this.doneTopics.has('followup')) {
      opts.push({ topic: 'followup', label: TOPIC_LABEL.followup, count: follow.length, done: false });
    }
    const farewells = this.index.prompts(this.npc, 'closing', 'farewell');
    this.push({
      kind: 'menu',
      options: opts,
      canLeave: farewells.length > 0,
      // The gate's negative result, carried to the UI. This is the evidence the
      // profile withholds rather than only grants.
      withheld: this.index.withheld(this.npc),
    });
  }

  // ---- transitions -------------------------------------------------------

  // Called when the current 'say' beat has been read.
  next() {
    const beat = this.current();
    if (beat.kind === 'say') {
      this.shift();
      if (!this.queue.length) this.afterExchange();
      return;
    }
    if (beat.kind === 'end') { this.finished = true; this.emit(); return; }
    this.emit();
  }

  afterExchange() {
    if (this.finished) return;
    if (this.stage === 'closing') { this.push({ kind: 'end' }); this.emit(); return; }
    this.stage = 'mid';
    this.pushMenu();
    this.emit();
  }

  // Player picked an option in a recall check.
  answer(entryId) {
    const beat = this.current();
    if (beat.kind !== 'recall') return null;
    const chosen = beat.options.find((o) => o.id === entryId);
    if (!chosen) return null;

    if (chosen.id !== beat.target.id) {
      this.attempts += 1;
      beat.wrong.add(chosen.id);
      // A wrong pick is still an encounter with that phrase, and the reason it
      // is wrong here is worth showing: often it is the gate, not the meaning.
      this.leitner.meet(chosen);
      const why = allows(chosen, this.npc, beat.stage) ? null : this.reasonText(chosen, beat.stage);
      this.emit();
      return { correct: false, chosen, why };
    }

    // CONCEPT.md's rule, applied literally: first time right is "Got it",
    // right after a miss is "Again". "Easy" is a deliberate self-assessment and
    // lives on the word card in the journal, not here.
    const grade = this.attempts === 0 ? 'got' : 'again';
    const result = this.leitner.grade(beat.target, grade);
    this.doneTopics.add(beat.topic);
    this.shift();
    this.resolve(beat);
    this.emit();
    return { correct: true, chosen, grade, result };
  }

  dontKnow() {
    const beat = this.current();
    if (beat.kind !== 'recall') return null;
    const result = this.leitner.grade(beat.target, 'again');
    this.doneTopics.add(beat.topic);
    this.shift();
    this.resolve(beat);
    this.emit();
    return { revealed: beat.target, grade: 'again', result };
  }

  // What happens after a recall check lands: the player's line goes on the
  // record, then the villager answers it.
  resolve(beat) {
    const t = beat.target;
    this.pushSay('player', t);

    if (beat.topic === 'study') {
      // A naming beat has no reply frame in the deck. The villager simply says
      // the word, which is what makes it a naming beat and not a conversation.
      this.pushSay('npc', t, 'names the place');
      return;
    }

    if (beat.topic === 'howareyou') {
      // Player has answered "how are you". Offer the one opening-only ask-back.
      const back = this.index.get('Kee kwanụ?');
      if (back && allows(back, this.npc, 'opening')) {
        this.push({
          kind: 'menu',
          options: [{ topic: 'backatyou', label: TOPIC_LABEL.backatyou, count: 1, done: false }],
          canLeave: false,
          canSkip: true,
          note: 'Kee kwanụ? is confirmed opening-only. It cannot be asked later in the conversation.',
          withheld: [],
        });
      }
      return;
    }

    if (beat.topic === 'backatyou') {
      const a = this.index.get('Adị m mma');
      if (a) this.pushSay('npc', a);
      return;
    }

    if (beat.topic === 'greet') {
      const a = this.pick(this.index.answers(t, this.npc, 'opening'));
      if (a) {
        this.pushSay('npc', a);
        // Kachifo is answered by Kaobo, which is a GREETING BACK, not a
        // question. Going straight to "say you are fine" after it would have the
        // player answering something nobody asked. The villager asks first.
        if (a.gate && a.gate.role === 'reply' && a.gate.topic === 'greet') {
          const ask = this.index.get('Kedụ ka ị mere');
          if (ask) this.pushSay('npc', ask);
        }
        this.pushRecall('howareyou');
      }
      return;
    }

    if (beat.topic === 'farewell') {
      this.stage = 'closing';
      const a = this.pick(this.index.answers(t, this.npc, 'closing'));
      if (a) this.pushSay('npc', a);
      this.push({ kind: 'end' });
      return;
    }

    const a = this.pick(this.index.answers(t, this.npc, 'mid'));
    if (a) this.pushSay('npc', a);
  }

  // Player picked a topic from the menu.
  chooseTopic(topic) {
    const beat = this.current();
    if (beat.kind !== 'menu') return false;
    this.shift();
    if (topic === '__skip') { this.afterExchange(); return true; }
    if (topic === 'farewell') { this.stage = 'closing'; }
    const ok = this.pushRecall(topic);
    if (!ok) this.afterExchange();
    this.emit();
    return ok;
  }

  leave() {
    this.stage = 'closing';
    const beat = this.current();
    if (beat.kind === 'menu') this.shift();
    if (!this.pushRecall('farewell')) { this.push({ kind: 'end' }); }
    this.emit();
  }

  abandon() {
    this.queue.length = 0;
    this.finished = true;
    this.emit();
  }

  // Why a wrong pick was wrong. Often it is the gate rather than the meaning,
  // and saying which is the difference between a quiz and a language lesson.
  reasonText(entry, stage) {
    const r = gateFor(entry, this.npc, stage);
    if (!r) return null;
    const n = this.npc.name;
    if (r === REASON.gender) return `${n} is ${this.npc.gender === 'f' ? 'a woman' : 'a man'}, so that question does not fit.`;
    if (r === REASON.spouse) return `${n} has no husband or wife, so that question does not apply.`;
    if (r === REASON.children) return `${n} has no children, so that question does not apply.`;
    if (r === REASON.occupation) return `That belongs to different work or study than ${n}'s.`;
    if (r === REASON.ageBand) return `That does not fit someone of ${n}'s age.`;
    if (r === REASON.stage) return 'That phrase is locked to a different point in a conversation.';
    if (r === REASON.blocked) return 'That phrase is held back while an open question about it is answered.';
    return null;
  }
}

export { TOPIC_LABEL };
