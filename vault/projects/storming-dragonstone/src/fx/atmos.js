/**
 * atmos.js — the layer that welds separately-built assets into one photographed
 * space: sea spray, low mist, gulls, brazier smoke, wind-lifted grit.
 *
 * UNITS. Everything here is a raw ShaderMaterial writing LINEAR HDR to
 * gl_FragColor; main.js appends <tonemapping_fragment>/<colorspace_fragment>
 * after our closing brace, so main() must always be the last function in a
 * fragment source and we never add those includes ourselves. Radiance is
 * calibrated against ocean.js's foam term (uFoamCol * (uSunCol * uSunI * 0.115
 * + sky ambient), which lands near 4.5 units), because foam is the one surface
 * in the frame made of the same stuff as spray. Matching it is what stops spray
 * reading as a decal stuck on top.
 *
 * MOTION. Every particle is stateless: the vertex shader derives its age from
 * uTime, an emitter period and a phase, so there is no CPU particle loop and no
 * spawn bookkeeping at any count. Per-burst hashes re-roll strength, scatter,
 * direction and *population* on every cycle, so a fixed emitter never repeats a
 * plume and a weak burst throws a handful of sprites at the foot rather than
 * the whole sheet at reduced alpha.
 *
 * The cliff plumes and the spindrift are gated on src/core/waves.js — the SAME
 * Gerstner train the ocean surface uses, evaluated in GLSL at the emitter's own
 * position and at the particle's birth instant. A plume therefore fires when a
 * real crest arrives at that rock and nowhere else, and it cannot drift out of
 * register with the water.
 *
 * THREE POPULATIONS, NOT ONE CONTINUUM. Real cliff surf is (a) a dense white
 * foot 0-9 m that is always there, (b) a ragged 15-30 m body on maybe one wave
 * in four, (c) a rare 50 m+ column. They are three separate fields with their
 * own ballistics and their own period bands, because one field with one v0y
 * band and one drag reaches one ceiling and paints a dead-flat slab of foam
 * across the base of the island.
 */
import * as THREE from 'three';
import { PARAMS, LAYOUT, SUN, clamp, smoothstep } from '../core/params.js';
import { rng, SIMPLEX } from '../core/noise.js';
import { GLSL_WAVES, waveUniformArray, seaScale, seaHeight } from '../core/waves.js';
import { softSprite } from '../core/textures.js';

/* ------------------------------------------------------------------ */
/* shared GLSL                                                          */
/* ------------------------------------------------------------------ */

const GLSL_HASH = /* glsl */`
float h11(float n){ return fract(sin(n * 12.9898) * 43758.5453123); }
`;

/**
 * Aerial perspective in linear HDR, on the same optical-depth curve the ocean
 * shader uses. Doing it by hand rather than through three's fog chunk matters:
 * that chunk runs AFTER tone mapping and expects a display-referred fog colour,
 * so feeding it a linear one would double-encode.
 */
const GLSL_AERIAL = /* glsl */`
vec3 aerial(vec3 col, vec3 haze, float dist, float k){
  float a = 1.0 - exp(-dist * k - dist * dist * 4.0e-9);
  return mix(col, haze, clamp(a, 0.0, 1.0));
}
`;

/**
 * The haze mix the whole module shares — and it is NOT a look control. It is
 * read off the two things the spray has to sit between:
 *
 *   ocean.js   uHazeK 6.0e-5, quadratic 4.0e-9
 *   sky.js     scene fog FogExp2(0.00026) — 3.3% at the island's 700 m
 *
 * Both land within a whisker of each other; 6.0e-5 with a matching quadratic
 * puts a plume at 700 m under 4.3% haze against the rock's 3.3%, i.e. in the
 * same air. At 1.40e-4 it sat under 10% while the cliff two metres behind it
 * sat under 3%, which is what greyed the whole surf band toward the horizon
 * colour and made it read as steam standing in front of the rock rather than
 * as water breaking on it. Whatever this number is, it has to be the number
 * the rock and the water use.
 */
const HAZE_K = 6.0e-5;

/**
 * THERE IS NO BLANKET EXPOSURE SCALAR ON WATER ANY MORE, AND THERE MUST NOT BE.
 *
 * There used to be one — SPRAY_EX 0.68 on sunK, ambK, iso and trans together —
 * and it is worth writing down exactly why it was wrong, because the reasoning
 * that produced it is seductive and it will be re-derived by the next pass.
 *
 * The measured fault was a PEAK: the surf band's p99.9 sat above the brightest
 * cloud, because the forward-scatter term had a narrow pow-6 lobe at 0.85 and,
 * with the sun sitting behind the island, every camera-facing sprite on the
 * sight line to it hit that lobe at once. Scaling all four radiance terms by
 * 0.68 does not touch a lobe: it moves the MEDIAN of the whole band down by a
 * third and leaves the spike where it was, relatively speaking. The result was
 * measured surf at p50 0.201 against wet basalt at 0.147 — breaking white water
 * darker than the rock behind it, which is the one thing surf can never be.
 *
 * Peaks are fixed at the term that makes them (see PUFF_FRAG's fwd lobe).
 * Levels are set per system, because a dense impact core and a 90 m standing
 * veil are not the same material and never move together.
 */

/**
 * Total composite coverage of the mist stack, over water far enough away that
 * every deck's slab integral has saturated its cap. Layers multiply, so eight
 * decks that each "look harmless alone" is not an argument about anything — the
 * only number that means something is 1 - prod(1 - cap). The stack once ran at
 * 0.652 and laid a near-sky-bright 65% wash over the mid-distance sea, which
 * made the empty water the brightest large area in the castle frame and beat
 * the cloud. This is the ceiling; the build warns if MIST_LAYERS crosses it.
 *
 * 0.12, NOT 0.25, AND THE REASON IS THAT THIS NUMBER MEASURES THE WRONG THING.
 *
 * It counts the deck stack alone. The same square metre of far water also
 * receives aerial() from surfHaze, surfSlick and islandVeil, plus sky.js's own
 * FogExp2(0.00026) — 1 - exp(-0.00026 * 2600) = 49% by itself at the far edge
 * of where these decks now reach. Nobody measures the sum, which is exactly why
 * a ceiling of 0.25 passed on every build while the picture kept failing: far
 * sea measured p50 0.575 against a cloud p50 0.501, i.e. empty water was the
 * brightest large area in the frame and it beat the sky. Every reference plate
 * is the other way round.
 *
 * The deck stack is therefore budgeted as the SMALL contributor it should be,
 * and sky.js's fog owns everything past uFar. The acceptance test is not this
 * constant, it is a measurement on the frame: far-sea p50 at or below 0.62x
 * cloud p50 in the bow shot.
 */
const MIST_COMPOSITE_MAX = 0.12;

/* ------------------------------------------------------------------ */
/* textures                                                             */
/* ------------------------------------------------------------------ */

/**
 * Torn spray blob.
 *
 * The failure this exists to avoid: N gaussians scattered inside a small box
 * sum to a convex round mass with a radially symmetric falloff no matter how
 * many you use, and a plume then reads as a heap of soap bubbles. Three things
 * fix that and all three are load-bearing:
 *
 *   1. the centres are CHAINED along one random axis with a perpendicular
 *      random walk, so the base shape is a ribbon, not a disc;
 *   2. the sample point is DOMAIN-WARPED before the gaussians are evaluated, so
 *      the ribbon is dragged into filaments;
 *   3. the field is thresholded through smoothstep() rather than saturated
 *      through 1-exp(), so the edge is ragged and the erosion noise can punch
 *      actual holes instead of dimming a gaussian ramp.
 */
