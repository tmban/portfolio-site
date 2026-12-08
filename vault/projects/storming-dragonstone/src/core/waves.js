/**
 * THE authoritative sea surface.
 *
 * One Gerstner wave train, defined once, emitted BOTH as JavaScript (for
 * buoyancy, spray spawn points, wake attachment) and as a GLSL chunk (for the
 * ocean vertex shader). They cannot drift apart, so hulls never float above or
 * sink through their own water.
 *
 * GLSL provided:
 *   vec3 gerstner(vec2 p, float t, float sea, out vec3 nrm, out float jacobian)
 *   float seaHeight(vec2 p, float t, float sea)
 */
import * as THREE from 'three';
import { PARAMS } from './params.js';

/**
 * Wave train. Directions are spread around the prevailing wind so the sea reads
 * as a real fetch-limited swell rather than a tiling sine grid.
 *   L = wavelength (m), A = amplitude (m), s = phase speed scale, q = sharpness
 */
export const WAVES = [
  { L: 173.0, A: 2.55, s: 1.00, q: 0.72, dir: [0.98, -0.20] },
  { L: 101.0, A: 1.62, s: 1.07, q: 0.78, dir: [0.80, -0.60] },
  { L: 61.0,  A: 0.95, s: 1.13, q: 0.84, dir: [0.99, 0.14] },
  { L: 37.0,  A: 0.56, s: 1.21, q: 0.88, dir: [0.62, -0.78] },
  { L: 21.5,  A: 0.30, s: 1.31, q: 0.90, dir: [0.93, 0.37] },
  { L: 12.3,  A: 0.155, s: 1.44, q: 0.92, dir: [0.45, -0.89] },
  { L: 7.1,   A: 0.082, s: 1.58, q: 0.94, dir: [0.99, -0.06] },
  { L: 4.05,  A: 0.041, s: 1.74, q: 0.95, dir: [0.71, 0.70] },
];

const G = 9.81;
/** deep-water dispersion: omega = sqrt(g * k) */
const omegaFor = (L) => Math.sqrt((G * 2 * Math.PI) / L);

/** flat float array for the shader: [dx, dz, k, A, omega, Q, 0, 0] per wave */
export function waveUniformArray() {
  const out = [];
  for (const w of WAVES) {
    const d = new THREE.Vector2(w.dir[0], w.dir[1]).normalize();
    const k = (2 * Math.PI) / w.L;
    out.push(new THREE.Vector4(d.x, d.y, k, w.A));
    out.push(new THREE.Vector4(omegaFor(w.L) * w.s, w.q, 0, 0));
  }
  return out;
}

/** amplitude scale for the current sea state; short waves grow fastest */
export function seaScale(sea = PARAMS.sea) {
  return 0.34 + sea * 1.28;
}

/* ------------------------------------------------------------------ */
/* CPU evaluation — identical maths to the GLSL below                   */
/* ------------------------------------------------------------------ */
const _p = new THREE.Vector3();
const _n = new THREE.Vector3();

/**
 * Full Gerstner evaluation.
 * @returns {{pos:THREE.Vector3, normal:THREE.Vector3, jacobian:number}}
 *   pos.x/pos.z are the horizontal displacement (add to the sample point),
 *   pos.y is the surface height. jacobian < 0.55 means the crest is folding
 *   over — that is where foam and spray belong.
 */
export function sampleSea(x, z, t = PARAMS.time, sea = PARAMS.sea, octaves = WAVES.length) {
  const amp = seaScale(sea);
  let px = 0, py = 0, pz = 0;
  let dxdx = 0, dzdz = 0, dxdz = 0;
  let nx = 0, nz = 0;
  for (let i = 0; i < octaves; i++) {
    const w = WAVES[i];
    const dl = Math.hypot(w.dir[0], w.dir[1]);
    const dx = w.dir[0] / dl, dz = w.dir[1] / dl;
    const k = (2 * Math.PI) / w.L;
    const A = w.A * amp;
    const om = omegaFor(w.L) * w.s;
    const Q = w.q / (k * A * WAVES.length + 1e-6);
    const ph = k * (dx * x + dz * z) - om * t;
    const c = Math.cos(ph), s = Math.sin(ph);
    px += Q * A * dx * c;
    pz += Q * A * dz * c;
    py += A * s;
    const wa = k * A;
    nx += dx * wa * c;
    nz += dz * wa * c;
    dxdx += Q * dx * dx * wa * s;
    dzdz += Q * dz * dz * wa * s;
    dxdz += Q * dx * dz * wa * s;
  }
  _p.set(px, py, pz);
  _n.set(-nx, 1.0, -nz).normalize();
  const jac = (1 - dxdx) * (1 - dzdz) - dxdz * dxdz;
  return { pos: _p, normal: _n, jacobian: jac };
}

