// The lesson intake. Press L in game.
//
// THE PROBLEM THIS SOLVES. Lessons happen daily; the game shipped with a fixed
// 100-card export. Without this, every new word means hand-editing two JSON
// files and a code reload, which is exactly the friction that stops a daily
// habit. With it, adding a word is a form.
//
// THE PART THAT IS NOT AUTOMATIC, STATED PLAINLY. Vocabulary is free: type a
// word and it is in the journal, learnable, immediately. Making a word
// CONVERSATIONAL is not, and cannot be, because deciding that "Kedụ maka ọrụ?"
// is a question about work that only working villagers can be asked is a
// judgement about the language, not something a form can infer. What this does
// is turn that judgement from a JSON edit into four dropdowns. CONCEPT.md
// already calls the tagging "real content-tagging work, not a small task" - this
// does not make it smaller, it makes it possible to do in two minutes while the
// lesson is fresh.
//
// FOUR TABS:
//   Words       add or edit a card, attach a clip, give it a conversational role
//   Recordings  import a lesson file once, then cut many words out of it
//   Confirm     promote translated-unverified words to lesson-sourced
//   Export      produce the files that go into data/ and get committed

import { el } from './ui.js';
import { TOPIC_LABEL } from './dialogue.js';

const TOPICS = ['greet', 'howareyou', 'household', 'parents', 'spouse', 'children', 'work', 'study', 'doing', 'plans', 'farewell'];
const TIMES = ['morning', 'afternoon', 'evening', 'night'];

const ROLES = [
  { id: 'vocab', label: 'Vocabulary only', hint: 'Goes in the journal. Not said by anyone.' },
  { id: 'prompt', label: 'A question you ask', hint: 'Becomes a topic in the conversation menu.' },
  { id: 'reply', label: 'An answer a villager gives', hint: 'Attach it to the question it answers.' },
  { id: 'greeting', label: 'A greeting', hint: 'Opens a conversation. Usually time-of-day gated.' },
  { id: 'farewell', label: 'A goodbye', hint: 'Closes a conversation.' },
  { id: 'object', label: 'The name of an object', hint: 'Walk up to it in the market and name it.' },
];

const field = (label, control, hint) => {
  const w = el('div', 'field');
  w.append(el('label', null, label));
  w.append(control);
  if (hint) w.append(el('div', 'fhint', hint));
  return w;
};

function input(value = '', placeholder = '') {
  const i = document.createElement('input');
  i.type = 'text';
  i.value = value;
  i.placeholder = placeholder;
  return i;
}

function number(value, step = 0.01) {
  const i = document.createElement('input');
  i.type = 'number';
  i.step = String(step);
  i.value = value == null ? '' : String(value);
  return i;
}

function select(options, value) {
  const s = document.createElement('select');
  for (const o of options) {
    const opt = document.createElement('option');
    opt.value = o.value;
    opt.textContent = o.label;
    s.append(opt);
  }
  if (value != null) s.value = value;
  return s;
}

export class WordShop {
  constructor(root, { store, corpus, index, leitner, audio, ui, onChange }) {
    this.store = store;
    this.corpus = corpus;
    this.index = index;
    this.leitner = leitner;
    this.audio = audio;
    this.ui = ui;
    this.onChange = onChange || (() => {});
    this.tab = 'words';
    this.editing = null;
    this.recordings = [];
    this.buffers = new Map();   // recording id -> decoded AudioBuffer
    this.build(root);
  }

  build(root) {
    this.el = el('div', 'card'); this.el.id = 'shop';
    const head = el('header');
    head.append(el('h2', null, 'Add words'));
    this.sub = el('p');
    head.append(this.sub);
    this.tabs = el('div'); this.tabs.id = 'shoptabs';
    for (const [key, label] of [['words', 'words'], ['rec', 'recordings'], ['confirm', 'confirm'], ['export', 'export']]) {
      const b = el('button', null, label);
      b.dataset.tab = key;
      b.onclick = () => { this.tab = key; this.render(); };
      this.tabs.append(b);
    }
    head.append(this.tabs);
    this.body = el('div'); this.body.id = 'shopbody';
    this.el.append(head, this.body);
    root.append(this.el);
  }

