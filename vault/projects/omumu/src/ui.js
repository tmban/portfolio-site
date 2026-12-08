// All DOM. No Three.js knowledge lives here.
//
// THE SOURCE DISTINCTION IS THE THING THIS FILE EXISTS TO GET RIGHT.
// CONCEPT.md: "Never display an unverified translated word with the same visual
// confidence as a real lesson word - flag it in the UI too." So there are three
// visually distinct states and they differ by more than colour, because colour
// alone fails for anyone who cannot separate green from amber:
//
//   lesson       solid green rule, solid border, a LESSON chip, audio available
//   unverified   DASHED border, amber, an UNVERIFIED chip, no audio button at
//                all, and a standing line of text saying who translated it and
//                what specifically might be wrong with it
//   blocked      violet, the Igbo STRUCK THROUGH, an AWAITING ANSWER chip, and
//                the actual open question printed underneath with who it is
//                waiting on
//
// The market puts translated props on the same stall as lesson props on purpose:
// the flag only means anything if you can see both states side by side.

import { STATE } from './palette.js';
import { INTERVALS, MEASURED_TO_BOX, MAX_BOX, today } from './leitner.js';

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

function chip(kind, label) {
  return el('span', 'chip ' + kind, label);
}

function stateChip(entry) {
  if (entry.state === 'blocked') return chip('blocked', STATE.blocked.label);
  if (entry.source !== 'lesson') return chip('unverified', STATE.unverified.label);
  return chip('lesson', STATE.lesson.label);
}

const PROFILE_LINE = (p) => [
  p.ageBand,
  p.gender === 'f' ? 'woman' : 'man',
  p.occupation === 'none' ? 'no work or school' : p.occupation,
  p.hasSpouse ? 'married' : 'unmarried',
  p.hasChildren ? 'has children' : 'no children',
].join('  ·  ');

export class UI {
  constructor(root, { leitner, corpus, audio, onGrade }) {
    this.root = root;
    this.leitner = leitner;
    this.corpus = corpus;
    this.audio = audio;
    this.onGrade = onGrade || (() => {});
    this.filter = 'met';
    this.build();
  }

  build() {
    const r = this.root;

    this.hud = el('div'); this.hud.id = 'hud';
    this.zoneCard = el('div', 'card'); this.zoneCard.id = 'zone';
    this.statsCard = el('div', 'card'); this.statsCard.id = 'stats';
    this.hud.append(this.zoneCard, this.statsCard);

    this.keys = el('div'); this.keys.id = 'keys';
    // The arrow keys always moved the player; the hint just never said so, which
    // is the same thing as them not working.
    this.keys.innerHTML = `
      <div><kbd>W A S D</kbd> or <kbd>&larr; &uarr; &darr; &rarr;</kbd> walk</div>
      <div><kbd>Shift</kbd> run &nbsp; <kbd>Q</kbd> <kbd>R</kbd> turn camera &nbsp; <kbd>drag</kbd> look</div>
      <div><kbd>E</kbd> talk / name &nbsp; <kbd>J</kbd> journal &nbsp; <kbd>L</kbd> add words</div>
      <div><kbd>T</kbd> time of day</div>`;

    this.prompt = el('div'); this.prompt.id = 'prompt';

    // The card clips; the inner div scrolls. See the note in index.html - an
    // overflow:auto element anchored by `bottom:` paints an opaque band over the
    // canvas above itself.
    this.panel = el('div', 'card'); this.panel.id = 'panel';
    this.panelBody = el('div'); this.panelBody.id = 'panelbody';
    this.panel.append(this.panelBody);

    this.journal = el('div', 'card'); this.journal.id = 'journal';
    const jh = el('header');
    jh.append(el('h2', null, 'Word journal'));
    this.jsub = el('p');
    jh.append(this.jsub);
    this.jfilters = el('div'); this.jfilters.id = 'jfilters';
    for (const [key, label] of [['met', 'met'], ['due', 'due today'], ['all', 'all'], ['unverified', 'unverified'], ['blocked', 'awaiting answer']]) {
      const b = el('button', null, label);
      b.dataset.filter = key;
      b.setAttribute('aria-pressed', String(this.filter === key));
      b.onclick = () => { this.filter = key; this.renderJournal(); };
      this.jfilters.append(b);
    }
    jh.append(this.jfilters);
    this.jlist = el('div'); this.jlist.id = 'jlist';
    this.journal.append(jh, this.jlist);

    this.toasts = el('div'); this.toasts.id = 'toasts';

    this.stick = el('div'); this.stick.id = 'stick';
    this.stick.append(el('div', 'nub'));

    r.append(this.hud, this.keys, this.prompt, this.panel, this.journal, this.toasts, this.stick);
  }

