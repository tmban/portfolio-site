// Clip playback out of the 12 whole lesson recordings.
//
// Two decisions here, both from CONCEPT.md rather than from convenience:
//
// 1. WEB AUDIO, NOT <audio>. Each card is a start/end timestamp into a lesson
//    file, so playback needs a precise offset and a precise duration.
//    AudioBufferSourceNode.start(when, offset, duration) gives both exactly;
//    seeking an <audio> element and polling timeupdate to stop it does not, and
//    would clip the head or run into the next word. decodeAudioData also ignores
//    the Content-Type entirely, which matters because the exported files carry
//    the extension .x-m4a and a host that does not know it sends octet-stream.
//
// 2. NOTHING IS EVER ASSEMBLED. Igbo pitch shifts at word junctions, so recorded
//    fragments cannot be spliced into new sentences. This module plays exactly
//    one recorded span per call and has no API for concatenating two. If a line
//    has no clip it stays silent and says so, which is the honest state.
//
// The 12 lesson files total ~4.3 MB. They are fetched on demand, once each, and
// the decoded buffers are cached for the session.

const LEAD = 0.06;   // a small head so a word does not start mid-attack
const TAIL = 0.08;   // and a small tail so it does not cut its own release

export class Audio {
  constructor() {
    this.ctx = null;
    this.buffers = new Map();   // url -> AudioBuffer
    this.pending = new Map();   // url -> Promise<AudioBuffer>
    this.current = null;        // the one playing source, so a new play stops it
    this.failed = new Map();    // url -> Error, so a broken file reports once
    this.onState = () => {};
    // Set by main.js. Resolves a `store:<id>` url to a Blob from IndexedDB.
    this.blobResolver = null;
  }

  // Decode a Blob without going through the cache, for the intake UI's preview
  // and to read a duration before anything is saved.
  async decodeBlob(blob) {
    this.unlock();
    const bytes = await blob.arrayBuffer();
    return this.ctx.decodeAudioData(bytes);
  }

  // Play an arbitrary span of an already-decoded buffer. The intake UI needs
  // this to audition a clip before it is attached to a word.
  playBuffer(buf, from, to) {
    if (!this.unlock() || !buf) return 'no-context';
    const a = Math.max(0, Math.min(buf.duration, from));
    const b = Math.max(a, Math.min(buf.duration, to));
    if (!(b > a)) return 'no-clip';
    this.stop();
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.ctx.destination);
    src.start(this.ctx.currentTime, a, b - a);
    src.onended = () => { if (this.current === src) this.current = null; };
    this.current = src;
    return 'playing';
  }

  // Browsers will not start an AudioContext without a gesture. Called from the
  // first click or keypress in main.js rather than at load.
  unlock() {
    if (!this.ctx) {
      const C = window.AudioContext || window.webkitAudioContext;
      if (!C) return false;
      this.ctx = new C();
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return true;
  }

  get ready() { return !!this.ctx && this.ctx.state === 'running'; }

  async load(url) {
    if (this.buffers.has(url)) return this.buffers.get(url);
    if (this.failed.has(url)) throw this.failed.get(url);
    if (this.pending.has(url)) return this.pending.get(url);

    const p = (async () => {
      let bytes;
      if (url.startsWith('store:')) {
        // A recording imported through the intake UI lives in IndexedDB as a
        // Blob, not on disk. Same decode path from here on, so a word recorded
        // last night plays exactly like one that shipped.
        if (!this.blobResolver) throw new Error('no blob resolver for ' + url);
        const blob = await this.blobResolver(url.slice(6));
        if (!blob) throw new Error('recording not found: ' + url);
        bytes = await blob.arrayBuffer();
      } else {
        const res = await fetch(url, { cache: 'force-cache' });
        if (!res.ok) throw new Error(`audio ${res.status} for ${url}`);
        bytes = await res.arrayBuffer();
      }
      // decodeAudioData is callback-style on older Safari; the promise form is
      // fine everywhere this runs, but it rejects with a bare DOMException that
      // names nothing, so the url is re-attached.
      const buf = await this.ctx.decodeAudioData(bytes).catch((e) => {
        throw new Error(`could not decode ${url}: ${e && e.message ? e.message : e}`);
      });
      this.buffers.set(url, buf);
      this.pending.delete(url);
      return buf;
    })();

    this.pending.set(url, p);
    p.catch((e) => { this.failed.set(url, e); this.pending.delete(url); });
    return p;
  }

  stop() {
    if (this.current) {
      try { this.current.stop(); } catch (_) { /* already ended */ }
      this.current = null;
    }
    this.onState({ playing: false });
  }

  // entry is a corpus entry. Returns a status string rather than throwing, since
  // "this line has no recording yet" is a normal state the UI has to show.
  async play(entry) {
    if (!entry) return 'none';
    if (!entry.clip) return 'no-clip';
    if (!this.unlock()) return 'no-context';

    const { url, start, end } = entry.clip;
    let buf;
    try {
      buf = await this.load(url);
    } catch (e) {
      console.warn('[audio]', e.message);
      return 'error';
    }

    // The stored timestamps are the word's own span. The lead and tail are
    // padding for playback only and are clamped to the file, never assumed.
    const from = Math.max(0, start - LEAD);
    const to = Math.min(buf.duration, end + TAIL);
    const dur = to - from;
    if (!(dur > 0)) return 'no-clip';

    this.stop();
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const gain = this.ctx.createGain();
    // A short fade at both ends. Cutting an AAC buffer mid-waveform clicks, and
    // a click on a language recording reads as a recording defect.
    const t0 = this.ctx.currentTime;
    gain.gain.setValueAtTime(0, t0);
    gain.gain.linearRampToValueAtTime(1, t0 + 0.015);
    gain.gain.setValueAtTime(1, t0 + Math.max(0.02, dur - 0.05));
    gain.gain.linearRampToValueAtTime(0, t0 + dur);
    src.connect(gain).connect(this.ctx.destination);
    src.start(t0, from, dur);
    src.onended = () => { if (this.current === src) { this.current = null; this.onState({ playing: false }); } };
    this.current = src;
    this.onState({ playing: true, entry, ms: dur * 1000 });
    return 'playing';
  }

  // Warms the recordings a zone's NPCs will need, so the first line of a
  // conversation is not preceded by a 400 KB fetch.
  prefetch(entries) {
    if (!this.ctx) return;
    const urls = new Set(entries.filter((e) => e && e.clip).map((e) => e.clip.url));
    for (const u of urls) this.load(u).catch(() => { /* reported on use */ });
  }
}