  get open() { return this.el.classList.contains('on'); }

  async toggle() {
    const on = this.el.classList.toggle('on');
    if (on) { await this.refresh(); this.render(); }
    return on;
  }
  close() { this.el.classList.remove('on'); }

  async refresh() {
    this.recordings = await this.store.allRecordings();
    this.stored = await this.store.allWords();
  }

  render() {
    for (const b of this.tabs.children) b.setAttribute('aria-pressed', String(b.dataset.tab === this.tab));
    this.body.replaceChildren();
    if (!this.store.ready) {
      this.body.append(el('div', 'hint warn', 'This browser will not give the page a local database, so words cannot be saved here. Everything else still works. A private window is the usual cause.'));
      return;
    }
    const c = this.corpus.counts;
    this.sub.textContent = `${c.total} words in play, ${c.added || 0} added here, ${c.unverified} still unverified. Added words live in this browser until you export them.`;
    if (this.tab === 'words') this.renderWords();
    else if (this.tab === 'rec') this.renderRecordings();
    else if (this.tab === 'confirm') this.renderConfirm();
    else this.renderExport();
  }

  // ---- words -------------------------------------------------------------

  renderWords() {
    const b = this.body;
    const add = el('button', 'primary', this.editing ? 'Cancel' : '+ New word');
    add.onclick = () => { this.editing = this.editing ? null : this.blank(); this.render(); };
    b.append(add);

    if (this.editing) b.append(this.form(this.editing));

    const list = el('div', 'shoplist');
    if (!this.stored.length) {
      list.append(el('div', 'hint', 'Nothing added yet. A word needs only Igbo and English to be learnable; the rest is what lets villagers say it.'));
    }
    for (const w of this.stored.slice().sort((x, y) => (y.updated || '').localeCompare(x.updated || ''))) {
      const row = el('div', 'w' + (w.source === 'lesson' ? '' : ' unverified'));
      const top = el('div', 'top');
      const left = el('div');
      left.append(el('div', 'ig', w.igbo));
      left.append(el('div', 'en', w.english || ''));
      top.append(left);
      row.append(top);
      const meta = el('div', 'meta');
      meta.append(el('span', 'chip mute', (ROLES.find((r) => r.id === (w.gate && w.gate.role)) || ROLES[0]).label));
      if (w.gate && w.gate.topic) meta.append(el('span', 'chip mute', w.gate.topic));
      meta.append(el('span', 'chip mute', w.clip && w.clip.recordingId ? 'has audio' : 'no audio'));
      if (w.source !== 'lesson') meta.append(el('span', 'chip unverified', 'UNVERIFIED'));
      row.append(meta);
      const acts = el('div', 'grades');
      const edit = el('button', null, 'Edit');
      edit.onclick = () => { this.editing = { ...w }; this.render(); };
      const del = el('button', null, 'Delete');
      del.onclick = async () => {
        await this.store.deleteWord(w.id);
        this.corpus.remove(w.id);
        await this.reload();
      };
      acts.append(edit, del);
      row.append(acts);
      list.append(row);
    }
    b.append(list);
  }

  blank() {
    return {
      igbo: '', english: '', notes: '',
      source: 'lesson',
      lesson: new Date().toISOString().slice(0, 10),
      clip: { recordingId: '', start: 0, end: 0 },
      gate: { use: 'vocab', role: 'vocab', topic: '', stage: 'mid', speaker: 'player', answers: [], timeOfDay: [] },
    };
  }