  // ---- hud ---------------------------------------------------------------

  setZone(zone) {
    this.zoneCard.replaceChildren();
    if (!zone) {
      this.zoneCard.append(el('div', 'z-name', 'Between zones'));
      return;
    }
    this.zoneCard.append(el('div', 'z-name', zone.name));
    if (zone.igbo) this.zoneCard.append(el('div', 'z-igbo', zone.igbo));
    this.zoneCard.append(el('div', 'z-teach', zone.teaches));
    if (zone.note) {
      const n = el('div', 'z-teach', zone.note);
      n.style.color = 'var(--unverified)';
      this.zoneCard.append(n);
    }
  }

  setStats() {
    const s = this.leitner.stats();
    this.statsCard.replaceChildren();
    const add = (label, value) => {
      const w = el('span');
      w.append(document.createTextNode(label + ' '), el('b', null, String(value)));
      this.statsCard.append(w);
    };
    add('met', `${s.met}/${s.total}`);
    add('past box 0', s.moved);
    add('due today', s.dueToday);
    if (this.time) {
      const w = el('span');
      w.append(document.createTextNode('now '), el('b', null, this.time.label.toLowerCase()));
      w.title = 'T changes it. The greeting that fits changes with it.';
      this.statsCard.append(w);
    }
    this.jsub.textContent =
      `${s.lesson} words from lessons, ${s.unverified} translated and unverified. `
      + `${s.met} met so far. Boxes 0 to ${MEASURED_TO_BOX} use the intervals measured from the exported deck; `
      + `${MEASURED_TO_BOX + 1} to ${MAX_BOX} continue the doubling and are not confirmed.`;
  }

  setTime(phase) { this.time = phase; this.setStats(); }

  setPrompt(text, key) {
    if (!text) { this.prompt.classList.remove('on'); return; }
    this.prompt.replaceChildren();
    if (key) this.prompt.append(el('kbd', null, key));
    this.prompt.append(document.createTextNode(text));
    this.prompt.classList.add('on');
  }

  toast(html) {
    const t = el('div', 'toast');
    t.innerHTML = html;
    this.toasts.append(t);
    setTimeout(() => t.remove(), 3600);
  }

  // ---- shared pieces -----------------------------------------------------

  audioButton(entry) {
    // A translated word has no recording and never gets a play button, rather
    // than a disabled one - a greyed button implies audio is coming.
    if (entry.source !== 'lesson') return null;
    if (!entry.clip) {
      const c = chip('mute', 'no recording yet');
      c.title = 'This phrase is in the deck but has no timestamp into a lesson recording.';
      return c;
    }
    const b = el('button', 'icon', '▸ hear it');
    b.onclick = async () => {
      b.disabled = true;
      const r = await this.audio.play(entry);
      if (r === 'error') this.toast('That recording would not decode.');
      setTimeout(() => { b.disabled = false; }, 260);
    };
    return b;
  }

