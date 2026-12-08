// Procedural maps. No image files anywhere in this project.
//
// A perfectly uniform roughness value is the loudest CG tell on a moulded
// plastic part, and the second loudest is a PCB with no silkscreen. Both are
// cheap to buy back with noise.
//
// These are DataTextures and stay linear (NoColorSpace) - they are data, not
// colour, and tagging them sRGB would silently skew every roughness value. The
// one exception is the PCB colour map, which IS colour and says so.

import * as THREE from 'three';

function hash2(x, y, seed) {
  let h = x * 374761393 + y * 668265263 + seed * 1442695040;
  h = (h ^ (h >> 13)) * 1274126177;
  return ((h ^ (h >> 16)) >>> 0) / 4294967295;
}

// Tileable value noise: the lattice wraps at `period`, so no seam shows.
function valueNoise(u, v, period, seed) {
  const x = u * period, y = v * period;
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const fx = xf * xf * (3 - 2 * xf), fy = yf * yf * (3 - 2 * yf);
  const w = (i, j) => hash2(((xi + i) % period + period) % period,
                            ((yi + j) % period + period) % period, seed);
  const a = w(0, 0), b = w(1, 0), c = w(0, 1), d = w(1, 1);
  const ab = a + (b - a) * fx, cd = c + (d - c) * fx;
  return ab + (cd - ab) * fy;
}

function fbm(u, v, basePeriod, octaves, seed, gain = 0.5) {
  let sum = 0, amp = 1, norm = 0, p = basePeriod;
  for (let o = 0; o < octaves; o++) {
    sum += valueNoise(u, v, p, seed + o * 17) * amp;
    norm += amp;
    amp *= gain;
    p *= 2;
  }
  return sum / norm;
}

function normalMapFromHeight(h, size, strength) {
  const data = new Uint8Array(size * size * 4);
  const at = (x, y) => h[((y % size + size) % size) * size + ((x % size + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength;
      const dy = (at(x, y + 1) - at(x, y - 1)) * strength;
      let nx = -dx, ny = -dy, nz = 1;
      const L = Math.hypot(nx, ny, nz);
      nx /= L; ny /= L; nz /= L;
      const o = (y * size + x) * 4;
      data[o] = (nx * 0.5 + 0.5) * 255;
      data[o + 1] = (ny * 0.5 + 0.5) * 255;
      data[o + 2] = (nz * 0.5 + 0.5) * 255;
      data[o + 3] = 255;
    }
  }
  return wrap(new THREE.DataTexture(data, size, size, THREE.RGBAFormat));
}

function greyTexture(values, size) {
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const v = Math.max(0, Math.min(255, values[i] * 255)) | 0;
    data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = v;
    data[i * 4 + 3] = 255;
  }
  return wrap(new THREE.DataTexture(data, size, size, THREE.RGBAFormat));
}

function colourTexture(size, fn) {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const c = fn(x / size, y / size);
      const o = (y * size + x) * 4;
      data[o] = c[0] * 255; data[o + 1] = c[1] * 255; data[o + 2] = c[2] * 255; data[o + 3] = 255;
    }
  }
  const t = wrap(new THREE.DataTexture(data, size, size, THREE.RGBAFormat));
  t.colorSpace = THREE.SRGBColorSpace;   // this one really is colour
  return t;
}

function wrap(t) {
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

function field(size, fn) {
  const h = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) h[y * size + x] = fn(x / size, y / size);
  }
  return h;
}