/**
 * Height at a world XZ. Because Gerstner waves displace horizontally, we
 * iterate a couple of times to invert the displacement — this is what makes a
 * hull sit *in* the wave rather than beside it.
 */
export function seaHeight(x, z, t = PARAMS.time, sea = PARAMS.sea, iters = 3, octaves = 6) {
  let sx = x, sz = z, h = 0;
  for (let i = 0; i < iters; i++) {
    const r = sampleSea(sx, sz, t, sea, octaves);
    sx = x - r.pos.x; sz = z - r.pos.z; h = r.pos.y;
  }
  return h;
}

/** surface normal at a world XZ, displacement-corrected */
export function seaNormal(x, z, t = PARAMS.time, sea = PARAMS.sea, out = new THREE.Vector3()) {
  let sx = x, sz = z;
  for (let i = 0; i < 2; i++) { const r = sampleSea(sx, sz, t, sea, 6); sx = x - r.pos.x; sz = z - r.pos.z; }
  const r = sampleSea(sx, sz, t, sea, 6);
  return out.copy(r.normal);
}

/** how much this point is breaking, 0..1 — drives foam and spray spawning */
export function seaBreak(x, z, t = PARAMS.time, sea = PARAMS.sea) {
  const r = sampleSea(x, z, t, sea, 6);
  return THREE.MathUtils.clamp((0.72 - r.jacobian) / 0.72, 0, 1);
}

/**
 * Rigid-body float solve for a hull. Samples a quad of points around the
 * object and returns the position + pitch/roll that plants it on the water.
 */
export function floatSolve(x, z, headingY, halfLen, halfBeam, t = PARAMS.time, sea = PARAMS.sea) {
  const c = Math.cos(headingY), s = Math.sin(headingY);
  const pt = (fx, fz) => {
    const wx = x + fx * c + fz * s;
    const wz = z - fx * s + fz * c;
    return seaHeight(wx, wz, t, sea, 2, 6);
  };
  const hF = pt(0, -halfLen), hB = pt(0, halfLen);
  const hL = pt(-halfBeam, 0), hR = pt(halfBeam, 0);
  const hC = pt(0, 0);
  return {
    y: (hF + hB + hL + hR + hC * 2) / 6,
    pitch: Math.atan2(hF - hB, halfLen * 2),
    roll: Math.atan2(hR - hL, halfBeam * 2),
  };
}

/* ------------------------------------------------------------------ */
/* GLSL — generated from the same table                                 */
/* ------------------------------------------------------------------ */
export const GLSL_WAVES = /* glsl */`
#define N_WAVES ${WAVES.length}
uniform vec4 uWaveA[N_WAVES];   // dir.xy, k, amplitude
uniform vec4 uWaveB[N_WAVES];   // omega, Q, -, -
uniform float uTime;
uniform float uSeaScale;        // seaScale(sea)

// returns displaced position offset; writes normal + jacobian
vec3 gerstner(vec2 p, float t, int octaves, out vec3 nrm, out float jacobian){
  vec3 disp = vec3(0.0);
  float dxdx = 0.0, dzdz = 0.0, dxdz = 0.0;
  vec2 grad = vec2(0.0);
  for(int i=0;i<N_WAVES;i++){
    if(i>=octaves) break;
    vec2 d = uWaveA[i].xy;
    float k = uWaveA[i].z;
    float A = uWaveA[i].w * uSeaScale;
    float om = uWaveB[i].x;
    float Q = uWaveB[i].y / (k * A * float(N_WAVES) + 1e-6);
    float ph = k * dot(d, p) - om * t;
    float c = cos(ph), s = sin(ph);
    disp.xz += Q * A * d * c;
    disp.y  += A * s;
    float wa = k * A;
    grad += d * wa * c;
    dxdx += Q * d.x * d.x * wa * s;
    dzdz += Q * d.y * d.y * wa * s;
    dxdz += Q * d.x * d.y * wa * s;
  }
  nrm = normalize(vec3(-grad.x, 1.0, -grad.y));
  jacobian = (1.0 - dxdx) * (1.0 - dzdz) - dxdz * dxdz;
  return disp;
}

float seaHeightGL(vec2 p, float t, int octaves){
  vec3 n; float j;
  return gerstner(p, t, octaves, n, j).y;
}
`;