  // One rendering of one word, used by dialogue lines and naming cards.
  //
  // A LESSON-SOURCED LINE CARRIES NO CHIPS AT ALL. The first pass tagged every
  // line with LESSON, its box and its lesson date, which is three pieces of
  // bookkeeping stapled to a sentence somebody just said to you. The source
  // distinction still holds and is arguably stronger for it: a flag means more
  // when it is the exception rather than one label among three. Box and lesson
  // date live in the journal, which is where you go to look at bookkeeping.
  lineBlock(entry, { speaker, note, revealEnglish = true } = {}) {
    const w = el('div', 'line' + (speaker === 'player' ? ' player' : ''));
    if (entry.state === 'blocked') w.style.borderLeftColor = STATE.blocked.colour;
    else if (entry.source !== 'lesson') w.style.borderLeftColor = STATE.unverified.colour;

    w.append(el('div', 'igbo', entry.igbo));
    if (revealEnglish) w.append(el('div', 'eng', entry.english));
    if (note) w.append(el('div', 'eng', note));

    const row = el('div', 'row');
    const a = this.audioButton(entry);
    if (a) row.append(a);
    if (entry.state === 'blocked' || entry.source !== 'lesson') row.append(stateChip(entry));
    w.append(row);

    if (entry.source !== 'lesson') {
      const why = el('div', 'hint warn');
      why.textContent = `Translated while building this, not from a lesson and not checked by a native speaker. ${entry.needsCheck || ''}`;
      w.append(why);
    }
    if (entry.notes) w.append(el('div', 'hint', entry.notes));
    return w;
  }

  // ---- panel -------------------------------------------------------------

  hidePanel() { this.panel.classList.remove('on'); this.panelBody.replaceChildren(); }
  showPanel() { this.panel.classList.add('on'); this.panelBody.scrollTop = 0; }

  header(name, profile) {
    const w = el('div', 'who');
    w.append(el('span', 'name', name));
    if (profile) w.append(el('span', 'prof', PROFILE_LINE(profile)));
    return w;
  }

  // A naming card, opened by walking up to a market object.
  showNaming(entry, { onClose }) {
    this.panelBody.replaceChildren();
    this.panelBody.append(this.header('You pick it up', null));
    this.panelBody.append(this.lineBlock(entry, {}));
    this.leitner.meet(entry);

    if (entry.state === 'blocked') {
      this.panelBody.append(this.blockedNote(entry));
    } else {
      const g = el('div', 'foot');
      for (const [grade, label] of [['again', 'Again'], ['got', 'Got it'], ['easy', 'Easy']]) {
        const b = el('button', grade === 'got' ? 'primary' : null, label);
        b.onclick = () => {
          const r = this.leitner.grade(entry, grade);
          this.toast(`<b>${entry.igbo}</b> box ${r.before} → ${r.after}, due ${r.due}`);
          this.onGrade();
          onClose();
        };
        g.append(b);
      }
      this.panelBody.append(g);
      this.panelBody.append(el('div', 'hint', `Again sends it back to box 0. Got it is +1, Easy is +2. Box ${this.leitner.get(entry.id).box} means it comes back in ${INTERVALS[this.leitner.get(entry.id).box]} day(s).`));
    }

    const f = el('div', 'foot');
    const c = el('button', 'ghost', 'Close');
    c.onclick = onClose;
    f.append(c);
    this.panelBody.append(f);
    this.showPanel();
    this.setStats();
  }

  blockedNote(entry) {
    const w = el('div', 'withheld');
    w.style.borderColor = STATE.blocked.colour;
    w.append(el('h4', null, 'held back, waiting on an answer'));
    const b = entry.blocked || {};
    const q = el('div');
    q.style.cssText = 'font-size:12.5px;color:var(--ink);line-height:1.5';
    q.textContent = b.question || '';
    w.append(q);
    const p = el('div', 'hint');
    p.textContent = `${b.reason || ''} Waiting on ${b.waitingOn || 'a native speaker'}. Source: ${b.concept || 'CONCEPT.md'}.`;
    w.append(p);
    return w;
  }

  // ---- conversation ------------------------------------------------------

