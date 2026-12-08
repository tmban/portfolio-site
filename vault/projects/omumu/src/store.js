// Local database for everything added after the original export.
//
// WHY INDEXEDDB AND NOT localStorage. Lesson recordings are 100 to 700 KB each.
// localStorage is a ~5 MB string store, so three lessons would fill it and the
// failure mode is a thrown QuotaExceededError halfway through a save. IndexedDB
// stores Blobs natively, has no practical size limit for this, and is the only
// option that can hold audio at all.
//
// WHAT THIS IS NOT: a server. It is per-browser and per-device. That is a real
// limitation and the answer to it is the export in `wordshop.js`, which produces
// files that go into `data/` and get committed - at which point the words are
// permanent, shared and backed up. Treat this store as the INBOX between a
// lesson and the repo, not as the archive.
//
// Three stores:
//   words       cards added here. Same shape as a corpus entry plus its gate.
//   recordings  imported lesson audio, as Blobs.
//   overrides   changes to cards that came from words.json - currently just
//               confirming a translated word, which never edits the source file.

const DB = 'omumu3d';
const VERSION = 1;

function open() {
  return new Promise((resolve, reject) => {
    if (!self.indexedDB) { reject(new Error('this browser has no IndexedDB')); return; }
    const req = indexedDB.open(DB, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('words')) db.createObjectStore('words', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('recordings')) db.createObjectStore('recordings', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('overrides')) db.createObjectStore('overrides', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx(db, store, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let out;
    try { out = fn(s); } catch (e) { reject(e); return; }
    t.oncomplete = () => resolve(out && out.result !== undefined ? out.result : out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

const rid = (p) => p + Math.random().toString(36).slice(2, 10);

export class Store {
  constructor() { this.db = null; this.ready = false; }

  async init() {
    try {
      this.db = await open();
      this.ready = true;
    } catch (e) {
      // A private window or a locked-down browser can refuse IndexedDB. The game
      // still runs on the shipped deck; only the intake is unavailable, and it
      // says so rather than throwing somewhere unrelated later.
      console.warn('[store] local database unavailable, word intake is read-only:', e.message);
      this.ready = false;
    }
    return this.ready;
  }

  async allWords() { return this.ready ? tx(this.db, 'words', 'readonly', (s) => s.getAll()) : []; }
  async allRecordings() { return this.ready ? tx(this.db, 'recordings', 'readonly', (s) => s.getAll()) : []; }
  async allOverrides() { return this.ready ? tx(this.db, 'overrides', 'readonly', (s) => s.getAll()) : []; }

  async putWord(word) {
    if (!this.ready) throw new Error('local database unavailable');
    const rec = { ...word, id: word.id || rid('u-'), updated: new Date().toISOString() };
    await tx(this.db, 'words', 'readwrite', (s) => s.put(rec));
    return rec;
  }

  async deleteWord(id) {
    if (!this.ready) return false;
    await tx(this.db, 'words', 'readwrite', (s) => s.delete(id));
    return true;
  }

  async putRecording({ name, lesson, blob, duration }) {
    if (!this.ready) throw new Error('local database unavailable');
    const rec = { id: rid('r-'), name, lesson, blob, duration, added: new Date().toISOString() };
    await tx(this.db, 'recordings', 'readwrite', (s) => s.put(rec));
    return rec;
  }

  async deleteRecording(id) {
    if (!this.ready) return false;
    await tx(this.db, 'recordings', 'readwrite', (s) => s.delete(id));
    return true;
  }

  // Confirming a translated word never edits words.json or words-extra.json. It
  // writes an override keyed by card id, which is applied on load. That keeps
  // the source files exactly as they were exported and makes the confirmation
  // itself a reviewable record rather than a silent edit.
  async confirm(id, by = 'Thomas') {
    if (!this.ready) throw new Error('local database unavailable');
    const rec = { id, source: 'lesson', confirmedBy: by, confirmedAt: new Date().toISOString() };
    await tx(this.db, 'overrides', 'readwrite', (s) => s.put(rec));
    return rec;
  }

  async unconfirm(id) {
    if (!this.ready) return false;
    await tx(this.db, 'overrides', 'readwrite', (s) => s.delete(id));
    return true;
  }

  // Rough size, so the UI can say how much is sitting in the inbox rather than
  // in the repo.
  async usage() {
    if (!navigator.storage || !navigator.storage.estimate) return null;
    const e = await navigator.storage.estimate();
    return { usedMB: +(e.usage / 1048576).toFixed(1), quotaMB: +(e.quota / 1048576).toFixed(0) };
  }
}
