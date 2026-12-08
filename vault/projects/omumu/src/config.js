// Every tunable number in the build. 1 world unit = 1 metre.
//
// The five zones are the five from CONCEPT.md and no more. Each exists because
// it has an NPC and a vocabulary set; none is here for scenery. The market sits
// at the origin because it is the crossroads the other four hang off, which is
// also why it takes two NPCs rather than one.

export const WORLD = {
  unit: 'metre',
  // Soft playable bounds. The tree line is drawn just outside these.
  min: { x: -76, z: -70 },
  max: { x: 76, z: 40 },
  groundY: 0,
};

export const ZONES = [
  {
    id: 'family_compound',
    name: 'Family compound',
    igbo: 'Ezinaụlọ',
    centre: { x: -46, z: 4 },
    radius: 20,
    teaches: 'The full greeting chain and the [subject] dị mma frame. Husband, wife and children questions.',
  },
  {
    id: 'market',
    name: 'Market',
    igbo: null,              // the deck has no word for market. Not invented here.
    centre: { x: 0, z: 0 },
    radius: 21,
    teaches: 'Object naming. The two contrasting spouse and children gate tests.',
  },
  {
    id: 'school',
    name: 'School',
    igbo: 'Ụlọ akwụkwọ',
    centre: { x: -26, z: -46 },
    radius: 16,
    teaches: 'Ụlọ akwụkwọ. Present continuous, Ana m.',
  },
  {
    id: 'university',
    name: 'University',
    igbo: 'Mahadum',
    centre: { x: 28, z: -46 },
    radius: 17,
    teaches: 'Mahadum. Future tense, Aga m.',
  },
  {
    id: 'workplace',
    name: 'Workplace',
    igbo: 'Ọrụ',
    // CONCEPT.md records "ụlọ ọrụ = workplace" as confirmed by Thomas on
    // 2026-08-05, but it is not a card in the exported deck. The zone is
    // labelled with the word that IS a card; the compound is surfaced as a note
    // instead so it does not masquerade as deck vocabulary.
    note: 'Ụlọ ọrụ = workplace is confirmed but is not yet a card in the deck.',
    centre: { x: 47, z: 4 },
    radius: 17,
    teaches: 'The ọrụ frame in full, present and future, and Kaọdị na ọrụ.',
  },
];

// A zone only ever shows an Igbo name that came out of the deck. The market has
// none, so it shows none. Inventing a word to fill a label is exactly what the
// source rule in CONCEPT.md forbids.

export const ZONE_BY_ID = Object.fromEntries(ZONES.map((z) => [z.id, z]));

// Where each villager stands. Kept out of npc-roster.json so the roster stays
// the profile record it was exported as, with no scene data mixed into it.
// `face` is the heading in radians the NPC idles at.
export const NPC_PLACEMENT = {
  mama_ngozi: { x: -50, z: 10, face: -0.6 },
  papa_emeka: { x: -43, z: 12, face: -1.9 },
  nnamdi: { x: -47.5, z: -4, face: 0.35 },
  chika: { x: -6, z: 5, face: 2.1 },
  amara: { x: 7, z: -3.5, face: -1.0 },
  kelechi: { x: -26, z: -40, face: 0.1 },
  ijeoma: { x: 28, z: -40, face: 0.0 },
  obinna: { x: 46, z: 8, face: 3.0 },
};

export const PLAYER = {
  // CONCEPT.md, "Player profile (v1 decision)": fixed, unmarried, no children.
  // v2 is where this becomes editable. Nothing reads these yet - in v1 the NPC
  // only ever talks about their OWN family - but they are stated rather than
  // implied so the v2 work has somewhere to start.
  profile: { ageBand: 'adult', gender: 'f', occupation: 'none', hasSpouse: false, hasChildren: false },
  editable: false,

  // Starts INSIDE the family compound, just past its gateway, facing the huts.
  // CONCEPT.md calls it the first stop and the place the dị mma frame gets
  // taught before anything else. The first version spawned just outside the
  // compound wall, which is not the same thing at all.
  spawn: { x: -34, z: 3, face: -1.6 },

  height: 1.74,
  walkSpeed: 4.4,
  runSpeed: 7.6,
  turnRate: 9.0,
  talkRange: 3.2,      // how close before an NPC can be spoken to
  noticeRange: 7.0,    // how close before an NPC turns to look at you
};