  // Renders whatever beat the conversation is currently on. The engine owns the
  // state; this only draws it and reports clicks back.
  renderConversation(convo, handlers) {
    const npc = convo.npc;
    const beat = convo.current();
    this.panelBody.replaceChildren();
    this.panelBody.append(this.header(npc.name, npc));

    // The last few lines said, so a conversation reads as a conversation rather
    // than as a series of unrelated quiz cards.
    const recent = convo.log.slice(-2);
    for (const l of recent) {
      const b = this.lineBlock(l.entry, { speaker: l.speaker });
      b.prepend(el('div', 'prof', l.speaker === 'player' ? 'you' : npc.name));
      b.querySelector('.prof').style.cssText = 'font-family:var(--mono);font-size:9.5px;letter-spacing:.08em;text-transform:uppercase;color:var(--ink-soft);margin-bottom:3px';
      this.panelBody.append(b);
    }

    if (beat.kind === 'say') {
      const f = el('div', 'foot');
      const b = el('button', 'primary', 'Continue');
      b.onclick = handlers.next;
      f.append(b);
      const leave = el('button', 'ghost', 'Step away');
      leave.onclick = handlers.abandon;
      f.append(leave);
      this.panelBody.append(f);
      // Audio NEVER plays on its own. A line that speaks itself the moment it
      // appears takes the choice of when to listen away from the learner, and
      // it talks over you if you are reading. Press "hear it".
    } else if (beat.kind === 'recall') {
      this.panelBody.append(el('hr', 'sep'));
      const intent = el('div', 'intent');
      intent.append(el('b', null, 'Say it in Igbo: '), document.createTextNode(beat.intent || ''));
      this.panelBody.append(intent);

      const opts = el('div', 'opts');
      for (const o of beat.options) {
        const b = el('button');
        if (beat.wrong.has(o.id)) { b.className = 'wrong'; b.disabled = true; }
        b.append(el('span', 'igbo', o.igbo));
        // The English of an option is deliberately NOT shown before the pick.
        // Showing it turns a recall check into a reading comprehension check.
        if (beat.wrong.has(o.id)) b.append(el('span', 'sub', o.english));
        b.onclick = () => handlers.answer(o.id);
        opts.append(b);
      }
      this.panelBody.append(opts);

      const f = el('div', 'foot');
      const idk = el('button', 'ghost', 'I do not know');
      idk.onclick = handlers.dontKnow;
      f.append(idk);
      const leave = el('button', 'ghost', 'Step away');
      leave.onclick = handlers.abandon;
      f.append(leave);
      this.panelBody.append(f);
      this.panelBody.append(el('div', 'hint', 'First time right counts as Got it, +1 box. After a wrong pick it counts as Again, back to box 0.'));
    } else if (beat.kind === 'menu') {
      this.panelBody.append(el('hr', 'sep'));
      if (beat.note) this.panelBody.append(el('div', 'hint', beat.note));
      const opts = el('div', 'opts');
      for (const o of beat.options) {
        const b = el('button');
        b.append(el('span', null, o.label));
        if (o.done) b.append(el('span', 'sub', 'asked already'));
        b.onclick = () => handlers.topic(o.topic);
        opts.append(b);
      }
      if (beat.canSkip) {
        const s = el('button', 'ghost', 'Move on');
        s.onclick = () => handlers.topic('__skip');
        opts.append(s);
      }
      this.panelBody.append(opts);

      const f = el('div', 'foot');
      if (beat.canLeave) {
        const b = el('button', 'primary', 'Say goodbye');
        b.onclick = handlers.leave;
        f.append(b);
      }
      const leave = el('button', 'ghost', 'Step away');
      leave.onclick = handlers.abandon;
      f.append(leave);
      this.panelBody.append(f);

      if (beat.withheld && beat.withheld.length) this.panelBody.append(this.withheldBlock(npc, beat.withheld));
    } else {
      this.panelBody.append(el('hr', 'sep'));
      const f = el('div', 'foot');
      const b = el('button', 'primary', 'Done');
      b.onclick = handlers.abandon;
      f.append(b);
      this.panelBody.append(f);
    }

    this.showPanel();
    this.setStats();
  }