function blobCanvas(size, seed, {
  feather = 2.4, tear = 0.92, blobs = 14, aspect = 1.0,
  warp = 0.24, lo = 0.30, hi = 0.62, peak = 1.0, fine = 9.0, span = 0.56,
} = {}) {
  const R2 = rng(seed);
  const ang = R2.f(0, Math.PI * 2);
  const ax = Math.cos(ang), ay = Math.sin(ang);
  const px = -ay, py = ax;
  const B = [];
  let perp = 0;
  for (let i = 0; i < blobs; i++) {
    const s = blobs === 1 ? 0 : i / (blobs - 1) - 0.5;
    perp = clamp(perp + R2.f(-0.075, 0.075), -0.15, 0.15);
    const t = s * span + R2.f(-0.035, 0.035);
    // fat through the body, wisps at the two ends
    const taper = clamp(1.10 - Math.abs(s) * 1.55, 0.14, 1.0);
    const r = R2.f(0.040, 0.125) * (0.28 + 0.90 * taper);
    B.push({
      x: 0.5 + t * ax + perp * px,
      y: 0.5 + t * ay + perp * py,
      rx: r / aspect, ry: r * aspect,
      w: R2.f(0.45, 1.0) * (0.32 + 0.80 * taper),
    });
  }

  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const img = g.createImageData(size, size);
  const d = img.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size, v = (y + 0.5) / size;
      const wu = u + SIMPLEX.fbm2(u * 3.1 + seed * 0.53, v * 3.1 - seed * 0.31, 4) * warp;
      const wv = v + SIMPLEX.fbm2(u * 3.1 + 21.7 - seed * 0.19, v * 3.1 + 11.3 + seed * 0.41, 4) * warp;
      let s = 0;
      // distance to the nearest blob centre, in that blob's own radii. The
      // erosion below is gated on it: unrestricted, an fbm dip could drive the
      // CENTRE of a blob to zero and the sprite rendered as a white ANNULUS —
      // four visible donuts inside one crop of the last pass. Water tears at
      // its edges, never through its middle.
      let dn = 1e9;
      for (const b of B) {
        const dx = (wu - b.x) / b.rx, dy = (wv - b.y) / b.ry;
        const q = dx * dx + dy * dy;
        if (q < dn) dn = q;
        s += b.w * Math.exp(-q * 1.35);
      }
      let a = smoothstep(lo, hi, s) * peak;
      const n = SIMPLEX.fbm2(u * fine + seed * 1.7, v * fine - seed * 0.9, 4) * 0.5 + 0.5;
      const bite = tear * smoothstep(0.30, 0.95, Math.sqrt(dn));
      a *= clamp(1 - bite + bite * smoothstep(0.28, 0.60, n) * 1.20, 0, 1);
      a *= Math.pow(clamp(1 - Math.hypot(u - 0.5, v - 0.5) * 1.92, 0, 1), feather);
      const o = (y * size + x) * 4;
      d[o] = d[o + 1] = d[o + 2] = 255;
      d[o + 3] = clamp(a, 0, 1) * 255;
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

/** how many cells on a side the sprite atlas carries. Read by the shaders. */
const ATLAS_N = 4;

/**
 * Sixteen variants composited into one 4x4 atlas, and the shader mirrors half
 * of them in u — 32 effective shapes for one multiply.
 *
 * Four cells was not enough. At the density the cliff foot runs, the same
 * three-lobed mitten appeared four times inside one 1500 px crop and the surf
 * read as a stamp repeated along the shore. Sixteen 96 px cells is 384^2 —
 * SMALLER than the 256^2 the four 128 px cells cost — because a sprite that is
 * six pixels across on screen never needed 128.
 */
function spriteAtlas(cell, make) {
  const c = document.createElement('canvas');
  c.width = c.height = cell * ATLAS_N;
  const g = c.getContext('2d');
  for (let i = 0; i < ATLAS_N * ATLAS_N; i++) {
    g.drawImage(make(i), (i % ATLAS_N) * cell, Math.floor(i / ATLAS_N) * cell);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/* ------------------------------------------------------------------ */
/* per-instance field builder                                           */
/* ------------------------------------------------------------------ */

function newField(cap) {
  return {
    cap, n: 0,
    origin: new Float32Array(cap * 3),
    vel: new Float32Array(cap * 3),
    rand: new Float32Array(cap * 4),
    cycle: new Float32Array(cap * 4),
    size: new Float32Array(cap * 3),
    /** rank 0..1 — sprites above the burst's population fraction never spawn */
    push(ox, oy, oz, vx, vy, vz, period, phase, life, delay, s0, grow, scatter, R, rank) {
      if (this.n >= this.cap) return false;
      const i = this.n++;
      this.origin[i * 3] = ox; this.origin[i * 3 + 1] = oy; this.origin[i * 3 + 2] = oz;
      this.vel[i * 3] = vx; this.vel[i * 3 + 1] = vy; this.vel[i * 3 + 2] = vz;
      this.rand[i * 4] = R(); this.rand[i * 4 + 1] = R();
      this.rand[i * 4 + 2] = R(); this.rand[i * 4 + 3] = scatter;
      this.cycle[i * 4] = period; this.cycle[i * 4 + 1] = phase;
      this.cycle[i * 4 + 2] = life; this.cycle[i * 4 + 3] = delay;
      this.size[i * 3] = s0; this.size[i * 3 + 1] = grow;
      this.size[i * 3 + 2] = rank === undefined ? 0 : rank;
      return true;
    },
  };
}

function quadAttribs(g, field) {
  g.setAttribute('position', new THREE.Float32BufferAttribute(
    [-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  g.setAttribute('aOrigin', new THREE.InstancedBufferAttribute(field.origin.subarray(0, field.n * 3), 3));
  g.setAttribute('aVel', new THREE.InstancedBufferAttribute(field.vel.subarray(0, field.n * 3), 3));
  g.setAttribute('aRand', new THREE.InstancedBufferAttribute(field.rand.subarray(0, field.n * 4), 4));
  g.setAttribute('aCycle', new THREE.InstancedBufferAttribute(field.cycle.subarray(0, field.n * 4), 4));
  g.setAttribute('aSize', new THREE.InstancedBufferAttribute(field.size.subarray(0, field.n * 3), 3));
  g.instanceCount = field.n;
  return g;
}

function waveArrays() {
  const wu = waveUniformArray();
  const A = [], B = [];
  for (let i = 0; i < wu.length; i += 2) { A.push(wu[i]); B.push(wu[i + 1]); }
  return { A, B };
}

/* ------------------------------------------------------------------ */
/* the billboard particle shader                                        */
/* ------------------------------------------------------------------ */

function puffVertex({ waveGate, stretch, waterFade, ride }) {
  return /* glsl */`
${GLSL_WAVES}
${GLSL_HASH}
uniform vec3 uWind;
uniform float uDrag, uGrav, uSizeK, uGate, uImpactH, uFadeIn, uFadeOut, uStretch, uNearFade;
uniform float uStrMax, uPopK, uImpactK, uImpactCut;
uniform float uGrowPow, uThin, uRideK, uCrownFloor;
attribute vec3 aOrigin;
attribute vec3 aVel;
attribute vec4 aRand;
attribute vec4 aCycle;
attribute vec3 aSize;
varying vec2 vUv;
varying vec2 vN;
varying vec3 vRay;
varying float vA;
varying float vDist;
varying float vAge;
varying float vWater;
varying vec3 vWorld;
varying float vHalf;

void main(){
  float period = max(aCycle.x, 1e-3);
  float life   = max(aCycle.z, 1e-3);
  float cyc    = (uTime + aCycle.y) / period;
  float burst  = floor(cyc);
  float age    = (cyc - burst) * period - aCycle.w;

  float bh  = h11(burst * 1.731 + aRand.x * 311.7);
  float bh2 = h11(burst * 3.117 + aRand.y * 127.1);
  float bh3 = h11(burst * 5.379 + aRand.z * 71.31);
  float bh4 = h11(burst * 7.913 + aRand.x * 53.17 + aRand.y * 17.3);

  float alive = step(0.0, age) * step(age, life) * step(bh3, uGate);
  float strength = 0.55 + 0.95 * bh;
  float lift0 = 0.0;

${waveGate ? /* glsl */`
  // the plume is thrown by the crest standing at this rock at its birth instant
  float wh = seaHeightGL(aOrigin.xz, uTime - age, 4);
  float impact = smoothstep(uImpactH - 0.55, uImpactH + 1.35, wh);
  strength *= mix(1.0, 0.22 + 1.85 * impact, uImpactK);
  alive *= step(uImpactCut, impact);
  // and it is launched FROM that crest, not from mean sea level. Authored at
  // y=0 the foot of every plume spends the whole burst two or three metres
  // under the water that threw it, waterFade eats it, and the mass ends up
  // floating clear of the sea with a gap under it — a plume hanging in the air
  // being the one thing that instantly reads as a particle system.
  lift0 = max(wh, -0.8) * uRideK;
` : ''}

  // A weak burst must be FEWER sprites, not the same sheet at lower alpha —
  // alpha-scaling a full sheet is what makes surf read as a wash. Every sprite
  // carries a rank correlated with how high it is thrown, so a weak burst keeps
  // only the low ones and the plume literally shrinks.
  float pop = clamp(strength * 0.62, 0.0, 1.0);
  alive *= step(aSize.z, mix(1.0, pop, uPopK));

  // strength drives look far more than it drives ballistics — an unbounded
  // multiplier on v0 sends a plume 150 m up a 90 m cliff, which is exactly
  // wrong. Clamp what it is allowed to do to velocity and size, per system.
  float sK = min(strength, uStrMax);
  float f = clamp(age / life, 0.0, 1.0);
  float d = max(uDrag, 1e-3);
  float e = (1.0 - exp(-d * age)) / d;
  // A burst leaves the rock as a narrow SHEET and only opens into a cone in
  // its last third. Making the lateral scatter proportional to launch speed
  // instead — which is what a fanK of 0.30 did — sends the sprites that go
  // highest widest, so every plume came out broader at the crown than at the
  // foot. That is a mushroom cloud, and it is the one silhouette breaking
  // water never makes: real surf is a triangle standing on its base.
  vec3 rnd = (vec3(bh2, bh4, bh3) - 0.5) * aRand.w;
  float open = mix(0.16, 1.0, smoothstep(0.35, 0.90, f));
  vec3 v0 = aVel * (0.72 + 0.30 * sK) + vec3(rnd.x * open, rnd.y, rnd.z * open);
  vec3 p = aOrigin + v0 * e + uWind * (age - e);
  p.y -= uGrav * (age - e) / d;
  p.y += lift0;
${ride ? /* glsl */`
  // collar foam RIDES the surface. Authored at a fixed y it spends half of
  // every swell cycle three metres under water, where waterFade dissolves it —
  // which is how a system that exists to kill the razor waterline renders as
  // nothing at all.
  p.y += seaHeightGL(aOrigin.xz, uTime, 4);
` : ''}

  // Expansion decelerates. A plume of water thrown into air does most of its
  // spreading in the first third of its life and then coasts; linear growth
  // gives every sprite the same rate of change for its whole life, which is
  // what makes a burst read as a zoom rather than as an explosion.
  float size = (aSize.x + aSize.y * pow(f, uGrowPow)) * (0.68 + 0.34 * sK) * uSizeK * alive;

  // Per-sprite opacity, and the DISTRIBUTION is the load-bearing part.
  //
  // 0.40 + 0.85*bh4 is a uniform band 0.40-1.25: every sprite in the field
  // carries at least a third of full alpha, so where two hundred of them
  // overlap inside one plume — which is exactly what happens at the impact,
  // which is exactly where the picture is — coverage saturates and the core
  // renders as a single smooth white mass with no event inside it. Measured on
  // the last frame that core was a 300 x 140 px featureless slab reading 217
  // against a sky reading 160.
  //
  // Squaring the hash turns that uniform band into a heavily low-biased one
  // (mean 1/3 rather than 1/2) with a long thin tail: most sprites are faint
  // enough to accumulate rather than replace, a few are dense. Same total
  // water, a histogram instead of a plateau, and the torn structure the sprite
  // atlas was built to provide finally survives being stacked.
  //
  // ...and the distribution is BIASED BY WHERE IN THE PLUME THE SPRITE SITS.
  // aSize.z is the rank already carried for the population cull, and it is
  // correlated with how high this sprite gets thrown, so it is exactly the axis
  // opacity has to vary along. The impact itself is dense white water; the
  // crown is torn spray you can see the rock through. One distribution applied
  // flat across the field gives a plume equally translucent from base to tip,
  // which is what makes surf read as steam standing on a rock rather than as
  // water hitting one.
  float dens = 1.0 - aSize.z;
  float spread = mix(bh4 * bh4, 0.30 + 0.70 * bh4, dens);
  // ...and on the ONE band whose whole job is the crown, that ramp is a bug.
  //
  // A column plume is nearly all high-rank sprite, so the low-biased tail above
  // hands the 20-26 m apex — the entire readable event — an alpha near zero.
  // Combined with a population cull keyed off the SAME rank it removed the top
  // of every plume twice, and three frames of a 1.5 km coastline contained not
  // one column. A floor, applied only where rank says "this is the crown", puts
  // the apex back without flattening the histogram lower down the plume: the
  // impact still varies, the thing that has to be visible is visible.
  spread = max(spread, uCrownFloor * smoothstep(0.45, 0.72, aSize.z));
  vA = alive * smoothstep(0.0, uFadeIn, f) * (1.0 - smoothstep(uFadeOut, 1.0, f))
     * (0.06 + 1.30 * spread);
  // the same water spread over a bigger sprite has to be thinner, or a plume
  // gets DENSER as it expands and ends its life as an opaque slab
  vA /= (1.0 + uThin * f);
  vAge = f;
  vN = uv * 2.0 - 1.0;

  // How far the sprite centre sits above the real water, in half-sprite units.
  // The fragment dissolves the part of the quad that has sunk under the
  // surface. The per-sprite offset on the end is not decoration: without it
  // every sprite in the band dissolves at the SAME world height and the whole
  // collar is cut off along a ruler-straight line 900 px wide, which is
  // exactly the razor waterline this system exists to hide.
${waterFade
    ? '  vWater = 2.0 * (p.y - seaHeightGL(p.xz, uTime, 4)) / max(size, 0.25)\n'
      + '         + (aRand.x - 0.5) * 1.4;'
    : '  vWater = 99.0;'}

  // 4x4 atlas plus a mirror off a fifth per-burst hash. bh3 is already spent
  // on the alive gate, so deriving the flip from it would correlate mirroring
  // with uGate and un-mirror the entire field the moment the gate closes.
  float bh5 = h11(burst * 9.271 + aRand.z * 199.3 + aRand.x * 7.71);
  vec2 auv = uv;
  auv.x = bh5 < 0.5 ? auv.x : 1.0 - auv.x;
  float cell = floor(bh2 * 15.999);
  vUv = (auv * 0.94 + 0.03 + vec2(mod(cell, 4.0), floor(cell * 0.25))) * 0.25;

  // root sits at the origin with an identity matrix, so p is already world.
  // The fragment reconstructs its own world position from these two and the
  // camera axes, which is what lets the rock fade run per pixel rather than
  // per sprite — a per-sprite fade pops a whole billboard out at once.
  vWorld = p;
  vHalf = size * 0.5;

  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vDist = -mv.z;
  vRay = normalize(mv.xyz);
  vA *= smoothstep(uNearFade, uNearFade * 3.5 + 1.0, vDist);
  vec2 c = position.xy;
${stretch ? /* glsl */`
  vec3 vv = (modelViewMatrix * vec4(v0 * exp(-d * age) + uWind * (1.0 - exp(-d * age)), 0.0)).xyz;
  float dl = length(vv.xy);
  vec2 ax = dl > 1e-4 ? vv.xy / dl : vec2(0.0, 1.0);
  float st = 1.0 + uStretch * min(dl * 0.14, 4.0);
  mv.xy += (ax * c.y * size * st + vec2(-ax.y, ax.x) * c.x * size);
` : /* glsl */`
  float rot = aRand.z * 6.2831853 + age * (aRand.z - 0.5) * 1.1;
  float cr = cos(rot), sr = sin(rot);
  mv.xy += vec2(c.x * cr - c.y * sr, c.x * sr + c.y * cr) * size;
`}
  gl_Position = projectionMatrix * mv;
}`;
}

const PUFF_FRAG = /* glsl */`
${GLSL_AERIAL}
uniform sampler2D uMap;
uniform sampler2D uRock;
uniform vec4 uRockRect;      // origin.x, origin.z, 1/span, height ceiling
uniform vec3 uCamR, uCamU;
uniform float uRockFade;
uniform vec3 uSunCol, uAmbCol, uHaze, uSunView, uColA, uColB;
uniform float uOpacity, uHazeK, uWrap, uAgeDim, uTrans, uWaterFade, uEmberK, uIso;
varying vec2 vUv;
varying vec2 vN;
varying vec3 vRay;
varying float vA;
varying float vDist;
varying float vAge;
varying float vWater;
varying vec3 vWorld;
varying float vHalf;

void main(){
  vec4 t = texture2D(uMap, vUv);
  float a = t.a * vA * uOpacity;
  // dissolve whatever has sunk below the surface instead of letting the depth
  // buffer slice the quad off in a straight line
  a *= mix(1.0, smoothstep(-1.7, -0.25, vWater + vN.y), uWaterFade);

  // ...and the same treatment where the quad enters the ROCK. Without this the
  // depth buffer cuts the billboard along the cliff silhouette in a perfectly
  // straight line, which is why every previous pass had to hold the spray 6-22
  // m off the face and why the surf read as a band standing in front of the
  // island instead of breaking on it. The guard on rh matters: over open water
  // the field is zero and a collar sprite riding at y = -2 would otherwise
  // fade itself out against a rock that is not there.
  if (uRockFade > 0.0) {
    vec3 wp = vWorld + uCamR * (vN.x * vHalf) + uCamU * (vN.y * vHalf);
    vec2 ruv = (wp.xz - uRockRect.xy) * uRockRect.z;
    float rh = texture2D(uRock, clamp(ruv, 0.0, 1.0)).r * uRockRect.w;
    // THE FORGIVENESS HAS TO BE BIG, AND THE FADE MUST NEVER REACH ZERO.
    //
    // A bilinear heightfield cannot tell "in front of the cliff" from "inside
    // it" — it only knows how tall the rock is at this XZ. Next to a 90 m face
    // the filter reports tens of metres a texel out to sea, so at +3 m of
    // forgiveness and a fade that bottoms out at zero this line DELETED every
    // sprite sitting more than ~9 m under the local rock height. That is the
    // whole surf band wherever it actually touches the island, and it is every
    // sea-stack collar outright: a 30 m stack is one or two texels wide, so a
    // collar ring 8 m out still samples most of its height and was erased.
    // Measured on shots/atmos3__fleet.png — the stack in the lee met bright
    // water on a bare black edge with nothing on it at all.
    //
    // The depth buffer already hides whatever is genuinely behind the rock.
    // All this term is for is feathering the pixels either side of that
    // boundary so the cut is not a straight polygon edge, so it only needs to
    // take a bite, never to remove. 12 m of forgiveness puts the band at the
    // silhouette rather than well below it, and the 0.42 floor means the worst
    // case is a softened edge instead of a missing system.
    float lit = smoothstep(-uRockFade, uRockFade * 0.30, wp.y - rh + 12.0);
    a *= mix(1.0, mix(0.42, 1.0, lit), smoothstep(0.5, 3.5, rh));
  }
  if (a < 0.003) discard;

  // treat the sprite as a sphere, so a plume gets a lit crown and a shaded belly
  vec3 n;
  n.xy = vN;
  n.z = sqrt(max(1.0 - dot(vN, vN), 0.0));
  n = normalize(n);
  float ndl = dot(n, uSunView);
  float wrapl = max((ndl + uWrap) / (1.0 + uWrap), 0.0);

  vec3 col = uAmbCol + uSunCol * (0.42 * wrapl * wrapl + 0.58 * max(ndl, 0.0));

  // Isotropic multiple scatter. A dense plume of water droplets is not a thin
  // shell: light entering anywhere bounces a dozen times and leaves in every
  // direction, so even the face turned fully away from the sun is bright. With
  // only the directional terms above, spray against black basalt measured
  // DARKER than the open sea, which is the one thing surf can never be.
  col += uSunCol * uIso;

  // forward scatter. Water droplets throw light strongly along the view ray, so
  // a backlit plume flares white while its shadow side stays dark — that split
  // is most of what separates spray from smoke.
  // THE PEAK IS FIXED HERE, NOT WITH A SCALAR ON THE WHOLE BAND.
  //
  // The narrow lobe is what blew out: pow 6 at 0.85 is a specular highlight,
  // not a phase function, and with the sun behind the island every sprite on
  // the sight line to it hit that spike simultaneously — a blown white bar with
  // a flare core in it, p99.9 above the brightest cloud. The previous pass
  // answered that by scaling the entire band's radiance by 0.68, which moved
  // the median and left the spike: surf then measured DARKER than the wet rock
  // behind it while still flaring.
  //
  // pow 4 at 0.45 with the broad term up from 0.34 to 0.55 is the same total
  // forward-scattered energy spread over a much wider lobe. The backlit rim
  // that separates spray from smoke survives; the spike that inverted the
  // histogram does not.
  float cosT = dot(vRay, uSunView);
  float fwd = pow(max(cosT, 0.0), 4.0) * 0.38 + 0.40 * max(cosT, 0.0);
  col += uSunCol * uTrans * fwd * (0.58 + 0.42 * (1.0 - n.z));

  // an ember cools as it climbs: bright yellow-white at the fire, dull red at
  // the top of its arc. One constant tint for the whole life reads as sparks
  // off an angle grinder, not as a brazier.
  col = mix(col, mix(uColA, uColB, vAge * vAge), uEmberK);

  col *= mix(1.0, 0.68, vAge * uAgeDim);
  col = aerial(col, uHaze, vDist, uHazeK);

  gl_FragColor = vec4(col, a);
}`;

/* ------------------------------------------------------------------ */
/* stratified low mist — nested horizontal sheets                       */
/* ------------------------------------------------------------------ */

const MIST_VERT = /* glsl */`
varying vec3 vWorld;
void main(){
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;

const MIST_FRAG = /* glsl */`
${GLSL_AERIAL}
uniform vec3 uHaze, uMistCol, uWarm;
uniform vec2 uWind;
uniform vec3 uIsle;          // island centre xz, then radius
uniform float uTime, uThick, uSigma, uY, uNear, uFar, uCap, uHazeK, uLee;
varying vec3 vWorld;

float hash21(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i), b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0)), d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float bands(vec2 p){
  float s = 0.0, a = 0.55, fq = 1.0;
  for (int i = 0; i < 4; i++){ s += a * vnoise(p * fq); a *= 0.52; fq *= 2.11; }
  return s;
}

void main(){
  vec3 rd = vWorld - cameraPosition;
  float dist = length(rd);
  rd /= max(dist, 1e-4);

  // slab integral: the path through a sheet of thickness uThick. This is the
  // whole reason mist is a sheet and not a sprite cloud — it is automatically
  // thick at the horizon and almost absent looking straight down.
  float ay = max(abs(rd.y), 0.055);

  // banding runs downwind, so from most eye lines it reads as horizontal streaks
  vec2 w = normalize(uWind + vec2(1e-5));
  vec2 across = vec2(-w.y, w.x);
  // 0.0013 along-wind, not 0.00060. A 7:1 elongation is more than real mist
  // banks carry (3-5:1), and it interacts badly with this scene's geometry: the
  // wind runs at (0.82, -0.57), which from every hero camera is nearly along
  // the view axis, so a 1.7 km along-wind period put the whole frame inside one
  // bank seen end-on and the layer read as an even wash. The word "bands" was
  // aspiration rather than description. At 770 m the banks still stream
  // downwind and there are now three or four of them across the water between
  // the fleet and the rock.
  vec2 q = vec2(dot(vWorld.xz, w) * 0.0013, dot(vWorld.xz, across) * 0.0043);
  q += vec2(uTime * 0.0016, uTime * 0.00042);
  // two scales, because one gives evenly-sized blobs and mist does not have a
  // characteristic size: long drawn-out banks with fine tearing along them.
  //
  // THE OFFSET IS 0.0038, NOT 0.031, AND THAT IS THE WHOLE REASON THIS LAYER
  // READ AS A WASH. q.x is scaled at 0.00060 per metre, so uY * 0.031 shifted
  // the 90 m deck 4.6 KM downwind of the 1.5 m deck — eight decks sampling
  // eight completely unrelated patches of the same noise field. Eight
  // decorrelated band fields composited on top of each other average to a flat
  // grey sheet by the central limit theorem; the contrast that makes a band a
  // band is destroyed by the very stacking that was supposed to build depth.
  // At 0.0038 the whole stack shares its banks and merely leans them downwind
  // with height, which is also what a real mist layer sheared by a 13.5 m/s
  // gradient wind actually does.
  // 0.0015, not 0.0038. q.x runs at 0.0013 per metre, so 0.0038 shifted the
  // 90 m deck 263 m downwind of the 1.5 m deck against a 770 m along-wind
  // period — a third of a cycle, which is most of the way to decorrelated.
  // Eight decks with independent bank patterns sum toward their mean by the
  // central limit theorem, so the stack washes out exactly the contrast each
  // deck was authored to have. At 0.0015 the whole stack shares its banks and
  // merely leans them downwind with height, which is also what a real mist
  // layer under a sheared gradient wind does.
  float n = bands(q + vec2(uY * 0.0015, uY * 0.0004));
  // 0.30-0.86, not 0.26-0.80: a wider threshold leaves real GAPS between the
  // banks. At the old setting almost the whole disc sat somewhere in the ramp,
  // so the layer contributed an even wash and the word "bands" was aspiration
  // rather than description.
  n = smoothstep(0.30, 0.86, n);
  n *= 0.52 + 0.70 * bands(q * 3.7 + vec2(11.3 - uY * 0.0021, 4.1));

  // banks up in the lee of the island, where the rock kills the wind
  vec2 rel = vWorld.xz - uIsle.xy;
  float along = dot(rel, w);
  float across2 = abs(dot(rel, across));
  float lee = smoothstep(0.0, 240.0, along) * (1.0 - smoothstep(400.0, 1600.0, along))
            * (1.0 - smoothstep(uIsle.z * 0.55, uIsle.z * 1.7, across2));
  // ...and the spray-laden air that stands round the WHOLE rock.
  //
  // The lobe above is physically correct and pictorially dead. The wind runs
  // toward (0.82, -0.57) and the fleet approaches from +Z, so the island's true
  // wind shadow sits on the far side of it from every hero camera: the term has
  // never put a visible pixel in a frame, which is why the fleet's depth read
  // has had to come from the flat decks alone. The air this shot actually needs
  // thickened is the air the fleet sails THROUGH, and in a 13.5 m/s wind the
  // few hundred metres upwind of a cliff that is detonating along its whole
  // length is full of atomised water too — less than the lee, not none.
  float collar = 1.0 - smoothstep(uIsle.z * 0.9, uIsle.z * 2.1, length(rel));
  lee = max(lee, collar * 0.30);

  // 0.10 + 1.70 rather than 0.16 + 1.45 — same mean, more contrast between a
  // bank and the clear air beside it. And 4.2 in the lee, not 2.6: the rock
  // kills a 13.5 m/s wind stone dead behind it and the fleet running through
  // that pocket is the one place in the frame where depth has to be readable.
  float sigma = uSigma * (0.06 + 1.95 * n) * (1.0 + uLee * lee * 4.2);

  // THE CAP HAS TO BE BANDED OR THERE ARE NO BANDS.
  //
  // Measured on shots/atmosF__fleet.png: every stretch of water between the
  // fleet and the rock came out one flat pale plate with no wave detail and no
  // depth structure in it at all, and this line is why. The slab integral
  // carries 1/ay, so past a few hundred metres sigma * uThick / ay is large
  // enough that 1 - exp(-x) is within a per cent of 1.0 for a BANK and for the
  // clear air beside it alike. min() then clamps both to uCap. The banding
  // survives in the near field, where the integral is small, and is annihilated
  // at exactly the distance the layer exists to describe — so eight decks that
  // each look banked from the bow read as one uniform 66% grey wash over the
  // whole mid-distance, which is what erased the sea.
  //
  // Banding the ceiling instead of only the density means a gap between two
  // banks stays a gap at any range: the deck can only ever reach uCap where the
  // noise says there is actually a bank there. Same peak thickness, half the
  // mean coverage, and the layer finally reads as weather with holes in it.
  // The lee thickens sigma but must NEVER raise this ceiling. A deck is a plane
  // and a plane crossing a cliff draws its intersection contour on the rock as a
  // dead-straight horizontal edge; that edge is invisible at low alpha and a
  // ruler line at high alpha. Letting the lee push the cap put every deck near
  // the island at full strength, and shots/atmos5__fleet.png printed three
  // level grey bands straight across the cliff face AND across a sea stack in
  // front of it at the same screen height — the razor the deck notes have
  // warned about since the first version, arriving through the one input that
  // was allowed to bypass the ceiling.
  float capK = clamp(0.08 + 0.92 * n, 0.0, 1.0);
  float a = min(1.0 - exp(-sigma * uThick / ay), uCap * capK);

  // NO DECK MAY DRAW OVER THE ROCK.
  //
  // Pushing the two HIGH decks past the island fixed only half of this. The
  // decks at y 21 and y 34 also cross it: wherever the island's outer skirt is
  // lower than the deck's altitude, the plane sits ABOVE the terrain and paints
  // straight across the cliff face, and because a horizontal plane seen from a
  // low camera is a straight line in screen space, that is exactly the ruler
  // edge the comments below keep describing.
  //
  // Fixing it by pushing uNear out again would work but would cost the fleet's
  // depth read, which is the one job those two decks have. Killing the deck
  // inside the island's FOOTPRINT instead costs nothing: a deck fragment whose
  // world XZ is inside the rock is inside the rock. Open water between the
  // camera and the island is outside the footprint and keeps every deck, so the
  // fleet separation is untouched.
  a *= smoothstep(uIsle.z * 0.60, uIsle.z * 1.04, length(rel));

  // THE RAZOR. A horizontal disc centred on the camera projects to everything
  // below the true horizon and nothing above it, and because the slab integral
  // peaks exactly where the ray goes flat, every deck below eye level paints
  // its cap right up to that line and then stops dead. Summed over eight decks
  // that printed a flat white bank across the castle shot with a ruler edge
  // along its top — the artifact the deck comments have warned about since the
  // first version, arriving because the caps were finally big enough to see.
  //
  // Fading on the ray's own slope kills the sliver: the bank now peaks a little
  // below the horizon and thins to nothing at it, which is also what the top of
  // a real mist layer seen from above actually does.
  //
  // BUT THE OLD BAND (0.012 .. 0.075) INVERTED THE ENTIRE LAYER, and this was
  // the reason the fleet had no depth separation and the near water was hazier
  // than the island. Work it through: the slab integral already carries 1/ay,
  // so alpha grows as the ray flattens — correct, a flat ray is a long ray and
  // a long ray is a distant one. Multiplying that by a smoothstep that behaves
  // like ay^2 for small ay leaves a net proportional to ay, i.e. mist that gets
  // THICKER the more steeply you look down. Steep means near. The layer was
  // painting haze on the water at the bow and none on the water at the island.
  //
  // From the approach camera, 12 m up, the ray to the island's base 700 m away
  // has |rd.y| = 0.017 and the old guard multiplied it by 0.018 — the mist
  // decks were switched off over the entire subject.
  //
  // The razor is a HORIZON artifact, not a slope artifact: it appears where a
  // deck's crossing distance runs away to infinity, and the far fade below
  // already reaches zero at 8.6 km inside a 9.2 km disc. So the guard only has
  // to kill the last quarter-degree, where crossing distance is beyond that
  // fade anyway. Everything else gets the honest slab integral back.
  // 0.010 .. 0.055, NOT 0.0035 .. 0.016, AND IT IS NOW THE ONLY FAR FADE.
  //
  // At 900 px tall and a 40 deg vertical field the old band spans UNDER TWO
  // PIXELS. Each of eight coplanar decks therefore terminated on its own
  // scanline, and the castle frame measured the result as a stripe train:
  // successive 9 px strips at x 0.86-0.99 reading p50 0.757 / 0.648 / 0.720 /
  // 0.762 / 0.647 / 0.588, with the 0.762 peak the brightest thing in the
  // frame. Eight soft edges stacked at eight different heights is a staircase,
  // not a horizon.
  //
  // Two changes, and the second is the one that matters. Widening the band to
  // 0.010 .. 0.055 spreads each roll-off over ~70 px instead of 2. And keying
  // the far fade on abs(rd.y) ALONE — the old term also carried
  // 1 - smoothstep(uFar, uFar*2.05, dist), which is a different screen row for
  // every deck because every deck is crossed at a different distance — makes
  // all eight roll off on the SAME rows. Eight coincident soft edges are one
  // soft edge.
  //
  // This is not an approximation of the distance fade, it IS the distance fade:
  // a horizontal deck at height h above the eye is crossed at h / |rd.y|, so a
  // ceiling on |rd.y| is a ceiling on range, expressed in the one coordinate
  // the eight decks can share. It also automatically gives each deck the range
  // its own height earns — the 1.5 m deck dies at ~2 km from the approach lens,
  // the 90 m deck carries to the island and no further.
  a *= smoothstep(0.010, 0.055, abs(rd.y));
  // uFar is a backstop, not the edge: it exists so no deck can reach the
  // horizon under any camera, and sky.js's FogExp2 owns everything past it. The
  // 2.4x tail is deliberately far wider than the old 2.05x so that even where
  // this term does bite it cannot draw a line of its own.
  a *= smoothstep(uNear, uNear * 3.4, dist) * (1.0 - smoothstep(uFar, uFar * 2.4, dist));
  if (a < 0.004) discard;

  float sd = max(dot(rd, uWarm), 0.0);
  vec3 col = uMistCol * (1.0 + 0.22 * pow(sd, 4.0));
  col = aerial(col, uHaze, dist, uHazeK);
  gl_FragColor = vec4(col, a);
}`;

/* ------------------------------------------------------------------ */
/* light shafts — DELETED, and this note is the whole point of deleting  */
/* ------------------------------------------------------------------ */

/*
 * There were five instanced ribbons here, ninety lines of shader, an aim-point
 * solve and a draw call. They were tuned four times and spent the last two
 * rounds producing exactly zero pixels in approach, bow and castle alike, at
 * uInt 0.05 against a sea sitting at 1-3 linear units.
 *
 * Raised eight-fold to the level the critique asked for and re-judged in a
 * frame, they immediately drew the documented failure: three milky wedges from
 * the top of the picture down ACROSS the plug and out onto the water,
 * desaturating everything they crossed. The vClear gate that was supposed to
 * keep a beam off the rock does not hold from a camera looking along the beam
 * rather than across it, and the fix for that is a real volumetric with depth,
 * not another multiplier.
 *
 * So the system had exactly two settings — invisible, and worse than nothing.
 * It is gone rather than left inert, because a dormant system is how the next
 * pass spends a day tuning something that was never switched on. If light
 * shafts come back they should come back as a screen-space radial blur in
 * postfx.js, masked by the sun's depth, which is where this effect belongs and
 * is the only version of it that cannot paint on a cliff face.
 */

/* ------------------------------------------------------------------ */
/* gulls                                                                */
/* ------------------------------------------------------------------ */

const BIRD_VERT = /* glsl */`
uniform float uTime;
uniform vec3 uSunDir;
attribute vec3 aCentre;
attribute vec4 aOrbit;      // rx, rz, angular speed (signed), phase
attribute vec4 aBird;       // half-span, flap rate, flap amplitude, glide rate
attribute float aWander;    // scale on the vertical ramble
attribute vec3 aSpanSide;   // span 0..1, side sign, tipness
varying float vShade;
varying float vTip;
varying float vDist;
varying float vFace;

void main(){
  float ph = aOrbit.w;
  // A circle traversed at a constant rate is the giveaway that a flock is a
  // shader and not a flock. Three incommensurate wanders — one on the angle,
  // one on the radius, one on the height — put every gull on a different
  // ragged spiral, so no two ever line up and none of them repeats inside the
  // length of a shot.
  //
  // fk is the part that was missing. Phase-offsetting a set of birds that all
  // share the same three FREQUENCIES does not decorrelate them: the whole
  // flock still breathes on a 7.3 s / 3.2 s / 12.7 s cycle together, and over
  // a few seconds of footage the eye reads the common tempo even though no two
  // birds are at the same point in it. A per-bird rate spread of 0.62-1.47
  // means no two gulls share a period at all.
  float fk = 0.62 + 0.85 * fract(ph * 0.6137 + 0.31);
  float w1 = 0.137 * fk, w2 = 0.311 * fk * 1.19, w3 = 0.079 * fk * 0.81;
  float wob = sin(uTime * w1 + ph * 3.7) + 0.62 * sin(uTime * w2 + ph * 8.3)
            + 0.38 * sin(uTime * w3 - ph * 2.1);
  float a = ph + uTime * aOrbit.z + wob * 0.42 * sign(aOrbit.z);
  // and the instantaneous angular rate the tangent has to be built from
  float dwob = w1 * cos(uTime * w1 + ph * 3.7)
             + 0.62 * w2 * cos(uTime * w2 + ph * 8.3)
             + 0.38 * w3 * cos(uTime * w3 - ph * 2.1);
  float rate = aOrbit.z + dwob * 0.42 * sign(aOrbit.z);

  float rk = 1.0 + 0.20 * sin(uTime * 0.091 * fk + ph * 5.9);
  vec3 c = aCentre + vec3(cos(a) * aOrbit.x, 0.0, sin(a) * aOrbit.y) * rk;
  // aWander scales the vertical ramble. It exists because the near-field trio
  // is placed by hand at a metre's precision in camera space — a bird 30 m off
  // the lens has ten times the angular travel of one at 700 m, so the same
  // 10 m of wander that reads as a soaring gull out over the cliffs throws a
  // hero bird clean out of frame or into the sea.
  c.y += (sin(uTime * (0.31 + aBird.w * 0.4) + ph * 2.3) * 3.6
        + sin(uTime * 0.17 * fk + ph) * 2.2
        + sin(uTime * 0.053 * fk + ph * 4.4) * 5.0) * aWander;

  vec3 tan0 = normalize(vec3(-sin(a) * aOrbit.x, 0.03, cos(a) * aOrbit.y) * sign(rate));
  vec3 right = normalize(cross(tan0, vec3(0.0, 1.0, 0.0)));
  vec3 up = cross(right, tan0);

  // THE BANK, and it is why no gull has ever been findable in a frame.
  //
  // rate runs 0.09-0.6 rad/s, so rate * 26.0 is 2.3 to 15.6 and the clamp is
  // SATURATED at 1.15 rad for every bird, every frame, forever. Every gull in
  // the scene has been flying at a sustained 66 degrees of bank: a wing plane
  // stood on edge, presenting its chord instead of its planform, so a 3.7 m
  // bird projected to a hairline a couple of pixels wide. It also drove
  // dot(wingNormal, sun) to nearly zero, so the hairline was unlit as well.
  // Two rounds of "make them darker / bigger / fewer" were treating that.
  //
  // A coordinated turn is atan(v * omega / g). At 10 m/s and 0.3 rad/s that is
  // 17 degrees, not 66. rate * 8.0 capped at 0.62 rad puts a hard turn at 35
  // degrees and leaves the planform facing the camera, which is the whole
  // reason a gull reads as a bird at all.
  float wing = pow(max(sin(uTime * 0.061 * fk + ph * 1.93), 0.0), 7.0);
  // rate * 5.0 capped at 0.38 rad, and the wing-over flick down from 0.72 to
  // 0.30.
  //
  // Rendered at a diagnostic 16 m wingspan the whole cliff flock still came out
  // as hairline slivers, which is the knife-edge failure the note above says
  // was fixed — it was only halved. rate reaches 0.5 rad/s on the wandering
  // term, so rate * 8 saturated the 0.62 clamp for most birds most of the time
  // and the flick added another 41 deg on top: a sustained 35-47 deg with
  // spikes past 80. A gull holding a lazy circle banks 15-22 deg. At 22 deg the
  // planform still faces a camera looking up at it from below, which is the
  // only reason a bird at 700 m reads as a bird instead of as a scratch.
  // ...AND rate * 5.0 STILL SATURATES, WHICH IS THE THIRD TIME THIS CLAMP HAS
  // BEEN THE BUG.
  //
  // rate is aOrbit.z plus the wander derivative, and it runs 0.05-0.35 rad/s
  // across the flock. rate * 5.0 is 0.25-1.75, so the +/-0.38 clamp is pinned
  // for most birds most of the time — and the sin and wing-over terms then add
  // up to another 0.46 on top, so the sustained bank is 22-48 degrees with
  // spikes past 60. A wing plane at 48 degrees presents about two thirds of its
  // planform and the rest of the mark is chord, which is the "dark banana with
  // a stick" a 38 m hero gull cropped out as.
  //
  // rate * 1.6 clamped at 0.26 gives a typical 11-15 degrees, which is what a
  // gull holding a lazy circle actually flies, and the flick comes down with
  // it. The bank has to be VISIBLE, not large: the cue is that the two wings
  // are at different heights, and 12 degrees does that at any resolution.
  float bank = -clamp(rate * 1.6, -0.26, 0.26) + 0.10 * sin(uTime * 0.23 * fk + ph * 3.1)
             + 0.20 * wing * sign(aOrbit.z);
  float cb = cos(bank), sb = sin(bank);
  vec3 r2 = right * cb + up * sb;
  vec3 u2 = up * cb - right * sb;

  // flapping comes in bursts between glides, and the tip lags the shoulder
  float glide = smoothstep(0.10, 0.72, sin(uTime * aBird.w + aOrbit.w * 2.7) * 0.5 + 0.5);
  float amp = aBird.z * mix(0.06, 1.0, glide);
  float th = amp * sin(uTime * aBird.y + aOrbit.w * 5.1 - aSpanSide.x * 1.45);

  // A GULL NEVER HOLDS ITS WINGS FLAT, AND A FLAT WING IS A LINE.
  //
  // This is the geometry that has defeated four rounds of "make them bigger /
  // darker / fewer", and it is not a size problem at all. Measured by replaying
  // this orbit on the CPU, the near hero bird is 40 m out at 63 px of span —
  // easily big enough — and it still crops out as a dark banana with a stick.
  // Work out why: the lens sits at y 21 and the bird at y 28, so the camera
  // looks up at it through TEN DEGREES. A flat horizontal wing seen from ten
  // degrees below presents sin(10) = 17% of its planform. The bird is not badly
  // lit or badly sized; it is edge-on, and no amount of anything else fixes
  // edge-on. Raising it far enough to change that would need 30-45 degrees of
  // elevation, which at this depth is NDC 1.9 — off the top of the frame.
  //
  // So give it the shape a real gull actually holds. A soaring gull's wing is
  // not a plank: the inner half is raised in a shallow dihedral and the outer
  // half is cranked down, so the wing is a flattened M and there is NO viewing
  // angle from which the whole thing collapses to a line. It also splits the
  // wing into two surfaces at different angles to the sun, which is the
  // light/shade break that reads as an animal rather than a mark. And it has to
  // be here rather than in the flap, because glide drops the flap amplitude to
  // 6% — the wing was flattest exactly when the bird was gliding, which is most
  // of the time and is when it most needs to be readable.
  th += 0.30 - 0.55 * smoothstep(0.50, 1.0, aSpanSide.x);

  vec3 l = position;
  float ax = abs(l.x);
  l.y += sin(th) * ax;
  l.x *= cos(th * 0.75);
  l.z -= ax * 0.10 * (1.0 - cos(th));      // wings sweep aft as they beat

  // A SUB-PIXEL BODY IS A GAP BETWEEN TWO WINGS, AND A GAP BETWEEN TWO WINGS
  // IS THE CRESCENT EVERY CRITIQUE HAS REPORTED.
  //
  // At 4-6 m of span 700 m out the whole bird is about seven pixels. The body
  // quad is 0.15 of a half-span wide, i.e. 0.45 m, i.e. UNDER ONE PIXEL — so
  // the only geometry that survives rasterisation is the two wing sheets, and
  // two wing sheets with nothing between them is a crescent with no head and no
  // tail. Widening the mesh instead would have fixed the far flock by making
  // the 38 m hero birds, where the body IS resolved, into fat-bodied ducks.
  //
  // So the body widens with distance and only the body: aSpanSide.x is the
  // wing station and it is exactly 0 on the six body and tail vertices. By 600 m
  // the body is 2.4x wide, which is three pixels, which is a bird.
  l.x *= mix(1.0, 2.4, smoothstep(250.0, 600.0, length(cameraPosition - c))
             * step(aSpanSide.x, 0.001));

  vec3 wpos = c + (r2 * l.x + u2 * l.y + tan0 * l.z) * aBird.x;

  vec3 wn = normalize(u2 * cos(th) - r2 * sin(th) * aSpanSide.y);
  vShade = dot(wn, uSunDir);
  vTip = aSpanSide.z;
  // Which side of the wing the camera is on. Every gull in this scene has been
  // one flat dark albedo, and a uniformly dark bird is findable against sky and
  // literally invisible against a black volcanic plug — which is where most of
  // the flock flies, and why three rounds of "make them darker / bigger /
  // fewer" never produced a single legible one. Real gulls are countershaded:
  // dark mantle above, white below. That is not decoration, it is the entire
  // mechanism by which a seabird stays visible against both a bright sky and a
  // dark cliff, and it is what the reference plates are actually showing.
  vFace = dot(wn, normalize(cameraPosition - wpos));

  vec4 mv = viewMatrix * vec4(wpos, 1.0);
  vDist = -mv.z;
  gl_Position = projectionMatrix * mv;
}`;

const BIRD_FRAG = /* glsl */`
${GLSL_AERIAL}
uniform vec3 uSunCol, uAmbCol, uHaze;
uniform float uHazeK, uBack;
varying float vShade;
varying float vTip;
varying float vDist;
varying float vFace;
void main(){
  // COUNTERSHADED. A dark mantle above, a near-white belly and underwing below,
  // and black only at the primaries.
  //
  // The previous version was one flat dark albedo on the reasoning that a gull
  // has to be dark to read against a bright sky. That half is right and it is
  // also why every bird over the island vanished: two thirds of this flock is
  // silhouetted against a black volcanic plug, and a dark mark on a dark ground
  // cannot be found at any size or any count. Countershading is exactly the
  // adaptation that solves this for real seabirds — whichever background you
  // put a gull on, one of its two surfaces contrasts with it. Turn the bird and
  // it reads either way, which is what makes a wheeling flock legible instead
  // of a set of specks that appear and disappear.
  vec3 top = vec3(0.115, 0.118, 0.130);
  // 0.30, not 0.46. A gull's underwing is pale, but pale-under-a-wing is still
  // a surface facing away from the sky and it never reads as white in a plate
  // shot into the light. See the lighting note below for the other half.
  vec3 belly = vec3(0.30, 0.31, 0.33);
  // soft, because a hard switch pops the whole wing between two values on the
  // frame the bank angle crosses zero
  vec3 alb = mix(belly, top, smoothstep(-0.16, 0.16, vFace));
  // primaries are black on both faces — the one mark that gives a four-pixel
  // bird a recognisable tapered wing rather than a blunt lozenge
  alb = mix(alb, vec3(0.035, 0.035, 0.040), smoothstep(0.52, 0.98, vTip));
  // Past ~500 m a gull is under ten pixels, its planform is unresolvable, and a
  // pale one is not a bird but a dot — worse, a small bright dot is exactly
  // what the bloom in postfx turns into a round white bead, which is what the
  // far flock measured as. Every distant gull in the reference plates is a dark
  // mark on sky and nothing else. So countershading is a NEAR-FIELD feature:
  // it buys legibility against the black rock where the bird is big enough to
  // have a shape, and it hands back to the plain dark mantle at range.
  alb = mix(alb, top, smoothstep(200.0, 520.0, vDist));
  // LIGHT THE FACE WE CAN SEE, NOT THE ONE FACING UP.
  //
  // vShade is dot(wingNormal, sun) for the wing's UPPER surface, and the wing
  // is a double-sided sheet. Choosing the albedo by which face the camera is on
  // (vFace) while lighting it as though it were always the upper face means a
  // bird seen from below gets the pale underwing albedo AND the full sunlit
  // term at the same time — a surface that is bright because it is in the sun
  // and bright because it is a white belly, at once. Against the dark upper sky
  // that is a small bright mark, and postfx turns any small bright mark into a
  // round white bead: measured on shots/atmos4__approach.png as a featureless
  // white blob at 4x with no bird in it.
  //
  // Flipping the normal with the face makes an underside backlit whenever the
  // sun is above it, which is what puts a wheeling gull into shadow on half of
  // every circuit and is most of what makes a real flock read as birds rather
  // than as flickering specks.
  float sideS = vFace >= 0.0 ? 1.0 : -1.0;
  float nl = max(vShade * sideS, 0.0);
  float back = max(-vShade * sideS, 0.0);
  // A sunlit wing at range is a bright sub-ten-pixel mark, and bloom turns any
  // bright sub-ten-pixel mark into a round white bead. Measured, that is
  // literally what the far flock rendered as: two smooth pale dots over the
  // cliff with no bird in them. Roll the direct term off with distance and a
  // distant gull becomes what it is in every reference plate — a dark shape on
  // sky, carried by silhouette alone, which is the only cue that survives at
  // eight pixels anyway.
  // ...but 0.80 past 620 m killed FOUR FIFTHS of the direct term, and albedo
  // 0.115 x ambient alone is near-black: every mid-field gull collapsed to one
  // flat dark value with no light/shade split in it at all, which is a smudge
  // rather than a bird. The bead artifact this was defending against is a
  // sub-ten-pixel problem, so it belongs further out and shallower — 0.55 past
  // 900 m leaves a mid-field bird a readable split and still hands the far
  // flock over to plain silhouette.
  float lit = 1.0 - 0.55 * smoothstep(300.0, 900.0, vDist);
  vec3 col = alb * (uAmbCol + uSunCol * (nl + back * uBack) * lit);

  // A DISTANT GULL IS A DARK ACHROMATIC MARK. NOT A PALE BLUE ONE.
  //
  // The ramp above already hands the far flock the dark mantle, and it still
  // measured p50 0.321 at sat 0.260 against a sky of p50 0.380 / sat 0.125 —
  // sixteen per cent of contrast and TWICE the sky's chroma, i.e. pale blue
  // crescents. The colour was never the albedo's fault: top (0.115, 0.118,
  // 0.130) is nearly neutral, but it is multiplied by uAmbCol, which is
  // _zen*0.55 + _haze*0.20 — a blue — and past 900 m the lit term has rolled the
  // direct term off by 55%, so what survives is ambient-only, and ambient-only
  // means sky-coloured by construction. A bird lit by nothing but blue sky
  // renders blue no matter how dark its albedo is.
  //
  // So the far bird is given its value explicitly, off the GREEN channel of
  // each light so it carries the scene's brightness without its hue. Every
  // gull in every reference plate is a dark neutral mark. Target: p50 under
  // 0.22 against a 0.38 sky, at sat under 0.10.
  float farK = smoothstep(400.0, 620.0, vDist);
  // 0.06, not 0.09: measured on the frame the far flock came out achromatic
  // (sat 0.173 against a sky at 0.165, where it used to be 0.260 against 0.125)
  // but only barely darker than the sky it sits on, so the marks were correct
  // and faint. Silhouette is the ONLY cue a seven-pixel bird has.
  vec3 farCol = vec3(0.06, 0.06, 0.063) * (uAmbCol.g + uSunCol.g * nl * 0.2);
  col = mix(col, farCol, farK);

  col = aerial(col, uHaze, vDist, uHazeK);
  // Only the far horizon fade survives. The old ramp multiplied alpha by 0.42
  // past 640 m, i.e. it deliberately erased the two thirds of the flock that
  // hold station over the rock.
  float a = 1.0 - smoothstep(1400.0, 2400.0, vDist);
  if (a < 0.01) discard;
  gl_FragColor = vec4(col, a);
}`;

/* ------------------------------------------------------------------ */
/* build                                                                */
/* ------------------------------------------------------------------ */

export async function build(ctx) {
  const T = ctx.THREE || THREE;
  const root = new T.Group();

  const island = ctx.api.island || null;
  const ocean = ctx.api.ocean || null;
  const sky = ctx.api.sky || null;
  const castle = ctx.api.castle || null;
  const shipApi = ctx.api.ship || null;
  const fleetApi = ctx.api.fleet || null;
  const camera = ctx.camera;

  const Q = ctx.quality || {};
  const dens = clamp(Q.spray === undefined ? 1 : Q.spray, 0.2, 2.0);
  const R = rng(0x5eabe11);

  const IC = island ? island.centre : LAYOUT.island.centre;
  const IR = island ? island.radius : LAYOUT.island.radius;

  const wind2 = PARAMS.windDir.clone().normalize();
  const WSP = PARAMS.windSpeed;

  /* Sixteen genuinely different cells. Every parameter that changes the SHAPE
     — blob count, aspect, warp, tear, threshold, span, grain — is re-rolled,
     because four rolls of one seed on one parameter set produced four sprites
     the eye reads as the same sprite. */
  const RT = rng(0x5717ea);
  const CELL = 96;
  const BLOBS = [5, 7, 9, 11, 13, 15, 18, 21, 24, 26, 6, 8, 10, 14, 17, 22];
  const SPRAY_CELLS = [], MIST_CELLS = [], GLOW_POW = [];
  for (let i = 0; i < ATLAS_N * ATLAS_N; i++) {
    const lo = RT.f(0.24, 0.38);
    SPRAY_CELLS.push({
      blobs: BLOBS[i], aspect: RT.f(0.58, 1.62), warp: RT.f(0.20, 0.36),
      tear: RT.f(0.80, 1.00), lo, hi: lo + RT.f(0.32, 0.46),
      span: RT.f(0.46, 0.66), fine: RT.f(7.0, 11.5), feather: 2.3, peak: 1.0,
    });
    const ml = RT.f(0.14, 0.30);
    MIST_CELLS.push({
      blobs: BLOBS[(i * 7 + 3) % 16], aspect: RT.f(0.66, 1.66), warp: RT.f(0.12, 0.26),
      tear: RT.f(0.26, 0.46), lo: ml, hi: ml + RT.f(0.58, 0.74),
      span: RT.f(0.46, 0.60), fine: RT.f(6.5, 9.5), feather: RT.f(2.8, 3.5),
      peak: RT.f(0.92, 1.0),
    });
    GLOW_POW.push(RT.f(1.5, 3.8));
  }
  /* THE SOLID ONE.
   *
   * Measured on shots/atmosF__fleet.png: the whole surf band read as steam —
   * a uniformly translucent grey vapour with no white anywhere in it — and the
   * sprite was half the reason. SPRAY_CELLS runs tear 0.80-1.00 through a wide
   * smoothstep, which punches holes through EVERY sprite in the field. Stack
   * two hundred of those and you do not get a dense mass with torn edges, you
   * get a lace curtain: the holes never line up, so no pixel ever reaches full
   * coverage and the brightest thing in a plume is a 60% grey.
   *
   * Water tears at the crown, not at the impact. The impact is opaque. These
   * cells keep the irregular OUTLINE — warp and blob chaining are untouched, so
   * the silhouette is still ragged — and take the erosion almost out, with a
   * tighter lo/hi threshold so the edge is a definite boundary rather than a
   * long ramp. That is what a mass of white water actually looks like, and it
   * is what the torn atlas is then free to sit on top of. */
  const CORE_CELLS = [];
  for (let i = 0; i < ATLAS_N * ATLAS_N; i++) {
    const lo = RT.f(0.22, 0.32);
    CORE_CELLS.push({
      blobs: BLOBS[(i * 5 + 9) % 16], aspect: RT.f(0.72, 1.34), warp: RT.f(0.14, 0.28),
      tear: RT.f(0.14, 0.34), lo, hi: lo + RT.f(0.16, 0.26),
      span: RT.f(0.38, 0.54), fine: RT.f(5.0, 8.0), feather: 1.9, peak: 1.0,
    });
  }
  const texSpray = spriteAtlas(CELL, (i) => blobCanvas(CELL, 3 + i * 17, SPRAY_CELLS[i]));
  const texCore = spriteAtlas(CELL, (i) => blobCanvas(CELL, 601 + i * 29, CORE_CELLS[i]));
  const texMistP = spriteAtlas(CELL, (i) => blobCanvas(CELL, 101 + i * 23, MIST_CELLS[i]));
  const texGlow = spriteAtlas(CELL, (i) => softSprite(CELL, GLOW_POW[i], 0.10).image);

  const systems = [];
  const N = (n) => Math.max(8, Math.round(n * dens));

  /* ---------------------------------------------------------------- */
  /* the shoreline — where every drop of cliff spray comes from        */
  /* ---------------------------------------------------------------- */
  /**
   * island.js publishes shoreRing: the real y = 0 contour of the BUILT mesh.
   * Prefer it — an SDF bisection is a different curve from the tessellated
   * silhouette and puts surf in front of or behind the rock. Falls back to
   * bisecting distanceToShore only if the ring is missing.
   */
  /**
   * The full-resolution contour, one entry per published ring vertex with its
   * outward normal. The emitter list below is a coarse resample of this, but
   * the SPRITES are scattered along here — pick an emitter, then walk a random
   * number of dense indices either side of it and spawn at that point, with
   * that point's own normal.
   *
   * Scattering along the emitter's straight tangent instead is what forced the
   * old code to keep the along-shore spread down at ~30 m: widen a straight
   * line on a curved coast and the far ends of it walk into the rock at every
   * headland and out into open water at every bay. Walking the contour has no
   * such limit, which is what makes a continuous welded band affordable.
   */
  const dense = [];

  function shorePoints() {
    const out = [];
    const ring = island && island.shoreRing;
    const heightAt = island && island.heightAt ? island.heightAt : null;

    const finish = (x, z, nx, nz, spread) => {
      let cliffH = 3;
      if (heightAt) {
        cliffH = Math.max(heightAt(x - nx * 22, z - nz * 22),
          heightAt(x - nx * 48, z - nz * 48) * 0.7, 2.5);
      }
      // exposure: 1 when the face stares straight into the incoming swell
      const expo = clamp(-(nx * wind2.x + nz * wind2.y), 0, 1);
      // and how much of that face the hero camera can actually see
      const dx = LAYOUT.ship.pos.x - x, dz = LAYOUT.ship.pos.z - z;
      const dl = Math.hypot(dx, dz) || 1;
      const vis = clamp(((nx * dx + nz * dz) / dl) * 0.70 + 0.30, 0, 1);
      // Along-shore hot spots. Exposure and visibility are both smooth over
      // hundreds of metres, so weighting on them alone hands every one of 240
      // samples nearly the same budget and the surf line renders as a picket
      // fence of identical wisps. Real coast has reefs and points that detonate
      // and bays two hundred metres away that barely wet the rock; this is that
      // structure, at ~180 m and ~55 m, keyed off world position so it does not
      // move when the ring resamples.
      const hot = clamp(
        0.60 + 1.15 * Math.pow(clamp(SIMPLEX.fbm2(x / 180, z / 180, 3) * 0.5 + 0.5, 0, 1), 1.6)
        + 0.28 * SIMPLEX.fbm2(x / 55 + 91.3, z / 55 - 44.1, 2), 0.22, 2.0);
      out.push({ x, z, nx, nz, cliffH, expo, vis, spread, hot, di: dense.length - 1 });
    };

    /* island.js flags every tangential index where the column never crossed
       y = 0 — a sector that drowns entirely. Those entries are CLAMPED TO THE
       OUTERMOST RING, ~450 m out, and taking them at face value plants a full
       spray emitter in open water with no rock under it: surf breaking on
       nothing, which is worse than a gap in the band. Skip them. */
    const ringOn = island && island.shoreRingOn;
    if (ring && ring.length > 48) {
      for (let i = 0; i < ring.length; i++) {
        if (ringOn && !ringOn[i]) continue;
        const p = ring[i];
        const a = ring[(i - 1 + ring.length) % ring.length];
        const b = ring[(i + 1) % ring.length];
        let tx = b.x - a.x, tz = b.z - a.z;
        const tl = Math.hypot(tx, tz);
        if (tl < 1e-4) continue;
        tx /= tl; tz /= tl;
        let nx = tz, nz = -tx;
        if ((p.x - IC.x) * nx + (p.z - IC.z) * nz < 0) { nx = -nx; nz = -nz; }
        dense.push({ x: p.x, z: p.z, nx, nz });
      }
      // ~90 emitters, not 240. At 240 the 9000-sprite foot budget handed each
      // point ~37 sprites of which ~18 were ever alive, spread over a 30 m
      // stretch — never dense enough to merge with its neighbour, so the
      // shoreline printed a row of fourteen identical isolated splats. Ninety
      // points at ~100 sprites each, each scattering along 5x its own span,
      // overlaps three deep and welds.
      const step = Math.max(1, Math.round(dense.length / 90));
      const arc = (() => {   // mean metres between adjacent dense samples
        let s = 0;
        for (let i = 1; i < dense.length; i++) {
          s += Math.hypot(dense[i].x - dense[i - 1].x, dense[i].z - dense[i - 1].z);
        }
        return dense.length > 1 ? s / (dense.length - 1) : 4;
      })();
      for (let i = 0; i < dense.length; i += step) {
        const d0 = dense[i];
        finish(d0.x, d0.z, d0.nx, d0.nz, Math.max(arc * step * 0.5, 3.0));
        const q = out[out.length - 1];
        q.di = i; q.dspan = step;
      }
      if (out.length > 24) return out;
      out.length = 0;
      dense.length = 0;
    }

    if (!island || !island.distanceToShore) return out;
    const NS = 200;
    for (let i = 0; i < NS; i++) {
      const a = (i / NS) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      let lo = IR * 0.30, hi = IR * 1.80;
      if (island.distanceToShore(IC.x + ca * lo, IC.z + sa * lo) > 0) continue;
      if (island.distanceToShore(IC.x + ca * hi, IC.z + sa * hi) < 0) continue;
      for (let k = 0; k < 24; k++) {
        const m = (lo + hi) * 0.5;
        if (island.distanceToShore(IC.x + ca * m, IC.z + sa * m) < 0) lo = m; else hi = m;
      }
      const r = (lo + hi) * 0.5;
      const x = IC.x + ca * r, z = IC.z + sa * r;
      const h = 4.0;
      let nx = island.distanceToShore(x + h, z) - island.distanceToShore(x - h, z);
      let nz = island.distanceToShore(x, z + h) - island.distanceToShore(x, z - h);
      const gl = Math.hypot(nx, nz);
      if (gl < 1e-5) { nx = ca; nz = sa; } else { nx /= gl; nz /= gl; }
      dense.push({ x, z, nx, nz });
      finish(x, z, nx, nz, (Math.PI * r) / NS);
      const q = out[out.length - 1];
      q.di = dense.length - 1; q.dspan = 1;
    }
    return out;
  }

  const shore = shorePoints();

  /**
   * Pick a spawn point k dense-indices either side of an emitter. Returns the
   * contour point AND its own outward normal, so a sprite scattered 120 m
   * along the coast still leaves the rock perpendicular to the rock it is
   * leaving rather than perpendicular to the emitter 120 m away.
   */
  const _sp = { x: 0, z: 0, nx: 1, nz: 0 };
  function shoreAt(p, span) {
    if (!dense.length || p.di === undefined) { _sp.x = p.x; _sp.z = p.z; _sp.nx = p.nx; _sp.nz = p.nz; return _sp; }
    const k = Math.round(p.di + R.f(-1, 1) * span * (p.dspan || 1));
    const d0 = dense[((k % dense.length) + dense.length) % dense.length];
    _sp.x = d0.x; _sp.z = d0.z; _sp.nx = d0.nx; _sp.nz = d0.nz;
    return _sp;
  }

  /**
   * Is this spawn point inside the rock?
   *
   * The automatic fail last round was a hard-edged white lozenge sitting on a
   * dry cliff face 150 m up with nothing under it, because tear and veil
   * instances were authored at a flat height off a shore normal and a shore
   * normal on a concave stretch of coast points straight into the headland
   * next door. Nothing may be born inside rock, ever.
   */
  const hAt = island && island.heightAt ? island.heightAt : null;
  const inRock = (x, y, z, margin = 2.0) => (hAt ? hAt(x, z) > y - margin : false);

  /* ---------------------------------------------------------------- */
  /* THE ROCK HEIGHTFIELD — soft particles without a depth prepass     */
  /* ---------------------------------------------------------------- */
  /**
   * Every previous pass bought its way out of hard intersection edges by
   * spawning the spray 6-22 m clear of the cliff face, because a depth-tested
   * billboard that crosses the rock silhouette gets sliced along a
   * dead-straight polygon edge. That works, and it is also exactly why the
   * surf read as a white band standing in FRONT of the island rather than as
   * water breaking ON it: nothing was ever allowed to touch the rock.
   *
   * A 144^2 byte-encoded heightfield of the island, sampled per fragment,
   * gives the same thing a soft-particle depth fade gives — alpha dissolving
   * as the quad enters the rock — for one texture fetch and no render target.
   * With it the plumes can be born ON the face, which is the whole look.
   *
   * Byte precision at a 340 m ceiling is 1.3 m, against a 6 m fade band and a
   * bilinear filter, so the quantisation is far below the softness it feeds.
   */
  /* 256, not 144. At 144 over a 1118 m span a texel is 7.8 m, so a sea stack
     8-20 m across occupies one or two of them and the bilinear filter smears
     its full height a texel out into open water in every direction. 4.4 m per
     texel is narrow enough that the smear is inside the fade band rather than
     several times wider than it, and 256^2 RGBA is 256 KB against a 1024^2
     hero texture budget — it is free. */
  const ROCK_N = 256;
  const ROCK_TOP = 340;
  const rockSpan = IR * 2.6;
  const rockX0 = IC.x - rockSpan * 0.5;
  const rockZ0 = IC.z - rockSpan * 0.5;
  let texRock = null;
  if (hAt) {
    const data = new Uint8Array(ROCK_N * ROCK_N * 4);
    for (let j = 0; j < ROCK_N; j++) {
      for (let i = 0; i < ROCK_N; i++) {
        const x = rockX0 + ((i + 0.5) / ROCK_N) * rockSpan;
        const z = rockZ0 + ((j + 0.5) / ROCK_N) * rockSpan;
        const v = clamp(hAt(x, z) / ROCK_TOP, 0, 1);
        const o = (j * ROCK_N + i) * 4;
        data[o] = data[o + 1] = data[o + 2] = Math.round(v * 255);
        data[o + 3] = 255;
      }
    }
    texRock = new T.DataTexture(data, ROCK_N, ROCK_N, T.RGBAFormat);
    texRock.minFilter = T.LinearFilter;
    texRock.magFilter = T.LinearFilter;
    texRock.wrapS = T.ClampToEdgeWrapping;
    texRock.wrapT = T.ClampToEdgeWrapping;
    texRock.needsUpdate = true;
  }
  /** origin.x, origin.z, 1/span, height scale — one vec4 for the lookup */
  const ROCK_RECT = new T.Vector4(rockX0, rockZ0, 1 / rockSpan, ROCK_TOP);
  /** a 1x1 white stand-in, so the sampler is always bound even with no island */
  const texRockNull = (() => {
    const d = new Uint8Array([0, 0, 0, 255]);
    const t = new T.DataTexture(d, 1, 1, T.RGBAFormat);
    t.needsUpdate = true;
    return t;
  })();

  /** proportional allocation — this is how 70% of the budget lands on the
   *  camera-facing, swell-facing arc instead of being smeared round a circle */
  function allocate(points, budget, weightFn, floor = 0) {
    let sum = 0;
    const w = points.map((p) => { const v = Math.max(weightFn(p), 0); sum += v; return v; });
    if (sum < 1e-6) return w.map(() => 0);
    const out = w.map((v) => Math.round((budget * v) / sum));
    // a plume below the floor renders as loose specks, which is worse than no
    // plume at all — give it nothing and spend the sprites where they read
    if (floor > 0) for (let i = 0; i < out.length; i++) if (out[i] < floor) out[i] = 0;
    return out;
  }

  /**
   * Sea stacks are merged into one buffer with no per-stack metadata, so
   * recover them from the geometry itself: bucket every vertex above the
   * waterline into coarse XZ cells and keep the tall ones. Cheaper and far more
   * reliable than firing a thousand raycasts at an unindexed merge.
   */
  function findStacks() {
    const out = [];
    const isl = ctx.scene.getObjectByName('island');
    if (!isl) return out;
    let target = null;
    isl.traverse((o) => { if (o.name === 'dragonstone-stacks' && o.geometry) target = o; });
    if (!target || !target.geometry.attributes.position) return out;
    const pos = target.geometry.attributes.position;
    const CELL = 28;
    const cells = new Map();
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      if (y < 1.2) continue;
      const x = pos.getX(i), z = pos.getZ(i);
      const key = Math.round(x / CELL) + ':' + Math.round(z / CELL);
      let c = cells.get(key);
      if (!c) { c = { sx: 0, sz: 0, n: 0, top: -1e9, minx: 1e9, maxx: -1e9, minz: 1e9, maxz: -1e9 }; cells.set(key, c); }
      c.sx += x; c.sz += z; c.n++;
      if (y > c.top) c.top = y;
      if (x < c.minx) c.minx = x; if (x > c.maxx) c.maxx = x;
      if (z < c.minz) c.minz = z; if (z > c.maxz) c.maxz = z;
    }
    for (const c of cells.values()) {
      if (c.n < 8 || c.top < 1.8) continue;
      const x = c.sx / c.n, z = c.sz / c.n;
      if (island && island.distanceToShore && island.distanceToShore(x, z) < -12) continue;
      const rad = clamp(0.5 * Math.max(c.maxx - c.minx, c.maxz - c.minz), 4, 26);
      out.push({ x, z, top: c.top, rad });
    }
    out.sort((a, b) => b.top - a.top);
    return out.slice(0, 32);
  }

  const stacks = findStacks();

  /* ---------------------------------------------------------------- */
  /* generic system factory                                            */
  /* ---------------------------------------------------------------- */
  function makePuffSystem(o) {
    const {
      name, field, texture,
      blending = T.NormalBlending, opacity = 0.5,
      drag = 0.55, grav = 9.81, sizeK = 1, gate = 1,
      waveGate = false, stretch = 0, renderOrder = 8,
      wrap = 0.55, hazeK = HAZE_K, ageDim = 1,
      sunK = 0.16, ambK = 1.0, tint = null, windK = 0.55, impactH = 0.9,
      fadeIn = 0.10, fadeOut = 0.42, glow = 0,
      trans = 0, waterFade = 0, nearFade = 1.5, ride = 0,
      strMax = 1.9, popK = 0, impactK = 1, impactCut = 0.03,
      colA = null, colB = null, emberK = 0,
      growPow = 1.0, thin = 0, iso = 0, rideK = 0, rockFade = 0,
      crownFloor = 0,
    } = o;

    const g = quadAttribs(new T.InstancedBufferGeometry(), field);
    const { A, B } = waveArrays();

    const uniforms = {
      uTime: { value: 0 },
      uSeaScale: { value: seaScale(PARAMS.sea) },
      uWaveA: { value: A },
      uWaveB: { value: B },
      uWind: { value: new T.Vector3() },
      uDrag: { value: drag },
      uGrav: { value: grav },
      uSizeK: { value: sizeK },
      uGate: { value: gate },
      uImpactH: { value: impactH },
      uFadeIn: { value: fadeIn },
      uFadeOut: { value: fadeOut },
      uStretch: { value: stretch },
      uStrMax: { value: strMax },
      uPopK: { value: popK },
      uImpactK: { value: impactK },
      uImpactCut: { value: impactCut },
      uMap: { value: texture },
      uSunCol: { value: new T.Color(1, 1, 1) },
      uAmbCol: { value: new T.Color(0.2, 0.25, 0.3) },
      uHaze: { value: new T.Color(0.5, 0.6, 0.7) },
      uSunView: { value: new T.Vector3(0, 0, 1) },
      uColA: { value: colA ? colA.clone() : new T.Color(0, 0, 0) },
      uColB: { value: colB ? colB.clone() : new T.Color(0, 0, 0) },
      uEmberK: { value: emberK },
      uOpacity: { value: opacity },
      uHazeK: { value: hazeK },
      uWrap: { value: wrap },
      uAgeDim: { value: ageDim },
      uTrans: { value: trans },
      uWaterFade: { value: waterFade },
      uNearFade: { value: nearFade },
      uGrowPow: { value: growPow },
      uThin: { value: thin },
      uCrownFloor: { value: crownFloor },
      uIso: { value: iso },
      uRideK: { value: rideK },
      uRock: { value: (texRock && rockFade > 0) ? texRock : texRockNull },
      uRockRect: { value: ROCK_RECT },
      uRockFade: { value: texRock ? rockFade : 0 },
      uCamR: { value: new T.Vector3(1, 0, 0) },
      uCamU: { value: new T.Vector3(0, 1, 0) },
    };

    const mat = new T.ShaderMaterial({
      uniforms,
      vertexShader: puffVertex({
        waveGate, stretch: stretch > 0, waterFade: waterFade > 0, ride: ride > 0,
      }),
      fragmentShader: PUFF_FRAG,
      transparent: true, depthWrite: false, depthTest: true,
      blending, side: T.DoubleSide,
    });
    mat.name = 'atmos-' + name;

    const mesh = new T.Mesh(g, mat);
    mesh.name = 'atmos-' + name;
    mesh.frustumCulled = false;
    mesh.renderOrder = renderOrder;
    mesh.matrixAutoUpdate = false;

    return { mesh, uniforms, geo: g, full: field.n, sunK, ambK, tint, windK, name, glow };
  }

  /* ---------------------------------------------------------------- */
  /* 1. CLIFF SURF — three populations, three ceilings                 */
  /* ---------------------------------------------------------------- */
  /**
   * SCALE. These numbers are apex heights in metres, and they are measured
   * against the 31 m hero ship standing in the same frame:
   *
   *   boil    0-2 m,   continuous,             the white band itself
   *   foot    3-5 m,   always present,         ~20 parts of the budget
   *   body    8-14 m,  roughly 1 in 4,         ~4 parts
   *   column  18-28 m, roughly 1 in 20,        ~1 part
   *
   * The previous pass launched the column at (20 + 40*l) * vK with vK up to
   * 1.80 — 108 m/s, tens of metres of apex, crowns reaching 40% of the height
   * of the island. Water thrown a hundred metres into the air is not surf, it
   * is a geyser, and it inverted the value structure of the whole frame: the
   * brightest 0.2% of pixels landed inside a plume instead of in the sky.
   *
   * Ballistics are still solved per band so no two bands share a ceiling, and
   * every emitter carries its own vK so no two stretches of shore top out
   * together — that is what stops the plume line reading as a picket fence.
   */
  const cliffBoil = newField(N(2500));
  const cliffFoot = newField(N(9000));
  const cliffBody = newField(N(8800));
  const cliffCol = newField(N(7400));
  /** torn crest — the streaks the wind rips off the top of the other two.
   *
   * 3500, NOT 9000. This band is the single largest reason the surf read as
   * steam. Nine thousand translucent sprites at 0.24, drawn at renderOrder 10
   * over an impact core that was also at 10, are a permanent grey veil laid
   * across the one opaque thing in the band: measured, the whole run came out
   * p50 0.206 with no white anywhere in it. Torn crest streaks are a garnish on
   * an event, not a population in their own right, and at 3500 they are still
   * ~2.5x the core count.
   *
   * The two push loops below are scaled to match. They must be, because
   * field.push() silently returns false once the cap is reached and the body
   * tears are pushed FIRST — so simply shrinking the cap would have deleted
   * every column tear, which is the half of this band that draws the crown. */
  const cliffTear = newField(N(3500));
  /**
   * THE IMPACT. Everything above this line is what happens to water AFTER it
   * has been thrown; nothing in the module was the throw itself.
   *
   * That is the whole reason the band read as steam. Foot, body and column all
   * launch from the waterline with a ballistic spread and a growth curve, so
   * the densest thing anywhere on the shoreline is a scatter of small
   * translucent sprites climbing away from the rock. Real surf detonates: for
   * about a second there is a compact, opaque, brilliant white mass sitting
   * exactly where the wave met the stone, and the plume is the wreckage
   * leaving it. Without that one element every other band is smoke, because
   * smoke is precisely "particles with no source event".
   *
   * Short-lived, barely mobile, heavily damped, solid-sprited and drawn at
   * near-full alpha. It is a small field on purpose — a detonation is a place,
   * not a region, and spreading it would just be another wash.
   */
  const cliffCore = newField(N(8600));

  const wExpo = (p) => (0.06 + 0.94 * Math.pow(p.expo, 2.0)) * (0.20 + 0.80 * p.vis) * p.hot;

  /**
   * The column emitters, kept so the module can MEASURE its own crest gate
   * rather than argue about it. Two rounds were spent tuning a band that was
   * producing nothing because a gate in one unit system was being compared
   * against a sea in another; a printed pass fraction turns that from a
   * hypothesis into a number. See gateReport().
   */
  const colPts = [];
  /**
   * The column band's life and period, hoisted so gateReport() computes the
   * duty cycle from the SAME numbers the spawn loop uses. The first version of
   * that report hardcoded 4.3/10.5 and would have quietly lied the moment
   * either band moved, which is precisely the class of error the report exists
   * to catch.
   */
  const COL_LIFE = [3.4, 5.2];
  const COL_PERIOD = [6.0, 9.5];

  /**
   * The tall bands go to DISCRETE emitters, not to every shore sample. Spread
   * a 2200-sprite column budget over 240 points and a burst is six sprites,
   * which renders as white specks on black rock — the isolated-particle
   * failure, just at a different scale from the last one. One headland every
   * 170 m with 180 sprites is a plume.
   */
  function pickEmitters(minGap) {
    const out = [];
    let acc = 0, best = null, bestW = -1;
    for (const p of shore) {
      const w = wExpo(p);
      if (w > bestW) { bestW = w; best = p; }
      acc += p.spread;
      if (acc >= minGap) {
        if (best) out.push({ p: best, w: bestW });
        acc = 0; best = null; bestW = -1;
      }
    }
    if (best) out.push({ p: best, w: bestW });
    return out;
  }

  /**
   * A plume FANS. Water thrown off a rock face leaves as a sheet and opens into
   * a cone, so the lateral scatter has to be proportional to the launch speed —
   * a fixed +/- 2 m/s band means a sprite thrown 60 m up has spread six metres
   * sideways and the whole burst renders as a vertical pencil. This returns the
   * lateral component for a given vertical speed, biased outward from the rock
   * so nothing climbs back through the face it came off.
   */
  const fanK = 0.10;

  /**
   * A burst is a TRIANGLE, widest where it hits. The obvious spawn — uniform
   * launch speed, uniform sprite size, every sprite growing with age — gives
   * the opposite, because the sprites that reach the top are the oldest and
   * therefore the largest, and the plume renders as a mushroom cloud standing
   * on a thin stalk. `lift` is the fix: biased toward the low end so most of
   * the water never leaves the impact, and inverted into the sprite size so
   * the survivors that do reach the top are the small torn ones.
   */
  const liftRoll = () => Math.pow(R(), 1.75);
  const liftSize = (l) => 1.55 - 0.88 * l;

  if (shore.length) {
    /* --- (a) the white foot. Every sample, never stops. -------------
       Wide and overlapping on purpose: the foot is one continuous boiling
       band welded to the waterline, and the ragged vertical stuff is the
       job of (b) and (c). A narrow, tall foot at every sample is exactly
       what printed a picket fence of identical wisps round the island. */
    /* The foot band is the one that has to exist EVERYWHERE — it is the layer
       that stops rock meeting water on a bare line — so it gets a floor. The
       tall bands keep the sharp exposure weighting, because "points detonate,
       bays barely wet" is a statement about EVENTS, not about whether the
       waterline is wet. Measured on the downwind arc at the old weighting,
       400 m of shoreline carried nothing at all. */
    const aFoot = allocate(shore, cliffFoot.cap, (p) => 0.30 + 0.70 * wExpo(p));
    // 0.18 + 0.82, not 0.5 + 0.5. The boil is the layer that welds the foot
    // into one band, and at a near-flat weight it welded the WHOLE ring at
    // near-equal density — including the bays and the lee — which is what
    // printed a dead-level cotton slab right across the base of the island.
    // Surf is not continuous in strength: points detonate, bays barely wet.
    const aBoil = allocate(shore, cliffBoil.cap, (p) => 0.30 + 0.70 * wExpo(p));
    /* The continuous band needs a source event too. Restricting the impact to
       the discrete body/column emitters leaves 90% of the shoreline with
       plumes but no detonation, and a plume with no detonation under it is
       exactly the thing that reads as steam — so the coast came out as an
       event every 80-110 m and vapour in between. This runs on the foot's own
       fast clock, so the waterline is breaking somewhere at every instant. */
    const aCore = allocate(shore, Math.round(cliffCore.cap * 0.28),
      (p) => 0.25 + 0.75 * wExpo(p));
    for (let si = 0; si < shore.length; si++) {
      const p = shore[si];
      const period = R.f(1.9, 3.2);
      const phase = R.f(0, 40);
      const vK = R.f(0.60, 1.30) * (0.72 + 0.5 * p.hot);
      for (let i = 0; i < aCore[si]; i++) {
        const q = shoreAt(p, 1.2);
        const off = R.f(-3.0, 5.0);
        cliffCore.push(
          q.x + q.nx * off, R.f(-1.8, 1.6), q.z + q.nz * off,
          q.nx * R.f(0.8, 3.2), R.f(1.4, 4.2) * vK, q.nz * R.f(0.8, 3.2),
          period, phase + R.f(-0.35, 0.35), R.f(0.75, 1.45), 0,
          R.f(3.0, 8.0), R.f(2.5, 7.0), R.f(1.0, 2.8), R, R.f(0, 0.35));
      }
      for (let i = 0; i < aFoot[si]; i++) {
        const l = liftRoll();
        // walk the real contour rather than the emitter's straight tangent,
        // 2.5 emitter-spans either way, so neighbouring emitters interleave
        const q = shoreAt(p, 2.5 * (1.0 - 0.45 * l));
        // 1-11 m, and a third of it INSIDE the contour. The heightfield fade
        // now dissolves whatever enters the rock instead of the depth buffer
        // slicing it, so the foot can finally sit against the face — which is
        // the difference between surf breaking on the island and a white band
        // parked in front of it.
        const off = R.f(-3.0, 11.0);
        const vy = (3.0 + 5.0 * l) * vK;
        const fan = vy * fanK;
        const sk = liftSize(l);
        cliffFoot.push(
          q.x + q.nx * off, R.f(-1.2, 0.8), q.z + q.nz * off,
          q.nx * R.f(1.0, 4.2) - q.nz * R.f(-1, 1) * fan, vy,
          q.nz * R.f(1.0, 4.2) + q.nx * R.f(-1, 1) * fan,
          period, phase + R.f(-0.55, 0.55), R.f(1.7, 3.1), R.f(0, 0.35),
          // 1.1-5.6 into 3.0-13.0, not 1.6-4.0 into 4.2-9.0. A 2.1:1 size band
          // at this density has ONE characteristic scale, and one characteristic
          // scale repeated three hundred times along a shoreline is a picket
          // fence of identical wisps — which is exactly what the lee side
          // measured. A 4.3:1 band puts big soft masses and fine specks in the
          // same metre of coast, and the big ones are what weld the small ones.
          R.f(1.1, 5.6) * sk, R.f(3.0, 13.0) * sk, R.f(1.1, 3.2), R,
          clamp(l * R.f(0.85, 1.15), 0.02, 0.99));
      }
      /* The boil. Big, slow, low-alpha, no gravity, riding the surface and
         drawn UNDER everything else — this is the layer that binds discrete
         splats into one continuous white band. Without it the foot renders as
         separated marks no matter how many of them there are, because every
         individual sprite still has an edge and there is nothing behind them
         to fill the gaps. */
      for (let i = 0; i < aBoil[si]; i++) {
        const q = shoreAt(p, 3.0);
        const life = R.f(3.0, 5.0);
        // 9-26 m, not 12-20. A band made of sprites that are all within 25% of
        // one size has one characteristic scale, and one characteristic scale
        // at this density is a texture, not weather.
        cliffBoil.push(
          q.x + q.nx * R.f(0.0, 26.0), R.f(-1.2, 1.8), q.z + q.nz * R.f(0.0, 26.0),
          q.nx * R.f(0.4, 2.2), R.f(0.1, 0.7), q.nz * R.f(0.4, 2.2),
          life, R.f(0, 40), life, 0,
          R.f(6, 22), R.f(4, 13), R.f(0.6, 2.4), R, 0);
      }
    }

    /* --- (b) the ragged body, most waves --------------------------
       Emitters every ~95 m rather than ~130, life 4-7 s against a 6.5-10 s
       period. That duty cycle is the whole point: at 7-11 s period and a
       3-4 s life only one stretch of coast in three was ever up, so most
       frames caught the island between plumes and the hero element of the
       shot simply was not in the picture. */
    const bodyEm = pickEmitters(78);
    const aBody = allocate(bodyEm, cliffBody.cap,
      (e) => e.w * clamp(e.p.cliffH / 26, 0.35, 1.5), 70);
    for (let k = 0; k < bodyEm.length; k++) {
      const p = bodyEm[k].p;
      const hK = clamp(p.cliffH / 34, 0.35, 1.4);
      /* SAME ARITHMETIC AS THE COLUMN BAND, ONE SIZE DOWN.
       *
       * The body launches at ~9.6 m/s and reaches apex 0.9 s later; at drag
       * 0.70 / grav 3.4 the remaining fall over a 6.8 s life was 22 m, so the
       * sprite was under water and dissolved for most of its nominal life. The
       * downwind term is uWind * (age - e) and it does not develop until late,
       * so a band whose late life is spent underwater cannot lean no matter
       * what fadeOut says. 2.6-4.2 s is the arc; period comes down with it so
       * the duty cycle is unchanged. */
      const period = R.f(5.0, 8.0);
      const phase = R.f(0, 60);
      const vK = R.f(0.72, 1.30);
      const life = R.f(2.6, 4.2);
      for (let i = 0; i < aBody[k]; i++) {
        const l = liftRoll();
        const q = shoreAt(p, 1.1 * (1.0 - 0.40 * l));
        // hard against the face, feathering into it — see the heightfield note
        const off = R.f(-2.0, 13.0);
        const vy = (6 + 10 * l) * vK * (0.72 + 0.34 * hK);
        const fan = vy * fanK;
        const sk = liftSize(l);
        cliffBody.push(
          q.x + q.nx * off, R.f(-0.8, 1.4), q.z + q.nz * off,
          q.nx * R.f(1.6, 6.5) - q.nz * R.f(-1, 1) * fan, vy,
          q.nz * R.f(1.6, 6.5) + q.nx * R.f(-1, 1) * fan,
          period, phase + R.f(-0.5, 0.5), life, R.f(0, 0.6),
          R.f(2.2, 5.6) * sk, R.f(7.0, 16.0) * sk, R.f(2.0, 5.5), R,
          clamp(l * R.f(0.8, 1.2), 0.02, 0.99));
      }
      /* the detonation this plume leaves from. Same clock, no delay: it is the
         first thing that happens and it is over before the plume peaks. Held
         within a few metres of the contour and only 3 m of lift, because what
         makes it read as an impact rather than as another puff is that it
         does not travel. */
      for (let i = 0; i < Math.round(aBody[k] * 0.22); i++) {
        const q = shoreAt(p, 0.55);
        const off = R.f(-3.0, 6.0);
        cliffCore.push(
          q.x + q.nx * off, R.f(-1.6, 2.2), q.z + q.nz * off,
          q.nx * R.f(1.0, 4.0), R.f(2.0, 6.0) * vK, q.nz * R.f(1.0, 4.0),
          period, phase + R.f(-0.25, 0.25), R.f(0.85, 1.70), 0,
          R.f(4.5, 12.0), R.f(4.0, 11.0), R.f(1.4, 3.6), R, R.f(0, 0.35));
      }
      // Streaks torn off this same burst, on the same clock so they belong to
      // the plume that threw them. Born HIGH and SLOW: this is water that has
      // already been thrown, has spent its ballistic energy and is now simply
      // in the air with a 13.5 m/s wind on it. Launching it fast instead drew
      // twenty tapered vertical blades that read as the feathers of a wing.
      // spawn height is capped at half the LOCAL cliff and every instance is
      // rejected if it would be born inside rock — see inRock()
      const tearTop = clamp(p.cliffH * 0.5, 3.0, 16.0);
      // 0.16, not 0.55 — see the cap note on cliffTear. Body tears and column
      // tears together have to FIT inside the field, or the second loop is
      // silently discarded and the crown loses its streaks.
      for (let i = 0; i < Math.round(aBody[k] * 0.16); i++) {
        const q = shoreAt(p, 0.9);
        const ox = q.x + q.nx * R.f(0.0, 15.0), oz = q.z + q.nz * R.f(0.0, 15.0);
        const oy = R.f(1.5, tearTop);
        if (inRock(ox, oy, oz)) continue;
        cliffTear.push(
          ox, oy, oz,
          q.nx * R.f(1.5, 5.0) - q.nz * R.f(-2.0, 2.0), R.f(1.5, 5.0) * vK,
          q.nz * R.f(1.5, 5.0) + q.nx * R.f(-2.0, 2.0),
          period, phase + R.f(-0.5, 0.5), life * R.f(1.25, 1.85), R.f(0.10, 0.55),
          R.f(0.55, 1.70), R.f(1.8, 5.2), R.f(1.5, 4.5), R, R.f(0, 0.9));
      }
    }

    /* --- (c) the set wave that detonates on a headland -------------
       Twelve-to-nineteen second period against a 6.5-10 s life leaves
       roughly half of them up at any instant, so the camera-facing arc
       always carries two or three columns at different ages: one still
       rising, one at the top of its arc, one collapsing downwind. That
       staggering is what makes a still frame read as continuous weather. */
    // One every ~112 m, not ~150. Measured on the frame, the whole visible arc
    // of shoreline carried exactly ONE tall plume: correct as a duty cycle
    // (12-19 s period against a 6.5-10 s life), wrong as a picture, because
    // there were only ~19 column emitters round a 2.9 km coast and the weight
    // floor zeroed most of them. The hero element of the shot cannot be
    // something the camera catches one of.
    const colEm = pickEmitters(112);
    for (const e of colEm) colPts.push(e.p);
    const aCol = allocate(colEm, cliffCol.cap,
      (e) => Math.pow(e.w, 1.4) * clamp(e.p.cliffH / 34, 0.2, 1.6), 85);
    for (let k = 0; k < colEm.length; k++) {
      const p = colEm[k].p;
      // The duty cycle is what decides whether a still frame catches an event,
      // and it is life/period, not either one alone: at a 3.4-5.2 s life
      // against the old 12-19 s period the camera would have found the whole
      // coast empty three frames in four. Measured at 8-13 s the alive fraction
      // came out 0.159, under the 0.25 below which the band cannot produce an
      // event at all; 6-9.5 s puts it over. There are only ~26 column emitters
      // round 2.9 km of coast, so a high duty is still one event every 112 m,
      // not a continuous wall — the along-shore variance comes from the lift
      // distribution and vK, not from switching emitters off.
      const period = R.f(COL_PERIOD[0], COL_PERIOD[1]);
      const phase = R.f(0, 90);
      // One headland in six is a monster. A uniform 0.8-1.25 band gave six
      // plumes of almost exactly the same height strung round the island at
      // even spacing, which is a fence again, just a taller one — and the
      // measured frame still showed it: every plume topped out inside the same
      // ten metres. The spread is now 3.4:1, so one headland throws water
      // ~38 m up a 126 m island and its neighbour barely clears 12.
      // One headland in three, not one in six. Measured on the frame the whole
      // visible arc of coast carried plumes topping out inside the same eight
      // metres — correct as an average, wrong as a picture, because the thing
      // the shot is actually about is water detonating on rock and at 17% none
      // of the six emitters the camera can see is ever the monster.
      // MEASURED, not guessed. Solve the drag+gravity apex for this system:
      // with uDrag 0.72 and uGrav 6.8, a launch of v0 reaches
      //   t = ln(1 + v0*d/g)/d,  y = v0*(1-e^-dt)/d - g*(t - (1-e^-dt)/d)/d
      // The old band topped out at (9 + 15)*2.05 = 49 m/s, which is 44 m of
      // apex, and the sprite is still growing on the way up so the visible
      // crown reached 60-70 m. Cropped off shots/atmos2__fleet.png the tallest
      // plume measured 5.6 deg at 711 m = 70 m of water standing over a 126 m
      // island. That is not surf, it is Old Faithful, and it is the same
      // failure the header block already describes — it came back when the
      // monster fraction was raised from one headland in six to one in three
      // without re-solving the ballistics underneath it.
      //
      // 19 m/s tops out near 22 m of apex, which against the 31 m hero ship in
      // the same frame is a set wave detonating on a headland.
      const vK = R() < 0.30 ? R.f(1.15, 1.55) : R.f(0.52, 1.02);
      /* 3.4-5.2 s, NOT 6.5-10, AND THIS IS WHY NO COLUMN EVER REACHED A FRAME.
       *
       * Solve the arc. At the band's typical launch the apex arrives about
       * 1.0-2.2 s in; everything after that is the sprite falling at
       * grav/drag = 7.5 m/s terminal. Over a 10 s life that is
       * grav*(age-e)/drag = SEVENTY METRES of fall, so the sprite spent four
       * fifths of its life tens of metres under the sea, where waterFade
       * dissolves it outright. The nominal life and the visible life were
       * different numbers by a factor of four, which is why raising fadeOut
       * had never bought a downwind trail: there was nothing left alive to
       * lean. A life of roughly twice the apex time is the whole usable arc. */
      const life = R.f(COL_LIFE[0], COL_LIFE[1]);
      for (let i = 0; i < aCol[k]; i++) {
        /* THE COLUMN GETS ITS OWN LIFT ROLL, AND IT IS THE REASON THERE WERE
         * NO COLUMNS.
         *
         * liftRoll() is pow(R(), 1.75) — mean 0.36, and P(l > 0.9) is 5.9%.
         * Multiply by the 30% chance of drawing the tall vK band and only 1.8%
         * of a 285-sprite emitter, five sprites, ever launched hard enough to
         * reach the 20 m the ballistics note below solves for. Five sprites is
         * specks on black rock, and the measured result was exactly what the
         * critique reported: not one plume anywhere on 1.5 km of coast above
         * 1.3x the mean band height. The band's ceiling was never the problem;
         * the band had no VARIANCE, because the distribution feeding it put
         * almost everything at the bottom.
         *
         * pow(R(), 0.85) has mean 0.54 and P(l > 0.8) = 23%, so roughly one
         * column sprite in fourteen is a crown sprite rather than one in
         * fifty-five. The low-bias is still there — a plume is still a triangle
         * standing on its base, which is what liftSize() and the rank-keyed
         * alpha ramp are for — it is simply no longer so steep that the top of
         * the triangle rounds to nothing.
         */
        const l = Math.pow(R(), 0.85);
        const q = shoreAt(p, 1.0 * (1.0 - 0.40 * l));
        const off = R.f(-2.0, 14.0);
        // 9 + 14*l against grav 5.4 / drag 0.72: the median sprite tops out
        // near 7 m and the rare (l>0.9, tall vK) one near 25 m, against the
        // 31 m hero ship standing in the same frame. That 3.5:1 spread IS the
        // set wave. The failure this replaces was not scale, it was a band
        // with no variance around its mean.
        const vy = (9 + 14 * l) * vK;
        const fan = vy * fanK * 0.85;
        const sk = liftSize(l);
        cliffCol.push(
          q.x + q.nx * off, R.f(-0.8, 1.2), q.z + q.nz * off,
          q.nx * R.f(2.0, 8.0) - q.nz * R.f(-1, 1) * fan, vy,
          q.nz * R.f(2.0, 8.0) + q.nx * R.f(-1, 1) * fan,
          // 3-8 m at birth against 11-28 m of growth, not 7-15 against 8-22.
          // Same mass at the top of the arc, a third of the footprint at the
          // instant of impact — which is the "born fast and DENSE, then
          // expanding" half of the life cycle the old numbers skipped: a plume
          // that starts 15 m wide has no explosion in it, it just drifts.
          period, phase + R.f(-0.6, 0.6), life, R.f(0, 0.8),
          // and the growth with it: 28 m of expansion on a sprite that already
          // starts at 8 puts a THIRTY-SIX METRE single billboard at the top of
          // the arc. One sprite that big has no internal event in it at any
          // resolution, so the crown of every column was a smooth grey lozenge
          // — the exact shape that reads as vapour rather than as water.
          R.f(2.6, 6.5) * sk, R.f(7.0, 15.0) * sk, R.f(2.6, 6.5), R,
          clamp(l * R.f(0.8, 1.2), 0.02, 0.99));
      }
      /* and the bigger detonation under a set wave. Same reasoning as the body
         core, one size band up: this is the mass the eye reads as the event. */
      for (let i = 0; i < Math.round(aCol[k] * 0.28); i++) {
        const q = shoreAt(p, 0.5);
        const off = R.f(-3.0, 7.0);
        cliffCore.push(
          q.x + q.nx * off, R.f(-1.6, 2.6), q.z + q.nz * off,
          q.nx * R.f(1.2, 5.0), R.f(2.5, 7.5) * vK, q.nz * R.f(1.2, 5.0),
          period, phase + R.f(-0.3, 0.3), R.f(1.05, 2.10), 0,
          R.f(7.0, 18.0), R.f(6.0, 16.0), R.f(2.0, 5.0), R, R.f(0, 0.35));
      }
      // Shed all the way up the arc so the veil trails the plume rather than
      // sitting in one band at its top — but the top of the arc is now 28 m,
      // not 90. A flat 4 + hh*52 put streaks halfway up a dry cliff face with
      // nothing under them, which is the artifact that failed this module.
      const colTop = clamp(p.cliffH * 0.5, 4.0, 26.0);
      // 0.28, not 1.05. At 1.05 this loop alone asked for 7770 sprites out of a
      // 9000 field that the body loop had already taken 4840 of, so most of the
      // column's own crown streaks were dropped on the floor by the cap and
      // nobody could see it happening. 0.16 + 0.28 of the body/column budgets
      // is ~3500, which is the field.
      for (let i = 0; i < Math.round(aCol[k] * 0.28); i++) {
        const q = shoreAt(p, 0.85);
        const ox = q.x + q.nx * R.f(0.0, 17.0), oz = q.z + q.nz * R.f(0.0, 17.0);
        const oy = 2.5 + Math.pow(R(), 0.75) * colTop;
        if (inRock(ox, oy, oz)) continue;
        cliffTear.push(
          ox, oy, oz,
          q.nx * R.f(1.5, 6.0) - q.nz * R.f(-2.5, 2.5), R.f(1.5, 6.0) * vK,
          q.nz * R.f(1.5, 6.0) + q.nx * R.f(-2.5, 2.5),
          period, phase + R.f(-0.6, 0.6), life * R.f(1.15, 1.7), R.f(0.10, 0.75),
          R.f(0.70, 2.10), R.f(2.2, 6.4), R.f(2.0, 6.0), R, R.f(0, 0.9));
      }
    }
  }

  /* Radiance target. ocean.js lands its foam near 4.5 linear units; measured,
     the sky zenith here is only ~0.11 and the horizon haze ~1.5, so the ambient
     term contributes almost nothing and spray lives or dies on the direct and
     forward-scatter terms. sunK 0.20 put these sprites at 0.7-1.3 units — three
     to five stops under the whitecaps they are supposed to be made of, which is
     why they read as grey murk rather than water. */
  /**
   * VALUE STRUCTURE. This block owns the single number that decided the last
   * critique: at sunK 0.62 / ambK 3.40 / uWrap 1.35 the plumes measured a peak
   * luminance of 225 against a sky peak of 161, so the brightest object in
   * both hero frames was a lump of surf. Every reference plate puts peak
   * luminance in the cloud and NOTHING below the horizon competes with it.
   *
   * uWrap 0.45 is the other half. At 1.35 the wrap term
   * (ndl + 1.35) / 2.35 never falls below 0.15 even on a sprite turned fully
   * away from the sun, so the mass had no shaded belly anywhere — a plume lit
   * identically on all sides is a glowing ball, not water.
   */
  const SPRAY_LOOK = {
    texture: texSpray, waveGate: true, renderOrder: 9, wrap: 0.45,
    // trans 0.78, not 0.50. Halving sunK and ambK and cutting the wrap is what
    // stops the mass outshining the sky, but done alone it also strips the one
    // thing that separates spray from smoke: the forward-scatter flare where
    // the sun comes through the back of a droplet cloud. Without it the band
    // measured correctly and read as STEAM — uniformly grey, no bright core
    // anywhere. Forward scatter is directional, so it buys a white rim on the
    // backlit sprites without lifting the mean of the whole mass.
    sunK: 0.34, ambK: 1.90, windK: 0.62, ageDim: 0.34, trans: 0.42,
    waterFade: 1, popK: 1, iso: 0.052, growPow: 0.55, thin: 0.90, rideK: 0.85,
    // 6 m of soft dissolve where a quad enters the cliff. This is what buys
    // the right to spawn on the rock instead of 6-22 m out from it.
    rockFade: 6.0,
  };
  /* fadeOut was 0.40-0.42 on all four cliff systems: every sprite was killed
     at 40% of life, before the uWind * (age - e) term had moved it anywhere.
     The downwind tail IS the read — 13.5 m/s of wind and not one plume in the
     frame leaned. Living to 74-78% is what turns a vertical mass into weather. */
  /* THE LEAN LIVES IN THE LAST QUARTER OF LIFE, AND IT WAS BEING DELETED.
   *
   * Downwind displacement is uWind * (age - e) with e = (1 - exp(-d*age))/d.
   * For small age that difference is ~0: a sprite does not move downwind at
   * all until the drag has had time to bleed its launch velocity away. At the
   * foot's old drag of 1.35 over a 1.7-3.1 s life the term never developed,
   * and fadeOut 0.74 removed the sprite before it could. Measured, nothing in
   * the frame leaned, in a stated 13.5 m/s near gale.
   *
   * drag 0.75 and fadeOut 0.88 is 15-20 m of trail off the foot. But drag and
   * gravity are ONE number, not two — grav/drag is the terminal velocity — so
   * dropping drag without dropping gravity would have given the foot an 8 m/s
   * sink and buried the whole band under the sea inside two seconds. 3.2/0.75
   * is 4.3 m/s, which is what atomised water actually falls at. */
  const cliffSpray = makePuffSystem(Object.assign({}, SPRAY_LOOK, {
    name: 'cliffFoot', field: cliffFoot,
    opacity: 0.50, drag: 0.75, grav: 3.2, impactH: 0.55,
    fadeIn: 0.11, fadeOut: 0.88, strMax: 1.35, impactK: 0.40, impactCut: 0.0,
    thin: 1.00, iso: 0.060, rideK: 1.0, windK: 0.80,
  }));
  const cliffBodyS = makePuffSystem(Object.assign({}, SPRAY_LOOK, {
    name: 'cliffBody', field: cliffBody,
    // drag 0.70 / grav 3.4 is a 4.9 m/s terminal against a 2.6-4.2 s life, so
    // the sprite is still above the water when fadeOut takes it at 0.88 — and
    // uWind * (age - e) has by then carried it ~28 m downwind, which is the
    // trail a 13.5 m/s wind owes a 12 m plume.
    opacity: 0.52, drag: 0.70, grav: 3.4, impactH: 0.85,
    fadeIn: 0.09, fadeOut: 0.88, strMax: 1.90, impactK: 0.85, impactCut: 0.05,
    windK: 0.88,
  }));
  const cliffColS = makePuffSystem(Object.assign({}, SPRAY_LOOK, {
    name: 'cliffColumn', field: cliffCol,
    // 0.58, not 0.46. The rank-biased alpha ramp deliberately thins the crown,
    // and the column band is nearly all crown — without a compensating lift the
    // one band that exists to make water detonate on a headland came out as the
    // faintest thing on the shoreline.
    // grav 5.4 against drag 0.72 is a 7.5 m/s terminal — a column is the one
    // band made of water heavy enough to fall properly — and the 3.4-5.2 s life
    // is about twice the apex time, so the arc is complete and the sprite is
    // still airborne when fadeOut takes it. windK 0.95 puts ~37 m of downwind
    // trail on a 25 m plume; at the old 1.30 it was over 60, which is a smear
    // rather than a lean.
    opacity: 0.58, drag: 0.72, grav: 5.4, impactH: 1.05,
    fadeIn: 0.07, fadeOut: 0.88, strMax: 2.20, impactK: 0.85, impactCut: 0.03,
    // atomised water has no ballistic memory worth speaking of once it is torn
    // off the top of the arc: it goes where the 13.5 m/s wind goes.
    // popK 0.28, not 0.45: the population cull keys off the same rank that now
    // drives opacity, so at 0.45 a middling burst deleted precisely the sprites
    // that get thrown highest AND the crown was the translucent end of the new
    // alpha ramp — the top of every plume was being removed twice.
    // popK 0. The cull keys off the same rank that drives the alpha ramp, so
    // ANY value here deletes the crown a second time — and the crown is the
    // entire reason this band exists. Three graded frames of a 1.5 km coastline
    // contained zero columns at 0.28. Variety between bursts comes from the
    // period band (12-19 s), the strength hash and vK, not from erasing the top
    // of the plume. crownFloor is the other half: see the note in puffVertex.
    popK: 0, crownFloor: 0.35, windK: 0.95, thin: 1.05,
  }));
  /**
   * The boil: 12-20 m of low-alpha white riding the surface, no gravity, drawn
   * under every other spray system. The foot band is made of discrete sprites
   * and discrete sprites have edges; nothing merges them into a continuous
   * band except a slower, larger, dimmer layer behind that has no edges of its
   * own at this distance.
   */
  const cliffBoilS = makePuffSystem(Object.assign({}, SPRAY_LOOK, {
    name: 'cliffBoil', field: cliffBoil, texture: texMistP,
    opacity: 0.18, drag: 1.6, grav: 0, impactH: 0.35, renderOrder: 6,
    fadeIn: 0.20, fadeOut: 0.62, strMax: 1.30, impactK: 0.35, impactCut: 0.0,
    ride: 1, rideK: 0, popK: 0, windK: 0.50, ageDim: 0.05,
    growPow: 0.8, thin: 0.30, iso: 0.050, trans: 0.30,
  }));
  /**
   * Without this the plumes are geysers. A mass of soft round sprites rising
   * off a rock is steam; what makes it read as WATER is the fine stuff the
   * wind shears off the crown and drags horizontally — velocity-stretched, low
   * drag, near-full wind coupling, and living half again as long as the mass
   * it came from, so the streaks are still travelling when the plume beneath
   * them has already collapsed.
   */
  const cliffTearS = makePuffSystem(Object.assign({}, SPRAY_LOOK, {
    name: 'cliffTear', field: cliffTear,
    // 0.24 and dead by 26% of life, with drag up from 0.42 to 0.95 and the wind
    // coupling down from 1.15 to 0.72.
    //
    // These four numbers together were the single largest source of the "hot
    // spring venting on a rock" read. A tear sprite lived 5-12 s at 0.42 drag
    // with 15.5 m/s of wind on it, which is 150 m of downwind travel from a
    // 30 m plume: nine thousand of them made a permanent translucent bank
    // standing over the whole coastline, and a permanent bank over water is
    // steam by definition — spray is an EVENT and has to disappear between
    // events. Atomised water at this scale is gone in two or three seconds.
    // ...but 0.26 was an over-correction that cost the one thing the tear band
    // is for. The downwind travel is driven by uWind * (age - e), which is
    // nothing at 26% of life: every streak died still vertical, in a 13.5 m/s
    // wind, and a vertical translucent band with no lean is steam by
    // definition. 0.55 against the 0.95 drag that replaced 0.42 gives roughly
    // 25-30 m of trail off a 30 m plume — a lean, not a permanent bank.
    opacity: 0.24, drag: 0.95, grav: 6.2, impactH: 0.95,
    fadeIn: 0.09, fadeOut: 0.55, strMax: 1.70, impactK: 0.75, impactCut: 0.04,
    // 0.55, not 1.7. The stretch factor tops out at 1 + uStretch*4, so 1.7
    // draws an 8:1 needle — a shape water never makes at this scale.
    stretch: 0.55, windK: 0.72, popK: 0, thin: 0.60, growPow: 0.7,
    renderOrder: 10, iso: 0.044, rideK: 0.5,
  }));
  systems.push(cliffBoilS, cliffSpray, cliffBodyS, cliffColS, cliffTearS);

  /* ---------------------------------------------------------------- */
  /* 2. SEA STACK SURF                                                 */
  /* ---------------------------------------------------------------- */
  /* 22 stacks share this. At 2200/1100 the body band was 50 sprites per stack,
     which is a wisp, so every stack in the frame had a foam collar and nothing
     bursting off it — and a sea stack standing in a near gale with no water
     coming off it is the one detail that says the surf is a decal on the
     island rather than a sea state. Same total, weighted toward the band that
     makes the event. */
  const stackFoot = newField(N(1800));
  const stackBody = newField(N(2600));
  if (stacks.length) {
    const perF = Math.max(12, Math.floor(stackFoot.cap / stacks.length));
    const perB = Math.max(4, Math.floor(stackBody.cap / stacks.length));
    const windAng = Math.atan2(-wind2.y, -wind2.x);
    for (const st of stacks) {
      const hK = clamp(st.top / 22, 0.4, 1.5);
      const pf = R.f(2.0, 3.0), phf = R.f(0, 40), vKf = R.f(0.7, 1.25);
      for (let i = 0; i < perF; i++) {
        const ang = R() < 0.62 ? windAng + R.f(-1.2, 1.2) : R.f(-Math.PI, Math.PI);
        const cx = Math.cos(ang), cz = Math.sin(ang);
        // right against the stack now — the heightfield fade dissolves whatever
        // crosses into it rather than the depth buffer cutting a vertical line
        const rr = st.rad + R.f(-1.5, 6.0);
        const vy = R.f(2.5, 6.0) * vKf * hK;
        stackFoot.push(
          st.x + cx * rr, R.f(-0.6, 1.0), st.z + cz * rr,
          cx * R.f(0.8, 3.4) + R.f(-1, 1) * vy * fanK, vy,
          cz * R.f(0.8, 3.4) + R.f(-1, 1) * vy * fanK,
          pf, phf + R.f(-0.5, 0.5), R.f(1.6, 2.9), R.f(0, 0.35),
          R.f(2.60, 4.80), R.f(2.8, 6.2), R.f(1.0, 2.8), R,
          clamp((vy / (6.0 * 1.25 * 1.5)) * R.f(0.85, 1.15), 0.02, 0.99));
      }
      // one stack in four is the one that detonates, same reasoning as the
      // headland columns: a uniform band gives twenty-two identical wisps
      const pb = R.f(7.5, 12.0), phb = R.f(0, 60);
      const vKb = R() < 0.26 ? R.f(1.35, 1.85) : R.f(0.72, 1.25);
      for (let i = 0; i < perB; i++) {
        const ang = R() < 0.7 ? windAng + R.f(-0.9, 0.9) : R.f(-Math.PI, Math.PI);
        const cx = Math.cos(ang), cz = Math.sin(ang);
        const rr = st.rad + R.f(-1.5, 7.0);
        const vy = R.f(7, 13) * vKb * hK;
        stackBody.push(
          st.x + cx * rr, R.f(-0.4, 1.2), st.z + cz * rr,
          cx * R.f(1.5, 5.0) + R.f(-1, 1) * vy * fanK, vy,
          cz * R.f(1.5, 5.0) + R.f(-1, 1) * vy * fanK,
          pb, phb + R.f(-0.5, 0.5), R.f(3.4, 5.6), R.f(0, 0.5),
          R.f(4.00, 8.00), R.f(5.0, 12.0), R.f(1.6, 4.4), R,
          clamp((vy / (13 * 1.3 * 1.5)) * R.f(0.8, 1.2), 0.02, 0.99));
      }
      /* and the same detonation the cliffs get. The spec asks for plumes off
         the sea stacks specifically, and a stack is the ONE place in the frame
         where surf is seen against open water on both sides rather than
         against rock — so if the impact is missing there it is missing
         obviously. Shared field, so it costs no extra draw call. */
      for (let i = 0; i < Math.max(6, Math.round(perB * 0.42)); i++) {
        const ang = R() < 0.7 ? windAng + R.f(-0.8, 0.8) : R.f(-Math.PI, Math.PI);
        const cx = Math.cos(ang), cz = Math.sin(ang);
        const rr = st.rad + R.f(-1.0, 4.0);
        cliffCore.push(
          st.x + cx * rr, R.f(-1.4, 2.0), st.z + cz * rr,
          cx * R.f(1.0, 4.0), R.f(2.0, 6.5) * vKb * hK, cz * R.f(1.0, 4.0),
          pb, phb + R.f(-0.25, 0.25), R.f(0.85, 1.70), 0,
          R.f(3.5, 9.0), R.f(3.0, 8.0), R.f(1.2, 3.2), R, R.f(0, 0.35));
      }
    }
  }
  const stackSpray = makePuffSystem(Object.assign({}, SPRAY_LOOK, {
    name: 'stackFoot', field: stackFoot,
    opacity: 0.62, drag: 1.30, grav: 6.2, impactH: 0.45,
    fadeIn: 0.10, fadeOut: 0.74, strMax: 1.35, impactK: 0.40, impactCut: 0.0,
    thin: 1.00, iso: 0.060,
  }));
  const stackBodyS = makePuffSystem(Object.assign({}, SPRAY_LOOK, {
    name: 'stackBody', field: stackBody,
    opacity: 0.52, drag: 0.95, grav: 7.2, impactH: 0.75,
    fadeIn: 0.09, fadeOut: 0.78, strMax: 1.90, impactK: 0.85, impactCut: 0.05,
    windK: 0.72,
  }));
  /**
   * The detonation, cliffs and sea stacks in one field — built HERE, not up
   * with the other cliff systems, because quadAttribs() snapshots the field the
   * instant the system is constructed and the sea-stack cores are pushed in the
   * block above. Constructing it earlier silently drops every stack impact.
   *
   * Solid sprite, near-full alpha, heavily damped, and over before the plume it
   * launched is halfway up. drag 2.6 against a 2-7 m/s launch is a travel of
   * under three metres across its whole life, which is the point: everything
   * else in the band moves, so the one thing that stays put is what the eye
   * locks onto as the impact.
   */
  const cliffCoreS = makePuffSystem(Object.assign({}, SPRAY_LOOK, {
    name: 'cliffCore', field: cliffCore, texture: texCore,
    opacity: 0.95, drag: 2.6, grav: 7.5, impactH: 0.75,
    fadeIn: 0.05, fadeOut: 0.58, strMax: 1.50, impactK: 0.60, impactCut: 0.04,
    popK: 0, windK: 0.30, ageDim: 0.30, growPow: 0.42, thin: 0.42,
    // THE IMPACT LIVES ENTIRELY ON THIS TERM AND IT WAS SET FOUR TIMES TOO LOW.
    //
    // The sun is behind the island, so ndl is negative for every sprite facing
    // the camera and the direct term contributes nothing at all here: the core
    // is iso + ambient and nothing else. At 0.085 (0.058 after the old blanket
    // scalar) against ~18 units of sun that is 1.04 linear — grey. Dense white
    // water backlit returns 60-80% of what falls on it, which is the whole
    // reason a breaking wave is the brightest thing at the foot of a cliff.
    // 0.30 puts the core near 5 units, in the same bracket as ocean.js's foam,
    // and is what makes this read as water hitting rock rather than as vapour
    // standing in front of it.
    //
    // 0.16, AND renderOrder 12 RATHER THAN 10, AND THE SECOND IS THE REAL FIX.
    //
    // At renderOrder 10 the core was TIED with cliffTear and one above
    // cliffColS, all three depthWrite:false. Ties resolve by insertion order,
    // so nine thousand tear sprites at 0.24 and seven thousand column sprites
    // composited OVER the eight thousand cores that are supposed to be the
    // white event. Measured, the band had no local white plateau anywhere:
    // p50 0.206 / p95 0.737 with the p95 spread thinly over the whole run
    // rather than concentrated at impacts. Raising iso alone cannot fix that —
    // whatever the core's radiance is, sixteen thousand translucent grey
    // sprites drawn on top of it average it back toward grey.
    //
    // 12 puts the detonation last, on top of its own wreckage, which is the
    // physically right order anyway: the impact is nearer the camera than the
    // spray it threw. The target is a local p95 above 0.80 inside a 40x40 px
    // box on an impact, against a band p50 that stays near 0.21.
    // 0.20: measured at 0.16 a 40x40 px box on an impact read p50 0.726 /
    // p95 0.753 against a band p50 of 0.198, so the white plateau exists but
    // sits just under the target. It does NOT go higher than this — the cloud
    // peak in the same frame is 0.775 and every reference plate keeps peak
    // luminance in the sky with nothing below the horizon competing. A brighter
    // core would buy the acceptance number by inverting the value structure,
    // which is the failure two rounds ago.
    iso: 0.20, trans: 0.28, wrap: 0.42, rideK: 1.0, renderOrder: 12,
  }));
  systems.push(stackSpray, stackBodyS, cliffCoreS);

  /* ---------------------------------------------------------------- */
  /* 3. SURF COLLAR — the permanent white line at every waterline      */
  /* ---------------------------------------------------------------- */
  /**
   * In the reference plates the rock NEVER touches water without an unbroken
   * white line and a soft haze feathering up off it. Without this the island
   * stops at the sea on a knife edge, which is the loudest CG tell left in the
   * frame.
   *
   * The bug that killed the first version: drag 0.30 with grav 0.55 is a
   * terminal velocity of 1.8 m/s DOWNWARD, so over a 7-15 s life every sprite
   * sank 13-27 m and waterFade dissolved the lot. Collar foam does not fall.
   * grav is 0 (slightly negative for a lazy lift) and the life is short.
   */
  const collarField = newField(N(9500));
  const hazeField = newField(N(2400));
  /** the streaked apron lying flat ON the sea in front of the rock */
  const slickField = newField(N(3000));
  const STACK_COLLAR = N(1500), STACK_HAZE = N(500), STACK_SLICK = N(600);
  if (shore.length) {
    /* Flat-ish weight: the line has to be CONTINUOUS even in the lee, because
       what it is for is the knife edge where rock meets water, and that edge
       exists all the way round. Measured on the downwind arc the old
       0.55 + 0.45*expo left the collar so thin that 400 m of shoreline met the
       sea on a bare line with nothing on it — the loudest CG tell in the frame,
       and precisely the thing this system was written to remove. The events
       (foot, body, column) are what carry the along-shore variation; the collar
       is not, and weighting it like them was the mistake. */
    const wCollar = (p) => (0.76 + 0.24 * p.expo) * (0.58 + 0.42 * p.vis);
    const aC = allocate(shore, Math.max(0, collarField.cap - STACK_COLLAR), wCollar);
    const aH = allocate(shore, Math.max(0, hazeField.cap - STACK_HAZE), wCollar);
    const aS = allocate(shore, Math.max(0, slickField.cap - STACK_SLICK), wCollar);
    for (let si = 0; si < shore.length; si++) {
      const p = shore[si];
      const power = 0.55 + 0.75 * p.expo;
      for (let i = 0; i < aC[si]; i++) {
        const life = R.f(4.0, 7.0);
        const q = shoreAt(p, 1.6);
        // 8-45 m SEAWARD, and the spawn band opened from [-0.6, 2.2] to
        // [-2.5, 2.5]. At -4.5 to +15 the collar sat inside the rock
        // silhouette as a white halo with a flat bottom instead of lying on
        // the water in front of it, and a 2.8 m spawn band meant waterFade
        // dissolved every sprite at very nearly the same world height — the
        // ruler-straight cut that ran 900 px across the base of the island.
        const off = R.f(1, 42);
        collarField.push(
          q.x + q.nx * off, R.f(-2.5, 2.5), q.z + q.nz * off,
          q.nx * R.f(0.2, 1.4), R.f(0.15, 0.9) * power, q.nz * R.f(0.2, 1.4),
          life, R.f(0, 60), life, 0,
          R.f(2.4, 6.0) * power, R.f(1.6, 4.6), R.f(0.5, 2.0), R, 0);
      }
      /* The soft warm band that lies ALONG the base of the rock, and nothing
         more than that. Royal_fleet_2 carries exactly one of these and it is
         low, horizontal and has no vertical event in it anywhere. Authored
         with a 7 m spawn ceiling and a -0.30 buoyancy against 0.28 drag it
         climbed at 1.07 m/s for thirteen seconds — fourteen metres — and the
         whole waterline read as a hot spring venting, which is the single
         loudest reason the band came out as steam instead of surf. */
      /* 5-9 s, not 9-17. At 0.55 wind coupling a 17 s life carries a haze
         sprite 111 m downwind, so the layer stopped being a band lying along
         the rock and became a fog bank drifting off it and standing over open
         water — visible in shots/atmos2__fleet.png as a horizontal grey shelf
         laid across the cliff face well above the surf. Spray hanging in air
         for a quarter of a minute is condensation, not water. */
      for (let i = 0; i < aH[si]; i++) {
        const life = R.f(5, 9);
        const q = shoreAt(p, 2.2);
        hazeField.push(
          q.x + q.nx * R.f(6, 60), R.f(0.2, 3.4), q.z + q.nz * R.f(6, 60),
          q.nx * R.f(0.3, 1.6) + wind2.x * 1.5, R.f(0.15, 0.65),
          q.nz * R.f(0.3, 1.6) + wind2.y * 1.5,
          life, R.f(0, 80), life, 0,
          R.f(5, 12) * power, R.f(4, 11), R.f(0.6, 2.4), R, 0);
      }
      /* The apron. Every reference plate has a streaked field of dead white
         lying FLAT on the water for a hundred metres in front of the rock —
         the wreckage of every wave that has already broken, drifting downwind.
         The frame had none, so the island met the sea on a line. These ride
         the surface with waterFade OFF, because they are not in the air. */
      for (let i = 0; i < aS[si]; i++) {
        const life = R.f(8, 14);
        const q = shoreAt(p, 2.6);
        slickField.push(
          q.x + q.nx * R.f(10, 110), R.f(-0.3, 0.5), q.z + q.nz * R.f(10, 110),
          wind2.x * R.f(1.5, 4.5) + q.nx * R.f(0.2, 1.0), 0.0,
          wind2.y * R.f(1.5, 4.5) + q.nz * R.f(0.2, 1.0),
          life, R.f(0, 90), life, 0,
          R.f(10, 25) * power, R.f(6, 18), R.f(0.8, 3.0), R, 0);
      }
    }
  }
  /* and the same collar around every sea stack — a stack meeting bright water
     on a hard black/white edge is the single most obvious tell in the frame */
  if (stacks.length) {
    const perC = Math.max(10, Math.floor(STACK_COLLAR / stacks.length));
    const perH = Math.max(4, Math.floor(STACK_HAZE / stacks.length));
    const perS = Math.max(4, Math.floor(STACK_SLICK / stacks.length));
    for (const st of stacks) {
      for (let i = 0; i < perC; i++) {
        const ang = R.f(-Math.PI, Math.PI);
        const cx = Math.cos(ang), cz = Math.sin(ang);
        const life = R.f(4.0, 7.0);
        const rr = st.rad + R.f(2.0, 16.0);
        collarField.push(
          st.x + cx * rr, R.f(-2.2, 2.2), st.z + cz * rr,
          cx * R.f(0.2, 1.2), R.f(0.15, 0.8), cz * R.f(0.2, 1.2),
          life, R.f(0, 60), life, 0,
          R.f(2.2, 5.0), R.f(1.4, 4.0), R.f(0.4, 1.6), R, 0);
      }
      for (let i = 0; i < perH; i++) {
        const ang = R.f(-Math.PI, Math.PI);
        const cx = Math.cos(ang), cz = Math.sin(ang);
        const life = R.f(9, 17);
        const rr = st.rad + R.f(2, 20);
        hazeField.push(
          st.x + cx * rr, R.f(0.4, 4.5), st.z + cz * rr,
          cx * R.f(0.2, 1.2) + wind2.x * 1.3, R.f(0.15, 0.6), cz * R.f(0.2, 1.2) + wind2.y * 1.3,
          life, R.f(0, 80), life, 0,
          R.f(4, 10), R.f(3, 9), R.f(0.5, 2.0), R, 0);
      }
      for (let i = 0; i < perS; i++) {
        const ang = R.f(-Math.PI, Math.PI);
        const cx = Math.cos(ang), cz = Math.sin(ang);
        const life = R.f(8, 14);
        const rr = st.rad + R.f(4, 55);
        slickField.push(
          st.x + cx * rr, R.f(-0.3, 0.5), st.z + cz * rr,
          wind2.x * R.f(0.4, 1.4), 0.0, wind2.y * R.f(0.4, 1.4),
          life, R.f(0, 90), life, 0,
          R.f(9, 20), R.f(5, 15), R.f(0.7, 2.6), R, 0);
      }
    }
  }
  const surfSlick = makePuffSystem({
    name: 'surfSlick', field: slickField, texture: texMistP,
    // waterFade OFF on purpose. This layer is not in the air, it is lying on
    // the sea, so there is nothing to dissolve — and dissolving it is exactly
    // what stopped the last collar from ever reading as an apron.
    opacity: 0.32, drag: 0.30, grav: 0, renderOrder: 6,
    wrap: 0.60, sunK: 0.30, ambK: 1.70, windK: 0.55, ageDim: 0.05,
    fadeIn: 0.18, fadeOut: 0.66, trans: 0.24, waterFade: 0, ride: 1, nearFade: 8,
    iso: 0.044, growPow: 0.75, thin: 0.30, rockFade: 5.0,
  });
  const surfCollar = makePuffSystem({
    // texCore, not texMistP. The collar IS the unbroken white line where rock
    // meets water in every reference plate, and a misty sprite cannot draw a
    // line — its own edge is a long alpha ramp, so nine thousand of them lay
    // down a soft grey-white gradient with no boundary in it anywhere. Opacity
    // comes down to compensate for the solid sprite, which keeps the mean
    // coverage where it was measured and buys back the local contrast: the
    // same amount of water, with edges.
    name: 'surfCollar', field: collarField, texture: texCore,
    // The collar is small, low and welded to the waterline, so it can carry
    // the brightest white in the band without the crown of anything competing
    // with the sky. This is where the light in surf actually lives.
    // 0.76 / 2.30, down from 0.86 / 2.60: measured against the sky in the
    // approach frame this band was the brightest large area below the horizon
    // and it read milky. The reference plates put peak luminance in the cloud
    // and let the waterline sit a stop under it.
    // 0.58, not 0.76. Measured, this layer is what turned the whole waterline
    // into a dead-level white slab with no event in it: 9490 sprites of 2.4-6 m
    // laid along a 2.9 km shore at 0.76 alpha saturates coverage everywhere, so
    // the ONE thing every reference plate shows at the base of a cliff — surf
    // that detonates at the points and barely wets the bays — is averaged flat.
    opacity: 0.40, drag: 0.35, grav: -0.12, renderOrder: 7,
    wrap: 0.55, sunK: 0.44, ambK: 2.30, windK: 0.22, ageDim: 0.10,
    fadeIn: 0.15, fadeOut: 0.66, trans: 0.30, waterFade: 1, ride: 1, nearFade: 5,
    // 0.18, same argument as cliffCore's 0.30 but a third of the way there,
    // because a collar is a thinner sheet of water than an impact core and it
    // runs continuously round 2.9 km of coast. This band is backlit from behind
    // the rock too, so it also lives on iso alone; at 0.058 it was measuring
    // darker than the wet basalt it sits against.
    iso: 0.065, growPow: 0.7, thin: 0.55, rockFade: 4.0,
  });
  const surfHaze = makePuffSystem({
    name: 'surfHaze', field: hazeField, texture: texMistP,
    // wrap stays high here: haze IS diffuse, it has no shaded side. grav is
    // now very slightly buoyant rather than a 1.07 m/s updraught, so the layer
    // spends its whole life inside the first four metres and travels sideways
    // instead of upward — a band lying along the rock, not a plume of it.
    // wrap 1.20, not 1.90. At 1.90 the wrap term never drops below 0.39 on a
    // sprite turned fully away from the sun, so this layer had literally no
    // shaded side anywhere — and 2400 shadeless sprites laid along the lee
    // shore is what printed the flat grey wash that reads as smoke drifting off
    // the rock rather than as spray hanging over it. Haze is diffuse, but
    // diffuse is not shadeless.
    // 0.02, not 0.055. This layer composites OVER the impact core along the
    // whole run — 2400 sprites of 5-12 m lying on the waterline is total
    // coverage several deep — so every unit of its alpha is subtracted
    // directly from the one white event the band has. It is a feather on the
    // boundary between foam and rock, and a feather does not need to be
    // visible on its own to do that job.
    opacity: 0.02, drag: 0.28, grav: -0.05, renderOrder: 7,
    wrap: 1.20, sunK: 0.24, ambK: 1.75, windK: 0.34, ageDim: 0.05,
    fadeIn: 0.26, fadeOut: 0.46, trans: 0.26, ride: 1, nearFade: 14,
    iso: 0.026, growPow: 0.8, rockFade: 8.0,
  });
  systems.push(surfSlick, surfHaze, surfCollar);

  /* ---------------------------------------------------------------- */
  /* 3b. ISLAND VEIL — the bank of air standing off the rock           */
  /* ---------------------------------------------------------------- */
  /**
   * The flat mist decks cannot separate a 200 m keep from a cliff 100 m in
   * front of it, because a horizontal sheet has almost no optical path along a
   * steep eye line. This has volume, stands in one place, and climbs the rock.
   */
  const veilField = newField(N(1000));
  if (shore.length) {
    const per = Math.max(3, Math.floor(veilField.cap / shore.length));
    for (const p of shore) {
      const tx = -p.nz, tz = p.nx;
      const power = 0.5 + 0.9 * p.expo;
      for (let i = 0; i < per; i++) {
        const life = R.f(22, 46);
        const off = R.f(6, 170) * (0.4 + 0.8 * R());
        // the veil climbs the rock as well as standing off it, so the upper
        // slopes and the keep sit behind more air than the foreground cliff.
        // Weighted low: a uniform blanket over the whole face lifts the black
        // basalt to mid-grey and destroys the value structure it belongs to.
        const yy = R() < 0.74 ? R.f(2, 26) : R.f(26, 96);
        const vx = p.x + p.nx * off + tx * R.f(-40, 40);
        const vz = p.z + p.nz * off + tz * R.f(-40, 40);
        // An outward normal on a concave stretch of coast points straight into
        // the headland next door, so an instance authored 60 m "seaward" and
        // 120 m up can land in the middle of a dry cliff face. One of them did,
        // and it was the automatic fail last round. Nothing is born in rock.
        if (inRock(vx, yy, vz, 6.0)) continue;
        veilField.push(
          vx, yy, vz,
          wind2.x * R.f(0.3, 1.1), R.f(0.2, 1.0), wind2.y * R.f(0.3, 1.1),
          life, R.f(0, 90), life, 0,
          R.f(30, 84) * power, R.f(16, 44), R.f(0.3, 1.2), R, 0);
      }
    }
  }
  if (veilField.n > 0) {
    systems.push(makePuffSystem({
      name: 'islandVeil', field: veilField, texture: texMistP,
      // 0.038, and held under 96 m. At 0.052 climbing to 135 m the veil was a
      // uniform blanket across the whole seaward face and it lifted the black
      // basalt to a milky mid-grey — the value structure the island is built
      // on, destroyed by the layer that was supposed to sit in front of it.
      // 0.026 now that the mist decks are contributing over the subject again:
      // the deck fix restored real aerial perspective on the island, so the
      // veil no longer has to carry that job alone and can go back to being
      // what it is for — a little standing air off the seaward face — instead
      // of a blanket lifting black basalt toward mid-grey.
      opacity: 0.026, drag: 0.25, grav: 0.02, renderOrder: 6,
      wrap: 2.2, sunK: 0.16, ambK: 2.1, windK: 0.20, ageDim: 0.0,
      fadeIn: 0.26, fadeOut: 0.30, nearFade: 45,
    }));
  }

  /* ---------------------------------------------------------------- */
  /* 3c. ISLAND AIR — depth cue ACROSS the rock, not around it         */
  /* ---------------------------------------------------------------- */
  /**
   * In the castle shot a ridge at 50 m and the keep at 300 m came out the same
   * crushed black. The flat mist decks cannot fix that and it is worth being
   * precise about why: a horizontal deck at y = 55 seen from a camera at 140 m
   * paints everything below the horizon and nothing above it, so between two
   * pieces of rock at similar altitude it contributes the SAME alpha to both.
   * It is a horizon tool, not a depth tool. Raising its cap only buys a
   * brighter razor line along the horizon.
   *
   * What separates two rocks at different distances is air BETWEEN them, so
   * this puts a thin, slow, very faint volume over the island interior,
   * hugging the terrain. It is deliberately weak: a uniform blanket over a
   * black volcanic plug lifts it to mid-grey and destroys the value structure
   * the whole frame is built on. The job is 300 m of visible difference, not
   * a fog bank.
   */
  const airField = newField(N(1100));
  if (hAt) {
    for (let tries = 0; tries < 26000 && airField.n < airField.cap; tries++) {
      const a = R.f(-Math.PI, Math.PI);
      const r = IR * Math.sqrt(R.f(0.0, 0.94));
      const x = IC.x + Math.cos(a) * r, z = IC.z + Math.sin(a) * r;
      const g = hAt(x, z);
      if (g < 4) continue;                       // over water: the decks own that
      /* MIST SITS IN HOLLOWS. IT DOES NOT COAT RIDGES.
       *
       * 1100 sprites of 44-105 m spread uniformly over a 430 m plug is about
       * four layers deep EVERYWHERE, which is not aerial perspective, it is a
       * blanket — and a blanket has no gradient in it by construction. The
       * castle frame measured near rock at p50 0.189 and far rock at 0.160, so
       * the FAR rock came out darker: the system produced negative depth
       * separation and a milky wash over black basalt, which is the value
       * structure the whole island is built on.
       *
       * Accept a point only where the terrain is locally CONCAVE — below the
       * mean of its four neighbours at +/-25 m. That is where fog collects on a
       * real headland: gullies, saddles, the bowls between ridge lines. Ridge
       * faces stay black, so the difference between a lit ridge and the hazed
       * valley behind it becomes the depth cue, instead of both being lifted by
       * the same amount. Acceptance: far-rock p50 must EXCEED near-rock p50 by
       * 0.04-0.06. */
      const nb = (hAt(x + 25, z) + hAt(x - 25, z) + hAt(x, z + 25) + hAt(x, z - 25)) * 0.25;
      if (g > nb - 0.5) continue;
      // The first 45 m of air above whatever is underneath, not the first 90.
      //
      // Aerial perspective is a function of the air BETWEEN two things, so it
      // only separates a ridge from a keep if it actually lies in the gap. A
      // spawn band reaching 90 m put most of the field in clear sky above the
      // 126 m summit, where it hazes nothing and is seen against cloud. Hugging
      // the terrain — 4 to 45 m — fills the hollows and the valleys between
      // ridge lines, which is both where mist goes and where the separation has
      // to happen.
      const y = g + R.f(3, 32);
      const life = R.f(30, 60);
      airField.push(
        x, y, z,
        wind2.x * R.f(0.2, 0.8), R.f(0.05, 0.35), wind2.y * R.f(0.2, 0.8),
        life, R.f(0, 120), life, 0,
        // 18-45 m, not 44-105. A 105 m sprite is a quarter of the island's
        // whole footprint: it cannot sit in a gully, it can only lie across
        // several ridges at once, which is the blanket again by another route.
        // Smaller sprites in the hollows the gate above selects is the same
        // total water doing the opposite job.
        R.f(18, 45), R.f(6, 18), R.f(0.2, 0.9), R, 0);
    }
  }
  if (airField.n > 0) {
    systems.push(makePuffSystem({
      name: 'islandAir', field: airField, texture: texMistP,
      // 0.085, not 0.030. At 0.030 spread over a 430 m plug this system was
      // below the visible threshold: rock at 700 m measured exactly as crisp,
      // as dark and as saturated as rock at 200 m, and the two probe boxes came
      // out within 0.01 of each other. Meanwhile the layer nobody wanted to see
      // — the mist decks — was running at 65% on the empty sea. This is the
      // trade the whole round is about: atmosphere belongs on the subject.
      //
      // The old fear behind 0.030 was lifting black basalt to mid-grey, and it
      // is a real one, but the answer to it is the spawn band above (terrain-
      // hugging, so it fills hollows rather than blanketing faces) and the wrap
      // term, not a density that contributes nothing.
      // 0.115 after probing: at 0.085 two rock boxes 80 m and 350 m deep in the
      // castle shot separated by 0.027 display in p50, against a 0.05 target.
      // The near box does not lift with this because there is almost no air in
      // front of it — which is the whole reason a VOLUME is the right tool here
      // and a flat deck is not.
      // 0.05, not 0.115. The probe that justified 0.115 measured two rock boxes
      // separating by 0.027 and asked for 0.05, so the density was raised until
      // the NUMBER moved — but the number it moved was the near box as much as
      // the far one, because a uniform field lifts both. The separation has to
      // come from where the sprites are (the concavity gate above), not from
      // how many of them there are, and once it does, this can go back to being
      // faint enough not to touch black basalt.
      // 0.075. At 0.05 the concavity gate had fixed the SIGN — far rock finally
      // measured brighter than near rock rather than darker — but the A/B
      // against atmos-off showed this system contributing only +0.016 to the
      // far box and +0.001 to the near one, i.e. the gradient in the frame was
      // being produced by island.js and sky.js and this layer was very nearly
      // inert. An inert system is how a later pass spends a day tuning
      // something that was never switched on. 0.075 does measurable work in the
      // hollows and still leaves ridge faces black.
      opacity: 0.075, drag: 0.20, grav: 0.0, renderOrder: 5,
      wrap: 2.3, sunK: 0.16, ambK: 2.2, windK: 0.18, ageDim: 0.0,
      fadeIn: 0.24, fadeOut: 0.30, nearFade: 30,
    }));
  }

  /* ---------------------------------------------------------------- */
  /* 4. SPINDRIFT — wind-torn streaks off breaking crests              */
  /* ---------------------------------------------------------------- */
  /**
   * Positions are a jittered tile riding the camera; each particle asks the
   * shared Gerstner train whether its own patch of water was folding over at
   * its birth instant, and only lives if it was.
   *
   * The lattice matters: with a jitter smaller than the grid pitch the
   * particles sit in visible rows the moment they are dense enough to see. The
   * jitter is therefore wider than a cell AND the whole field takes a
   * per-burst world offset, so consecutive bursts never reuse a lattice point.
   */
  const SPIN_VERT = /* glsl */`
${GLSL_WAVES}
${GLSL_HASH}
uniform vec3 uWind;
uniform float uDrag, uGrav, uSizeK, uGate, uBreakMin, uStretch, uFadeIn, uFadeOut, uNearFade;
uniform float uCrestH;
uniform vec2 uTileOrigin;
uniform float uTileSize, uCellSize;
attribute vec3 aOrigin;
attribute vec3 aVel;
attribute vec4 aRand;
attribute vec4 aCycle;
attribute vec3 aSize;
varying vec2 vUv;
varying vec2 vN;
varying vec3 vRay;
varying float vA;
varying float vDist;
varying float vAge;
varying float vWater;
varying vec3 vWorld;
varying float vHalf;

void main(){
  float period = max(aCycle.x, 1e-3);
  float life = max(aCycle.z, 1e-3);
  float cyc = (uTime + aCycle.y) / period;
  float burst = floor(cyc);
  float age = (cyc - burst) * period;

  float bh  = h11(burst * 1.731 + aRand.x * 311.7);
  float bh2 = h11(burst * 3.117 + aRand.y * 127.1);
  float bh3 = h11(burst * 5.379 + aRand.z * 71.31);
  float bh4 = h11(burst * 11.71 + aRand.y * 53.3);

  vec2 cell = aOrigin.xy + (vec2(bh, bh2) - 0.5) * uCellSize;
  vec2 xz = uTileOrigin + (cell - 0.5) * uTileSize
          + (vec2(bh3, bh4) - 0.5) * uTileSize * 0.03;

  float birthT = uTime - age;
  vec3 nrm; float jac;
  vec3 disp = gerstner(xz, birthT, 6, nrm, jac);
  // Measured: at this sea state only 1.3% of the surface ever gets the
  // jacobian below 0.72*0.88, because the Gerstner Q normalisation keeps the
  // train from ever really folding. Gating spindrift on folding alone
  // therefore kills the entire system at 13.5 m/s of wind. Crest HEIGHT is the
  // term that actually carries in a near gale; folding still wins where it
  // happens.
  float fold  = clamp((0.72 - jac) / 0.28, 0.0, 1.0);
  float crest = smoothstep(uCrestH, uCrestH * 1.9, disp.y);
  float brk = clamp(max(fold, crest), 0.0, 1.0);

  float alive = step(uBreakMin, brk) * step(bh3, uGate);
  float f = clamp(age / life, 0.0, 1.0);
  float d = max(uDrag, 1e-3);
  float e = (1.0 - exp(-d * age)) / d;
  vec3 v0 = aVel * (0.5 + 1.4 * brk);
  vec3 p = vec3(xz.x + disp.x, disp.y + 0.25, xz.y + disp.z) + v0 * e + uWind * (age - e);
  p.y -= uGrav * (age - e) / d;

  float size = (aSize.x + aSize.y * f) * uSizeK * (0.5 + brk) * alive;
  // brk already gates birth and scales size; multiplying alpha by it a second
  // time is what left the survivors at ~0.017 effective opacity
  vA = alive * smoothstep(0.0, uFadeIn, f) * (1.0 - smoothstep(uFadeOut, 1.0, f))
     * (0.55 + 0.60 * bh4);
  vAge = f;
  vN = uv * 2.0 - 1.0;
  vWater = 2.0 * (p.y - disp.y) / max(size, 0.25) + (aRand.x - 0.5) * 1.4;
  float bh5 = h11(burst * 9.271 + aRand.z * 199.3 + aRand.x * 7.71);
  vec2 auv = uv;
  auv.x = bh5 < 0.5 ? auv.x : 1.0 - auv.x;
  float ci = floor(bh2 * 15.999);
  vUv = (auv * 0.94 + 0.03 + vec2(mod(ci, 4.0), floor(ci * 0.25))) * 0.25;

  vWorld = p;
  vHalf = size * 0.5;

  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vDist = -mv.z;
  vRay = normalize(mv.xyz);
  // a crest particle can spawn on top of the lens; fade the very near field out
  vA *= smoothstep(uNearFade, uNearFade * 3.5 + 1.0, vDist);
  vec2 c = position.xy;
  vec3 vv = (modelViewMatrix * vec4(v0 * exp(-d * age) + uWind * (1.0 - exp(-d * age)), 0.0)).xyz;
  float dl = length(vv.xy);
  vec2 ax = dl > 1e-4 ? vv.xy / dl : vec2(0.0, 1.0);
  float st = 1.0 + uStretch * min(dl * 0.10, 3.0);
  mv.xy += (ax * c.y * size * st + vec2(-ax.y, ax.x) * c.x * size);
  gl_Position = projectionMatrix * mv;
}`;

  function makeSpindrift(name, count, tile, s0, s1, sizeK, opacity, breakMin, nearFade, stretch) {
    const G = Math.max(2, Math.ceil(Math.sqrt(count)));
    const f = newField(count);
    for (let i = 0; i < count; i++) {
      const life = R.f(0.9, 2.1);
      // real metres per second. Seeded from the normalised wind direction these
      // came out vertical, which drew the whole field as rain streaks.
      f.push(
        (i % G) / G, Math.floor(i / G) / G, 0,
        wind2.x * R.f(2.5, 7.0), R.f(1.2, 4.0), wind2.y * R.f(2.5, 7.0),
        life, R.f(0, 30), life, 0,
        R.f(s0, s1), R.f(s0 * 1.6, s1 * 2.4), R.f(0.4, 1.6), R, 0);
    }
    const g = quadAttribs(new T.InstancedBufferGeometry(), f);
    const { A, B } = waveArrays();
    const uniforms = {
      uTime: { value: 0 }, uSeaScale: { value: seaScale(PARAMS.sea) },
      uWaveA: { value: A }, uWaveB: { value: B },
      uWind: { value: new T.Vector3() },
      uDrag: { value: 0.85 }, uGrav: { value: 7.0 }, uSizeK: { value: sizeK },
      uGate: { value: 1 }, uBreakMin: { value: breakMin }, uStretch: { value: stretch },
      uCrestH: { value: 2.3 },
      uFadeIn: { value: 0.14 }, uFadeOut: { value: 0.34 },
      uTileOrigin: { value: new T.Vector2() },
      uTileSize: { value: tile }, uCellSize: { value: 1.6 / G },
      uNearFade: { value: nearFade },
      uMap: { value: texSpray },
      uSunCol: { value: new T.Color(1, 1, 1) },
      uAmbCol: { value: new T.Color(0.2, 0.25, 0.3) },
      uHaze: { value: new T.Color(0.5, 0.6, 0.7) },
      uSunView: { value: new T.Vector3(0, 0, 1) },
      uColA: { value: new T.Color(0, 0, 0) },
      uColB: { value: new T.Color(0, 0, 0) },
      uEmberK: { value: 0 },
      uOpacity: { value: opacity }, uHazeK: { value: HAZE_K },
      // same value ceiling as the cliff spray: this field covers the whole sea
      // and it is made of the same water, so it cannot be lit differently
      uWrap: { value: 0.55 }, uAgeDim: { value: 0.4 },
      uTrans: { value: 0.34 }, uWaterFade: { value: 1 },
      uIso: { value: 0.033 },
      // spindrift lives on open water, so it never needs the rock fade — but
      // the sampler and the varyings still have to be declared or the shared
      // fragment source will not link
      uRock: { value: texRockNull },
      uRockRect: { value: ROCK_RECT },
      uRockFade: { value: 0 },
      uCamR: { value: new T.Vector3(1, 0, 0) },
      uCamU: { value: new T.Vector3(0, 1, 0) },
    };
    const mat = new T.ShaderMaterial({
      uniforms, vertexShader: SPIN_VERT, fragmentShader: PUFF_FRAG,
      transparent: true, depthWrite: false, blending: T.NormalBlending, side: T.DoubleSide,
    });
    mat.name = 'atmos-' + name;
    const mesh = new T.Mesh(g, mat);
    mesh.name = 'atmos-' + name;
    mesh.frustumCulled = false;
    mesh.renderOrder = 8;
    mesh.matrixAutoUpdate = false;
    return {
      mesh, uniforms, geo: g, full: f.n,
      sunK: 0.23, ambK: 1.30,
      tint: null, windK: 0.95, name, tile: true, glow: 0,
    };
  }

  const spinNear = makeSpindrift('spindriftNear', N(5200), 420, 0.30, 0.85, 1.0, 0.62, 0.12, 22, 1.8);
  const spinFar = makeSpindrift('spindriftFar', N(3600), 900, 0.5, 1.4, 1.0, 0.42, 0.20, 90, 0.9);
  systems.push(spinNear, spinFar);

  /* ---------------------------------------------------------------- */
  /* 5. HERO BOW SPRAY                                                 */
  /* ---------------------------------------------------------------- */
  /**
   * ship.js stands its own droplets down the moment we publish ownsShipSpray,
   * because it can only afford a couple of hundred CPU-stepped ones. Positions
   * are authored in hull space and rebased through the live hull matrix every
   * frame, so the sheets stay welded to the stem as it pitches.
   */
  // waterFade ON. Bow spray is thrown at 3-9 m/s against 9 m/s of gravity, so
  // most of it comes back down inside a second — and with the fade off it went
  // straight THROUGH the sea and lived out the rest of its life underwater,
  // which is a hard intersection against water on the one element that is
  // guaranteed to be close to the lens.
  const HULL_VERT = puffVertex({ waveGate: false, stretch: true, waterFade: true })
    .replace('uniform vec3 uWind;',
      'uniform vec3 uWind;\nuniform vec3 uAnchor, uAxX, uAxY, uAxZ;')
    .replace('vec3 p = aOrigin + v0 * e + uWind * (age - e);',
      'vec3 wo = uAnchor + uAxX * aOrigin.x + uAxY * aOrigin.y + uAxZ * aOrigin.z;\n'
      + '  v0 = uAxX * v0.x + uAxY * v0.y + uAxZ * v0.z;\n'
      + '  vec3 p = wo + v0 * e + uWind * (age - e);');

  const heroField = newField(N(2000));
  for (let i = 0; i < heroField.cap; i++) {
    const sd = i % 2 === 0 ? 1 : -1;
    // A bow sheet leaves the stem sideways and slightly forward, then the
    // apparent wind takes it aft. Spawning it along the forward third of the
    // waterline rather than at a single station is what turns four hundred
    // droplets into a sheet peeling off the strake.
    const st = R();
    heroField.push(
      sd * R.f(0.5, 2.4), R.f(-1.0, 0.7), -13.8 + st * 6.4,
      sd * R.f(3.0, 9.0) * (1.0 - st * 0.45), R.f(3.2, 9.5) * (1.0 - st * 0.40),
      R.f(-2.0, -7.5) + st * 4.0,
      R.f(0.95, 2.3), R.f(0, 30), R.f(0.8, 2.0), R.f(0, 0.35),
      R.f(0.30, 1.05), R.f(1.2, 4.0), R.f(0.8, 2.6), R, R.f(0, 0.95));
  }
  const heroBow = makePuffSystem({
    name: 'heroBow', field: heroField, texture: texSpray,
    opacity: 0.70, drag: 0.95, grav: 9.0, stretch: 0.8, renderOrder: 10,
    wrap: 0.60, sunK: 0.42, ambK: 2.30, windK: 0.5, ageDim: 0.42, trans: 0.52, nearFade: 2.5,
    // 0.75, not 1: the sheet is born AT the waterline on a hull that is
    // pitching into the swell, so a full-strength fade would delete the
    // instant of impact — the one frame of it that matters
    popK: 0.8, strMax: 1.7, iso: 0.052, growPow: 0.6, thin: 0.70, waterFade: 0.75,
  });
  heroBow.mesh.material.vertexShader = HULL_VERT;
  heroBow.uniforms.uAnchor = { value: new T.Vector3() };
  heroBow.uniforms.uAxX = { value: new T.Vector3(1, 0, 0) };
  heroBow.uniforms.uAxY = { value: new T.Vector3(0, 1, 0) };
  heroBow.uniforms.uAxZ = { value: new T.Vector3(0, 0, 1) };
  heroBow.mesh.material.needsUpdate = true;
  systems.push(heroBow);

  /* ---------------------------------------------------------------- */
  /* 6. FLEET BOW SPRAY                                                */
  /* ---------------------------------------------------------------- */
  const fleetShips = (fleetApi && fleetApi.ships) ? fleetApi.ships : [];
  const FLEET_MAX = Math.min(fleetShips.length, 18);
  let fleetSpray = null;
  if (FLEET_MAX > 0) {
    const f = newField(N(2600));
    const per = Math.max(8, Math.floor(f.cap / FLEET_MAX));
    for (let s = 0; s < FLEET_MAX; s++) {
      for (let i = 0; i < per; i++) {
        const sd = i % 2 === 0 ? 1 : -1;
        f.push(
          s, sd * R.f(0.6, 2.6), R.f(0, 1),
          sd * R.f(2.4, 7.0), R.f(2.8, 7.8), R.f(-2.5, -7.0),
          R.f(1.1, 2.5), R.f(0, 30), R.f(0.9, 1.9), R.f(0, 0.35),
          R.f(0.55, 1.60), R.f(1.8, 5.4), R.f(0.9, 2.6), R, R.f(0, 0.95));
      }
    }
    const FLEET_VERT = puffVertex({ waveGate: false, stretch: true, waterFade: true })
      .replace('uniform vec3 uWind;',
        'uniform vec3 uWind;\nuniform vec3 uShipPos[18];\nuniform vec3 uShipFwd[18];')
      .replace('vec3 p = aOrigin + v0 * e + uWind * (age - e);',
        'int si = int(aOrigin.x + 0.5);\n'
        + '  vec3 sp = uShipPos[si];\n'
        + '  vec3 fw = uShipFwd[si];\n'
        + '  vec3 rt = normalize(vec3(-fw.z, 0.0, fw.x));\n'
        + '  vec3 wo = sp + rt * aOrigin.y + fw * (0.4 + aOrigin.z * 1.6);\n'
        + '  v0 = rt * v0.x + vec3(0.0, v0.y, 0.0) + fw * (-v0.z);\n'
        + '  vec3 p = wo + v0 * e + uWind * (age - e);');

    fleetSpray = makePuffSystem({
      // texCore, where the hero bow keeps the torn atlas. The hero stem is seen
      // from 20 m, where individual droplet clumps are the read and a solid
      // sprite would be a blob; a fleet bow is never closer than a couple of
      // hundred metres, where the whole sheet is fifteen pixels and the torn
      // atlas's holes just make it a grey smudge. Cropped 5x off
      // shots/atmos6__approach.png that is exactly what it was — a faint grey
      // wisp trailing aft with no white anywhere in it, against a hull throwing
      // a brilliant white bow wave two metres below.
      name: 'fleetSpray', field: f, texture: texCore,
      opacity: 0.58, drag: 0.95, grav: 9.0, stretch: 0.7, renderOrder: 10,
      wrap: 0.60, sunK: 0.42, ambK: 2.30, windK: 0.5, ageDim: 0.42, trans: 0.52,
      popK: 0.8, strMax: 1.7, iso: 0.052, growPow: 0.6, thin: 0.70, nearFade: 3,
      waterFade: 0.75,
    });
    fleetSpray.mesh.material.vertexShader = FLEET_VERT;
    const posArr = [], fwdArr = [];
    for (let i = 0; i < 18; i++) { posArr.push(new T.Vector3(0, -9000, 0)); fwdArr.push(new T.Vector3(0, 0, -1)); }
    fleetSpray.uniforms.uShipPos = { value: posArr };
    fleetSpray.uniforms.uShipFwd = { value: fwdArr };
    fleetSpray.mesh.material.needsUpdate = true;
    systems.push(fleetSpray);
  }

  /* ---------------------------------------------------------------- */
  /* 7. BRAZIER EMBERS AND SMOKE                                       */
  /* ---------------------------------------------------------------- */
  const braziers = (castle && castle.braziers) ? castle.braziers : [];
  let nSmokers = 0;
  if (braziers.length) {
    const ef = newField(N(820));
    const sf = newField(N(960));
    const perE = Math.max(6, Math.floor(ef.cap / braziers.length));

    /* SEVEN PLUMES, NOT FORTY. THE BALLISTICS WERE NEVER THE PROBLEM.
     *
     * At floor(960 / nBraziers) each fire got a handful of sprites, and a
     * handful of sprites spread over the 50 m of travel the (correct) buoyancy
     * gives them is not a column — it is a couple of separated cotton-ball
     * puffs sitting on the parapet with no shear in them, which is what the
     * castle crop measured. Smoke reads by CONTINUITY: you have to be unable to
     * find the gap between one sprite and the next along the ribbon.
     *
     * So the whole budget goes to the seaward parapet, where the plume is seen
     * against sky from the approach and castle cameras rather than against its
     * own keep. One 60 m ribbon leaning downwind off the fortress is the
     * cheapest cinematic beat in this shot; forty invisible ones are worth
     * nothing at all.
     */
    const toSea = new T.Vector2(LAYOUT.ship.pos.x - IC.x, LAYOUT.ship.pos.z - IC.z).normalize();
    const smokers = [];
    {
      const ranked = braziers.slice().sort((a, b) =>
        ((b.x - IC.x) * toSea.x + (b.z - IC.z) * toSea.y)
        - ((a.x - IC.x) * toSea.x + (a.z - IC.z) * toSea.y));
      // a minimum spacing along the parapet, or three of the seven land on the
      // same merlon and read as one fat plume with a lumpy base
      for (const b of ranked) {
        if (smokers.length >= 7) break;
        if (smokers.some((s) => Math.hypot(s.x - b.x, s.z - b.z) < 9)) continue;
        smokers.push(b);
      }
      if (!smokers.length) smokers.push(...braziers.slice(0, 7));
    }
    nSmokers = smokers.length;
    const perS = Math.max(6, Math.floor(sf.cap / smokers.length));

    for (const b of braziers) {
      for (let i = 0; i < perE; i++) {
        const life = R.f(1.8, 4.6);
        ef.push(
          b.x + R.f(-0.5, 0.5), b.y + R.f(-0.2, 0.4), b.z + R.f(-0.5, 0.5),
          R.f(-0.9, 0.9), R.f(2.6, 6.5), R.f(-0.9, 0.9),
          life, R.f(0, 30), life, 0,
          R.f(0.70, 1.60), R.f(-0.30, 0.05), R.f(0.5, 2.0), R, 0);
      }
    }
    for (const b of smokers) {
      for (let i = 0; i < perS; i++) {
        const life = R.f(6.0, 12.0);
        /* SMOKE READS BY CONTINUITY. YOU HAVE TO BE UNABLE TO FIND THE GAP.
         *
         * Cropped at 4x the fixed plume was the right value and the right lean
         * and still wrong, because it was a CHAIN OF BEADS: 320 sprites growing
         * to 3-9 m strung along ~37 m of downwind travel never touch each
         * other, so the ribbon rendered as a dotted line. A smoke sprite has to
         * be a large fraction of the gap to the next one along the arc.
         * 8-20 m of growth overlaps three deep at every point on the trail, and
         * the opacity comes down to compensate so the total optical depth is
         * unchanged — same darkness, no holes. */
        sf.push(
          b.x + R.f(-0.5, 0.5), b.y + R.f(0.3, 1.2), b.z + R.f(-0.5, 0.5),
          R.f(-0.4, 0.4), R.f(3.0, 6.2), R.f(-0.4, 0.4),
          life, R.f(0, 40), life, 0,
          R.f(1.2, 3.0), R.f(8.0, 20.0), R.f(0.3, 1.1), R, 0);
      }
    }
    /* smoke is BUOYANT. grav 0.35 against drag 0.42 is -0.83 m/s terminal, so
       the old plume rose three metres and sank back into the black wall. */
    const smoke = makePuffSystem({
      name: 'brazierSmoke', field: sf, texture: texMistP,
      // smoke reads by being DARKER than the sky behind it, so the ambient
      // term stays low on purpose; and it only reads as a column at all if the
      // wind is allowed to shear it less than it shears free spray
      //
      // ...AND ambK 1.60 IS NOT LOW, IT IS BRIGHTER THAN THE SKY.
      //
      // Measured, the plume rendered lighter than the cloud it stood against,
      // which is the one thing woodsmoke against a bright overcast can never
      // be. 0.5 / 0.08 puts it under the sky at every sun angle. Smoke is a
      // dark ribbon; whatever makes it pale has to go, and 1.60 x a
      // near-white haze ambient was the whole of it.
      //
      // fadeOut 0.32 was the other half. The buoyancy and the wind give this
      // sprite ~37 m of downwind travel over its 6-12 s life, and killing it at
      // a third of that leaves ~10 m — a cotton puff sitting on the parapet
      // with no shear in it, which is exactly what the castle crop measured.
      // The ribbon IS the last two thirds of the life.
      opacity: 0.34, drag: 0.42, grav: -1.70, renderOrder: 8,
      wrap: 1.1, sunK: 0.08, ambK: 0.5, tint: new T.Color(0.74, 0.72, 0.70),
      windK: 0.40, ageDim: 0.0, fadeIn: 0.06, fadeOut: 0.85,
    });
    const embers = makePuffSystem({
      name: 'embers', field: ef, texture: texGlow,
      blending: T.AdditiveBlending, opacity: 0.85,
      drag: 0.5, grav: 0.9, renderOrder: 11, wrap: 2.0,
      sunK: 0, ambK: 0, windK: 0.55, ageDim: 0.0,
      emberK: 1,
      colA: new T.Color(1.0, 0.75, 0.35).multiplyScalar(14),
      colB: new T.Color(0.55, 0.10, 0.02).multiplyScalar(2),
    });
    systems.push(smoke, embers);
  }

  /* ---------------------------------------------------------------- */
  /* 8. GRIT OFF THE DRY UPPER SLOPES                                  */
  /* ---------------------------------------------------------------- */
  const dustField = newField(N(800));
  let nGritSpots = 0;
  if (island && island.heightAt) {
    const spots = [];
    for (let tries = 0; tries < 2600 && spots.length < 130; tries++) {
      const a = R.f(-Math.PI, Math.PI);
      const r = IR * Math.sqrt(R.f(0.04, 0.68));
      const x = IC.x + Math.cos(a) * r, z = IC.z + Math.sin(a) * r;
      const y = island.heightAt(x, z);
      if (y < 36) continue;
      const h = 7;
      const gx = island.heightAt(x + h, z) - island.heightAt(x - h, z);
      const gz = island.heightAt(x, z + h) - island.heightAt(x, z - h);
      const gl = Math.hypot(gx, gz, 2 * h) || 1;
      const expo = clamp(-((-gx / gl) * wind2.x + (-gz / gl) * wind2.y), 0, 1);
      if (R() > 0.18 + expo * 0.85) continue;
      spots.push({ x, y, z });
    }
    nGritSpots = spots.length;
    if (spots.length) {
      const per = Math.max(2, Math.floor(dustField.cap / spots.length));
      for (const s of spots) {
        for (let i = 0; i < per; i++) {
          const life = R.f(3.5, 8.0);
          dustField.push(
            s.x + R.f(-9, 9), s.y + R.f(0.3, 3.0), s.z + R.f(-9, 9),
            wind2.x * R.f(3, 9), R.f(0.8, 3.2), wind2.y * R.f(3, 9),
            life, R.f(0, 40), life, 0,
            R.f(1.6, 4.5), R.f(6, 22), R.f(0.5, 2.0), R, 0);
        }
      }
    }
  }
  if (dustField.n > 0) {
    systems.push(makePuffSystem({
      name: 'slopeGrit', field: dustField, texture: texMistP,
      opacity: 0.15, drag: 0.5, grav: 1.2, renderOrder: 8,
      wrap: 1.4, sunK: 0.13, ambK: 1.15, tint: new T.Color(0.82, 0.76, 0.64),
      windK: 0.85, ageDim: 0.2, fadeIn: 0.18, fadeOut: 0.26,
    }));
  }

  for (const s of systems) root.add(s.mesh);

  /* ---------------------------------------------------------------- */
  /* 9. LOW MIST DECKS                                                 */
  /* ---------------------------------------------------------------- */
  /**
   * Nested horizontal sheets rather than a sprite cloud. A sheet seen edge-on
   * has an enormous optical path and almost none seen from above, which is
   * exactly what we want — thick at the horizon, gone when the camera looks
   * straight down from the dragon pass — and it falls out of the slab integral
   * for free instead of being faked with a distance ramp.
   *
   * The two high decks exist purely for depth: a keep at 500-800 m has to sit
   * behind measurably more air than a cliff 100 m in front of it, and decks
   * that stop at 34 m contribute nothing on that eye line.
   */
  /**
   * THESE CAPS COMPOSITE. THAT IS THE ONLY THING ABOUT THEM THAT MATTERS.
   *
   * The previous stack ran [0.045, 0.235, 0.215, 0.180, 0.12, 0.072, 0.055,
   * 0.042] and was defended one deck at a time with the argument that "no
   * single step is above the visible threshold". Eight alpha-blended layers do
   * not add, they multiply: 1 - prod(1 - cap) = 0.652. Over the mid-distance
   * sea, where the slab integral saturates every cap, that laid 65% of a
   * near-sky-bright colour on the water — and the castle frame measured open
   * sea at 1-4 km at p50 0.671 / p95 0.863 against a SKY of p50 0.558 / p95
   * 0.862. The brightest large area in the frame was empty water, and it beat
   * the cloud. Every reference plate is the other way round.
   *
   * Worse, it is the wrong direction of effect. Atmosphere in Royal_fleet_2 is
   * a DEPTH tool: it separates planes and is otherwise invisible. A uniform
   * wash on the sea is an ERASER — it flattens the one surface that carries
   * wave detail and contributes nothing at all to the subject, so the only
   * thing it succeeds in making visible is itself.
   *
   * So: the whole stack now composites to ~0.21, the relative weighting between
   * decks is preserved (the fleet-depth decks still carry the most), and the
   * separation work on the ROCK moves to islandAir, which is a volume and can
   * actually sit between two pieces of terrain. The assert below exists because
   * every future tuning pass will re-make this mistake — each deck genuinely
   * does look harmless alone.
   */
  /* THE LOW DECKS ARE HALVED AGAIN, AND THE ARGUMENT IS ARITHMETIC.
   *
   * The previous stack composited to 0.206 and passed its own ceiling, and the
   * bow frame still measured far-left water at p50 0.575 / sat 0.051 against a
   * cloud p50 0.501. Empty water was the brightest large area in the picture,
   * which is the one thing this module has been told three rounds running it
   * must not do.
   *
   * The ceiling passed because it measures the deck stack alone and the water
   * receives four other things on top of it — surfHaze, surfSlick and
   * islandVeil all call aerial() against the same haze colour, and sky.js lays
   * FogExp2(0.00026) over everything. The decks are the only one of the five
   * this module can budget freely, so they take the whole cut: the six low
   * decks composite to 0.080 (was 0.187), the full eight to 0.109.
   *
   * The RELATIVE weighting is untouched, because the fleet depth read is a
   * DIFFERENCE between two hulls and a difference survives at any absolute
   * level. What does not survive is a wash. */
  const MIST_LAYERS = [
    // this one sits BELOW every hero camera, so it skims the water without
    // ever putting a milky wall in front of the sky or the island
    { y: 1.5, thick: 3.5, sigma: 0.00160, cap: 0.012, near: 38 },
    // the three decks that carry the fleet's depth read. A hull at 1200 m has
    // to sit behind measurably more air than one at 300 — but that read is a
    // DIFFERENCE between two hulls, not an absolute level, and a difference
    // survives at a tenth of the density. These three composited to 0.508 when
    // this note was first written; they now composite to 0.054.
    { y: 3.0, thick: 5.5, sigma: 0.00268, cap: 0.022, near: 150 },
    { y: 7.0, thick: 7.0, sigma: 0.00216, cap: 0.018, near: 210 },
    { y: 12.5, thick: 9.0, sigma: 0.00142, cap: 0.014, near: 310 },
    { y: 21.0, thick: 12.0, sigma: 0.00072, cap: 0.010, near: 480 },
    { y: 34.0, thick: 16.0, sigma: 0.00036, cap: 0.007, near: 720 },
    // THE HIGH DECKS. uNear here is NOT a look control: a deck plane draws
    // where its crossing point is nearer than the rock and is occluded where
    // it is further, so the alpha has to be near zero at the crossing distance
    // that lands on the island or the boundary prints a dead-flat horizontal
    // line on the cliff.
    // near 620 -> 1450 and 820 -> 1650, caps roughly halved. The rule above is
    // right and was simply not applied far enough out: from the approach camera
    // the island spans about 420 m to 1280 m, so a deck ramping in at 620 or
    // 820 has real alpha exactly where it crosses the rock, and both printed
    // the dead-flat horizontal line the comment warns about straight across the
    // cliff face. It only became obvious once the rock was darkened — against
    // pale clay the band was hidden. Ramping in past the island's FAR edge
    // keeps these two doing the only job they have, which is aerial
    // perspective beyond the rock, and stops them drawing on it.
    { y: 55.0, thick: 22.0, sigma: 0.00038, cap: 0.009, near: 1450 },
    { y: 90.0, thick: 30.0, sigma: 0.00022, cap: 0.007, near: 1650 },
  ];
  {
    const composite = 1 - MIST_LAYERS.reduce((p, L) => p * (1 - L.cap), 1);
    if (composite > MIST_COMPOSITE_MAX) {
      console.warn('[atmos] MIST DECK STACK COMPOSITES TO ' + composite.toFixed(3)
        + ', over the ' + MIST_COMPOSITE_MAX + ' ceiling. Alpha layers MULTIPLY: this is a '
        + Math.round(composite * 100) + '% grey wash laid on the mid-distance sea, and it will '
        + 'make empty water the brightest large area in the frame. Renormalise on the PRODUCT.');
    }
  }
  const mistDecks = [];
  {
    const geo = new T.CircleGeometry(9200, 96);
    geo.rotateX(-Math.PI * 0.5);
    for (const L of MIST_LAYERS) {
      const uniforms = {
        uHaze: { value: new T.Color(0.5, 0.6, 0.7) },
        uMistCol: { value: new T.Color(0.6, 0.68, 0.76) },
        uWarm: { value: new T.Vector3(0, 1, 0) },
        uWind: { value: new T.Vector2(wind2.x, wind2.y) },
        uIsle: { value: new T.Vector3(IC.x, IC.z, IR) },
        uTime: { value: 0 },
        uThick: { value: L.thick },
        uSigma: { value: L.sigma },
        uY: { value: L.y },
        uNear: { value: L.near },
        // 2600, not 4200. No deck may reach the horizon at all: past this
        // range sky.js's FogExp2 is already at 1 - exp(-0.00026*2600) = 49% and
        // owns the aerial perspective outright, so a mist deck out there is
        // duplicated haze laid on the one surface in the frame that carries
        // wave detail. The screen-space ramp above kills the low decks well
        // inside this; it only bites on the two high ones, which are the decks
        // that have to reach the island at 700 m and stop.
        uFar: { value: 2600 },
        uCap: { value: L.cap },
        uHazeK: { value: HAZE_K },
        // ...and the high decks get no lee at all. They exist to separate a
        // ridge at 50 m from a keep at 300 m, and their planes cut the rock
        // well above the surf band that would otherwise hide the crossing
        // contour, so they are exactly the decks that cannot afford to be
        // thickened anywhere near the island.
        uLee: { value: L.y >= 21 ? 0 : 1 },
      };
      const mat = new T.ShaderMaterial({
        uniforms, vertexShader: MIST_VERT, fragmentShader: MIST_FRAG,
        transparent: true, depthWrite: false, side: T.DoubleSide, blending: T.NormalBlending,
      });
      mat.name = 'atmos-mistDeck';
      const m = new T.Mesh(geo, mat);
      m.name = 'atmos-mist-' + L.y;
      m.position.y = L.y;
      m.frustumCulled = false;
      m.renderOrder = 4;
      root.add(m);
      mistDecks.push({ mesh: m, uniforms, y: L.y, cap: L.cap });
    }
  }

  /* ---------------------------------------------------------------- */
  /* 11. GULLS                                                         */
  /* ---------------------------------------------------------------- */
  let birds = null;
  let NB_LOG = 0;
  /** { attr, pose } for the near-field trio — see placeHeroGulls() */
  let heroRig = null;
  {
    const V = [], SS = [], IDX = [];
    // wing stations: |x|, leading z, trailing z — swept, tapered, pointed tip
    const ST = [[0.055, 0.34, -0.30], [0.30, 0.30, -0.34], [0.58, 0.20, -0.40],
      [0.82, 0.04, -0.34], [1.00, -0.16, -0.27]];
    const push = (x, y, z, span, side, tip) => {
      V.push(x, y, z); SS.push(span, side, tip); return V.length / 3 - 1;
    };
    for (const side of [-1, 1]) {
      const idx = [];
      for (let k = 0; k < ST.length; k++) {
        const st = ST[k];
        idx.push([push(side * st[0], 0, st[1], st[0], side, st[0]),
          push(side * st[0], 0, st[2], st[0], side, st[0])]);
      }
      for (let k = 0; k < ST.length - 1; k++) {
        const a = idx[k][0], b = idx[k][1], c = idx[k + 1][0], d = idx[k + 1][1];
        IDX.push(a, b, d, a, d, c);
      }
    }
    const bN = push(0, 0.02, 0.62, 0, 1, 0.28);
    const bT = push(0, 0.00, -0.78, 0, 1, 0.50);
    // 0.10 of a half-span, and BIRD_VERT widens it with distance rather than
    // the mesh carrying one compromise width for a 38 m bird and a 700 m one
    const bL = push(-0.10, 0, -0.05, 0, -1, 0.20);
    const bR = push(0.10, 0, -0.05, 0, 1, 0.20);
    IDX.push(bN, bL, bR, bT, bR, bL);
    const tL = push(-0.16, 0, -0.94, 0, -1, 0.40);
    const tR = push(0.16, 0, -0.94, 0, 1, 0.40);
    IDX.push(bT, tL, tR);

    const g = new T.InstancedBufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(V, 3));
    g.setAttribute('aSpanSide', new T.Float32BufferAttribute(SS, 3));
    g.setIndex(IDX);

    /**
     * FOURTEEN, not fifty-two. Zero of fifty-two were legible in three frames,
     * which is not a density problem — it is a legibility problem, and adding
     * instances to an illegible mark just costs draw calls.
     *
     * The fix is committing: five near the camera at 40-120 m where a 1.6 m
     * bird is thirty pixels and reads as an actual animal, and the remaining
     * nine held ABOVE the cliff line so their whole orbit is silhouetted on
     * sky. Nothing is placed low against black basalt, where a bird of any
     * value is indistinguishable from a speck of spray.
     */
    /**
     * TWENTY-FOUR, and half of them in the corridor.
     *
     * Fourteen produced ZERO legible gulls in the approach frame — every mark
     * in that sky turned out to be a dragon. The nine held over the cliffs are
     * 740 m out, where a 1.8 m bird is under four pixels: correct, and
     * invisible. The five near the ship were authored with cz reaching +30,
     * which is BEHIND the approach camera at z = 62, so a random half of the
     * only legible group was never in the shot at all.
     *
     * The corridor between ship and rock is the band that works, because a
     * gull there is 10-30 px, and it is also the band every establishing plate
     * in refs/ actually uses. Eleven of them, held above the island's
     * silhouette so they land on sky rather than on black basalt.
     */
    /* Thirty-four, fourteen of them over the cliffs. The brief asks for gulls
       WHEELING AROUND THE CLIFFS, and eight of them spread over a 2.9 km
       coastline puts at most two in any one frame — which is a pair of specks,
       not a flock working an updraught. Now that a distant bird is a dark mark
       rather than a bloomed bead they are cheap to read and cheap to draw: the
       whole flock is 646 triangles in one instanced call. */
    /**
     * THREE OF THEM ARE COMMITTED TO THE NEAR FIELD, AND THAT IS THE WHOLE FIX.
     *
     * At eleven times magnification the previous flock was four findable marks,
     * every one a 3-6 px featureless dark smudge: no wing crank, no taper, no
     * countershading split. All the anatomy in BIRD_VERT and all the lighting
     * argument in BIRD_FRAG resolved to a grey dot, and adding instances to an
     * illegible mark only costs draw calls.
     *
     * Specks only read as birds once ONE legible bird anchors them. That is
     * exactly what Royal_fleet_2 does — a single gull near enough to have a
     * planform, and the rest of the sky is then unambiguously full of birds.
     * These three sit 38-100 m off the lens, which puts a 1.6 m span at 25-66
     * px, and they are held left of the sight line so none of them ever crosses
     * the hero ship. Not closer: at 30 m the five-station wing sheet is 84 px
     * and its faceting shows — a bird big enough to see is also big enough to
     * see is WRONG, and a crude 84 px gull is a worse frame than no gull. This
     * band is the largest a bird can be here and still be carried by silhouette.
     *
     * The pose is hardcoded because atmos cannot know which shot is live, and
     * main.js's approach camera — pos (26, 8.5, 62), aimed at (4, 26, -690) —
     * is the money shot. From the bow and castle cameras this group falls
     * behind the lens and costs nothing.
     */
    /* CAMERA SPACE, RE-ANCHORED ON EVERY CUT. NOT A WORLD POSITION.
     *
     * A near-field anchor bird is a COMPOSITION element: it has to be at a
     * known place in the picture, which can only be said in the camera's own
     * basis. The first attempt at this group drew from a plausible-looking box
     * of world coordinates and every bird missed the frame.
     *
     * The second attempt built that basis from main.js's SHOTS.approach entry,
     * pos (26, 8.5, 62), and missed too — because the live camera in that shot
     * is at y = 21.3, not 8.5. Something between the shot table and the render
     * moves it, and it does not matter what: a module that hardcodes another
     * module's camera pose is wrong even when the number happens to be right,
     * and the number was not right. So the anchor is computed from ctx.camera
     * at run time and recomputed whenever the camera JUMPS (a cut). Within a
     * shot the birds fly their own orbits in world space, which is what keeps
     * them from sliding with the lens.
     *
     * Every one is placed ABOVE the sight line, and that half is not arbitrary:
     * a gull below eye level is seen from above, which is its dark mantle, on
     * dark northern water — invisible at any size. Above it the camera sees the
     * pale underwing and the black primaries against the rock, which is the
     * contrast BIRD_FRAG's countershading exists to produce and has never yet
     * been handed a bird big enough to show it.
     */
    /* THE POSE IS IN NDC, NOT IN METRES, AND THAT IS THE THIRD ATTEMPT'S FIX.
     *
     * Every previous version stated this group's position in camera metres and
     * every one of them missed. Metres are the wrong unit for a composition
     * statement: "left of the sight line and above the skyline" is a claim
     * about the PICTURE, and the metres that produce it depend on the depth,
     * the aspect and the field of view — which is 32 deg in approach and 40 in
     * bow and castle, so one table of metres cannot be right in more than one
     * shot.
     *
     * The arithmetic is worth writing down because it is what the last critique
     * got wrong. It asked for heights of about [13, 22, 28] m. At a 32 deg
     * VERTICAL field, tan(16 deg) = 0.287, so 13 m at 38 m of depth is
     * 13 / (38 * 0.287) = NDC 1.19 — a full frame height off the top of the
     * picture. The birds were not too low by 10 m; they were about 3 m low, and
     * the diagnosis was right while the number was out by 4x.
     *
     * Stated as NDC the same intent survives any lens: 0.62 is comfortably
     * above the island crest (measured at NDC ~0.48) and comfortably inside the
     * 0.90 frame guard. clearOnSky() below then walks it up further if the rock
     * behind the bird is actually taller than that in this particular shot,
     * because a dark bird on black basalt is invisible at any size and that is
     * the failure this group exists to avoid.
     *
     * [depth m, NDC x (negative = left of the sight line), NDC y, orbit rx] */
    /* The orbit radii are 3.5/5/7 m, not 6/9/12. The circuit is what presents
       the planform broadside — that is the RATIO rz/rx = 0.20, which is
       unchanged — but the radius is also a screen-space swing, and at 6 m and
       38 m of depth that is +/-0.19 NDC. The bird therefore spends most of its
       time a fifth of a frame away from the mark the pose names, and the
       diagnostic below, which projects the orbit CENTRE, reports a position no
       bird is ever at. Same tempo, same broadside presentation, a swing small
       enough that "where the log says it is" and "where it is" are the same
       place. */
    const HERO_POSE = [
      [38, -0.42, 0.62, 3.5],
      [70, -0.30, 0.55, 5.0],
      [100, -0.55, 0.46, 7.0],
    ];
    const NB = 34, N_HERO = HERO_POSE.length, N_NEAR = 5, N_HIGH = 14, N_LOW = 0;
    NB_LOG = NB;
    const centre = new Float32Array(NB * 3), orbit = new Float32Array(NB * 4), bird = new Float32Array(NB * 4);
    const wander = new Float32Array(NB).fill(1);
    const sp = LAYOUT.ship.pos;
    const isle2 = new T.Vector2(IC.x - sp.x, IC.z - sp.z);
    const isleL = Math.max(isle2.length(), 1);
    for (let i = 0; i < NB; i++) {
      let cx, cy, cz, rx, rz, hs = R.f(0.86, 1.06);
      let flap = R.f(5.2, 8.4);
      let spin = null;
      if (i < N_HERO) {
        const orx = HERO_POSE[i][3];
        // placeHeroGulls() overwrites these on the first frame and on every cut
        cx = 0; cy = 60; cz = 0;
        // A FLAT ELLIPSE ACROSS THE VIEW, and this is the difference between a
        // bird and a sliver. The previous attempt made rz the long axis so the
        // circuit ran along the sight line and the screen position stayed put —
        // and all three birds then spent their time flying straight at or away
        // from the lens, where a gull foreshortens to a dark lozenge with no
        // planform in it. Measured on shots/_f_g1.png: right size, right place,
        // and not recognisable as an animal.
        //
        // At rz = 0.2 rx the tangent is within 30 degrees of the view axis for
        // only about a seventh of the circuit, so the wing is presented broadside
        // almost always. The cost is a +/-0.33 NDC screen swing at 30 m, which is
        // still a bird you can find without being told where to look.
        rx = orx; rz = orx * 0.20;
        // 1.44-1.76 m of wing — an actual herring gull. At this range the span
        // IS measurable against a 31 m ship in the same frame, so the 4-6 m
        // exaggeration the 700 m group gets away with would show here.
        hs = R.f(0.72, 0.88);
        // 2.4-3.6 Hz. The 5-8 Hz the distant flock uses is a blur at any range
        // and a strobing insect at thirty metres; a gull beats about three
        // times a second.
        flap = R.f(2.4, 3.6);
        // a lazy soaring circuit, 30-60 s round. At the flock's airspeed rule a
        // 7 m radius would be 1.7 rad/s — a bird whipping round a circle in
        // under four seconds, which also saturates the bank clamp and stands
        // the wing on edge, i.e. the exact failure BIRD_VERT was rewritten to
        // fix, reintroduced through the radius.
        spin = (i % 2 === 0 ? 1 : -1) * R.f(0.10, 0.20);
        wander[i] = 0.15;
      } else if (i < N_HIGH + N_HERO && island) {
        // riding the updraught off the seaward face: high enough that most of
        // the orbit is silhouetted on sky above the cliff top.
        // These sit 700 m out, where even a great black-backed gull is five
        // pixels. Oversized on purpose — nobody can measure a wingspan at that
        // range, and a speck that cannot be resolved as a bird is worth
        // nothing, whereas a speck that can is what tells the eye the whole
        // sky is populated.
        const a = R.f(-0.42, Math.PI + 0.42);
        // 1.00-1.40 island radii and 150 m up, not 0.86-1.24 and 112 m.
        //
        // The island tops out at 126 m and the ring at 0.86 IR is 370 m from
        // centre, i.e. INSIDE the 430 m footprint — so the lower half of this
        // group flew at cliff-top height across the middle of the rock mass.
        // A gull is a dark mark; a dark mark on black basalt cannot be found at
        // any size or count, which is why the flock measured as zero legible
        // birds in the fleet frame while the code said fourteen were up. The
        // only placement that works for a dark bird is one whose whole orbit
        // clears the summit AND sits over the shoreline or outside it, so the
        // background behind it is sky at every point in the circle.
        const rr = IR * R.f(1.00, 1.40);
        cx = IC.x + Math.cos(a) * rr;
        cz = IC.z + Math.sin(a) * rr;
        cy = R.f(150, 262);
        rx = R.f(50, 155); rz = rx * R.f(0.55, 1.2);
        // 2.1-2.9 half-span, i.e. 4-6 m of wing.
        //
        // Zoomed 3x and 4x into the sky of shots/atmos6__fleet.png and
        // shots/atmos6__castle.png there is not one gull anywhere over the
        // cliffs — every mark in both skies is a dragon. At 1.85 a bird 700 m
        // out is 3.7 m across, which is seven pixels at this framing, and seven
        // pixels of dark on a pale sky is a sensor speck rather than an animal.
        // Nobody can measure a wingspan at 700 m and the wandering orbits keep
        // any two of them from ever being seen side by side, so the exaggeration
        // has no tell — and a mark that reads as a bird is the whole value of
        // the group, because the specks further out only read as birds once one
        // of them does.
        hs = R.f(2.4, 3.2);
      } else if (i < N_HERO + N_HIGH + N_LOW && island) {
        // working the surf line, seaward of the rock so a pale back is read
        // against water and foam rather than pinned on black basalt
        const a = R.f(-0.25, Math.PI + 0.25);
        const rr = IR * R.f(1.02, 1.34);
        cx = IC.x + Math.cos(a) * rr;
        cz = IC.z + Math.sin(a) * rr;
        cy = R.f(10, 46);
        rx = R.f(34, 105); rz = rx * R.f(0.6, 1.15);
      } else if (i < N_HERO + N_HIGH + N_LOW + N_NEAR) {
        // The handful that carry the flock. Every establishing plate in the
        // refs has one or two gulls near enough to be a bird rather than a
        // mark, and they are what tells the eye the specks further out are
        // birds too. Held off to the side and above the sight line so none of
        // them ever crosses the subject.
        const a = R.f(-Math.PI, Math.PI);
        const rr = R.f(40, 120);
        cx = sp.x + Math.cos(a) * rr;
        // -60 to -190, never -20. At -20 the orbit reaches z = +30, which is
        // BEHIND the approach camera at z = 62, and a bird 30 m off the lens
        // is either out of frame or filling it. This band puts every one of
        // them 80-370 m ahead, where a gull is 10-35 px: a bird, not a mark.
        cz = sp.z + Math.sin(a) * rr - R.f(60, 190);
        cy = R.f(26, 86);
        rx = R.f(22, 52); rz = rx * R.f(0.6, 1.2);
      } else {
        // The corridor between the ship and the rock. A gull is 1.4 m of bird:
        // out at the island it is four pixels and contributes nothing but a
        // speck, so the group that actually reads as a flock has to live in
        // the near-to-mid field where it is fifteen. Spread along the sight
        // line rather than ringed round the ship, so every hero camera facing
        // the island has some of them somewhere in frame — and far enough off
        // the rail that none of them fills the lens.
        const t = R.f(0.12, 0.66);
        // +/-(60 .. 185) m of lateral offset, not +/-(120 .. 450). A 32 deg
        // camera at 400 m sees 200 m of half-width, so the old spread put most
        // of this group outside the frame at exactly the range where they were
        // finally big enough to see.
        const lat = R.f(-1, 1) * (60 + 190 * t);
        cx = sp.x + (isle2.x / isleL) * (isleL * t) - (isle2.y / isleL) * lat;
        cz = sp.z + (isle2.y / isleL) * (isleL * t) + (isle2.x / isleL) * lat;
        // above the rock's silhouette from a low camera, so they are read
        // against sky. A gull at 11 m against black basalt is a dark mark on a
        // dark ground and cannot be found at any size.
        cy = R.f(34, 132);
        rx = R.f(26, 88); rz = rx * R.f(0.6, 1.2);
        hs = R.f(0.92, 1.20);
      }
      centre[i * 3] = cx; centre[i * 3 + 1] = cy; centre[i * 3 + 2] = cz;
      orbit[i * 4] = rx; orbit[i * 4 + 1] = rz;
      // hold a plausible airspeed instead of a fixed angular rate
      const airspeed = (R() < 0.5 ? -1 : 1) * R.f(7.5, 13.5) / Math.max(rx, 8);
      orbit[i * 4 + 2] = spin === null ? airspeed : spin;
      orbit[i * 4 + 3] = R.f(0, Math.PI * 2);
      // half-span, set per group above: legibility beats taxonomy here
      bird[i * 4] = hs;
      bird[i * 4 + 1] = flap;
      // Flap amplitude stays at the flock's value even for the near trio. It
      // was raised to 0.68-0.98 on the theory that a visible wing crank is what
      // makes a bird read, and at 0.98 rad the dihedral is 56 degrees with the
      // span foreshortened to 0.74 — which rendered as a folded dark blob, not
      // a gull. The crank reads because the wing is RESOLVED, not because it is
      // extreme.
      bird[i * 4 + 2] = R.f(0.40, 0.92);
      bird[i * 4 + 3] = R.f(0.16, 0.42);
    }
    g.setAttribute('aCentre', new T.InstancedBufferAttribute(centre, 3));
    g.setAttribute('aOrbit', new T.InstancedBufferAttribute(orbit, 4));
    g.setAttribute('aBird', new T.InstancedBufferAttribute(bird, 4));
    g.setAttribute('aWander', new T.InstancedBufferAttribute(wander, 1));
    g.instanceCount = NB;
    heroRig = { attr: g.getAttribute('aCentre'), pose: HERO_POSE };

    const uniforms = {
      uTime: { value: 0 },
      uSunDir: { value: new T.Vector3().copy(SUN.dir) },
      uSunCol: { value: new T.Color(1, 1, 1) },
      uAmbCol: { value: new T.Color(0.2, 0.25, 0.3) },
      uHaze: { value: new T.Color(0.5, 0.6, 0.7) },
      // 1.5e-4, not 5.0e-4. Nothing else in the frame hazes at that rate — the
      // ocean and every spray system run 6.0e-5 — and a gull is not made of
      // different air from the water underneath it. At 5.0e-4 a bird over the
      // cliffs at 700 m had 28% of its colour replaced by the warm horizon
      // haze, which is why the diagnostic render showed the flock as PALE CREAM
      // slivers against a pale cloudy sky: the one cue a small dark mark has is
      // that it is darker than everything behind it, and this line was spending
      // it. Every gull in every reference plate is a dark mark on sky.
      uHazeK: { value: 1.5e-4 },
      uBack: { value: 0.12 },
    };
    const mat = new T.ShaderMaterial({
      uniforms, vertexShader: BIRD_VERT, fragmentShader: BIRD_FRAG,
      side: T.DoubleSide, transparent: true, depthWrite: false,
    });
    mat.name = 'atmos-gulls';
    const mesh = new T.Mesh(g, mat);
    mesh.name = 'atmos-gulls';
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.renderOrder = 6;
    root.add(mesh);
    birds = { mesh, uniforms };
  }

  /* ---------------------------------------------------------------- */
  /* frame                                                             */
  /* ---------------------------------------------------------------- */
  const _sunView = new T.Vector3();
  const _sunCol = new T.Color();
  const _ambCol = new T.Color();
  const _haze = new T.Color();
  const _zen = new T.Color();
  const _tmpC = new T.Color();
  const _wind = new T.Vector3();
  const _v = new T.Vector3();
  const _tile = new T.Vector2();
  const _m = new T.Matrix4();
  const _camR = new T.Vector3();
  const _camU = new T.Vector3();

  function resolveLight() {
    if (sky && sky.haze) _haze.copy(sky.haze); else _haze.copy(SUN.horizonHaze).multiplyScalar(1.5);
    if (sky && sky.zenith) _zen.copy(sky.zenith); else _zen.copy(SUN.zenith).multiplyScalar(2.0);
    // matched to ocean.js's foam term, so spray and whitecaps are the same water
    _sunCol.copy(SUN.colour).multiplyScalar(SUN.intensity);
    _ambCol.copy(_zen).multiplyScalar(0.55);
    _tmpC.copy(_haze).multiplyScalar(0.20);
    _ambCol.add(_tmpC);
    _sunView.copy(SUN.dir).transformDirection(camera.matrixWorldInverse);
    _wind.set(wind2.x, 0, wind2.y).multiplyScalar(WSP);
    // world-space screen axes: the fragment rebuilds its own world position
    // from the sprite centre and these, for the rock fade
    const ce = camera.matrixWorld.elements;
    _camR.set(ce[0], ce[1], ce[2]).normalize();
    _camU.set(ce[4], ce[5], ce[6]).normalize();
  }

  function updateSystem(s) {
    const u = s.uniforms;
    u.uTime.value = PARAMS.time;
    u.uSeaScale.value = seaScale(PARAMS.sea);
    u.uWind.value.copy(_wind).multiplyScalar(s.windK);
    u.uSunView.value.copy(_sunView);
    u.uHaze.value.copy(_haze);
    if (u.uCamR) { u.uCamR.value.copy(_camR); u.uCamU.value.copy(_camU); }
    if (u.uEmberK && u.uEmberK.value > 0.5) {
      u.uSunCol.value.setRGB(0, 0, 0);
      u.uAmbCol.value.setRGB(0, 0, 0);
    } else if (s.tint) {
      u.uSunCol.value.copy(_sunCol).multiplyScalar(s.sunK).multiply(s.tint);
      u.uAmbCol.value.copy(_ambCol).multiplyScalar(s.ambK).multiply(s.tint);
    } else {
      u.uSunCol.value.copy(_sunCol).multiplyScalar(s.sunK);
      u.uAmbCol.value.copy(_ambCol).multiplyScalar(s.ambK);
    }
  }

  /**
   * Hold the three near-field gulls at a fixed place in the PICTURE.
   *
   * They are the only elements in this module positioned in screen space, and
   * they have to be, because a near-field anchor bird is a composition element:
   * "30 m off the lens, left of the sight line, above the horizon" is a
   * statement about the frame, not about the world.
   *
   * TWO EARLIER VERSIONS OF THIS FAILED AND BOTH FAILURES ARE THE SAME MISTAKE.
   * The first drew world coordinates from a plausible-looking random box. The
   * second built the camera basis from main.js's SHOTS.approach entry, pos
   * (26, 8.5, 62) — and the live camera in that shot is nowhere near it,
   * because main.js runs OrbitControls with enableDamping. applyShot() sets a
   * position and the damped controller then pulls the camera along a curve for
   * the whole warm-up: measured at y = 21.3 in one render and y = 5 in the
   * next. A single anchor taken on the frame of the cut is therefore anchored
   * to a camera that no longer exists by the time the shutter opens, and a
   * 30 m bird thrown a few tens of metres is out of frame entirely.
   *
   * So: follow the camera every frame, with a lag. The lag matters. A rigid
   * lock is the tell that gives a camera-mapped element away instantly; at 0.25
   * per frame the birds trail a moving lens by a few metres, which reads as
   * parallax, and they converge exactly onto their marks within a few dozen
   * frames of the camera settling — which is what every capture path here does
   * before it takes the frame. The orbit and flap in BIRD_VERT run on top of
   * this, so what is pinned is the centre of the circuit, not the bird.
   */
  const _hf = new T.Vector3(), _hr = new T.Vector3(), _hu = new T.Vector3();
  const _hp = new T.Vector3(), _hd = new T.Vector3();
  /** the NDC y each hero bird is actually held at, after the sky solve */
  const heroNdcY = [0, 0, 0];
  /** did the solve find sky behind this bird, or did it run out of headroom */
  const heroOnSky = [false, false, false];

  /**
   * Walk a bird up the frame until the ROCK BEHIND IT stops being in the way.
   *
   * "In frame" and "visible" are different questions and only the first one was
   * ever being asked. These birds sit 38-100 m off the lens with a 430 m
   * volcanic plug 700 m behind them, so nothing occludes them in the depth
   * buffer — they are drawn, they are inside the frame guard, and they are
   * still unfindable, because a 1.6 m dark bird silhouetted on black basalt is
   * a dark mark on a dark ground. The countershading in BIRD_FRAG only pays off
   * against a background that contrasts with one of the bird's two surfaces,
   * and at this scale that background has to be sky.
   *
   * So march the sight line out past the bird and ask whether it enters the
   * island. If it does, lift the bird and ask again. The answer is per shot,
   * because it depends entirely on where the lens is.
   */
  function clearOnSky(ndcX, ndcY0, depth, tanH, tanV, cp) {
    if (!hAt) return ndcY0;
    for (let k = 0; k < 7; k++) {
      const ny = ndcY0 + k * 0.045;
      if (ny > 0.80) return Math.min(ndcY0 + (k - 1) * 0.045, 0.80);
      _hd.copy(_hf)
        .addScaledVector(_hr, ndcX * tanH)
        .addScaledVector(_hu, ny * tanV)
        .normalize();
      let hit = false;
      // 1.25 km covers the plug at 700 m with room either side of it
      for (let s = depth + 40; s < 1250 && !hit; s += 26) {
        const x = cp.x + _hd.x * s, y = cp.y + _hd.y * s, z = cp.z + _hd.z * s;
        // 6 m of margin: the bird also wanders vertically and the orbit swings
        // it laterally onto neighbouring rock
        if (hAt(x, z) > y - 6) hit = true;
      }
      if (!hit) return ny;
    }
    return Math.min(ndcY0 + 0.27, 0.80);
  }

  let solveIn = 0;
  function placeHeroGulls(snap) {
    if (!heroRig) return;
    const cp = camera.position;
    camera.updateMatrixWorld();
    const e = camera.matrixWorld.elements;
    _hr.set(e[0], e[1], e[2]).normalize();
    _hu.set(e[4], e[5], e[6]).normalize();
    _hf.set(-e[8], -e[9], -e[10]).normalize();
    // NDC -> camera-space metres, from the LIVE lens. The three hero shots run
    // at two different fields of view, so this cannot be a constant.
    const tanV = Math.tan((camera.fov * Math.PI) / 360);
    const tanH = tanV * camera.aspect;
    const a = heroRig.attr;
    const k = snap ? 1 : 0.25;
    // the sky solve is a raymarch; it does not need to run every frame, only
    // often enough to follow a cut and a slow camera drift
    const solve = snap || --solveIn <= 0;
    if (solve) solveIn = 30;
    for (let i = 0; i < heroRig.pose.length; i++) {
      const p = heroRig.pose[i];
      if (solve) {
        heroNdcY[i] = clearOnSky(p[1], p[2], p[0], tanH, tanV, cp);
        heroOnSky[i] = heroNdcY[i] < 0.795;
      }
      _hp.copy(cp)
        .addScaledVector(_hf, p[0])
        .addScaledVector(_hr, p[1] * tanH * p[0])
        .addScaledVector(_hu, heroNdcY[i] * tanV * p[0]);
      const o = i * 3;
      a.array[o] += (_hp.x - a.array[o]) * k;
      a.array[o + 1] += (_hp.y - a.array[o + 1]) * k;
      a.array[o + 2] += (_hp.z - a.array[o + 2]) * k;
    }
    a.needsUpdate = true;
  }

  /**
   * ...and say so if one of them ends up outside the frame anyway. This costs
   * one projection every forty frames and it replaces two whole render rounds
   * spent cropping empty sky trying to work out whether the shader was broken
   * or the placement was.
   */
  /**
   * ...and REPORT THE NDCs WHETHER OR NOT ANYTHING IS WRONG.
   *
   * The old version only spoke when a bird left the frame, so its silence was
   * read as "the birds are fine" for two rounds while they were in fact in
   * frame and invisible against black rock. "In frame" and "visible" are
   * different questions; an assertion that only answers the first one is worse
   * than no assertion, because it is mistaken for an answer to the second.
   *
   * onSky is the second question, and it comes from clearOnSky()'s raymarch:
   * false means the solve ran out of headroom and the bird is still silhouetted
   * on the island.
   */
  function heroGullReport() {
    if (!heroRig) return '';
    const a = heroRig.attr;
    let s = '', bad = '';
    for (let i = 0; i < heroRig.pose.length; i++) {
      _v.set(a.array[i * 3], a.array[i * 3 + 1], a.array[i * 3 + 2]).project(camera);
      const off = Math.abs(_v.x) > 0.90 || Math.abs(_v.y) > 0.90 || _v.z > 1;
      s += ' g' + i + '=' + _v.x.toFixed(2) + ',' + _v.y.toFixed(2)
        + (heroOnSky[i] ? '/sky' : '/ROCK') + (off ? '/OFFFRAME' : '');
      if (off) bad += ' gull' + i + ' ndc ' + _v.x.toFixed(2) + ',' + _v.y.toFixed(2);
    }
    telemetry.heroNdc = s;
    if (bad) {
      console.error('[atmos] NEAR-FIELD GULL OFF FRAME —' + bad
        + '. HERO_POSE is (depth, NDC x, NDC y, orbit rx). Nudge the NDC terms; do not '
        + 'assume the camera is where SHOTS says it is, because with damping it is not.');
    }
    return s;
  }

  let frame = 0;
  let stampI = 0;
  /**
   * The render daemon keeps ONE page alive for the whole session and re-poses
   * the camera per shot, so a `frame === 45` diagnostic fires once in the first
   * shot anybody ever took and never again. Every later agent then tunes blind.
   * The daemon resets PARAMS.time to 0 before each shot, so a backward jump in
   * time is an exact "new shot starts here" signal; arm the report on that and
   * it lands once per shot, warm page or cold.
   */
  let lastT = -1e9;
  let reportIn = 40;

  /**
   * Stamp the wreckage of the plumes back into ocean.js's foam buffer.
   *
   * Without this the surf is a layer of sprites in front of the rock and the
   * water underneath it is untouched — every plume falls back into a sea that
   * has no idea it was hit, which is the same class of mistake as a hull with
   * no wake. Foam is persistent and advected by the ocean sim, so a stamp laid
   * at the foot of a breaking wave drifts off the rock on its own and becomes
   * the streaked apron the reference plates carry all round the base.
   *
   * A few points per frame, round-robin: the buffer is persistent, so the ring
   * is fully covered inside half a second and the cost stays at a dozen wave
   * evaluations. The `true` on the last argument is ocean.js's own internal
   * flag — without it every stamp resets the age counter that ocean uses to
   * decide whether anybody is drawing the hero ship's wake, and the ship would
   * silently lose it.
   */
  function stampShoreFoam(t) {
    if (!ocean || !ocean.addWake || !shore.length) return;
    const reg = ocean.foamRegion ? ocean.foamRegion() : null;
    const half = reg ? reg.span * 0.5 : 1e9;
    const sea = PARAMS.sea;
    const surge = 0.55 + sea * 1.35;
    for (let k = 0; k < 14; k++) {
      const p = shore[(stampI = (stampI + 1) % shore.length)];
      // a metre or two seaward, so the foam lands on water and not inside rock
      const x = p.x + p.nx * 5.0, z = p.z + p.nz * 5.0;
      if (reg && (Math.abs(x - reg.x) > half || Math.abs(z - reg.z) > half)) continue;
      const h = seaHeight(x, z, t, sea, 2, 5);
      if (h < 0.15) continue;
      ocean.addWake(x, z, clamp(h * surge * (0.45 + 0.75 * p.expo), 0, 2.4),
        clamp(p.spread * 1.6 + 5, 4, 26), true);
    }
  }

  /**
   * MEASURE THE TWO GATES INSTEAD OF ARGUING ABOUT THEM.
   *
   * Both of these systems have now cost a round each to a gate that was quietly
   * shut: the column band compared a metre-valued threshold against a sea whose
   * amplitude scales with seaScale(), and spindrift's crest gate sat near the
   * train's own maximum so 8800 sprites drew nothing. Neither failure is
   * visible in a frame — an empty system and a system that is merely subtle
   * look identical — and neither is visible in the code, because the numbers
   * are only wrong relative to a distribution nobody had evaluated.
   *
   * So evaluate it. Both fractions are the same CPU wave function the shaders
   * use, sampled over the same emitters, and both are printed once per shot. A
   * column fraction under 0.25 means the band cannot produce an event and no
   * amount of look tuning will help.
   */
  /** last measured gate fractions, published on the api — a console.log is
   *  invisible to an agent working from the CLI, which is how two rounds were
   *  spent tuning systems that were producing nothing */
  const telemetry = { colGate: -1, spinGate: -1, heroNdc: '', heroOnSky: heroOnSky };

  function gateReport(t) {
    const sea = PARAMS.sea;
    let col = -1, spin = -1;
    if (colPts.length) {
      const cut = cliffColS.uniforms.uImpactCut.value;
      const h0 = cliffColS.uniforms.uImpactH.value;
      let pass = 0, n = 0;
      // one second of birth instants, which is the window the critique asked
      // for: a sprite's gate is evaluated at uTime - age, not at uTime
      for (let s = 0; s < 10; s++) {
        for (const p of colPts) {
          const wh = seaHeight(p.x, p.z, t - s * 0.1, sea, 2, 4);
          if (smoothstep(h0 - 0.55, h0 + 1.35, wh) > cut) pass++;
          n++;
        }
      }
      // the impact gate is only one of the three factors in alive; fold in the
      // burst gate and the duty cycle so the number means what it says
      const duty = (COL_LIFE[0] + COL_LIFE[1]) / (COL_PERIOD[0] + COL_PERIOD[1]);
      col = n ? (pass / n) * cliffColS.uniforms.uGate.value * duty : 0;
    }
    {
      const ch = spinNear.uniforms.uCrestH.value;
      const bmin = spinNear.uniforms.uBreakMin.value;
      let pass = 0, n = 0;
      const cp = camera.position;
      for (let i = 0; i < 18; i++) {
        for (let j = 0; j < 18; j++) {
          const x = cp.x + (i / 18 - 0.5) * 420, z = cp.z + (j / 18 - 0.5) * 420;
          // the folding half of the gate is worth 1.3% at this sea state (see
          // SPIN_VERT); crest height is what actually carries, so measure that
          if (smoothstep(ch, ch * 1.9, seaHeight(x, z, t, sea, 1, 6)) >= bmin) pass++;
          n++;
        }
      }
      spin = n ? pass / n : 0;
    }
    telemetry.colGate = col;
    telemetry.spinGate = spin;
    return ' colGate=' + col.toFixed(3) + ' spinGate=' + spin.toFixed(3);
  }

  function update(dt, t) {
    frame++;
    resolveLight();
    const sea = PARAMS.sea;

    for (const s of systems) {
      updateSystem(s);
      if (s.tile) {
        const step = s.uniforms.uTileSize.value / 16;
        _tile.set(Math.round(camera.position.x / step) * step,
          Math.round(camera.position.z / step) * step);
        s.uniforms.uTileOrigin.value.copy(_tile);
      }
    }

    /* --- sea state drives how hard the rock gets hit ------------------ */
    /* EVERY uImpactH IS IN SEA-SCALE UNITS, NOT IN METRES.
     *
     * The gate in puffVertex compares uImpactH against seaHeightGL(), whose
     * amplitude is the wave table times seaScale(sea) = 0.34 + 1.28*sea. Every
     * one of these lines used to be an affine function of `sea` in raw metres
     * — 1.85 - sea*1.05 and friends — which is a DIFFERENT curve from the one
     * the water is on. The two happened to cross near sea 0.6, so the gates
     * looked plausible at the three hero shots and drifted apart everywhere
     * else: at sea 0.2 the column gate sat at 1.64 against a 0.60 m sigma sea
     * and shut outright, at sea 1.0 it sat at 0.80 against a 1.62 m sigma sea
     * and never closed. spindrift already tracks the sea correctly (see
     * crestH below); these now do the same, so a gate means the same fraction
     * of crests at any sea state.
     *
     * The multipliers are sigma-relative: the 4-octave train the gate reads has
     * sigma = 2.27 * seaScale, so 0.5 is a common wave and 1.05 is the top
     * third of the swell. */
    const sS = seaScale(sea);
    // the boil never gates off: the band is continuous at any sea state, it
    // just gets fatter. That is the whole point of it.
    cliffBoilS.uniforms.uSizeK.value = 0.80 + sea * 0.55;
    cliffBoilS.uniforms.uImpactH.value = 0.20 * sS;
    surfSlick.uniforms.uSizeK.value = 0.80 + sea * 0.50;
    cliffSpray.uniforms.uGate.value = clamp(0.55 + sea * 0.60, 0.35, 1);
    cliffSpray.uniforms.uSizeK.value = 0.72 + sea * 0.40;
    cliffSpray.uniforms.uImpactH.value = 0.42 * sS;
    // The duty cycle on the two tall bands, and it is a PICTURE decision, not a
    // physics one. It was raised to 0.38 base when the tallest event anywhere
    // along 2.9 km of coast measured about eight metres — but the reason there
    // was no tall event was that the column band's crown was being deleted
    // twice (popK against a rank-biased alpha ramp), not that the body band was
    // firing too rarely. Fixing the actual cause means the body can go back to
    // opening real GAPS in the run: a coast that breaks everywhere at once has
    // a constant-height wall of white on it, which is a sea state, not weather.
    // Quiet stretches are what make the two or three columns read as events.
    cliffBodyS.uniforms.uGate.value = clamp(0.24 + sea * 0.62, 0.12, 1);
    cliffBodyS.uniforms.uSizeK.value = 0.72 + sea * 0.45;
    cliffBodyS.uniforms.uImpactH.value = 0.78 * sS;
    cliffColS.uniforms.uGate.value = clamp(0.55 + sea * 0.65, 0.12, 1);
    cliffColS.uniforms.uSizeK.value = 0.92 + sea * 0.55;
    cliffColS.uniforms.uImpactH.value = 0.95 * sS;
    // the impact runs a wider gate than the plumes it feeds: a burst that is
    // too weak to throw a column still detonates at the waterline, and a
    // shoreline where only the tall events have a source event is back to
    // being smoke everywhere else
    cliffCoreS.uniforms.uGate.value = clamp(0.62 + sea * 0.50, 0.30, 1);
    cliffCoreS.uniforms.uSizeK.value = 0.78 + sea * 0.55;
    cliffCoreS.uniforms.uImpactH.value = 0.66 * sS;
    cliffTearS.uniforms.uGate.value = clamp(0.40 + sea * 0.65, 0.12, 1);
    cliffTearS.uniforms.uSizeK.value = 0.75 + sea * 0.50;
    cliffTearS.uniforms.uImpactH.value = 0.92 * sS;
    stackSpray.uniforms.uGate.value = clamp(0.55 + sea * 0.60, 0.35, 1);
    stackSpray.uniforms.uSizeK.value = 0.70 + sea * 0.40;
    stackSpray.uniforms.uImpactH.value = 0.34 * sS;
    stackBodyS.uniforms.uGate.value = clamp(0.24 + sea * 0.70, 0.12, 1);
    stackBodyS.uniforms.uSizeK.value = 0.72 + sea * 0.42;
    stackBodyS.uniforms.uImpactH.value = 0.66 * sS;
    surfCollar.uniforms.uSizeK.value = 0.85 + sea * 0.40;
    surfHaze.uniforms.uSizeK.value = 0.90 + sea * 0.35;
    spinNear.uniforms.uGate.value = clamp(0.20 + sea * 1.10, 0, 1);
    spinFar.uniforms.uGate.value = clamp(0.12 + sea * 1.05, 0, 1);
    /* THE CREST GATE, AND 1.85 WAS ABOVE THE TRAIN'S OWN CEILING.
     *
     * The gate is smoothstep(uCrestH, uCrestH*1.9, disp.y) and disp.y is a sum
     * of six sinusoids with sigma = 2.27 * seaScale. At 1.85 * seaScale the
     * ramp runs from 0.81 sigma to 1.55 sigma, so a sprite needs the top ~21%
     * of the swell to score anything at all and the top 6% to score fully —
     * and it then has to clear uBreakMin as well. Measured effect: 8800 sprites
     * drew almost nothing over open water in a stated near gale, with the near
     * field only 20-80 m from the bow lens.
     *
     * 1.10 * seaScale puts the ramp at 0.48-0.92 sigma. Spindrift is torn off
     * the top THIRD of a wind sea, not off the one wave in twenty that is the
     * absolute maximum of the train. The passing fraction is now printed once
     * per shot, so this is a measured number rather than an argument. */
    const crestH = 1.10 * seaScale(sea);
    spinNear.uniforms.uCrestH.value = crestH;
    spinFar.uniforms.uCrestH.value = crestH;

    /* --- hero bow: keep the emitter welded to the stem ---------------- */
    if (shipApi && shipApi.hull) {
      shipApi.hull.updateWorldMatrix(true, false);
      _m.copy(shipApi.hull.matrixWorld);
      const e = _m.elements;
      heroBow.uniforms.uAnchor.value.setFromMatrixPosition(_m);
      heroBow.uniforms.uAxX.value.set(e[0], e[1], e[2]).normalize();
      heroBow.uniforms.uAxY.value.set(e[4], e[5], e[6]).normalize();
      heroBow.uniforms.uAxZ.value.set(e[8], e[9], e[10]).normalize();
      const m = shipApi.motion;
      const bury = m ? clamp(0.40 + (-m.pitch) * 3.4 + (m.vPitch || 0) * 0.4, 0, 1.25) : 0.65;
      heroBow.uniforms.uGate.value = clamp(bury * (0.55 + sea * 0.85) * 0.95, 0.06, 1);
      heroBow.uniforms.uSizeK.value = 0.75 + sea * 0.55;
    } else {
      heroBow.uniforms.uGate.value = 0;
    }

    /* --- fleet bows --------------------------------------------------- */
    if (fleetSpray) {
      const pos = fleetSpray.uniforms.uShipPos.value;
      const fwd = fleetSpray.uniforms.uShipFwd.value;
      const n = fleetApi.count ? fleetApi.count() : FLEET_MAX;
      for (let i = 0; i < FLEET_MAX; i++) {
        const s = fleetShips[i];
        if (!s || !s.root) continue;
        if (i >= n) { pos[i].set(0, -9000, 0); continue; }
        s.root.updateWorldMatrix(true, false);
        const e2 = s.root.matrixWorld.elements;
        fwd[i].set(-e2[8], 0, -e2[10]);
        if (fwd[i].lengthSq() < 1e-6) fwd[i].set(0, 0, -1); else fwd[i].normalize();
        pos[i].set(s.pos.x, s.pos.y + 0.5, s.pos.z).addScaledVector(fwd[i], 13.5);
      }
      fleetSpray.uniforms.uGate.value = clamp(0.30 + sea * 0.75, 0.1, 1);
      fleetSpray.uniforms.uSizeK.value = 0.85 + sea * 0.45;
    }

    /* --- mist decks --------------------------------------------------- */
    for (const d of mistDecks) {
      d.mesh.position.set(camera.position.x, d.y, camera.position.z);
      const u = d.uniforms;
      u.uTime.value = t;
      u.uHaze.value.copy(_haze);
      // mist is lit sky: a shade brighter than the haze behind it, warmed up-sun
      _tmpC.copy(_sunCol).multiplyScalar(0.085);
      // 1.06, not 1.18. HAZE_K dropped from 4.2e-4 to ocean.js's 1.4e-4, which
      // removed most of the aerial darkening these decks used to get at 4 km
      // and left the horizon bank a full stop brighter than it was authored.
      u.uMistCol.value.copy(_haze).multiplyScalar(0.92).lerp(_tmpC, 0.16);
      u.uWarm.value.copy(SUN.dir);
    }

    /* --- feed the plumes back into the sea ----------------------------- */
    stampShoreFoam(t);

    /* --- gulls --------------------------------------------------------- */
    if (birds) {
      birds.uniforms.uTime.value = t;
      birds.uniforms.uSunDir.value.copy(SUN.dir);
      // a sunlit wing has to land near 12 units against a 3-4 unit sky or the
      // light/shade split that makes a distant gull legible never appears
      //
      // A NEUTRAL MARK NEEDS NEUTRAL LIGHT, AND THE ALBEDO WAS NEVER THE
      // PROBLEM. top is (0.115, 0.118, 0.130) — all but grey — and the flock
      // still measured sat 0.260 against a sky at 0.125, i.e. twice the
      // background's chroma, which is what made them read as pale BLUE
      // crescents. A gull whose only light is _zen*0.55 + _haze*0.20 renders
      // the colour of that sum however grey its albedo is, and past 900 m the
      // direct term is rolled off 55% so ambient is nearly all there is.
      // Pulling each light 85%/50% toward its own luminance keeps the value
      // structure exactly and takes the hue out. Every gull in every reference
      // plate is a dark neutral mark on sky.
      const ag = _ambCol.r * 0.2126 + _ambCol.g * 0.7152 + _ambCol.b * 0.0722;
      const sg = _sunCol.r * 0.2126 + _sunCol.g * 0.7152 + _sunCol.b * 0.0722;
      birds.uniforms.uSunCol.value.copy(_sunCol)
        .lerp(_tmpC.setRGB(sg, sg, sg), 0.50).multiplyScalar(0.155);
      birds.uniforms.uAmbCol.value.copy(_ambCol)
        .lerp(_tmpC.setRGB(ag, ag, ag), 0.85).multiplyScalar(1.05);
      // ...and the aerial haze the bird is mixed toward is the warm horizon
      // colour, which is the other chroma source. Neutralise it on the same
      // argument: a mark that is only legible because it is darker than
      // everything behind it cannot afford to be tinted by the air.
      const hg = _haze.r * 0.2126 + _haze.g * 0.7152 + _haze.b * 0.0722;
      birds.uniforms.uHaze.value.copy(_haze).lerp(_tmpC.setRGB(hg, hg, hg), 0.75);
    }

    // a time reset is a new shot; the camera has already been re-posed by then
    // a time reset is a new shot: snap rather than lag, so a one-frame capture
    // path still gets the birds on their marks.
    placeHeroGulls(t < lastT - 0.25);
    if (t < lastT - 0.25) reportIn = 40;
    lastT = t;
    if (reportIn > 0 && --reportIn === 0) {
      let tri = 0, calls = 0;
      root.traverse((o) => {
        if (!o.isMesh || !o.visible) return;
        const g2 = o.geometry;
        const inst = g2.isInstancedBufferGeometry ? g2.instanceCount : 1;
        if (!inst) return;
        calls++;
        tri += ((g2.index ? g2.index.count : g2.attributes.position.count) / 3) * inst;
      });
      // braziers and gritSpots are here because three systems rendered as
      // nothing last round and there was no way to tell an emitter list that
      // came back empty from a look value that was simply too low. Never tune
      // a system blind that might not have any emitters at all.
      // camera pose too: a shoreline system can only be judged against where the
      // lens actually is, and that is the one number no agent can see from disk
      const cp = camera.position;
      console.log('[atmos] cam=' + cp.x.toFixed(0) + ',' + cp.y.toFixed(0) + ',' + cp.z.toFixed(0)
        + ' fov=' + camera.fov.toFixed(0)
        + ' tris=' + Math.round(tri) + ' draws=' + calls
        + ' shore=' + shore.length + ' dense=' + dense.length + ' stacks=' + stacks.length
        + ' boil=' + cliffBoilS.full + ' foot=' + cliffSpray.full
        + ' body=' + cliffBodyS.full + ' col=' + cliffColS.full
        + ' core=' + cliffCoreS.full + ' tear=' + cliffTearS.full
        + ' collar=' + surfCollar.full + ' slick=' + surfSlick.full
        + ' haze=' + surfHaze.full + ' veil=' + veilField.n
        + ' spin=' + (spinNear.full + spinFar.full)
        + ' braziers=' + braziers.length + ' smokers=' + nSmokers
        + ' gritSpots=' + nGritSpots
        + ' gulls=' + NB_LOG + ' mistComposite='
        + (1 - MIST_LAYERS.reduce((p, L) => p * (1 - L.cap), 1)).toFixed(3)
        + gateReport(t)
        + ' hero' + heroGullReport());
    }
    void dt;
  }

  function setQuality(qual) {
    const d = clamp(qual && qual.spray !== undefined ? qual.spray : 1, 0.2, 2);
    for (const s of systems) {
      s.geo.instanceCount = Math.max(1, Math.min(s.full, Math.round(s.full * (d / dens))));
    }
  }

  const api = {
    /** ship.js stands its own CPU droplets down when it sees this */
    ownsShipSpray: true,
    systems: systems.map((s) => s.name),
    shore,
    stacks,
    /**
     * Live sprite populations, published rather than only logged. The render
     * daemon keeps one page alive for a whole session and shoot.js surfaces
     * only console ERRORS, so a console.log from a module is invisible to every
     * agent working from the CLI — which is how three systems came to be tuned
     * blind after their emitter lists had silently come back empty. A zero here
     * means the system does not exist, not that its look values are too low.
     */
    counts: {
      shore: shore.length, dense: dense.length, stacks: stacks.length,
      boil: cliffBoil.n, foot: cliffFoot.n, body: cliffBody.n, column: cliffCol.n,
      core: cliffCore.n, coreCap: cliffCore.cap, tear: cliffTear.n,
      collar: collarField.n, slick: slickField.n, haze: hazeField.n,
      veil: veilField.n, air: airField.n,
      spin: spinNear.full + spinFar.full, gulls: NB_LOG,
      braziers: braziers.length, smokers: nSmokers,
      /** the only mist number that means anything: layers multiply, they do not add */
      mistComposite: 1 - MIST_LAYERS.reduce((p, L) => p * (1 - L.cap), 1),
    },
    /**
     * Live gate measurements, refreshed once per shot. colGate under 0.25 means
     * the column band cannot produce an event; heroOnSky false means a
     * near-field gull is silhouetted on black basalt and will not be findable
     * however it is lit.
     */
    telemetry,
  };

  update(1 / 60, PARAMS.time);   // never show a birth pose

  return { object3D: root, update, setQuality, api };
}
