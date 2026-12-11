/**
 * Single source of truth for art direction, world layout and live tunables.
 * Every module reads from here; nothing else is global.
 *
 * UNITS: 1 world unit = 1 metre. +Y is up. The fleet sails toward -Z.
 */
import * as THREE from 'three';

/* ------------------------------------------------------------------ */
/* live tunables (driven by the UI panel + the shot director)           */
/* ------------------------------------------------------------------ */
export const PARAMS = {
  sea: 0.62,          // 0 glassy .. 1 storm
  sunT: 0.30,         // 0 dawn .. 0.5 noon .. 1 dusk  (we live in the low-sun bands)
  // Calibrated with tools/calib.js against the approach shot: 0% clipped,
  // <1% crushed, sky/subject luminance ratio ~2. The sky is authored at ~21
  // radiance units, so a sane exposure lands well below 1.
  exposure: 0.26,
  quality: 'high',    // low | med | high; resolved per device below QUALITY
  // Radiance calibration. sky.js authors the atmosphere in physical-ish units
  // (its SUN_IRRADIANCE is ~21), while three.js lights default to ~1-5. Left
  // unmatched the sky blows to white and every lit surface crushes to black.
  // These two gains bring the direct and ambient terms onto the sky's scale.
  // The PMREM sky environment is the dominant ambient term, so sunGain is the
  // real lever for directional shaping — at 1.0 the frame goes flat and
  // overcast with no rim on the hulls.
  sunGain: 4.0,
  ambGain: 1.6,
  windDir: new THREE.Vector2(0.82, -0.57).normalize(),
  windSpeed: 13.5,    // m/s — drives flags, spray, wave chop
  show: { dragons: true, fleet: true, crew: true, atmos: true, post: true, castle: true, island: true, ship: true },
  cinema: false,
  time: 0,            // seconds of scene time (deterministic, driven by step())
};

/* ssaa, msaa and px are postfx's, stated here instead of being inferred from
   oceanSeg as they used to be (2026-12-10). ssaa is the wanted supersample
   per axis; px caps the supersampled scene buffer in pixels, so a retina
   laptop cannot quietly render 14 MP a frame. high's 6.0 MP leaves the
   1600x900 stills harness at its full 2.0x, so judged frames are unchanged.
   ULTRA (4K shadows, 2.5x supersampling) was removed on 2026-12-11: nothing
   in a browser could run it, and HIGH is now only for the stills harness and
   ?q=high, so the panel offers LOW and MED. */
export const QUALITY = {
  low:   { shadowMap: 1024, oceanSeg: 160, cascades: 2, fleet: 6,  spray: 0.35, clouds: 0.5,  aniso: 4,  ssao: false, taa: false, ssaa: 1.0, msaa: 0, px: 1.2e6 },
  med:   { shadowMap: 2048, oceanSeg: 256, cascades: 3, fleet: 10, spray: 0.7,  clouds: 0.75, aniso: 8,  ssao: false, taa: true,  ssaa: 1.5, msaa: 4, px: 2.6e6 },
  high:  { shadowMap: 3072, oceanSeg: 384, cascades: 4, fleet: 14, spray: 1.0,  clouds: 1.0,  aniso: 16, ssao: true,  taa: true,  ssaa: 2.0, msaa: 4, px: 6.0e6 },
};
export const q = () => QUALITY[PARAMS.quality] || QUALITY.high;

/* The starting tier. HIGH ran at 2-4 fps on an M6 laptop (2026-12-10), and it
   was the default for everyone. Now: ?q= wins; the headless stills harness
   stays on high, so judged frames do not move; everyone else starts on LOW
   (2026-12-11: Thomas found MED very slow on his PC and the tier buttons are
   gone). The governor in main.js steps a device up to MED once if it holds
   ~50 fps at full resolution on LOW, and fits the resolution either way. */
function initialQuality() {
  if (typeof location === 'undefined') return 'high';
  const sp = new URLSearchParams(location.search);
  const want = sp.get('q');
  if (want && QUALITY[want]) return want;
  if (sp.has('headless')) return 'high';
  return 'low';
}
PARAMS.quality = initialQuality();

/* ------------------------------------------------------------------ */
/* world layout — fixed positions every module agrees on                */
/* ------------------------------------------------------------------ */
export const LAYOUT = {
  /** hero longship sits at the origin, bow toward -Z */
  ship: { pos: new THREE.Vector3(0, 0, 0), heading: -Math.PI * 0.02, length: 31, beam: 6.6, freeboard: 1.55 },

  /** Dragonstone: a black volcanic plug rising out of the sea */
  island: {
    centre: new THREE.Vector3(34, 0, -760),
    radius: 430,          // footprint radius of the rock mass at sea level
    plateau: 96,          // height of the castle plateau
    peak: 132,            // highest natural rock
    stacks: 7,            // sea stacks scattered around the base
  },

  /** the keep sits on the plateau; great tower tops out ~205 m above the water */
  castle: {
    origin: new THREE.Vector3(34, 96, -772),
    footprint: 190,
    greatTower: 108,      // above plateau
  },

  /** three dragons wheeling over the keep */
  dragons: [
    { name: 'ashfyre',  wingspan: 34, orbitR: 210, alt: 168, speed: 0.088, phase: 0.00, tilt: 0.16, colour: 0x2e3a3f },
    { name: 'malvarax', wingspan: 41, orbitR: 305, alt: 232, speed: 0.062, phase: 2.30, tilt: -0.11, colour: 0x4a2b22 },
    { name: 'sorrow',   wingspan: 28, orbitR: 148, alt: 296, speed: 0.115, phase: 4.05, tilt: 0.24, colour: 0x33302b },
  ],

  seaLevel: 0,
  horizon: 24000,        // ocean plane extent
  fogNear: 180,
  fogFar: 3400,
};