  // The gate's negative result, on screen. Amara and Nnamdi exist in the roster
  // specifically to prove phrases get WITHHELD, and a withholding you cannot see
  // is indistinguishable from a bug.
  withheldBlock(npc, withheld) {
    const w = el('div', 'withheld');
    w.append(el('h4', null, `not available with ${npc.name}`));
    const ul = el('ul');
    const seen = new Set();
    for (const { entry, reason } of withheld) {
      if (seen.has(entry.igbo)) continue;
      seen.add(entry.igbo);
      const li = el('li');
      li.append(el('s', null, entry.igbo));
      li.append(el('em', null, reason));
      ul.append(li);
    }
    w.append(ul);
    w.append(el('div', 'hint', 'These are real phrases in the deck. This villager\'s profile is what withholds them, not the deck.'));
    return w;
  }

  // ---- journal -----------------------------------------------------------

  toggleJournal() {
    const on = this.journal.classList.toggle('on');
    if (on) this.renderJournal();
    return on;
  }
  get journalOpen() { return this.journal.classList.contains('on'); }

  renderJournal() {
    for (const b of this.jfilters.children) b.setAttribute('aria-pressed', String(b.dataset.filter === this.filter));
    const now = today();
    let list = this.corpus.entries;
    if (this.filter === 'met') list = list.filter((e) => this.leitner.get(e.id).met);
    else if (this.filter === 'due') list = list.filter((e) => this.leitner.get(e.id).met && this.leitner.isDue(e, now));
    else if (this.filter === 'unverified') list = list.filter((e) => e.source !== 'lesson');
    else if (this.filter === 'blocked') list = list.filter((e) => e.state === 'blocked');

    list = list.slice().sort((a, b) => this.leitner.get(a.id).box - this.leitner.get(b.id).box || a.igbo.localeCompare(b.igbo));

    this.jlist.replaceChildren();
    if (!list.length) {
      this.jlist.append(el('div', 'hint', this.filter === 'met'
        ? 'Nothing met yet. Walk up to a villager and press E.'
        : 'Nothing here.'));
      return;
    }
    for (const e of list) this.jlist.append(this.wordCard(e));
  }

  wordCard(entry) {
    const s = this.leitner.get(entry.id);
    const cls = entry.state === 'blocked' ? 'w blocked' : (entry.source !== 'lesson' ? 'w unverified' : 'w');
    const w = el('div', cls);

    const top = el('div', 'top');
    const left = el('div');
    left.append(el('div', 'ig', entry.igbo));
    left.append(el('div', 'en', entry.english));
    top.append(left, stateChip(entry));
    w.append(top);

    if (entry.notes) w.append(el('div', 'nb', entry.notes));

    if (entry.source !== 'lesson') {
      const why = el('div', 'why');
      why.textContent = `Translated while building this game. Not from a lesson, not checked by a native speaker. ${entry.needsCheck || ''}`;
      w.append(why);
    }
    if (entry.state === 'blocked') {
      const why = el('div', 'why');
      const b = entry.blocked || {};
      why.textContent = `${b.question || ''} ${b.reason || ''} Waiting on ${b.waitingOn || 'a native speaker'}. Held out of every conversation until it is answered.`;
      w.append(why);
    }

    const meta = el('div', 'meta');
    meta.append(chip('box', `box ${s.box}`));
    meta.append(chip('mute', s.met ? `due ${s.due}` : 'not met'));
    if (s.lapses) meta.append(chip('mute', `${s.lapses} lapse${s.lapses > 1 ? 's' : ''}`));
    const a = this.audioButton(entry);
    if (a) meta.append(a);
    w.append(meta);

    // A blocked word can still be studied - the word is fine, only its NPC
    // gating is unknown. It just never appears in a conversation.
    const g = el('div', 'grades');
    for (const [grade, label] of [['again', 'Again'], ['got', 'Got it'], ['easy', 'Easy']]) {
      const b = el('button', null, label);
      b.onclick = () => {
        const r = this.leitner.grade(entry, grade);
        this.toast(`<b>${entry.igbo}</b> box ${r.before} → ${r.after}, due ${r.due}`);
        this.onGrade();
        this.renderJournal();
        this.setStats();
      };
      g.append(b);
    }
    w.append(g);
    return w;
  }
}

export { el, chip, stateChip, PROFILE_LINE };
