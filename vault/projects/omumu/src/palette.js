// Colour in one place. Two separate systems, deliberately kept apart:
//
//   UI    - the studio's own tokens from _studio/studio-guideline.md. This is a
//           personal project so there is no branding on it, but the token set is
//           the house standard and it happens to suit the subject: warm cream on
//           ink, orange used sparingly.
//   SCENE - the village's own grade. Warm laterite earth, ochre and lime walls,
//           thatch, corrugated roofing, late-afternoon sun. Nothing here is a
//           studio token; per A1 the interior grade of a scene flexes to its brief.
//
// STATE flags carry the source/confidence distinction from CONCEPT.md and must
// stay visually separable from each other AND from the orange accent, because
// "this is an accent" and "this is not verified" cannot look alike.

export const UI = {
  primary: '#C8CCBF',   // fill / display only, never body text on light
  ink: '#0A0A0A',
  charcoal: '#211C17',
  inkSoft: '#5A544E',
  cream: '#F4ECDD',
  creamLt: '#FBF5EA',
  line: '#E3D9C6',
};

// Three states a piece of vocabulary can be in. See CONCEPT.md "Filling noun
// gaps by translation" and the open-questions list.
export const STATE = {
  // Recorded from a real lesson. Full confidence. Solid card, cream.
  lesson: { key: 'lesson', label: 'LESSON', colour: '#3F7D58', tint: '#EAF2EC' },
  // Translated to fill a gap, never checked by a native speaker. Igbo is tonal
  // and a translation without that check can be subtly wrong, so this can never
  // render with the same confidence as a lesson word. Dashed ochre.
  unverified: { key: 'unverified', label: 'UNVERIFIED', colour: '#B8873B', tint: '#F6EEDC' },
  // Real lesson content whose NPC-profile gating is still an open question. The
  // WORD is fine; what is unknown is who may say it. Held out of dialogue until
  // answered rather than guessed at. Distinct again: violet, solid, struck.
  blocked: { key: 'blocked', label: 'AWAITING ANSWER', colour: '#6E5AA8', tint: '#EFEBF7' },
};

export const SCENE = {
  sky: 0xd8c39a,
  fog: 0xd9c6a4,

  earth: 0xa9743f,
  path: 0xc9a678,
  grass: 0x6e8f4e,
  grassDark: 0x5b7a41,

  wallOchre: 0xd8ae74,
  wallLime: 0xe6dcc4,
  wallClay: 0xc08b5c,
  wallBlue: 0x8fa7ac,

  thatch: 0xb89152,
  thatchDark: 0x96733d,
  roofTin: 0x9aa2a0,
  roofTinRust: 0x8c6a4f,

  timber: 0x6b4c31,
  timberDark: 0x4c3623,

  foliage: 0x4f7a3a,
  foliageLt: 0x6a9a4a,
  trunk: 0x6a4a30,

  cloth: [0xc8452f, 0xe0a02a, 0x2f6f8f, 0x4f8f5f, 0x8a4f8f, 0xd4772f],
};

// Skin tones, kept as a small deliberate range rather than a random hue. Six
// values so eight NPCs plus the player do not read as one family.
export const SKIN = [0x8d5a3b, 0x7a4a2f, 0x62381f, 0x9c6a45, 0x53301c, 0x87543a];

// Hair. Elders get grey, everyone else near-black with a warm lean.
export const HAIR = { dark: 0x181210, mid: 0x2a1e18, grey: 0x9b958c, greyDark: 0x6f6963 };

export function hexToCss(h) {
  return '#' + h.toString(16).padStart(6, '0');
}
