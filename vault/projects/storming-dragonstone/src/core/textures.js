/**
 * Procedural PBR texture foundry.
 *
 * Everything is painted into canvases at load time — no image files.
 * Each generator returns a texture *set*: { map, normalMap, roughnessMap, aoMap }
 * ready to drop straight onto a MeshStandardMaterial / MeshPhysicalMaterial.
 *
 * Rules of the house:
 *   - albedo is sRGB, every other channel is linear (handled for you)
 *   - all maps of a set share the same wrap + repeat so they line up
 *   - results are cached by key; ask for the same thing twice, pay once
 */
import * as THREE from 'three';
import { SIMPLEX, worley2, rng } from './noise.js';
import { q } from './params.js';

const CACHE = new Map();
let MAX_ANISO = 8;
export function setAnisotropy(n) { MAX_ANISO = n; }

/* ------------------------------------------------------------------ */
/* canvas plumbing                                                      */
/* ------------------------------------------------------------------ */
export function makeCanvas(w, h = w) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

/** run a per-pixel painter. fn(x, y, u, v) -> [r,g,b] in 0..1 (or a number for grey) */
export function paint(size, fn, h = size) {
  const c = makeCanvas(size, h);
  const g = c.getContext('2d', { willReadFrequently: true });
  const img = g.createImageData(size, h);
  const d = img.data;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < size; x++) {
      const o = (y * size + x) * 4;
      const r = fn(x, y, x / size, y / h);
      if (typeof r === 'number') { const v = r * 255; d[o] = d[o + 1] = d[o + 2] = v; }
      else { d[o] = r[0] * 255; d[o + 1] = r[1] * 255; d[o + 2] = r[2] * 255; }
      d[o + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

/** sobel a height canvas into a tangent-space normal map canvas */
export function heightToNormal(heightCanvas, strength = 2.2) {
  const w = heightCanvas.width, h = heightCanvas.height;
  const src = heightCanvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  const out = makeCanvas(w, h);
  const g = out.getContext('2d');
  const img = g.createImageData(w, h);
  const d = img.data;
  const at = (x, y) => src[(((y + h) % h) * w + ((x + w) % w)) * 4] / 255;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const tl = at(x - 1, y - 1), t = at(x, y - 1), tr = at(x + 1, y - 1);
    const l = at(x - 1, y), r = at(x + 1, y);
    const bl = at(x - 1, y + 1), b = at(x, y + 1), br = at(x + 1, y + 1);
    const dx = (tr + 2 * r + br) - (tl + 2 * l + bl);
    const dy = (bl + 2 * b + br) - (tl + 2 * t + tr);
    let nx = -dx * strength, ny = -dy * strength, nz = 1;
    const inv = 1 / Math.hypot(nx, ny, nz);
    nx *= inv; ny *= inv; nz *= inv;
    const o = (y * w + x) * 4;
    d[o] = (nx * 0.5 + 0.5) * 255; d[o + 1] = (ny * 0.5 + 0.5) * 255; d[o + 2] = (nz * 0.5 + 0.5) * 255; d[o + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return out;
}

/** height canvas -> cheap cavity/AO canvas (dark in the pits) */
export function heightToAO(heightCanvas, radius = 4, power = 1.5) {
  const w = heightCanvas.width, h = heightCanvas.height;
  const src = heightCanvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  const at = (x, y) => src[(((y + h) % h) * w + ((x + w) % w)) * 4] / 255;
  return paint(w, (x, y) => {
    const c = at(x, y);
    let sum = 0, n = 0;
    for (let j = -radius; j <= radius; j += 2) for (let i = -radius; i <= radius; i += 2) { sum += at(x + i, y + j); n++; }
    const occ = THREE.MathUtils.clamp(0.5 + (c - sum / n) * 2.4, 0, 1);
    return Math.pow(occ, power);
  }, h);
}

export function toTexture(canvas, { srgb = false, repeat = 1, repeatY = null, wrap = THREE.RepeatWrapping, aniso = null } = {}) {
  const t = new THREE.CanvasTexture(canvas);
  t.wrapS = t.wrapT = wrap;
  t.repeat.set(repeat, repeatY === null ? repeat : repeatY);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = aniso === null ? MAX_ANISO : aniso;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

/** assemble a set from an albedo painter + a height painter */
export function buildSet(key, size, albedoFn, heightFn, opts = {}) {
  if (CACHE.has(key)) return CACHE.get(key);
  const { normalStrength = 2.2, roughFn = null, repeat = 1, repeatY = null, ao = true, aoRadius = 4 } = opts;
  const albedo = paint(size, albedoFn);
  const height = paint(size, heightFn);
  const set = {
    map: toTexture(albedo, { srgb: true, repeat, repeatY }),
    normalMap: toTexture(heightToNormal(height, normalStrength), { repeat, repeatY }),
    heightCanvas: height,
  };
  if (roughFn) set.roughnessMap = toTexture(paint(size, roughFn), { repeat, repeatY });
  if (ao) set.aoMap = toTexture(heightToAO(height, aoRadius), { repeat, repeatY });
  CACHE.set(key, set);
  return set;
}

/** clone a set with different tiling (shares GPU memory) */
export function retile(set, repeat, repeatY = null) {
  const out = {};
  for (const k of Object.keys(set)) {
    const v = set[k];
    if (v && v.isTexture) { const t = v.clone(); t.repeat.set(repeat, repeatY === null ? repeat : repeatY); t.needsUpdate = true; out[k] = t; }
    else out[k] = v;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* small painters used by the generators                                */
/* ------------------------------------------------------------------ */
const f2 = (x, y, o = 5) => SIMPLEX.fbm2(x, y, o) * 0.5 + 0.5;
const r2 = (x, y, o = 5) => SIMPLEX.ridged2(x, y, o);
const mix = (a, b, t) => a + (b - a) * t;
const sat = (v) => THREE.MathUtils.clamp(v, 0, 1);
const tint = (c, v) => [sat(c.r * v), sat(c.g * v), sat(c.b * v)];

/* ------------------------------------------------------------------ */
/* the library                                                          */
/* ------------------------------------------------------------------ */

/** riven oak planking — hull strakes, deck boards, shield faces */
export function oakPlanks({ size = 1024, plankPx = 128, base = 0x4a3421, light = 0x76573a, wear = 0.55, key = 'oak' } = {}) {
  const cb = new THREE.Color(base), cl = new THREE.Color(light);
  const k = `${key}:${size}:${plankPx}:${base}:${light}:${wear}`;
  return buildSet(k, size, (x, y, u, v) => {
    const row = Math.floor(y / plankPx);
    const off = (row * 0.37) % 1;
    const gx = x / size * 6 + off * 3;
    const grain = f2(gx * 9, y / size * 1.6, 6);
    const fine = f2(gx * 46, y / size * 3.2, 3);
    const knot = Math.pow(sat(1 - worley2(x / size * 3.1 + row * 7.3, y / size * 0.9).f1 * 2.4), 5);
    let t = grain * 0.62 + fine * 0.28 + knot * 0.5;
    // plank seam darkening
    const seam = Math.min(1, Math.abs((y % plankPx) - plankPx * 0.5) / (plankPx * 0.5));
    t *= mix(0.35, 1, Math.pow(seam, 0.35));
    // salt-bleached wear on the upper edges
    const bleach = sat(f2(x / size * 2.2 + 40, y / size * 2.2, 4) * 1.4 - 0.55) * wear;
    const c = cb.clone().lerp(cl, sat(t * 0.9)).lerp(new THREE.Color(0x8c8375), bleach * 0.55);
    const dirt = 1 - sat(f2(x / size * 1.3 + 90, y / size * 1.3, 4) * 0.5) * 0.35;
    return [c.r * dirt, c.g * dirt, c.b * dirt];
  }, (x, y) => {
    const row = Math.floor(y / plankPx);
    const off = (row * 0.37) % 1;
    const gx = x / size * 6 + off * 3;
    const grain = f2(gx * 22, y / size * 2.0, 5);
    const seam = Math.min(1, Math.abs((y % plankPx) - plankPx * 0.5) / (plankPx * 0.5));
    const split = Math.pow(sat(1 - worley2(gx * 2.0, y / size * 0.7).f1 * 3.2), 3);
    return sat(0.5 + (grain - 0.5) * 0.42 - (1 - Math.pow(seam, 0.22)) * 0.55 - split * 0.35);
  }, {
    normalStrength: 2.6, repeat: 1,
    roughFn: (x, y) => {
      const g = f2(x / size * 30, y / size * 3, 4);
      const bleach = sat(f2(x / size * 2.2 + 40, y / size * 2.2, 4) * 1.4 - 0.55);
      return sat(0.62 + g * 0.22 + bleach * 0.16);
    },
  });
}

/** dressed castle ashlar — big weathered blocks, mortar, water staining */
export function castleStone({ size = 1024, blockW = 128, blockH = 64, base = 0x4a4844, key = 'ashlar' } = {}) {
  const cb = new THREE.Color(base);
  const k = `${key}:${size}:${blockW}:${blockH}:${base}`;
  const blockNoise = (bx, by) => f2(bx * 13.7 + 5.1, by * 9.3 + 2.7, 2);
  return buildSet(k, size, (x, y) => {
    const row = Math.floor(y / blockH);
    const xo = (row % 2) * blockW * 0.5;
    const bx = Math.floor((x + xo) / blockW), by = row;
    const tone = blockNoise(bx, by);
    const grain = f2(x / size * 26, y / size * 26, 5) * 0.5 + r2(x / size * 8, y / size * 8, 4) * 0.5;
    const mx = ((x + xo) % blockW), my = (y % blockH);
    const mortar = Math.min(Math.min(mx, blockW - mx), Math.min(my, blockH - my));
    const inMortar = 1 - THREE.MathUtils.smoothstep(mortar, 1.5, 5.0);
    // vertical rain streaks down the face
    const streak = Math.pow(sat(f2(x / size * 34, y / size * 1.1, 3)), 2.4) * sat(y / size * 1.4);
    let c = cb.clone().multiplyScalar(mix(0.72, 1.16, tone) * mix(0.84, 1.1, grain));
    c.lerp(new THREE.Color(0x2b2a26), inMortar * 0.72);
    c.lerp(new THREE.Color(0x1e2018), streak * 0.30);
    // lichen creeping in from the joints
    const lich = sat(f2(x / size * 7 + 12, y / size * 7 + 3, 4) * 1.5 - 0.72) * sat(inMortar * 1.4 + 0.15);
    c.lerp(new THREE.Color(0x545535), lich * 0.5);
    return [c.r, c.g, c.b];
  }, (x, y) => {
    const row = Math.floor(y / blockH);
    const xo = (row % 2) * blockW * 0.5;
    const bx = Math.floor((x + xo) / blockW);
    const mx = ((x + xo) % blockW), my = (y % blockH);
    const mortar = Math.min(Math.min(mx, blockW - mx), Math.min(my, blockH - my));
    const inMortar = 1 - THREE.MathUtils.smoothstep(mortar, 1.0, 4.5);
    const bump = blockNoise(bx, row) * 0.16;
    const pit = f2(x / size * 40, y / size * 40, 4) * 0.20;
    const chip = Math.pow(sat(1 - worley2(x / size * 9, y / size * 9).f1 * 2.6), 4) * 0.3;
    return sat(0.66 + bump + pit - inMortar * 0.55 - chip);
  }, {
    normalStrength: 3.0, aoRadius: 5,
    roughFn: (x, y) => sat(0.78 + f2(x / size * 20, y / size * 20, 4) * 0.18),
  });
}

/** black volcanic basalt — the island itself, wet at the waterline */
export function basalt({ size = 1024, base = 0x1e1e20, key = 'basalt' } = {}) {
  const cb = new THREE.Color(base);
  const k = `${key}:${size}:${base}`;
  return buildSet(k, size, (x, y) => {
    const u = x / size, v = y / size;
    // columnar jointing
    const w = worley2(u * 11, v * 11);
    const joint = THREE.MathUtils.smoothstep(w.f2 - w.f1, 0.0, 0.11);
    const strata = f2(u * 3.2, v * 22, 5);
    const grain = f2(u * 90, v * 90, 3);
    let c = cb.clone().multiplyScalar(mix(0.66, 1.45, strata * 0.6 + grain * 0.4));
    c.lerp(new THREE.Color(0x0a0a0b), (1 - joint) * 0.8);
    const ox = sat(f2(u * 5 + 30, v * 5 + 11, 4) * 1.6 - 0.85);
    c.lerp(new THREE.Color(0x4a3a24), ox * 0.35);
    const moss = sat(f2(u * 6 + 70, v * 6 + 40, 5) * 1.7 - 0.95);
    c.lerp(new THREE.Color(0x3d4226), moss * 0.55);
    return [c.r, c.g, c.b];
  }, (x, y) => {
    const u = x / size, v = y / size;
    const w = worley2(u * 11, v * 11);
    const joint = THREE.MathUtils.smoothstep(w.f2 - w.f1, 0.0, 0.10);
    const strata = r2(u * 4, v * 26, 5);
    const grain = f2(u * 70, v * 70, 3);
    return sat(0.45 + strata * 0.42 + grain * 0.16 - (1 - joint) * 0.55);
  }, {
    normalStrength: 3.4, aoRadius: 6,
    roughFn: (x, y) => sat(0.82 + f2(x / size * 30, y / size * 30, 3) * 0.16),
  });
}

/** heavy woven sailcloth — slubby linen weave with hand-stitched seams */
export function sailCloth({ size = 1024, base = 0x9c8a6f, key = 'sail' } = {}) {
  const cb = new THREE.Color(base);
  const k = `${key}:${size}:${base}`;
  return buildSet(k, size, (x, y) => {
    const u = x / size, v = y / size;
    const weave = (Math.sin(x * 1.55) * 0.5 + 0.5) * 0.5 + (Math.sin(y * 1.55) * 0.5 + 0.5) * 0.5;
    const slub = f2(u * 60, v * 60, 3);
    const blotch = f2(u * 3.4, v * 3.4, 5);
    const salt = sat(f2(u * 8 + 20, v * 8 + 5, 4) * 1.5 - 0.7);
    let c = cb.clone().multiplyScalar(mix(0.80, 1.14, weave * 0.35 + slub * 0.3 + blotch * 0.35));
    c.lerp(new THREE.Color(0xcfc4ad), salt * 0.45);
    const grime = sat(f2(u * 2.1 + 60, v * 2.1, 4) * 1.3 - 0.55);
    c.lerp(new THREE.Color(0x4a4034), grime * 0.35);
    return [c.r, c.g, c.b];
  }, (x, y) => {
    const u = x / size, v = y / size;
    const weave = (Math.sin(x * 1.55) * 0.5 + 0.5) * 0.5 + (Math.sin(y * 1.55) * 0.5 + 0.5) * 0.5;
    const slub = f2(u * 70, v * 70, 3);
    const seam = Math.pow(Math.abs(Math.sin(v * Math.PI * 6)), 24) * 0.6;
    return sat(0.5 + (weave - 0.5) * 0.4 + (slub - 0.5) * 0.3 + seam);
  }, {
    normalStrength: 1.5, ao: true, aoRadius: 3,
    roughFn: (x, y) => sat(0.86 + f2(x / size * 40, y / size * 40, 3) * 0.12),
  });
}

/** forged / pitted iron — helms, blades, boat nails, banding */
export function ironPlate({ size = 512, base = 0x53565b, rustAmt = 0.35, key = 'iron' } = {}) {
  const cb = new THREE.Color(base);
  const k = `${key}:${size}:${base}:${rustAmt}`;
  return buildSet(k, size, (x, y) => {
    const u = x / size, v = y / size;
    const hammer = f2(u * 26, v * 26, 3);
    const scratch = Math.pow(sat(f2(u * 120, v * 6, 3)), 3);
    let c = cb.clone().multiplyScalar(mix(0.78, 1.22, hammer)).lerp(new THREE.Color(0xa8adb4), scratch * 0.4);
    const rust = sat(f2(u * 7 + 13, v * 7 + 29, 5) * 1.6 - 0.82) * rustAmt;
    c.lerp(new THREE.Color(0x6a3a1e), rust);
    return [c.r, c.g, c.b];
  }, (x, y) => {
    const u = x / size, v = y / size;
    const hammer = f2(u * 22, v * 22, 3);
    const pit = Math.pow(sat(1 - worley2(u * 26, v * 26).f1 * 3.0), 3);
    return sat(0.55 + (hammer - 0.5) * 0.5 - pit * 0.45);
  }, {
    normalStrength: 2.0,
    roughFn: (x, y) => {
      const u = x / size, v = y / size;
      const rust = sat(f2(u * 7 + 13, v * 7 + 29, 5) * 1.6 - 0.82) * rustAmt;
      return sat(0.28 + f2(u * 24, v * 24, 3) * 0.22 + rust * 0.55);
    },
  });
}

/** riveted mail — for the troops */
export function chainmail({ size = 512, base = 0x4d5157, key = 'mail' } = {}) {
  const cb = new THREE.Color(base);
  const k = `${key}:${size}:${base}`;
  const ringR = size / 32;
  const ring = (x, y) => {
    const cx = ((x / ringR) % 1) - 0.5, cy = ((y / ringR) % 1) - 0.5;
    const d = Math.hypot(cx, cy);
    return 1 - THREE.MathUtils.smoothstep(Math.abs(d - 0.33), 0.0, 0.12);
  };
  return buildSet(k, size, (x, y) => {
    const r = Math.max(ring(x, y), ring(x + ringR * 0.5, y + ringR * 0.5));
    const grime = f2(x / size * 8, y / size * 8, 4);
    const c = cb.clone().multiplyScalar(mix(0.42, 1.15, r) * mix(0.8, 1.1, grime));
    return [c.r, c.g, c.b];
  }, (x, y) => {
    const r = Math.max(ring(x, y), ring(x + ringR * 0.5, y + ringR * 0.5));
    return sat(0.35 + r * 0.62);
  }, {
    normalStrength: 2.8,
    roughFn: (x, y) => sat(0.40 + f2(x / size * 14, y / size * 14, 3) * 0.3),
  });
}

/** greased leather / hide */
export function leatherHide({ size = 512, base = 0x3a2a1c, key = 'leather' } = {}) {
  const cb = new THREE.Color(base);
  const k = `${key}:${size}:${base}`;
  return buildSet(k, size, (x, y) => {
    const u = x / size, v = y / size;
    const cell = worley2(u * 34, v * 34);
    const pore = sat(cell.f2 - cell.f1);
    const blot = f2(u * 4, v * 4, 5);
    const c = cb.clone().multiplyScalar(mix(0.72, 1.26, blot * 0.7 + pore * 0.3));
    return [c.r, c.g, c.b];
  }, (x, y) => {
    const u = x / size, v = y / size;
    const cell = worley2(u * 34, v * 34);
    const crack = 1 - THREE.MathUtils.smoothstep(cell.f2 - cell.f1, 0.0, 0.10);
    return sat(0.62 + f2(u * 40, v * 40, 3) * 0.2 - crack * 0.4);
  }, {
    normalStrength: 1.8,
    roughFn: (x, y) => sat(0.55 + f2(x / size * 12, y / size * 12, 4) * 0.3),
  });
}

/** coarse woven wool — cloaks, tunics, tents */
export function wovenWool({ size = 512, base = 0x4a4238, key = 'wool' } = {}) {
  const cb = new THREE.Color(base);
  const k = `${key}:${size}:${base}`;
  return buildSet(k, size, (x, y) => {
    const u = x / size, v = y / size;
    const warp = (Math.sin(x * 0.9) * 0.5 + 0.5), weft = (Math.sin(y * 0.9) * 0.5 + 0.5);
    const fuzz = f2(u * 90, v * 90, 3);
    const dye = f2(u * 3, v * 3, 4);
    const c = cb.clone().multiplyScalar(mix(0.74, 1.2, warp * 0.3 + weft * 0.3 + fuzz * 0.2 + dye * 0.2));
    return [c.r, c.g, c.b];
  }, (x, y) => {
    const warp = (Math.sin(x * 0.9) * 0.5 + 0.5), weft = (Math.sin(y * 0.9) * 0.5 + 0.5);
    return sat(0.45 + warp * 0.28 + weft * 0.28 + f2(x / size * 80, y / size * 80, 3) * 0.16);
  }, { normalStrength: 1.4, roughFn: () => 0.94 });
}

/** overlapping dragon scale — hero-quality, drives both albedo and normal */
export function dragonScale({ size = 1024, base = 0x2e3a3f, edge = 0x6b6152, rows = 26, key = 'scale' } = {}) {
  const cb = new THREE.Color(base), ce = new THREE.Color(edge);
  const k = `${key}:${size}:${base}:${edge}:${rows}`;
  // a scale field: hex-ish offset rows of rounded lozenges
  const scaleAt = (u, v) => {
    const ry = v * rows;
    const row = Math.floor(ry);
    const fy = ry - row;
    const ux = u * rows * 0.92 + (row % 2) * 0.5;
    const col = Math.floor(ux);
    const fx = ux - col;
    // rounded lozenge distance
    const dx = (fx - 0.5) * 2.0, dy = (fy - 0.5) * 1.75;
    const d = Math.pow(Math.abs(dx), 2.4) + Math.pow(Math.abs(dy), 1.7);
    return { d, row, col, fx, fy };
  };
  return buildSet(k, size, (x, y) => {
    const u = x / size, v = y / size;
    const s = scaleAt(u, v);
    const dome = sat(1 - s.d);
    const varn = f2(s.col * 3.3 + 1.7, s.row * 2.9 + 8.1, 2);
    const grain = f2(u * 120, v * 120, 3);
    let c = cb.clone().multiplyScalar(mix(0.62, 1.3, varn * 0.7 + grain * 0.3));
    // keratin highlight along the trailing edge of each scale
    c.lerp(ce, Math.pow(sat(1 - dome), 3.0) * 0.55);
    // deep interstitial shadow
    c.multiplyScalar(mix(0.42, 1.0, THREE.MathUtils.smoothstep(dome, 0.0, 0.22)));
    return [c.r, c.g, c.b];
  }, (x, y) => {
    const u = x / size, v = y / size;
    const s = scaleAt(u, v);
    const dome = sat(1 - s.d);
    const micro = f2(u * 150, v * 150, 3) * 0.12;
    return sat(0.25 + Math.pow(dome, 0.6) * 0.68 + micro);
  }, {
    normalStrength: 3.2, aoRadius: 4,
    roughFn: (x, y) => {
      const u = x / size, v = y / size;
      const s = scaleAt(u, v);
      const dome = sat(1 - s.d);
      return sat(0.72 - dome * 0.30 + f2(u * 40, v * 40, 3) * 0.12);
    },
  });
}

/** leathery wing membrane — translucent, veined, torn */
export function wingMembrane({ size = 1024, base = 0x4a3a34, vein = 0x241b18, key = 'membrane' } = {}) {
  const cb = new THREE.Color(base), cv = new THREE.Color(vein);
  const k = `${key}:${size}:${base}:${vein}`;
  const veinField = (u, v) => {
    // branching-ish: ridged noise stretched along U gives vein-like filaments
    const a = r2(u * 3.0, v * 9.0, 5);
    const b = r2(u * 7.0 + 3.1, v * 21.0 + 1.7, 4);
    return sat(Math.pow(a, 3.0) * 1.5 + Math.pow(b, 4.0) * 0.9);
  };
  return buildSet(k, size, (x, y) => {
    const u = x / size, v = y / size;
    const ve = veinField(u, v);
    const mott = f2(u * 6, v * 6, 5);
    const wrinkle = f2(u * 30, v * 70, 4);
    let c = cb.clone().multiplyScalar(mix(0.68, 1.22, mott * 0.6 + wrinkle * 0.4));
    c.lerp(cv, ve * 0.85);
    return [c.r, c.g, c.b];
  }, (x, y) => {
    const u = x / size, v = y / size;
    const ve = veinField(u, v);
    const wrinkle = f2(u * 26, v * 90, 4);
    return sat(0.5 + ve * 0.42 + (wrinkle - 0.5) * 0.3);
  }, {
    normalStrength: 2.4,
    roughFn: (x, y) => sat(0.70 + f2(x / size * 22, y / size * 22, 3) * 0.2),
  });
}

/** wind-blown banner cloth with a painted sigil field */
export function bannerCloth({ size = 512, base = 0x6b1a14, key = 'banner' } = {}) {
  const cb = new THREE.Color(base);
  const k = `${key}:${size}:${base}`;
  return buildSet(k, size, (x, y) => {
    const u = x / size, v = y / size;
    const weave = (Math.sin(x * 1.9) * 0.5 + 0.5) * 0.5 + (Math.sin(y * 1.9) * 0.5 + 0.5) * 0.5;
    const fade = f2(u * 3.5, v * 3.5, 5);
    const wear = sat(f2(u * 9 + 44, v * 9 + 12, 4) * 1.5 - 0.8);
    const c = cb.clone().multiplyScalar(mix(0.68, 1.2, weave * 0.3 + fade * 0.7)).lerp(new THREE.Color(0x2a221c), wear * 0.5);
    return [c.r, c.g, c.b];
  }, (x, y) => {
    const weave = (Math.sin(x * 1.9) * 0.5 + 0.5) * 0.5 + (Math.sin(y * 1.9) * 0.5 + 0.5) * 0.5;
    return sat(0.5 + (weave - 0.5) * 0.5 + f2(x / size * 60, y / size * 60, 3) * 0.2);
  }, { normalStrength: 1.3, roughFn: () => 0.9 });
}

/* ------------------------------------------------------------------ */
/* utility maps                                                         */
/* ------------------------------------------------------------------ */

/** soft radial alpha — spray, smoke, dust, glow sprites */
export function softSprite(size = 128, power = 2.2, core = 0.0) {
  const key = `sprite:${size}:${power}:${core}`;
  if (CACHE.has(key)) return CACHE.get(key);
  const c = makeCanvas(size);
  const g = c.getContext('2d');
  const img = g.createImageData(size, size);
  const d = img.data;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = (x + 0.5) / size * 2 - 1, v = (y + 0.5) / size * 2 - 1;
    const r = Math.hypot(u, v);
    const a = Math.pow(THREE.MathUtils.clamp(1 - (r - core) / (1 - core), 0, 1), power);
    const o = (y * size + x) * 4;
    d[o] = d[o + 1] = d[o + 2] = 255; d[o + 3] = a * 255;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  CACHE.set(key, t);
  return t;
}

/** puffy cloud-ish sprite for spray plumes and smoke */
export function puffSprite(size = 256, seed = 7) {
  const key = `puff:${size}:${seed}`;
  if (CACHE.has(key)) return CACHE.get(key);
  const R = rng(seed);
  const blobs = Array.from({ length: 9 }, () => ({ x: R.f(0.28, 0.72), y: R.f(0.28, 0.72), r: R.f(0.13, 0.30) }));
  const c = makeCanvas(size);
  const g = c.getContext('2d');
  const img = g.createImageData(size, size);
  const d = img.data;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = (x + 0.5) / size, v = (y + 0.5) / size;
    let a = 0;
    for (const b of blobs) a = Math.max(a, THREE.MathUtils.clamp(1 - Math.hypot(u - b.x, v - b.y) / b.r, 0, 1));
    a = Math.pow(a, 1.6);
    a *= THREE.MathUtils.clamp(1 - Math.hypot(u - 0.5, v - 0.5) * 2.0, 0, 1);
    const n = SIMPLEX.fbm2(u * 7 + seed, v * 7, 4) * 0.5 + 0.5;
    a *= THREE.MathUtils.clamp(n * 1.5, 0, 1);
    const o = (y * size + x) * 4;
    d[o] = d[o + 1] = d[o + 2] = 255; d[o + 3] = THREE.MathUtils.clamp(a, 0, 1) * 255;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  CACHE.set(key, t);
  return t;
}

/** blue-noise-ish RGBA for dithering / TAA jitter / foam breakup */
export function blueNoise(size = 128) {
  const key = `bnoise:${size}`;
  if (CACHE.has(key)) return CACHE.get(key);
  const R = rng(99);
  const c = paint(size, (x, y) => [R(), R(), R()]);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  CACHE.set(key, t);
  return t;
}

export function disposeAll() {
  for (const v of CACHE.values()) {
    if (v && v.isTexture) v.dispose();
    else if (v) for (const k of Object.keys(v)) if (v[k] && v[k].isTexture) v[k].dispose();
  }
  CACHE.clear();
}

export const textureCount = () => CACHE.size;