  form(w) {
    const f = el('div', 'shopform');
    const g = w.gate;

    const igbo = input(w.igbo, 'Ezinaụlọ');
    const eng = input(w.english, 'family');
    const notes = input(w.notes, 'what she said about it');
    f.append(field('Igbo', igbo, 'Exactly as written, with the dots. This is the join key everywhere.'));
    f.append(field('English', eng));
    f.append(field('Note', notes, 'Optional. Shown under the word.'));

    const src = select([
      { value: 'lesson', label: 'From a lesson (verified)' },
      { value: 'translated-unverified', label: 'Translated, not checked yet' },
    ], w.source);
    f.append(field('Where it came from', src,
      'Only verified words are spoken by villagers. Unverified ones are flagged everywhere and wait on the Confirm tab.'));

    const lesson = input(w.lesson, '2026-08-06');
    f.append(field('Lesson date', lesson));

    // --- clip ---
    const recOpts = [{ value: '', label: 'no recording' }, ...this.recordings.map((r) => ({ value: r.id, label: `${r.name} (${r.duration.toFixed(1)}s)` }))];
    const rec = select(recOpts, (w.clip && w.clip.recordingId) || '');
    const start = number(w.clip ? w.clip.start : 0);
    const end = number(w.clip ? w.clip.end : 0);
    const span = el('div', 'row2');
    span.append(start, end);
    const preview = el('button', 'icon', '▸ hear this span');
    preview.onclick = async () => {
      const id = rec.value;
      if (!id) return;
      const buf = await this.buffer(id);
      if (!buf) { this.ui.toast('That recording would not decode.'); return; }
      this.audio.playBuffer(buf, Number(start.value), Number(end.value));
    };
    const nudge = el('div', 'row2');
    for (const [label, dt] of [['start -0.1', -0.1], ['start +0.1', 0.1]]) {
      const b2 = el('button', 'icon', label);
      b2.onclick = () => { start.value = (Number(start.value) + dt).toFixed(2); };
      nudge.append(b2);
    }
    for (const [label, dt] of [['end -0.1', -0.1], ['end +0.1', 0.1]]) {
      const b2 = el('button', 'icon', label);
      b2.onclick = () => { end.value = (Number(end.value) + dt).toFixed(2); };
      nudge.append(b2);
    }
    f.append(field('Recording', rec, 'Import lesson files on the Recordings tab, then cut many words out of one file.'));
    f.append(field('Start and end, in seconds', span, 'The word\'s own span. Playback adds a little padding at both ends by itself.'));
    f.append(preview, nudge);

    // --- role ---
    const role = select(ROLES.map((r) => ({ value: r.id, label: r.label })), g.role || 'vocab');
    const roleHint = el('div', 'fhint');
    const setHint = () => { roleHint.textContent = (ROLES.find((r) => r.id === role.value) || ROLES[0]).hint; };
    setHint();
    role.onchange = () => { setHint(); toggleRoleBits(); };
    f.append(field('What it is', role));
    f.append(roleHint);

    const topic = select([{ value: '', label: 'pick a topic' }, ...TOPICS.map((t) => ({ value: t, label: TOPIC_LABEL[t] || t }))], g.topic || '');
    const topicField = field('Topic', topic, 'Groups it with the other phrases about the same thing.');
    const stage = select([
      { value: 'opening', label: 'Opening (greetings, how are you)' },
      { value: 'mid', label: 'Middle (the actual conversation)' },
      { value: 'closing', label: 'Closing (goodbyes)' },
    ], g.stage || 'mid');
    const stageField = field('When in a conversation', stage,
      'This one matters. Kee kwanụ? is opening-only and Gịnwa kwanụ? is mid-only, and they cannot be swapped.');

    // Which question does this answer? Wired both ways on save, so the question
    // starts offering this reply without a second edit.
    const answersTo = document.createElement('select');
    answersTo.multiple = true;
    answersTo.size = 5;
    for (const p of this.index.dialogue.filter((e) => e.gate.role === 'prompt')) {
      const o = document.createElement('option');
      o.value = p.igbo;
      o.textContent = `${p.igbo}  ·  ${p.english}`;
      if ((g.answersTo || []).includes(p.igbo)) o.selected = true;
      answersTo.append(o);
    }
    const answersField = field('It answers', answersTo, 'Hold ctrl or cmd to pick more than one.');

    f.append(topicField, stageField, answersField);

    // --- gates ---
    const gender = select([{ value: '', label: 'anyone' }, { value: 'f', label: 'women only' }, { value: 'm', label: 'men only' }], g.genderReq || '');
    const occ = select([
      { value: '', label: 'anyone' }, { value: 'work', label: 'people with a job' },
      { value: 'school', label: 'schoolchildren' }, { value: 'university', label: 'university students' },
      { value: 'none', label: 'people with no job or school' },
    ], g.occupationReq || '');
    const spouse = document.createElement('input'); spouse.type = 'checkbox'; spouse.checked = !!g.hasSpouseReq;
    const kids = document.createElement('input'); kids.type = 'checkbox'; kids.checked = !!g.hasChildrenReq;
    const flags = el('div', 'row2');
    const sl = el('label', 'inline'); sl.append(spouse, document.createTextNode(' must have a husband or wife'));
    const kl = el('label', 'inline'); kl.append(kids, document.createTextNode(' must have children'));
    flags.append(sl, kl);

    const times = el('div', 'row2');
    const timeBoxes = {};
    for (const t of TIMES) {
      const c = document.createElement('input'); c.type = 'checkbox';
      c.checked = (g.timeOfDay || []).includes(t);
      timeBoxes[t] = c;
      const l = el('label', 'inline'); l.append(c, document.createTextNode(' ' + t));
      times.append(l);
    }

    const gateField = el('div');
    gateField.append(field('Only for villagers who are', gender));
    gateField.append(field('Only for villagers who do', occ));
    gateField.append(field('Family', flags, 'Leave both off unless the phrase asks about the villager\'s own family.'));
    gateField.append(field('Only at these times of day', times, 'Leave all off for any time. Ịbọlachi is morning, Ndewo is afternoon and evening, Kachifo is night.'));
    f.append(gateField);

    const toggleRoleBits = () => {
      const r = role.value;
      const conversational = r !== 'vocab' && r !== 'object';
      topicField.style.display = conversational ? '' : 'none';
      stageField.style.display = conversational ? '' : 'none';
      answersField.style.display = r === 'reply' ? '' : 'none';
      gateField.style.display = conversational ? '' : 'none';
    };
    toggleRoleBits();

    const foot = el('div', 'foot');
    const save = el('button', 'primary', 'Save word');
    save.onclick = async () => {
      if (!igbo.value.trim() || !eng.value.trim()) { this.ui.toast('Igbo and English are both needed.'); return; }
      const r = role.value;
      const conversational = r !== 'vocab' && r !== 'object';
      const rec2 = {
        ...w,
        igbo: igbo.value.trim(),
        english: eng.value.trim(),
        notes: notes.value.trim(),
        source: src.value,
        lesson: lesson.value.trim(),
        clip: rec.value ? { recordingId: rec.value, start: Number(start.value), end: Number(end.value) } : null,
        gate: {
          use: r === 'vocab' ? 'vocab' : (r === 'object' ? 'naming' : 'dialogue'),
          role: r === 'object' ? 'object' : r,
          speaker: r === 'reply' ? 'npc' : 'player',
          topic: conversational ? (topic.value || null) : null,
          stage: conversational ? stage.value : null,
          zone: r === 'object' ? 'market' : null,
          answersTo: r === 'reply' ? [...answersTo.selectedOptions].map((o) => o.value) : [],
          genderReq: gender.value || null,
          occupationReq: occ.value || null,
          hasSpouseReq: spouse.checked || undefined,
          hasChildrenReq: kids.checked || undefined,
          timeOfDay: TIMES.filter((t) => timeBoxes[t].checked),
        },
      };
      await this.store.putWord(rec2);
      this.editing = null;
      await this.reload();
      this.ui.toast(`<b>${rec2.igbo}</b> saved.`);
    };
    const cancel = el('button', 'ghost', 'Cancel');
    cancel.onclick = () => { this.editing = null; this.render(); };
    foot.append(save, cancel);
    f.append(foot);
    return f;
  }

