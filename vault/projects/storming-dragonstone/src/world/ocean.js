/**
 * OCEAN — the black northern sea.
 *
 * Four things carry this surface:
 *   1. A concentric polar LOD disc centred on the camera. Radial spacing grows
 *      geometrically so the bow wave is resolved at ~0.3 m while the sheet still
 *      reaches past the true horizon. It is ONE welded mesh, so there is no LOD
 *      seam to hide, and per-ring angular jitter breaks the spokes so the
 *      specular never bands.
 *   2. Beer-Lambert absorption. Troughs look through metres of water and go
 *      near-black; thin backlit crests transmit and glow. Everything you see in
 *      the mid-tones is reflected sky, not body colour — that is why real sea
 *      reads as dark with a bright road through it.
 *   3. A persistent foam field simulated in a camera-following world-space
 *      buffer. Crest foam is born from the Gerstner jacobian, then decays,
 *      advects downwind and leaves a residual tail behind the crest instead of
 *      flickering per frame. Ships stamp into the same buffer via addWake().
 *   4. An atmosphere that is shared with the sky. The far ocean converges on the
 *      exact colour the sky dome paints at the horizon in that direction, so
 *      there is no line where one ends and the other starts.
 *
 * Displacement comes from gerstner() in core/waves.js and nowhere else — hulls
 * float on the same maths the shader draws.
 */
import * as THREE from 'three';
import { GLSL_NOISE, rng } from '../core/noise.js';
import {
  GLSL_WAVES, waveUniformArray, seaScale, seaHeight, seaNormal, seaBreak,
} from '../core/waves.js';
import { PARAMS, PALETTE, SUN, LAYOUT, q, clamp } from '../core/params.js';
import { paint, heightToNormal, toTexture } from '../core/textures.js';

const MAX_TRACKS = 26;          // one per hull, not one per stamp
const TRACK_R = 42;             // metres: bow and stern stamps of one hull must merge
const TWO_PI = Math.PI * 2;

/* ------------------------------------------------------------------ */
/* geometry — concentric LOD disc                                       */
/* ------------------------------------------------------------------ */

/**
 * A polar disc whose radial spacing is max(minSp, r * K) and whose ANGULAR
 * count doubles outward until it saturates. One mesh, fully welded: no cracks,
 * no popping, no stitching skirts.
 *
 * The previous builder used ONE angular count for every ring, and that spent
 * the budget in the wrong place. Measured: 672 segments at r = 10 m is a vertex
 * every 0.093 m around a circle whose radial cell was 0.30 m — 3:1 slivers —
 * and roughly a third of 464 k triangles sat inside a 30 m puddle nobody is
 * looking at, while the 100 m - 2 km band the frame actually lives in got
 * 0.54 degree triangles.
 *
 * Angular resolution is the one that matters at range, because the view is
 * grazing. A radial cell 30 m long at 800 m is a third of a pixel tall and is
 * therefore free; an angular cell subtends 2*pi/nAng radians NO MATTER how far
 * away it is, so it is the same size on screen at 40 m and at 4 km. Hence: few
 * segments near the centre, the full count past ~90 m, and the ratio between
 * consecutive rings is always exactly 2 so the change is a zipper — every edge
 * shared by exactly two triangles, no T-junctions, no cracks.
 */
function buildDisc(nAngMax, nAngMin, nRad, rMax, minSp) {
  // solve the growth rate that lands ring nRad exactly on rMax
  let lo = 1e-4, hi = 1.0, K = 0.03;
  const reach = (k) => { let r = 0; for (let j = 0; j < nRad; j++) r += Math.max(minSp, r * k); return r; };
  for (let it = 0; it < 64; it++) { K = (lo + hi) * 0.5; if (reach(K) < rMax) lo = K; else hi = K; }

  const radii = new Float64Array(nRad + 1);
  for (let j = 1; j <= nRad; j++) radii[j] = radii[j - 1] + Math.max(minSp, radii[j - 1] * K);
  const fix = rMax / radii[nRad];
  for (let j = 1; j <= nRad; j++) radii[j] *= fix;

  // segments per ring: enough that the arc between neighbours is no longer than
  // the finest radial cell, doubling only, never coarsening outward
  const cnt = new Int32Array(nRad + 1);
  let prevN = nAngMin;
  for (let k = 1; k <= nRad; k++) {
    let n = nAngMin;
    while (n < nAngMax && (TWO_PI * radii[k]) / n > minSp * 1.25) n *= 2;
    cnt[k] = Math.max(n, prevN);
    prevN = cnt[k];
  }

  const off = new Int32Array(nRad + 2);
  off[1] = 1;                                   // vertex 0 is the centre
  for (let k = 1; k <= nRad; k++) off[k + 1] = off[k] + cnt[k];
  const nVerts = off[nRad + 1];

  const R = rng(0x0cea11);
  const pos = new Float32Array(nVerts * 3);
  const GOLD = 2.39996323; // golden angle, in radians

  let p = 3; // vertex 0 is the centre, already (0,0,0)
  for (let k = 1; k <= nRad; k++) {
    const n = cnt[k];
    const dAng = TWO_PI / n;
    const r = radii[k];
    const cell = radii[k] - radii[k - 1];
    // Offset each ring by an irrational fraction of ONE angular cell. The point
    // is to stop the vertices lining up into radial spokes, which band the
    // specular; taking the golden angle modulo dAng gives an offset sequence
    // that never repeats while staying inside a cell. It has to stay inside a
    // cell for the zipper too: a spin bigger than one cell would make the
    // angular walk below non-monotonic and fold triangles over each other.
    const spin = (GOLD * k) % dAng;
    for (let i = 0; i < n; i++) {
      const a = i * dAng + spin + (R() - 0.5) * dAng * 0.34;
      const rr = r + (R() - 0.5) * cell * 0.34;
      pos[p++] = Math.cos(a) * rr;
      pos[p++] = 0;
      pos[p++] = Math.sin(a) * rr;
    }
  }

  let nTri = cnt[1];
  for (let k = 1; k < nRad; k++) nTri += cnt[k] === cnt[k + 1] ? cnt[k] * 2 : cnt[k] + cnt[k + 1];
  const idx = nVerts > 65535 ? new Uint32Array(nTri * 3) : new Uint16Array(nTri * 3);
  let t = 0;
  const vid = (k, i) => off[k] + (i % cnt[k]);
  for (let i = 0; i < cnt[1]; i++) { idx[t++] = 0; idx[t++] = vid(1, i + 1); idx[t++] = vid(1, i); }
  for (let k = 1; k < nRad; k++) {
    const nA = cnt[k], nB = cnt[k + 1];
    if (nA === nB) {
      for (let i = 0; i < nA; i++) {
        const a = vid(k, i), b = vid(k, i + 1), c = vid(k + 1, i), d = vid(k + 1, i + 1);
        idx[t++] = a; idx[t++] = d; idx[t++] = c;
        idx[t++] = a; idx[t++] = b; idx[t++] = d;
      }
    } else {
      // Zipper. Walk both loops in normalised angle; the live edge is always
      // (A_i, B_j), and each step closes it with one triangle and advances
      // whichever loop is behind. nA + nB triangles, every internal edge used
      // twice, so the sheet is watertight even though the two rings have
      // different counts and different jitter.
      let i = 0, j = 0;
      while (i < nA || j < nB) {
        const advanceA = j >= nB || (i < nA && (i + 1) / nA <= (j + 1) / nB);
        if (advanceA) { idx[t++] = vid(k, i); idx[t++] = vid(k, i + 1); idx[t++] = vid(k + 1, j); i++; }
        else { idx[t++] = vid(k, i); idx[t++] = vid(k + 1, j + 1); idx[t++] = vid(k + 1, j); j++; }
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), rMax * 1.2);
  // effective spacing also has an angular floor — the shader needs both to pick LOD
  geo.userData.minSp = minSp;
  geo.userData.growK = Math.max(K, TWO_PI / nAngMax);
  geo.userData.tris = nTri;
  return geo;
}

/* ------------------------------------------------------------------ */
/* procedural maps                                                      */
/* ------------------------------------------------------------------ */

/** perfectly tiling multi-directional chop, as a sum of integer-frequency waves */
function chopComponents(seed, count, fMin, fMax, slope) {
  const R = rng(seed);
  const out = [];
  let guard = 0;
  while (out.length < count && guard++ < count * 60) {
    const fx = R.i(-fMax, fMax), fy = R.i(-fMax, fMax);
    const m = Math.hypot(fx, fy);
    if (m < fMin || m > fMax) continue;
    // Bias energy toward the prevailing wind axis, like a real fetch spectrum.
    // MEASURED, and this was one of four stacked anisotropies: 0.42 + 0.58cos^2
    // is a 2.4:1 spectral bias, and multiplied by the segment field's 4.6:1, the
    // ensemble field's 2.5:1 and the glitter field's 4.2:1 the mid-ground came
    // out combed at roughly 10:1 — parallel filaments 400 px long with no closed
    // cells anywhere. Real wind chop is about 2:1 overall, so each of the four
    // has to sit near 1.3-1.6:1. 1.47:1 here.
    const dirw = 0.68 + 0.32 * Math.pow(Math.abs((fx * 0.82 + fy * -0.57) / m), 2.0);
    out.push({ fx, fy, a: Math.pow(m, -slope) * dirw, ph: R.f(0, TWO_PI) });
  }
  let s = 0; for (const c of out) s += c.a;
  for (const c of out) c.a /= s;
  return out;
}
const evalComps = (comps, u, v) => {
  let h = 0;
  for (let i = 0; i < comps.length; i++) {
    const c = comps[i];
    h += c.a * Math.sin(TWO_PI * (c.fx * u + c.fy * v) + c.ph);
  }
  return h;
};

/** periodic worley F1 — bubbles and foam cells that tile */
function pworley(x, y, cells, seed) {
  const xi = Math.floor(x), yi = Math.floor(y);
  let best = 1e9;
  for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
    const cx = xi + i, cy = yi + j;
    const wx = ((cx % cells) + cells) % cells, wy = ((cy % cells) + cells) % cells;
    let h = Math.sin(wx * 127.1 + wy * 311.7 + seed * 74.7) * 43758.5453;
    const px = cx + (h - Math.floor(h));
    h = Math.sin(wx * 269.5 + wy * 183.3 + seed * 51.3) * 43758.5453;
    const py = cy + (h - Math.floor(h));
    const d = (px - x) * (px - x) + (py - y) * (py - y);
    if (d < best) best = d;
  }
  return Math.sqrt(best);
}

const _detailTex = {};
/**
 * Chop normal map. TWO independent maps are generated, not one, and the four
 * shader taps alternate between them.
 *
 * Measured on the previous build: horizontal autocorrelation of the bow frame's
 * mid-ground, after removing a 61 px trend, had a secondary peak of r = 0.46 at
 * lag 53 px, where the reference plates measure 0.26-0.28. The cause was not the
 * map's band-limiting, it was that four taps at /53, /19, /6.30 and /2.05 were
 * four samples of ONE 512-squared texture and 19.0 / 6.30 = 3.016 — a 3:1 scale
 * ratio between two samples of the same periodic function, whose beat lands
 * exactly on the measured lag. Two maps break the correlation outright: taps 1
 * and 3 share map A at a scale ratio of 8.79, taps 2 and 4 share map B at 8.61,
 * and neither ratio is near an integer.
 */
function detailNormalTexture(seed = 0x5eac, size = 512) {
  if (_detailTex[seed]) return _detailTex[seed];
  // The band used to start at 1.2 cycles per tile with a -1.42 slope. Measured,
  // that put 28% of the whole spectrum below 3 cycles and left one component at
  // amplitude 0.130 sitting at 2.8 cycles — a single ridge a third of a tile
  // wide. Sampled at 19 m and 6.3 m under two different rotations, those two
  // ridges beat into the diagonal cross-hatch that read as a woven, obviously
  // tiled mid-ground.
  //
  // Band-limiting to 3.6..30 cycles with a near-flat slope leaves NOTHING larger
  // than a quarter tile, so there is no feature big enough to recognise when the
  // tile repeats. The shader already covers 2 m to 53 m with four taps, so the
  // texture only has to carry one band, not the whole spectrum. Slope energy is
  // preserved: the measured gradient rms went up 1.31x, so the sobel strength
  // comes down by the same factor and the water is exactly as rough as before.
  // AND THE BAND ITSELF WAS TWO DECADES WIDE, WHICH IS THE REAL CAUSE OF THE
  // SCREEN-CONSTANT STIPPLE.
  //
  // 3.6..30 cycles per tile with a 0.62 height slope means the SLOPE spectrum
  // (height differentiated, so multiplied by f) goes as f^0.38 — RISING. The
  // map's dominant feature is therefore tile/30, not the tile/10 the shader's
  // LOD windows were written against, and every tap was carrying detail three
  // times finer than the window it was retired on. Rendered with uChop forced
  // to zero the mid-ground is smooth olive; with it on it is a 1 px binary
  // stipple. That is the whole of the "feature size does not change with
  // distance" blocker.
  //
  // The shader has FIVE taps covering 1.7 m to 47 m, so each map only has to
  // carry ~one octave — the neighbours cover the rest. 3.5..13 cycles with a
  // 1.05 slope gives a near-flat SLOPE spectrum across a 3.7:1 band whose
  // dominant feature is tile/8 to tile/13, which is what the windows assume.
  // The low end is unchanged, so nothing gets big enough to make the tile
  // recognisable — the de-periodisation work is untouched.
  const comps = chopComponents(seed, 56, 3.5, 13, 1.05);
  const h = paint(size, (x, y, u, v) => {
    let a = evalComps(comps, u, v) * 3.1;
    // real chop has sharp crests and rounded troughs — bias the profile
    a = Math.sign(a) * Math.pow(Math.min(Math.abs(a), 3.0), 0.80);
    return clamp(0.5 + a * 0.30, 0, 1);
  });
  // Normalise the map's SLOPE energy rather than its sobel gain. A narrower
  // band carries less gradient for the same height amplitude, so a fixed
  // strength would have quietly flattened the sea by a third every time the
  // spectrum was retuned. Measuring the mean sobel magnitude and solving for
  // the strength that hits a fixed target makes the map's roughness invariant
  // to the band, which is the only way the shader's amp constants stay valid.
  const px = h.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, size, size).data;
  const at = (x, y) => px[(((y + size) % size) * size + ((x + size) % size)) * 4] / 255;
  let gsum = 0;
  for (let y = 0; y < size; y += 2) for (let x = 0; x < size; x += 2) {
    const dx = (at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1)) - (at(x - 1, y - 1) + 2 * at(x - 1, y) + at(x - 1, y + 1));
    const dy = (at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1)) - (at(x - 1, y - 1) + 2 * at(x, y - 1) + at(x + 1, y - 1));
    gsum += Math.hypot(dx, dy);
  }
  const gMean = gsum / ((size / 2) * (size / 2));
  // 0.2763 is the old map's measured mean sobel (0.1535) times its authored
  // strength (1.80), so the shader's amp constants keep exactly the meaning
  // they were tuned with. The narrower band reaches it at ~3.45.
  const strength = clamp(0.2763 / Math.max(gMean, 1e-4), 0.5, 12.0);
  _detailTex[seed] = toTexture(heightToNormal(h, strength), { repeat: 1 });
  return _detailTex[seed];
}

let _foamTex = null;
function foamTexture(size = 512) {
  if (_foamTex) return _foamTex;
  // fMin was 1.0 with a -1.05 slope, which put roughly nine times more energy in
  // the single lowest component than in the rest of the band combined: one blob
  // per tile. Sampled at 0.021 world scale that blob IS the 48 m repeat people
  // were seeing. A flat-ish spectrum starting at 2.6 has no dominant feature, so
  // the tile has nothing large enough to recognise when it repeats.
  const ragged = chopComponents(0xf0a3, 34, 2.6, 12, 0.62);
  const c = paint(size, (x, y, u, v) => {
    // R: ragged patch mask, stretched downwind so foam reads as streaks
    const r = clamp(0.5 + evalComps(ragged, u * 0.55 + v * 0.30, v) * 5.2, 0, 1);
    // G: medium clumps
    const g = clamp(1.0 - pworley(u * 17, v * 17, 17, 3) * 1.32, 0, 1);
    // B: fine bubbles — the tight cells that stop foam reading as flat paint,
    // and the sparse spikes the sun glitter is shattered with
    const b = clamp(1.0 - pworley(u * 62, v * 62, 62, 11) * 2.2, 0, 1);
    return [Math.pow(r, 0.85), g, Math.pow(b, 0.8)];
  });
  _foamTex = toTexture(c, { repeat: 1 });
  return _foamTex;
}

/* ------------------------------------------------------------------ */
/* shared GLSL                                                          */
/* ------------------------------------------------------------------ */

/**
 * The sky, as three radiance knots sampled every frame from sky.js itself.
 *
 * This used to interpolate PALETTE-ish art-direction colours (SUN.horizonHaze /
 * SUN.zenith, both around 0.6) while the specular term was driven by
 * SUN.intensity (~18). Sky and sun were therefore on scales a factor of ~12
 * apart inside one shader: the reflected sky came out two stops under the real
 * dome, so the sea sat visibly darker than the atmosphere it is supposedly
 * mirroring, and the sun road — measured against that too-dark sea — had to be
 * clamped, which is what flattened it into a sheet.
 *
 * uHaze / uSkyMid / uZenith now hold true radiance at 0 deg, ~20 deg and the
 * zenith. Three knots rather than two because Rayleigh keeps blue bright far
 * higher up the dome than red, which a single mix cannot express.
 */
const GLSL_SKY = /* glsl */`
uniform vec3 uZenith, uSkyMid, uHaze, uSunCol, uSunDir;
uniform float uSunI;
/**
 * The dome WITHOUT the two azimuthal sun terms.
 *
 * Anything that asks "how bright is the sky in this direction, on average"
 * has to use this one, and the horizon fog target is the clearest case.
 * skyDome() is sampled at up = 0.010 for the fog, which is precisely where
 * pow(sd,1.7)*(1.0 - up) peaks, so along the sun azimuth the fog target came
 * out brighter than the sky drawn at ANY elevation above it. A blend toward a
 * target brighter than the sky is a painted stripe, and no amount of tuning
 * the blend fraction removes it — the target itself has to come down.
 */
vec3 skyDomeNoSun(vec3 d){
  d = normalize(d);
  float up = clamp(d.y, 0.0, 1.0);
  return max(up < 0.35 ? mix(uHaze, uSkyMid, up * 2.857142)
                       : mix(uSkyMid, uZenith, (up - 0.35) * 1.538461), 0.0);
}
vec3 skyDome(vec3 d, float disc){
  vec3 col = skyDomeNoSun(d);
  d = normalize(d);
  float up = clamp(d.y, 0.0, 1.0);
  float sd = max(dot(d, uSunDir), 0.0);
  // azimuthal warmth around the sun, as a fraction of the local sky level
  col += uSunCol * pow(sd, 5.0) * 0.14 * (uHaze.r + uHaze.g);
  col += uSunCol * pow(sd, 1.7) * 0.05 * (1.0 - up) * (uHaze.r + uHaze.g);
  col += uSunCol * pow(sd, 380.0) * uSunI * disc;
  return max(col, 0.0);
}`;

/** signed distance to the island shoreline, metres. <0 is rock. */
const GLSL_SHORE = /* glsl */`
uniform vec3 uIslandC;
uniform float uIslandR, uIslandPeak, uIslandOn;
uniform sampler2D uShoreTex;
uniform vec4 uShoreRect;      // originX, originZ, span, on
float shoreDist(vec2 p){
  vec2 d = p - uIslandC.xz;
  float r = length(d);
  if (r > uIslandR * 2.4) return r - uIslandR;      // cheap early out, far field
  if (uShoreRect.w > 0.5) {
    vec2 uv = (p - uShoreRect.xy) / uShoreRect.z + 0.5;
    if (uv.x > 0.002 && uv.x < 0.998 && uv.y > 0.002 && uv.y < 0.998)
      return (texture2D(uShoreTex, uv).r - 0.5) * uShoreRect.z;
  }
  vec2 dn = d / max(r, 1e-4);
  float wob = fbm(vec3(dn * 2.05, 0.0), 4) * 0.5 + fbm(vec3(dn * 6.3, 11.0), 3) * 0.22;
  return r - uIslandR * (0.88 + 0.30 * wob);
}`;