/* ------------------------------------------------------------------ */
/* palette — cold north-atlantic slate, black volcanic rock, low sun    */
/* ------------------------------------------------------------------ */
export const PALETTE = {
  deepWater:   new THREE.Color(0x0a1418),
  shallowWater:new THREE.Color(0x1c3a3c),
  waterTint:   new THREE.Color(0x2b4a4a),
  foam:        new THREE.Color(0xe8eef0),
  subsurface:  new THREE.Color(0x2f6b5e),

  rockDark:    new THREE.Color(0x1a1a1c),
  rockMid:     new THREE.Color(0x33322f),
  rockLight:   new THREE.Color(0x5a564e),
  lichen:      new THREE.Color(0x4b4d33),
  grass:       new THREE.Color(0x50512f),

  stoneWall:   new THREE.Color(0x4a4844),
  stoneShadow: new THREE.Color(0x24231f),
  slateRoof:   new THREE.Color(0x2a2c30),

  oak:         new THREE.Color(0x4a3421),
  oakLight:    new THREE.Color(0x6d5236),
  pitch:       new THREE.Color(0x141110),
  ironCold:    new THREE.Color(0x4b4e52),
  ironWorn:    new THREE.Color(0x6e6a63),
  brass:       new THREE.Color(0x8a6b34),

  sailCloth:   new THREE.Color(0x9c8a6f),
  sailStripe:  new THREE.Color(0x5e1d18),
  bannerRed:   new THREE.Color(0x6b1a14),
  bannerBlack: new THREE.Color(0x14120f),
  wool:        new THREE.Color(0x4a4238),
  leather:     new THREE.Color(0x3a2a1c),
  fur:         new THREE.Color(0x2b241d),
  skin:        new THREE.Color(0xa8815f),
};

/* ------------------------------------------------------------------ */
/* the sun / sky solve — one function everybody lights from             */
/* ------------------------------------------------------------------ */
const _sun = {
  dir: new THREE.Vector3(),      // direction FROM origin TOWARD the sun (normalised)
  colour: new THREE.Color(),
  intensity: 1,
  ambient: new THREE.Color(),
  ambientIntensity: 1,
  elevationDeg: 0,
  azimuthDeg: 0,
  horizonHaze: new THREE.Color(),
  zenith: new THREE.Color(),
};

/**
 * Maps PARAMS.sunT (0..1) onto a low, raking, cinematic sun.
 * We deliberately never go higher than ~34 deg — a high sun kills the mood.
 */
export function solveSun(t = PARAMS.sunT) {
  // elevation: 1.5deg at the ends, ~34deg in the middle, biased low
  const e = Math.sin(Math.PI * THREE.MathUtils.clamp(t, 0, 1));
  const elev = THREE.MathUtils.lerp(1.5, 34, Math.pow(e, 1.45));
  // azimuth swings from behind-left of the castle round to the right
  const azim = THREE.MathUtils.lerp(-46, 30, t);
  const er = THREE.MathUtils.degToRad(elev), ar = THREE.MathUtils.degToRad(azim);
  // -Z is "toward the castle"; azim rotates around Y from that axis
  _sun.dir.set(Math.sin(ar) * Math.cos(er), Math.sin(er), -Math.cos(ar) * Math.cos(er)).normalize();
  _sun.elevationDeg = elev; _sun.azimuthDeg = azim;

  // warm at the horizon, cool-neutral higher up
  const warm = Math.pow(THREE.MathUtils.clamp(1 - elev / 26, 0, 1), 1.25);
  _sun.colour.setRGB(1.0, THREE.MathUtils.lerp(0.96, 0.60, warm), THREE.MathUtils.lerp(0.92, 0.32, warm));
  _sun.intensity = THREE.MathUtils.lerp(1.5, 4.6, THREE.MathUtils.clamp(elev / 30, 0, 1)) * PARAMS.sunGain;

  _sun.zenith.setRGB(0.14, 0.22, 0.34).lerp(new THREE.Color(0.07, 0.11, 0.19), warm * 0.6);
  _sun.horizonHaze.setRGB(0.62, 0.68, 0.74).lerp(new THREE.Color(0.92, 0.62, 0.40), warm * 0.85);
  _sun.ambient.copy(_sun.zenith).lerp(_sun.horizonHaze, 0.45);
  _sun.ambientIntensity = THREE.MathUtils.lerp(0.85, 1.5, THREE.MathUtils.clamp(elev / 30, 0, 1)) * PARAMS.ambGain;
  return _sun;
}
export const SUN = _sun;
solveSun();

/* ------------------------------------------------------------------ */
/* small shared helpers                                                 */
/* ------------------------------------------------------------------ */
export const lerp = THREE.MathUtils.lerp;
export const clamp = THREE.MathUtils.clamp;
export const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
export const damp = (a, b, l, dt) => THREE.MathUtils.damp(a, b, l, dt);