  // ---- recordings --------------------------------------------------------

  renderRecordings() {
    const b = this.body;
    b.append(el('div', 'hint', 'Import a whole lesson once. Every word you cut out of it points back at this one file, exactly the way the twelve original lessons work - nothing is ever cut into separate word files, because Igbo pitch shifts at word junctions and re-cutting a boundary later has to stay easy.'));

    const file = document.createElement('input');
    file.type = 'file';
    file.accept = 'audio/*,.m4a,.x-m4a,.mp3,.wav,.ogg';
    const name = input('', 'Lesson 13');
    const lesson = input(new Date().toISOString().slice(0, 10));
    b.append(field('Audio file', file));
    b.append(field('Name', name));
    b.append(field('Lesson date', lesson));

    const save = el('button', 'primary', 'Import');
    save.onclick = async () => {
      const f = file.files && file.files[0];
      if (!f) { this.ui.toast('Pick a file first.'); return; }
      save.disabled = true;
      try {
        // Decoded BEFORE it is saved. A file the browser cannot decode is worse
        // than no file: it would sit in the list looking fine and fail silently
        // every time a word tried to play.
        const buf = await this.audio.decodeBlob(f);
        const rec = await this.store.putRecording({
          name: name.value.trim() || f.name,
          lesson: lesson.value.trim(),
          blob: f,
          duration: buf.duration,
        });
        this.buffers.set(rec.id, buf);
        await this.refresh();
        this.render();
        this.ui.toast(`<b>${rec.name}</b> imported, ${buf.duration.toFixed(1)}s.`);
      } catch (e) {
        this.ui.toast('That file would not decode: ' + e.message);
      }
      save.disabled = false;
    };
    b.append(save);

    const list = el('div', 'shoplist');
    for (const r of this.recordings) {
      const row = el('div', 'w');
      const top = el('div', 'top');
      const left = el('div');
      left.append(el('div', 'ig', r.name));
      left.append(el('div', 'en', `${r.duration.toFixed(1)} seconds  ·  ${r.lesson || 'no date'}`));
      top.append(left);
      row.append(top);
      const used = this.stored.filter((w) => w.clip && w.clip.recordingId === r.id).length;
      const meta = el('div', 'meta');
      meta.append(el('span', 'chip mute', `${used} word${used === 1 ? '' : 's'} cut from it`));
      row.append(meta);
      const acts = el('div', 'grades');
      const play = el('button', null, '▸ play');
      play.onclick = async () => {
        const buf = await this.buffer(r.id);
        if (buf) this.audio.playBuffer(buf, 0, Math.min(buf.duration, 20));
      };
      const del = el('button', null, 'Delete');
      del.onclick = async () => {
        if (used) { this.ui.toast(`${used} word(s) still point at this recording.`); return; }
        await this.store.deleteRecording(r.id);
        await this.refresh();
        this.render();
      };
      acts.append(play, del);
      row.append(acts);
      list.append(row);
    }
    b.append(list);
  }