/* ------------------------------------------------------------------ */
/* build                                                                */
/* ------------------------------------------------------------------ */
export async function build(ctx) {
  const { renderer, camera, scene } = ctx;
  const qual = ctx.quality || q();

  /* ---------- wave uniform tables (shared by surface + foam sim) ---------- */
  const flat = waveUniformArray();
  const uWaveA = { value: flat.filter((_, i) => i % 2 === 0) };
  const uWaveB = { value: flat.filter((_, i) => i % 2 === 1) };

  /* ---------- foam simulation buffer ---------- */
  // 1024 over a 1700 m span is 1.66 m per texel, and a 14 m beam therefore got
  // eight texels to draw a bow cushion in — which is why every mid-ground hull
  // showed a white RING at the waterline instead of a crescent shoved ahead of
  // the stem. 1536 buys 1.11 m/texel for 2.25x the sim fill, and keeps the
  // buffer's 850 m reach, which halving the span would have thrown away.
  const SIM_RES = { low: 512, med: 768, high: 1536 }[PARAMS.quality] || 1536;
  const SIM_SPAN = 1700;              // metres covered by the buffer
  const rtOpts = {
    format: THREE.RGBAFormat,
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
    depthBuffer: false,
    stencilBuffer: false,
    generateMipmaps: false,
  };
  let rtA, rtB;
  try {
    rtA = new THREE.WebGLRenderTarget(SIM_RES, SIM_RES, rtOpts);
    rtB = new THREE.WebGLRenderTarget(SIM_RES, SIM_RES, rtOpts);
  } catch (e) {
    rtOpts.type = THREE.UnsignedByteType;
    rtA = new THREE.WebGLRenderTarget(SIM_RES, SIM_RES, rtOpts);
    rtB = new THREE.WebGLRenderTarget(SIM_RES, SIM_RES, rtOpts);
  }

  // One track per hull. A is (x, z, strength, beam), B is (forward.x, forward.z,
  // trail length, 0). The V is evaluated analytically in the sim shader, which is
  // why the buffer no longer has to hold a wake alive for a minute to show one.
  const stampA = [], stampB = [];
  for (let i = 0; i < MAX_TRACKS; i++) {
    stampA.push(new THREE.Vector4(0, 0, 0, 4));
    stampB.push(new THREE.Vector4(0, -1, 60, 0));
  }

  const shoreRect = new THREE.Vector4(LAYOUT.island.centre.x, LAYOUT.island.centre.z, LAYOUT.island.radius * 3.0, 0);
  const blankTex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1, THREE.RGBAFormat);
  blankTex.needsUpdate = true;
  const shoreTex = { value: blankTex };

  const simU = {
    uWaveA, uWaveB,
    uTime: { value: PARAMS.time },
    uSeaScale: { value: seaScale() },
    uPrev: { value: null },
    uOrigin: { value: new THREE.Vector2() },
    uPrevOrigin: { value: new THREE.Vector2() },
    uSpan: { value: SIM_SPAN },
    uDt: { value: 1 / 60 },
    uSea: { value: PARAMS.sea },
    uWind: { value: new THREE.Vector2(PARAMS.windDir.x, PARAMS.windDir.y) },
    uStampA: { value: stampA },
    uStampB: { value: stampB },
    uNStamps: { value: 0 },
    uBreakLo: { value: 0.42 },
    uBreakHi: { value: 0.75 },
    uCapH: { value: 0.55 },
    uGain: { value: 3.0 },
    uIslandC: { value: LAYOUT.island.centre.clone() },
    uIslandR: { value: LAYOUT.island.radius },
    uIslandPeak: { value: LAYOUT.island.peak },
    uIslandOn: { value: 1 },
    uShoreTex: shoreTex,
    uShoreRect: { value: shoreRect },
  };

  const simMat = new THREE.ShaderMaterial({
    uniforms: simU,
    depthTest: false, depthWrite: false,
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: GLSL_NOISE + GLSL_WAVES + GLSL_SHORE + /* glsl */`
      varying vec2 vUv;
      uniform sampler2D uPrev;
      uniform vec2 uOrigin, uPrevOrigin, uWind;
      uniform float uSpan, uDt, uSea, uBreakLo, uBreakHi, uCapH, uGain;
      uniform vec4 uStampA[${MAX_TRACKS}];
      uniform vec4 uStampB[${MAX_TRACKS}];
      uniform int uNStamps;

      void main(){
        vec2 world = uOrigin + (vUv - 0.5) * uSpan;

        // foam is a surface tracer: it drifts with the wind while the crest that
        // made it runs on ahead at the wave phase speed. That lag IS the streak.
        vec2 flow = uWind * (0.55 + uSea * 1.35);
        vec2 src  = world - flow * uDt;
        vec2 puv  = (src - uPrevOrigin) / uSpan + 0.5;
        vec4 prev = vec4(0.0);
        if (puv.x > 0.0 && puv.x < 1.0 && puv.y > 0.0 && puv.y < 1.0) prev = texture2D(uPrev, puv);

        // THE POINT OF THE BUFFER IS LAG, AND THESE ARE THE NUMBERS THAT BUY IT.
        //
        // The previous half-lives were fresh 0.37 s, residual 0.66 s, wake
        // 0.99 s. Real white water stays visibly white for three to eight
        // seconds after a crest spills, and the bubble streak it leaves drifts
        // downwind for the best part of a minute while the crest that made it
        // runs on at the phase speed. At 0.37 s the buffer cannot lag its own
        // crest by even one wavelength, so the foam sat exactly on top of the
        // swell — paint applied to the wave, not water left behind it.
        //
        // 0.22/s is a 3.2 s half-life on the fresh channel, 0.030/s is 23 s on
        // the residual streak, 0.10/s is 7 s on the wake tail. The residual's
        // WEIGHT in the surface mask comes down to match (see 'raw' below): a
        // field that now lives twenty times longer must not also be counted
        // twenty times as hard, or the sea goes back to milk.
        float fresh = prev.r * exp(-uDt * 0.22);
        float resid = max(prev.g * exp(-uDt * 0.030), prev.r * 0.16);
        // The wake channel does NOT get the same treatment, and the reason is
        // structural rather than physical. The V here is stamped analytically
        // from the hull's current position and already extends its full length
        // astern — it IS the history. Holding that in the buffer for seven
        // seconds while the hull runs on unions the swept V with itself, and
        // measured, that filled every hull's wake into a solid white wedge
        // seventy metres across. 0.34/s is a 2.0 s tail: long enough that the
        // trail lags and bleeds downwind, short enough that the union of the
        // last few stamps is still a V and not a slab.
        float wake  = prev.b * exp(-uDt * 0.34);

        // A six-component Gerstner sum has crests that are infinitely long and
        // ruler-straight, because each component is one exact plane wave. Real
        // seas are SHORT-crested: directional spreading breaks every crest into
        // sections a few wavelengths long. Threshold the straight version and
        // you paint the interference lattice itself — a fan of perfectly
        // straight bright lines at the six wave headings, spaced at the six
        // wavelengths, which is exactly what covered the bay.
        //
        // Warping the sample point makes every crest meander. The warp is a few
        // metres against wavelengths of 12-173 m, so the foam still lands on the
        // crest the vertex shader actually built.
        vec2 warp = vec2(snoise(vec3(world * 0.0072, uTime * 0.021)),
                         snoise(vec3(world * 0.0072 + 47.3, uTime * 0.021))) * 9.5
                  + vec2(snoise(vec3(world * 0.0290, uTime * 0.037 + 11.0)),
                         snoise(vec3(world * 0.0290 + 91.7, uTime * 0.037 + 11.0))) * 2.8;

        vec3 nn; float J;
        vec3 disp = gerstner(world + warp, uTime, 6, nn, J);
        float h = disp.y;

        // folding crests: the jacobian collapses where the wave overtakes itself
        float fold = 1.0 - smoothstep(uBreakLo, uBreakHi, J);

        // spilling whitecaps: tall crests whose forward face has turned over.
        // lean is squared with a low floor so a crest that is NOT facing the
        // wind barely foams at all, instead of everywhere above the height
        // threshold getting at least 30% strength regardless of facing.
        // lean SQUARED off a 0.12 floor is a 3x cut on its own, and stacked on
        // breakGate below it is most of why the measured whitecap coverage came
        // out at 0.1-1.0% of the water against the 5-15% a fetch-limited
        // northern sea carries. Directionality is real — a crest that is not
        // facing the wind does not spill — but it is a two-to-three-times
        // preference, not a ten-times one, so it goes linear off a higher floor.
        float hn   = h / max(uSeaScale * 2.6, 0.001);
        float lean = clamp(dot(normalize(vec2(-nn.x, -nn.z) + 1e-5), uWind), 0.0, 1.0);
        float cap  = smoothstep(uCapH, uCapH + 0.42, hn) * (0.24 + 0.76 * lean);

        // A sum of only a handful of exact Gerstner components interferes into a
        // regular lattice, not real broadband chop, so thresholding J or hn
        // directly paints that lattice: a clean woven grid, not ragged foam. A
        // slow, wind-advected noise field decides which lattice cells actually
        // catch, so the coverage that survives is patchy and irregular instead
        // of tracing the wave maths.
        vec2 driftP = world - uWind * uTime * 2.4;
        float patchN = fbm(vec3(driftP * 0.0135, uTime * 0.015), 3) * 0.5 + 0.5;
        float ragged = fbm(vec3(driftP * 0.085, uTime * 0.05 + 30.0), 3) * 0.5 + 0.5;
        // Chop each crest into finite lengths. Sampled with the coordinate ALONG
        // the crest compressed about five times against the coordinate across
        // it, this field varies fast along a crest and slowly across it, so a
        // crest breaks into 40-90 m sections with clear water between them.
        // Together with the warp above that is what makes the sea short-crested
        // instead of a lattice of rulers.
        // 240 m along the wind against 52 m across it is 4.6:1, and stacked on
        // the spectrum bias, the ensemble field and the glitter field it is a
        // quarter of the ~10:1 comb the mid-ground was rendering as. 110 / 52 is
        // 2.1:1, which is what a real short-crested sea measures.
        vec2 wdN = normalize(uWind + 1e-5);
        vec2 segP = vec2(dot(driftP, vec2(-wdN.y, wdN.x)) / 52.0, dot(driftP, wdN) / 110.0);
        float seg = fbm(vec3(segP, uTime * 0.028), 3) * 0.5 + 0.5;

        // Narrower gate. smoothstep(0.22, 0.58) passed most of the field at
        // nearly full strength — the patches were not patches, they were the
        // whole sea with a slight ripple in it. Whitecaps in a fetch-limited
        // northern sea come in discrete downwind lanes with clear water between.
        // AND THEN THIS OVERSHOT BY AN ORDER OF MAGNITUDE. Two hard smoothsteps
        // multiplied together with a squared third term have a mean product
        // near 0.15, so after the height threshold had already reduced the
        // eligible surface to the top 8% of crests this took another seven
        // eighths of what was left. Measured with the shader's own uDebug = 1
        // readout, averaged over four swell phases, whitecaps covered 0.1% of
        // the approach frame's water, 1.0% of the bow's and 0.3% of the fleet's.
        // Sweeping the coverage WINDOW from 1.00 down to 0.48 moved that by
        // three tenths of a point, which is the proof that the window was never
        // the lever: there is no mask density up there to threshold.
        //
        // The patchiness itself is right in kind and stays — whitecaps do come
        // in discrete downwind lanes with clear water between them. The bands
        // are widened and the squared term goes linear so the product's mean
        // lands near 0.35 instead of 0.15, which is patchy rather than absent.
        float breakGate = smoothstep(0.26, 0.66, patchN)
                        * smoothstep(0.18, 0.58, seg)
                        * (0.42 + 0.58 * ragged);

        // generation SETS a floor rather than integrating — an accumulating source
        // saturates any stationary hull or crest into a flat white puddle
        float gen = clamp(max(fold * fold * 1.12, cap * 1.00) * uGain * breakGate, 0.0, 1.35);
        fresh = max(fresh, gen);

        // Ships stamp a real Kelvin wake, not a blob. A hull that is barely
        // moving in world space (which is every hull in a locked-off shot) used
        // to leave a round smear because the trail was only whatever the buffer
        // had advected. Drawing the V from the hull's own heading gives a trail
        // that is correct on frame one and stays crisp instead of smearing.
        float dip = 0.0;                       // hull displacement, written to alpha
        for (int i = 0; i < ${MAX_TRACKS}; i++) {
          if (i >= uNStamps) break;
          vec4 A = uStampA[i];
          vec4 B = uStampB[i];
          vec2 d = world - A.xy;
          vec2 f = B.xy;                       // unit forward (bow direction)
          float along = -dot(d, f);            // metres astern of the hull
          float beam = max(A.w, 0.8);
          if (along < -beam * 2.6 || along > B.z) continue;
          float lat = dot(d, vec2(-f.y, f.x));
          float u = clamp(along / max(B.z, 1.0), 0.0, 1.0);

          // The two divergent arms, opening at the Kelvin 19.5 degrees. These
          // are the part that has to stay CRISP: a wake reads as a V because
          // the arms are thin bright lines, not because a wide band is bright.
          float armC = beam * 0.55 + max(along, 0.0) * 0.354;
          float armD = abs(abs(lat) - armC);
          // Half as wide. At beam*(0.24 + u*0.62) a 14 m hull laid two arms 12 m
          // across at the tail of a V that is only 70 m wide overall — the two
          // arms plus the centreline plus the transverse crests then met in the
          // middle and the whole V went white. A real divergent cusp is a
          // couple of metres of broken water, and it reads as a wake precisely
          // because it is a thin bright LINE with dark water inside it.
          // ...but never sharper than the buffer can actually hold. A 14 m hull
          // 600 m out was laying an arm 2.1 m wide into a 1.11 m texel grid, so
          // the arm was a single-texel ridge: bilinear magnification then turned
          // it into a straight-edged white ribbon with a razor top edge and no
          // texture inside it, which is exactly what the critique found at bow
          // (30-160, 655-685). Floored at ~1.8 texels the arm is always
          // band-limited by its own sample rate and reads as broken water.
          float armW = max(beam * (0.15 + u * 0.30), ${(SIM_SPAN / SIM_RES).toFixed(4)} * 1.8);
          // Bail out before the gaussians are even evaluated. addWake used to
          // accept a 90 m beam, which put armW at 77 m and made exp(-armD^2/armW^2)
          // non-zero across almost the whole plane: fourteen hulls then drew
          // straight bright lines the full width of the bay that crossed each
          // other. Width is clamped at the API now, and this is the belt to that
          // brace — past three arm widths the arm contributes nothing anyway.
          if (abs(lat) > armC + armW * 3.0) continue;
          float arm  = exp(-(armD * armD) / (armW * armW)) * (1.0 - u * 0.62);

          // The churned water dragged along the centreline behind the sternpost.
          // At beam*(0.52 + 1.30) a 14 m hull was laying a 25 m wide white band,
          // and past the wake threshold a 25 m band is a slab, not a wake — it
          // is what filled the whole V solid in the fleet frame instead of
          // leaving two bright arms with dark water between them. A real
          // turbulent centreline is roughly a beam wide at the stern and spreads
          // to about two.
          float cenW = beam * (0.26 + u * 0.40);
          float cen  = exp(-(lat * lat) / (cenW * cenW)) * (1.0 - u) * (1.0 - u) * 0.24;

          // transverse crests inside the V: what stops a wake reading as paint
          float tw = (0.5 + 0.5 * cos(along * 0.62 - uTime * 1.9)) * exp(-u * 3.2);
          float inside = 1.0 - smoothstep(armC * 0.85, armC * 1.05, abs(lat));

          // The bow cushion. A hull does not sit on a flat plane with a V behind
          // it — it pushes a crescent of white water AHEAD of the stem, and that
          // crescent is the single clearest read of "this thing is moving" in
          // every reference plate. Lives in front of the stamp, so it needs the
          // negative-along window opened above.
          //
          // It was a round gaussian six texels across, which at 1.66 m/texel is
          // a dot, and a dot plus the centreline term reads as a RING at the
          // waterline rather than a crescent ahead of the stem. Built as an ARC
          // now — the ridge of a circle centred a beam and a half ahead of the
          // bow — so it wraps the stem and opens astern, and it is wide enough
          // in texels to survive the buffer at any hull size.
          // AND IT WENT TOO FAR THE OTHER WAY. Measured by hiding the fleet:
          // the bow shot's near water drops from 13.7% over 0.70 display to
          // 1.0% the moment the hulls stop stamping, and the frames show why —
          // at radius beam * 1.30 with a beam * 0.65 sigma and the lateral
          // squash opening it to 1.67x, a 14 m hull was laying a crescent
          // sixty metres across and eighteen thick. That is not a bow cushion,
          // it is a snowdrift, and it is what the critique read as a flat white
          // sheet with a hard boundary. The reference plates put it at roughly
          // one beam: a tight collar of broken water around the stem that dies
          // within half a hull length.
          float bowR = length(vec2(along + beam * 0.95, lat * 0.82));
          float bd   = bowR - beam * 0.72;
          float bow  = exp(-(bd * bd) / (beam * beam * 0.115)) * step(along, beam * 0.40);

          wake = max(wake, A.z * clamp(max(max(arm, cen), bow * 1.15) + tw * inside * 0.24, 0.0, 1.4));

          // and the quarter-wave hollow the hull displaces, so it sits IN the
          // water rather than on it. Read by the vertex shader, not by shading.
          float dr = length(vec2(along - beam * 0.2, lat * 0.55));
          dip = max(dip, A.z * exp(-(dr * dr) / (beam * beam * 5.2)) * (1.0 - smoothstep(0.0, 1.0, u)));
        }

        // the sea piling on rock: a surge band that runs in and drains back out
        if (uIslandOn > 0.5) {
          float sd = shoreDist(world);
          if (sd > -14.0 && sd < 90.0) {
            float surge = 0.5 + 0.5 * sin(uTime * 0.47 - sd * 0.055 + h * 0.9);
            float reach = 9.0 + 26.0 * surge * (0.55 + uSea * 0.9);
            float band = (1.0 - smoothstep(0.0, reach, max(sd, 0.0))) * step(-12.0, sd);
            fresh = max(fresh, band * band * 1.30 * (0.55 + 0.45 * clamp(h * 0.5 + 0.5, 0.0, 1.0)));
          }
        }

        gl_FragColor = vec4(min(max(vec3(fresh, resid, wake), 0.0), vec3(1.6, 1.0, 1.25)),
                            clamp(dip, 0.0, 1.0));
      }`,
  });

  const simScene = new THREE.Scene();
  const simCam = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
  const simQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), simMat);
  simQuad.frustumCulled = false;
  simScene.add(simQuad);

  /** wipe the field — used at boot and whenever a shot cut teleports the camera */
  const _c = new THREE.Color();
  function clearFoam() {
    const prevRT = renderer.getRenderTarget();
    const prevClear = renderer.getClearColor(_c).clone();
    const prevAlpha = renderer.getClearAlpha();
    renderer.setClearColor(0x000000, 0);   // alpha carries the hull dip, so start it empty
    for (const rt of [rtA, rtB]) { renderer.setRenderTarget(rt); renderer.clear(true, false, false); }
    renderer.setRenderTarget(prevRT);
    renderer.setClearColor(prevClear, prevAlpha);
  }
  clearFoam();

  /* ---------- the surface ---------- */
  // 3.33 x seg segments at the rim against 0.48 x seg rings: nearly twice the
  // angular resolution of the previous 1.75 / 0.90 split for a quarter fewer
  // triangles, because the radial cells past 200 m were already sub-pixel tall
  // and the angular ones were 15 px wide.
  const discFor = (s) => buildDisc(Math.round(s * 3.33 / 16) * 16, Math.round(s * 3.33 / 16), Math.round(s * 0.48), 17000, 0.70);
  let geo = discFor(qual.oceanSeg || 384);

  const uniforms = {
    uWaveA, uWaveB,
    uTime: { value: PARAMS.time },
    uSeaScale: { value: seaScale() },
    uSea: { value: PARAMS.sea },
    uMinSp: { value: geo.userData.minSp },
    uGrowK: { value: geo.userData.growK },
    uCurv: { value: 9.4e-8 },                      // earth drop: 1 / (2 R_eff)

    uSunDir: { value: SUN.dir.clone() },
    uSunCol: { value: SUN.colour.clone() },
    uSunI: { value: SUN.intensity },
    uZenith: { value: SUN.zenith.clone() },
    uSkyMid: { value: SUN.zenith.clone().lerp(SUN.horizonHaze, 0.6) },
    uHaze: { value: SUN.horizonHaze.clone() },

    // Palette deep water is already dark, but it is a *surface* colour; what we
    // want here is the colour of light that survived several metres of column,
    // which is darker still. Troughs only go near-black if this does.
    //
    // Both are pulled off the blue-teal palette entries toward olive. Measured,
    // refs/ships mid-water is RGB(86,80,65) at 0.225 saturation and
    // refs/daenerys-fleet is (68,68,57) at 0.225: green-olive black, G >= R and
    // B clearly the smallest channel. The previous pair rendered (92,94,102) —
    // B highest, i.e. a lagoon, which is the one thing a north-Atlantic sea must
    // not be. Coastal water carries enough dissolved organics to eat blue faster
    // than green, so this is the physically right direction as well.
    // The previous pair was authored from the right measurement and missed it
    // by a factor of two and a half. refs/ships mid-water is RGB(86,80,65) —
    // 0.244 saturation, R >= G > B, a warm olive-grey. Rendered, the old
    // deep/shallow pair against a 0.86/0.30/0.66 extinction produced 0.60
    // saturation with G a full stop over R: a jade sea. Once the trough term
    // below started suppressing the reflected sky properly, the body stopped
    // being a minority contributor and that jade became the colour of the frame.
    // Nudged warm again. Measured mid-water still rendered B > G > R, i.e. the
    // reflected sky was outvoting the body even where the body is supposed to
    // dominate. Both knots now sit R >= G > B by a clear margin, and the sky
    // lookup below is biased harder toward the (warm) horizon knot so the two
    // pull the same way instead of against each other.
    // Lifted from (0.0054, 0.0056, 0.0042). This is the asymptote of the whole
    // sea — the colour a pixel converges on once the column is thick enough
    // that nothing else contributes — so it IS the frame's black point, and it
    // was set half a stop too low. Measured on the approach frame, 28.8% of the
    // near water sits under 0.06 display and p01 is 0.031, where refs/ships
    // runs 0.2% and p01 0.063 and gotspain7 runs 1.4% and 0.053. A trough in a
    // real northern sea is dark, not empty: it is still lit by the whole
    // hemisphere through several metres of turbid water. Doubling this is what
    // turns 29% of the frame from a hole back into water, and it costs nothing
    // at the bright end because it is swamped there by the mirror.
    // Doubled again, and this time off a phase-AVERAGED measurement rather than
    // one frame. Sampled over a full 10.5 s swell period the near water still
    // ran p10 = 0.058 with 15% of it under 0.06 display, against p10 0.089 and
    // 0.2% in refs/ships. Inverting the tone curve, the plates put their tenth
    // percentile at about 0.034 radiance and this build was delivering 0.016.
    uDeep: { value: new THREE.Color(0.0235, 0.0242, 0.0184) },
    uShallow: { value: new THREE.Color(0.0850, 0.0680, 0.0530) },
    uTint: { value: PALETTE.waterTint.clone().offsetHSL(0.055, -0.34, 0) },
    uFoamCol: { value: PALETTE.foam.clone() },
    uSubsurf: { value: PALETTE.subsurface.clone() },
    // Extinction per metre, RGB. Green still survives longest and blue is eaten
    // by dissolved organics — that ordering is what makes a trough read as
    // green-black rather than teal — but the SPREAD was wrong by a factor of
    // three. Pure absorption ratios (red dying 2.9x faster than green) describe
    // clear ocean. A fetch-limited northern shelf sea is turbid, and in turbid
    // water the water-leaving radiance is dominated by particulate SCATTERING,
    // which is near spectrally flat. Flattening the spread is what lands the
    // measured 0.24 saturation instead of 0.60, and it costs nothing in trough
    // depth: at 15 m of column exp(-0.40 * 15) is still 0.0025.
    uExt: { value: new THREE.Vector3(0.40, 0.34, 0.40) },
    uBaseDepth: { value: 2.60 },
    uSSS: { value: 1.60 },
    // whitecap coverage window on the breakup mask — see the foam block below
    // seaTune() overwrites both every frame; these are only the cold-start pair.
    uFoamLo: { value: 0.90 },
    uFoamHi: { value: 1.23 },
    // Measured foam core was RGB(188,183,160) — B a full 28 levels under R, at
    // 0.15 saturation. That is wet sand. PALETTE.foam is (232,238,240) with B
    // HIGHEST, so the whole hue swing came from the lighting block, and the
    // culprit was a third contribution that sampled the dome along the WIND
    // azimuth at 0.10 elevation, i.e. inside the sun-warmth band. Aerated water
    // is a diffuse white scatterer: it is lit by the whole hemisphere, and its
    // shadowed side is lit by the sky alone and must read cool. Sun down, sky
    // up, and every ambient tap taken from skyDomeNoSun().
    // Sun term up 0.30 -> 0.40, because the whitecaps are grey. Measured across
    // all three shots and every swell phase, NOTHING in the water reaches 0.85
    // display: the foam tops out around 0.78. refs/Royal_fleet_2, the one plate
    // with real white water in it, runs 4.3% of its water over 0.70 and 0.4%
    // over 0.85, so its caps have a genuinely white core with a small bright
    // tail. Ours had the coverage and not the core, which is what reads as
    // slush. The sky term is untouched: it is the shadow side of the foam, and
    // the whole point of the earlier fix was that it stays cool.
    uFoamSun: { value: 0.26 },
    uFoamSky: { value: 0.46 },

    uDetail: { value: detailNormalTexture(0x5eac) },
    uDetail2: { value: detailNormalTexture(0x5eaf) },
    uFoamTex: { value: foamTexture() },
    uChop: { value: 1.0 },
    uRough0: { value: 0.042 },
    // Along-wind vs cross-wind roughness ratio for the glitter lobe.
    //
    // This was 4.30 and it is the reason the sun road has never appeared. The
    // anisotropy axis T is the WIND, and in this scene the wind (0.82, -0.57)
    // runs 78 degrees away from the sun azimuth (-0.39, -0.92). Looking into a
    // 25-degree sun from just above the water, L and V very nearly cancel
    // horizontally, so the half-vector stands about 5 degrees off vertical —
    // and that 5 degrees lies almost entirely along B, the CROSSWIND axis,
    // whose lobe width is sr/uAniso. At 4.30 that put the mean facet 3.6 sigma
    // into the tail of its own specular lobe: measured with uSpecGain forced to
    // zero, the frame was indistinguishable from the full render. The road was
    // not dim, it was absent, and raising the ratio made it worse.
    //
    // Cox-Munk measures the real up/crosswind slope-variance ratio at about
    // 2:1, i.e. ~1.4:1 in slope. 1.55 keeps a visible along-wind stretch and a
    // lobe wide enough that the road exists at all. The road's elongation
    // toward the sun is geometry — a grazing view crossing a long stretch of
    // surface for the same half-vector deviation — not this number.
    uAniso: { value: 1.55 },
    // world metres covered by one pixel at one metre range: dist * this / |V.y|
    // is the foreshortened footprint the detail LOD is driven by
    uPixAng: { value: 6.4e-4 },
    // Raised with the trough fix, not instead of it. The road was never dim in
    // absolute terms — measured, its broad base ran 0.23-2.0 radiance — it was
    // dim RELATIVE to a sea sitting at 0.20 radiance of undifferentiated
    // reflected sky. Darkening the troughs gives it something to read against;
    // this gives it the extra half stop that turns a lift into a road.
    uSpecGain: { value: 0.024 },
    // Splits the road's two jobs apart. uSpecGain was doing both — it set the
    // brightness of the sparks AND, because the smooth base of the lobe scales
    // with it too, it set how bright the un-shattered sheet between them was.
    // Raising one raised the other, so the road could never be made hotter
    // without also making the wash it sits in hotter. uSparkBias weights the
    // narrow-lobe facets over the broad ones, so the sparks can go up while the
    // base comes down.
    uSparkBias: { value: 1.25 },
    uFoamGain: { value: 1.0 },

    uFoam: { value: rtA.texture },
    uFoamOrigin: { value: new THREE.Vector2() },
    uFoamSpan: { value: SIM_SPAN },
    uCrestGain: { value: 0.85 },
    uAgedGain: { value: 1.0 },   // the aged-foam lobe, see the fragment
    uHullDip: { value: 0.85 },
    uBreakLo: simU.uBreakLo,
    uBreakHi: simU.uBreakHi,
    uCapH: simU.uCapH,

    // 1.40e-4 put the 200-1500 m band 90% into the sky and took its colour with
    // it. At 6e-5 the mid field keeps its own body and the haze only closes the
    // last few kilometres.
    // Raised 6.0e-5 -> 9.0e-5, and the quadratic below 1.15e-8 -> 3.0e-8.
    // MEASURED on the approach frame: sky 198.5 at y=458, water 175.4 at y=464,
    // 111.4 at y=470 — the sea loses a third of its value in six scanlines, and
    // six scanlines below the horizon is everything from 17 km to 2.9 km. The
    // plates dissolve their horizon over 40 px. fogA was only 0.26 at 3 km, so
    // the whole of that band was still rendering its own (near-black) colour.
    // The new pair gives 0.11 at 1 km, 0.26 at 2 km, 0.42 at 3 km and 0.96 at
    // 9 km: the near and mid field keep their body, the last few kilometres
    // genuinely close.
    uHazeK: { value: 9.0e-5 },
    // THE HORIZON RIBBON, AND WHY CAPPING THE BLEND CAUSED IT.
    //
    // fogA was clamped to 0.76 while the underlying col was near-black at
    // range, so past about 10 km every pixel out to the 17 km rim rendered the
    // SAME constant 0.76 * hz * uHorizK. A capped blend against a near-black
    // base is not haze, it is a painted stripe — twenty-five pixels of dead-flat
    // 229/255 ending in a 36-level cliff.
    //
    // So the cap is gone: fogA runs all the way to 1.0 and the horizon
    // separation comes from the TARGET instead. hz is now skyDomeNoSun() (no
    // azimuthal sun boost at the one elevation where it peaks) times uHorizK,
    // and the ramp starts at 400 m rather than 900 so the mid field is already
    // heading down before the last few kilometres close.
    uHorizK: { value: 0.65 },
    // How much of the mirror the wave field in front of you eats at grazing.
    // See the reflection block: this is the single biggest lever on whether the
    // sea is darker than the sky.
    // Pulled back from 0.56 once the far-field ensemble term below took over
    // the job at range. Measured after that landed, the fleet shot's 400-900 m
    // band ran a mean of 37/255 against a 215 sky — a fifteenth, where the
    // plate runs about a third — and a band crushed that far toward black has
    // no room left to show the wave structure that was just put into it. Value
    // structure is a RANGE, not a floor.
    //
    // Back up, and the measurement says the pull-back was the wrong call. The
    // band it was protecting is genuinely dark now: the approach frame runs
    // 28.8% of its near water under 0.06 display, against 0.2-1.4% in the two
    // northern-sea plates. So the frame's problem was never a crushed mid
    // field, it was the 8-17% of the water sitting OVER 0.70 where those plates
    // have none at all. 0.58 is the level round two shipped. The trough floor
    // is lifted separately, by uDeep, rather than by leaving the whole mirror
    // hot to protect it.
    uGrazeK: { value: 0.58 },
    // how far the reflection lookup is pulled toward the horizon knot; 1 = the
    // raw mirror direction. Pulled down again with the near-field chop boost:
    // more micro-slope means more facets tipped far enough to sample the blue
    // upper dome, and a blue north-Atlantic sea is the one thing the brief bans.
    // Dropped 0.36 -> 0.16. At 0.36 the lookup still landed well above the
    // horizon knot, where this sky is neutral-to-blue, and since the mirror is
    // most of the mid-tone that is what made every water sample measure
    // B >= G > R against plates that run strongly R > G > B. See the explicit
    // grazing warm bias in the reflection block, which is the other half.
    //
    // AND 0.16 IS WHAT MADE THE WAVE FACES FLAT WHITE SHEETS. This is the
    // measured cause of the round-3 regression, and it is a variance bug, not a
    // brightness one.
    //
    // Squashing R.y by six collapses the whole reflection lookup onto one point
    // of the dome. A facet lying flat and a facet tilted thirty degrees toward
    // the camera both come back with R.y * 0.16 under 0.1, which is inside the
    // horizon knot, so both return the SAME cream radiance. Every reflecting
    // pixel on a wave therefore renders one identical colour: measured on the
    // approach frame, 12% of the water sat between 0.70 and 0.76 display with
    // p90 = 0.713 and p99 = 0.754 — a top decile 0.04 of a stop wide. That is
    // the definition of a flat sheet with a hard edge, and it survives with
    // foam, subsurface AND specular all forced to zero, which is how it was
    // pinned on this uniform rather than on the foam the critique blamed.
    //
    // The reference plates are the other way round: refs/ships and gotspain7
    // run their near water at p50 0.13-0.17 and p90 0.27-0.29 with ZERO pixels
    // over 0.70, because the front face of every wave is tilted far enough to
    // mirror the DARK upper sky rather than the bright horizon band. Restoring
    // most of R.y restores exactly that: flat water keeps the cream horizon,
    // tilted faces reach the storm grey above it, and the difference between
    // the two is the value structure across a wave.
    //
    // Not all the way to 1.0. A rough surface integrates a wide lobe and the
    // wave field in front clips its lower half, so some pull toward the horizon
    // is real. The hue it was pulled down to fix is handled where it belongs,
    // by the explicit warm grazing bias in the reflection block below.
    uSkyBias: { value: 0.62 },
    uWind: simU.uWind,
    // 0 = normal, 1 = binary foam>0.5 mask (used to measure whitecap coverage)
    uDebug: { value: 0 },
    uDebugT: { value: 0.5 },

    uIslandC: simU.uIslandC,
    uIslandR: simU.uIslandR,
    uIslandPeak: simU.uIslandPeak,
    uIslandOn: simU.uIslandOn,
    uShoreTex: shoreTex,
    uShoreRect: { value: shoreRect },
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    fog: false,
    side: THREE.DoubleSide,
    vertexShader: GLSL_WAVES + /* glsl */`
      uniform float uMinSp, uGrowK, uCurv, uHullDip, uFoamSpan;
      uniform vec2 uFoamOrigin;
      uniform sampler2D uFoam;
      varying vec3 vW;
      varying vec3 vN;
      varying float vJ;
      varying float vFlat;
      varying vec2 vP;

      void main(){
        vec3 wp = (modelMatrix * vec4(position, 1.0)).xyz;
        vP = wp.xz;                       // undisplaced sample point, for the fragment shader
        float d = length(wp.xz - cameraPosition.xz);

        // Keep the octaves the local triangle CAN carry, fractionally, so there
        // is never a ring where detail switches on. f is a count taken from the
        // longest wave down, because gerstner() sums uWaveA[0..octaves-1] and
        // the table is ordered longest first.
        //
        // THE bug behind "the near field is a flat sheet at the right exposure".
        // This test was written as 1.0 - smoothstep(3.1*sp, 7.2*sp, L), which
        // counts the waves SHORTER than the cell — the exact inverse of what it
        // has to count. At the camera's feet sp is 0.35-0.7 m, every wave in the
        // table is longer than that, so f came out at 0.28 and the mesh drew
        // 28% of ONE 173 m swell: forty metres of literally flat water with a
        // chop normal map painted on it. Eight hundred metres out, where the
        // cells are 35 m wide, sp made every wave "shorter than the cell" and f
        // hit 7.6, so the far field carried octaves its triangles cannot sample
        // — detail exactly where it aliases and none where it reads. It also ran
        // vFlat backwards, which is why the near water was the ROUGHEST surface
        // in the frame and had no specular facets at all.
        //
        // Band: a cell can carry a wave at roughly three to four samples per
        // wavelength. 1.5/3.6 rather than the narrower 2.2/5.0 because sp is the
        // RADIAL spacing and the angular spacing here is ten times finer (the
        // disc saturates its angular count at 45 m), so keying purely off the
        // radial cell under-counts what the mesh can actually resolve — and the
        // 80-250 m band is the one part of this ocean already at reference
        // standard. Measured: 8 octaves out to ~25 m, the 7.1 m wavelet alive to
        // ~55 m, ~6 octaves at 80 m, ~3.9 at 250 m, ~1.9 at 800 m.
        float sp = max(uMinSp, d * uGrowK);
        float f = 0.0;
        for (int i = 0; i < N_WAVES; i++) {
          float L = 6.2831853 / uWaveA[i].z;
          f += smoothstep(1.5 * sp, 3.6 * sp, L);
        }
        f = clamp(f, 0.0, float(N_WAVES));
        int lo = int(floor(f));
        float fr = f - float(lo);
        int hi = lo + 1;
        if (hi > N_WAVES) hi = N_WAVES;      // GLSL ES 1.00 has no integer min()

        vec3 n1, n2; float j1, j2;
        vec3 dA = gerstner(wp.xz, uTime, lo, n1, j1);
        vec3 dB = gerstner(wp.xz, uTime, hi, n2, j2);
        wp += mix(dA, dB, fr);

        vN = normalize(mix(n1, n2, fr));
        vJ = mix(j1, j2, fr);
        vFlat = 1.0 - clamp(f / float(N_WAVES), 0.0, 1.0);

        // The hollow a hull displaces. Written into the foam buffer's alpha by
        // the sim shader, sampled here so the water actually parts around a ship
        // instead of the ship sitting on an unbroken plane. Buoyancy still comes
        // from waves.js, which knows nothing about this — which is the point:
        // the hull stays on the undisturbed wave and the water around it drops.
        vec2 fUv = (wp.xz - uFoamOrigin) / uFoamSpan + 0.5;
        if (fUv.x > 0.002 && fUv.x < 0.998 && fUv.y > 0.002 && fUv.y < 0.998)
          wp.y -= texture2D(uFoam, fUv).a * uHullDip;

        // earth curvature: the sheet bends away so distant hulls go hull-down
        // and the far edge sinks below the eye line instead of ending in a cut
        wp.y -= d * d * uCurv;

        vW = wp;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }`,
    fragmentShader: GLSL_NOISE + GLSL_WAVES + GLSL_SKY + GLSL_SHORE + /* glsl */`
      varying vec3 vW;
      varying vec3 vN;
      varying float vJ;
      varying float vFlat;
      varying vec2 vP;

      uniform float uSea, uChop, uRough0, uAniso, uHazeK, uHorizK, uGrazeK, uSkyBias;
      uniform vec3 uDeep, uShallow, uTint, uFoamCol, uSubsurf, uExt;
      uniform float uBaseDepth, uSSS, uPixAng, uSpecGain, uSparkBias, uFoamGain, uFoamLo, uFoamHi;
      uniform float uFoamSun, uFoamSky, uDebug, uDebugT;
      uniform sampler2D uDetail, uDetail2, uFoamTex, uFoam;
      uniform vec2 uFoamOrigin, uWind;
      uniform float uFoamSpan, uCrestGain, uBreakLo, uBreakHi, uCapH, uAgedGain;

      // tangent-space normal -> world slope. The z clamp matters: without it the
      // steep texels turn into 80-degree facets and the whole sea reads as foil.
      vec2 dnSlope(sampler2D tex, vec2 uv){
        vec3 t = texture2D(tex, uv).xyz * 2.0 - 1.0;
        return t.xy / max(t.z, 0.62);
      }
      vec2 rot(vec2 v, float a){ float c = cos(a), s = sin(a); return vec2(v.x * c - v.y * s, v.x * s + v.y * c); }

      // does the reflected ray hit the rock instead of the sky?
      // SOFT since 2026-12-10. It returned a hard 0 or 1, and with the chop
      // normals tipping R pixel by pixel the reflection flipped between sky and
      // near-black in sharp cells: the dark camouflage blotches over the whole
      // approach sea. The edge is now a band a few percent of the ray length
      // wide, and main() asks it with a smoothed normal (see "reflection").
      float islandOcc(vec3 p, vec3 R){
        if (uIslandOn < 0.5 || R.y <= 0.0) return 0.0;
        float o = 0.0;
        for (int i = 1; i <= 7; i++) {
          float s = float(i) / 7.0;
          float t = s * s * 3000.0;
          vec3 qp = p + R * t;
          if (qp.y > uIslandPeak * 1.6) break;
          float k = clamp(1.0 - length(qp.xz - uIslandC.xz) / uIslandR, 0.0, 1.0);
          float coneH = uIslandPeak * 1.35 * pow(k, 0.66);
          float band = max(6.0, t * 0.03);
          o = max(o, smoothstep(-band, band, coneH - qp.y) * smoothstep(0.0, 0.08, k));
        }
        return o;
      }

      void main(){
        vec3 toCam = cameraPosition - vW;
        float dist = length(toCam);
        vec3 V = toCam / max(dist, 1e-4);
        vec3 L = normalize(uSunDir);
        vec2 w = vW.xz;
        vec2 wd = uWind;
        vec2 wdU = normalize(wd + 1e-5);
        vec2 wcU = vec2(-wdU.y, wdU.x);

        /* ---- per-pixel swell, for everything that must not facet ---- */
        // vW.y, vN and vJ are per-vertex varyings, and the outer rings of the
        // LOD disc are tens of metres across. Anything that THRESHOLDS one of
        // them paints flat-shaded polygons: that is exactly what produced the
        // straight-edged mint patches the critique found at (250-420, 570-640)
        // in the fleet frame. Re-evaluating the first three Gerstner octaves
        // here costs three sin/cos pairs and makes crest height and crest slope
        // continuous per pixel, so the whitecap and subsurface terms can be
        // thresholded as hard as they need to be without ever showing an edge.
        //
        // This block used to sit below the detail-normal block. It runs first
        // now because the chop layers have to be MODULATED by the swell: real
        // chop piles onto crests and onto the windward faces and leaves the lee
        // backs slick, and a chop field that ignores the swell it rides on is
        // the single thing that makes water read as gravel.
        vec3 nP; float jP;
        vec3 dP = gerstner(vP, uTime, 3, nP, jP);
        float ampSum = 5.12;
        // Three octaves is a 61 m shortest wave, and the bottom third of the bow
        // frame is only 31 m of water: on three octaves that whole crop sits on
        // ONE part of one swell and either foams everywhere or nowhere.
        // Measured, it was nowhere. Near the camera the 37 / 21.5 / 12.3 m
        // components are what put individual breaking crests inside the crop, so
        // they get added back in, blended so there is no ring where they arrive.
        float wNear = 1.0 - smoothstep(240.0, 1200.0, dist);
        if (wNear > 0.003) {
          vec3 n6; float j6;
          vec3 d6 = gerstner(vP, uTime, 6, n6, j6);
          dP = mix(dP, d6, wNear);
          nP = normalize(mix(nP, n6, wNear));
          // j6 was computed and thrown away, so jP stayed on three octaves in
          // the near field where six are drawn. The near-field fold term reads
          // it, and it is the only per-pixel jacobian in the shader.
          jP = mix(jP, j6, wNear);
          ampSum = mix(5.12, 6.075, wNear);
        }
        float hP = dP.y;
        vec2 baseP = vec2(-nP.x, -nP.z) / max(nP.y, 0.05);
        float ampP = max(uSeaScale * ampSum, 1e-3);
        // The wave train's RMS height is close to 0.37 of the summed amplitude,
        // so this is the surface expressed in standard deviations. Every crest
        // and trough threshold below is set against it, which is the only way to
        // hit a stated coverage percentage instead of guessing at a metre value.
        float sig = hP / max(ampP * 0.373, 1e-3);

        /* ---- the aperiodic gust field ---- */
        // THE large-scale field. Every previous attempt at this was a texture
        // tap, and every texture tap has a period; two taps at incommensurate
        // scales only push the beat out to their least common multiple, they do
        // not remove it. Simplex has no period at all, so this is the one term
        // that can carry the >20 m structure without ever repeating. It is the
        // wind-streak field for the glitter, the patchiness of the foam AND the
        // amplitude field of the chop, which is physically right: a cat's paw is
        // both the rougher water and the water that foams.
        vec3 gustP = vec3((w - wd * uTime * 2.2) * 0.0118, uTime * 0.016);
        float gust = fbm(gustP, 3) * 0.5 + 0.5;

        /* ---- aperiodic domain warp for every tiling texture tap ---- */
        // MEASURED, fleet frame, the bright shore-surge ribbon at (1240-1600,
        // 660-790): a comma-shaped motif repeating on a regular lattice with a
        // ~10 px horizontal period. At 600 m the horizontal footprint is 0.36 m
        // per pixel, so that lattice is 3.6 m across — the 1/0.300 = 3.33 m
        // clump tap, naked.
        //
        // Two things conspired. The tap has no footprint retirement at all (it
        // is faded only by uHazeK-scale distance, alive to 5.2 km), and at a
        // grazing view the footprint is violently anisotropic: 3.7 m along the
        // sightline but 0.36 m across it, so 16x anisotropic filtering keeps the
        // tile perfectly sharp in the direction you can see the repeat in. A mip
        // fade cannot fix that without also deleting the breakup, which is what
        // turns mid-ground whitecaps into unbroken slabs.
        //
        // So do not retire it — DE-PERIODISE it. Simplex has no period, so
        // warping the sample point by a couple of tile widths, over a distance
        // of tens of tiles, makes the lattice registration wander continuously.
        // The texture keeps its own statistics; only the grid goes. Two octaves:
        // the coarse one (~240 m) drifts the 7-50 m taps, the fine one (~40 m)
        // scrambles the 2.6-3.3 m taps that are actually visible as a lattice.
        // Total warp gradient stays under 0.45 so the maps are stretched, never
        // folded, and the hardware still gets honest derivatives for filtering.
        //
        // MEASURED AGAIN after that pass: a clean 21 px harmonic series in the
        // bow mid-ground (r = 0.110 at lag 20, 0.165 at 42, 0.120 at 61, 0.116
        // at 85), which at 0.32 m/px is 6.8 m — the 7.4 m foam tap, naked. The
        // reason the warp did not kill it is arithmetic: a 9.0 m coarse warp
        // against a 7.4 m tile is ONE tile width. That smears the registration,
        // it cannot destroy it. The warp has to be several tiles wide to make
        // the lattice wander, and its FREQUENCY has to drop by the same factor
        // to keep the gradient in bounds (34 m at 0.0020 gives ~0.10 of
        // gradient, against 9 m at 0.0042 giving ~0.06 — still far under the
        // 0.45 that would fold the map).
        vec2 wf = w
                + vec2(snoise(vec3(w * 0.0020, 5.70)), snoise(vec3(w * 0.0020 + 91.3, 5.70))) * 34.0
                + vec2(snoise(vec3(w * 0.0250, 2.40)), snoise(vec3(w * 0.0250 + 37.9, 2.40))) * 2.4;

        /* ---- detail normals: four tiling chop layers, faded by footprint ---- */
        float amp = uChop * (0.50 + uSea * 1.05);

        // These fades used to key off raw distance, which badly under-estimates
        // the sample footprint on a near-horizontal surface: a pixel 800 m out,
        // seen 3 degrees above the sheet, covers half a metre across the view
        // and nine metres along it. Drive the fades by the foreshortened
        // footprint instead and each layer retires exactly when it stops being
        // resolvable.
        //
        // The 0.030 floor on the grazing angle was still far too low: with the
        // camera 12 m up, everything past ~400 m pinned to it and all four
        // layers froze at whatever weight they had, which is why the stipple
        // measured the same 2-3 px from 40 m to 400 m instead of getting finer
        // with distance. 0.075 plus the honest screen-space derivative as a
        // lower bound means the footprint keeps growing all the way to the
        // horizon and every layer eventually retires.
        float graze = max(abs(V.y), 0.075);
        float foot = max(dist * uPixAng / graze, max(length(dFdx(w)), length(dFdy(w))));
        // The fade bands are set against the FEATURE size in each layer, not the
        // tile size. The detail maps carry 3.6-30 cycles per tile, so features
        // are roughly a tenth of the tile: 4.7 m, 1.49 m, 0.535 m and 0.173 m
        // for the four taps below. Each layer runs out while its features are
        // still ~4 px across, well clear of the aliasing band.
        // fB's window pushed out from 1.24-3.90. Its features are 1.49 m and the
        // 300 m - 1 km band of the fleet shot has a footprint of 1.2-3 m, so
        // this is the ONLY layer carrying resolvable structure exactly where the
        // frame's largest surface lives — and it was the layer being retired
        // there. It is right at Nyquist for part of that band, which is where a
        // real sea's noise lives too.
        // THE MISSING DECADE. Measured on the bow frame's mid-ground, mean |dL|
        // saturated at lag 6 px (L1 3.27, L32 8.96, ratio 0.365) against the
        // plate's 0.096 — a screen-scale hash with nothing large in it. The
        // arithmetic says exactly why: at 100-900 m the footprint is 1.3-3 m,
        // which puts fC at literally zero and leaves fB alone alive, and 'fine'
        // (floor 0.34) then takes two thirds of that. So most of the frame's
        // largest surface carried a third of ONE layer of 1.49 m features: a
        // monotone stipple with no scale above it and no scale below it.
        //
        // Two fixes. A fifth tap at 2.6 m features fills the gap between the
        // 4.7 m and 1.49 m layers, which is the band the 300-900 m mid-ground
        // actually resolves; and fC's window moves out so the 0.535 m layer
        // survives to ~2 m of footprint instead of dying at 1.2. Each layer
        // still retires while its features are ~3-4 px across, so nothing is
        // being pushed past Nyquist to buy the extra energy.
        // AND THE WINDOWS THEMSELVES WERE WRONG, WHICH IS THE OTHER HALF OF THE
        // SAME BLOCKER. Every layer used to hold full strength until its
        // features were about ONE pixel across and only retire at a third of a
        // pixel. Measured against the plates that is the whole difference: the
        // render's near/mid water runs mean |dL| at lag 1 of 7.5-8.3 where
        // refs/ships runs 1.2-1.7, while lag 32 matches to within 20%. The
        // energy is not missing at the large end, there is four times too much
        // of it at the pixel end — a screen-constant wire-wool that is the same
        // 2-3 px at 40 m and at 400 m, exactly as the critique measured.
        //
        // So every window is now set on FEATURE SIZE IN PIXELS: full strength
        // while the features are 2.5 px or bigger, gone by 1 px. A layer that
        // has stopped being resolvable does not get to keep adding contrast; it
        // hands its energy to 'lost' and comes back as roughness, which is what
        // an unresolved slope distribution physically is.
        float fA = 1.0 - smoothstep(1.88, 4.70, foot);   // 47 m tile,   4.7 m features
        float fE = 1.0 - smoothstep(1.04, 2.60, foot);   // 26 m tile,   2.6 m features
        float fB = 1.0 - smoothstep(0.60, 1.49, foot);   // 14.9 m tile, 1.49 m features
        float fC = 1.0 - smoothstep(0.21, 0.535, foot);  // 5.35 m tile, 0.535 m features
        float fD = 1.0 - smoothstep(0.069, 0.173, foot); // 1.73 m tile, 0.173 m features

        // Alternating maps, and divisors chosen so that no two taps of the SAME
        // map sit at a near-integer scale ratio: A is sampled at 47.0 and 5.35
        // (8.79:1), B at 14.9 and 1.73 (8.61:1). The old set had 19.0 / 6.30 =
        // 3.016 inside one map, and that 3:1 beat is what the autocorrelation
        // found at 53 px.
        //
        // Chop AMPLITUDE is not uniform, and a uniform one is exactly what made
        // the near field read as wet gravel: a constant-contrast stipple laid
        // flat over a swell that had no shading of its own. Wind-driven ripple
        // piles up on the crests and on the faces the wind is climbing, and the
        // lee back of every swell goes slick. Modulating the two short layers by
        // the swell and by the gust field organises the stipple into the bands
        // that read as water, and costs nothing — hP and gust are already here.
        // MEASURED: hp3 ran 0.68 in the nearest 40 m against 6.09 at 400 m.
        // Detail energy RISING with distance is the signature of an LOD that
        // starves the near cells, and the arithmetic says exactly where it went.
        // fD and fC are both at 1.0 at 20 m (foot ~0.14 m), so it is not the
        // footprint windows — it is this product. chopLift floors at 0.34 in a
        // trough, chopWind at 0.42 on a lee face, the gust term at 0.34, and
        // 0.34 * 0.42 * 0.34 * 0.78 = 0.038, which is under the 0.09 clamp. So
        // every trough and every lee back in the near field ran the two short
        // chop layers at their FLOOR, and the floor is a flat sheet.
        //
        // Real water does not do that. The lee back of a swell is slicker than
        // its windward face, but "slicker" is a factor of two, not a factor of
        // twenty-five. Floors up across the board and the clamp raised with
        // them, so the near field always carries resolvable wavelets.
        float chopLift = 0.55 + 0.80 * clamp(sig * 0.55 + 0.52, 0.0, 1.35);
        float chopWind = 0.58 + 0.72 * clamp(dot(normalize(baseP + 1e-5), wd) * 0.5 + 0.5, 0.0, 1.0);
        float fine = clamp(chopLift * chopWind * (0.50 + 1.00 * gust) * 0.82, 0.34, 1.85);

        // The two short layers are cut ~30%. Summed, the four taps were carrying
        // about 0.6 of slope, i.e. micro-facets swinging +-31 degrees; Cox-Munk
        // measures the whole wind-driven slope RMS at 0.27 for a 13 m/s wind and
        // the Gerstner mesh is already carrying most of that. The surplus went
        // straight into Fresnel: facets tipped far enough to sample the BLUE
        // upper dome in a frame whose horizon is cream, which is what put a
        // pale-blue frost over the near water. The mid-scale layers are left
        // alone because they are the ripple that reads as water at 50-300 m.
        //
        // The two short layers were then cut a further 30% on top of that
        // collapsing 'fine', which put the summed near-field micro-slope at
        // about 0.09 — five degrees of facet tilt, i.e. a mirror. The reference
        // plates show wavelets 0.3-1.5 m across with HARD specular edges in the
        // nearest thirty metres, and a hard edge needs slope. Cox-Munk puts the
        // whole wind-driven slope RMS near 0.27 at this wind and the mesh only
        // carries the long end of that, so there is honest room here.
        //
        // BREAKING THE COMB. The two shortest layers used to scroll along +wd
        // and -wd, i.e. along the SAME axis, so the only place they could
        // interfere was in that one direction and the result was continuous
        // threads. Crossing them — C along the wind, D across it — makes the two
        // finest fields intersect, which is what produces closed cells instead
        // of parallel hair. It costs nothing: the maps are isotropic, only the
        // advection direction changes.
        vec2 sl = vec2(0.0);
        sl += dnSlope(uDetail,  rot(w, 0.31) / 47.00 + wd * uTime * 0.0055) * (0.185 * amp * fA);
        sl += dnSlope(uDetail,  rot(w, 1.37) / 26.00 + wcU * uTime * 0.0090 + 18.9) * (0.175 * amp * fE);
        sl += dnSlope(uDetail2, rot(w, -0.92) / 14.90 - wd * uTime * 0.0130) * (0.205 * amp * fB * mix(1.0, fine, 0.55));
        sl += dnSlope(uDetail,  rot(w, 2.05) / 5.350 + wdU * uTime * 0.0330 + 31.7) * (0.135 * amp * fC * fine);
        sl += dnSlope(uDetail2, rot(w, -2.55) / 1.730 - wcU * uTime * 0.0850 + 57.3) * (0.085 * amp * fD * fine);

        // energy the mesh and the maps both dropped has to come back as roughness,
        // otherwise the far water sparkles like tinfoil at grazing angles.
        // Conversion factor below trimmed 0.30 -> 0.27 so adding a fifth layer to
        // this sum does not quietly raise the far-field roughness (and with it
        // widen the specular lobe past the point where any facet can spark).
        float lost = (1.0 - fA) * 0.20 + (1.0 - fE) * 0.14 + (1.0 - fB) * 0.19
                   + (1.0 - fC) * 0.15 + (1.0 - fD) * 0.11 + vFlat * 0.26;

        vec2 base = vec2(-vN.x, -vN.z) / max(vN.y, 0.05);
        // THE FAR FIELD WAS THE MESH, NOT THE WATER.
        //
        // Rendered with every other module hidden, the fleet frame's 1-8 km band
        // is a regular rectangular lattice of light and dark quads running the
        // full width of the frame. That lattice is the LOD disc's own topology:
        // vN is a per-VERTEX varying, the outer rings are hundreds of metres
        // across, and a linearly interpolated normal seen at three degrees
        // shades every triangle as a flat facet. It is the same failure the foam
        // terms were already moved off vJ for, still live on the one varying
        // that sets the whole surface.
        //
        // baseP is the identical wave train evaluated PER PIXEL, and out there
        // the vertex shader is only summing two or three octaves anyway — so the
        // crossover costs no detail at all and removes the facets outright. The
        // near field keeps vN because it carries the 7.1 m and 4.05 m components
        // that baseP's three octaves do not.
        // Crossover pulled in from 150-600 m to 45-240 m. The mesh carries ~6
        // octaves at 80 m and only ~3.9 at 250 m, while baseP carries 6 per
        // pixel out to 240 m, so across the whole 150-600 m band the varying
        // was the LOWER-detail of the two and it was faceted as well. That band
        // is exactly where the hard-edged specular blades were measured
        // (approach x 0.16-0.30, y 0.595-0.665, triangle stepping along the
        // upper edge at 1.75x the neighbouring median): a narrow specular lobe
        // on a linearly interpolated normal draws the triangle, not the wave.
        // Under ~45 m vN still wins, because there the mesh has 8 octaves and
        // carries the 7.1 m and 4.05 m components baseP does not.
        base = mix(base, baseP, smoothstep(45.0, 240.0, dist));
        // THE FAR FIELD MUST RESOLVE DOWN, AND PAST 600 m IT WAS DOING THE
        // OPPOSITE. Out there base is 100% baseP — three analytic Gerstner
        // octaves with nothing stochastic in them — and two crossed sinusoidal
        // trains at grazing incidence beat into a regular interference grid.
        // Measured on the fleet shot, that band carried 1.6-2.3x the plates'
        // high-frequency energy on a rectangular pitch of 6.9 / 8.4 / 9.5 px,
        // where it should be carrying less. Widening the fade cannot help: the
        // term itself IS the lattice. So the far normal is flattened toward the
        // plane, which is what an unresolvable wave train physically looks
        // like, and the slope it gives up is paid back below as roughness —
        // which cannot alias, because it only widens the specular lobe.
        float farFlat = smoothstep(650.0, 2400.0, dist);
        base *= 1.0 - 0.84 * farFlat;
        vec3 N = normalize(vec3(-(base.x + sl.x), 1.0, -(base.y + sl.y)));

        float NoV = clamp(dot(N, V), 1e-3, 1.0);
        float NoL = clamp(dot(N, L), 0.0, 1.0);
        // gain trimmed from 0.55 because the footprint LOD retires far more
        // detail than the distance LOD did, so 'lost' now runs a lot hotter
        // (never use backticks in a comment inside a GLSL template literal —
        //  they terminate the JS string and the shader source becomes code)
        // Conversion factor cut from 0.40. 'lost' reaches 0.45 in the fleet
        // shot's mid field, which was pushing rough to 0.25 there — and a
        // roughness of 0.25 both dims the mirror by the facet-shadowing term
        // AND widens the specular lobe past the point where any facet can
        // spark. The measured consequence was a local sd of 12.5 where the
        // plates run 36-40: a smooth sheet. Roughness has to pay for the detail
        // the LOD dropped, but it was being charged half again too much.
        // Conversion trimmed again with the window fix: the layers now retire a
        // decade of footprint earlier, so 'lost' reaches its ceiling much closer
        // in, and at 0.27 that was pushing the whole mid field to a 0.30
        // roughness — which both dims the mirror and widens the specular lobe
        // past the point where any facet can spark. The far field is not a
        // mirror, but it is not matte either.
        // The one aperiodic term that stays alive to the horizon, and it is
        // deliberately a LOBE WIDTH rather than a normal direction: 55 m cells
        // are still tens of pixels across at 2 km, so the far sea keeps patchy
        // sheen — brighter where the water is momentarily smoother, duller
        // where it is not — without keeping anything that can beat into a grid.
        float farRuf = fbm(vec3(w * 0.018 + wdU * (uTime * 0.55), uTime * 0.03), 3) * 0.5 + 0.5;
        float rough = clamp(uRough0 + lost * amp * 0.21 + smoothstep(60.0, 3200.0, dist) * 0.045
                          + farFlat * (0.022 + 0.085 * farRuf), 0.026, 0.34);

        /* ---- foam field ---- */
        vec2 fUv = (w - uFoamOrigin) / uFoamSpan + 0.5;
        vec3 fm = vec3(0.0);
        float inBuf = 0.0;
        if (fUv.x > 0.0 && fUv.x < 1.0 && fUv.y > 0.0 && fUv.y < 1.0) {
          fm = texture2D(uFoam, fUv).rgb;
          vec2 e = min(fUv, 1.0 - fUv);
          // THE SEAM, AND WHY IT WAS DEAD STRAIGHT.
          //
          // This is the foam buffer's own rectangle edge, and the frame is
          // looking along it at about three degrees. 0.045 of a 1700 m span is
          // 76 m of WORLD range, and at ~850 m on a grazing sightline 76 m of
          // range compresses to roughly two screen pixels — so the whole
          // crossfade happened inside one hairline, and two discontinuities
          // landed on it at once: fm went to zero while crestNow jumped by
          // 1/0.55. A perfectly horizontal 35-level step 1200 px long.
          //
          // 0.22 is 375 m of range, which at the same distance is ~20 px. The
          // fade is now a gradient nobody can point at, and the magnitude gap
          // is closed separately (see 'raw' below and simU.uGain).
          inBuf = smoothstep(0.0, 0.22, min(e.x, e.y));
        }
        fm *= inBuf;

        // Instantaneous crest foam from the folding jacobian. vJ is a VARYING —
        // interpolated across whole triangles — and the LOD disc's outer rings
        // are hundreds of metres wide, so using it far out paints giant
        // flat-shaded foam facets. Confine it to the dense near field and let
        // the (per-pixel, filtered) foam buffer and the height-driven whitecap
        // term carry everything beyond that.
        float foldFade = 1.0 - smoothstep(110.0, 430.0, dist);
        // MEASURED, approach frame, the pale flat patch with straight notched
        // edges at (880-1600, 610-790): vJ is a VARYING, foam thresholds it
        // through a 0.18-wide window, and a narrow threshold on a linearly
        // interpolated value draws the triangle's own edges. The far-field fade
        // hid this past 430 m and could not hide it at 40 m, where the LOD
        // disc's cells are still 1-3 m and 150 px across.
        //
        // jP is the same jacobian evaluated per pixel from the same wave train
        // — it is already in scope for the crest and subsurface terms — so this
        // costs nothing and cannot facet at any distance. The 110-430 m fade
        // stays exactly as it was: it is what keeps the term off the outer
        // rings, and nothing here changes that.
        float fold = (1.0 - smoothstep(uBreakLo, uBreakHi, jP)) * foldFade;
        // capNow now thresholds the per-pixel height instead of the varying, so
        // it no longer facets and no longer has to die out with fold. It is what
        // carries whitecaps from 400 m out to the horizon.
        float hn = hP / max(uSeaScale * 2.6, 0.001);
        float lean = clamp(dot(normalize(baseP + 1e-5), wd), 0.0, 1.0);
        // Matched to the sim shader's own lean curve. At a 0.30 floor every
        // crest over the height threshold foamed at least a third regardless of
        // which way it faced, which is a third of the whitecap budget spent on
        // the backs of waves that in a real fetch-limited sea do not break.
        float capNow = smoothstep(uCapH, uCapH + 0.42, hn) * (0.24 + 0.76 * lean);
        float crestNow = max(fold * fold * foldFade, capNow) * uCrestGain;

        // Both terms above threshold an exact six-component Gerstner sum, whose
        // crests are straight lines of infinite length. The foam buffer chops
        // those into short crests before it ever writes them; this instantaneous
        // near-field term has to be chopped by the SAME field or the near water
        // goes back to being a lattice while the mid-ground is water. Identical
        // maths to the sim shader, deliberately.
        vec2 segD = w - wd * uTime * 2.4;
        vec2 segW = vec2(dot(segD, wcU) / 52.0, dot(segD, wdU) / 110.0);
        crestNow *= 0.14 + 0.86 * smoothstep(0.20, 0.58, fbm(vec3(segW, uTime * 0.028), 3) * 0.5 + 0.5);

        // The wake channel is deliberately NOT in here any more — it has its own
        // threshold below. Feeding it through the whitecap mask meant a wake was
        // only ever visible where the sea was already about to break anyway.
        //
        // The residual tail is added, not maxed, so its weight is a direct
        // multiplier on how much of the sea sits near the foam threshold. 0.62
        // was enough on its own to push the ambient field over the line.
        // Weight cut from 0.30 to 0.10 because the residual channel now lives
        // twenty times longer (23 s half-life instead of 0.66 s). Same integral
        // of foam over the frame, spread over the time it should have been
        // spread over all along. What the tail is FOR is the low-opacity skirt
        // in the composite, not the whitecap core.
        // The other half of the seam fix. Outside the buffer the whole whitecap
        // read comes from crestNow; inside, the buffer is supposed to take over.
        // At 0.55 the instantaneous term was cut nearly in half at the boundary
        // while fm.r — generated at a gain that never reached crestNow's levels
        // — could not make the difference up, so the two sides disagreed by
        // 1.82x across the fade. 0.82 plus the raised simU.uGain closes that gap
        // to within a few per cent, which is what makes a 20 px fade invisible
        // rather than merely soft.
        float raw = max(crestNow * mix(1.0, 0.82, inBuf), fm.r) + fm.g * 0.10;

        // shore surge, sharp leading edge on top of the simulated band
        float sd = 1e6;
        if (uIslandOn > 0.5) {
          sd = shoreDist(w);
          // THE PHASE WAS RUNNING ON THE WRONG COORDINATE. surge was a function
          // of sd — distance FROM the rock — so every stretch of coast round
          // the whole island surged on the same beat at the same height, which
          // is why it measured as a continuous white band of near-constant
          // height with a diffuse top edge: a fog skirt, not surf.
          //
          // Swell arrives as sets travelling ALONG a coast. Neighbouring
          // stretches are most of a period apart, and the set size itself
          // wanders over a few hundred metres of shoreline, so at any instant
          // some of the base is breaking hard, some is draining and some is
          // bare wet rock. along is arc length round the island, which is the
          // only coordinate that can carry that.
          vec2 sv = w - uIslandC.xz;
          float along = atan(sv.y, sv.x) * uIslandR;
          float setN = fbm(vec3(along * 0.0042, uTime * 0.055, 3.7), 3) * 0.5 + 0.5;
          // 1/0.0165 = 61 m between breakers along the base; the sd term keeps
          // the old cross-shore travel so a set still runs IN at the rock.
          float surge = 0.5 + 0.5 * sin(uTime * 0.62 - along * 0.0165 - sd * 0.034 + setN * 6.2);
          // run-up then drain. A breaker throws fast and the backwash takes
          // several seconds, so the envelope is a sawtooth and the stretches
          // that are draining show rock instead of white water.
          surge = pow(surge, 1.9);
          // depth gradient: where the rock shelves steeply the swell reflects
          // and there is little broken water, where it shoals the break is
          // wide. shoreDist is a signed field, so its gradient is exactly that.
          float shelf = clamp(length(vec2(dFdx(sd), dFdy(sd))) / max(foot, 1e-3), 0.0, 2.0);
          float shoal = 0.45 + 0.85 * (1.0 - smoothstep(0.55, 1.35, shelf));
          float setSize = 0.22 + 1.35 * smoothstep(0.28, 0.86, setN);
          float reach = 3.5 + 27.0 * surge * setSize * shoal * (0.55 + uSea * 0.9);
          // and the broken water itself is torn at breaker scale rather than
          // painted on: 18 m cells running up the beach at swell speed.
          float brk = 0.34 + 0.92 * (fbm(vec3(vec2(along, sd) * 0.055, uTime * 0.30), 3) * 0.5 + 0.5);
          raw += (1.0 - smoothstep(0.0, reach, max(sd, 0.0))) * step(-10.0, sd)
               * 0.74 * (0.14 + 0.94 * surge) * brk;
        }

        /* ---- break the foam up so it never reads as paint ---- */
        vec2 fd = wd * uTime * 0.010;

        // 7 m ragged fingers. This tap WAS the measured 21 px lattice, and no
        // amount of warping was going to save it: the warp has to be many tile
        // widths to destroy registration and the tile is only 7.4 m. So it is
        // not a texture any more. Simplex has no period at all — the gust field
        // above already proves that carries this kind of structure — and three
        // octaves at 1/0.135 = 7.4 m reproduces the same feature size with no
        // lattice to find. Costs three snoise calls and removes an entire class
        // of failure permanently.
        float bB = clamp(fbm(vec3(w * 0.135, uTime * 0.02), 3) + 0.5, 0.0, 1.0);
        // The 3.3 m clump tap was the lattice. Belt and braces on top of the
        // warp: multiply it by a SECOND tap of a different channel at 1/0.1181 =
        // 8.5 m, a scale ratio of 2.54 (deliberately not near an integer, which
        // is how the old 19.0/6.30 = 3.016 pair beat into a visible 53 px
        // correlation). A product of two fields whose periods do not share a
        // small common multiple has no motif you can learn.
        // The 8.5 m companion is simplex now for the same reason bB is. Measured
        // after bB went aperiodic, one lag survived at r = 0.101 (26 px at the
        // bow crop's 0.30 m/px, i.e. 7.8 m), which is exactly this tap's tile.
        // Two texture periods multiplied together still have a period.
        float bC = texture2D(uFoamTex, rot(wf, 1.90) * 0.300 - fd * 1.7).g
                 * (0.62 + 0.78 * clamp(fbm(vec3(w * 0.118, uTime * 0.03 + 9.0), 2) + 0.5, 0.0, 1.0));
        float bD = texture2D(uFoamTex, rot(wf, -0.70) * 0.100 + fd * 2.1).b;   // 16 cm bubbles
        float bE = texture2D(uFoamTex, rot(wf, 2.60) * 0.380 - fd * 3.4).b;    // 4 cm bubbles
        // The bubble taps have to retire on FOOTPRINT, not on distance. A 16 cm
        // cell is a pixel across at 250 m and a tenth of a pixel at 2.5 km, and
        // a mip average is not the same thing as being gone: it leaves a
        // constant-amplitude fizz at whatever the mip resolves to, which is the
        // screen-constant grain the critique measured at a fixed 2-3 px from
        // 40 m all the way to 400 m.
        // Same feature-size-in-pixels rule as the chop layers above: full while
        // the cell is 2.5 px, gone by 1 px. A mip average of a cell you cannot
        // resolve is not "the cell, softened", it is a constant-amplitude fizz
        // at whatever the mip happens to land on — which is precisely the
        // screen-constant grain the critique measured from 20 m to 600 m.
        float fBub = 1.0 - smoothstep(0.064, 0.160, foot);  // 16 cm cells
        float fFiz = 1.0 - smoothstep(0.016, 0.040, foot);  // 4 cm cells
        float nearB = (1.0 - smoothstep(30.0, 210.0, dist));
        // Breakup has to survive as far out as it is resolvable and no further.
        // This was keyed on raw distance (600-5200 m), which at a grazing view
        // meant a 3.3 m clump was still modulating the foam where its footprint
        // was three metres — one pixel per clump. On footprint it retires toward
        // neutral exactly when it stops being a clump.
        float midB = 1.0 - smoothstep(1.30, 3.30, foot);

        // ---- WHERE a cap exists, decided separately from HOW BRIGHT it is ----
        //
        // One 0.20-wide threshold was doing both jobs and it cannot do both. A
        // narrow window on a smooth field means every square metre of a large
        // swell's windward face crosses the bar within a metre of its
        // neighbour, so the sea rendered as solid unbroken sheets — measured,
        // one contiguous L>0.6 cap of 28,660 px with a 387x180 bbox, 24% of the
        // frame width, against 1,639 px and 8% in refs/ships. Forcing that back
        // down by moving the window only ever traded coverage for a hard edge,
        // and the composite then had to square the blend weight to protect the
        // midtones, which is what emptied the 0.50-0.65 band and split the
        // histogram into black water plus white paint with no water between.
        //
        // So coverage gets its own field. A whitecap is born from a breaking
        // crest and is bounded by the crest SEGMENT that broke: aperiodic
        // simplex at 1/0.0265 = 38 m with a 14 m tear multiplied over it bounds
        // a patch to well under the two hull lengths the plates show, and
        // because it has a genuine gradient at its edges, half-covered water
        // becomes a legitimate value instead of something to suppress. It
        // drifts downwind slightly slower than the crests so patches are born
        // and die rather than riding one wave forever.
        // AND THE FIELD HAS TO BE ANISOTROPIC THE OTHER WAY ROUND. A crest is a
        // long line and an isotropic mask crossing it still leaves segments as
        // long as its own cells, which is how a 401 px cap survived three
        // scales of tearing. What actually bounds a whitecap is the length of
        // crest that tripped — short — while the foam it sheds trails downwind
        // — long. So the cells are compressed ACROSS the wind (24 m, cutting
        // the crest into breaker-sized pieces) and stretched along it (70 m,
        // which is the streak). 2.8:1, well inside what a real cat's paw runs,
        // and it is a mask on an already-stochastic field rather than another
        // comb laid on the surface.
        vec2 capW = w - wd * (uTime * 1.15);
        vec2 capP = wdU * (dot(capW, wdU) * 0.55) + wcU * (dot(capW, wcU) * 1.55);
        float capA = fbm(vec3(capP * 0.0265, uTime * 0.030), 3) * 0.5 + 0.5;
        float capB = fbm(vec3(capP * 0.0715 + 47.3, uTime * 0.048), 2) * 0.5 + 0.5;
        // Three scales, because "ragged at every scale" is the whole read: 38 m
        // sets where foam exists, 14 m tears across them, 11 m holes inside
        // those. Two scales alone still left contiguous caps of 2,806 px where
        // refs/ships holds 375. The multiplier below is raised to keep the mean
        // of the product where it was, so this buys raggedness and not a
        // coverage cut.
        float capC = fbm(vec3(capP * 0.092 + 13.1, uTime * 0.070), 2) * 0.5 + 0.5;
        float capOcc = smoothstep(0.42, 0.76, capA)
                     * (0.16 + 0.84 * smoothstep(0.28, 0.66, capB))
                     * (0.30 + 0.70 * smoothstep(0.24, 0.60, capC));

        float mask = raw * (0.20 + 1.14 * gust) * (0.28 + 1.10 * mix(0.55, bB, midB))
                   * (0.10 + 2.00 * capOcc);
        // A fetch-limited northern sea at this state carries roughly 5-15%
        // whitecap coverage. Measured on the previous build this window was
        // passing 55-70% of the frame, which reads as wet asphalt rather than
        // water: it WAS the grey slush, it erased the glitter road (specular is
        // gated on 1 - foam), and it left the subsurface term visible only in
        // the few unfoamed gaps, where it bloomed into flat mint patches.
        //
        // Two changes, and the second matters more than the first. The window is
        // moved up so the threshold sits near the top of the mask distribution
        // instead of near its median, and it is NARROWED from 0.38 wide to 0.16
        // so it behaves as a threshold rather than a ramp — a wide window means
        // most of the sea sits part-foamed, which is the definition of slush.
        float foam = smoothstep(uFoamLo, uFoamHi, mask) * uFoamGain;
        foam *= mix(1.0, 0.30 + 1.20 * bC, midB * 0.90);
        foam *= mix(1.0, 0.42 + 1.10 * bD, fBub * 0.85);
        foam *= mix(1.0, 0.55 + 0.95 * bE, fFiz * 0.55);
        // SUB-PIXEL COVERAGE, and it is the last thing holding the tail up. All
        // three taps above retire on footprint, so past a few hundred metres
        // every cap pixel is multiplied by exactly 1.0 and saturates: a flat
        // plateau of identical values, which is what the residual second lobe
        // at L 0.70-0.80 is made of. But a cap at a kilometre does not fill its
        // pixel either — what the pixel holds is some fraction of foam over
        // water, and that fraction varies. Like the far-field variance term
        // this is an ensemble statistic, so it fades IN as the resolvable taps
        // fade out and never retires itself. Mean-neutral by construction.
        float subFiz = fbm(vec3(capP * 0.115 + 71.3, uTime * 0.085), 2) * 0.5 + 0.5;
        foam *= mix(1.0, 0.50 + 1.00 * subFiz, 1.0 - midB);
        // DO NOT ADD A RENORMALISING GAIN HERE. IT IS NOT THE OCEAN'S CEILING.
        //
        // The caps measure grey: across all three shots and every swell phase
        // not one water pixel reaches 0.85 display, where refs/Royal_fleet_2
        // puts 0.4% of its water above that, and that small white tail is much
        // of what makes its foam read as foam. The obvious reading is that the
        // three breakup taps above multiply the cap cores down before the
        // composite squares them, so a gain here should buy the tail back.
        //
        // It does not. Tried at 1.20: whitecap coverage went 4.4/6.1/6.2 to
        // 4.6/6.3/6.5 per cent and the fraction over 0.70 went 2.5/1.7/15.3 to
        // 2.9/2.0/16.2, while the fraction over 0.85 stayed at 0.0 on every
        // shot. Pure area, no core, which is the exact trade that cost the last
        // round ten points.
        //
        // The reason is that the ceiling is global and sits outside this file.
        // Measured on the same frames, the SKY band — sunlit storm cloud, the
        // brightest thing in the render — runs p99 = 0.752 with 0.0% over 0.85,
        // against 0.911 and 7.0% in the plate. Nothing in this scene can make a
        // highlight above about 0.80 display, so foam cannot either, and every
        // attempt to buy one from inside the ocean only widens the mid-bright
        // band. It is a tone-curve or grade question for postfx, not a foam one.

        // The wake gets its own, much lower threshold. Routed through the
        // whitecap threshold above, anything under about 0.7 strength vanished
        // entirely, so a trail faded to a smudge a hull-length astern instead of
        // running back as a trail. This is what makes it read as a V. The window
        // is narrower than it was: at 0.16 the faintest drift in the buffer went
        // opaque, which is how fourteen hulls wove a grid over the whole bay.
        float wakeM = fm.b * (0.52 + 0.70 * bB) * (0.55 + 0.75 * bC);
        // A WAKE IS BUBBLES, NOT A DECAL. bB and bC are 7-8 m fields, so before
        // this the smallest thing inside a wake was eight metres across and the
        // interior measured as texture-free — a flat white stroke with a
        // razor-straight top edge at bow (30-160, 655-685). The whitecaps are
        // already broken with 16 cm and 4 cm bubble taps; the wake gets the
        // same two, on the same footprint retirement so they neutralise rather
        // than fizz once they mip out.
        wakeM *= mix(1.0, 0.40 + 0.95 * bD, fBub) * mix(1.0, 0.55 + 0.80 * bE, fFiz);
        // Raised from 0.30: at that threshold a hull's faintest drifting residue
        // went fully opaque, which is how fourteen fleet wakes wove a grid of
        // bright lines across the whole bay.
        // Threshold raised again and the ceiling brought down. With the wake
        // channel's half-life moved from 1.0 s to 7 s the buffer holds far more
        // of every stamp, so the same window passes a much wider trail: the
        // fleet frame came back with a white plume behind every hull two beams
        // wide. The trail should be a short crisp streak that dies within two
        // hull lengths, and the low-opacity skirt below is what feathers it.
        // 0.40 wide at 0.86 opacity on a smooth analytic gaussian is a ribbon
        // with a razor edge and nothing inside it. The ramp is 0.65 wide now, so
        // the trail has a translucent shoulder the bubble taps above can
        // actually modulate — that is what turns a decal into water.
        //
        // But the ONSET has to stay where it was. Rendered with the fleet in,
        // dropping it to 0.34 turned fourteen 50 m V's into white bands that
        // crossed each other over the whole bay: a wide ramp starting low passes
        // the buffer's faintest drift at useful opacity, and fourteen faint
        // drifts add up to a snowfield. Onset back at 0.55, and the ceiling down
        // to 0.48 — squared by the composite below that is a 0.22 blend, which
        // against near-black water still reads unmistakably as a trail without
        // reading as paint.
        // Ceiling down 0.60 -> 0.44. Phase-averaged over a full swell period the
        // three shots put their 99th percentile at 0.64, 0.67 and 0.83 display
        // where both northern-sea plates sit at 0.42-0.45, and with the fleet
        // hidden the same band drops by more than a stop: the top of this frame
        // is wake, not whitecap. A wake should be the second brightest thing in
        // the water, never the brightest.
        // ONE FLAT CEILING GOT THE SCALE ORDERING EXACTLY BACKWARDS. Measured
        // on approach, the waterline band under the hero hull runs p50 0.162
        // with 0.4% over L 0.6, while the same band under a fleet hull three
        // times further away runs p50 0.562 with 23.2% over L 0.8. The nearest
        // and largest hull in the money shot had 3.5x LESS water contact than a
        // smaller distant one. The cause is resolution, not registration: a
        // distant wake is a whole trail averaged into a few pixels, so it comes
        // out solid, while a near wake is the same energy spread over ten
        // thousand pixels and each one is faint. So the ceiling has to rise as
        // the trail is resolved and fall as it merges.
        float wakeCeil = mix(0.66, 0.28, smoothstep(70.0, 760.0, dist));
        foam = clamp(max(foam, smoothstep(0.50, 1.16, wakeM) * wakeCeil * uFoamGain), 0.0, 1.0);

        // a thin bright lip where the foam sheet tears
        float lip = smoothstep(uFoamLo - 0.20, uFoamLo - 0.06, mask) * (1.0 - smoothstep(uFoamLo - 0.06, uFoamLo + 0.12, mask));

        /* ---- body: Beer-Lambert through the water column ---- */
        // trough exponent raised from linear: a trough is not just deeper, it is
        // also looking down a longer slant path, and the difference between "dark
        // teal" and "near-black" is entirely in how fast this term runs away
        float trough = max(0.0, -hP);
        float depth = uBaseDepth + trough * 2.60 + trough * trough * 0.42 + (1.0 - NoV) * 1.4;
        vec3 tr = exp(-uExt * depth);
        vec3 body = mix(uDeep, uShallow, tr);
        body += uTint * (1.0 - tr.g) * 0.022;
        // Volume backscatter — sunlight that turned around inside the water.
        // Everything in this block is a FLOOR: it is added regardless of depth,
        // so whatever it sums to is the darkest the sea can ever get. That is
        // the number the trough test is really measuring, and at 0.014 plus a
        // flat sky term it was landing around 0.04 radiance, which after
        // exposure is a visible teal, not black. Both terms cut hard and the
        // backscatter now attenuates with the same column the body does, so it
        // dies in the troughs instead of lighting them.
        body += uSubsurf * uSunCol * uSunI * 0.0072 * (0.28 + 0.72 * NoL) * tr * tr;
        // Ambient into the column. Taken at 33 degrees rather than at the zenith
        // because the zenith knot is the bluest thing in the dome and this term
        // is a FLOOR under the darkest water in the frame — sampling it there
        // was quietly setting the hue of every trough to blue.
        // Raised from 0.0045. Measured on the shadow side of the bow frame's
        // foreground: mean 12/255 with the 95th percentile at 14, i.e. eight
        // hundred by a hundred and thirty pixels of undifferentiated black.
        // Troughs must go near-black, which the plates put at 0.02-0.04, and
        // this is the term that sets exactly that floor — it is added regardless
        // of depth. Deep water is not unlit, it is dimly lit by the whole sky.
        // ...and it was multiplied by tr, which is exp(-uExt * depth) and
        // therefore ~1e-4 two metres down. So "the floor under the darkest
        // water in the frame", the term the comment above says is added
        // regardless of depth, was worth nothing at all in exactly the places
        // it was written for, and deep water rendered as the constant uDeep.
        // A fraction of the skylight entering a column comes back out of it no
        // matter how deep the column is; that fraction is unattenuated here.
        body += skyDomeNoSun(normalize(vec3(wd.x, 0.55, wd.y))) * (0.0052 + 0.0058 * tr);

        /* ---- subsurface through a backlit crest: the money shot ---- */
        // Measured, the previous version peaked at about 0.15 x uSubsurf x uSunI
        // — roughly a tenth of the horizon sky it has to read against, which is
        // why it never registered as a glow. Two things were wrong and both are
        // structural, not a gain problem:
        //
        //  1. Thickness was a smoothstep-shaped RAMP over the top 40% of the
        //     wave, so the term spread evenly across the whole upper half of
        //     every crest. That is a wash, and a wash just tints the sea green.
        //     Real transmission falls off EXPONENTIALLY with path length, which
        //     concentrates it into a thin band right at the top edge — that
        //     band is the effect. Same total energy, a fifth of the area, five
        //     times the peak.
        //  2. The gates multiplied out to about 0.2 even in the ideal case.
        //
        // The exponential fix was right and its NORMALISER was wrong, which
        // made it worse than the ramp it replaced. Thickness was measured against
        // ampP * 0.62 off a ampP * 0.30 floor — full strength only at 6.1 m —
        // while the wave train's RMS height is 0.373 * ampP = 2.5 m. So a real
        // crest at 1.4 sigma reached above = 0.37 and exp(-0.63 * 11) = 0.00095.
        // The whole effect was multiplied by a thousandth of one on every pixel
        // that was not a 2.5-sigma freak. Normalise against sigma instead: the
        // band now saturates at 1.55 sigma, which the sea reaches on roughly
        // one crest in fifteen, and decays over about 0.9 sigma below it — a
        // ~40 cm glowing edge on a 2.5 m crest, which is the reference read.
        float toSun = clamp(dot(-V, L), 0.0, 1.0);
        // broad forward-scatter lobe with a hot core: thin water scatters
        // forward strongly over a wide arc, it does not act like a mirror
        float fwd = 0.30 * pow(toSun, 1.5) + 0.70 * pow(toSun, 5.0);

        // Verified by rendering with uSSS forced to zero: at 0.28 sigma over a
        // 3.8 decay this term stopped being a rim and painted a pale sheet over
        // the whole near-left quadrant, because one near swell face fills a
        // third of the frame and all of it sat above the line. The band has to
        // be set so that a WHOLE CREST does not qualify — only its top.
        // THE structural bug, and the reason no amount of gain ever made this
        // read. Thickness keyed on height alone (full strength only above ~1.3
        // sigma) and was then MULTIPLIED by a steepness gate — but a Gerstner
        // crest's gradient goes to zero at its own apex, so steepness has
        // already collapsed to ~0.15 by the time the exponential switches on.
        // The two factors were anti-correlated and their product was small
        // everywhere: measured, the band where both exceeded 0.5 simultaneously
        // did not exist.
        //
        // Steepness is not a gate, it is part of the thickness. The sun enters
        // the far side of the crest and leaves through a sheet whose thickness
        // is the drop below the crest line DIVIDED by how steeply the face
        // falls away, so a steep face buys height. A 0.9-slope face at 0.6
        // sigma is as thin as a lazy shoulder at 1.4 sigma — and the steep face
        // is the one the plates actually glow along, because it is also the one
        // turned toward the camera.
        float steepN = clamp(length(baseP) * 2.30, 0.0, 1.45);
        // Balance measured by rendering. At a 0.62 steepness credit off a 0.72
        // line the steepness term ran away with it: a fully steep face saturated
        // the band from 0.9 sigma upward, and in the approach frame one near
        // swell face is 400 px of frame, all of it above that line — the pale
        // mint wash at (880-1350, 700-830). Credit cut to 0.38, line raised to
        // 0.95, decay steepened to 4.2. The band is now the top ~15% of a wave's
        // height on a steep face and nothing at all on a lazy one, which is a
        // ~40 cm lit edge on a 2.5 m crest.
        // Line raised again and the decay steepened again, and this time the
        // evidence is a blind comparison rather than a crop: the reject called
        // out "broad parallel cream-yellow bands, each several hundred metres
        // long, each ending in a hard unfeathered edge" as the single biggest
        // read-difference from the plate, and this term is what paints them. At
        // a 0.95 line over a 4.2 decay the band was still most of the top third
        // of a crest, which at 200 m is forty pixels tall and reads as a
        // sandbank. 1.18 over 7.0 is the top few per cent of the wave only.
        // AND THE THIRD TIGHTENING WENT PAST THE POINT WHERE THE TERM EXISTS.
        // Measured with the shader's own uDebug = 5 channel, on all three shots
        // and at every swell phase, the fraction of water where sss clears 0.08
        // is 0.0%. Not small, zero. A 1.18 line over a 7.0 decay needs sig plus
        // the steepness credit past 1.66 before the exponential is even a tenth,
        // which is the top 2% of crests, and the away / rim / gust / bB /
        // filament masks then take four fifths of that. No gain fixes an area of
        // zero, which is why the critique has called this term unreadable in
        // three consecutive rounds while the gain was tripled underneath it.
        //
        // 0.98 over a 4.0 decay puts the band on the top ~12% of a steep crest
        // and still nothing at all on a lazy one. The two things that made the
        // wide version paint cream sandbanks are both still in place and are
        // what make this safe now: sssFar retires the term at 120-420 m, where
        // a 40 cm lit edge stops being resolvable, and the 1.1 m filament mask
        // below breaks what is left into streaks along the crest.
        float lift = clamp((sig + 0.38 * steepN - 0.98) / 0.72, 0.0, 1.0);
        // Beer-Lambert down from the crest line, in sigmas rather than in
        // metres so it tracks sea state instead of drifting with it.
        float thin = exp(-(1.0 - lift) * 4.00);

        // the face has to lean away from the sun for light to come through it
        float away = clamp(dot(normalize(-baseP + 1e-5), -normalize(L.xz + 1e-5)) * 1.4 + 0.34, 0.0, 1.0);
        // A crest also glows hardest when you are looking along its edge rather
        // than down onto it, because that is the longest sightline through the
        // thinnest water. This is what turns the term from "bright patch on top
        // of a wave" into "lit rim", so it is weighted hard: at 0.85 the whole
        // back of every swell qualified and the sea went green.
        vec3 NP = normalize(vec3(-baseP.x, 1.0, -baseP.y));
        // Exponent cut from 2.0. A crest face turned toward the camera runs
        // dot(NP,V) around 0.4-0.6, so squaring landed the term at 0.16-0.36 and
        // then the (0.10 + 0.90 * rim) gate took another 60% off it — a second
        // hidden gain cut on the very faces that are supposed to carry the
        // effect. 1.45 keeps the "looking along the edge" bias without gutting
        // the near faces.
        float rim = pow(1.0 - clamp(dot(NP, V), 0.0, 1.0), 1.45);

        float lowSun = clamp(1.20 - abs(L.y) * 1.15, 0.30, 1.0);
        // Everything feeding this is now reconstructed per pixel, so it no
        // longer facets and no longer has to be retired early to hide that. It
        // still fades out at range, but only because a 30 cm rim on a wave 3 km
        // away is sub-pixel and would just alias.
        // Fade pulled in from 1600-4200 m. The band is a ~40 cm lit edge on a
        // 2.5 m crest; at 900 m that is already a third of a pixel tall, so
        // past there the term stops being a rim and becomes a wash that tints
        // whole crest lines olive — which is what the fleet frame's broad cream
        // bands were made of. It has to die where it stops being resolvable,
        // not a kilometre later.
        // Pulled in again, hard, from 700-2400 m. The blind comparison found
        // "broad parallel cream-yellow bands several hundred metres long, each
        // filled with a blotchy mottle" across the lower third of the frame,
        // and this term is what paints them: past a few hundred metres a 40 cm
        // lit crest edge is a fraction of a pixel, so the term stops being a rim
        // and becomes a wash that tints whole crest LINES olive. It has to die
        // where it stops being resolvable, which is 300-900 m, not 2.4 km.
        float sssFar = 1.0 - smoothstep(120.0, 420.0, dist);
        // The gates used to multiply out to ~0.23 even in the ideal case, which
        // is a second, hidden gain cut on top of the thickness one, AND their
        // floors let water that satisfies none of the geometry through at a
        // fifth strength — which is a tint. Ceilings up, floors down: a crest
        // that qualifies keeps nearly all its energy, one that does not gets
        // essentially nothing.
        // The steepness gate is gone — it now lives inside the thickness, where
        // it belongs — so what is left is the two genuine geometric conditions:
        // the face must be turned away from the sun, and you must be looking
        // across the crest rather than down onto it.
        float sss = fwd * thin * (0.06 + 0.94 * away) * (0.26 + 0.74 * rim) * lowSun * sssFar;
        // Everything above is a smooth function of the wave train, so the term
        // paints smooth amoeba-shaped fields — measured, 200-400 px of flat
        // cream in the fleet frame's mid-ground, which reads as a sandbank, not
        // as light. Real crest transmission is streaky for a physical reason:
        // the same cat's-paw roughness that whips a crest into breaking also
        // aerates the top few centimetres, and aerated water scatters far more
        // than clear. So modulate by exactly the two aperiodic fields the foam
        // is broken with — the ~85 m gust field and the 7 m ragged tap — and
        // the glow arrives as wind-aligned streaks along the crest instead of a
        // solid patch. Mean is cut ~30%, which uSSS gives back.
        sss *= (0.30 + 1.05 * gust) * (0.45 + 0.80 * bB);
        // THE KHAKI PATCHES, and neither of the two fields above can break them.
        // gust is an 85 m field and bB is 7.4 m; the patch the critique measured
        // at approach (960-1150, 740-790) is a single near swell face where
        // sig + 0.38*steepN clears the 1.18 line over hundreds of pixels at
        // once, and an 85 m modulation across a 200 px feature is a shade, not a
        // break. A metre-scale mask is the only thing that can turn a lit FIELD
        // into lit FILAMENTS, and filaments along the crest is what the plates
        // actually show. 1/0.9 = 1.1 m, thresholded hard so most of the field
        // gets nothing at all.
        sss *= smoothstep(0.35, 0.75, fbm(vec3(w * 0.9, uTime * 0.4), 2) * 0.5 + 0.5);

        // Warm the transmitted colour toward the sun. Pure palette subsurface is
        // a saturated teal; light that has been through half a metre of northern
        // water and come out the far side is olive-gold at the edge and only
        // turns green deeper in, which is what the plates show.
        // Palette subsurface is a 1:5.5:4 teal. At mix 0.48 it still landed on a
        // 0.87:1.00:0.94 mint, and with the gain it had it painted whole flat
        // fields of it — the algae-bloom patches the critique found. Pulled 0.72
        // of the way to the sun it becomes a green-gold that registers as
        // brightness first and hue second, and the gain is cut by a factor of
        // 2.6 so it is a thin bright rim on a small minority of crests, never a
        // colour field.
        // Pulled back from 0.72. At that mix the transmitted colour was 1:1.08:1
        // — white with a rumour of green — so even when the term did fire it
        // read as haze rather than as light coming THROUGH water. 0.58 gives
        // 1:1.37:1.25, a green-gold that still registers as brightness first;
        // the restructured thickness above is carrying the read now, so the
        // colour no longer has to be bleached to be seen.
        // PALETTE.subsurface is a 1:2.3:2.0 teal, and every attempt to use it
        // directly has produced mint. Light that has crossed half a metre of
        // turbid northern water and come out the far side is olive-GOLD: red
        // survives because the path is short, blue is gone because dissolved
        // organics eat it first. So the tint is built R ~= G >> B, which is what
        // makes the term read as sunlight coming through water rather than as a
        // green patch painted onto it.
        // Blue pulled back up. At vec3(0.46, 0.42, 0.30) the transmitted colour
        // was R:G:B = 1 : 0.91 : 0.65, which is the hue of dry sand, and a
        // sand-coloured band lying along a crest reads as a sandbank however
        // bright it is. 1 : 0.92 : 0.78 is still unmistakably warm against a
        // grey-green sea but no longer sits in the beach part of the wheel.
        vec3 sssCol = mix(uSubsurf, uSunCol, 0.55) * vec3(0.46, 0.42, 0.36);
        // the glow lives in the water, so foam sitting on top of it hides it
        body += sssCol * uSunCol * uSunI * sss * uSSS * (1.0 - foam * 0.85);

        /* ---- reflection ---- */
        vec3 R = reflect(-V, N);
        R.y = max(R.y, 0.004);
        // The mirror direction is a poor guide to what a rough sea at grazing
        // actually reflects. The lobe is wide, the lower half of it is clipped
        // by the surface itself, and the sightline runs through kilometres of
        // marine haze. Measured, sampling the raw mirror direction put the
        // mid-ground on sky at 10-20 degrees elevation, which in this dome is
        // (1.11, 1.16, 1.13) — neutral to four percent — and that is the whole
        // reason the sea rendered as achromatic grey at 0.08 saturation while
        // the plates sit at 0.22. Pulling the sample down toward the horizon
        // knot gives the sea the haze band's warmth, which is what makes the
        // reference water read olive rather than steel.
        vec3 refl = skyDome(vec3(R.x, R.y * uSkyBias, R.z), 0.0);
        // THE HUE MISS WAS NEVER IN uDeep/uShallow — THOSE ARE ALREADY WARM.
        //
        // Measured, every water sample in every frame came back B >= G > R at
        // 0.11-0.25 saturation, while refs/ships mid-water is 92.5/79.8/59.2 at
        // 0.36 and its far water 134.1/114.0/81.5 at 0.39 — both strongly
        // R > G > B. The mirror is 60-80% of the mid-tone (Fr * (1 - hide), and
        // hide only reaches its cap in genuine troughs), so the mirror sets the
        // hue of the frame and the body barely gets a vote.
        //
        // Two corrections. uSkyBias drops to 0.16 so the lookup lands in the
        // horizon knot rather than in the neutral-to-blue dome above it. And the
        // grazing mirror is warmed explicitly: light arriving at 3-10 degrees has
        // crossed kilometres of marine haze, which is exactly the path that
        // reddens a sunset, so a warm bias at grazing is the physics and not a
        // grade. Ramped on 1 - NoV so the near, steeply-viewed water keeps the
        // dome's own colour.
        refl = mix(refl, refl * vec3(1.18, 1.02, 0.76), smoothstep(0.0, 0.30, 1.0 - NoV));
        // a 400 m rock seen in the water is a blurred shape, not one that
        // shatters with every 20 cm ripple: test it with mostly the wave normal
        vec3 Ro = reflect(-V, normalize(mix(vN, N, 0.30)));
        float occ = islandOcc(vW, Ro);
        refl = mix(refl, vec3(0.014, 0.016, 0.018) + refl * 0.10, occ);
        // a rough surface loses reflected energy to self-shadowing between facets,
        // which is why real sea sits a stop under the sky it is mirroring
        refl *= mix(1.0, 0.58, smoothstep(0.03, 0.30, rough));

        // THE 20-80 m BAND, which is the one the plate wins on and the one this
        // sea has never had. Measured on the bow mid-ground, mean |dL| saturated
        // by lag 6 px: everything above a few pixels was missing. The Gerstner
        // swell is 60-173 m and the detail maps top out at 4.7 m features, so
        // there is a two-decade hole in the middle, and in a real sea that hole
        // is filled by things that are not waves at all — wind lanes, cat's-paw
        // patches, cloud shadow. It belongs on the REFLECTION rather than on the
        // normal, because that is physically what those are: patches where the
        // surface is locally rougher and therefore mirrors less sky.
        // 1/0.022 = 45 m, drifting downwind at 1.4 m/s.
        refl *= 0.78 + 0.44 * (fbm(vec3((w - wd * uTime * 1.4) * 0.022, uTime * 0.012), 3) * 0.5 + 0.5);

        // THE trough term. A trough does not see the sky its mirror direction
        // claims: the crest in front of it fills most of that solid angle, and
        // at grazing it fills nearly all of it. Without this the body can be as
        // black as Beer-Lambert likes and the trough still renders as dark sky,
        // which is what pinned the measured 1st percentile of the water at 0.098
        // display when the reference plates run their troughs to 0.02-0.04.
        //
        // It is also the term that puts a value RANGE across a swell. The near
        // field measured as one flat mid-grey sheet with a stipple on it, and no
        // amount of chop detail fixes that, because the missing structure is at
        // the scale of the wave, not the ripple.
        // Measured after the first pass at pit^2 off a 0.18 sigma line: the 1st
        // percentile of the water only came down from 0.098 to 0.071 display,
        // against 0.02-0.04 in the plates. The square was the problem — it left
        // everything from the mean down to -0.7 sigma barely touched, and that
        // band is most of the surface. Linear, off a higher line, saturating by
        // -0.88 sigma.
        // AND THE RAMP WAS TOO SHORT, WHICH IS WHAT MADE THE SEA BIMODAL. Off a
        // 0.30 line at a 0.85 slope this reaches 1.0 by -0.88 sigma, so the
        // whole sea is sorted into two populations with almost nothing between
        // them: above +0.30 sigma pit is exactly zero and the pixel keeps its
        // full mirror, below -0.88 it is exactly one and the pixel is body
        // alone. Measured on the bow frame that is exactly what came out — p50
        // 0.076 and p90 0.741, with 37% of the near water under 0.06 AND 17%
        // over 0.70 at the same time. Both northern-sea plates are unimodal:
        // p10 0.089, p50 0.165, p90 0.269, and nothing over 0.70 anywhere.
        //
        // A crest does not stop occluding the low sky the moment it rises above
        // the mean, it occludes progressively less all the way to its top.
        // Starting the ramp at +1.05 sigma and halving the slope spreads the
        // same occlusion across the whole height distribution instead of
        // switching it on at the waterline, which is what turns two populations
        // back into one.
        float pit = clamp((1.05 - sig) * 0.44, 0.0, 1.0);
        // This and 'hide' below are the SAME physical argument — a trough does
        // not see the sky its mirror direction claims — applied twice, and
        // multiplied together they took a deep trough to about one per cent of
        // its mirror. Measured on the shadow side of the bow foreground: mean
        // 11.5/255 with a standard deviation of 2.1 over eight hundred by two
        // hundred pixels. That is not dark water, it is a hole. hide is the one
        // that belongs (it replaces mirror with BODY, so it darkens and keeps
        // the sea's own colour); this one only has to add the bias, not repeat
        // the whole argument.
        refl *= mix(1.0, 0.30, pit * (0.35 + 0.65 * (1.0 - NoV)));

        /* ---- the far field, as a statistic rather than as geometry ---- */
        // Past about a kilometre no individual wave is resolvable, and pit is
        // driven by sig — a three-octave Gerstner sum on triangles thirty metres
        // wide — so it varies far too slowly out there to carry any structure at
        // all. Measured, the fleet sea ran a local sd of 12.5 against 36-40 in
        // the plates: a mid-bright sheet, which is the exact failure the brief
        // bans. Two terms fix it, and they are the same physics as pit, just
        // taken as an ENSEMBLE instead of per wave.
        //
        // First the mean. At range you are looking at the front faces of
        // thousands of unresolved waves and at the dark backs of the next ones,
        // so the average is well under what flat-plane Fresnel would return —
        // exactly the argument 'hide' already makes for a single wave, applied
        // to the population.
        // Then the RANGE. This one must NEVER retire on footprint, because it
        // is not a resolvable feature that can mip away — it is the sub-pixel
        // variance of the wave population itself, and a real sea keeps that all
        // the way to the horizon. Wind-aligned, two scales: 36 m for the band
        // just past resolution and 118 m for the gust-scale patchiness that
        // survives to the rim.
        // Compression relaxed 0.40 -> 0.62 (2.5:1 down to 1.6:1). This was the
        // third of the four stacked anisotropies; see chopComponents.
        vec2 ensP = wdU * (dot(w, wdU) * 0.62) + wcU * dot(w, wcU);
        float ens = fbm(vec3(ensP * 0.028, uTime * 0.05), 3) * 0.5 + 0.5;
        float ensW = fbm(vec3(ensP * 0.0085 + 21.0, uTime * 0.02), 2) * 0.5 + 0.5;
        float ensV = clamp(0.55 * ens + 0.45 * ensW, 0.0, 1.0);
        refl *= 0.64 + 0.74 * ensV;

        // And the mean rides the same field, not a constant. A constant
        // darkening moves the whole far band down together and leaves it just
        // as flat as it was; tying it to ensV means a patch of statistically
        // steeper water is darker than its neighbour, which is what a real sea
        // does and what the plates show all the way to the horizon.
        float farOcc = 0.40 * smoothstep(600.0, 4000.0, dist) * (0.5 + 0.5 * uSea)
                     * (1.40 - 0.85 * ensV);

        float F0 = 0.02;
        float Fr = F0 + (max(1.0 - rough, F0) - F0) * pow(1.0 - NoV, 5.0);
        // THE value-structure fix. Flat-water Fresnel says a sea seen at 5
        // degrees returns 75% of the sky, and taken literally that is what the
        // previous build drew: the water measured 0.09 BRIGHTER than the sky it
        // was mirroring, where the reference plates run 20-50% darker, and sea
        // and sky merged into one cream slab with no horizon between them.
        //
        // Flat-water Fresnel is the wrong model at grazing. You are not looking
        // at a plane, you are looking at the front faces of the waves in the
        // 200 m in front of you, and they occlude the low sky the plane would
        // have mirrored. What arrives instead is the dark back of the next wave.
        // So the fix is not to dim the reflection, it is to REPLACE part of it
        // with the body: that darkens the sea and keeps its own colour at the
        // same time, which is the second half of the same problem.
        // Dimming the reflection is not enough on its own, and the arithmetic
        // says why. Measured on the previous build, a trough at -1.5 sigma
        // rendered 0.070 radiance of which the BODY contributed 0.014 and the
        // surviving mirror 0.057 — four fifths of a "near-black" trough was
        // reflected sky. Beer-Lambert was already doing its job; it was being
        // composited against a term five times its size.
        //
        // The fix belongs in the same place as the grazing term, because it is
        // the same physics: a trough does not see the low sky its own mirror
        // direction claims, the crest in front of it fills that solid angle
        // almost completely. So the trough replaces nearly ALL of its mirror
        // with body, not just some of it. Squared so the boost is confined to
        // genuine troughs — pit is non-zero over two thirds of the surface, and
        // applying it linearly would crush the mid-tones with the pits.
        // Measured effect: -1.5 sigma 0.070 -> 0.020 radiance, mean level
        // 0.201 -> 0.183. That difference IS the value structure.
        // Ceiling 0.95 -> 0.90. Every scrap of near-field wave structure lives in
        // the surviving mirror, because the body has no structure of its own,
        // so the last five per cent is the difference between water and a hole.
        // AND THE CEILING IS WHAT MAKES THE NEAREST WATER A HOLE. Measured on
        // the bow frame, the closest water in the shot reads p50 0.060 with a
        // 0.016 interquartile spread: eight hundred by a hundred and twenty
        // pixels of undifferentiated black, the largest single area in the
        // frame carrying the least information in it. Every scrap of near-field
        // wave structure lives in the surviving mirror, because Beer-Lambert
        // saturates a couple of metres down and 'body' is then literally the
        // constant uDeep — so at hide 0.90 there is a tenth of the frame's only
        // structured term left and the rest is a flat colour.
        //
        // The occlusion argument is a GRAZING one: what replaces the mirror is
        // the dark back of the crest standing between you and the patch of low
        // sky your reflection vector points at. Looking forty degrees DOWN at
        // the water in front of the lens there is no crest in the way, so the
        // grazing figure should not apply there. Ramp the ceiling with the
        // sightline elevation, which is camera geometry and cannot be perturbed
        // by a wave normal the way NoV can. The far field keeps 0.90 exactly.
        float hideCap = mix(0.55, 0.90, smoothstep(0.30, 0.05, abs(V.y)));
        float hide = clamp(uGrazeK * smoothstep(0.0, 0.34, 1.0 - NoV) * (1.0 + 1.25 * pit * pit) + farOcc, 0.0, hideCap);
        vec3 col = mix(body, refl, Fr * (1.0 - hide));

        /* ---- anisotropic sun glitter ---- */
        // The road was a broad sheet for one structural reason: the glint mask
        // multiplied the specular INTENSITY, and the result was then clamped.
        // Multiplying intensity cannot shatter a lobe — it just dims it evenly —
        // and the clamp turned the whole centre of the lobe into one flat
        // saturated plateau, which is the sheet. Modulate the ROUGHNESS instead:
        // peak reflectance goes as 1/(ax*ay), so a mask that swings roughness by
        // 3.7x swings the peak by nearly fourteen. Most facets end up broad and
        // dim, a minority end up narrow and blinding, and the road becomes a
        // field of discrete sparks with the same mean energy as before.
        //
        // Three tap scales plus the aperiodic gust field cover 20 m to 4 km:
        // each retires into its own average as it mips out, so the near road
        // shatters into individual facets and the far road merges into a band —
        // which is exactly what the plates do.
        // The road's ANISOTROPY does not come from the specular lobe. Cox-Munk
        // measures the real upwind/crosswind slope ratio at about 1.2:1 in
        // slope, so widening ax/ay past that is unphysical, and in this scene it
        // is actively destructive: the wind runs 78 degrees off the sun azimuth,
        // so the half-vector's tangential deviation lies almost entirely along
        // B, and narrowing B is what deleted the road in an earlier build.
        //
        // What IS strongly anisotropic is the roughness FIELD. Cat's paws are
        // wind-aligned streaks tens of metres long and a few metres wide, and
        // that streaking is what a real glitter road is shattered into. Compress
        // the along-wind axis of the sample coordinate by 3.1x and every glitter
        // cell becomes a wind-aligned streak, at zero extra cost and without
        // touching the lobe. Warped coordinate, so the streaks do not tile.
        // Compression relaxed 0.24 -> 0.45 (4.2:1 down to 2.2:1) — the fourth of
        // the four stacked anisotropies. Cat's paws ARE wind-aligned streaks, so
        // this term is right in kind; it was simply carrying a quarter of a 10:1
        // comb on its own.
        vec2 wS = wdU * (dot(wf, wdU) * 0.45) + wcU * dot(wf, wcU);
        float g1 = texture2D(uFoamTex, rot(wS, 1.15) * 0.340 + wd * uTime * 0.050).b;  // ~5 cm cells
        float g2 = texture2D(uFoamTex, rot(wS, -1.85) * 0.072 - wd * uTime * 0.020).b; // ~22 cm cells
        float g3 = texture2D(uFoamTex, rot(wS, 0.42) * 0.019 + wd * uTime * 0.008).g;  // ~3 m cells
        // Same footprint discipline as the foam bubbles: a 5 cm cell that has
        // mipped away must stop modulating, or the road shatters into the same
        // size specks at 40 m and at 2 km. Retiring toward 1.0 (neutral) rather
        // than toward the mip mean is what makes the far road merge into a band.
        float fG1 = 1.0 - smoothstep(0.020, 0.050, foot);
        float fG2 = 1.0 - smoothstep(0.088, 0.220, foot);
        // MEASURED: only 5.9% of the bow frame's sun-side water cleared 150/255
        // against 33.5% in the plate, and what was there was a smooth gradient
        // rather than sparks. The cause is that the mask feeding the sharpening
        // was already crushed before the sharpening ran. Six multiplied terms
        // with floors of 0.10, 0.14, 0.10, 0.34, 0.40 and 0.34 have a product
        // floor near 0.0006 and a ceiling clamped at 1.0, so the distribution
        // piles up against zero and a double smoothstep on a pile at zero
        // returns a pile at zero.
        //
        // Three multiplied terms, all with floors around a third, so the product
        // spans a useful range instead of vanishing. Everything else that used
        // to multiply is folded into one ADDITIVE geometry term below, which
        // keeps the distribution wide.
        float sparkle = clamp(mix(1.0, 0.34 + 1.34 * g1, fG1) * mix(1.0, 0.38 + 1.26 * g2, fG2)
                              * (0.42 + 1.16 * g3), 0.0, 1.0);

        // Wave slope breaks the road as well. Fine chop does not sit evenly on a
        // swell: it piles up on the crests and on the faces the wind is driving
        // into, and the lee backs stay slick. So the road should march up the
        // waves in bands rather than lying over them like a sheet.
        float crestLift = clamp(hP / max(uSeaScale * 0.95, 1e-3) * 0.5 + 0.5, 0.0, 1.0);
        float windFace = clamp(dot(normalize(baseP + 1e-5), wd) * 0.5 + 0.5, 0.0, 1.0);
        // The chop layers themselves shatter it: where the micro-slope is steep
        // the facets are turned every which way and only a few of them are ever
        // aimed at the sun, where it is slack the sheet lies flat and dead.
        // Band narrowed and shifted down against the measured slope: sl now
        // carries the swell-modulated chop, so its magnitude actually varies
        // across a wave instead of sitting near its mean everywhere, and a
        // narrow band on a varying signal is a shatter rather than a shade.
        float slopeBrk = smoothstep(0.06, 0.24, length(sl));
        // The SWELL's slope shatters the road too, not just the chop's, and it
        // is the term that breaks a long road into rungs one wave apart — the
        // structure the plates show. abs() of the second derivative proxy: the
        // road is brightest where the face is turning, i.e. near the inflection
        // between crest and trough, and dies on the flat crest tops and in the
        // flat trough bottoms where the whole facet aims one way.
        float turn = smoothstep(0.05, 0.34, abs(length(baseP) - 0.16));
        // ADDED, not multiplied. Four gates whose floors multiplied out to
        // 0.0005 do not shape a distribution, they delete it; four terms summed
        // around a common floor bias the road up the windward faces and off the
        // slack backs while leaving the spread intact for the sharpening below.
        float roadGeo = clamp(0.30 + 0.40 * crestLift + 0.36 * windFace
                                   + 0.34 * slopeBrk + 0.22 * (1.0 - turn), 0.30, 1.28);
        sparkle = clamp(sparkle * roadGeo * (0.55 + 0.90 * gust), 0.0, 1.0);
        // Push the distribution toward its ends: most facets fully broad and
        // dim, a minority fully narrow and blinding. A linear mask only ever
        // makes a soft gradient, and a soft gradient IS the sheet. One
        // smoothstep leaves half the distribution in the middle, so it is
        // applied twice — measured, that moves the interquartile range of the
        // mask from 0.31 wide to 0.11 and turns the band into discrete sparks.
        sparkle = sparkle * sparkle * (3.0 - 2.0 * sparkle);
        sparkle = sparkle * sparkle * (3.0 - 2.0 * sparkle);

        // Swing widened from 5.5:1 to 7:1. It is deliberately NOT wider: a lobe
        // narrow enough that no facet in the frame ever falls inside it is not
        // a spark, it is an absence, which is what a 12:1 swing on top of the
        // old anisotropy produced. Broad facets carry the road's base glow,
        // narrow ones carry the sparks, and both have to be reachable.
        // Swing widened again, 7:1 -> 9.8:1. The lower bound is what matters at
        // range: rough runs to 0.30 past 800 m, and at a 0.30 multiplier that is
        // still a 0.09 lobe, broad enough that the whole band lights evenly and
        // reads as a sheet. 0.26 with the clamp doing the bounding gives the far
        // road facets that are genuinely narrow.
        // Swing widened again, 9.8:1 -> 27:1, and this is where the road's
        // shatter now comes from rather than from crushing the mask. Peak
        // reflectance goes as 1/(ax*ay), so a 27:1 swing in sr is roughly 750:1
        // in peak: the broad majority of facets carry a dim base and the few
        // percent that land narrow are genuinely blinding points. It also has
        // to reach further than it did at range, because 'lost' pushes rough to
        // ~0.25 past 400 m and at a 0.26 multiplier that was still a 0.065 lobe
        // — broad enough to light the whole band evenly, which IS the sheet.
        float sr = clamp(rough * mix(2.90, 0.105, sparkle), 0.011, 0.55);
        vec3 H = normalize(L + V);
        vec3 T = normalize(vec3(wd.x, 0.0, wd.y) - N * dot(N, vec3(wd.x, 0.0, wd.y)));
        vec3 Bt = cross(N, T);
        // upwind slopes run wider than crosswind ones — this is what stretches
        // the road along the wind rather than leaving a round specular blob
        // THE LOBE HAS TO BE AT LEAST AS WIDE AS THE PIXEL IT IS DRAWN INTO.
        //
        // ax floored at 0.010 and ay at 0.009 regardless of range, while Dc caps
        // at 340. Past ~120 m a 0.009 lobe is narrower than a pixel's worth of
        // slope, so it either lands squarely on a facet or misses entirely, and
        // the frame gets isolated single white pixels on otherwise flat water
        // (bow 35,676 / 200,662 / 295,780). Static that is a nit; in motion each
        // one crawls, and the result reads as dirt on the lens rather than as a
        // glitter road. Flooring the lobe on the sample footprint is the same
        // argument as mipping a texture: integrate what you cannot resolve.
        float aMin = clamp(0.009 + foot * 0.010, 0.009, 0.10);
        float ax = clamp(max(sr * uAniso, aMin), 0.010, 0.62);
        // 0.0035 let the lobe get narrow enough to fall between pixels, which
        // aliases into a crawling speckle rather than a highlight. 0.006 is the
        // narrowest lobe a 1600 px frame can actually resolve, and with the
        // clamp on spec removed below it is the only thing keeping the peak
        // finite — which is exactly the right way round.
        float ay = clamp(max(sr / uAniso, aMin), 0.009, 0.40);
        float ToH = dot(T, H), BoH = dot(Bt, H), NoH = max(dot(N, H), 0.0);
        float dd = ToH * ToH / (ax * ax) + BoH * BoH / (ay * ay) + NoH * NoH;
        float D = 1.0 / (3.14159265 * ax * ay * dd * dd);
        float a2 = sr * sr;
        float G = 0.5 / max(mix(2.0 * NoL * NoV, NoL + NoV, a2), 1e-4);
        float VoH = max(dot(V, H), 0.0);
        float Fs = F0 + (1.0 - F0) * pow(1.0 - VoH, 5.0);
        // THE SUN IS NOT A POINT, AND THAT IS WHAT BOUNDS THIS.
        //
        // Removing the old min(spec, 150.0) was right in spirit and wrong in
        // effect: with the swing widened to 27:1 the peak D reaches ~2100, and
        // a region where the mask saturates then renders as a soft white PLATEAU
        // several hundred pixels across — measured, the bow frame's near road
        // was exactly that. The physical bound is the sun's own angular size:
        // once the specular lobe is narrower than the 0.5-degree disc, the facet
        // is simply a mirror and returns Fresnel times sun radiance, no more.
        //
        // A hard min() would put the plateau back. This is a soft knee — D
        // approaches uSpecCap asymptotically and never equals it — so the
        // ordering of every facet survives, the brightest ones still read as
        // the brightest, and nothing in the frame is a flat-topped slab.
        float Dc = D / (1.0 + D * (1.0 / 340.0));
        float spec = Dc * G * Fs * NoL;
        // Foam only dims the road where it genuinely sits on top of it. At 0.88
        // with the old 60% coverage this term alone erased the glitter from most
        // of the frame.
        // uSparkBias is the separation: the narrow-lobe facets get the full
        // gain, the broad base gets a fraction of it. Without this, uSpecGain
        // set the brightness of the sparks and the brightness of the wash
        // between them with one number, and they need to move in opposite
        // directions.
        col += uSunCol * uSunI * spec * uSpecGain * (0.18 + uSparkBias * sparkle) * (1.0 - foam * 0.62);

        /* ---- foam over the top ---- */
        // Foam was peaking at 0.55-0.60 display luminance against sunlit foam in
        // refs/ships that reaches 0.94 — grey, not white. The cause was the
        // balance, not the total: at 0.115 sun against 0.55 flat sky dome it was
        // an ambient-lit sheet with no lit side and no shadow side, which is
        // what "slush" looks like. Sun up by 4x, flat ambient down by half. Once
        // coverage is in band, foam is the only thing in the frame over 0.85.
        //
        // The khaki came from the third tap. skyDome(vec3(wd.x, 0.10, wd.y))
        // samples the dome at 6 degrees elevation ALONG THE WIND AZIMUTH, which
        // is inside the sun-warmth band and therefore the single warmest
        // direction the dome function returns. Foam is a diffuse white
        // scatterer lit by the whole hemisphere; its unlit side must read COOL,
        // because the only thing lighting it is sky. Two hemispheric taps well
        // clear of the sun band, both from skyDomeNoSun, and the sun/sky balance
        // moved from 0.46/0.26 to 0.30/0.46.
        // AERATION VARIES ACROSS A CAP, and if the colour saturates to one
        // value the whole patch core lands in a single histogram bin. That is
        // the last thing turning the tail back up: measured, the sea rose from
        // 1.04% at L 0.70 to 1.14% at L 0.75, where both plates decay
        // monotonically from their mode to zero and never turn back up. The
        // breakup taps were already modulating how much foam there is; this is
        // the same fields modulating how THICK it is, which is what puts a
        // spread of values inside one cap instead of a plateau.
        // Written mean-neutral on purpose. The first attempt at this summed the
        // taps with an offset and averaged 1.05, which is a 5% gain on every
        // whitecap in the frame: coverage over L 0.6 went 2.98% to 4.47% and
        // the tail turned up harder rather than flattening. Both taps average
        // 0.5, so subtracting 0.5 before scaling spreads the values without
        // moving where they are centred.
        float aer = clamp(1.0 + 0.76 * (mix(0.5, bC, midB * 0.9) - 0.5)
                              + 0.54 * (mix(0.5, bD, fBub * 0.8) - 0.5), 0.52, 1.18);
        vec3 lit = uFoamCol * aer * (uSunCol * uSunI * uFoamSun * (0.22 + 0.78 * NoL)
                             + skyDomeNoSun(vec3(0.0, 1.0, 0.0)) * (uFoamSky + 0.10)
                             + skyDomeNoSun(normalize(vec3(wd.x, 0.55, wd.y))) * 0.10);
        // Wet foam is not white — the thin sheet still shows the water under it
        // — but what shows through is the TRANSMITTED colour under an aerated
        // sheet, not the raw olive body, and it is a sixth of the mix rather
        // than a third. At body*0.35 the bleed was most of the hue budget.
        // The colour ramp rides the occupancy field as well, and that is what
        // finally turns the top of the histogram into a tail. Every cap used to
        // reach full 'lit' at foam 0.8, so every cap core in the frame was the
        // same colour and they all landed in one bin. A thick fresh cap in the
        // core of a patch is white; a thin one at the edge of a dying patch is
        // grey water with bubbles in it. Mean of the multiplier is ~0.97, so
        // this redistributes cap brightness rather than dimming the foam.
        vec3 foamC = mix(lit * 0.58 + body * tr * 0.16, lit, clamp(foam * (0.75 + 1.60 * capOcc), 0.0, 1.0));
        // Coverage is a fraction, and a fraction has to be composited NON-
        // linearly or the sea between the whitecaps goes grey. Measured on the
        // previous build, foam > 0.5 covered 31% of the water while foam
        // itself was non-zero over 55% — and that 24% of half-foamed water,
        // blended linearly against a near-white 4.5-radiance foam colour, is
        // literally what the pale concrete foreground was made of. Squaring the
        // blend weight keeps the whitecaps at full strength and throws the
        // half-covered skirt away, which is where slush lives.
        //
        // But squaring a window only 0.18 wide means the transition from no
        // foam to full foam happens over a fraction of a metre, and every patch
        // in the frame therefore terminated in a hard unfeathered edge against
        // dark water. Real foam does not end, it dissolves downwind over several
        // metres as the bubbles thin out. So: keep the square for the whitecap
        // CORE, and add a separate low-opacity skirt driven by the residual
        // channel alone. The residual is the drifting tail — it already lags the
        // crest and already extends downwind — so it is exactly the right field
        // to feather with, and at a 0.18 ceiling it can never build into slush.
        // Ceiling 0.18 -> 0.11. With coverage back in band the skirt is no
        // longer feathering a handful of isolated caps, it is feathering a lot
        // of them, and a broad low-opacity wash over most of the sea is exactly
        // the milkiness this term was supposed to avoid. Measured on the fleet
        // shot, foam over 0.5 covers 5.3% of the water but 12.8% of it renders
        // over 0.70 display: the difference is this skirt and the shoulder of
        // the window, not the caps themselves.
        // The skirt rides the occupancy field too. Left ungated it is a broad
        // low-opacity wash over every square metre the residual channel
        // touches, which is a milkiness spread across the whole sea rather
        // than a feather on the caps that are actually there.
        float skirt = smoothstep(0.10, 0.60, fm.g * (0.45 + 0.85 * bB)) * 0.10 * inBuf * (0.15 + 0.85 * capOcc);
        // AND THE SQUARE COMES OFF, because it is no longer the coverage
        // control. Squaring was the only thing holding coverage down once the
        // window had been widened as far as it could go, and its cost was the
        // whole midtone range: foam 0.5 rendered at weight 0.25, i.e. water,
        // and only foam above ~0.83 read as foam at all. That is precisely the
        // measured histogram — 13.4/22.0/13.2% at L 0.05-0.20, a 1.9% trough at
        // 0.50-0.65, then back UP to 5.2% at 0.75. Both plates are strictly
        // unimodal with a monotone tail; neither ever turns back up. With the
        // occupancy field deciding where foam is at all, a gentler curve can
        // let half-covered water render as half-covered water, which is the
        // value that was missing.
        // Ceiling 0.94 -> 0.85. Even a thick cap is a sheet of bubbles with
        // water visible through it, and letting the body through at the core is
        // what stops every saturated pixel landing in one histogram bin: the
        // residual second lobe at L 0.70-0.80 was 3.3% of the sea sitting at
        // essentially one value, which is the last thing keeping the tail from
        // decaying. It slides that mass down into the 0.55-0.70 band, which is
        // the same band the trough test wants filled.
        // AGED FOAM, the second lobe (2026-12-10). The caps above are the hot
        // core: a narrow, bright response. On the plates every core sits in a
        // far wider field of decayed foam that only lifts the water to about
        // 1.3-1.8x its own value, lacy and streaked downwind. Without it each
        // core was a white island on dark water: the leopard-spot read. The
        // field is the same pre-threshold mask, reached much lower, laced by
        // the bubble taps and stretched along the wind like the caps are.
        // DISTANCE (2026-12-11). Past ~120 m a cap is a few pixels across, the
        // bubble taps that break it up have retired, and its threshold edge is
        // sharper than a pixel, so every cap in the mid field rendered as a
        // flat white cut-out on dark water. Out there the eye cannot see a
        // cap's core apart from the decayed foam around it anyway, so the core
        // gives up opacity and the aged field around it reaches lower and lifts
        // more: the same foam, spread into a graded patch instead of a sticker.
        float farK = smoothstep(120.0, 700.0, dist);
        float agedM = mask * (0.70 + 0.60 * capOcc) + fm.g * 0.35;
        float aged = smoothstep(uFoamLo * mix(0.30, 0.16, farK), uFoamLo * mix(1.05, 0.95, farK), agedM)
                   * (1.0 - foam * mix(1.0, 0.55, farK));
        float lace = clamp(0.25 + 0.95 * mix(0.55, bC, midB) * (0.55 + 0.65 * mix(0.5, bD, fBub)), 0.0, 1.2);
        aged *= mix(lace, 0.85, farK) * (1.0 - smoothstep(900.0, 2600.0, dist)) * uAgedGain * (1.0 + 1.4 * farK);
        col = col * (1.0 + 0.62 * aged) + lit * (0.035 * aged);

        float coreW = foam * (0.26 + 0.74 * foam) * 0.85 * mix(1.0, 0.55, farK);
        col = mix(col, foamC, clamp(coreW + skirt * (1.0 - foam), 0.0, 1.0));
        col += lit * lip * 0.18 * nearB;

        /* ---- one atmosphere with the sky ---- */
        // skyDomeNoSun, not skyDome. hz is sampled at up = 0.010 and that is
        // exactly where the dome's pow(sd,1.7)*(1.0 - up) azimuthal term is at
        // its maximum, so along the sun azimuth hz was BY CONSTRUCTION the
        // brightest value the dome function can return — brighter than the sky
        // drawn at any elevation above it. That is a painted stripe no matter
        // what the blend does.
        vec3 hz = skyDomeNoSun(vec3(-V.x, 0.010, -V.z));
        // Linear term for the near/mid field, quadratic to close the last few
        // km. The quadratic is stiffer than it was so fogA genuinely reaches
        // 1.0 at the 17 km rim: with the cap removed, anything short of 1.0
        // leaves the sheet's own colour visible at the rim as a hard edge.
        float fogA = 1.0 - exp(-dist * uHazeK - dist * dist * 3.0e-8);
        // The separation now lives entirely in the TARGET. Ramp starts at 400 m
        // rather than 900 so the mid field is already on its way down before the
        // last few kilometres close, which is what stops a plateau forming.
        vec3 fogTo = hz * mix(1.0, uHorizK, smoothstep(400.0, 2600.0, dist));
        // THE FAR FIELD WAS MEASURING AS PAINT, AND THE ARITHMETIC SAYS WHY.
        //
        // fogA is 0.97 by 6 km, so mix(col, fogTo, fogA) discards essentially
        // everything ensV and farOcc put into col. The only survivor was the
        // line below — a +-7% swing on a 118 m feature, which at 8 km subtends
        // 0.3 px and therefore averages to its own mean. Net: a constant, and
        // fifteen scanlines of the fleet frame measured a per-row sd of 1.7-3.6
        // to prove it.
        //
        // So the variance has to go into the FOG, at a scale that survives
        // projection. 1/0.0016 = 625 m, which at 8 km is 25-60 px wide — the
        // scale cloud shadow and gust patchiness actually read at in the plate —
        // and a +-21% swing, which is what a real haze slab does. Lanes are only
        // mildly wind-aligned (1.6:1) for the same reason everything else here
        // was de-combed.
        vec2 farP = wdU * (dot(w, wdU) * 0.62) + wcU * dot(w, wcU);
        float farBand = fbm(vec3(farP * 0.0016, uTime * 0.010), 3) * 0.5 + 0.5;
        fogTo *= 0.80 + 0.42 * farBand;
        // Marine haze is not a uniform slab either. Same ensemble field, coarser
        // and much weaker, kept for the band between the two scales.
        fogTo *= 0.93 + 0.14 * ensW;
        // AND THE HORIZON MUST NOT CUT. Measured: sky 211.4 at y=469, water
        // 183.1 at y=471, 175.4 at y=472 — a 36-level step over 3 px followed by
        // fifteen flat rows. uHorizK deliberately puts the far sea under the sky
        // and that is defensible (both plates have a visible horizon), but the
        // plates carry 8-20 px of graded transition from haze-lift and distant
        // spray. This lifts the last kilometre back toward the sky over the
        // shallowest sightlines only, so there is a feather instead of an edge.
        // 0.022 rather than 0.012: with the camera 12-14 m up, |V.y| = 0.022 is
        // 600 m of range, which is ~25 px of frame — the width the plates
        // actually feather over. 0.012 was 1200 m, i.e. twelve pixels.
        fogTo *= 1.0 + 0.34 * (1.0 - smoothstep(0.0, 0.022, abs(V.y)));
        col = mix(col, fogTo, clamp(fogA, 0.0, 1.0));
        // Keep the road alive through the haze. In the fleet frame there is not
        // one glint anywhere in the water and the sun is up-left — because the
        // specular is added to col and col is then almost entirely replaced by
        // the fog. Real sun glitter is the LAST thing haze takes: it is a
        // near-specular path, so it scatters into the line of sight as readily
        // as it scatters out. Added after the blend, weighted down with range.
        col += uSunCol * uSunI * spec * uSpecGain * 0.25 * (1.0 - fogA * 0.5) * fogA;

        // Coverage readout. Paints a binary mask — 60 units saturates to white
        // through the tone map, 0 stays black — so a tool can literally count
        // the pixels instead of eyeballing "is that too much foam". uDebug picks
        // the channel, uDebugT the threshold, so sweeping the threshold gives
        // the whole distribution and not just one number.
        //   1 foam   2 sim fresh   3 pre-threshold mask   4 instantaneous crest
        //   5 subsurface   6 sun glitter   7 wake channel
        //   8 sample footprint in metres   9 detail-normal slope magnitude
        //  10 mirror fraction Fr*(1-hide)  11 reflected radiance  12 body radiance
        //  13 grazing 1-NoV   14 hide   15 wave height in sigmas   16 fog alpha
        // 10-14 are the pair that settled the "flat white sheets" blocker: the
        // sheets survive with foam, subsurface AND specular all forced to zero,
        // so they are the mirror, and 10 says how much of it survives 'hide'
        // while 13 and 15 say what geometry is letting it through.
        // 8 and 9 are the pair that settled the "screen-constant grain" blocker:
        // 8 says how big a pixel is in world metres at each point, 9 says how
        // much slope the chop layers are still adding there, and a layer that
        // is contributing where 8 is bigger than its own feature size is by
        // definition drawing noise.
        if (uDebug > 0.5) {
          float dv = uDebug < 1.5 ? foam
                   : uDebug < 2.5 ? fm.r
                   : uDebug < 3.5 ? mask
                   : uDebug < 4.5 ? crestNow
                   : uDebug < 5.5 ? sss * 6.0
                   : uDebug < 6.5 ? spec * uSpecGain * 2.0
                   : uDebug < 7.5 ? fm.b
                   : uDebug < 8.5 ? foot * 0.2
                   : uDebug < 9.5 ? length(sl) * 3.0
                   : uDebug < 10.5 ? Fr * (1.0 - hide)
                   : uDebug < 11.5 ? dot(refl, vec3(0.2126, 0.7152, 0.0722)) * 0.25
                   : uDebug < 12.5 ? dot(body, vec3(0.2126, 0.7152, 0.0722)) * 4.0
                   : uDebug < 13.5 ? (1.0 - NoV)
                   : uDebug < 14.5 ? hide
                   : uDebug < 15.5 ? (sig * 0.25 + 0.5)
                   : fogA;
          col = vec3(step(uDebugT, dv) * 60.0);
        }

        gl_FragColor = vec4(max(col, 0.0), 1.0);
      }`,
  });

  let mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.receiveShadow = false;
  mesh.castShadow = false;
  mesh.renderOrder = 0;

  const group = new THREE.Group();
  group.add(mesh);

  /* ------------------------------------------------------------------ */
  /* shoreline distance field — baked from the island if it offers one    */
  /* ------------------------------------------------------------------ */
  let shoreTried = false;
  function tryBakeShore() {
    if (shoreTried) return;
    const isl = ctx.api && ctx.api.island;
    if (!isl) return;
    const fn = isl.shoreDistance || isl.heightAt || isl.height || isl.terrainHeight || isl.sample;
    if (typeof fn !== 'function') { shoreTried = true; return; }
    shoreTried = true;
    try {
      const RES = 256;
      const span = shoreRect.z;
      const ox = shoreRect.x, oz = shoreRect.y;
      const step = span / RES;
      const signed = isl.shoreDistance === fn;
      const land = new Uint8Array(RES * RES);
      for (let j = 0; j < RES; j++) for (let i = 0; i < RES; i++) {
        const x = ox + (i / RES - 0.5) * span + step * 0.5;
        const z = oz + (j / RES - 0.5) * span + step * 0.5;
        const v = fn.call(isl, x, z);
        if (!isFinite(v)) return;
        land[j * RES + i] = signed ? (v < 0 ? 1 : 0) : (v > 0.25 ? 1 : 0);
      }
      let any = 0; for (let i = 0; i < land.length; i++) any += land[i];
      if (any < 16 || any > land.length - 16) return;   // nothing useful to trace

      // two-pass chamfer distance transform, inside and out
      const BIG = 1e9;
      const dIn = new Float32Array(RES * RES), dOut = new Float32Array(RES * RES);
      for (let i = 0; i < RES * RES; i++) { dIn[i] = land[i] ? BIG : 0; dOut[i] = land[i] ? 0 : BIG; }
      const sweep = (d) => {
        const at = (i, j) => (i < 0 || j < 0 || i >= RES || j >= RES) ? BIG : d[j * RES + i];
        for (let j = 0; j < RES; j++) for (let i = 0; i < RES; i++) {
          let v = d[j * RES + i];
          v = Math.min(v, at(i - 1, j) + 1, at(i, j - 1) + 1, at(i - 1, j - 1) + 1.4142, at(i + 1, j - 1) + 1.4142);
          d[j * RES + i] = v;
        }
        for (let j = RES - 1; j >= 0; j--) for (let i = RES - 1; i >= 0; i--) {
          let v = d[j * RES + i];
          v = Math.min(v, at(i + 1, j) + 1, at(i, j + 1) + 1, at(i + 1, j + 1) + 1.4142, at(i - 1, j + 1) + 1.4142);
          d[j * RES + i] = v;
        }
      };
      sweep(dIn); sweep(dOut);

      // pack signed metres into 0..1 across the rect, matching the shader's unpack
      const data = new Uint8Array(RES * RES * 4);
      for (let i = 0; i < RES * RES; i++) {
        const sdm = (dOut[i] - dIn[i]) * step;
        const packed = clamp(sdm / span + 0.5, 0, 1);
        data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = Math.round(packed * 255);
        data[i * 4 + 3] = 255;
      }
      const tex = new THREE.DataTexture(data, RES, RES, THREE.RGBAFormat);
      tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.minFilter = tex.magFilter = THREE.LinearFilter;
      tex.needsUpdate = true;
      shoreTex.value = tex;
      shoreRect.w = 1;
    } catch (e) { /* island shape is not ours to depend on — analytic fallback stands */ }
  }

  /* ------------------------------------------------------------------ */
  /* per-frame                                                           */
  /* ------------------------------------------------------------------ */
  const pending = [];
  let externalWakeAge = 999;
  let read = rtA, write = rtB;
  const foamOrigin = new THREE.Vector2(camera.position.x, camera.position.z);
  const prevOrigin = foamOrigin.clone();
  const wantOrigin = new THREE.Vector2();
  const _fwd = new THREE.Vector3();
  const _tmp = new THREE.Vector3();
  const _px = new THREE.Vector2();
  const texel = SIM_SPAN / SIM_RES;

  /* the ocean's copy of the sky, resampled from sky.js itself every frame */
  const _skyDir = new THREE.Vector3();
  const _skyC = new THREE.Color();
  const _skyAcc = new THREE.Color();
  function sampleSky(target, y, azSamples) {
    _skyAcc.setRGB(0, 0, 0);
    const horiz = Math.sqrt(Math.max(1 - y * y, 0));
    for (let i = 0; i < azSamples; i++) {
      const a = (i / azSamples) * TWO_PI;
      _skyDir.set(Math.cos(a) * horiz, y, Math.sin(a) * horiz);
      ctx.api.sky.skyColour(_skyDir, _skyC);
      _skyAcc.add(_skyC);
    }
    target.copy(_skyAcc).multiplyScalar(1 / azSamples);
  }

  let skyOk = false;
  function refreshSun() {
    uniforms.uSunDir.value.copy(SUN.dir);
    uniforms.uSunCol.value.copy(SUN.colour);
    uniforms.uSunI.value = SUN.intensity;

    // Take the atmosphere from the module that owns it. SUN.zenith and
    // SUN.horizonHaze are art-direction swatches around 0.6, while SUN.intensity
    // is a physical ~18 — mixing the two in one shader put the reflected sky two
    // stops under the dome it is mirroring and left the specular with nothing
    // sane to be measured against.
    const sky = ctx.api && ctx.api.sky;
    if (sky && typeof sky.skyColour === 'function') {
      try {
        sampleSky(uniforms.uHaze.value, 0.010, 6);
        sampleSky(uniforms.uSkyMid.value, 0.350, 4);
        sampleSky(uniforms.uZenith.value, 0.999, 1);
        skyOk = true;
      } catch (e) { skyOk = false; }
    }
    if (!skyOk) {
      // sky.js is not up yet (or not in this build) — stay on the swatches, but
      // lift them onto the same scale the specular term is authored in
      uniforms.uHaze.value.copy(SUN.horizonHaze).multiplyScalar(2.2);
      uniforms.uZenith.value.copy(SUN.zenith).multiplyScalar(1.5);
      uniforms.uSkyMid.value.copy(uniforms.uHaze.value).lerp(uniforms.uZenith.value, 0.62);
    }
  }

  function seaTune() {
    const s = PARAMS.sea;
    uniforms.uSea.value = s;
    simU.uSea.value = s;
    uniforms.uSeaScale.value = seaScale();
    simU.uSeaScale.value = uniforms.uSeaScale.value;
    // the shared Gerstner table normalises choppiness, so sea state has to reach
    // the breaking thresholds directly or a storm would foam like a mill pond
    simU.uBreakHi.value = 0.615 + s * 0.235;
    simU.uBreakLo.value = simU.uBreakHi.value - 0.215;
    // capH raised and gain trimmed: the old curve put roughly a quarter of the
    // surface above the whitecap height threshold at once, which is slush, not
    // a fetch-limited sea. This targets more like 5-15% instantaneous coverage.
    // Set against the wave train's own statistics rather than by eye. sigma(h)
    // is 0.373 x the summed amplitude, so in hn units (h / 2.6 seaScale) one
    // sigma is 0.872. 1.46 - s*0.30 puts the whitecap threshold at 1.47 sigma at
    // the shot sea states, which is the ~7% of crests a fetch-limited northern
    // sea actually breaks. The previous 1.16 - s*0.32 sat at 1.12 sigma, i.e.
    // 13% of the surface before the lean and patch gates even ran, and that is
    // where the measured 31% coverage started.
    // And 1.46 - s*0.30 is 1.47 sigma, which is the top 7% of the surface
    // BEFORE the lean and patch gates take their cut. Measured, what actually
    // reached the frame was 0.1-1.0%. The height threshold is the term that
    // sets the eligible AREA, so it is the one that has to carry the 5-15%
    // target: 1.06 - s*0.22 puts it at 1.04 sigma, the top ~15% of crests,
    // and the patch gates then thin that to the discrete downwind lanes.
    simU.uCapH.value = 1.06 - s * 0.22;
    // Measured with uDebug = 2: at 0.44 + s*0.40 the integrator's own output
    // crossed 0.2 on 0.3% of the near field, i.e. the buffer was contributing
    // essentially nothing and every whitecap in the frame came from the
    // instantaneous per-pixel crest term. That is the wrong way round — the
    // buffer is what makes foam persist, streak downwind and lag its crest,
    // and the reason the coverage window had no shoulder to sit on was that
    // the mask was one smooth noise tail rather than two populations.
    // Raised 1.55 + s*1.25 -> 2.60 + s*1.60. This is the magnitude half of the
    // seam fix: fm.r has to reach what crestNow delivers, or the two sides of
    // the buffer boundary disagree no matter how wide the crossfade is. Total
    // coverage is held by moving uFoamLo up with it — the window is the safe
    // lever, the generator also feeds the wakes.
    simU.uGain.value = 2.60 + s * 1.60;
    uniforms.uCrestGain.value = 0.52 + s * 0.48;
    // The coverage window rides sea state: a glassy sea has no whitecaps at all
    // and a storm is streaked with them, and moving the window is a much safer
    // lever than moving the generator, which also feeds the wakes. The previous
    // window (0.54 - s*0.15, +0.38 wide) was measured passing 55-70% of the
    // frame. Moved up and narrowed to a threshold; verified with uDebug = 1,
    // which paints step(0.5, foam) so the coverage can literally be counted.
    // Nudged up 0.03. The per-pixel jacobian the near-field fold term now reads
    // has a wider distribution than the per-vertex one it replaced — six
    // octaves of folding against the mesh's smoothed three — so the same window
    // passes more crests than it used to. This puts the total back where the
    // previous pass measured it, without touching the generator, the lean gate
    // or the patch gates that the 5-15% target was tuned on.
    // Moved up with the generator so the 5-15% coverage target is unchanged:
    // both raw's contributors (fm.r inside the buffer, crestNow * 0.82 rather
    // than * 0.55 near the boundary) went up by roughly half, so the threshold
    // has to as well. Verified with uDebug = 1, which paints step(0.5, foam).
    // MEASURED with the ocean rendered alone, every other module hidden and
    // post off, counting step(0.5, foam) against a step(-1, foam) denominator
    // so the number is a fraction of WATER pixels and not of the frame. At
    // 1.42 - s*0.20 that came back 1.8% (approach), 1.9% (bow) and 0.5% (fleet)
    // against the 5-15% a fetch-limited northern sea carries. Two things had
    // been missed. raw is a max(), so raising both of its arms by half does not
    // raise the result by half; and retiring the bubble and clump taps on
    // footprint removed three multipliers that used to sit near 0.9 but are now
    // exactly 1.0 past a few hundred metres, which moved the whole distribution.
    // Sweeping the window 1.42 -> 1.24 only bought 0.2 points, i.e. the mask has
    // almost no density up there, so the window comes back down to where the
    // distribution actually is. It is the safe lever: it applies equally on both
    // sides of the foam-buffer boundary, so it cannot reopen the seam.
    // Re-swept once the gates above stopped starving the mask, and this time
    // the window is doing what it is for. Coverage against uFoamLo, as a
    // fraction of the frame's OWN water pixels, averaged over four swell
    // phases, read off the shader's binary uDebug = 1 mask with post disabled:
    //
    //   uFoamLo    1.00  0.90  0.80  0.70  0.62  0.55  0.48
    //   approach    0.2   0.6   1.2   2.0   2.8   3.7   4.8
    //   bow         1.7   2.4   3.3   4.5   5.9   7.3   8.8
    //   fleet       1.8   2.7   3.9   5.5   7.1   8.9  10.9
    //
    // The same sweep on the previous build moved approach from 0.1 to 0.7 over
    // that whole range, which is what proved the window was never the problem.
    // 0.58 - s*0.16 lands bow and fleet inside the 5-15% a fetch-limited
    // northern sea carries and the approach just under it, which is right for
    // that shot: most of its water is far field, where whitecaps are below the
    // resolution limit and belong in the haze rather than as discrete caps.
    // AND NOW IT IS NOT THE COVERAGE CONTROL ANY MORE, so it comes down and
    // opens up. The occupancy field multiplied into the mask cut display
    // coverage over L 0.6 from 13.9% of the approach sea to 6.1% in one step,
    // which is past the plate (2.4% in refs/ships) on the other side and took
    // the whole sea a stop down with it. The window's only remaining job is the
    // brightness ramp inside a patch, so it sits lower — the caps that survive
    // the occupancy field are the ones that should be there — and it is 0.34
    // wide rather than 0.20, because a wide window is what puts values in the
    // 0.50-0.65 band the histogram had emptied. A wide window used to mean
    // slush only because nothing else was bounding the area.
    uniforms.uFoamLo.value = 0.42 - s * 0.13;
    // Left at 0.20. Narrowing it to 0.14 was tried on the argument that the
    // shoulder is what turns 5.3% coverage into 14% of the water over 0.70, and
    // measured it did the opposite: coverage rose to 4.4/6.1/6.2 per cent and
    // the fraction over 0.70 rose with it, because a steeper ramp pushes the
    // partly-lit sea across the threshold rather than discarding it. The
    // squared blend weight in the composite is already the right place for that
    // job and it is doing it.
    uniforms.uFoamHi.value = uniforms.uFoamLo.value + 0.34;
    // Cut by a factor of 2.6 from 4.20 + s*3.40 when the term was a colour
    // field — the flat mint patches. It is a highlight, not a tint, and it is
    // now confined to a ~0.9 m band at the crest line by an exponential
    // thickness that is measured in sigmas of the actual wave train, so the
    // gain can go back up without the area coming with it. Against a water
    // background running 0.2-0.4 radiance this puts the lit edge at roughly
    // three times its own crest, which is the reference read.
    // Trimmed from 2.10 + s*1.30 because the term itself now delivers roughly
    // three times what it did: the thickness is no longer fighting a steepness
    // gate that had already collapsed at the crest. Same peak read on a lit rim,
    // less risk of the whole sea turning green if a shot state moves.
    // Raised with the metre-scale filament mask, not instead of it: that mask
    // throws away roughly 45% of the term's AREA, and the spec is explicit that
    // backlit-crest transmission is the signature film-water effect and is still
    // too subtle to read. Peak up, area down — which is the difference between a
    // lit rim and a khaki sandbank.
    // AND IT STILL DID NOT READ. Rendered with the ocean alone and uSSS forced
    // to zero, the frame was indistinguishable from the full one: the term was
    // contributing nothing at all, which is exactly what the spec keeps calling
    // out. The reason is that every gate is now correct and they still multiply:
    // thin needs a 1.9-sigma crest, away needs the face turned from the sun, rim
    // needs the sightline along the crest, and the gust / bB / 1.1 m masks take
    // another two thirds. The product fires on well under a per cent of the
    // surface — which is right, that IS how often a crest is backlit and thin —
    // so the gain has to be large enough that the few pixels which do qualify
    // are a bright rim rather than a rumour. Area is bounded by the masks and
    // measured with uDebug = 5; brightness is this number's job.
    uniforms.uSSS.value = 7.00 + s * 3.60;
    uniforms.uWind.value.set(PARAMS.windDir.x, PARAMS.windDir.y);
    uniforms.uIslandOn.value = PARAMS.show.island === false ? 0 : 1;
  }

  /* ------------------------------------------------------------------ */
  /* wake tracks                                                          */
  /* ------------------------------------------------------------------ */
  /**
   * Ships hand us loose points — fleet.js one per hull, ship.js one at the bow
   * and one at the stern — and nothing else. A point stamp only becomes a trail
   * if the hull moves fast enough to smear one across the buffer, which in a
   * locked-off shot it never does, so wakes came out as round smudges.
   *
   * Collapse the points back into hulls, recover each hull's heading, and let
   * the sim shader draw the V analytically from that. Bow and stern of the same
   * ship land inside TRACK_R of each other, which is also how the heading is
   * recovered on frame one: the axis from the weaker (stern) stamp to the
   * stronger (bow) one.
   */
  const tracks = [];
  function foldStamps() {
    for (const tr of tracks) { tr.n = 0; tr.cx = 0; tr.cz = 0; tr.cw = 0; tr.wMax = 0; tr.sMax = 0; tr.sMin = 1e9; }

    for (const p of pending) {
      let best = null, bd = TRACK_R * TRACK_R;
      for (const tr of tracks) {
        const dx = p[0] - tr.x, dz = p[1] - tr.z;
        const d = dx * dx + dz * dz;
        if (d < bd) { bd = d; best = tr; }
      }
      if (!best) {
        if (tracks.length >= MAX_TRACKS) continue;
        // the fleet sails toward -Z; that is the only sane cold-start heading
        best = { x: p[0], z: p[1], hx: 0, hz: -1, s: 0, w: 4, dead: 0, n: 0, cx: 0, cz: 0, cw: 0, wMax: 0, sMax: 0, sMin: 1e9, bx: 0, bz: 0, ax: 0, az: 0 };
        tracks.push(best);
      }
      best.n++;
      best.cx += p[0] * p[2]; best.cz += p[1] * p[2]; best.cw += p[2];
      best.wMax = Math.max(best.wMax, p[3]);
      if (p[2] > best.sMax) { best.sMax = p[2]; best.bx = p[0]; best.bz = p[1]; }
      if (p[2] < best.sMin) { best.sMin = p[2]; best.ax = p[0]; best.az = p[1]; }
    }
    pending.length = 0;

    let n = 0;
    for (let i = tracks.length - 1; i >= 0; i--) {
      const tr = tracks[i];
      if (!tr.n) { if (++tr.dead > 90) tracks.splice(i, 1); continue; }
      tr.dead = 0;
      const nx = tr.cx / Math.max(tr.cw, 1e-5), nz = tr.cz / Math.max(tr.cw, 1e-5);

      // heading: prefer the hull axis this frame, fall back to how far the whole
      // track moved since last frame, and keep the old one if neither is usable
      let dx = tr.bx - tr.ax, dz = tr.bz - tr.az;
      if (dx * dx + dz * dz < 36) { dx = nx - tr.x; dz = nz - tr.z; }
      const dl = Math.hypot(dx, dz);
      if (dl > 0.05) {
        // damped so a bobbing hull does not make the trail wag
        tr.hx += (dx / dl - tr.hx) * 0.18;
        tr.hz += (dz / dl - tr.hz) * 0.18;
        const hl = Math.hypot(tr.hx, tr.hz) || 1;
        tr.hx /= hl; tr.hz /= hl;
      }
      tr.x = nx; tr.z = nz;
      tr.s += (Math.min(tr.sMax, 1.6) - tr.s) * 0.25;
      tr.w += (Math.max(tr.wMax, 1.2) - tr.w) * 0.25;

      if (n < MAX_TRACKS) {
        // Trail length capped much shorter. At 205 m and fourteen fleet hulls
        // the V's overlapped each other three deep across the whole bay, which
        // is what wove the bright criss-cross grid over the fleet shot. A real
        // wake is visible for a few hull lengths and then it is chop again.
        // Shorter again. The blind comparison put the reference at "a tight
        // white crescent shoved ahead of each bow about one beam wide, and a
        // short white trail behind each stern that dies within two hull
        // lengths" — call it fifty metres, not a hundred and thirty. At 132 m
        // and fourteen hulls the arms reached each other and drew the long hard
        // white bands that ran across the whole fleet frame.
        stampA[n].set(tr.x, tr.z, tr.s * 0.88, tr.w);
        // Cap 76 -> 54 m. With the composite ramp widened so the trail feathers
        // instead of ending in a razor edge, a 76 m V is visible over its whole
        // length, and fourteen of those overlap three deep across the bay. Two
        // hull lengths is what the plates show.
        stampB[n].set(tr.hx, tr.hz, clamp(16 + tr.w * 3.4 + tr.s * 18, 22, 54), 0);
        n++;
      }
    }
    return n;
  }

  /** one foam integration step into the ping-pong pair */
  function simStep(dt, t) {
    simU.uTime.value = t;
    simU.uDt.value = dt;
    simU.uPrev.value = read.texture;
    simU.uPrevOrigin.value.copy(prevOrigin);
    simU.uOrigin.value.copy(foamOrigin);
    simU.uNStamps.value = foldStamps();

    const prevRT = renderer.getRenderTarget();
    renderer.setRenderTarget(write);
    renderer.render(simScene, simCam);
    renderer.setRenderTarget(prevRT);

    const tmp = read; read = write; write = tmp;
    uniforms.uFoam.value = read.texture;
    prevOrigin.copy(foamOrigin);
  }

  /**
   * Run the field forward from cold so frame one is never empty.
   *
   * 56 steps at 1/22 was 2.5 s of warmup, which was fine when the residual
   * channel had a 0.66 s half-life and pointless now that it has a 23 s one:
   * the field the surface shader leans on would not exist until half a minute
   * into the shot, and these are stills. 40 steps at 1/1.2 is 33 s of sea, so
   * the long-lived tail is fully developed on frame one. Coarse steps are safe
   * here because every channel is a decay-and-advect, not an integration: the
   * only error a long step introduces is a slightly longer advection hop.
   */
  function prime(steps = 40, dt = 1 / 1.2) {
    const t0 = PARAMS.time - steps * dt;
    for (let i = 0; i < steps; i++) simStep(dt, t0 + i * dt);
  }

  /* place the buffer, prime it, and draw a first surface state */
  refreshSun(); seaTune();
  uniforms.uFoamOrigin.value.copy(foamOrigin);
  prime();

  /* ------------------------------------------------------------------ */
  /* api                                                                  */
  /* ------------------------------------------------------------------ */
  const api = {
    height: (x, z, t = PARAMS.time, sea = PARAMS.sea) => seaHeight(x, z, t, sea),
    normal: (x, z, out) => seaNormal(x, z, PARAMS.time, PARAMS.sea, out || new THREE.Vector3()),
    breakAt: (x, z, t = PARAMS.time, sea = PARAMS.sea) => seaBreak(x, z, t, sea),
    /** stamp persistent wake foam. Call every frame from a moving hull. */
    addWake(x, z, strength = 1, width = 4, _internal = false) {
      if (!isFinite(x) || !isFinite(z)) return;
      if (!_internal) externalWakeAge = 0;
      // Width is a BEAM, in metres, and it is scaled up inside the sim shader
      // to size the Kelvin arms. The old 90 m ceiling put the arm gaussian at
      // 77 m wide, which is wider than the gaps between fourteen fleet hulls:
      // the arms stopped being lines and became a sheet that ran the full width
      // of the bay. Nothing afloat here has a beam over 14 m.
      pending.push([x, z, clamp(strength, 0, 4), clamp(width, 0.5, 14)]);
    },
    /** where the foam buffer currently is, in world metres */
    foamRegion: () => ({ x: foamOrigin.x, z: foamOrigin.y, span: SIM_SPAN }),
    uniforms,
    simUniforms: simU,     // the foam integrator's own knobs, for calibration passes
    material: mat,
    seaLevel: 0,
  };

  /* ------------------------------------------------------------------ */
  return {
    object3D: group,
    api,

    update(dt, t) {
      const step = clamp(dt, 1 / 240, 1 / 15);
      refreshSun();
      seaTune();
      uniforms.uTime.value = t;

      // world metres per pixel at one metre range. The detail LOD divides this
      // by the grazing angle to get the real, foreshortened sample footprint;
      // taking it from the live camera keeps that honest across shot fovs and
      // render sizes instead of baking in one screen size.
      const px = renderer.getDrawingBufferSize
        ? renderer.getDrawingBufferSize(_px).y
        : (renderer.domElement.height || 900);
      uniforms.uPixAng.value = 2 * Math.tan(camera.fov * 0.5 * Math.PI / 180) / Math.max(px, 1);

      // keep the disc under the camera, pushed a little toward what we look at
      const cam = camera.position;
      _fwd.set(0, 0, -1).applyQuaternion(camera.quaternion);
      _fwd.y = 0;
      if (_fwd.lengthSq() < 1e-6) _fwd.set(0, 0, -1);
      _fwd.normalize();
      const look = ctx.controls ? _tmp.copy(ctx.controls.target).sub(cam).length() : 200;
      const bias = clamp(look * 0.20, 0, 260);
      mesh.position.set(cam.x + _fwd.x * bias, 0, cam.z + _fwd.z * bias);

      // the foam buffer follows the camera on its own texel grid so reprojection
      // is an exact integer shift and the field never smears
      wantOrigin.set(cam.x + _fwd.x * bias * 0.55, cam.z + _fwd.z * bias * 0.55);
      const jump = wantOrigin.distanceTo(foamOrigin);
      foamOrigin.set(Math.round(wantOrigin.x / texel) * texel, Math.round(wantOrigin.y / texel) * texel);
      uniforms.uFoamOrigin.value.copy(foamOrigin);

      // hero-ship fallback wake. The V is drawn by the sim shader now, so this is
      // just a bow stamp and a stern stamp — the same two points ship.js sends —
      // and it withdraws the moment a real hull starts stamping its own.
      externalWakeAge += step;
      if (externalWakeAge > 1.2) {
        const sp = LAYOUT.ship.pos, hd = LAYOUT.ship.heading;
        const fx = Math.sin(hd), fz = -Math.cos(hd);       // bow direction
        const half = LAYOUT.ship.length * 0.5;
        api.addWake(sp.x + fx * half, sp.z + fz * half, 1.0, LAYOUT.ship.beam * 0.55, true);
        api.addWake(sp.x - fx * half, sp.z - fz * half, 0.72, LAYOUT.ship.beam * 0.95, true);
      }

      if (!shoreTried) tryBakeShore();

      // a shot cut teleports the camera; refill rather than show an empty sea
      // Same warmup as the cold start, and for the same reason: a 23 s residual
      // field refilled with 2 s of sim is an empty residual field.
      if (jump > SIM_SPAN * 0.42) { clearFoam(); prevOrigin.copy(foamOrigin); prime(40, 1 / 1.2); }
      simStep(step, t);
    },

    setQuality(nq) {
      try {
        const s = nq.oceanSeg || 384;
        const nGeo = discFor(s);
        const old = mesh.geometry;
        mesh.geometry = nGeo;
        uniforms.uMinSp.value = nGeo.userData.minSp;
        uniforms.uGrowK.value = nGeo.userData.growK;
        geo = nGeo;
        old.dispose();
      } catch (e) { console.warn('[ocean] quality rebuild skipped', e); }
    },
  };
}
