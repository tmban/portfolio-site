// Loads everything in data/ and joins it into one indexed corpus.
//
// Four files, three of which are source records this build must not modify:
//   words.json         the export from the Ọmụmụ artifact. 100 cards, 54 with a clip.
//   npc-roster.json    the 8 villagers and their profiles.
//   npc-tag-draft.json WHO may say each phrase.
//   phrase-gates.json  written for this build: WHEN, WHO SPEAKS, and WHAT ANSWERS IT.
//   words-extra.json   translated nouns, flagged, never mixed into words.json.
//
// The join key is the exact `igbo` string. Verified 1:1 across all 100 cards at
// build time, and asserted again here so a future re-export that renames a
// phrase fails loudly instead of silently dropping it out of the conversation.

const NFC = (s) => (s || '').normalize('NFC').trim();

async function getJSON(url) {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(`could not load ${url}: ${r.status}`);
  return r.json();
}

// clip.id is a recording id, not a filename. words.json's own `audios` array is
// the export's ordering, and the exporter named the files "Lesson N - <date>"
// with N being that array's 1-based index. Verified against the files: all 12
// dates match in order, and every clip's end timestamp falls inside the duration
// of the file this mapping gives it - lessons 2 and 3 by 0.18s and 0.36s, which
// no other assignment would survive.
function buildAudioMap(audios) {
  const map = new Map();
  audios.forEach((a, i) => {
    map.set(a.id, {
      id: a.id,
      index: i,
      url: `data/audio/audio/Lesson ${i + 1} - ${a.lesson}.x-m4a`,
      lesson: a.lesson,
      name: a.name,
    });
  });
  return map;
}