  async buffer(id) {
    if (this.buffers.has(id)) return this.buffers.get(id);
    const rec = this.recordings.find((r) => r.id === id);
    if (!rec) return null;
    try {
      const buf = await this.audio.decodeBlob(rec.blob);
      this.buffers.set(id, buf);
      return buf;
    } catch (e) {
      console.warn('[wordshop]', e.message);
      return null;
    }
  }

  // ---- confirm -----------------------------------------------------------

  renderConfirm() {
    const b = this.body;
    b.append(el('div', 'hint', 'A translated word is never spoken by a villager. Confirming one promotes it to lesson-sourced, which lets it into conversations and drops the flag. This writes an override, never an edit to the exported deck.'));
    const list = el('div', 'shoplist');
    const pending = this.corpus.entries.filter((e) => e.source !== 'lesson');
    if (!pending.length) list.append(el('div', 'hint', 'Nothing waiting. Every word in play is lesson-sourced.'));
    for (const e of pending) {
      const row = el('div', 'w unverified');
      const top = el('div', 'top');
      const left = el('div');
      left.append(el('div', 'ig', e.igbo));
      left.append(el('div', 'en', e.english));
      top.append(left);
      row.append(top);
      if (e.needsCheck) row.append(el('div', 'why', e.needsCheck));
      const acts = el('div', 'grades');
      const ok = el('button', null, 'Confirm');
      ok.onclick = async () => {
        await this.store.confirm(e.id);
        await this.reload();
        this.ui.toast(`<b>${e.igbo}</b> confirmed. Villagers can say it now.`);
      };
      acts.append(ok);
      row.append(acts);
      list.append(row);
    }
    b.append(list);
  }