export const CAMERA = {
  fov: 46,
  near: 0.1,
  far: 400,
  // Third person, behind and above. Follows with mass rather than snapping,
  // per the house motion rule.
  offset: { back: 8.2, up: 4.6 },
  lookAhead: 2.0,
  lookHeight: 1.5,
  followLag: 4.2,      // higher is tighter

  // Conversation framing. The dialogue panel occupies the bottom of the screen,
  // so aiming at head height puts both figures directly BEHIND it - which is how
  // the first pass rendered: a correct conversation nobody could see.
  // Aiming LOW lifts the subject up the frame. With these numbers the two heads
  // sit around 30% from the top and the panel starts at 56%.
  talkOffset: { back: 5.2, up: 3.0 },
  talkLookHeight: 0.55,
  talkLookAhead: 1.0,
};

// Time of day.
//
// The village now has a clock, and it exists because the language does. Igbo has
// three separate greetings in this deck and they are not interchangeable:
// Ịbọlachi is morning, Ndewo covers the day, Kachifo is night and Kaobo is its
// recorded reply. Without a time of day, two of the four are unusable and the
// game silently teaches that Ndewo is the only greeting there is.
//
// It DEFAULTS TO THE PLAYER'S REAL LOCAL TIME. Playing before breakfast should
// mean greeting people with Ịbọlachi. `T` cycles it when you want to practise a
// different one rather than wait for the sun.
//
// `na` before a time-of-day word was confirmed by Thomas on 2026-08-05, so
// nothing here is held back any more. Note what that does NOT do on its own:
// ụtụtụ, ehihie and abalị are not cards in the exported deck, so the game still
// cannot say them until they arrive from a lesson or are confirmed through the
// intake UI. The rule being settled is what makes adding them safe.
export const DAY = {
  phases: [
    {
      id: 'morning', label: 'Morning', from: 5, to: 11,
      sun: { az: -1.05, alt: 0.30, colour: 0xffd9a8, intensity: 2.15 },
      sky: 0xdfd3ae, fog: 0xe0d3b1, hemi: 1.60, fill: 0.58, exposure: 0.98,
      hemiSky: 0xf6e6c6, hemiGround: 0x7a6949,
    },
    {
      id: 'afternoon', label: 'Afternoon', from: 11, to: 16,
      sun: { az: -0.35, alt: 1.02, colour: 0xfff0d2, intensity: 2.75 },
      sky: 0xd9cfae, fog: 0xdcd0ad, hemi: 1.85, fill: 0.66, exposure: 1.0,
      hemiSky: 0xfaeed4, hemiGround: 0x7f6e4d,
    },
    {
      id: 'evening', label: 'Evening', from: 16, to: 20,
      sun: { az: 0.62, alt: 0.22, colour: 0xffb774, intensity: 2.35 },
      sky: 0xd8c39a, fog: 0xd9c6a4, hemi: 1.55, fill: 0.55, exposure: 0.98,
      hemiSky: 0xf3e0bb, hemiGround: 0x7a6949,
    },
    {
      // Moonlight, not darkness. A language game whose faces you cannot read at
      // night is a language game you stop playing at night, so this is lit for
      // legibility and coloured for the hour rather than the other way round.
      id: 'night', label: 'Night', from: 20, to: 5,
      sun: { az: 1.30, alt: 0.55, colour: 0x8fa6d4, intensity: 0.42 },
      sky: 0x1d2437, fog: 0x27304a, hemi: 0.58, fill: 0.26, exposure: 1.24,
      hemiSky: 0x8ea6d8, hemiGround: 0x2b3040,
    },
  ],
  // How long a transition between phases takes when T is pressed. House motion
  // rule: 0.9s, and nothing snaps.
  crossfadeMs: 900,
};

export const PHASE_BY_ID = Object.fromEntries(DAY.phases.map((p) => [p.id, p]));

// Which phase a wall-clock hour falls in. The night window wraps midnight, which
// is the one case a naive from/to comparison gets wrong.
export function phaseForHour(hour) {
  for (const p of DAY.phases) {
    if (p.from < p.to ? (hour >= p.from && hour < p.to) : (hour >= p.from || hour < p.to)) return p;
  }
  return DAY.phases[1];
}

// House motion rule from studio-guideline.md: reveals ease over 0.9s on
// cubic-bezier(0.22, 1, 0.36, 1) and nothing bounces in.
export const MOTION = {
  revealMs: 900,
  ease: 'cubic-bezier(0.22, 1, 0.36, 1)',
  snapMs: 200,
};

export const QUALITY = {
  shadowMap: 2048,
  maxPixelRatio: 2,
  // Grass and prop instance counts scale down on touch, per the mobile rule.
  scatter: { desktop: 1.0, touch: 0.45 },
};