export function buildTextures() {
  const S = 256;

  // --- satin shell (console panels, controller halves) ----------------------
  // Fine isotropic grain from the tool's bead-blast finish. Deliberately weak:
  // if you read it as texture rather than as a softening of the highlight, it
  // is too strong.
  const grain = field(S, (u, v) => fbm(u, v, 64, 3, 7) * 0.7 + fbm(u, v, 128, 2, 31) * 0.3);
  const shellNormal = normalMapFromHeight(grain, S, 1.6);

  // A roughness map MULTIPLIES the material's roughness, so it has to sit in a
  // narrow band near 1. Letting it swing to 0 turns patches of satin plastic
  // into mirrors, which reads as "the material is wrong" for a whole round.
  const shellRough = greyTexture(field(S, (u, v) => 0.88 + fbm(u, v, 4, 4, 91) * 0.12), S);

  // --- grip micro-texture ---------------------------------------------------
  // A dense field of tiny raised pips, which is what a moulded grip surface
  // actually is. Generic dots, not a glyph pattern - see the IP note.
  const pip = field(S, (u, v) => {
    const P = 46;
    const gx = u * P, gy = v * P;
    const cx = Math.floor(gx) + 0.5, cy = Math.floor(gy) + 0.5;
    const d = Math.hypot(gx - cx, gy - cy) / 0.34;
    return d < 1 ? Math.sqrt(1 - d * d) : 0;
  });
  const gripNormal = normalMapFromHeight(pip, S, 2.6);
  const gripRough = greyTexture(field(S, (u, v) => 0.9 + fbm(u, v, 40, 2, 3) * 0.1), S);

  // --- brushed aluminium ----------------------------------------------------
  // Directional scratch: noise stretched hard along u, which is what a linear
  // brush does. The stretch is the whole effect - isotropic noise reads as
  // sandblasted, not brushed.
  const brush = field(S, (u, v) => fbm(u * 0.03, v, 220, 2, 61) * 0.7 + fbm(u * 0.1, v, 96, 2, 13) * 0.3);
  const brushNormal = normalMapFromHeight(brush, S, 2.4);
  const brushRough = greyTexture(field(S, (u, v) =>
    0.84 + (fbm(u * 0.03, v, 220, 2, 61) * 0.16)), S);

  // --- PCB ------------------------------------------------------------------
  // Solder mask with routed traces and a silkscreen grid. Cheap, and a bare
  // dark slab with nothing on it reads as a placeholder from a metre away.
  const pcbCol = colourTexture(S, (u, v) => {
    const base = [0.055, 0.075, 0.105];
    // Traces: two axis-aligned families at different pitches, plus vias.
    const tr = (p, off) => {
      const y = ((v * p + off) % 1);
      return y < 0.10 ? 1 : 0;
    };
    const t1 = tr(17, 0.0), t2 = ((u * 23) % 1) < 0.09 ? 1 : 0;
    const n = fbm(u, v, 32, 3, 5);
    let c = base.slice();
    if (t1 && n > 0.42) c = [0.20, 0.21, 0.23];
    if (t2 && n < 0.56) c = [0.23, 0.24, 0.26];
    // Silkscreen: a sparse dotted grid, the pale marks on a real board.
    const sx = (u * 41) % 1, sy = (v * 41) % 1;
    if (sx < 0.09 && sy < 0.09 && fbm(u, v, 20, 2, 77) > 0.55) c = [0.72, 0.73, 0.70];
    const g = 0.94 + fbm(u, v, 64, 2, 9) * 0.12;
    return [c[0] * g, c[1] * g, c[2] * g];
  });
  const pcbRough = greyTexture(field(S, (u, v) => 0.80 + fbm(u, v, 24, 3, 41) * 0.20), S);
  const pcbNormal = normalMapFromHeight(
    field(S, (u, v) => (((v * 17) % 1) < 0.10 ? 0.6 : 0) + (((u * 23) % 1) < 0.09 ? 0.5 : 0)
      + fbm(u, v, 48, 2, 5) * 0.3), S, 1.1);

  // --- speaker / vent mesh --------------------------------------------------
  const weave = field(S, (u, v) => {
    const a = Math.sin(u * Math.PI * 2 * 30), b = Math.sin(v * Math.PI * 2 * 30);
    return 0.5 + 0.5 * (a * b);
  });
  const meshNormal = normalMapFromHeight(weave, S, 3.2);
  const meshRough = greyTexture(field(S, (u, v) => {
    const a = Math.sin(u * Math.PI * 2 * 30), b = Math.sin(v * Math.PI * 2 * 30);
    return 0.72 + 0.28 * (1 - Math.abs(a * b));
  }), S);

  // --- moulded rubber (stick caps) -----------------------------------------
  const rub = field(S, (u, v) => fbm(u, v, 88, 3, 43));
  const rubberNormal = normalMapFromHeight(rub, S, 2.4);

  // --- cast / bead-blasted metal (chassis, shields) -------------------------
  const cast = field(S, (u, v) => fbm(u, v, 40, 4, 23));
  const castNormal = normalMapFromHeight(cast, S, 3.0);
  const castRough = greyTexture(field(S, (u, v) => 0.86 + fbm(u, v, 16, 3, 67) * 0.14), S);

  // --- turned metal (control caps, gauge bezel, group collar) ---------------
  // Concentric turning marks, not the linear brush above. A cap machined on a
  // lathe carries rings about its own axis, and rendering it with the panel's
  // linear grain is the difference between "turned" and "the same steel again".
  const turn = field(S, (u, v) => {
    const dx = u - 0.5, dy = v - 0.5;
    const r = Math.hypot(dx, dy);
    return 0.5 + 0.5 * Math.sin(r * 260 + fbm(u, v, 24, 2, 5) * 5.0);
  });
  const turnNormal = normalMapFromHeight(turn, S, 1.1);

  // --- coffee grounds -------------------------------------------------------
  // A dense granular field. The puck in the basket is the only thing on the
  // machine with real high-frequency relief, and a smooth brown disc there reads
  // as plastic instantly.
  const grounds = field(S, (u, v) => fbm(u, v, 128, 4, 19, 0.62));
  const groundsNormal = normalMapFromHeight(grounds, S, 5.0);

  // --- crema ----------------------------------------------------------------
  // Fine foam cells, larger toward the middle where the stream lands. Weak
  // enough to read as texture on a liquid rather than as a solid surface.
  const cremaH = field(S, (u, v) => {
    const dx = u - 0.5, dy = v - 0.5;
    const r = Math.min(1, Math.hypot(dx, dy) * 2);
    return fbm(u, v, 90, 3, 71) * (0.55 + 0.45 * r) + fbm(u, v, 26, 2, 13) * 0.35 * (1 - r);
  });
  const cremaNormal = normalMapFromHeight(cremaH, S, 2.0);

  // --- pressure gauge dial --------------------------------------------------
  // Drawn, not noised: a printed instrument face with a tick ring and a red
  // overpressure arc. NO wordmark and no legend - the reference dial carries
  // both and the studio brief excludes them, so the face stays a tick ring.
  const gaugeDial = colourTexture(512, (u, v) => {
    const dx = (u - 0.5) * 2, dy = (v - 0.5) * 2;
    const r = Math.hypot(dx, dy);
    if (r > 1.0) return [0.05, 0.05, 0.06];
    // Face, very slightly warm off-white with a soft vignette.
    let c = [0.91 - r * 0.06, 0.90 - r * 0.06, 0.88 - r * 0.06];
    // Angle measured from the bottom, sweeping clockwise over 270 degrees, which
    // is where a real bourdon gauge puts its scale.
    let a = Math.atan2(dy, dx);
    let t = (a + Math.PI * 1.5) / (Math.PI * 2);
    t = t - Math.floor(t);
    const inScale = t > 0.125 && t < 0.875;
    const s = (t - 0.125) / 0.75;         // 0..1 across the scale
    // Red overpressure arc on the outer band, top of the scale.
    if (inScale && r > 0.80 && r < 0.90 && s > 0.72) c = [0.75, 0.22, 0.16];
    // Green "in range" band, which is the one piece of colour a barista reads.
    if (inScale && r > 0.80 && r < 0.90 && s > 0.34 && s <= 0.72) c = [0.29, 0.45, 0.30];
    // Major and minor ticks.
    if (inScale && r > 0.62 && r < 0.80) {
      const n = s * 40;
      const frac = Math.abs(n - Math.round(n));
      const major = Math.round(n) % 5 === 0;
      if (frac < (major ? 0.10 : 0.05)) {
        const inner = major ? 0.62 : 0.70;
        if (r > inner) c = [0.13, 0.13, 0.14];
      }
    }
    // Hub.
    if (r < 0.10) c = [0.24, 0.24, 0.26];
    return c;
  });

  // --- steam puff -----------------------------------------------------------
  // A soft radial falloff with a little internal structure. Without an alpha
  // ramp every billboard shows its own quad boundary and the plume renders as a
  // stack of overlapping cards rather than as vapour. The noise keeps the puffs
  // from all looking like the same disc at different sizes.
  const puff = colourTexture(128, (u, v) => {
    const dx = (u - 0.5) * 2, dy = (v - 0.5) * 2;
    const r = Math.hypot(dx, dy);
    if (r >= 1) return [0, 0, 0];
    // cos falloff: zero value AND zero slope at the rim, so the edge cannot
    // print itself even where many puffs stack up.
    let a = 0.5 + 0.5 * Math.cos(Math.PI * Math.min(1, r));
    a *= 0.62 + 0.38 * fbm(u, v, 10, 3, 131);
    a = Math.max(0, Math.min(1, a));
    return [a, a, a];
  });
  puff.colorSpace = THREE.NoColorSpace;    // this one is a mask, not colour
  puff.wrapS = puff.wrapT = THREE.ClampToEdgeWrapping;
  puff.needsUpdate = true;

  return {
    shellNormal, shellRough, gripNormal, gripRough,
    brushNormal, brushRough, pcbCol, pcbRough, pcbNormal,
    meshNormal, meshRough, rubberNormal, castNormal, castRough,
    turnNormal, groundsNormal, cremaNormal, gaugeDial, puff,
  };
}