  // ---- export ------------------------------------------------------------

  renderExport() {
    const b = this.body;
    b.append(el('div', 'hint', 'This browser is the inbox, not the archive. Export folds what you have added into the files in data/, where it is permanent, backed up and shared between devices. Recordings download separately because they are binary.'));

    const words = el('button', 'primary', 'Download words + gates');
    words.onclick = () => {
      const cards = this.stored.map((w) => ({
        id: w.id, igbo: w.igbo, english: w.english, notes: w.notes || '',
        source: w.source, lesson: w.lesson || '', tone: '',
        box: this.leitner.get(w.id)?.box ?? 0, reps: 0, lapses: 0, due: '', seen: '',
        clip: w.clip && w.clip.recordingId
          ? { recording: (this.recordings.find((r) => r.id === w.clip.recordingId) || {}).name || w.clip.recordingId, start: w.clip.start, end: w.clip.end }
          : null,
      }));
      const gates = this.stored.filter((w) => w.gate && w.gate.use !== 'vocab').map((w) => ({
        igbo: w.igbo, use: w.gate.use, role: w.gate.role, stage: w.gate.stage,
        speaker: w.gate.speaker, topic: w.gate.topic,
        ...(w.gate.answersTo && w.gate.answersTo.length ? { answersTo: w.gate.answersTo } : {}),
        ...(w.gate.genderReq ? { genderReq: w.gate.genderReq } : {}),
        ...(w.gate.occupationReq ? { occupationReq: w.gate.occupationReq } : {}),
        ...(w.gate.hasSpouseReq ? { hasSpouseReq: true } : {}),
        ...(w.gate.hasChildrenReq ? { hasChildrenReq: true } : {}),
        ...(w.gate.timeOfDay && w.gate.timeOfDay.length ? { timeOfDay: w.gate.timeOfDay } : {}),
        ...(w.gate.zone ? { zone: w.gate.zone } : {}),
        from: 'added-in-game',
      }));
      this.download('omumu-added-words.json', JSON.stringify({
        exported: new Date().toISOString(),
        howToUse: [
          '1. Move the recordings you downloaded into data/audio/audio/.',
          '2. Append `cards` to data/words.json (verified) or data/words-extra.json (unverified), fixing each clip to the { id, start, end } form once the recording has an id in the audios array.',
          '3. Append `gates` to the phrases array in data/phrase-gates.json.',
          '4. Reload. Nothing else changes.',
        ],
        cards, gates,
      }, null, 2));
    };
    b.append(words);

    const audio = el('button', null, 'Download recordings');
    audio.onclick = async () => {
      if (!this.recordings.length) { this.ui.toast('No recordings to download.'); return; }
      for (const r of this.recordings) {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(r.blob);
        a.download = `${r.name}.m4a`;
        a.click();
        URL.revokeObjectURL(a.href);
        await new Promise((res) => setTimeout(res, 220));
      }
    };
    b.append(audio);

    b.append(el('div', 'hint', 'How often: capture DAILY, tag WEEKLY, export MONTHLY. Typing the words straight after a lesson takes two minutes and is when you still remember what she said. Deciding a phrase\'s conversational role reads better across a whole week of lessons at once. Exporting is the only step that needs a text editor, so it wants to be rare.'));
  }

  download(filename, text) {
    const blob = new Blob([text], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  // ---- reload ------------------------------------------------------------

  // Re-applies the whole store on top of the shipped deck and rebuilds the
  // phrase index, so a word saved a second ago is conversational immediately.
  async reload() {
    await this.refresh();
    const overrides = await this.store.allOverrides();
    this.corpus.applyStore({ words: this.stored, overrides });
    // New cards need Leitner state, and re-seeding drops in-memory progress, so
    // the saved progress goes back on top immediately. Every grade writes to
    // localStorage as it happens, so nothing is lost in between.
    this.leitner.seed();
    this.leitner.restore();
    this.index.rebuild();
    this.onChange();
    this.render();
  }
}