export async function loadCorpus() {
  const [words, roster, tags, gates, extra] = await Promise.all([
    getJSON('data/words.json'),
    getJSON('data/npc-roster.json'),
    getJSON('data/npc-tag-draft.json'),
    getJSON('data/phrase-gates.json'),
    getJSON('data/words-extra.json'),
  ]);

  const warnings = [];
  const audioMap = buildAudioMap(words.audios || []);

  const tagByIgbo = new Map(tags.map((t) => [NFC(t.igbo), t]));
  const gateByIgbo = new Map((gates.phrases || []).map((g) => [NFC(g.igbo), g]));

  // One entry per word. `source` is the confidence axis from CONCEPT.md; `state`
  // is what the UI renders, and adds the third case - real lesson content whose
  // NPC gating is still an open question.
  const entries = [];
  const byIgbo = new Map();
  const hidden = [];

  for (const card of words.cards) {
    const key = NFC(card.igbo);
    const tag = tagByIgbo.get(key);
    const gate = gateByIgbo.get(key);
    if (!tag) warnings.push(`no npc-tag-draft entry for "${card.igbo}"`);
    if (!gate) warnings.push(`no phrase-gates entry for "${card.igbo}"`);

    // CONCEPT.md: never reuse a stitched two-fragment recording. None of the 54
    // are flagged this way today; this is the check for every future import.
    let clip = card.clip || null;
    if (clip && clip.joined) {
      warnings.push(`"${card.igbo}" has clip.joined - refusing to use it as audio`);
      clip = null;
    }
    // A zero-length span is a card whose timestamps were never set. One exists
    // in the current export (lt693fgk, 0.00 to 0.00). File presence is not audio.
    if (clip && !(clip.end > clip.start)) {
      warnings.push(`"${card.igbo}" has a zero-length clip (${clip.start} to ${clip.end}) - treated as no audio`);
      clip = null;
    }
    const audio = clip ? audioMap.get(clip.id) : null;
    if (clip && !audio) {
      warnings.push(`"${card.igbo}" points at recording ${clip.id}, which is not in words.json audios`);
    }

    // `hidden` removes a card from the game entirely - no dialogue, no journal,
    // no counts - while leaving words.json untouched. Gịnwa is hidden this way
    // by Thomas's call; it is one word in phrase-gates.json to bring back.
    if (gate && gate.use === 'hidden') {
      hidden.push(card.igbo);
      continue;
    }

    const blocked = gate && gate.blocked ? gate.blocked : null;
    const e = {
      id: card.id,
      igbo: card.igbo,
      key,
      english: card.english,
      notes: card.notes || '',
      lesson: card.lesson || '',
      tone: card.tone || '',
      source: 'lesson',
      state: blocked ? 'blocked' : 'lesson',
      blocked,
      // Leitner state travels separately, in leitner.js, so the corpus stays a
      // clean read of the export and progress can never corrupt it.
      seed: { box: card.box | 0, reps: card.reps | 0, lapses: card.lapses | 0, due: card.due || '', seen: card.seen || '' },
      clip: clip && audio ? { ...clip, url: audio.url, lesson: audio.lesson, recordingId: clip.id } : null,
      tag: tag || null,
      gate: gate || null,
    };
    entries.push(e);
    byIgbo.set(key, e);
  }

  for (const card of extra.cards || []) {
    const key = NFC(card.igbo);
    if (byIgbo.has(key)) {
      warnings.push(`words-extra.json duplicates a lesson word: "${card.igbo}" - the lesson one wins`);
      continue;
    }
    const e = {
      id: card.id,
      igbo: card.igbo,
      key,
      english: card.english,
      notes: card.notes || '',
      lesson: '',
      tone: '',
      source: 'translated-unverified',
      state: 'unverified',
      needsCheck: card.needsCheck || '',
      blocked: null,
      seed: { box: 0, reps: 0, lapses: 0, due: '', seen: '' },
      clip: null,
      tag: null,
      gate: { igbo: card.igbo, use: 'naming', role: 'object', zone: 'market', from: 'build' },
    };
    entries.push(e);
    byIgbo.set(key, e);
  }

  // The engine only ever speaks strings that came out of this corpus. Anything a
  // gate file points at must resolve, or a conversation would try to say a line
  // that does not exist.
  for (const g of gates.phrases || []) {
    for (const a of g.answers || []) {
      if (!byIgbo.has(NFC(a))) warnings.push(`phrase-gates: "${g.igbo}" answers with "${a}", which is not a word`);
    }
    for (const a of g.interchangeableWith || []) {
      if (!byIgbo.has(NFC(a))) warnings.push(`phrase-gates: "${g.igbo}" is interchangeable with "${a}", which is not a word`);
    }
  }

  const npcs = roster.map((n) => ({ ...n }));

  const corpus = {
    exported: words.exported,
    entries,
    byIgbo,
    npcs,
    audios: [...audioMap.values()],
    warnings,
    hidden,
    get: (igbo) => byIgbo.get(NFC(igbo)) || null,
    // Recomputed rather than fixed, because the intake UI adds and confirms
    // words at runtime and every count in the HUD reads from here.
    recount() {
      this.counts = {
        total: entries.length,
        lesson: entries.filter((e) => e.source === 'lesson').length,
        unverified: entries.filter((e) => e.source === 'translated-unverified').length,
        blocked: entries.filter((e) => e.state === 'blocked').length,
        withAudio: entries.filter((e) => e.clip).length,
        added: entries.filter((e) => e.userAdded).length,
      };
      return this.counts;
    },
    // Adds or replaces an entry at runtime. Used by the intake UI.
    put(entry) {
      const i = entries.findIndex((e) => e.id === entry.id);
      if (i >= 0) entries[i] = entry; else entries.push(entry);
      byIgbo.set(entry.key, entry);
      this.recount();
      return entry;
    },
    remove(id) {
      const i = entries.findIndex((e) => e.id === id);
      if (i < 0) return false;
      byIgbo.delete(entries[i].key);
      entries.splice(i, 1);
      this.recount();
      return true;
    },
  };
  corpus.recount();

  // Turns a record from the local store into a corpus entry. One function, so a
  // word added tonight is indistinguishable downstream from one that shipped in
  // words.json - which is the whole point: new vocabulary has to be able to
  // enter conversations, not just sit in a list.
  corpus.entryFromStored = (w) => ({
    id: w.id,
    igbo: w.igbo,
    key: NFC(w.igbo),
    english: w.english || '',
    notes: w.notes || '',
    lesson: w.lesson || '',
    tone: w.tone || '',
    source: w.source === 'lesson' ? 'lesson' : 'translated-unverified',
    state: w.source === 'lesson' ? 'lesson' : 'unverified',
    needsCheck: w.needsCheck || '',
    blocked: null,
    userAdded: true,
    seed: { box: 0, reps: 0, lapses: 0, due: '', seen: '' },
    // A user clip points at a recording in IndexedDB rather than at a file on
    // disk. audio.js resolves `store:<id>` through the blob resolver.
    clip: w.clip && w.clip.recordingId && w.clip.end > w.clip.start
      ? { ...w.clip, url: 'store:' + w.clip.recordingId, recordingId: w.clip.recordingId }
      : null,
    tag: {
      genderReq: w.gate?.genderReq ?? null,
      occupationReq: w.gate?.occupationReq ?? null,
      ...(w.gate?.hasChildrenReq ? { hasChildrenReq: true } : {}),
    },
    gate: { igbo: w.igbo, from: 'added-in-game', ...(w.gate || { use: 'vocab' }) },
  });

  // Applies everything in the local store on top of the shipped deck.
  corpus.applyStore = ({ words = [], overrides = [] }) => {
    for (const o of overrides) {
      const e = byIgbo.get(NFC(o.igbo || '')) || entries.find((x) => x.id === o.id);
      if (!e) continue;
      // A confirmation promotes a translated word to lesson-sourced, which is
      // what lets a villager say it. Nothing else about the card changes.
      e.source = 'lesson';
      e.state = e.blocked ? 'blocked' : 'lesson';
      e.confirmedBy = o.confirmedBy;
      e.confirmedAt = o.confirmedAt;
    }
    for (const w of words) {
      if (!w.igbo) continue;
      const existing = byIgbo.get(NFC(w.igbo));
      if (existing && !existing.userAdded) {
        warnings.push(`added word "${w.igbo}" duplicates a shipped card - the shipped one wins`);
        continue;
      }
      corpus.put(corpus.entryFromStored(w));
    }

    // A new REPLY has to be wired into the question it answers, or it exists in
    // the deck and never comes up. The intake form asks which questions it
    // answers; this is the other half, pushing it onto each of those prompts'
    // `answers` lists. Without it, tagging a reply would look like it worked and
    // silently do nothing - the failure mode that is worst to debug later.
    for (const w of words) {
      const to = w.gate && w.gate.answersTo;
      if (!Array.isArray(to) || !to.length) continue;
      for (const promptIgbo of to) {
        const p = byIgbo.get(NFC(promptIgbo));
        if (!p || !p.gate) { warnings.push(`"${w.igbo}" answers "${promptIgbo}", which is not a word`); continue; }
        p.gate.answers = p.gate.answers || [];
        if (!p.gate.answers.includes(w.igbo)) p.gate.answers.push(w.igbo);
      }
    }
    corpus.recount();
  };

  if (warnings.length) console.warn('[corpus]', warnings.length, 'warning(s):\n  ' + warnings.join('\n  '));
  return corpus;
}
