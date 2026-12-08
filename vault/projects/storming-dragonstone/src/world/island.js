/**
 * DRAGONSTONE — the rock.
 *
 * Everything below the castle's foundations: the volcanic plug, its sea cliffs,
 * the fractured basalt terraces, the sea stacks, the shoreline and everything
 * that grows on it.
 *
 * WHY IT IS BUILT THIS WAY
 * ------------------------
 * A displaced sphere reads as a lump. The plates (Gaztelugatxe / San Juan) show
 * *flysch*: a stack of tilted, parallel beds dipping at roughly 20 degrees,
 * sliced by deep radial clefts and terminated by a near-vertical sea cliff with
 * a wave-cut notch at the waterline. What dominates every reference frame is
 * the DIP SLOPES — 30-60 m flat faces where erosion has stripped one bed and
 * left the top of the next exposed.
 *
 *    radial profile -> cliff steps -> macro mass -> crags -> clefts
 *      -> castle plateau -> BEDDING QUANTISATION -> talus -> switchback carve
 *
 * The bedding is the whole look and everything else is subordinate to it. A
 * heightfield only produces a dip slope where the terrain gradient nearly
 * matches the bedding gradient, so every metre of noise added before the
 * quantisation is paid for directly in plate width — an early pass carried four
 * octaves of macro fbm plus a ridged blade field running 40 degrees across the
 * dip and measured 9 m plates against the 30-60 m the references carry. The
 * blades are not a separate field any more: they come from per-bed resistance,
 * which is parallel to the bedding by construction and costs the plates nothing.
 *
 * The field is sampled onto a *polar* grid whose rings are distributed by the
 * arc length of the profile, so the rings concentrate where the sea cliff and
 * the tide zone live. That is what buys a vertical cliff without spending 2 M
 * triangles on the flat plateau. Nothing in the field may carry structure finer
 * than about 3x the grid pitch: ridged noise creases have infinite slope at
 * every zero crossing and alias straight into a field of one-cell pyramids.
 *
 * The mesh is then sculpted horizontally: vertices in the +/-3 m band around
 * the waterline are pulled *inward*, which undercuts the cliff into a real
 * wave-cut notch, and four angular pockets pull much harder to open sea caves.
 *
 * Every rock surface — island, stacks, boulders, the road, the retaining walls —
 * shares ONE triplanar injection into MeshStandardMaterial (so it keeps three's
 * shadows, fog, IBL and tone mapping). It samples core/textures.basalt() at
 * three world-space scales (6.6 m / 28 m / 116 m) and solves a vertical
 * zonation: drowned, splash + barnacle, bleached tide band, dry rock, lichen,
 * guano, turf. Nothing is UV-mapped, so nothing stretches.
 *
 * Published API: heightAt, surfaceNormalAt, distanceToShore, plateauY, road,
 * and shoreRing — the y = 0 contour of the built mesh, so ocean and atmos can
 * bind surf to the actual waterline instead of scattering sprites on a radius
 * guess and having them float in front of the rock.
 */
import * as THREE from 'three';
import * as BGU from 'three/addons/utils/BufferGeometryUtils.js';
import { SIMPLEX, rng } from '../core/noise.js';
import { basalt, makeCanvas } from '../core/textures.js';
import { PARAMS, LAYOUT, clamp, lerp, smoothstep } from '../core/params.js';

/* ------------------------------------------------------------------ */
/* layout — everything hangs off ctx.layout.island                      */
/* ------------------------------------------------------------------ */
const L = LAYOUT.island;
const CX = L.centre.x, CZ = L.centre.z;
const RAD = L.radius;            // 430
const PLAT = L.plateau;          // 96
const PEAK = L.peak;             // 132
const N_STACK = L.stacks;        // 7

const KX = LAYOUT.castle.origin.x, KZ = LAYOUT.castle.origin.z;   // 34, -772
const PAD_R = 112;               // dead-flat radius around the keep (spec asks >= 110)
// The blend annulus is rock that carries no bedding, and the castle shot points
// straight at it. Kept as tight as the keep's foundations allow.
const PAD_BLEND = 134;

const S = SIMPLEX;

const fbm = (x, y, o) => S.fbm2(x, y, o);
const sat = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

function angDiff(a, b) {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/* ------------------------------------------------------------------ */
/* 1. the radial silhouette profile                                     */
/* ------------------------------------------------------------------ */
/** height in units of PLAT against normalised radius u = d / planformR */
const PROF = [
  [0.000, 1.042], [0.150, 1.032], [0.265, 1.008], [0.345, 0.978],
  [0.420, 0.928], [0.495, 0.862], [0.560, 0.792], [0.622, 0.702],
  [0.672, 0.612], [0.718, 0.522], [0.762, 0.436], [0.802, 0.362],
  [0.836, 0.312], [0.858, 0.292], [0.872, 0.276], [0.876, 0.182],
  [0.880, 0.066], [0.884, -0.048], [0.892, -0.098], [0.906, -0.126],
  [0.924, -0.148], [0.960, -0.172], [1.020, -0.208], [1.110, -0.294],
  [1.230, -0.428], [1.420, -0.640],
];
/* SILHOUETTE. The old table walked 0.298 -> -0.048 between u 0.836 and 0.896:
   33 m of fall over 26 m of plan at planformR ~400, a 52 deg apron. Read as a
   card, not a sea cliff. The fall is now packed into u 0.872 -> 0.884 — 33 m
   over about 5 m — which is 81 deg, and the wave-cut notch undercuts it from
   there. Everything above 0.872 is held up as the shoulder the turf mat sits on. */
/* The mesh stops here. The apron once ran to u = 1.42 and spent a third of the
   rings on seabed that never rises above -35 m, blowing the bounding box out to
   1238 m against a 430 m island. ctx.layout.island asks for 860 x ~300 x 860;
   the plan radius peaks at about 1.014 x RAD, so U_MAX is what sets the box.
   At 1.02 it measures ~890 and the rim sits ~20 m under, which the water is
   entirely opaque at, and the rings it frees go to the sea cliff — the one
   place in the mesh where a ring is worth anything. */
/* 1.02 -> 0.99. The built box measured 911.5 x 296.3 x 864.3 against the
   860 x ~300 x 860 ctx.layout.island specifies — 6% over on X, entirely in the
   drowned apron, which sits 18-20 m under water the ocean is opaque at. */
const U_MAX = 0.99;

/* monotone cubic hermite baked into a LUT — profile() runs a quarter of a
   million times during the build and must not do a table search */
const PLUT = (() => {
  const n = PROF.length;
  const u = PROF.map((p) => p[0]), h = PROF.map((p) => p[1]);
  const d = new Array(n - 1), m = new Array(n);
  for (let i = 0; i < n - 1; i++) d[i] = (h[i + 1] - h[i]) / (u[i + 1] - u[i]);
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = (d[i - 1] * d[i] <= 0) ? 0 : (d[i - 1] + d[i]) * 0.5;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
    if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  const N = 2400;
  const lut = new Float32Array(N + 1);
  let k = 0;
  for (let i = 0; i <= N; i++) {
    const x = U_MAX * i / N;
    while (k < n - 2 && x > u[k + 1]) k++;
    const dx = u[k + 1] - u[k], t = clamp((x - u[k]) / dx, 0, 1);
    const t2 = t * t, t3 = t2 * t;
    lut[i] = (2 * t3 - 3 * t2 + 1) * h[k] + (t3 - 2 * t2 + t) * dx * m[k]
           + (-2 * t3 + 3 * t2) * h[k + 1] + (t3 - t2) * dx * m[k + 1];
  }
  return lut;
})();
const PLUT_N = PLUT.length - 1;

/* Derived, never hand-typed: heightAt returns this outside the meshed apron, so
   if it disagrees with profile(U_MAX) by even a metre it cuts a circular step
   through the seabed at the mesh rim. */
const SEAFLOOR = PLUT[PLUT_N] * PLAT;

function profile(u) {
  if (u <= 0) return PLUT[0];
  if (u >= U_MAX) return PLUT[PLUT_N];
  const f = (u / U_MAX) * PLUT_N, i = f | 0;
  return PLUT[i] + (PLUT[i + 1] - PLUT[i]) * (f - i);
}
/** |dh/du| in metres per unit u — drives the ring distribution */
function profileSlope(u) {
  const e = 0.004;
  return Math.abs(profile(u + e) - profile(u - e)) / (2 * e) * PLAT;
}

/* ------------------------------------------------------------------ */
/* 2. plan-form — the outline is not a circle                           */
/* ------------------------------------------------------------------ */
/* PLAN. At 0.190 on the first lobe the outline was a slightly dented circle and
   the base of the mass drew one dead-level horizontal line across 1400 px with
   no depth cue in it at all. At 0.30 a headland projects 60 m further seaward
   than the bay beside it, so the waterline has near and far in it and the
   silhouette stops being a symmetric loaf. */
function planformR(ca, sa) {
  const l1 = fbm(ca * 1.30 + 17.4, sa * 1.30 - 6.1, 3);
  const l2 = fbm(ca * 2.95 - 31.2, sa * 2.95 + 12.7, 3);
  const l3 = fbm(ca * 6.30 + 3.3, sa * 6.30 - 22.4, 2);
  return RAD * (0.930 + 0.300 * l1 + 0.092 * l2 + 0.040 * l3);
}

/* WATERLINE OFFSET, per sector. The plan radius alone moves the shore in and
   out but keeps it at exactly y = 0 everywhere, which is the flat line. This
   raises or drops the rock by up to 9 m in the band around the waterline, so
   some sectors drown to -8 m and read as a bay and others run out as an awash
   reef with the swell breaking over it. */
function waterlineOffset(ca, sa) {
  return 9.0 * fbm(ca * 1.05 - 44.0, sa * 1.05 + 19.0, 2);
}

/* ------------------------------------------------------------------ */
/* 2b. STRIKE AND DIP — the island has a direction, not just a centre   */
/* ------------------------------------------------------------------ */
/* THE ROUND-1 FAILURE, IN ONE LINE: every field in heightAt was a function of
   (u, a), so every level set was an arc concentric with the centre and the bed
   quantisation drew those arcs as a wedding cake. Real flysch has ONE strike
   and ONE dip held across the whole outcrop; the beds cut the coastline
   obliquely and the eye reads a place instead of a lathe operation.
   `s` runs ALONG strike, `c` runs across it. Everything that carries readable
   relief is now written in (s, c) and the radial terms are demoted to the mass
   shape and the sea cliff, which is all the polar grid was ever buying. */
const STRIKE = 0.611;                              // ~35 deg
const STK_C = Math.cos(STRIKE), STK_S = Math.sin(STRIKE);

/* ------------------------------------------------------------------ */
/* 3. clefts, sea caves, summits                                        */
/* ------------------------------------------------------------------ */
/* angles are atan2(z-CZ, x-CX); every hero camera sits on the a = 0.9 .. 1.6
   arc, so the readable geology is concentrated there. */
/* Deeper and reaching further in than before. A cleft that stops at u = 0.5 is
   a gully on the flank; one that reaches 0.34 cuts the CREST, and a notched
   crest is most of what stops the approach silhouette reading as a loaf. */
/* FIVE OF THE SEVEN ARE LINEAR NOW. Placed by angle they radiated from the
   centre like the spokes of a wheel — the single loudest tell that the mass was
   a solid of revolution. A cleft in flysch opens along a JOINT, and joints run
   in parallel sets: constant `c` (perpendicular to strike) or constant `s`.
   These sit on parallel lines of constant `c`, spaced 96-150 m apart, so they
   cut the coastline obliquely at two places each and the crest is notched by
   straight gullies instead of by a starburst. Two radial ones survive because
   the sea cliff genuinely does erode radially into the plug. */
const CLEFTS = [
  { lin: 1, c0: -232, w: 34, depth: 46, from: 0.30, seed: 3.1, ta: -2.42 },
  { lin: 1, c0: -96, w: 26, depth: 33, from: 0.36, seed: 11.7, ta: -1.02 },
  { lin: 1, c0: 42, w: 24, depth: 30, from: 0.36, seed: 5.4, ta: 0.36 },
  { lin: 1, c0: 168, w: 31, depth: 42, from: 0.32, seed: 19.2, ta: 1.94 },
  { lin: 1, c0: 292, w: 20, depth: 24, from: 0.42, seed: 27.8, ta: 2.86 },
  { a: -0.30, w: 0.040, depth: 20, from: 0.56, seed: 41.5 },
  { a: 1.18, w: 0.048, depth: 27, from: 0.48, seed: 63.9 },
];
for (const c of CLEFTS) {
  const tr = 0.905 * RAD * 0.94;
  const ta = c.lin ? c.ta : c.a;
  c.tx = CX + tr * Math.cos(ta); c.tz = CZ + tr * Math.sin(ta);
}
/* Cave mouths. `w` is an angular sigma: at the 400 m shoreline the polar grid
   only puts a vertex every 5.2 m of arc, so a sigma under ~0.03 rad is a hole
   two vertices wide and can only ever alias. Widened, and the depths pulled
   back to what a 1.4 m ring pitch can actually carry as an overhang. */
const CAVES = [
  { a: 1.52, w: 0.055, y: 2.6, h: 5.4, depth: 13 },
  { a: 0.72, w: 0.044, y: 2.0, h: 4.6, depth: 10 },
  { a: -1.85, w: 0.050, y: 2.9, h: 5.0, depth: 11 },
  { a: 2.55, w: 0.038, y: 1.6, h: 4.0, depth: 8 },
];
/* The natural summits. Heights back up: at 32/22/16 against a 96 m plateau the
   crest was a smooth arc with three faint swells on it, and the approach frame
   read as a loaf of bread. The soft ceiling at PEAK - 22 compresses whatever
   these overshoot, so they can be asked for generously; what matters is that
   the ridge line has real high and low points to be notched between. */
/* All four are elongated ALONG STRIKE now (rot near 0.61 rad, 2:1 axes). Placed
   at four unrelated rotations they gave the crest four unrelated grains and the
   mass had no attitude; a real plug's summits are the resistant beds standing
   proud, so they run the same way the beds do. */
/* ONE OF THEM IS A SUBSIDIARY SUMMIT, NOT A BUMP ON THE FLANK. All four used to
   sit inside 236 m of centre at h 26-47 against a 96 m plateau, so every one of
   them was swallowed by the dome and the approach crest ran as a single smooth
   convex arc from edge to edge with the castle dead centre — a symmetric loaf.
   A mass reads as a place when the ridge has a MAIN summit and a lesser one with
   a real col between them. The third crag goes out to 326 m from centre on the
   +Z side (the side every hero camera stands on) at h 58 with sharp 2.2, which
   is a peak rather than a swell, and it breaks the arc at about a third of the
   frame width instead of decorating its middle. */
const CRAGS = [
  { x: CX - 172, z: CZ + 138, rot: 0.66, ra: 118, rb: 52, h: 47, sharp: 1.35 },
  { x: CX + 206, z: CZ - 88, rot: 0.55, ra: 106, rb: 46, h: 34, sharp: 1.55 },
  { x: CX - 96, z: CZ + 312, rot: 0.70, ra: 96, rb: 44, h: 58, sharp: 2.20 },
  // seaward shoulder, sat squarely in the approach and castle camera arc
  { x: CX + 132, z: CZ + 198, rot: 0.58, ra: 100, rb: 42, h: 31, sharp: 1.62 },
  /* THE COUNTERWEIGHT. CRAGS[2] carries the left of the approach frame and
     nothing balanced it, so the mass stayed a broad convex loaf with the keep at
     the apex dead centre between two near-equal 22 degree flanks — a shape no
     plate has. SWNS puts the keep on a SHOULDER with the ground still rising
     behind it and a separate lower headland stepping down to one side. This is
     that headland: a genuine col opens at about a third of frame width on the
     right, so the crest reads as two masses with a saddle rather than one dome. */
  { x: CX + 290, z: CZ + 90, rot: 0.61, ra: 130, rb: 48, h: 44, sharp: 1.90 },
];

function cleftMask(a, u, sc, cc) {
  let m = 0;
  for (let i = 0; i < CLEFTS.length; i++) {
    const c = CLEFTS[i];
    let g;
    if (c.lin) {
      /* the gully wanders along its own length, otherwise it is a saw cut */
      const dc = cc - c.c0 - 13.0 * S.noise2(sc * 0.0043, c.seed);
      if (Math.abs(dc) > c.w * 2.6) continue;
      g = Math.exp(-(dc * dc) / (2 * c.w * c.w));
    } else {
      const da = angDiff(a + 0.085 * S.noise2(u * 3.6, c.seed), c.a);
      if (Math.abs(da) > c.w * 3.4) continue;
      g = Math.exp(-(da * da) / (2 * c.w * c.w));
    }
    const v = g * smoothstep(c.from, c.from + 0.16, u) * smoothstep(1.06, 0.90, u) * c.depth;
    if (v > m) m = v;
  }
  return m;
}

/* ------------------------------------------------------------------ */
/* 4. the switchback road                                               */
/* ------------------------------------------------------------------ */
const ROAD = (() => {
  const A_MID = 1.30;               // faces the approaching fleet
  /* STATION SPACING IS THE ROOT CAUSE OF THE STRAY RIBBON. 7 x 9 = 64 stations
     over ~700 m of road is 11 m of spacing against a terrain pitch of 2.4-4.4 m,
     so between one station and the next the mesh draws three or four vertices of
     carved corridor the ribbon knows nothing about and the ribbon cuts the
     corner straight through the rock and back out. At SUB 26 the stations sit at
     ~3.8 m, inside the mesh pitch, and the ribbon can actually follow the
     corridor it lies in. Everything else in item 1 is a belt on top of this. */
  const LEGS = 7, SUB = 26;
  const U0 = 0.890, U1 = 0.402;     // landing shelf at the cliff foot -> plateau rim
  const pts = [];
  let u = U0;
  const du = (U0 - U1) / LEGS;
  for (let leg = 0; leg < LEGS; leg++) {
    const s0 = (leg % 2 === 0) ? -1 : 1;
    const sp0 = lerp(0.215, 0.095, leg / (LEGS - 1));
    const sp1 = lerp(0.215, 0.095, (leg + 1) / (LEGS - 1));
    for (let i = (leg === 0 ? 0 : 1); i <= SUB; i++) {
      const t = i / SUB;
      const a = A_MID + s0 * lerp(sp0, -sp1, t) + 0.020 * Math.sin(t * 6.3 + leg * 2.1);
      const uu = u - du * t;
      const ca = Math.cos(a), sa = Math.sin(a);
      const d = uu * planformR(ca, sa);
      pts.push({ x: CX + d * ca, z: CZ + d * sa, u: uu, a });
    }
    u -= du;
  }
  let total = 0;
  const arc = [0];
  for (let i = 1; i < pts.length; i++) {
    total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
    arc.push(total);
  }
  const Y0 = 5.0, Y1 = PLAT - 2.4;
  for (let i = 0; i < pts.length; i++) {
    const f = arc[i] / total;
    pts[i].y = lerp(Y0, Y1, f * f * (3 - 2 * f) * 0.66 + f * 0.34);
    pts[i].s = arc[i];
  }
  /* THE BENCH WIDTH IS NOT CONSTANT. A cut of the same width for 700 m is a
     drawing, not an excavation — the critic read the ribbon as "a constant-width
     flat plate" and constant width was half of that. A real hill road is widened
     where the rock let it be and pinched where it did not, and the switchback
     landings are wider than the legs. Deterministic, phase-locked to arc length
     so the deck geometry and the carve agree exactly. */
  for (let i = 0; i < pts.length; i++) {
    const s = pts[i].s !== undefined ? pts[i].s : arc[i];
    pts[i].hw = 2.35 + 0.85 * Math.sin(s * 0.0182 + 1.7) + 0.42 * Math.sin(s * 0.061 - 0.4);
  }
  const segs = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p = pts[i], q = pts[i + 1];
    /* the outward (seaward, downhill) unit normal of the segment, solved once so
       heightAt can tell the CUT side from the FILL side without a cross product
       per query. Same test the ribbon builder uses, so the two never disagree. */
    let tx = q.x - p.x, tz = q.z - p.z;
    const tl = Math.max(Math.hypot(tx, tz), 1e-5); tx /= tl; tz /= tl;
    const sgn = ((p.x - CX) * -tz + (p.z - CZ) * tx) > 0 ? 1 : -1;
    segs.push({
      x0: p.x, z0: p.z, y0: p.y, dx: q.x - p.x, dz: q.z - p.z, dy: q.y - p.y,
      ox: -tz * sgn, oz: tx * sgn, hw0: p.hw, hw1: q.hw,
      len2: Math.max((q.x - p.x) ** 2 + (q.z - p.z) ** 2, 1e-6),
      minx: Math.min(p.x, q.x) - 30, maxx: Math.max(p.x, q.x) + 30,
      minz: Math.min(p.z, q.z) - 30, maxz: Math.max(p.z, q.z) + 30,
    });
  }
  const xs = pts.map((p) => p.x), zs = pts.map((p) => p.z);
  return {
    pts, segs,
    minx: Math.min.apply(null, xs) - 20, maxx: Math.max.apply(null, xs) + 20,
    minz: Math.min.apply(null, zs) - 20, maxz: Math.max.apply(null, zs) + 20,
  };
})();

/** d = unsigned cross-track distance, y = deck height, s = SIGNED cross-track
 *  (negative uphill / inboard, positive downhill / seaward), hw = bench half-width */
const _road = { d: 1e9, y: 0, s: 0, hw: 2.6 };
function roadQuery(x, z) {
  _road.d = 1e9; _road.y = 0; _road.s = 0; _road.hw = 2.6;
  if (x < ROAD.minx || x > ROAD.maxx || z < ROAD.minz || z > ROAD.maxz) return _road;
  for (let i = 0; i < ROAD.segs.length; i++) {
    const g = ROAD.segs[i];
    if (x < g.minx || x > g.maxx || z < g.minz || z > g.maxz) continue;
    const t = clamp(((x - g.x0) * g.dx + (z - g.z0) * g.dz) / g.len2, 0, 1);
    const px = g.x0 + g.dx * t, pz = g.z0 + g.dz * t;
    const d = Math.hypot(x - px, z - pz);
    if (d < _road.d) {
      _road.d = d;
      _road.y = g.y0 + g.dy * t;
      _road.s = (x - px) * g.ox + (z - pz) * g.oz;
      _road.hw = g.hw0 + (g.hw1 - g.hw0) * t;
    }
  }
  return _road;
}

/* ------------------------------------------------------------------ */
/* 5. THE HEIGHT FIELD                                                  */
/* ------------------------------------------------------------------ */
/* BEDDING ATTITUDE. This is the single most load-bearing number in the module.
   The plates are not horizontal strata seen from the side — they are a stack of
   beds DIPPING at about 21 deg, and the wide flat faces in every reference frame
   are dip slopes: places where erosion has stripped a bed and left the top of
   the next one exposed. A heightfield only produces those where the terrain
   gradient nearly matches the bedding gradient, so the dip has to be in the same
   ballpark as the island's own flank slope (~0.33 over the mid band). At the old
   (0.078, 0.045) — a 5 deg dip — every bed crossed the flank almost square and
   the terracing could only ever make a 6 m stair. */
/* A 21 deg dip put the bedding gradient close to the flank gradient over most
   of the mid band, which is the condition for a DIP SLOPE — a wide flat face.
   Wide flat faces are what turned the rock into carved soap: the quantisation
   had nothing to stair against, so the mesh came out as a set of smooth tilted
   plates with rounded joins and no fracture anywhere. The plates want the beds
   to run NEAR HORIZONTAL against a 0.33 flank, so every bed crosses the slope
   and terminates in a riser. Terraces, not ramps. */
/* DIP IS PERPENDICULAR TO STRIKE. It was not — (0.052, 0.163) pointed 1.26 rad
   while the strike ran at 0.611, which is 37 degrees out of square, so the bed
   traces and the ridge grain disagreed and neither one read. Derived from
   STRIKE now so the two can never drift apart again: ~9.7 deg of dip descending
   toward the fleet, down the +Z side where every hero camera sits. */
const DIP_MAG = 0.171;
const DIP_X = -STK_S * DIP_MAG, DIP_Z = STK_C * DIP_MAG;
/* MAJOR UNITS, NOT INDIVIDUAL BEDS. At 11.2 m the island carried forty-odd
   identical steps between the waterline and the plateau and the render came back
   as corduroy — a machined ripple wrapping the whole mass, which is one of the
   two things that made it read as carved soap. Count the benches on the
   reference plates instead: gotspain7 has eight to twelve of them on a 200 m
   face, so the unit that actually reads is 18-25 m, not 11. Each step is now
   twice as tall and half as frequent, which is what turns a ripple into a
   terrace. The 11 m strata inside a unit survive as albedo (uBed.w drives the
   seam and bleach terms) and as normal-map grain, where they cost no geometry
   and cannot alias. */
const BED = 19.0;                     // metres of major resistant unit
/* THE GRID THE FIELD WILL BE SAMPLED ON. heightAt is analytic and knows nothing
   about the mesh, and that is exactly how the saw got built: the bedding riser
   was allowed to be narrower than one grid cell, so whether a vertex landed on
   it or beside it was a coin flip and the loser stood a full bed proud. build()
   writes the real NT here before buildRock runs, and the quantiser clamps the
   riser against it. A field that cannot be sampled is not geology, it is noise. */
let GRID_NT = 576;
const TAU = Math.PI * 2;

/* GONE. This used to carry "am I on a bedding riser" from the bedding block to
   the joint block, so the joints could be loudest exactly at a terrace edge.
   That is a good idea for a wide riser and a fatal one for a narrow one: once
   the riser was one grid cell wide the flag flipped between adjacent tangential
   vertices and modulated the joint amplitude into a comb of one-cell fins along
   every terrace lip. The joints are gated on the radial silhouette slope alone
   now — a smooth field — with high floors so the plateau still fractures. */

/** how far unit n stands proud of the soft mudstone around it, 0..1 */
/* THE DISTRIBUTION IS THE POINT, not the value. (1 - |simplex|)^2 has almost all
   of its mass between 0.35 and 0.7 — simplex noise is rarely near its extremes —
   so every bed came out equally resistant and the outcrop was one wavelength
   across the entire island. Real flysch is bimodal: long runs of soft beds that
   weather flush and read as a single slope, punctuated by a resistant one that
   stands as a cliff. Two incommensurate scales (packets of ~13 units, then the
   unit itself) pushed through a gain and a smoothstep gives a field that
   actually reaches both ends, so consecutive soft units merge into one 40-60 m
   ramp and the hard one after them is a genuine face. */
function bedHard(n) {
  const packet = S.noise2(n * 0.078 + 4.1, 19.3);
  const one = S.noise2(n * 0.63 + 11.2, 3.7);
  const v = sat((0.50 + 0.36 * packet + 0.44 * one - 0.32) * 1.62);
  return v * v * (3 - 2 * v);
}

/* ------------------------------------------------------------------ */
/* COLUMNAR JOINTING — the vertical half of the geology                 */
/* ------------------------------------------------------------------ */
/* Bedding supplies horizontal planes. No smooth noise field can ever supply a
   VERTICAL fracture face, because a heightfield built from band-limited noise
   has a bounded gradient everywhere by construction — which is exactly why the
   de-shard round came back as soap. A Voronoi cell in plan carrying a CONSTANT
   height offset does supply one: the sides are vertical because the offset is
   piecewise constant, the top is flat because it is constant, and the boundary
   carries a groove the AO sweep can find. That is a prism, and a field of them
   is columnar jointing.
   Cell pitch is ~4x the worst tangential grid pitch. Finer than that and a
   prism is two vertices wide, which is not geology, it is speckle. */
/* CELL PITCH IS SET BY WHAT THE FRAME CAN RESOLVE, NOT BY WHAT BASALT DOES.
   Measured on the built mesh: 81% of the above-water area is steeper than 45
   degrees and 56% is steeper than 70. The rock is not soft — it is fractured at
   3-5 m, and at the 760 m the hero cameras stand off that is 5 px a facet, so
   TAA and the downsample average the whole mosaic into exactly the soft satin
   the last round shipped. Fracture only READS at 800 m if the blocks are tens of
   metres across. So the hierarchy is re-weighted upward: the master set carries
   most of the amplitude at a pitch the eye can actually resolve, and the fine
   set is demoted to grain for the close cameras. */
const JOINT_C = 86.0;   // master fracture — breaks the plug into angular masses
const JOINT_A = 30.0;   // secondary set — serrates the terrace edges
const JOINT_B = 9.6;    // the columns themselves — grain, readable only up close

/* integer spatial hash. Deterministic by construction (same cell -> same value
   forever), which is what the build needs; rng() is a sequence and cannot be
   indexed by position. core/noise.js worley2 uses a sin-hash for the same job;
   this one is ~6x faster and heightAt calls it 800k times per build. */
function hashCell(a, b, s) {
  let n = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263) + s * 1274126177) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

const _jt = { off: 0, edge: 0 };
/**
 * blended cell offset (-1..1) and a boundary groove mask (0..1).
 * `gw` is the groove half-width in METRES. It is not optional and it has no
 * default: the previous round added the parameter, left every call site on the
 * old four-argument form, and `smoothstep(0, undefined, gap)` returned NaN — so
 * `edge` was NaN, every y that touched it was NaN, and 83% of the rock mesh
 * (everything outside u ~ 0.08, where the joint block switches on) had a NaN
 * height and was silently dropped by the rasteriser. tools/check.js cannot see
 * that class of bug; tools/inspect.js can, as a NaN bounding box.
 */
function jointSet(x, z, m, seed, gw) {
  const xs = x / m, zs = z / m;
  const xi = Math.floor(xs), zi = Math.floor(zs);
  let d1 = 1e9, d2 = 1e9, bx = 0, bz = 0, cx2 = 0, cz2 = 0;
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const cx = xi + i, cz = zi + j;
      /* RHOMBS, NOT HEXAGONS. Full jitter on both axes gives a Voronoi that is
         statistically hexagonal, and a field of near-identical rounded hexagons
         is upholstery, not fracture. Squashing the jitter on one axis to 0.35
         pins the sites into rows, so the cells come out as long rhomboidal
         blocks with two dominant wall directions — which is what a jointed
         outcrop does, and it lines the blocks up with the outcrop trace. */
      const fx = cx + hashCell(cx, cz, seed);
      const fz = cz + 0.5 + (hashCell(cx, cz, seed + 97) - 0.5) * 0.35;
      const dx = fx - xs, dz = fz - zs;
      const d = dx * dx + dz * dz;
      if (d < d1) { d2 = d1; cx2 = bx; cz2 = bz; d1 = d; bx = cx; bz = cz; }
      else if (d < d2) { d2 = d; cx2 = cx; cz2 = cz; }
    }
  }
  const o1 = hashCell(bx, bz, seed + 311) * 2 - 1;
  const o2 = hashCell(cx2, cz2, seed + 311) * 2 - 1;
  const gap = (Math.sqrt(d2) - Math.sqrt(d1)) * m;   // metres from the cell wall
  /* THE RISER HAS A WIDTH. A truly piecewise-constant offset is a
     one-vertex-wide discontinuity, and the two triangles of every quad that
     straddles it get wildly different normals — which shades as a herringbone
     of thin bright slivers over the whole surface and reads as crumpled foil,
     not rock. Blending to the midpoint of the two cells across JOINT_W metres
     turns each wall into a proper two-cell wedge. At 4.6 m against a 2.7-4.4 m
     grid pitch it is still a 50-70 degree face, which is a fracture; below the
     grid pitch it is only aliasing. */
  /* 3.2 m -> 1.7 m. At 3.2 the wall was WIDER than the 2.4-4.4 m grid pitch, so
     the mesh resolved it as a smooth ramp and every columnar prism came out as a
     dome — the vertical half of the geology was being averaged away before it
     was ever drawn. At 1.7 the transition falls inside a single cell, which is
     the only way a heightfield can express a vertical face, and it is still two
     cells from wall to wall so the crumpled-foil aliasing the old comment warns
     about cannot come back. */
  /* THE WALL WIDTH IS PER CELL, and this is what stopped the lattice reading as
     quilting. One fixed 1.7 m wall on an 86 m cell is a 2% transition, so every
     block interior was equally dead flat and every wall equally soft — a
     repeating grid of identical rounded rectangles with identical creases, which
     is upholstery. Hashing the width per cell over 0.6-4.0 m gives some blocks a
     knife edge and others a weathered shoulder, and the eye stops finding the
     lattice because there is no longer one to find. */
  /* AND THE FLOOR OF THAT RANGE IS THE HERRINGBONE, which the comment four
     blocks up describes exactly and then the per-cell hash reintroduced: "a
     truly piecewise-constant offset is a one-vertex-wide discontinuity, and the
     two triangles of every quad that straddles it get wildly different normals
     — which shades as a herringbone of thin bright slivers". At 0.6 m against
     the 4.75 m tangential pitch at the rim a wall IS that discontinuity, and
     about a third of cells hash below 1.7 m. It clusters, because the width is
     a function of the cell rather than of position; it is radial, because joint
     walls are; and a radial comb is invisible to every extremum filter in
     section 2 by construction — which is why it survived the riser-width
     guarantee, the reach-2 and reach-3 sweeps and the sculpt anti-fold fix
     without changing at all.
     3.0-6.6 m keeps the per-cell variety the lattice fix needs (some blocks
     knife-edged, some weathered) while putting the narrowest wall at 0.63 of a
     rim cell and 1.1 of a mid-band cell, so no wall is ever sampled narrower
     than the grid can draw it. */
  const ww = 3.0 + 3.6 * hashCell(bx, bz, seed + 523);
  const t = smoothstep(0, ww, gap);
  _jt.off = lerp((o1 + o2) * 0.5, o1, t);
  /* A STEP MAY BE NARROWER THAN THE GRID PITCH. A GROOVE MAY NOT.
     This is the asymmetry that cost a round. `off` is a step: sample it at any
     phase and you get a monotone transition, so a 1.7 m wall on a 4.4 m grid
     just draws as one vertical cell, which is exactly what is wanted. `edge` is
     a delta — a narrow negative spike — and whether a vertex lands inside it is
     a coin flip, so at 2.1 m on a 4.4 m grid it printed ±5 m of alternating
     height along every cell wall and the terrace shoulders grew a comb of
     radial fins. The groove now spans at least one full cell, so it is drawn
     rather than sampled, and it reads as the cleft it is meant to be. */
  _jt.edge = 1 - smoothstep(0, gw, gap);
  return _jt;
}

/* ------------------------------------------------------------------ */
/* THE GRADIENT OF THE PRE-BEDDING FIELD, MEASURED                      */
/* ------------------------------------------------------------------ */
/* The quantiser's riser-width clamp needs to know how fast the natural surface
   climbs per grid cell, and for three rounds it guessed: profileSlope(u), which
   is the RADIAL silhouette gradient. The riser aliases TANGENTIALLY, along j,
   where the cell is d * TAU / NT — 4.69 m at the rim — and the tangential
   gradient out there is not set by the profile at all. It is set by the 22 m
   anisotropic macro fbm and by the crags, and it runs 3-5x the number the clamp
   was using. So the clamp allowed a riser narrower than one cell on exactly the
   rim rings where the fish-skeleton comb printed, every round, through every
   despiker downstream.
   Measure it instead. NAT_ONLY short-circuits heightAt just before the flysch,
   so the field being differenced is bit-for-bit the field the quantiser sees,
   with no second copy to drift. 257^2 samples of it — 8% of what one build
   already spends on heightAt — then a 3x3 dilation, because a clamp that is
   only correct AT the sample point is not a clamp. */
/* 257 -> 385, i.e. 3.23 m instead of 4.84 m. The 3x3 dilation makes the lookup
   the max gradient within one CELL of the sample, and that is only the right
   quantity if the cell is the mesh's cell. At 4.84 m the dilation reached 10 m
   across, took the worst gradient anywhere in that neighbourhood, and switched
   the terracing off over most of the mid band — the mesh came back smooth for a
   reason that was pure measurement error. */
let NAT_ONLY = false;
const GRD_N = 385, GRD_EXT = 620;
const GRD_CELL = (GRD_EXT * 2) / (GRD_N - 1);
let GRD = null;

/* radial pitch of the built rings, by u. The tangential pitch is analytic; the
   radial one comes out of ringUs and is 0.9-5 m depending on where the arc
   length solver put the rings, and in the mid band it is the LARGER of the two.
   Clamping against the tangential pitch alone therefore under-constrains the
   riser exactly where the treads are widest. */
const RP_N = 512;
let RPITCH = null, RU_G = null;

function buildRingPitch(NR) {
  RU_G = ringUs(NR);
  RPITCH = new Float32Array(RP_N);
  const planTyp = RAD * 0.98;
  for (let k = 0; k < RP_N; k++) {
    const u = U_MAX * k / (RP_N - 1);
    // nearest ring gap, in metres of plan
    let lo = 0, hi = NR - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (RU_G[m] <= u) lo = m; else hi = m; }
    RPITCH[k] = Math.max((RU_G[hi] - RU_G[lo]) * planTyp, 0.5);
  }
}
function ringPitch(u) {
  if (!RPITCH) return 3.0;
  let f = (u / U_MAX) * (RP_N - 1);
  if (!(f > 0)) f = 0; else if (f > RP_N - 1) f = RP_N - 1;
  const i = f | 0;
  return RPITCH[i];
}

function buildGradField() {
  const h = new Float32Array(GRD_N * GRD_N);
  NAT_ONLY = true;
  for (let j = 0; j < GRD_N; j++) {
    const z = CZ - GRD_EXT + j * GRD_CELL;
    for (let i = 0; i < GRD_N; i++) h[j * GRD_N + i] = heightAt(CX - GRD_EXT + i * GRD_CELL, z);
  }
  NAT_ONLY = false;
  const raw = new Float32Array(GRD_N * GRD_N);
  for (let j = 0; j < GRD_N; j++) for (let i = 0; i < GRD_N; i++) {
    const i0 = i > 0 ? i - 1 : 0, i1 = i < GRD_N - 1 ? i + 1 : GRD_N - 1;
    const j0 = j > 0 ? j - 1 : 0, j1 = j < GRD_N - 1 ? j + 1 : GRD_N - 1;
    const gx = (h[j * GRD_N + i1] - h[j * GRD_N + i0]) / ((i1 - i0) * GRD_CELL);
    const gz = (h[j1 * GRD_N + i] - h[j0 * GRD_N + i]) / ((j1 - j0) * GRD_CELL);
    raw[j * GRD_N + i] = Math.hypot(gx, gz);
  }
  GRD = new Float32Array(GRD_N * GRD_N);
  for (let j = 0; j < GRD_N; j++) for (let i = 0; i < GRD_N; i++) {
    let m = 0;
    for (let dj = -1; dj <= 1; dj++) {
      const jj = j + dj < 0 ? 0 : (j + dj > GRD_N - 1 ? GRD_N - 1 : j + dj);
      for (let di = -1; di <= 1; di++) {
        const ii = i + di < 0 ? 0 : (i + di > GRD_N - 1 ? GRD_N - 1 : i + di);
        const v = raw[jj * GRD_N + ii];
        if (v > m) m = v;
      }
    }
    GRD[j * GRD_N + i] = m;
  }
}

function natGrad(x, z) {
  if (!GRD) return 0.60;
  let fx = (x - (CX - GRD_EXT)) / GRD_CELL, fz = (z - (CZ - GRD_EXT)) / GRD_CELL;
  if (!(fx > 0)) fx = 0; else if (fx > GRD_N - 1.001) fx = GRD_N - 1.001;
  if (!(fz > 0)) fz = 0; else if (fz > GRD_N - 1.001) fz = GRD_N - 1.001;
  const i = fx | 0, j = fz | 0, tx = fx - i, tz = fz - j;
  const a = GRD[j * GRD_N + i], b = GRD[j * GRD_N + i + 1];
  const c = GRD[(j + 1) * GRD_N + i], e = GRD[(j + 1) * GRD_N + i + 1];
  return (a + (b - a) * tx) * (1 - tz) + (c + (e - c) * tx) * tz;
}

function heightAt(x, z) {
  const px = x - CX, pz = z - CZ;
  const d = Math.hypot(px, pz);
  // the guard has to sit outside the meshed apron (U_MAX x a plan radius that
  // peaks near 1.25 x RAD), or it cuts a 14 m circular step through the seabed
  if (d > RAD * 1.95) return SEAFLOOR;

  const inv = d > 1e-4 ? 1 / d : 0;
  const ca = px * inv, sa = pz * inv;
  const a = Math.atan2(pz, px);
  const u = d / planformR(ca, sa);
  if (u > U_MAX) return SEAFLOOR;

  let y = profile(u) * PLAT;

  /* along strike / across strike. every readable field below is written in
     these, not in (u, a) */
  const sc = px * STK_C + pz * STK_S;
  const cc = -px * STK_S + pz * STK_C;

  /* --- two cliff tiers: an upper crag band and the sea cliff ---------- */
  const cleft = cleftMask(a, u, sc, cc);
  const cliffV = sat(0.42 + 1.05 * (fbm(ca * 1.9 + 51.3, sa * 1.9 - 8.8, 3) * 0.5 + 0.5));
  // sits just INSIDE the profile plunge so the two stack into one 55-60 m face
  const uc = 0.866 + 0.024 * fbm(ca * 2.4 + 41.0, sa * 2.4 - 13.0, 3);
  y += 27.5 * cliffV * smoothstep(uc + 0.017, uc - 0.017, u) * sat(1 - cleft / 22);
  const uc2 = 0.648 + 0.048 * fbm(ca * 1.6 - 22.0, sa * 1.6 + 30.0, 3);
  y += 15.0 * cliffV * smoothstep(uc2 + 0.030, uc2 - 0.030, u) * sat(1 - cleft / 26);

  /* --- macro mass ------------------------------------------------------ */
  /* TWO octaves, 163 m and 80 m, and the 47 m term is gone entirely.
     A bedding plane only runs flat for tens of metres while the total gradient
     of (y + dip) stays near zero, so every octave of "detail" added here is
     paid for directly in plate width: with the old 4-octave macro plus a
     cross-cutting ridged blade field the measured plates were 9-12 m, against
     the 30-60 m the reference plates carry. All the mid-scale relief is the
     bedding's job now, where it comes out aligned instead of fighting. */
  /* ANISOTROPIC, 1:4 STRETCHED ALONG STRIKE, and three times the amplitude it
     carried in round 1. This is the term that decides whether the island has a
     direction or only a centre. Isotropic at 7 m it produced gentle round swells
     that the bed quantisation stepped into concentric rings; stretched 1:4 along
     strike at 22 m every ridge and gully runs the SAME way across the whole
     mass, the across-strike gradient is steep enough (0.4-0.5) that every bed
     terminates in a riser, and the quantisation stairs across them into long
     parallel outcrop lines that cut the coastline obliquely. That is the whole
     of item 3 and it is the difference between frame A and frame B. */
  /* THREE OCTAVES -> TWO, AND THIS IS THE FOLDED-CLOTH READ.
     The base wavelength across strike is 100 m; a third octave takes it to 25 m,
     and 25 m of SMOOTH swell is exactly the size of the rounded lobes the crops
     show — big soft bolsters with the bedding trace draped over them like a
     knitted cover. A heightfield built from band-limited noise has a bounded
     gradient by construction, so every metre of amplitude spent at 25 m is a
     metre that CANNOT be a fracture face; and the level sets of a bedding plane
     family over a dome are contour lines, which is precisely the "hugs the
     surface like a contour map" the blind comparison called paint.
     The amplitude does not change and the mass keeps its shape and its
     direction. What changes is that the 25-40 m band is now carried by the
     joint sets below, which are piecewise constant inside a cell and therefore
     CAN be flat with a corner on it. Same energy, hard instead of soft. */
  const macroW = smoothstep(0.10, 0.34, u) * smoothstep(1.20, 0.98, u);
  y += 22.0 * fbm(sc * 0.0025, cc * 0.010, 2) * macroW;
  /* a second, finer across-strike corrugation so the outcrop lines have a
     rhythm inside the 100 m one instead of one wavelength everywhere */
  /* 6.0 -> 3.6. This octave is a SMOOTH 37 m swell and the master joint blocks
     have to sit flat on top of it; at 6 m it was curving every block face by
     enough that the face stopped being a plane, and a curved face reads as soap
     no matter how sharp its edges are. The blocks supply the mid-scale relief
     now; this only keeps them from lining up. */
  /* 3.6 -> 1.8, same argument one scale down: this is a smooth 37 m swell and
     the block faces have to sit flat on it. */
  y += 1.8 * fbm(sc * 0.0060 + 31.0, cc * 0.0270 - 14.0, 2) * macroW;

  /* --- the natural summits, BEFORE the bedding so they get bedded too --- */
  for (let i = 0; i < CRAGS.length; i++) {
    const c = CRAGS[i];
    const dx = x - c.x, dz = z - c.z;
    const cc = Math.cos(c.rot), ss = Math.sin(c.rot);
    const ex = (dx * cc + dz * ss) / c.ra, ez = (-dx * ss + dz * cc) / c.rb;
    const dd = Math.hypot(ex, ez);
    if (dd >= 1) continue;
    // ONE octave at ~110 m. The old 3-octave ridged term put +/-10 m of relief
    // at 9 m spacing on top of a 32 m dome and turned every crag into a hedgehog.
    // A crag is a MASS; its surface detail is the bedding's job, not the dome's.
    y += c.h * Math.pow(1 - dd, c.sharp) * (0.86 + 0.20 * S.noise2(dx * 0.009, dz * 0.009));
  }

  /* --- the mass has a front and a back --------------------------------- */
  /* Every field above is symmetric about the centre in the only sense that
     matters to the approach camera: the +Z flank and the -Z flank were built by
     the same terms with the same statistics, so the silhouette came out as a
     mirrored loaf with near-equal 22 degree sides. Real headlands have a
     windward face and a lee one. Shedding a tenth of the height off the
     across-strike back over the mid band tips the whole mass, so the far flank
     falls away sooner than the near one and the crest stops being an axis of
     symmetry. Written on `cc` rather than on z so it stays square to the
     bedding — a lee slope in flysch is a dip slope, and dip is what cc measures. */
  if (y > 0) {
    const lee = sat((-cc - 60) / (RAD * 0.55))
              * smoothstep(0.44, 0.60, u) * smoothstep(0.86, 0.72, u);
    /* 0.10 -> 0.16. At a tenth the tip was measurable but not visible: the
       silhouette still read as symmetric about the keep. The far flank has to
       fall away VISIBLY sooner than the near one for the mass to have a front. */
    y -= y * 0.16 * lee;
  }

  /* --- clefts and gullies ---------------------------------------------- */
  y -= cleft;

  /* --- per-sector waterline: bays that drown, reefs that run out -------- */
  /* Applied here, before the bedding, so the beds stair over it and the
     drowned sectors keep their outcrop lines running out under the water
     instead of stopping on a clean arc. Gated on y itself at both ends so it
     can never step the seabed or the shoulder. */
  y += waterlineOffset(ca, sa)
     * smoothstep(0.78, 0.90, u) * smoothstep(1.08, 0.94, u)
     * smoothstep(-34.0, -8.0, y) * smoothstep(42.0, 14.0, y);

  /* --- the castle plateau: dead flat inside PAD_R ---------------------- */
  /* This runs BEFORE the bedding now. Run after, it lerped a fully terraced
     surface back toward a flat disc over the whole 118-182 m blend annulus and
     planed the plates off exactly where the castle shot puts them — the middle
     third of that frame was a smooth mound for no reason but ordering. */
  const dc = Math.hypot(x - KX, z - KZ);
  const pad = smoothstep(PAD_BLEND, PAD_R, dc);
  if (pad > 0.001) y = lerp(y, PLAT, pad);

  // the natural surface, before any quantisation. buildGradField differences
  // exactly this, so the riser clamp below cannot be measuring a different field
  // from the one it is clamping.
  if (NAT_ONLY) return y;

  /* --- THE FLYSCH ------------------------------------------------------ */
  /* Level sets of (y + dip) are the bedding planes. Quantising onto them snaps
     the surface into a stack of tilted planes: where the terrain gradient runs
     near the bedding gradient the terrace top holds for tens of metres as one
     flat face (the dip slopes that dominate every reference plate), and where
     it crosses the beds you get a hard stair. Both are correct geology and the
     render had neither. */
  /* Same correction as jw below: the terracing was fading out from u = 0.90,
     which is inside the sea cliff, so the one face in the frame that is 60 m of
     unbroken rock was the one face carrying no beds. */
  const bw = smoothstep(0.12, 0.28, u) * smoothstep(1.14, 0.98, u) * (1 - pad);
  if (bw > 0.01) {
    // beds fold gently over ~350 m; without this the outcrop lines are perfect
    // mathematical curves and the headland reads as a machined part. Held to
    // 4 m so the albedo seam in ROCK_BODY — which cannot know about the fold —
    // never drifts more than half a bed away from the geometric riser.
    /* the fold is stretched along strike too — folded across the beds it
       wobbled every outcrop line into a curve and undid the linearity */
    const dip = DIP_X * px + DIP_Z * pz + 4.0 * fbm(sc * 0.0016 + 5.5, cc * 0.0050 - 2.2, 2);
    /* BED THICKNESS VARIES BY GROUPS OF BEDS, not smoothly. At 0.13 every bed
       was within 13% of every other and the outcrop read as machine-cut
       corduroy — one wavelength across the entire island. Real flysch runs in
       packets: a few thick resistant beds, then a run of thin ones. */
    /* 0.30 -> 0.09, and this was a much bigger deal than it looks. The quantised
       height is (fl + s) * bt, so a metre of variation in bt is multiplied by
       fl — which on the plateau is eight or nine. At 0.30 the 3.4 m of bt swing
       became a 30 m rolling swell on a 143 m wavelength, and THAT is the big
       soft billow the whole mass was draped over. Bed-thickness variety now
       comes from bedHard merging runs of soft units, which is in bed-INDEX space
       and cannot be amplified by the bed count. */
    const bt = BED * (1 + 0.09 * S.noise2(sc * 0.0021 + 8.3, cc * 0.0070 - 4.1));
    /* FAULT BLOCKS. A single global plane family intersected with a dome gives
       a set of unbroken CONTOUR LINES wrapping the whole mass — which is what
       shipped, and it is why the terraces read as a topographic model rather
       than as rock. Offsetting whole 78 m blocks vertically by up to half a bed
       steps each outcrop trace sideways where it crosses a block wall, exactly
       as a fault does, and the continuous ring is broken into segments. It goes
       in BEFORE the quantiser so it moves which bed the surface is on, not
       where the surface is. */
    /* 78 m -> 58 m, and the offset is a full unit rather than half of one. The
       offset cancels out of the returned height exactly (it goes in before the
       floor and comes back out after it), so its ONLY effect is to re-phase
       which unit the surface is on — a bigger swing and a tighter pitch means
       every outcrop trace is chopped and stepped sideways every 58 m instead of
       running unbroken around the mass like a contour on a survey map. */
    // only .off is read here, so the groove width is irrelevant — pass the
    // cell-scaled value anyway so no future reader has to check
    const fb = jointSet(sc * 0.62 + 511.0, cc - 233.0, 58.0, 61, 6.0);
    const qn = (y + dip + fb.off * 12.0) / bt, fl = Math.floor(qn);
    /* PER-BED RESISTANCE — this is where the blades come from now. A hard bed
       stands proud of the soft ones around it and its outcrop wraps the
       headland as a band, which is exactly what the plates show. Modulating the
       bed INDEX rather than adding a noise field to y means the ridges are
       parallel to the bedding by construction and cost the plates nothing. The
       old ridged blade field ran 40 deg across the dip and chopped every plate
       down to one bed's worth of width. */
    /* The resistance has to be CARRIED ACROSS the riser, not switched at the
       bed boundary. Sampled at floor(qn) alone it is a step function, so every
       bed boundary got a hard 0-4.6 m cliff in an arbitrary direction and the
       crest lines grew a fringe of thin black fins. Interpolating it on the
       same smoothstep the riser uses makes the field C0 again and reads
       better anyway: a hard bed now makes the riser ABOVE it taller. */
    /* RISER WIDTH. smoothstep(0.30, 0.98) spread the riser over 68% of the bed,
       which on a 30 m tread is a 20 m ramp — a rounded shoulder, not a step,
       and it is most of why the last round shipped soap. At 0.30 of the bed the
       riser is 6-9 m of plan for 9.4 m of rise: a 50-60 deg face, two to three
       grid cells wide, which is the sharpest a step can be here and still be
       drawn rather than aliased. */
    /* 0.66 -> 0.78. At 30% of the bed the riser was still a 6-9 m ramp and the
       terraces read as rolled shoulders; at 22% it is 4-6 m for 11 m of rise —
       a 60-70 degree face, which is a fracture, and it is still two grid cells
       wide so it is drawn rather than aliased. */
    /* THE RISER IS A LINEAR RAMP, NOT A SMOOTHSTEP, AND ITS WIDTH IS PER-UNIT.
       smoothstep is C1 at both ends, so the lip where a riser meets the tread
       above it left tangentially: every terrace edge in the mesh was a rolled
       shoulder, and no amount of albedo or AO can put an edge back on a surface
       that has none. That C1 join IS the soap, and it is the single line that
       most needed changing. A linear ramp has a genuine corner at the top
       (convex, catches the low sun — the most legible feature on any bedded
       cliff) and at the bottom (concave, holds the AO and the scree).
       The width then comes off the unit's own resistance: a resistant unit gets
       11% of the unit as riser, which on a 0.45 flank is ~4 m of plan for 19 m
       of rise — a 78 degree face, one to two grid cells wide, drawn as a hard
       step. A soft unit gets 58%, which is a 24 m ramp barely distinguishable
       from the slope, so a run of soft units reads as ONE tall unbroken face and
       the resistant one at the top of the run reads as its cap. That is what
       gives the mass a scale hierarchy instead of forty identical ripples.
       This is a pure height step. It cannot make a degenerate triangle: the
       shard bug came from displacing x and z, which the sculpt below still
       does under a Lipschitz clamp. */
    /* WRITE THE RISER ANGLE DOWN, DO NOT GUESS IT. Over the riser qn advances by
       (1 - w0) while y climbs a full bed, so against a natural flank gradient
       g the riser slope is exactly g / (1 - w0) and the tread is the dip alone,
       0.171 — 9.7 degrees. At g ~ 0.4 the old pair gave 44 deg for a soft unit
       and 79 for a hard one, and 44 degrees is not a fracture face, it is the
       rolled shoulder the last three rounds kept shipping: half of every terrace
       edge on the island was a 20 m ramp. 0.76 / 0.94 gives 59 deg and 81 deg,
       which is 11 m and 2.8 m of plan against a 2.4-4.4 m grid — three cells and
       one cell. One cell is the sharpest a heightfield can express and it is
       drawn, not aliased. Treads stay 36-45 m wide, which is the 30-60 m the
       plates carry. */
    /* AND IT MAY NOT BE NARROWER THAN THE GRID. This is the line that built the
       saw. At bedHard = 1, 1 - w0 = 0.06, so the riser spanned 0.06 x 19 = 1.14 m
       of NATURAL height — while one tangential grid step on a 0.4 flank advances
       the natural height by 1.0 m in the mid band and 1.8 m at the rim. The whole
       riser window fell between two samples, so which vertex caught it was a coin
       flip and the one that did stood up to a full bed proud of both neighbours.
       Solve it in the units it fails in: the riser must span at least 1.6 local
       cells of plan, which is 1.6 x cell x gradient of natural height. Below the
       clamp the riser is drawn; above it, it is sampled, and sampling a step
       narrower than the sample spacing is aliasing by definition. The sharpness
       the clamp gives up is bought back in the shader, where a 2.5 m line costs
       nothing and cannot alias. */
    /* 1.6 -> 2.6, AND THIS IS THE ROOT OF THE HERRINGBONE. 1.6 cells lands
       BETWEEN one and two vertices depending on the phase of the grid against
       the riser, so a riser is sometimes drawn on one vertex and sometimes on
       two. The two-vertex case is invisible to every guard downstream: its
       i-neighbour sits at its own height, so it is not a local extremum along
       any of the four tested axes; the second-highest-of-eight lands ON the
       blade so 2b sees ~0 residual; and the 7x7 mean clamp allowed 25 m of
       residual, so a 2-cell 20 m blade walked through the entire pipeline
       untouched and printed thirty bright fins along the E and SE terrace lips.
       At 2.6 the riser is guaranteed to span at least two and a half cells, so
       the coin flip is gone and no blade can be narrower than the filters that
       are supposed to see it. */
    /* MEASURED, IN BOTH GRID DIRECTIONS. gEst used to be
       profileSlope(u) / planR + 0.22 clamped to 1.1 — the RADIAL silhouette
       gradient — while the comb aliases TANGENTIALLY, where the gradient comes
       from the 22 m macro fbm and the crags and runs 3-5x higher. The clamp was
       therefore permitting a riser a third of a cell wide on exactly the rim
       rings the fish skeleton printed on, and no downstream despiker can undo a
       feature the field was never able to express. natGrad is |grad| of the
       pre-bedding field, dilated over 3x3; cell is the LARGER of the tangential
       and radial pitches, because the riser has to be drawable along whichever
       axis it happens to cross. */
    const cell = Math.max(d * TAU / GRID_NT, ringPitch(u), 0.8);
    const gEst = clamp(natGrad(x, z), 0.10, 2.6);
    /* And where even the widest legal riser cannot span 2.6 cells, the answer is
       not a clamped ramp, it is NO TERRACE. wq fades the whole quantiser out
       there, so ground too steep for the grid to draw a step on simply keeps its
       natural slope instead of carrying a step drawn at half a sample. */
    /* 2.6 -> 2.2 cells. The Nyquist suppressor in buildRock is now the backstop
       and it keys on phase rather than amplitude, so the width guarantee no
       longer has to be the only line of defence and can stop costing the mid
       band its terraces. */
    const wMax = clamp(1 - 2.2 * cell * gEst / bt, 0.05, 0.90);
    const wq = smoothstep(0.12, 0.34, wMax);
    const w0 = Math.min(lerp(0.76, 0.940, bedHard(fl)), wMax);
    const s = clamp((qn - fl - w0) / (1 - w0), 0, 1);
    /* Resistance also lifts the whole unit, so a hard unit's riser is taller
       than the geometry alone would give it. Interpolated on s so the field
       stays C0 across the unit boundary — sampled at floor(qn) alone it is a
       step function and every boundary grew a hard cliff in a random direction,
       which is where the black fins came from two rounds ago. */
    /* The resistance lift rides the SAME s the riser does, so it is C0 across a
       unit boundary — but it is a second, independent step on top of the bed
       step, and its slope adds to the riser's. Folding it into the height that
       the width clamp is sizing (bt + 5.6) would need the clamp to know it, so
       instead it is scaled by the same wq: where the grid cannot draw a step,
       it cannot draw this one either. */
    const hard = lerp(bedHard(fl), bedHard(fl + 1), s) * 5.6 * wq;
    y = lerp(y, (fl + s) * bt - dip - fb.off * 12.0 + hard, 0.985 * bw * wq);
  }

  /* --- COLUMNAR JOINTING, on top of the beds --------------------------- */
  /* Runs AFTER the quantisation: run before, the quantiser snaps every prism
     back onto a bedding plane and the vertical fracture is gone again. The two
     sets do different jobs — JOINT_A breaks the terrace edges into a serrated
     line and ragged crest, JOINT_B flutes the faces between them. Amplitude
     rides the profile slope, because on a real plug the columns are exposed
     where the sea has stripped the flank and buried under scree where it has
     not. */
  /* THE OUTER GATE WAS CLOSING BEFORE THE WATERLINE. The shore sits at u ~ 0.882
     and smoothstep(1.04, 0.86) is already down to 0.16 there, so the last 20% of
     the mass — the sea cliff, the apron and the whole toe, i.e. the part every
     hero camera looks straight at and the part that has to meet the water —
     carried almost no fracture at all. That is the big smooth draped skirt along
     the bottom of the mass in the dragonpass frame, and it is also why four
     rounds of critic have found no rock-water contact: a smooth curved sheet
     running into surf has no join to read. Held to full strength past the
     waterline and faded only over the drowned apron. */
  const jw = smoothstep(0.05, 0.20, u) * smoothstep(1.10, 0.96, u) * (1 - pad);
  if (jw > 0.01) {
    /* Exposure = the radial silhouette slope OR the bedding riser, whichever is
       steeper. Gated on the profile alone the plateau shoulder came back
       unfractured and shipped as pale dunes; ungated entirely, the 9.6 m set
       cuts a crack every 10 m across dead-flat ground and at a grazing camera
       angle that is corduroy, not jointing. The riser term puts the fracture
       exactly where a terrace edge is, which is where the plates put it. */
    /* THE JOINT AMPLITUDE MUST NOT BE MODULATED BY THE BEDDING PHASE, and this
       cost a round to learn. Gating it on `_riser` looks right — fracture where
       the terrace edge is — but the riser is now only one grid cell wide, so
       whether any given vertex lands on it or beside it flips from one
       tangential neighbour to the next. That switched up to 11 m of joint
       amplitude on and off between adjacent vertices along every terrace lip,
       and the lips grew a comb of one-cell radial fins. A radially-aligned comb
       is invisible to the second-neighbour despiker BY DESIGN — it protects
       collinear neighbours, which is exactly what a comb has.
       So the amplitude is now a function of the radial silhouette slope only,
       which is smooth by construction, and the floors are raised so the plateau
       still fractures. Fracture is pervasive in a plug anyway; it is not a
       property of which bed you happen to be standing on. */
    const steep = smoothstep(0.09, 0.44, profileSlope(u) / 430);
    /* Sampled in the (strike, dip) frame with the strike axis squashed 2:1, so
       every fracture block is twice as long along strike as across it. In world
       xz the blocks were equant and printed as a stipple with no direction —
       the "crumpled foil" read at close range. Elongated they line up with the
       outcrop and reinforce it instead of fighting it. */
    /* THE COARSE SET IS NEW AND IT IS THE ONE THAT MATTERS AT SILHOUETTE SCALE.
       A volcanic plug does not erode into a dome with detail on it; it breaks
       along a few master joints into angular blocks tens of metres across, and
       the eye reads those blocks before it reads anything else. Everything the
       module had was 22 m or finer, which is texture — so the mass stayed a
       smooth loaf no matter how sharp the texture got. 54 m cells carrying a
       piecewise-constant 9 m offset put real corners into the plan of the
       hillside, and because the offset is constant inside a cell the bedding
       terraces on top of it stay flat and simply step at the block wall, which
       is exactly how a faulted outcrop reads. Twelve grid cells across, so the
       second-neighbour despiker cannot touch it. */
    /* Groove widths, in metres, one per set. The rule is the one the jointSet
       comment states: a groove is a narrow negative DELTA, so whether a vertex
       lands in it is a coin flip unless it spans at least one full grid cell —
       and the tangential pitch runs 2.7 m in the mid band to 4.4 m at the rim.
       6.0 / 4.6 / 3.0 puts the master cleft at well over a cell, the secondary
       at exactly one, and the fine flute at most of its own 9.6 m cell, which is
       what a flute is. */
    /* THE GROOVE WIDTHS WERE SIZED AGAINST THE WRONG PITCH, and this is the last
       fin source. The rule in the comment above is right — a groove is a narrow
       negative delta, so whether a vertex lands in it is a coin flip unless it
       spans a full grid cell — but 6.0 / 4.6 / 3.0 was measured against the
       2.7 m pitch of the MID BAND. At the rim the tangential pitch is
       2 pi x 435 / 576 = 4.75 m, so out there the master groove was 1.05 cells,
       the secondary 0.97 and the fine flute 0.63: all three below or at the
       threshold, on exactly the sea-cliff crest where `steep` drives their
       amplitude highest. The result is a comb whose teeth alternate
       tangentially but which is elongated RADIALLY, and a radial comb is the
       one thing every extremum filter here is blind to by construction — a
       vertex on a radial wall has a tangential neighbour at its own height, so
       it is not an extremum along any axis.
       Sized to clear two rim cells instead. The edge amplitudes come down with
       the widths so the total relief removed stays about what it was: a wider,
       shallower groove is a cleft the mesh can actually draw. */
    /* THE OFFSET DISTRIBUTION IS FLAT AND THAT IS WHAT MAKES A LATTICE.
       hashCell is uniform, so o is uniform in -1..1 and EVERY cell steps by
       something: at the amplitudes below that is a field of similar rounded
       rectangles in rows, which is upholstery, and it is the failure the
       jointSet comment warns about arriving through the amplitude instead of
       through the jitter. A signed square leaves two thirds of the cells within
       a third of their neighbours — flush ground, no wall the eye can find — and
       spends the whole budget on the few that genuinely break. That is "fewer,
       larger, hard-edged joint blocks with the flats between them cheap", and it
       is also how a faulted outcrop actually looks: long stretches of conformable
       rock with an occasional throw of tens of metres. The amplitudes go up by
       1.29 so the RMS relief is unchanged; only its distribution moves. */
    const sq = (o) => o * Math.abs(o);
    const jC = jointSet(sc * 0.5 - 88.0, cc + 41.0, JOINT_C, 137, 9.5);
    const cOff = sq(jC.off), cEdge = jC.edge;
    const jA = jointSet(sc * 0.5, cc, JOINT_A, 7, 9.0);
    const aOff = sq(jA.off), aEdge = jA.edge;
    const jB = jointSet(sc * 0.5, cc, JOINT_B, 23, 6.2);
    /* 9 m -> 16 m on an 86 m cell. This is the term that decides whether the
       plug reads as a dome with detail on it or as a stack of angular masses,
       and against the 22 m the macro fbm carries and the 19 m of bedding, 9 m
       was a dimple. A 16 m step across an 86 m block is a genuine 60 m cliff
       segment once the bedding stairs down it. The groove is deliberately
       SHALLOWER than it was (5 -> 3.4) and narrower: at 5 m over 6 m of width it
       was a rounded valley either side of every block wall, which is precisely
       what rolled the block edges over into the whale-backs in the crop. */
    /* 16 -> 21, and the cleft with it. This is the ONLY term in the whole field
       that puts a hard corner into the plan of the hillside at a pitch the hero
       cameras can resolve — 86 m is 100 px on the approach frame, the 22 m macro
       is 26, and everything else is under ten. The measured shortfall is
       specifically there: 8 px high-pass RMS at 44% of the plate. Every metre
       spent here is spent at the one scale the frame is short of, and unlike the
       finer sets it cannot alias, because a 21 m step across a wall three to six
       metres wide is a 74-82 degree face drawn across five grid cells. */
    y += (cOff * 27.0 * (0.86 + 0.14 * steep) - cEdge * 4.4 * (0.58 + 0.42 * steep)) * jw;
    /* Amplitudes up ~70%. Against 7 m of macro relief 3.7 m of block offset was
       readable; against the 22 m the anisotropic macro now carries it was a
       dimple. The blocks have to be able to break a terrace edge into a
       serrated line or the outcrop stays a drawn contour. */
    /* 9 -> 15, and it takes over the band the third macro octave just gave up.
       30 m is the pitch the crops show as rounded bolsters; carried by a cell
       field it is the same relief with a flat top and a corner instead. */
    y += (aOff * 19.0 * (0.80 + 0.20 * steep) - aEdge * 3.4 * (0.62 + 0.38 * steep)) * jw;
    /* THE FINE SET CONTRIBUTES A CRACK, NOT A BUMP, AND THIS IS THE DRAPERY.
       Every other field here is piecewise constant inside its cell with a 1.7 m
       wall, which on an 86 m or a 30 m cell is a 2-6% transition — a step. On a
       9.6 m cell the SAME 1.7 m wall is 18% of the cell, and with a wall at each
       side that is a third of the cell in transition: not a prism, a sine ripple
       at 9.6 m and 1.7 m of amplitude. Rows of those running down every block
       face are the soft vertical creases in the crop, and they are what makes a
       genuinely flat, genuinely terraced mesh read as fluted drapery.
       The offset is cut to a fifth. The GROOVE stays, because a groove is a
       narrow dark line and a line is exactly what vertical jointing looks like
       from 800 m — form at this pitch is below what the frame can resolve, and
       everything below what the frame can resolve averages to soap. */
    /* And the last of the offset goes too. 9.6 m is 11 px on the approach frame
       and 4 on dragonpass; form at that pitch is under what the frame resolves
       and everything under what the frame resolves averages to satin. The GROOVE
       stays — a groove is a dark LINE and a line survives any downsample. */
    y += (jB.off * 0.20 * (0.66 + 0.34 * steep) - jB.edge * 0.9 * (0.48 + 0.52 * steep)) * jw;
  }

  /* --- talus fans spilling out of the cleft mouths --------------------- */
  for (let i = 0; i < CLEFTS.length; i++) {
    const c = CLEFTS[i];
    if (c.depth < 18) continue;
    const td = Math.hypot(x - c.tx, z - c.tz);
    if (td > 74) continue;
    // Everything in the fan has to reach zero at the rim. The old form kept a
    // constant -4 m offset out to td = 74, so wherever the seabed under the fan
    // was deeper than -4 the max() lifted it 40 m and then dropped it again one
    // vertex later: a ring of 40 m cliffs on the 74 m circle. That was the
    // single worst shard source in the mesh.
    const w = 1 - td / 74;
    const tY = 15.5 * Math.pow(w, 1.7) + (2.2 * fbm(x * 0.06, z * 0.06, 2) - 4.0) * w;
    if (tY > y) y += (tY - y) * 0.85 * smoothstep(0, 0.26, w);
  }

  /* --- a broken scree apron at the foot of the sea cliff --------------- */
  /* Every reference plate has one: the cliff does not meet the water on a
     clean line, it meets a shelf of its own wreckage, half of it awash. It is
     also the only thing that makes the 80 deg face read as 60 m rather than 20,
     because it puts a band of readable rubble at its foot for the eye to scale
     against. Written as a pure LIFT whose mask vanishes at both rims and which
     is gated on y itself, so it can never step the seabed at its outer edge —
     the failure mode that made the old constant-offset talus the worst shard
     source in the mesh. */
  const apr = smoothstep(0.874, 0.894, u) * smoothstep(0.972, 0.916, u)
            * sat(0.10 + 1.15 * (fbm(ca * 2.4 - 9.0, sa * 2.4 + 4.0, 3) * 0.5 + 0.5) - 0.28);
  if (apr > 0.004) {
    const lift = apr * (13.0 + 4.2 * fbm(x * 0.052 + 3.0, z * 0.052 - 7.0, 2))
               * smoothstep(-26.0, -4.0, y) * smoothstep(15.0, 2.0, y);
    y += lift;
  }

  /* --- the switchback cut into the rock -------------------------------- */
  if (dc > PAD_R - 26) {
    const r = roadQuery(x, z);
    if (r.d < 30) {
      const yNat = y;
      /* THE CARVE HAS TO BE WIDER THAN THE MESH PITCH, BY A LOT.
         At r.d < 17 the trench was about 25 m across and the polar grid puts a
         vertex every 2.7-4.4 m there, so the drawn surface only ever saw three
         or four samples of it and rendered a shallow blurred groove. The road
         ribbon, which evaluates heightAt exactly at its own vertices, sat at the
         true bottom of the trench — several metres below the rock the mesh
         actually drew — and punched out through the hillside as a bent pale
         panel with a black back face. That was the last visible artifact in the
         castle frame and it was never a shading problem.
         A 40 m graded corridor gets 10-15 samples and the mesh resolves it. It
         is also what a real hill road is: a cut bench, not a slot. */
      /* 19 -> 13, AND THIS IS THE FEATURELESS CORRIDOR. Blending out to r.d = 19
         planed a 38 m band of ALL bedding, ALL jointing and ALL texture off the
         hillside on both sides of a 5.2 m track, so the road sat in the middle of
         the only smooth ground on the island and read as a painted stripe on a
         plane. At 13 the graded corridor is 26 m — still 6-10 mesh samples, so
         the ribbon cannot punch through it — and the natural rock comes back
         within one road-width of the kerb. */
      /* A BENCH IS AN EXCAVATION. IT CAN ONLY EVER REMOVE ROCK.
         lerp(y, r.y, cw) is a two-sided BLEND: where the hill stood above the
         deck it dug, and where the hill fell away below the deck it FILLED — it
         raised the terrain up to meet the ribbon. That is the whole of items 1
         and 2 in one line. The fill is what put a flat plate on the outboard
         side of the ridge with sky under its lip and its culled underside
         showing; and because the blend is symmetric there was never a cut face
         above the deck either, so nothing anywhere said "cut into" rather than
         "laid on". polygonOffset cannot help: the disagreement is geometric and
         it is 5-15 m tall.
         Written as a pure min() against the natural surface, three pieces:
           |s| < hw            the running surface, dead flat across
           s < -hw  (uphill)   the CUT FACE, rising at 1:0.95 out of the back of
                               the bench until it meets natural rock — which is
                               where the corridor ends, by construction, so the
                               width of the cut is set by the slope rather than
                               by a constant
           s >  hw  (seaward)  the outboard shoulder rolled off at 1:0.5, again
                               only ever downward, so the deck always has rock
                               under its outboard edge and never sky
         Because every branch is a min, the ribbon — which samples the DRAWN mesh
         at gridY — can never come out above the rock it lies in, at any station,
         on any slope. There is no case left for a depth bias to paper over. */
      const rs = r.s, rhw = r.hw;
      let cutY;
      if (rs < -rhw) cutY = r.y + (-rs - rhw) * 0.95;
      else if (rs > rhw) cutY = r.y + (rs - rhw) * 0.50;
      else cutY = r.y;
      /* The cut face rises at 0.95 and most of this flank runs at 0.46, so the
         two meet about 5 m behind the bench and the corridor closes itself. On a
         terrace riser steeper than 43 degrees it does not, and the excavation
         would run out to the r.d < 30 test and stop there — a dead-straight
         30 m contour cut through the hillside, which is a worse artifact than
         the one being fixed. Feathered to nothing over the last 8 m so the
         corridor always ends on the rock rather than on the query bound. */
      if (cutY < y) y -= (y - cutY) * smoothstep(30.0, 22.0, r.d);
      /* and the CUT FACE gets its fracture back. A road cut through bedded rock
         exposes the beds in its back wall — that face is the most legible piece
         of geology on any hill road and the carve was erasing it. Re-applied
         after the lerp at a quarter amplitude, gated to the uphill half of the
         corridor so the running surface stays graded. */
      /* Gated on the SIGNED side now. On the unsigned distance the same relief
         was being added to the seaward shoulder, where it built up to 3 m of
         rock outboard of a 2.4 m-wide deck — a lip standing higher than the
         running surface it was supposed to fall away from. A cut face only
         exists on the side the hill is on. */
      const bank = (rs < -rhw ? 1 : 0) * smoothstep(1.0, 7.0, -rs - rhw) * smoothstep(24.0, 13.0, -rs);
      if (bank > 0.01) {
        const jc = jointSet(sc * 0.5, cc, JOINT_A, 7, 9.0);
        const jf = jointSet(sc * 0.5, cc, JOINT_B, 23, 6.2);
        y += (jc.off * 2.4 - jc.edge * 1.1 + jf.off * 0.5 - jf.edge * 0.6) * bank;
      }
      /* AND THE WHOLE BLOCK IS CAPPED AT THE UNTOUCHED SURFACE. The bench, the
         cut face and its fracture are all excavation; not one of them is allowed
         to leave rock standing where there was none, because every artifact this
         road has ever produced has been a piece of geometry standing proud of
         the hill it is supposed to be buried in. One comparison guarantees it
         for every term in the block at once, including any added later. */
      if (y > yNat) y = yNat;
    }
  }

  /* --- soft ceiling ---------------------------------------------------- */
  /* The layout budgets PEAK for the natural rock so the great tower stays the
     tallest thing on the island; blades, macro fbm and crags stacked to 166 m.
     A C1 asymptote compresses only the last few metres, so the crest keeps its
     jaggedness instead of being planed off. */
  const ceil0 = PEAK - 22;
  if (y > ceil0) { const t = y - ceil0; y = ceil0 + t / (1 + t / 26); }
  return y;
}

const _nrmTmp = new THREE.Vector3();
function surfaceNormalAt(x, z, out) {
  const e = 1.1;
  const hx = heightAt(x + e, z) - heightAt(x - e, z);
  const hz = heightAt(x, z + e) - heightAt(x, z - e);
  return (out || _nrmTmp).set(-hx, 2 * e, -hz).normalize();
}

/* ------------------------------------------------------------------ */
/* 6. shoreline distance field                                          */
/* ------------------------------------------------------------------ */
const SDF_N = 288, SDF_EXT = 690;
const SDF_X0 = CX - SDF_EXT, SDF_Z0 = CZ - SDF_EXT;
const SDF_CELL = (SDF_EXT * 2) / (SDF_N - 1);
let SDF = null;

function buildSDF() {
  const land = new Uint8Array(SDF_N * SDF_N);
  for (let j = 0; j < SDF_N; j++) {
    const z = SDF_Z0 + j * SDF_CELL;
    for (let i = 0; i < SDF_N; i++) land[j * SDF_N + i] = heightAt(SDF_X0 + i * SDF_CELL, z) > 0 ? 1 : 0;
  }
  const BIG = 1e7, c1 = SDF_CELL, c2 = SDF_CELL * 1.41421356;
  const dt = (seed) => {
    const f = new Float32Array(SDF_N * SDF_N);
    for (let k = 0; k < f.length; k++) f[k] = (land[k] === seed) ? 0 : BIG;
    for (let j = 0; j < SDF_N; j++) for (let i = 0; i < SDF_N; i++) {
      const k = j * SDF_N + i; let v = f[k];
      if (i > 0) v = Math.min(v, f[k - 1] + c1);
      if (j > 0) v = Math.min(v, f[k - SDF_N] + c1);
      if (i > 0 && j > 0) v = Math.min(v, f[k - SDF_N - 1] + c2);
      if (i < SDF_N - 1 && j > 0) v = Math.min(v, f[k - SDF_N + 1] + c2);
      f[k] = v;
    }
    for (let j = SDF_N - 1; j >= 0; j--) for (let i = SDF_N - 1; i >= 0; i--) {
      const k = j * SDF_N + i; let v = f[k];
      if (i < SDF_N - 1) v = Math.min(v, f[k + 1] + c1);
      if (j < SDF_N - 1) v = Math.min(v, f[k + SDF_N] + c1);
      if (i < SDF_N - 1 && j < SDF_N - 1) v = Math.min(v, f[k + SDF_N + 1] + c2);
      if (i > 0 && j < SDF_N - 1) v = Math.min(v, f[k + SDF_N - 1] + c2);
      f[k] = v;
    }
    return f;
  };
  const toLand = dt(1), toSea = dt(0);
  const out = new Float32Array(SDF_N * SDF_N);
  for (let k = 0; k < out.length; k++) out[k] = land[k] ? -toSea[k] : toLand[k];
  SDF = out;
}

/** signed metres from the waterline: > 0 out at sea, < 0 inland */
function distanceToShore(x, z) {
  if (!SDF) return Math.hypot(x - CX, z - CZ) - RAD * 0.94;
  const fx = (x - SDF_X0) / SDF_CELL, fz = (z - SDF_Z0) / SDF_CELL;
  if (fx < 0 || fz < 0 || fx > SDF_N - 1.001 || fz > SDF_N - 1.001) {
    return Math.hypot(x - CX, z - CZ) - RAD * 0.94;
  }
  const i = fx | 0, j = fz | 0, tx = fx - i, tz = fz - j;
  const k = j * SDF_N + i;
  const a = SDF[k] + (SDF[k + 1] - SDF[k]) * tx;
  const b = SDF[k + SDF_N] + (SDF[k + SDF_N + 1] - SDF[k + SDF_N]) * tx;
  return a + (b - a) * tz;
}

/* ------------------------------------------------------------------ */
/* 7. the shared triplanar rock material                                */
/* ------------------------------------------------------------------ */
const ROCK_PARS = /* glsl */`
uniform sampler2D uRockMap;
uniform sampler2D uRockNrm;
uniform float uTime, uFacet, uBlendPow, uSurge, uGuano, uTurf, uLichenAmt, uDetailFade;
/** 1 on natural rock, 0 on anything built — the pale-cap counterweight only */
uniform float uCapSup;
uniform float uLumMean, uLumSpread, uSeam;
/** metres of ONE flysch bed — the 2-4 m unit the plates are combed by */
uniform float uSubBed, uSubAmt;
/** sea surface height at four shore probes, N/E/S/W of the island centre */
uniform vec4 uSurgeQ;
uniform vec2 uIslC;
/** (dipX, dipZ, constant, bed thickness) — the same plane family heightAt quantises onto */
uniform vec4 uBed;
uniform vec3 uDark, uLight, uWarm, uLichen, uTurfCol, uGuanoCol, uBleach, uWet, uMussel, uSurf;
varying vec3 vIslW;
varying vec3 vIslN;
varying float vIslOcc;

float sstep(float a, float b, float x){ float t = clamp((x - a) / (b - a), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
vec3 islTriW(vec3 n){ vec3 w = pow(abs(n), vec3(uBlendPow)); return w / max(w.x + w.y + w.z, 1e-4); }
vec3 islTriC(sampler2D t, vec3 p, vec3 w, float s){
  return texture2D(t, p.zy * s).rgb * w.x + texture2D(t, p.xz * s).rgb * w.y + texture2D(t, p.xy * s).rgb * w.z;
}
vec3 islTriN(sampler2D t, vec3 p, vec3 n, vec3 w, float s){
  vec3 nx = texture2D(t, p.zy * s).xyz * 2.0 - 1.0;
  vec3 ny = texture2D(t, p.xz * s).xyz * 2.0 - 1.0;
  vec3 nz = texture2D(t, p.xy * s).xyz * 2.0 - 1.0;
  nx = vec3(nx.xy + n.zy, nx.z * n.x);
  ny = vec3(ny.xy + n.xz, ny.z * n.y);
  nz = vec3(nz.xy + n.xy, nz.z * n.z);
  return normalize(nx.zyx * w.x + ny.xzy * w.y + nz.xyz * w.z);
}
float islLum(vec3 c){ return dot(c, vec3(0.30, 0.59, 0.11)); }
float islNorm(float l){ return clamp((l - uLumMean) / uLumSpread + 0.5, 0.0, 1.0); }

/* A cheap value-noise fbm in world XZ. The turf patchiness used to be gated on
   a 430 m triplanar luminance that sits near 0.5 over most of the island, so
   the mask never reached 0.3 anywhere and the mat was effectively switched off.
   A dedicated field with a known distribution can actually be thresholded. */
float islHash(vec2 p){
  vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float islVN(vec2 p){
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(islHash(i), islHash(i + vec2(1.0, 0.0)), f.x),
             mix(islHash(i + vec2(0.0, 1.0)), islHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float islFbm2(vec2 p){ return islVN(p) * 0.64 + islVN(p * 2.17 + 5.3) * 0.36; }
`;

const ROCK_BODY = /* glsl */`
  vec3 P = vIslW;
  vec3 sN = normalize(vIslN);
  vec3 gN = normalize(cross(dFdx(P), dFdy(P)));
  gN *= (dot(gN, sN) < 0.0) ? -1.0 : 1.0;

  // solved before the facet blend, which now needs it
  float camD = length(cameraPosition - P);
  float fine = sstep(uDetailFade * 2.4, uDetailFade * 0.6, camD);

  /* AND THE FACET BLEND HAS TO KNOW HOW BIG A TRIANGLE IS ON SCREEN.
     gN is the TRIANGLE normal, so what it expresses depends entirely on the
     camera: at the close cameras a 2 m triangle is 20 px and gN is the fracture
     face the mesh spent 380k triangles building, while at 760 m the same
     triangle is two pixels and gN is the polar grid. Measured: raising uFacet
     took the coarse (8 px) high-pass from 44% of the plate to 90% — which is the
     whole point — but it also took the 1 px band from 147% to 184%, and that
     surplus is the grid printing as a knitted weave over the whole mass. One
     multiply by the distance fade spends the facet normal where it is geology
     and averages it where it is sampling. */
  vec3 bN = normalize(mix(sN, gN, uFacet * (0.62 + 0.38 * fine)));
  vec3 tw = islTriW(bN);

  // 116 m of columnar jointing reads as craquelure on a 700 m island, so the
  // macro octave now only tints; the mid octave carries the value structure
  float gL = islNorm(islLum(islTriC(uRockMap, P, tw, 0.00862)));
  // ~430 m of tile: not detail, just the broad patch mask that decides where
  // turf and lichen have taken hold and where the rock is scoured bare
  float gP = islNorm(islLum(islTriC(uRockMap, P, tw, 0.00232)));

  /* DOMAIN WARP. The 28 m octave carries most of the albedo, and sampled
     straight it printed as a craquelure cell pattern repeating on an exact 28 m
     lattice at constant screen size across every depth — painted-on wallpaper.
     Offsetting its lookup by the two macro octaves (which are 116 m and 430 m,
     so effectively non-repeating over the island) means the same 28 m tile never
     lands twice in the same phase. One add, and the lattice is gone. */
  vec3 Pw = P + vec3(gL * 17.0, 0.0, gP * 23.0);
  vec3 Pf = P + vec3(gP * 5.3, gL * 3.1, gL * 4.7);
  float gF = islNorm(islLum(islTriC(uRockMap, Pf, tw, 0.1515)));
  float gM = islNorm(islLum(islTriC(uRockMap, Pw, tw, 0.0357)));
  float g = clamp((gM * 0.56 + gF * 0.30 * fine + gL * 0.14) / (0.56 + 0.30 * fine + 0.14), 0.0, 1.0);
  /* AND STRETCHED, BECAUSE g IS THE ONLY TERM IN THE SHADER THAT VARIES PER
     SQUARE METRE WITHOUT ASKING WHICH WAY THE SURFACE FACES, AND FROM THE SEA
     EVERY SURFACE FACES THE SAME WAY. islNorm normalises basalt()'s luminance
     against 3.4 of its own standard deviations, so g lands in roughly 0.35..0.65
     over the whole island — two thirds of the range it is allowed and a third of
     the range the reference plate's histogram needs. Widening the ONLY
     orientation-independent term is the one way to buy internal spread that
     cannot come back as a pale cap, because it is symmetric about the mean: it
     darkens exactly as much as it brightens. Measured p05 0.118 to p95 0.212
     against SWNS's 0.168 to 0.363. */
  g = clamp((g - 0.5) * 1.55 + 0.5, 0.0, 1.0);

  /* --- surface normal: two scales of triplanar detail ------------------ */
  /* basalt() is authored at normalStrength 3.4 — right for a wall you can walk
     up to, catastrophic at a 28 m triplanar scale where it becomes 3 m of fake
     relief covering every surface in rounded sinuous folds. That, not the
     heightfield, was most of the "crumpled bedsheet". The geometric normal has
     to stay the base and the map has to sit UNDER it, or the mesh can carry all
     the planar facets it likes and the shading will still say sand dune. */
  /* The 28 m octave is down to 0.16 from 0.34. At 0.34 a normal map authored at
     strength 3.4 was laying 3 m of sinuous fake relief over every square metre
     of the island, and no amount of hard geometry underneath could out-shout
     it — that soft rolling fold pattern IS the carved-soap read, and half of it
     was never in the mesh at all. The mesh now carries real fracture; the map's
     job is grain, not form. */
  /* SAMPLED AT P, NOT AT Pw, AND THIS IS THE DRAPERY.
     Pw offsets the lookup by up to 17 m in x and 23 m in z and by nothing in y.
     That is fine for the albedo, where it is doing its job of breaking a 28 m
     lattice — but a horizontal-only offset applied to a NORMAL on a vertical
     face is a pure shear of the texture down the face, and a sheared normal map
     is exactly what "melted wax" looks like. Every block front in the castle
     crop carried the same soft vertical folds sagging down it, at the same 28 m
     wavelength, on faces the mesh says are flat. Unwarped, the 28 m octave has
     nothing to smear. */
  vec3 nB = islTriN(uRockNrm, P, bN, tw, 0.0357);
  vec3 nA = islTriN(uRockNrm, Pf, bN, tw, 0.1515);
  /* The 6.6 m octave comes down too, 0.30 -> 0.17. basalt() is authored at
     normalStrength 3.4 and at close range that octave was laying sinuous folds
     across the new fracture faces — the mesh says fractured stone and the map
     said crumpled fabric, and the map wins because it is per-pixel. Grain, not
     form. */
  /* 0.10 -> 0.045 on the 28 m octave. basalt() is authored at normalStrength
     3.4, so even a tenth of it is a 10-15 degree tilt oscillating on a 28 m
     wavelength — which is form, at the exact scale the master joint blocks are
     trying to be flat at, and per-pixel form always beats per-vertex form. The
     6.6 m octave keeps its weight because it is grain, it is gated on the
     distance fade, and it is only ever seen by the castle camera. */
  // the 6.6 m octave comes back up a little: it is the only source of GRAIN in
  // the shader and the close cameras measured none. Still gated on fine, so it
  // cannot put form at a scale the hero frames average away.
  /* The 6.6 m octave comes down 0.25 -> 0.15 for the same reason the sub-bed
     window closes: basalt() is authored at normalStrength 3.4 and this is the
     largest single source of 1 px grain in the shader, which measured 147% of
     the plate's while the 8 px band measured 44%. Grain is not the shortfall. */
  vec3 pertN = normalize(bN + (nB - bN) * 0.045 + (nA - bN) * (0.15 * fine));

  /* --- vertical zonation. the swell surges up the rock ----------------- */
  /* BOUND TO THE ACTUAL WATER. This was a sum of three sines at 0.52 / 0.81 /
     1.33 rad/s: they beat visibly against each other on a 12.1 / 7.8 / 4.7 s
     cycle and, far worse, the wet line they drove drifted against the real sea
     surface, so at any given moment the rock was wet 2 m above where the water
     was. uSurgeQ carries waves.seaHeight sampled at four probes on the actual
     shoreRing; interpolating them by the fragment's bearing from the island
     centre gives a wet line that rises and falls WITH the swell that is drawn
     beside it. The one residual sine is chop breaking along the rock at a
     quarter of the swell amplitude, which is the only part of a splash line
     that legitimately does not track the open-water surface. */
  vec2 rel = P.xz - uIslC;
  vec2 rdir = rel / max(length(rel), 1.0);
  float surgeX = mix(uSurgeQ.z, uSurgeQ.x, rdir.x * 0.5 + 0.5);
  float surgeZ = mix(uSurgeQ.w, uSurgeQ.y, rdir.y * 0.5 + 0.5);
  float surge = (surgeX + surgeZ) * 0.5
              + uSurge * 0.34 * sin(uTime * 0.63 + P.x * 0.0173 - P.z * 0.0121);
  float Y = P.y - surge;
  float up = clamp(bN.y, 0.0, 1.0);

  /* Vertical zonation. Only true submersion goes to slick black; the band from
     the waterline to head height is scoured, bleached and permanently wet, and
     in every plate it is the BRIGHTEST thing on the cliff. The tide band above
     it is 15 m tall, not 4 — at 800 m a 4 m band is under three pixels and
     simply does not exist in the frame. */
  /* THE CLIFF BASE HAS TO MEET THE WATER SOMEWHERE, and in the approach frame it
     did not: 1600 px of rock ran into an unbroken white haze band with no notch,
     no wet zone and no rock-water contact line anywhere, so the 81 degree sea
     cliff the whole PROF table is built around was unreadable and nothing told
     the eye whether its base was 20 m or 200 m against the 31 m ships in front
     of it. That is worth more to the money shot than any other item here, and it
     costs three numbers.
     The bands are stacked hard and in the right order, all measured from the
     LIVE sea surface (Y is already P.y minus the interpolated swell at this
     bearing, so they rise and fall with the water drawn beside them):
       Y < +2      slick black wet rock — the waterline itself, 3-4 px of true
                   black that reads THROUGH the haze because nothing else in the
                   frame is that dark
       +2 .. +9    the splash collar, scoured and barnacled, the brightest thing
                   on the cliff, held clear of the black so the two make an edge
       +6 .. +26   the bleached tide band
     The old drowned band started at -1.5 and was fully wet only by -4.2, which
     is entirely under the water it was meant to be drawing the edge of. */
  /* AND THE WHOLE LADDER WAS DRAWN INSIDE THE SURF. Measured on the castle
     frame: a 24-band sweep down the cliff from frac y 0.30 to 0.55 gave p50
     0.179 / 0.167 / 0.171 / 0.175 / 0.179 / 0.182 / 0.190 / 0.201 and then the
     water. Two hundred metres of cliff inside a tenth of a stop and then a hard
     cut to white — there is no contact, no notch, no tide line, nothing. The
     bands themselves were fine; their HEIGHTS were the bug. drowned topped out
     at Y = 2, splash at 13 and tide at 30, and the ocean's breaking-wave sprites
     stand 20-25 m up the rock in every hero frame, so all three were painted
     under the white. Everything moves up by roughly a swell height and the two
     that have to READ — the black soak and the bleached high-water mark — are
     given real width and a hard upper edge, which is what a tide line is. */
  /* AND EVERY ONE OF THEM IS GATED ON SLOPE, WHICH THE OLD HEIGHTS DID NOT NEED
     AND THE NEW ONES CANNOT DO WITHOUT. A tide band is a statement about height
     ONLY on a cliff, where 20 m of height is a 20 m strip. Widened to 19-64 m
     and let loose on the whole mesh it swallowed every low shoulder whole: the
     eastern headland tops out around 45 m, so the entire up-facing crown of it
     landed inside the bleach and measured p50 0.384 against 0.168 before — a
     broad feather-edged near-white sheet, which is the pale cap this module has
     now grown three separate times from three different terms. The sea washes a
     FACE. Anything the swell can reach that is flatter than about 45 degrees is
     a wave-cut platform, not a splash zone, and it is wet rock rather than
     bleached rock. */
  float wash = sstep(0.72, 0.28, up);
  float drowned = sstep(3.0, -3.0, Y);
  /* the permanently wet, algae-black band: the darkest thing in the frame, and
     the only value that survives the haze at 800 m */
  /* AND IT NEVER REACHED 1. sstep(15, 1) is 0.5 at Y = 8 and only saturates at
     the waterline itself, so the "permanently wet, algae-black band" was in fact
     a 15 m gradient that peaked at half strength anywhere the eye could see it —
     and half of near-black mixed into rock is just rock. Four rounds of critic
     have now reported no rock-water contact anywhere along the coast and the
     bright half of the ladder (splash, tide, hwm) measurably EXISTS: the
     approach frame carries a +0.034 bright ridge at the right world height. It
     is the dark half that is missing, and a bright band with nothing under it is
     a painted stripe, which is exactly what blocker 6 describes.
     Full black below Y = 6 and gone by 20 gives a 14 m plinth with a hard top —
     11 px on the approach frame, and at 760 m the fog only lifts it 18% of the
     way to the haze, so it survives as the darkest thing in the lower half of
     the frame. Nothing else in the shot is allowed to be that dark. */
  float soak    = sstep(20.0, 6.0, Y);
  /* the barnacle-and-bleach splash collar, held CLEAR of the soak so the two
     make an edge instead of a gradient. Its top is deliberately harder than its
     bottom: a high-water mark is a line, and the weathering above it is a fade */
  /* The bottom edge moves 12 -> 17 so the collar ABUTS the soak instead of
     lifting it back out. Its top is untouched: blocker 6 says the bright band
     sits at the right height and must not be widened or chased, and it does not
     move here. What changes is that it now has a black band under it, so the two
     make an edge — which is what the plates give the eye and what a band with
     nothing beneath it can never be. */
  float splash  = sstep(17.0, 23.0, Y) * sstep(33.0, 26.0, Y) * wash;
  /* AND THE TIDE BAND IS 20 m TALL, NOT 45. Measured: at 19..64 m it took the
     eastern headland — which tops out near 50 m — from p50 0.168 to 0.367, a
     warm cream sheet over its whole shoulder with pale streaks weeping off it.
     The slope gate helps and is worth keeping, but no gate saves a band that is
     taller than the landform it is painted on. On a 200 m cliff the bleached
     zone above the barnacle collar is 10-15 m in both plates; it was only ever
     the OLD band's 6..30 m placement that was wrong, not its width. */
  float tide    = sstep(19.0, 26.0, Y) * sstep(42.0, 31.0, Y) * wash;

  /* Dry rock body. In the plates the value structure comes from ORIENTATION,
     not from albedo noise: bedding tops see the whole sky dome and go pale
     grey-tan, the risers between them hold the dark, and only the crevices go
     to black. Solve the sky term first, then let the texture modulate inside
     the band it opens up. The sky term has to CARRY the split (0.38 of it flat
     plus two thirds of the texture gain), otherwise the albedo noise dominates
     and every orientation lands on the same mid tone — which is what turned the
     whole island into one 13% grey wash. */
  /* The window has to sit ACROSS the riser angle. sstep(0.12, 0.84, up)
     saturated at 1.0 for anything shallower than 33 degrees, so most of the
     island shared one tone and no remap downstream could separate it. Rebasing
     on the true hemisphere fraction (1 + n.y) / 2 is more physical but lifts
     the risers to within a hair of the plate tops and the strata stop reading
     entirely — the split matters more here than the physics, and the mean is
     bought back with uLight instead. */
  /* VALUE. The previous round read "dark volcanic rock is about the SLOTS being
     black, not the whole mass" and then set uLight to 0xd3c7ac — a pale buff at
     0.65 linear — with a further +0.40 flat sky lift on top. The result was an
     island whose lit faces landed near 78% screen value: brighter than the
     horizon haze, brighter than the castle, and the single loudest thing in the
     frame. Both plates are unambiguous — gotspain7 is charcoal blue-grey and
     Dragonstone-season7 is a dark warm grey-brown; neither has a pale face
     anywhere on the rock. The whole ladder comes down by ~3.5x and the SPLIT is
     bought back with the sky term and the AO instead of with a bright albedo. */
  /* Calibrated with tools/calib.js on the castle shot: the sky sits at 0.72
     screen value there, and the reference plates put the rock at 0.20-0.30
     against a sky like that — a ratio near 3. The first dark pass landed the
     rock at 0.10 (ratio 7.5), which is not dark stone, it is a hole in the
     frame. Note the scene's own lighting is under-powered relative to the sky
     it is lit by (calib's preferred sunGain is 16 against the 4.0 in params),
     so the albedo has to carry more than physical basalt would. */
  /* THE BEDDING PHASE HAS TO BE SOLVED FIRST, because it is the only term in
     the whole shader that separates two surfaces WITHOUT asking which way they
     face. Same plane family heightAt quantises onto. */
  float bedPl = P.y + uBed.x * P.x + uBed.y * P.z + uBed.z;
  float bedq = bedPl / uBed.w;
  float bedf = bedq - floor(bedq);

  /* ---- THE SUB-BEDS. This is the single largest gap to the plates ------ */
  /* Both plates are combed by parallel knife-thin beds 0.5-3 m thick, and in
     gotspain7 you can count individual 3 m beds from about 800 m. This build's
     smallest resolvable feature at the same distance was a 30 m rounded pillow,
     because every previous round tried to buy rock with FORM at 20-90 m — and
     at the distance the hero cameras stand off, 20-90 m of form is exactly the
     scale the frame averages into satin. Lines do not average away; areas do.
     The 2.4-4.4 m grid cannot carry a 2.5 m bed geometrically, so it goes here:
     the same plane family heightAt quantises onto, at a third of the albedo bed,
     as a hard ASYMMETRIC sawtooth in the normal plus a bright lip and a dark
     slot in the albedo.
     cut is the length of the bedding normal projected into the surface tangent
     plane. It is 0 where the surface IS a bedding plane — a dip slope, which
     correctly carries no lines at all — and 1 where the surface cuts the beds
     square, which is where the plates are most strongly combed. Without it a dip
     slope samples one constant phase and the whole face floods bright or dark.
     subLoD retires the whole term once a bed falls under about two pixels, so
     it fades into the mean at distance instead of crawling. */
  /* BUILT ON bN, NOT ON pertN, AND THAT SUBSTITUTION IS HALF THE DRAPERY.
     pertN already carries the 6.6 m and 28 m normal-map octaves, which are
     sinuous by construction — basalt() is authored at normalStrength 3.4 and
     what it lays down at those scales is rounded fold. Projecting the bedding
     normal into ITS tangent plane makes the corduroy's direction field inherit
     every one of those folds, so the comb bends around each one and prints as
     cloth pulled over a shape. bN is the shading base — vertex normal blended
     toward the true triangle normal — so it turns only where the MESH turns, and
     the comb now runs straight across a facet and breaks at its edge, which is
     what a bed trace does. */
  vec3 bedNrm = normalize(vec3(uBed.x, 1.0, uBed.y));
  vec3 bedTan = bedNrm - bN * dot(bedNrm, bN);
  float cut = length(bedTan);
  bedTan = cut > 1e-3 ? bedTan / cut : vec3(0.0);
  /* AND THE PITCH IS WARPED. A single constant divisor is a machined comb: one
     wavelength, everywhere, on every surface, which is the painted-on tell no
     amount of amplitude tuning can remove. Real flysch thickens and thins along
     strike. Warping the bed COORDINATE by a slow field (about 87 m of period in
     bedPl, crossed with a 300 m lateral term) moves the local spacing +/-20%
     without a phase discontinuity anywhere, so no two stretches of cliff are
     combed at the same frequency and there is nothing periodic left to lock on
     to. */
  float bedW = bedPl + uSubBed * 1.15 * islFbm2(vec2(bedPl * 0.0115, (P.x * 0.7 + P.z * 0.9) * 0.0034));
  float subq = bedW / uSubBed;
  float subf = subq - floor(subq);
  /* THE cut GATE HAD NO FLOOR, AND THAT IS WHY THE LAMINATION WAS INVISIBLE.
     cut is 0 on a dip slope — a surface parallel to the beds — which is
     geometrically honest and visually wrong: a real dip face is never exactly
     parallel, and every one in both plates is combed with fine bed traces
     running across it. With the dip now close to the flank gradient over most of
     the mid band, cut was near zero over most of the ISLAND, so the term the
     module's own comment calls "the single largest gap to the plates" was
     switched off almost everywhere. A 0.34 floor puts the corduroy on every
     face and keeps the full strength where the surface genuinely cuts square. */
  /* AND THE FLOOR BECOMES A RAMP. A hard max(cut, 0.34) does put lamination on a
     dip slope, which was the intent, but it puts the SAME lamination there as on
     a face that cuts the beds square — so the comb ran at one strength over the
     entire island regardless of what the surface was doing, which is the other
     half of the machined read. A ramp keeps a trace on a dip slope (0.10, a
     hint) and gives the full comb only where the surface genuinely truncates the
     beds, which is where both plates put it. The flat tops the floor was
     covering for are the slab term's job, and it is stronger now. */
  /* 0.10 measured too low. Side by side on the eastern headland the machined
     comb was gone, which was the point, but so was most of the surface detail on
     any face that happens to lie near the bedding — and the slab term cannot
     cover for it there because slab is gated on the surface being up-facing and
     those faces are not. 0.22 keeps a legible trace everywhere while still
     giving a square-cut face 4.5 times what a dip slope gets, so the strength
     varies with what the surface is doing rather than being one number. */
  /* AND 0.22 IS THE DRAPERY. bedTan is the bedding normal projected into the
     tangent plane and then NORMALISED, so where cut is near zero its direction
     is set by whatever noise is left after the projection — it spins. A floor
     puts a full-strength comb on exactly those fragments, running in a direction
     that swings smoothly with the surface curvature, and rows of that over a
     whale-back are the sinuous folds in the dragonpass crop: cloth pulled over a
     shape, not bedding cutting a shape. The floor exists so a dip slope is not
     bare, but a dip slope's own detail is the slab term's job and slab is now
     the stronger of the two. 0.06 leaves a whisper where the direction is
     meaningless and gives the full comb only where the surface genuinely
     truncates the beds, which is where the plate is combed and nowhere else. */
  float cutF = 0.06 + 0.94 * cut;
  /* PACKETS, NOT CORDUROY. Applied at one strength everywhere, a bed-phase
     stripe wraps the entire mass at one wavelength and prints as machined
     corduroy — the same failure the 11 m geometric bedding had, arriving from
     the albedo. Real flysch runs in packets: a strongly laminated unit, then a
     massive one that carries almost no internal structure. The packet field is
     written in bed-INDEX space crossed with a slow lateral term, so a packet is
     a band that follows the outcrop rather than a blob painted over it. */
  float packA = clamp(0.32 + 1.05 * islFbm2(vec2(bedPl * 0.021, (P.x - P.z) * 0.0032)), 0.0, 1.0);
  /* THE RETIREMENT WINDOW IS WHY THE COMB HAS NO DEPTH CUE. sstep(0.46, 0.13)
     is a 3.5:1 window, so the term is fully on inside one shell of distance and
     fully off outside it — and since the shell moves with the camera, whatever
     part of the island is at that distance is combed at the same handful of
     pixels per bed. That IS a constant screen-space pitch, manufactured by the
     LoD rather than by the geometry. A 8.5:1 window means the near rock is
     combed at 6 px per bed, the mid rock at 2, and the far rock at a whisper —
     the term fades over depth instead of switching, which is what a real bed
     trace does and is the only thing that makes the pitch read as a distance. */
  /* AND THE WINDOW HAS TO CLOSE MUCH EARLIER THAN THIS. Measured: absolute
     high-pass RMS on the render's foreground rock against the SWNS cliff at
     matched screen size runs 1 px 0.0087 / 0.0059 = 147%, 3 px 75%, 8 px 44%.
     The surface carries half again the plate's pixel grain and less than half
     its landform. At a 2.46 m bed and roughly 0.8 m/px on the approach frame
     fwidth(subq) is ~0.34, and sstep(0.85, 0.10) still passes 77% of the term
     there — so the comb is running at three-quarters strength on rock whose beds
     are three pixels apart, which is where a machined screen-space pitch comes
     from and it is the painted-on tell. 0.40 -> 0.05 passes 13% at the same
     distance and full strength only where a bed is genuinely 8-10 px, which is
     the castle camera. The budget it gives up goes into the packet bands below,
     at a scale the frame can actually resolve. */
  float subLoD = sstep(0.40, 0.05, clamp(fwidth(subq), 0.0, 2.0)) * cutF * uSubAmt * packA;

  /* Steep face toward dip-down, gentle back: 18% of the unit carries the
     termination and the other 82% is the bed top weathering back. Mean slope is
     held near zero (0.18 x 1.62 - 0.82 x 0.34 = 0.01) so the term cannot bias
     the shading of a whole face one way. */
  /* THE TILT COMES DOWN AND THE LINES GO UP, and that trade is the whole answer
     to "poured wax". A normal tilt is a SHADING GRADIENT: swept smoothly across
     a bed at 0.58 amplitude on a curved mass it is indistinguishable from a
     fold, and folds at a fixed wavelength over a whale-back are drapery. A bed
     termination in either plate is not a gradient at all, it is a dark slot with
     a lit lip above it, two or three pixels wide, that STOPS at the edge of the
     facet it is on. Halved here; the difference goes into subLip and subSlot
     below, which draw the same information as an edge instead of as a bulge. */
  float subSlope = mix(-0.30, 1.85, sstep(0.15, 0.045, subf));
  pertN = normalize(pertN - bedTan * (subSlope * 0.22 * subLoD));

  /* AND A SECOND, FINER SET AT ~0.94 m. The plates give the eye scale at 40 m,
     at 4 m and at half a metre without the camera moving; this build gave it one
     scale and a smooth gradient underneath. The 19 m units are the mesh, the
     2.46 m strata are the set above, and this is the LAMINATION — dense
     corduroy on the dip faces that only the close cameras ever resolve, retired
     by its own fwidth so it dissolves into the mean instead of crawling. Pure
     normal, no albedo: a line drawn at half a metre would alias, a shading
     gradient at half a metre cannot. */
  /* Warped off the same field as the 2.46 m set, so the two stay in the same
     rock rather than being two independent combs crossing each other, and given
     the same long retirement window for the same reason. */
  float lamq = bedW / (uSubBed * 0.382);
  float lamf = lamq - floor(lamq);
  float packB = clamp(0.28 + 1.10 * islFbm2(vec2(bedPl * 0.055 + 13.0, (P.x + P.z) * 0.0061)), 0.0, 1.0);
  float lamLoD = sstep(0.24, 0.03, clamp(fwidth(lamq), 0.0, 2.0)) * cutF * uSubAmt * packB;
  pertN = normalize(pertN - bedTan * (mix(-0.30, 1.40, sstep(0.22, 0.07, lamf)) * 0.20 * lamLoD));

  /* The pair of LINES: a bright edge where a bed tops out, a dark slot where
     the next one is recessed under it. Fixed widths — about 0.4 m of a 2.5 m
     unit — and retired by subLoD, so they are never sampled narrower than they
     are drawn. */
  /* Narrower and harder. 0.84..0.97 is 13% of a 2.46 m bed — 0.32 m, which at
     the hero cameras' 1.2 px/m is under half a pixel and averages into a smear
     rather than drawing a line. The lip is the LIT TOP of a bed, which in both
     plates is a third of the bed's own thickness, and the slot under it is
     narrower than the lip. Both now carry the amplitude the normal tilt gave
     up. */
  float subLip  = sstep(0.70, 0.90, subf) * sstep(1.0, 0.955, subf) * subLoD;
  float subSlot = sstep(0.26, 0.05, subf) * subLoD;

  /* ---- THE BEDDING GATE. This is what separates rock from a contour model -- */
  /* strat and seam are pure functions of bedPl — of world height along the
     bedding normal — and NOTHING ELSE. On a surface that genuinely cuts the
     beds square that is a bed termination and it is exactly right. On a smooth
     whale-back it is a CONTOUR LINE, and the castle flank crop showed the
     result: a dozen evenly-spaced pale bands wrapping a convex dome, following
     the surface curvature instead of cutting it, so the mass read as a stack of
     pancakes and no feature in it had a size the eye could name.
     The gate was already being computed two blocks up and only ever spent on
     subLoD: cut is the bedding normal projected into the tangent plane, 0 on
     a dip slope and 1 where the surface cuts the beds square. The second half
     is the normal divergence, which is non-zero only where the shading normal
     genuinely leaves the smoothed one — i.e. at a real facet break rather than
     anywhere on a smoothly curved surface. Multiplied together the stripe can
     only land at a bed termination on a genuine convex break, which is where
     both plates put it and nowhere else.
     ndiv is solved here rather than 100 lines down because three terms want it
     now. 1 - cos(theta/2) for the half-angle between the geometric and smoothed
     normals: 0.015 at a 20 degree break, 0.13 at 60, 0.29 at 90. */
  float ndiv = 1.0 - clamp(dot(gN, sN), 0.0, 1.0);
  float bedGate = cut * sstep(0.10, 0.30, ndiv);

  /* The window opens right out: 0.28..0.86 saturated at both ends, so a 35 deg
     face and a 60 deg face shared one tone and the mass had no orientation
     structure left to read at all once the pale accents were removed. Ambient
     from a sky dome genuinely does vary smoothly over the whole hemisphere;
     this is the one term in the shader that is allowed to be physical. */
  float sky = sstep(0.06, 0.94, up);

  /* THE ORIENTATION-INDEPENDENT HALF OF THE LADDER.
     Round 1 made the ENTIRE value ladder proportional to sky = sstep(0.28,0.86,up).
     From the sea every visible surface is a vertical face, up ~ 0, so every one
     of them landed at 0.05 + 0.36g — one flat tone, measured median 0.102 with a
     0.134 spread — while the same rock seen from the air came out at 0.310. One
     rock cannot be two rocks. The strat term splits a riser from a tread using only the
     bedding phase and the local AO, so the two differ by a real stop even when
     both face the camera edge-on, and the split survives at any camera angle.
     The sky term is simultaneously demoted (0.62 -> 0.34) so the aerial does not
     run away again. Target: median 0.20-0.24 against a 0.765 horizon, p05 0.07
     in the slots, p95 0.34-0.40 on the lit bed tops. */
  /* MEASURED, not guessed. First pass at this moved the castle-shot median from
     0.102 only to 0.108, because the sky coefficient was still carrying two
     thirds of the ladder and the castle frame is looking at rock that is
     up-facing but unlit. The sky term is now down to a fifth of the total and
     the bedding phase carries the rest, which is also what fixes the other half
     of the complaint — the same rock reading three times brighter from the air
     than from the sea. Orientation cannot be the value structure when every
     surface the hero camera sees has the same orientation. */
  /* The window opens right out. sstep(0.26, 0.58) is a near-binary switch, so
     with a 9.5 m bed it painted a hard band edge every 9.5 m of elevation; over
     0.16..0.74 the same term is a smooth modulation that still separates a bed
     top from a bed bottom but never draws a line. */
  float tread = sstep(0.16, 0.74, bedf);
  float strat = tread * (0.40 + 0.60 * vIslOcc) * bedGate;
  /* MEASURED AGAIN, and the correction is the opposite sign to the last one.
     Killing the pale accents took the approach-frame rock from median 0.147 to
     0.114 against a 0.488 sky — a ratio of 4.3, where the plates carry 2 to 3 —
     and it took the whole distribution with it: p05 0.094 to p95 0.160 is a
     0.066 spread, which is not dark stone, it is a silhouette. The lift goes
     into the base and into the sky coefficient (both of which raise the mid and
     the tops) rather than back into a highlight, and the palette ends move with
     it. */
  /* THE SPREAD, MEASURED. Castle-frame rock ran p05 0.079 to p95 0.157 — an
     internal spread of 0.078 against the 0.376 SWNS_THRONES_ISLAND_07a carries.
     The rock was not too dark (p50 0.112 against a 0.365 sky is a ratio of 0.31
     where the plate is 0.37, a third of a stop); it was 4.8x less internally
     MODELLED, which is a different failure and needs the opposite fix to the one
     "too dark" suggests. Two thirds of the ladder went into a flat 0.28 base
     that every pixel shared, so from the sea — where every visible surface is a
     vertical face and sky ~ 0 — the whole mass landed inside a fifth of a stop.
     The base comes down to 0.10 and the two terms that CAN separate two vertical
     faces (the texture and the bedding phase against the local occlusion) take
     the weight. */
  /* AND THE CEILING IS 0.86, NOT 1.0 — this is the blown-patch fix and it is
     one number. body = 1.0 means col = uLight EXACTLY, a flat 0x9e9c97 with no
     internal structure left, and once the bedding gate concentrated strat onto
     rough up-facing crests those crests saturated over whole patches: measured
     as a near-white feathered blob with a fibrous edge, which is what the eye
     reads as snow. That is the mechanism behind p50 0.175 against p95 0.721 —
     a 4.1x jump from the median to the 95th with nothing in between, because
     the top of the ladder is a hard stop that a large population piles up on.
     Holding the ceiling at 0.86 keeps the whole albedo range in the interior of
     the mix, so a brighter surface is always brighter than the one beside it
     rather than clamping to the same white. The weight comes back to 0.30 for
     the same reason: gated on a real bed termination it no longer has to carry
     the mean, and every point of it above what the frame needs is a point of
     saturation somewhere. */
  /* THE HISTOGRAM WAS BIMODAL AND THE PLATE IS A RAMP. Measured over the rock
     region: median 39 against 58, p95 160 against 133 — a near-black body with
     blown caps and almost nothing in between. Both ends were doing it: a 0.10
     base put every unlit vertical face on the floor, and a 0.86 ceiling is
     col = uLight EXACTLY, so every up-facing crest piled onto one flat value
     with no internal structure left. Lifting the base and dropping the ceiling
     compresses the range the frame actually uses into the interior of the mix,
     where a brighter surface stays brighter than the one beside it. */
  /* AND THE ORIENTATION SPLIT WAS BEING PAID FOR TWICE. sky carried 0.33 of the
     albedo range on top of the fact that an up-facing surface also receives more
     light, so every horizontal shoulder came out pale buff against a dark body —
     the same read as the white caps, one notch warmer. The lighting is allowed
     to do orientation; the albedo's job is material. sky drops to a third of what
     it carried, the base takes the difference, and the ceiling comes down again
     so no population piles up on it. */
  /* MEASURED ON THE REFRAMED FRAMES, AND THE FAILURE IS NOW PURELY SPREAD.
     Castle rock p50 0.156 against a 0.451 sky is a ratio of 0.35 and the plate
     carries 0.37 — the mean is RIGHT and has been for a round. What is wrong is
     p05 0.124 to p95 0.213, a range of 0.089 against SWNS's 0.195: three
     quarters of the mass inside a tenth of a stop. The flat 0.26 base is 36% of
     a 0.72 ceiling, so more than a third of every pixel's value was a constant
     shared by the whole island and no amount of hue or lighting work could
     separate two surfaces through it. The base comes down, the one term that
     varies per square metre without asking which way the surface faces (the
     texture) takes the difference, and the ceiling opens far enough that the
     lit bed tops are not all landing on the same clamp. */
  /* AND THE CEILING IS A KNEE, NOT A CLAMP, WHICH IS THE MECHANISM BEHIND EVERY
     PALE CAP THIS MODULE HAS GROWN. clamp() maps every fragment above the limit
     onto EXACTLY the limit, so the moment any combination of texture, sky and
     bedding pushes a shoulder over, the whole shoulder becomes one flat value
     with no internal structure and a feathered edge — which is precisely what
     the eye reads as snow, and it is why the histogram kept coming back as a
     dark body plus a blown cap population with nothing between. With g now
     stretched, g = 1 and sky = 1 evaluates to 0.99 against a 0.80 limit, so that
     population was large. A rational knee above 0.44 preserves the ORDERING —
     a brighter surface is still brighter than the one beside it, always — and
     leaves nothing sitting on the limit at all. */
  /* ---- BED PACKETS. THE COARSE STRUCTURE, AND THE ONE THE FRAME IS SHORT OF --
     Measured high-pass RMS against SWNS at matched screen size: 1 px 147%,
     3 px 75%, 8 px 44%. Every structural term above this line is either grain
     (the triplanars, the chip hash) or an EDGE gated on a facet break (strat,
     seam, breakL, subLip) — and an edge contributes almost nothing at 8 px.
     Nothing in the shader varied over tens of metres except the 116 m and 430 m
     triplanar tints, which are soft by construction. So the mass had no
     landform-scale value structure at all and read as one flat card with texture
     on it.
     A packet is a run of beds that weathered as one unit: in SWNS whole 30-60 m
     bands of cliff stand proud and pale and the band under them is recessed and
     dark, and that banding is the FIRST thing the eye reads on that cliff. It is
     written on bedPl, which is the same world-space plane family heightAt
     quantises onto — so it is a set of planes, it tells the eye which way the
     rock was tipped, and it cuts across the topography instead of hugging it.
     That is exactly the difference the blind comparison named between the plate
     and this render.
     Three things keep it from becoming a layer cake, which is the failure this
     module has arrived at from four different directions:
       - the pitch is two geometric beds (38 m), so a packet boundary lands on a
         terrace rather than drawing a line across the middle of one;
       - bedPl is warped by a 280 m field before quantising, so the bands wander
         like an outcrop instead of closing into survey contours round the dome;
       - it is NOT gated on bedGate. Every other structural term dies on a smooth
         face, which is why the smooth faces are the flat ones. A packet is a
         material property, so it is allowed to live there, and that is the whole
         point of adding it. */
  float pkq = (bedPl + 13.0 * islFbm2(vec2(P.x * 0.0038 - 4.4, P.z * 0.0038 + 9.1))) / (uBed.w * 4.0);
  float pkI = floor(pkq), pkF = pkq - pkI;
  float pkHard = islVN(vec2(pkI * 1.37 + 0.5, 11.7));
  /* the resistant cap at the top of a packet, and the damp recess at its foot */
  float pkBand = (pkHard - 0.5) * 1.05
               + sstep(0.72, 0.90, pkF) * sstep(1.0, 0.93, pkF) * 0.40
               - sstep(0.14, 0.0, pkF) * 0.34;
  float bRaw = g * (0.62 + 0.14 * sky) + 0.05 * sky + 0.26 * strat + 0.155 * pkBand + 0.175;
  float bOver = max(bRaw - 0.44, 0.0);
  float body = clamp(min(bRaw, 0.44) + bOver / (1.0 + bOver / 0.30), 0.0, 0.80);
  vec3 col = mix(uDark, uLight, body);
  /* THE PALE-TOP BOOST IS GONE. Measured on the approach frame, the rock box ran
     p75 0.172 but p95 0.528: a small population of very bright up-facing pixels
     sitting on an otherwise correctly dark mass. The eye reads a frame by its
     brightest accents, so those few percent were the entire "pale ice" verdict
     while the median said the rock was already darker than the plates. Nothing
     on a wet volcanic plug is brighter than its own dry rock except the surf. */
  /* HUE, MEASURED AT THE TOP OF THE LADDER, WHICH IS WHERE THE EYE READS IT.
     The brightest 8% of render rock came back RGB 0.591 / 0.544 / 0.461 — B:R
     0.78, G:R 0.92. The same population in SWNS is 0.572 / 0.578 / 0.575 at the
     same luminance: dead neutral. The oxidation mix was doing it — 0.30 of a
     B:R 0.65 warm, gated on (0.34 + 0.66 * sky) so it peaked precisely where the
     light did and stained every lit surface tan. Oxidation is a patch on some
     beds, not a property of being lit, so the sky gate goes and the mix drops to
     a tenth. */
  col = mix(col, uWarm, sstep(0.40, 0.92, gL) * 0.10);

  /* BEDDING IN THE ALBEDO. The mesh carries the terraces; if the albedo does
     not agree with them the two read as unrelated and the strata stop reading
     at any distance where the risers are under a few pixels. One damp seam at
     the foot of each riser, where water tracks along the bedding plane, plus a
     touch of bleach on the tread above it. */
  /* Gated on the same bedGate as strat, and for the same reason: at uSeam
     0.18 this was drawing a dark contour every 19 m of elevation across smooth
     ground, which is half of the stack-of-pancakes read. A damp seam belongs at
     the foot of a riser; where there is no riser there is no seam. */
  float seam = max(sstep(0.13, 0.0, bedf), sstep(0.87, 1.0, bedf)) * bedGate;
  col *= 1.0 - uSeam * seam * (0.30 + 0.70 * (1.0 - sky));

  /* THE BRIGHT VALUE IS AN EDGE, NOT AN AREA — this is the melted wax, and it
     is one line. uSeam * 0.55 * sstep(0.42, 0.16, bedf) * sky put a lift on
     every up-facing surface whose bedding phase was in the lower half of a unit,
     which is the whole crown of every rolled shoulder: icing on a cake, and it
     printed a p99 of 0.505 against a p95 of 0.157 — a thin blown population 3.2x
     above the 95th percentile that the eye reads as the entire frame. The plates
     put their bright value on a 2-3 px LINE at a true convex break and nowhere
     else. So it is gated on the normal divergence that is already computed for
     the specular roughening — which is non-zero only where the shading normal
     genuinely leaves the smoothed one, i.e. at a facet edge — AND on the surface
     being up-facing enough to see the sky, AND on the sub-bed lip, so it draws
     the bed edge rather than a random triangle seam. */
  /* ndiv is solved with the bedding gate now. The WINDOW opens: at
     sstep(0.25, 0.52) the term needed an 83 degree dihedral before it produced
     anything, and there are almost none of those in a heightfield, so the
     bright-line population the plates live by did not exist in the frame at
     all — every bright pixel in the render was a fin instead. 0.10..0.30 is a
     55-90 degree break, which is precisely a bedding riser lip, and it is still
     a LINE at a true convex break rather than an area.
     0.10..0.30 was too far the other way: on a crest that is serrated at the
     grid scale EVERY fragment clears it, so the term stopped being a line and
     flooded the whole crest, which is a second path to the same white patch.
     0.16..0.38 is a 65-90 degree break — still a real riser lip, still far more
     of them than the original 83-degree window ever found, but not the general
     roughness of a crag. */
  /* AND THIS TERM WAS LIGHTING THE ARTIFACT. breakL is
     sstep(ndiv) x sstep(up) — high normal divergence on an up-facing surface —
     which is a description of a bedding lip, and also an exact description of a
     one-cell serration on a terrace crest. The residual fan of pale wedges along
     the SE lip was being handed a brightness multiply by the one term in the
     shader specifically aimed at that geometry. Halved: the bright accent the
     plates carry is worth having, but not at a strength that can turn a sampling
     residue into the brightest thing in the frame. */
  float breakL = sstep(0.16, 0.38, ndiv) * sstep(0.56, 0.80, up);
  /* 0.34 -> 0.22. With the lip narrowed to a real line it no longer needs the
     full amplitude the normal tilt gave up; at 0.34 the lips on the eastern
     headland ran together into pale drips down the face, which is a different
     wrong thing from the fold they replaced. */
  col *= 1.0 + (uSeam * 0.35 * breakL + 0.22 * subLip) * (0.45 + 0.55 * sky);
  /* A DARKENING KEYED ON ndiv WAS TRIED HERE AND REMOVED, and the null result is
     worth writing down because it identifies what the residual SE-lip serration
     is NOT. At 0.34 it changed those wedges by nothing measurable while costing
     the whole mass 15% of its median — which means ndiv is ~0 on them, which
     means gN and sN agree, which means they are SMOOTH geometry spanning many
     triangles, not a one-cell sampling residue. Whatever else is true of that
     row of ledges, it is not an aliasing artifact and no filter aimed at
     aliasing will touch it. */
  col *= 1.0 - 0.52 * subSlot * (0.40 + 0.60 * (1.0 - sky));

  /* CAVITY DARKENING — this is where the hardness lost with uFacet comes back,
     and it is the right place for it. The facet term manufactured contrast out
     of the triangle normal, which meant a sampling error and a fracture face
     were given the same treatment. This asks a different question: is this
     fragment in a concavity. It cannot brighten anything, so it cannot invent a
     blade, and it puts the value into the slots between the plates — which is
     exactly where both plates put their darks. */
  /* 0.22 -> 0.34. The cavity is one of only two terms that can separate two
     surfaces the camera sees edge-on, and from the sea that is every surface on
     the island. It cannot brighten anything, so all of it goes into p05 — which
     is the half of the missing spread that carries no risk of a blown cap. */
  col *= 1.0 - 0.34 * (1.0 - vIslOcc) * (0.55 + 0.45 * (1.0 - sky));

  /* GRAIN. At 9-10x the surface was a soft gradient smear with no chips and no
     fracture. A 0.7 m hash in world space, retired with distance so it can never
     crawl, is 3-4 px of tooth on the close cameras and free. */
  float chip = islHash(floor(P.xz * 1.42 + vec2(P.y * 1.42, -P.y * 0.97)));
  col *= 1.0 + (chip - 0.5) * 0.20 * fine;

  /* AND A DIP SLOPE NEEDS ITS OWN. Every structural term in this shader is a
     function of bedPl, and on a surface parallel to the beds bedPl is constant
     across the whole face — so a dip slope samples ONE phase and floods, with no
     laminae, no seam, no lip and no slot anywhere on it. That is why the
     terrace tops read as smooth blown planes while the faces beside them are
     densely combed. The top of a bed is not featureless in any plate: it is
     rippled, pitted and rubble-strewn. This is that, written in plan space
     (which is the only frame a horizontal face has), aimed only at surfaces the
     bedding cannot reach. */
  /* AND IT HAS TO SURVIVE THE DISTANCE FADE, because every shoulder the critic
     called a poured-wax cap is 700-900 m away and fine is zero there — the
     term was running at 0.35 of 0.46, a 7% modulation, on the one population in
     the frame that measured as a smooth feather-edged sheet with nothing on it.
     Three scales, so a 30 m shoulder carries a rubble field, a bench and a
     hollow rather than one wavelength, and the far-field weight is most of the
     strength instead of a third of it. The 4 m member is still gated on fine
     because that one genuinely would alias. */
  float slab = islFbm2(P.xz * 0.245 + 7.7) * 0.34
             + islFbm2(P.xz * 0.086 - 3.1) * 0.38
             + islFbm2(P.xz * 0.0265 + 21.3) * 0.28;
  /* 0.46..0.80 reaches a 27 degree slope, which is most of the mass, and at 0.68
     it was adding a third of a stop of swing to every one of them — measured as
     part of the same pale headland. The term is for the TOP OF A BED, which is a
     genuinely near-horizontal face, and it only has to beat the 7% it used to
     run at. */
  float slabUp = sstep(0.58, 0.88, up);
  col *= 1.0 + (slab - 0.5) * 0.44 * slabUp * (0.62 + 0.45 * fine);
  /* the rubble that collects on a bed top: hard-edged, dark, and small. A flat
     face in either plate is never clean — it is strewn with the blocks the bed
     above it shed, and those blocks are the only thing at 1-2 m scale on an
     otherwise blank plane. */
  /* gated on the distance fade now. A 1.6 m hard-thresholded patch is 1.9 px on
     the hero frames — the far field cannot draw a boulder, it can only draw
     speckle, and the 1 px high-pass band is the one this module measures over
     the plate on. Full strength for the cameras that can resolve it. */
  float rub = sstep(0.62, 0.70, islFbm2(P.xz * 0.62 - 11.4));
  col *= 1.0 - 0.20 * rub * slabUp * (0.30 + 0.70 * fine);

  /* WATER STAINING. Both plates carry pale vertical streaks weeping down the
     big faces from the bed seams — SWNS has them at roughly 8-15 m spacing on
     the right-hand face and they are most of what tells the eye those faces are
     vertical and 200 m tall. Aimed at exactly the surfaces the sky term leaves
     flat: (1 - sky) puts them only on steep rock, and the bedf gate starts them
     under a seam and fades them out before the next one. */
  float stkH = islHash(floor(P.xz * 0.021)) * 4.0;
  /* Narrow. At a 45% duty cycle and 0.25 strength the streaks stopped reading
     as weep marks and started reading as drapery folds over the whole mass. */
  /* THIS TERM IS PLAN-SPACE, so on a vertical face it projects as an unbroken
     vertical stripe running the whole height of the face — and once the mesh
     started carrying real vertical faces it printed a comb of them over every
     cliff in the frame and the rock read as pleated drapery. That is the same
     failure mode as the soap, arriving from the albedo instead of the geometry.
     Narrower duty, and less than half the strength: a weep mark is a hint, not
     a fluting. */
  /* AND IT HAS TO BE DARK, NOT PALE. Both plates run near-BLACK weep stains
     down from every notch and terrace drip point — water tracking a face keeps
     it wet and grows algae in it, and wet rock is darker than dry rock. Mixing
     toward the bleach made a pale streak, which is a different phenomenon (a
     mineral crust) and reads as a scratch. The narrow duty stays; a weep is a
     hint, not a fluting. */
  float streak = sstep(0.85, 1.0, fract(P.x * 0.09 + P.z * 0.07 + stkH));
  float stain = streak * (1.0 - sky) * sstep(0.46, 0.04, bedf) * sstep(3.0, 16.0, P.y);
  /* 0.30 -> 0.22. With the mass finally carrying real facets the weep marks
     landed on top of them instead of instead of them, and on the eastern
     headland the two together printed as fur. A weep is a hint. */
  col = mix(col, uWet * 3.4 + col * 0.30, clamp(stain, 0.0, 1.0) * 0.22);

  /* AO carries the slots now. At 0.86 + 0.14 * occ a crevice was 14% darker
     than an open face, which is not a crevice, it is a smudge. */
  /* 0.52 + 0.48 was double-counting: the same vIslOcc is applied again to
     indirectDiffuse and squared onto indirectSpecular in aomap_fragment, so a
     typical 0.6-occluded face was being multiplied by 0.81 here and by 0.6
     again downstream. Softened here, where it is the less physical of the two,
     and the slots stay dark because the strat term above is already keyed off
     the same occlusion. */
  /* 0.56 + 0.44 -> 0.34 + 0.66. The occlusion is the only term in the whole
     shader that separates a slot from a face without asking which way either one
     points, and from the sea EVERY visible surface points the same way. At a
     1.56:1 range it was contributing almost nothing to the internal spread the
     frame was measured short on; at 2.9:1 it carries the slots, which is the job
     the reference plates give it. */
  /* 0.34 + 0.66 -> 0.46 + 0.54. The cavity term two blocks up is a second,
     sharper occlusion multiply aimed at the same slots, and stacked on this one
     plus the indirectDiffuse multiply downstream a typical face was being
     darkened three times. The slots keep their value; the mass stops paying for
     them. */
  col *= 0.47 + 0.53 * vIslOcc;

  /* WATER BOUNCE. A cliff face standing over a bright sea gets a strong
     secondary off the water: in every reference plate the bottom 40 m of the
     cliff is LIGHTER than the mid cliff, and it is the only thing that lets the
     base read at all against a lit sea. The IBL cannot supply it — the ocean is
     not in the env map — so it goes in here, aimed at exactly the surfaces the
     sky term leaves black: low down and steep. */
  /* At 0.55 x uSurf mixed 0.38 this term was simply invisible in the frame: the
     bottom 40 m of cliff measured the same as the mid cliff. In SWNS it is 1.5
     to 2 stops brighter and that gradient is the whole reason the base reads as
     standing IN water rather than being cut off by it. */
  /* 0.70 -> 0.44. At 0.70 the bottom 46 m of every steep surface on the island
     was being mixed most of the way to a pale sand colour, and since the sea
     cliff and the whole broken apron live inside that band it put a bright grey
     skirt right round the base of the mass — which is most of why the approach
     frame read as a pale loaf rather than a dark plug standing in water. The
     gradient is real and worth keeping; it was simply twice as strong as the
     plates carry. */
  /* 48 m -> 26 m, AND THE LOWER EDGE IS HELD OFF THE WATER. It was still not
     held clear: sstep(48, 9, Y) is 1.0 everywhere below Y = 9, so the mix ran
     straight down through the splash collar and the drowned band and out the
     bottom of the mesh. In the castle frame the base of the mass from x 350 to
     1250 was an unbroken pale band with no dark contact line anywhere — the
     81 degree sea cliff the whole PROF table exists for dissolved into haze,
     and nothing told the eye whether its base was 20 m or 200 m.
     Water bounce is a real effect and the gradient stays, but it is a band, not
     a floor: it fades OUT again below Y = 4 so the drowned black underneath it
     can actually read as the waterline. */
  /* AND IT HAS TO SIT ABOVE THE CONTACT ZONE, not on top of it. At Y 4..26 the
     bounce band covered exactly the heights the soak and the splash collar now
     occupy, and a 0.44 mix toward a pale sand is enough to cancel both — three
     terms fighting over the same 25 m of cliff was most of why the base measured
     as one flat tone. Water bounce off a lit sea reaches well up a cliff; it
     starts where the splash collar ends. */
  /* AND THEN IT WAS MEASURED AND IT HAD GONE TOO FAR THE OTHER WAY. Moving the
     band to 22..72 m put it over the WHOLE of every headland under 70 m — the
     eastern one measured p50 0.359 against 0.168 before, a pale patch with a
     hard lower edge, which is the same blown-cap failure this module has fixed
     three times arriving from a term that was supposed to be fixing something
     else. A 30 m band immediately above the collar, at 0.20, is the gradient the
     plates carry; anything wider is a skirt. */
  float bounce = sstep(56.0, 34.0, Y) * sstep(26.0, 35.0, Y) * (1.0 - sky) * wash * (0.35 + 0.65 * gM);
  col = mix(col, uSurf, clamp(bounce, 0.0, 1.0) * 0.20);

  /* lichen: olive, up-facing, sheltered, above the spray */
  float lich = sstep(0.44, 0.84, gM) * sstep(0.20, 0.62, up) * sstep(0.40, 0.78, gP)
             * sstep(8.0, 24.0, Y) * (0.36 + 0.70 * vIslOcc) * uLichenAmt;
  col = mix(col, uLichen, clamp(lich, 0.0, 1.0) * 0.17);

  /* GUANO IS A TIDE-ZONE BAND, NOT A CAP. It used to run to Y = 44 on every
     up-facing surface at 160 luminance, which is what read as snow on the
     shoulders. Held inside 25 m of the live waterline, where the birds actually
     sit, and only where uGuano is non-zero — which is now the stacks and the
     rubble, not the island. */
  /* AND FOR THE STACKS IT IS THE CROWN, NOT THE FOOT. uGuano is zero on the
     island now, so the only surfaces that read this are the stacks and the
     rubble — and a seabird sits on the top of a stack, not on its wet base. The
     band is the upper half of a 21-56 m stack. */
  float ledge = pow(up, 3.0) * sstep(11.0, 23.0, Y) * sstep(70.0, 46.0, Y);
  col = mix(col, uGuanoCol, clamp(ledge * sstep(0.50, 0.94, gF) * uGuano, 0.0, 1.0) * 0.55);

  /* Turf: wind-flattened grass, but PATCHY. An unbroken up-facing mask turns
     the whole plateau into a bowling green — in the plates the grass holds the
     lee shoulders and the gully floors and the rest is scoured bare. */
  /* The mat has a HARD LIP. In Game-of-thrones-dragonstone-01 the turf holds
     the whole upper shoulder and then stops dead on a line, exactly where the
     rock turns vertical — it never creeps down the face. A soft up-facing
     falloff smears it into mould over the crags instead. */
  /* The mat has to actually HOLD the upper shoulder. Gated at gP > 0.40 it
     covered about half the plateau and the rest read as bare pale chalk from
     above, which is the opposite of every plate — there the shoulder is an
     unbroken olive mat that stops dead at the lip. */
  /* Coverage pulled back hard. With the rock three stops darker underneath, the
     same mat that read as "a little moss" now reads as a green baize over the
     whole plateau — the dragonpass frame was olive from rim to rim. In the
     plates the turf is a PATCHY band on the lee shoulder with bare fractured
     rock showing through most of it. */
  /* THE MASK WAS MULTIPLIED DOWN TO NOTHING. Two redundant up-gates in series —
     sstep(0.56,0.88,up) * sstep(0.57,0.69,up) — squared an already-small number,
     and then sstep(0.40,0.82,gP) gated it on a normalised 430 m triplanar
     luminance that sits near 0.5 over almost the whole island, so the product
     never reached 0.3 anywhere and the plates' unbroken olive mat shipped as
     nothing at all. One up-gate (which is the hard lip: 0.57 to 0.69 of n.y is
     about 55 down to 46 degrees, and the mat stops dead there exactly as it does
     in Game-of-thrones-dragonstone-01), and the patchiness now comes off a
     dedicated 180 m field with a known distribution that can be thresholded to a
     real 45% coverage. The instanced tufts cull at 196-268 m, so in every hero
     frame this term IS the turf and it has to carry the whole job. */
  /* Coverage and strength both back off. The mat had grown to a continuous
     olive baize over the plateau and the upper shoulder — the castle frame was
     sage green from rim to rim — and this is a black volcanic plug. In both
     plates the turf is a broken band that lets fractured rock through most of
     its area, and the newly hard terrace edges are precisely what it should be
     letting through. */
  /* AND NOW IT IS GREEN, IT CAPS EVERY SHOULDER, AND ITS EDGE IS TORN.
     Three separate things were wrong. The colour was a tan. The coverage was a
     single 180 m patch mask, so the boundary feathered over 60 m and read as a
     stain rather than as a mat with an edge. And it only ever sat on the top of
     the mass, while both plates run green TONGUES 20-40 m down the gullies
     wherever water collects.
     Coverage is now (upward normal) x (local concavity) x a 30 m mask, and the
     mask is thresholded hard against a 180 m one so the boundary is a ragged
     line at a scale the eye can see rather than a gradient. The concavity term
     is what supplies the tongues: a gully floor is up-facing enough and heavily
     occluded, so it holds turf at a slope where an exposed shoulder does not. */
  float turfBig = islFbm2(P.xz * 0.00556);
  float turfFine = islFbm2(P.xz * 0.0333 + 41.0);
  float shelter = 1.0 - vIslOcc;
  /* THE COVERAGE THRESHOLD IS A FUNCTION OF SLOPE, and this is what finally
     answers the pale caps. A dip slope carries NO bedding lines by construction —
     the bed plane is parallel to it, so the whole face samples one phase and
     floods — which is exactly why every horizontal shoulder in this build was a
     smooth blown plane with no detail on it at all while the vertical faces were
     densely laminated. Rock cannot fix that; on a real headland the flat top of
     a bed is not bare rock, it is soil and turf, and that is what both plates
     show on every shoulder. So the mask threshold slides from 0.52 on a 50
     degree slope (patchy, rock showing through) to 0.22 on level ground (all but
     continuous), which is the distribution in the plates and also the physics:
     soil stays where water and wind let it. */
  float capUp = sstep(0.50, 0.68, up);
  float tongue = sstep(0.40, 0.62, up) * sstep(0.50, 0.74, shelter) * 0.70;
  float thr = mix(0.52, 0.22, sstep(0.62, 0.94, up));
  float turf = max(capUp, tongue)
             * sstep(16.0, 38.0, P.y)
             * sstep(thr, thr + 0.15, turfFine * 0.55 + turfBig * 0.45)
             * (0.60 + 0.50 * gM) * uTurf;
  turf = clamp(turf * (0.62 + 0.48 * vIslOcc), 0.0, 1.0);
  /* TUSSOCK, AND ROCK THROUGH IT. The mat shipped as a smooth feather-edged
     sheet with zero internal structure — measured as the brightest large area in
     the frame at a turf:rock ratio of 2.38 where SWNS carries 1.12 — because the
     only thing modulating it was gF, a 6.6 m triplanar that the distance fade
     retires before any hero camera sees it. Wind-flattened turf on a headland is
     not a colour, it is a lumpy thing: 2 m hummocks, a 6 m hollow pattern where
     the water runs, and bare rock standing through it wherever a bed edge is
     within a spade of the surface. All three are written in plan space, none of
     them is gated on distance, and the third is a hard threshold so the mat's
     interior has EDGES in it and not only at its boundary. */
  float tuss = islFbm2(P.xz * 0.46 + 63.0) * 0.55 + islFbm2(P.xz * 0.155 - 8.2) * 0.45;
  float bare = sstep(0.545, 0.575, islFbm2(P.xz * 0.29 + 5.1) * 0.6 + subf * 0.4);
  float turfM = turf * (1.0 - 0.72 * bare);
  vec3 turfC = mix(uTurfCol, uTurfCol * 0.54, gF) * (0.74 + 0.52 * tuss);
  /* 0.70 -> 0.80. uTurfCol is now 2.6x darker, so the mat has to actually take
     over the fragment to hold the shoulder down; at 0.70 of a dark colour over
     a sky-lit up-facing face the rock underneath was still setting the value. */
  col = mix(col, turfC, turfM * 0.80);

  /* AND THE BARE SHOULDERS BETWEEN THE MATS HAVE TO COME DOWN TOO, because the
     problem is not the albedo, it is the irradiance ratio. Measured on a pale
     cap: rgb 90 / 94 / 90, p75 169 — dead NEUTRAL, which means it is light, not
     pigment. A horizontal face under a 21-unit sky dome collects roughly four
     times what a vertical one does, and with the sun behind the island in two of
     the three hero frames that ratio IS the histogram: near-black blue faces,
     near-white neutral tops, nothing between. The plates cancel it with a turf
     mat; where the mat is broken, the bare rock between it is wind-scoured,
     stained and lichen-blackened, and it is never the brightest thing on the
     cliff. This is that, and it is the counterweight to a light rig this module
     does not own. */
  // gated on uTurf so it cannot touch the graded road or the laid walls, which
  // are up-facing by construction and are supposed to be the pale linear things
  /* 0.36 -> 0.52, AND IT HAS TO TAKE THE BLUE OUT AS WELL AS THE VALUE. Measured
     on the eastern headland cap: rgb 0.194 / 0.227 / 0.252, B 30% above R, at a
     p95 of 0.394 against a rock p50 of 0.156 — a 2.5:1 cap-to-body ratio where
     SWNS carries 1.12, and the excess is BLUE, so it is irradiance and not
     pigment. A horizontal face under a 21-unit blue sky dome with the sun behind
     the island collects four times the ambient a vertical one does and none of
     the sun, so it lands pale AND cold, which together is the exact look of
     snow. Darkening alone leaves grey snow. Pulling the cap toward uWarm as well
     cancels the illuminant instead of only dimming it, which is what the plates
     show: a scoured bed top is a warm dust-grey, never a cold white. */
  /* GATED ON uCapSup, NOT ON uTurf. The uTurf gate was there to keep this off
     the graded road and the laid walls, which are up-facing by construction and
     are meant to be the pale linear things — correct intent, wrong switch. The
     stacks carry uTurf 0.10 and the rubble 0.25, so the two populations that
     stand on the skyline and have nothing growing on them were getting 10% and
     25% of the one term that holds a horizontal face down, while collecting all
     of the slab boost and all of the texture stretch. A dedicated switch says
     what is actually meant: is this natural rock, or is it built. */
  /* AND THE CORRECTION MOVED ALONG THE WRONG AXIS. Measured like-for-like,
     fully inside the landform: render cap p95 0.601 against adjacent rock p95
     0.148 is 4.06:1, where SWNS carries turf p95 0.275 against cliff p95 0.352
     — 0.78:1, i.e. in the plate the mat is DARKER than the rock beside it. The
     error is ~5x and it is entirely on the VALUE axis. What the last round did
     instead was pull the cap toward uWarm to kill a blue cast, on the theory
     that a cold pale top reads as snow — and it landed the cap at rgb(56,57,57),
     dead neutral, while the plate's turf is rgb(53,56,66) and its rock
     rgb(55,61,73): both are cool, B 24% and 33% over R. The plate IS blue. So
     the uWarm pull is deleted (the additive term was also about a third of the
     cap's whole radiance, on the brightest population in the lower half of the
     frame), the blue comes back for free from the sky ambient that was always
     supplying it, and the entire correction goes into value instead. */
  float capBlue = uCapSup * sstep(0.42, 0.88, up) * (1.0 - turfM * 0.6);
  col *= 1.0 - 0.80 * capBlue;

  /* THE SOAK. Wet rock is two to three stops under dry rock and it is the one
     value in the whole frame the haze cannot lift, because it is nearly zero.
     Laid down BEFORE the collar so the collar reads as a lift out of it. The
     notch roof gets it hardest — an undercut never dries — which is what turns
     the new geometry into a black line under a lit lip instead of just another
     grey surface. */
  float roof = sstep(0.05, -0.45, bN.y);
  /* 0.72 -> 0.92. At 0.72 a fully soaked fragment still kept 40% of its dry
     value, which against a rock body already down at p95 0.148 is a difference
     of six hundredths — under the haze lift at 760 m, so it was never going to
     draw a contact line no matter where the band sat. At 0.92 it keeps a
     quarter, which is the two stops the comment above claims and the only value
     in the frame the haze cannot reach. */
  col = mix(col, uWet * 2.2 + col * 0.16, clamp(soak * (0.92 + 0.08 * roof), 0.0, 1.0));

  /* bleached tide band */
  col = mix(col, uBleach, tide * 0.62 * (0.42 + 0.62 * gF));

  /* Splash collar. This used to mix to uWet * 0.85 at 0.90 strength, which put
     the darkest band in the frame exactly where the reference plates are
     brightest, and it ran along 1500 px of the hero shot. It is a LIFT: surf
     keeps the rock scoured, wet and hung with barnacle bleach, and it reads at
     roughly half linear. Only true submersion goes black. */
  vec3 splashC = mix(uSurf, uMussel, sstep(0.18, 0.62, gF) * 0.62);
  splashC = mix(splashC, uSurf * 1.16, sstep(0.70, 0.95, gF) * fine * 0.45);
  col = mix(col, splashC, splash * 0.74);
  /* THE HIGH-WATER MARK ITSELF. Everything above is a band, and a band 20 px
     tall seen through 800 m of haze is a soft gradient. What the plates actually
     give the eye is a LINE: the top of the barnacle collar is a hard edge one or
     two metres thick that runs the whole coast and does not care about the rock
     behind it. Two metres at the approach camera's 1.2 px/m is 2-3 px, which is
     exactly the width the reference carries and the smallest thing in this
     module that still reads. */
  float hwm = sstep(24.5, 26.4, Y) * sstep(29.0, 26.8, Y) * sstep(0.62, 0.20, sky) * wash;
  col = mix(col, uBleach * 1.35, clamp(hwm, 0.0, 1.0) * 0.55);
  col = mix(col, uWet, drowned * 0.94);

  /* Roughness. The 0.24 splash value against a per-pixel geometric normal was
     the source of the orange/cyan specular fringes on every ridge crest: a
     near-smooth BRDF sampling a normal that flips across triangle edges. Rock
     out of water is never smoother than 0.35; only what is actually under the
     surface gets a wet sheen. */
  _islRough = 0.92 - 0.16 * g;
  _islRough = mix(_islRough, 0.97, turfM * 0.55);
  _islRough = mix(_islRough, 0.95, tide * 0.55);
  _islRough = mix(_islRough, 0.55, splash * 0.8);
  /* Specular anti-aliasing. uFacet deliberately drives the shading normal off
     the smooth vertex normal and onto the true triangle normal so the bedding
     facets read hard — but that same discontinuity is what produced the orange
     and cyan fringes along every crest. Roughening in proportion to how far the
     two normals have diverged is the standard fix and it costs one dot. */
  /* The floor was 0.35 and the divergence gain 0.85, and both were too weak:
     the crests still printed a hatch of blown cyan-white slivers, one per
     triangle, wherever a riser turned edge-on to the sun. A dry rock face is
     never anywhere near 0.35 rough — that is polished stone — and every metre
     of it here is fractured, wet-weathered basalt. 0.52 floor, and the
     divergence term is now strong enough to take a genuinely discontinuous
     normal all the way to fully rough, which is the only thing that stops a
     one-triangle normal spike from becoming a one-triangle specular spike. */
  /* AND IT WENT TOO FAR, MEASURED: 1.60 x uFacet 0.72 pushed most of the
     surface to fully rough, which does not merely soften the specular, it
     removes the LIT POPULATION entirely. Approach-frame rock ran p05 0.091 to
     p95 0.209 — the whole mass inside 1.2 stops, every pixel of it inheriting
     the blue sky ambient because no pixel was getting a sun response. That is
     why the rock measured B:R 1.80 against a 1.40 worst case in the plates:
     the plates are blue in shadow and neutral-to-warm on the lit faces, and
     this build had no lit faces to be neutral on. The gain comes down to 0.70
     and the ceiling stops at 0.92 rather than 1.0, so a divergent normal is
     still roughened enough to kill the fringe but never all the way to a
     purely diffuse surface. */
  /* 0.70 -> 0.44. The gain multiplies uFacet, which has just gone 0.40 -> 0.58
     because the fins it was defending against are measurably gone; left at 0.70
     the product would be 0.41 against the old 0.28 and would take the lit
     population out again, which is the failure the block above describes. The
     product is held at roughly what it was. */
  _islRough += (1.0 - clamp(dot(gN, sN), 0.0, 1.0)) * 0.44 * uFacet;
  _islRough = clamp(_islRough, 0.55, 0.92);
  _islRough = mix(_islRough, 0.075, sstep(0.5, 1.0, drowned));

  _islNrm = normalize(mix(pertN, bN, drowned * 0.55 + turfM * 0.30));
  diffuseColor.rgb *= col;
`;

/** basalt() paints linear values into an sRGB-tagged canvas, so the shader gets
 *  a very dark, low-contrast signal. Rather than hard-code magic constants we
 *  measure the texture once and normalise against its own mean / spread. */
function lumStats(canvas) {
  const g = canvas.getContext('2d', { willReadFrequently: true });
  const d = g.getImageData(0, 0, canvas.width, canvas.height).data;
  const s2l = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  let n = 0, sum = 0, sum2 = 0;
  for (let i = 0; i < d.length; i += 4 * 7) {
    const l = 0.30 * s2l(d[i] / 255) + 0.59 * s2l(d[i + 1] / 255) + 0.11 * s2l(d[i + 2] / 255);
    sum += l; sum2 += l * l; n++;
  }
  const mean = sum / n;
  const sd = Math.sqrt(Math.max(sum2 / n - mean * mean, 1e-12));
  return { mean, spread: Math.max(sd * 3.4, 1e-5) };
}

function makeRockMaterial(tex, stats, o = {}) {
  const uni = {
    uRockMap: { value: tex.map },
    uRockNrm: { value: tex.normalMap },
    uTime: { value: 0 },
    uFacet: { value: o.facet !== undefined ? o.facet : 0.34 },
    uBlendPow: { value: 5.0 },
    uSurge: { value: 1.0 },
    uGuano: { value: o.guano !== undefined ? o.guano : 0.5 },
    uTurf: { value: o.turf !== undefined ? o.turf : 1.0 },
    uCapSup: { value: o.capSup !== undefined ? o.capSup : 1.0 },
    uLichenAmt: { value: o.lichen !== undefined ? o.lichen : 1.0 },
    uDetailFade: { value: o.detailFade || 380 },
    uLumMean: { value: stats.mean },
    uLumSpread: { value: stats.spread },
    // halved with uBed.w: the seam is a pair of lines per bed, so doubling the
    // bed count doubled the number of drawn lines on the rock
    uSeam: { value: o.seam !== undefined ? o.seam : 0.18 },
    /* THE ALBEDO BED IS A THIRD OF THE GEOMETRIC ONE, and this is the promise
       the BED comment makes and never kept: "the 11 m strata inside a unit
       survive as albedo". uBed.w was BED, so the shader's stripe was exactly the
       geometry's unit — one stripe per riser — and `strat` swept its whole 0..1
       range across a single riser face. That prints as a soft vertical gradient
       down every terrace front, which is the last of the melted-wax read and it
       comes from the albedo, not the mesh. At BED/3 a riser carries three
       strata and reads as bedded rock; a tread carries a band every 37 m of
       plan, which is the fine flysch striping both plates are covered in. */
    /* BED/3 was too many. Three stripes per riser plus the seam pair either side
       of each one printed as hard tan-and-dark contour bands wrapping the whole
       mass — a layer cake, or a topographic model, which is a different failure
       from soap but just as loud. BED/2 is the 9.5 m true bed the module always
       said it wanted, and the `strat` weight and the seam come down with it so
       the striping modulates the rock instead of drawing on it. */
    uBed: {
      value: new THREE.Vector4(DIP_X, DIP_Z, -(DIP_X * CX + DIP_Z * CZ), BED / 2),
    },
    /* ONE BED. BED is the major resistant UNIT — eight to twelve of them on a
       200 m face, which is the terrace count both plates carry — and uBed.w is
       the 9.5 m stratum inside it. Neither is a bed. In gotspain7 the individual
       beds are 0.5-3 m and you can count them from 800 m; they are the finest
       thing in either plate that still reads, and they are the reason the plates
       look like rock and this looked like satin. 2.46 m, drawn as lines. */
    uSubBed: { value: 2.46 },
    uSubAmt: { value: o.sub !== undefined ? o.sub : 1.0 },
    /* DARK VOLCANIC STONE. Read straight off gotspain7 (cold charcoal blue-grey,
       lit faces around 30-38% screen value, wet slots near black) and
       Dragonstone-season7-low (the same rock a shade warmer and browner where
       it is dry and oxidised). The lit top of the ladder is 0x6f/0x76 — a dark
       stone — not the 0xd3 pale buff the previous round used. The 50-62%
       highlights the plates do carry belong to a handful of small scoured bed
       tops, and the sky term plus the dip-slope lift produce those from here;
       they must not be the base albedo of the whole mass. */
    /* uDark is the SHADOW end of the ladder, and in the approach frame — where
       the sun is behind the island and the sea in front of it is at 70% — it is
       most of what the island is made of. Too low and the whole mass is a hole
       cut in the water; the plates keep readable strata even on the shaded
       side. Lifted just enough to hold structure, with the slots still carried
       by the AO term rather than by the albedo. */
    /* Lifted ~1.4 stops, but only AFTER the orientation-independent `strat` term
       went into the ladder. Lifting the albedo on its own — which is what the
       obvious reading of "the island is too dark" asks for — just makes a paler
       wash with the same 0.134 internal spread; the frame needs the SPREAD, and
       the spread has to come from something that is not sstep(up). */
    /* HUE, MEASURED. The approach frame put the rock at rgb 0.146 / 0.180 /
       0.225 — blue is 1.54x red, which is not charcoal, it is glacier ice, and
       it is why three renders in a row read as an iceberg with a castle on it
       while the luminance numbers said the rock was already dark enough. Two
       causes, both here: the sky is the dominant ambient term and it is blue,
       and uDark — which is most of what the mass is made of in the castle and
       dragonpass frames — was itself a blue-grey (0x3f434b, B above R). Both
       ends of the ladder are now warm-neutral at the same luminance, so the
       cold IBL lands the rock near neutral instead of on top of a blue albedo.
       uLight also comes down a quarter: it is the top of the ladder, not a
       highlight, and at 0xd0 it was a pale buff. */
    /* PRE-COMPENSATED, FROM THE MEASUREMENT, NOT FROM TASTE. The scene's ambient
       is the sky and the sky is cold, so with a neutral-warm albedo the rendered
       rock came back rgb 0.110 / 0.128 / 0.136 — green above red, a mossy stone.
       Solving the ratio backwards: the illuminant multiplies G/R by about 1.36
       and B/G by about 1.55, so an albedo at R/G 1.36 and B/G 0.61 in LINEAR
       lands the rock near neutral with a hair of warmth, which is where both
       plates sit. These hexes look far more tan on a colour picker than they can
       ever look in the frame. */
    /* THE LADDER GETS LONGER AND ITS TOP GOES NEUTRAL.
       uLight 0x9c8a70 is B:R 0.78 in linear and it was the top of the ladder, so
       every bright pixel in the frame inherited a 22% warm cast the plates do not
       have. 0x9e9c97 is neutral at 1.25x the luminance — the hue correction the
       measurement asked for, plus the range the 0.078 spread asked for. uDark
       comes up a touch with it so the mass does not simply gain contrast by
       going darker at the bottom; the slots are the AO's job now. */
    /* MEASURED AGAINST THE PLATE, AND THE EXCESS WAS ALL BLUE. Render rock ran
       0.377 mean saturation against 0.234 for SWNS_THRONES_ISLAND_07a, with B
       above R over the whole mass — which is not basalt, it is glacier ice, and
       it is the single reason three rounds read as snow. 0x9e9c97 was chosen
       neutral to cancel a warm cast; against a cold sky ambient neutral albedo
       lands blue. The ladder now sits warm grey-brown at both ends so the cold
       IBL puts it near the plate instead of past it, and the top comes down: it
       is the top of a ROCK ramp, not a highlight. */
    /* AND THEN MEASURED AGAINST THE PLATE RATHER THAN ARGUED ABOUT.
       Rock-only boxes, castle frame vs SWNS_THRONES_ISLAND_07a:
         render  p25 27.6  p50 32.5  p95 54.2   sat 0.348  G:R 1.35  B:R 1.49
         plate   p25 47-54 p50 53-66 p95 85-153 sat 0.20-0.29  G:R 1.06-1.12  B:R 1.18-1.38
       The INTERNAL ratio is right now (p95/p50 1.67 against the plate's 1.6-2.3),
       so the shape of the ladder is finally correct and the whole thing is simply
       1.6 stops under. The scene's own lighting is under-powered against the sky
       it is lit by — calib prefers sunGain 16 against the 4.0 in params — so the
       albedo has to carry it. Lifted ~1.45x, and warmed by exactly the measured
       error (G x 0.90, B x 0.87) rather than by eye, because a cold ambient on a
       neutral albedo is what put B 49% above R in the first place. */
    uDark: { value: new THREE.Color(o.dark || 0x2b2721) },
    uLight: { value: new THREE.Color(o.light || 0x6d6a5e) },
    uWarm: { value: new THREE.Color(o.warm || 0x5b5346) },
    /* Desaturated toward khaki. At 0x8a8a52 the lichen was a pure yellow-green
       and it sat on exactly the up-facing surfaces the turf mat also covers, so
       the two summed and the whole upper half of the mass measured G above R —
       a green rock, which neither plate has anywhere. */
    /* AND THEN THERE WAS NO GREEN ANYWHERE, which is a third of what makes the
       plates read as a place. 0x7d7a58 and 0x817a55 are desaturated tans; both
       plates carry unmistakable olive mats, roughly 0x6f7440 in shadow to
       0x8d8f4c in sun. Desaturating them to avoid a "green rock" threw out the
       one hue in the reference that is not grey. */
    uLichen: { value: new THREE.Color(0x64694a) },
    /* OLIVE-KHAKI, AND IT HAS TO BE LIGHTER THAN THE ROCK IT SITS ON, or it is
       not a turf mat, it is a stain. 0x5a5c33 is 0.10 linear against a rock
       whose lit ladder now tops out near 0.55 — mixing 75% toward it painted
       dark patches on the shoulder and read as shadow, which is precisely what
       shipped. In both plates the mat is the same value as the lit rock or a
       shade under it, and separates by HUE, not by value. */
    /* AND IT WENT STRAIGHT PAST THE PLATE THE FIRST TIME. At 0x77803f mixed 0.72
       over a mat that covered every sheltered fragment, the island measured
       G:R 1.35 and read as a mossy hill — the opposite failure to the tan, and
       just as far out. In SWNS the mat is maybe a tenth of the rock area, it is
       DARKER than the lit rock it sits on, and it separates by hue at almost the
       same value. */
    /* AND THEN IT WAS MEASURED AGAINST THE PLATE INSTEAD OF ARGUED FROM IT.
       0x5f6636 is rgb(95,102,54) — a bright yellow-green with no support
       anywhere in SWNS_THRONES_ISLAND_07a, where the bench mat samples
       rgb(53,56,66): darker than the cliff beside it, desaturated, and COOL.
       Three rounds of comment above this line argue about whether the mat
       should be lighter or darker than the rock and none of them measured it.
       0x3a4034 is 2.6x down in linear luminance and near-neutral, so the cold
       sky ambient this island is lit by lands it on the plate's hue instead of
       past it, and the mat stops being the brightest large area in the frame. */
    uTurfCol: { value: new THREE.Color(0x3a4034) },
    /* Guano is a narrow band within 25 m of the water and on the stacks, not a
       cap on every shoulder — and at 0xa5a397 it was 160 luminance against a 39
       body, which is what made the crowns read as snow. */
    uGuanoCol: { value: new THREE.Color(0x7d7b72) },
    uBleach: { value: new THREE.Color(0x4e4a40) },
    uWet: { value: new THREE.Color(0x08090a) },
    uMussel: { value: new THREE.Color(0x1c1e20) },
    /* The water-bounce and splash colour. It skirts the entire base of the mass
       and at 0xb8 it was a pale sand — brighter than the dry rock above it,
       which inverts the plates. */
    uSurf: { value: new THREE.Color(0x9a9484) },
    uSurgeQ: { value: new THREE.Vector4(0, 0, 0, 0) },
    uIslC: { value: new THREE.Vector2(CX, CZ) },
  };

  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff, roughness: 0.9, metalness: 0.0, side: THREE.FrontSide, dithering: true,
  });
  mat.userData.uniforms = uni;
  mat.customProgramCacheKey = () => 'vv-island-rock-3';
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uni);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `
        attribute float aOcc;
        varying vec3 vIslW; varying vec3 vIslN; varying float vIslOcc;
        #include <common>`)
      .replace('#include <begin_vertex>', `
        #include <begin_vertex>
        #ifdef USE_INSTANCING
          vIslW = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
          vIslN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal);
        #else
          vIslW = (modelMatrix * vec4(transformed, 1.0)).xyz;
          vIslN = normalize(mat3(modelMatrix) * objectNormal);
        #endif
        vIslOcc = aOcc;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', ROCK_PARS + '\n#include <common>')
      .replace('#include <map_fragment>', `float _islRough; vec3 _islNrm;\n${ROCK_BODY}`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = _islRough;')
      // _islNrm is world-space; the fragment stage only has viewMatrix, not normalMatrix
      .replace('#include <normal_fragment_maps>', 'normal = normalize((viewMatrix * vec4(_islNrm, 0.0)).xyz);')
      /* DIRECT LIGHT DOES NOT GET AMBIENT OCCLUSION. The AO term answers "how
         much of the sky dome can this point see", which is a statement about
         the ambient and nothing else; applying it to the sun as well was the
         third of three multiplies stacked on the same diffuse (the albedo
         already carries 0.34 + 0.66 * occ, and indirectDiffuse is multiplied
         here) and between them they left the rock with no lit population at
         all — measured p05 0.091 to p95 0.209 on the approach frame, the
         entire mass inside 1.2 stops of pure blue ambient. */
      .replace('#include <aomap_fragment>', `
        float _ao = vIslOcc;
        reflectedLight.indirectDiffuse *= _ao;
        reflectedLight.indirectSpecular *= _ao * _ao;`);
  };
  return mat;
}

/** every geometry drawn with the rock material needs the AO attribute */
function fillOcc(geo, v) {
  const n = geo.attributes.position.count;
  const a = new Float32Array(n);
  a.fill(v);
  geo.setAttribute('aOcc', new THREE.BufferAttribute(a, 1));
  return geo;
}

/* ------------------------------------------------------------------ */
/* 8. the rock mesh                                                     */
/* ------------------------------------------------------------------ */
function ringUs(NR) {
  const N = 3200;
  const w = new Float64Array(N + 1), cum = new Float64Array(N + 1);
  for (let i = 0; i <= N; i++) {
    const u = U_MAX * i / N, h = profile(u) * PLAT;
    // density follows the profile slope, with a guaranteed boost in the tide band
    w[i] = 0.30 + Math.min(3.6, profileSlope(u) / 300) + 1.9 * Math.exp(-Math.pow((h - 2.0) / 8.5, 2));
  }
  const du = U_MAX / N;
  /* Cap the density. Uncapped, the tide band collapsed to a 0.25 m radial pitch
     against a 5 m tangential pitch: every metre of blade noise there became a
     20:1 sliver, and the cave sculpt (which displaces in metres) crossed forty
     rings at once and folded the strip into bowties. Pitch is now never finer
     than MIN_DS; it costs ~25 rings off the open slope, 2.2 m -> 2.4 m pitch. */
  /* 1.4 m was set when the cave sculpt could still fold the strip; the hard
     anti-fold guarantee below removes that risk, and the compressed profile
     needs the rings — at 1.4 m the 81 deg sea cliff got FOUR of them for 33 m
     of drop and shipped as four horizontal facet bands. */
  const MIN_DS = 0.9, RTYP = RAD * 0.95, MIN_DU = MIN_DS / RTYP;
  for (let pass = 0; pass < 24; pass++) {
    let tot = 0;
    for (let i = 1; i <= N; i++) tot += (w[i] + w[i - 1]) * 0.5 * du;
    const cap = tot / ((NR - 1) * MIN_DU);
    let hit = false;
    for (let i = 0; i <= N; i++) if (w[i] > cap) { w[i] = cap; hit = true; }
    if (!hit) break;
  }
  for (let i = 1; i <= N; i++) cum[i] = cum[i - 1] + (w[i] + w[i - 1]) * 0.5 * du;
  const total = cum[N];
  const out = new Float64Array(NR);
  let k = 0;
  for (let r = 0; r < NR; r++) {
    const target = total * r / (NR - 1);
    while (k < N - 1 && cum[k + 1] < target) k++;
    const t = (target - cum[k]) / Math.max(cum[k + 1] - cum[k], 1e-12);
    out[r] = U_MAX * (k + t) / N;
  }
  out[0] = 0; out[NR - 1] = U_MAX;
  return out;
}

/* planformR costs eight simplex evaluations and the jittered grid needs it at
   NT x NR distinct angles instead of NT. It is a smooth function of angle alone,
   so one 4096-entry table serves the whole build to well under a millimetre. */
const PLAN_N = 4096;
const PLAN_LUT = (() => {
  const t = new Float64Array(PLAN_N + 1);
  for (let i = 0; i <= PLAN_N; i++) {
    const a = -Math.PI + (i / PLAN_N) * Math.PI * 2;
    t[i] = planformR(Math.cos(a), Math.sin(a));
  }
  return t;
})();
function planLut(a) {
  let f = ((a + Math.PI) / (Math.PI * 2)) * PLAN_N;
  f -= Math.floor(f / PLAN_N) * PLAN_N;
  const i = f | 0;
  return PLAN_LUT[i] + (PLAN_LUT[i + 1] - PLAN_LUT[i]) * (f - i);
}

function buildRock(NT, NR) {
  // the same ring table buildRingPitch measured, not a second solve of it
  const RU = RU_G || ringUs(NR);
  const nv = NT * NR;
  const GX = new Float32Array(nv), GY = new Float32Array(nv), GZ = new Float32Array(nv);
  const cosA = new Float64Array(NT), sinA = new Float64Array(NT), angs = new Float64Array(NT);
  for (let i = 0; i < NT; i++) {
    const a = (i / NT) * Math.PI * 2 - Math.PI;
    angs[i] = a; cosA[i] = Math.cos(a); sinA[i] = Math.sin(a);
  }

  /* --- 0. per-ring angular phase — kills the radial striation ---------- */
  /* NT is fixed for every ring, so the tangential pitch runs 4.7 m at the rim
     and under 0.5 m near the centre. That is not the artifact by itself; the
     artifact is that every vertex then sits on one of NT exact radial lines, so
     the facet normals of the 10:1 elongated inner cells all break the same way
     along those lines and shade as a fan of hairline stripes across the plateau
     at any grazing angle. Offsetting alternate rings by half a cell turns the
     quad lattice into a triangular one — no column of vertices is radial any
     more and the stripes have nothing to line up on. The extra hash term stops
     the alternation itself becoming a two-ring pattern. Half a cell of shear
     keeps the triangles well conditioned; a full cell (which is what a purely
     random phase can reach) starts making slivers. */
  const PHI = new Float64Array(NR), cph = new Float64Array(NR), sph = new Float64Array(NR);
  {
    const TAN0 = (Math.PI * 2) / NT;
    for (let j = 0; j < NR; j++) {
      PHI[j] = ((j & 1) * 0.5 + (hashCell(j, 0, 5) - 0.5) * 0.30) * TAN0;
      cph[j] = Math.cos(PHI[j]); sph[j] = Math.sin(PHI[j]);
    }
  }

  /* --- 1. sample the field ------------------------------------------- */
  const RD = new Float64Array(nv);          // un-sculpted radius of each vertex
  const CJ = new Float32Array(nv), SJ = new Float32Array(nv);
  for (let j = 0; j < NR; j++) {
    const u = RU[j], cp = cph[j], sp = sph[j];
    for (let i = 0; i < NT; i++) {
      const ca = cosA[i] * cp - sinA[i] * sp;
      const sa = sinA[i] * cp + cosA[i] * sp;
      const d = u * planLut(angs[i] + PHI[j]), k = j * NT + i;
      CJ[k] = ca; SJ[k] = sa;
      RD[k] = d;
      GY[k] = heightAt(CX + d * ca, CZ + d * sa);
    }
  }

  /* --- 2. curvature limiter -------------------------------------------- */
  /* The old pass clamped each vertex into the min/max span of its four
     neighbours. On an isolated spike that works; on a FIELD of spikes the
     neighbours are spikes too, so the test passes and the pass is a no-op. That
     is why a de-spiked mesh still shipped a plateau covered in pyramids.
     What is actually needed is a high-pass limiter: subtract a 7x7 box mean and
     bound the residual. A linear ramp has zero residual, so a 60 deg cliff or a
     bedding riser survives untouched; only CURVATURE at the grid scale — which
     is all an aliased crease is — gets clipped. K scales with the local cell
     size, because a 5 m cell out at the rim can legitimately carry a bigger step
     than a 1.4 m cell in the tide band. */
  const dsR = new Float64Array(NR);
  for (let j = 0; j < NR; j++) {
    const a = RU[Math.max(j - 1, 0)], b = RU[Math.min(j + 1, NR - 1)];
    dsR[j] = (b - a) * (j === 0 || j === NR - 1 ? 1 : 0.5) * RAD * 0.95;
  }
  {
    const TAN = (Math.PI * 2) / NT, RAD_K = 3;      // 7x7
    const mean = new Float32Array(nv), tmp = new Float32Array(nv);
    const inv = 1 / (RAD_K * 2 + 1);
    for (let pass = 0; pass < 2; pass++) {
      // separable box blur: tangential (wraps), then radial (clamps)
      for (let j = 0; j < NR; j++) {
        const c = j * NT;
        for (let i = 0; i < NT; i++) {
          let s = 0;
          for (let d = -RAD_K; d <= RAD_K; d++) s += GY[c + ((i + d + NT * 2) % NT)];
          tmp[c + i] = s * inv;
        }
      }
      for (let j = 0; j < NR; j++) for (let i = 0; i < NT; i++) {
        let s = 0;
        for (let d = -RAD_K; d <= RAD_K; d++) {
          const jj = j + d < 0 ? 0 : (j + d > NR - 1 ? NR - 1 : j + d);
          s += tmp[jj * NT + i];
        }
        mean[j * NT + i] = s * inv;
      }
      for (let j = 1; j < NR - 1; j++) for (let i = 0; i < NT; i++) {
        const k = j * NT + i;
        /* K has to clear a full bed PLUS a full joint block. The limiter's only
           remaining job is gross outliers — the crease field it was written for
           is gone from heightAt now — and every time it has been tightened it
           has clipped the residual at the top and bottom kink of a bedding
           riser or lopped an isolated columnar prism, which planes the geology
           straight back off the mesh and returns the smooth-sand look. A single
           block standing proud of its neighbours is a legitimate 7 m residual
           and must survive; a 40 m one-cell spike must not. */
        /* 1.15 -> 0.75. At BED * 1.15 + 3.6 this allowed 25.4 m of residual,
           which is more than a whole joint block plus a whole bedding unit and
           comfortably more than the 20 m blades that were shipping. A single
           joint block standing proud is 16 m and still passes at 17.9 m; a 20 m
           blade does not. This is the amplitude half of the fin fix — the width
           half is the 2.6 in wMax above. */
        const K = Math.max(BED * 0.75 + 3.6, 2.4 * Math.max(dsR[j], RD[k] * TAN));
        const r = GY[k] - mean[k];
        if (r > K) GY[k] = mean[k] + K; else if (r < -K) GY[k] = mean[k] - K;
      }
    }

    /* --- 2b. SECOND-NEIGHBOUR clamp at 5 m ---------------------------- */
    /* The mean clamp above has to keep K at 16 m or it lops the top and bottom
       kink off every bedding riser, and 16 m is precisely the height of the
       one-cell blades that were standing off the terrace crests: the limiter
       passed them BY DESIGN. This pass is the one that can tell the two apart,
       because it keys on COHERENCE rather than on amplitude.
       A plain 3x3 median is the wrong statistic for it and shipped melted wax.
       A riser passes through the window as a LINE, so only two of the nine
       samples sit on it with the vertex; the median lands halfway down the
       riser, an 11 m riser has a 5.6 m residual, and a 6 m clamp shaves it at
       every station — the whole surface came back as rounded drapery, worse
       than the blades it was removing.
       The right reference is the SECOND-HIGHEST neighbour. A point on a line
       has two collinear neighbours at its own height, so the second-highest is
       on the line and the residual is near zero: risers, crest lines and
       outcrop edges survive by construction. An isolated one-cell blade has all
       eight neighbours low, so its second-highest is low and the whole 16 m is
       residual. Same cost, and it discriminates on exactly the property that
       separates geology from aliasing. */
    const SPK_K = 5.0;
    const win = new Float64Array(8);
    const src = GY.slice();
    for (let j = 1; j < NR - 1; j++) for (let i = 0; i < NT; i++) {
      let n = 0;
      for (let dj = -1; dj <= 1; dj++) {
        const jj = j + dj;
        for (let di = -1; di <= 1; di++) {
          if (di === 0 && dj === 0) continue;
          win[n++] = src[jj * NT + ((i + di + NT) % NT)];
        }
      }
      // insertion sort of eight — cheaper than any generic sort at this size
      for (let a = 1; a < 8; a++) {
        const v = win[a];
        let b = a - 1;
        while (b >= 0 && win[b] > v) { win[b + 1] = win[b]; b--; }
        win[b + 1] = v;
      }
      const hi = win[6] + SPK_K, lo = win[1] - SPK_K, k = j * NT + i;
      if (GY[k] > hi) GY[k] = hi; else if (GY[k] < lo) GY[k] = lo;
    }

    /* --- 2c. AXIS-ALIGNED COMB FILTER ---------------------------------- */
    /* The second-neighbour clamp above keys on coherence, which is the right
       statistic for an isolated blade — and it is blind, by construction, to
       the artifact that actually ships: a COMB. A row of one-cell spikes
       alternating along i has two collinear neighbours at its own height (the
       ones along j), so its second-highest neighbour is itself and it passes
       untouched. That is precisely what a hard quantiser produces along a
       terrace lip, because whether a vertex lands on the riser or beside it is
       close to a coin flip from one tangential neighbour to the next.
       A comb is a local extremum along ONE axis with both neighbours on the
       same side. Testing each axis separately catches it and cannot touch
       anything monotone: a joint wall running radially has one neighbour at its
       own height and one below, so it is not an extremum and survives whole. A
       bedding riser is monotone in j for the same reason. K scales with the
       local cell size, because a 4.4 m cell at the rim may legitimately carry a
       bigger tangential step than a 1 m cell near the centre. */
    /* IT HAS TO ITERATE, AND THE REASON IS IN THE FILTER ITSELF. Each pass has
       two branches and the second one RAISES a vertex out of a pit — so the
       radial pass can lift a vertex that was fine tangentially into a tangential
       local maximum, and one sweep of each leaves that behind. Measured on the
       built grid after a single pair: 0.51% of above-water vertices were
       one-cell tangential extrema and the worst stood 16 m proud, which is a
       full bedding unit balanced on a 4 m cell. Those are the picket fence of
       thin fins standing along the terrace lips in the dragonpass crop.
       Three alternating pairs converge (every branch only ever moves a vertex
       TOWARD its neighbours, so the sequence is monotone and bounded) and cost
       six sweeps of a 194k grid, which is nothing against the 800k heightAt
       calls the build already makes. K comes down with it: 0.85 of the cell
       instead of 1.15, because a genuine feature is never one cell wide in only
       one direction. Nothing monotone can be touched — a bedding riser is
       monotone in j and a joint wall is monotone in i, so neither is an extremum
       and neither is a candidate. */
    /* FOUR AXES, NOT TWO — and this is the automatic-fail bug.
       Testing i and j alone leaves one blind spot, and it is the one that ships:
       a saw whose teeth alternate along a DIAGONAL. Such a tooth is monotone
       along i (its i-neighbours are one up, one down) and monotone along j for
       the same reason, so neither axis sees an extremum and the comb filter
       passes it by construction. It is equally invisible to 2b, because the two
       collinear diagonal neighbours sit at the tooth's own height and drive the
       second-highest of eight to ~0 residual. Nothing in the pipeline could see
       it, which is why forty one-cell fins stood along the SE crest.
       The diagonal cell pitch is the hypotenuse of the radial and tangential
       pitches, so K comes off that rather than off either axis alone. */
    /* ONE PASS, NOT THREE — and two more axes inside it.
       Three passes x four axes was TWELVE clamp sweeps at K = 3.0-3.7 m applied
       to a mesh whose whole point is an 11-19 m step, and the bedding runs at
       strike 0.611 rad with the dip perpendicular, so an outcrop trace cuts the
       polar grid obliquely at nearly every angle: along the axis nearest
       parallel to a riser the riser IS a local extremum inside the K allowance
       and gets planed. That is why three rounds of adding relief to heightAt
       arrived at the frame as soap while the fins survived — the filter was
       removing the geology and missing the artifact.
       The width guarantee in wMax (2.6 cells) is now what stops fins being
       generated in the first place, so the filter only has to catch what
       survives that, and one sweep of each axis does it.
       The +/-2 axes are the new part and they are the ONLY test that can see a
       two-cell tooth: a 2-cell blade's immediate i-neighbour is the other half
       of the blade, so every four-axis test reads it as monotone, but its
       SECOND neighbour is off the blade on both sides and the extremum is
       unambiguous. K doubles with the reach. */
    for (let pass = 0; pass < 1; pass++) {
      const TAN2 = (Math.PI * 2) / NT;
      const s2 = GY.slice();
      /* THE 3.0 m FLOOR IS WHAT THE SHORT FINS WERE LIVING IN. Near the crest
         the radius is small, so 0.85 x cell is only 1.3-1.4 m and the constant
         floor dominates: any tooth up to 3 m tall passed every sweep, and at the
         distance the hero cameras stand off, 3 m is 4 px — a visible fin.
         1.8 m is safe to drop to for the reason the filter is built on: it only
         ever touches a LOCAL EXTREMUM along one axis, and no bedding riser,
         joint wall or crest line is a one-cell extremum in the tangential
         direction. The reach-2 and reach-3 sweeps keep the 3.0 m floor, because
         a longer reach legitimately spans more height. */
      for (let j = 1; j < NR - 1; j++) for (let i = 0; i < NT; i++) {
        const k = j * NT + i;
        const K = Math.max(1.8, 0.85 * RD[k] * TAN2);
        const a = s2[j * NT + ((i - 1 + NT) % NT)], b = s2[j * NT + ((i + 1) % NT)];
        const hi = (a > b ? a : b) + K, lo = (a < b ? a : b) - K;
        if (GY[k] > hi) GY[k] = hi; else if (GY[k] < lo) GY[k] = lo;
      }
      const s3 = GY.slice();
      for (let j = 1; j < NR - 1; j++) for (let i = 0; i < NT; i++) {
        const k = j * NT + i;
        const K = Math.max(3.0, 0.85 * dsR[j]);
        const a = s3[k - NT], b = s3[k + NT];
        const hi = (a > b ? a : b) + K, lo = (a < b ? a : b) - K;
        if (GY[k] > hi) GY[k] = hi; else if (GY[k] < lo) GY[k] = lo;
      }
      const s4 = GY.slice();
      for (let j = 1; j < NR - 1; j++) for (let i = 0; i < NT; i++) {
        const k = j * NT + i;
        const tp = RD[k] * TAN2, rp = dsR[j];
        const K = Math.max(3.0, 0.85 * Math.sqrt(tp * tp + rp * rp));
        const a = s4[(j - 1) * NT + ((i - 1 + NT) % NT)];
        const b = s4[(j + 1) * NT + ((i + 1) % NT)];
        const hi = (a > b ? a : b) + K, lo = (a < b ? a : b) - K;
        if (GY[k] > hi) GY[k] = hi; else if (GY[k] < lo) GY[k] = lo;
      }
      const s5 = GY.slice();
      for (let j = 1; j < NR - 1; j++) for (let i = 0; i < NT; i++) {
        const k = j * NT + i;
        const tp = RD[k] * TAN2, rp = dsR[j];
        const K = Math.max(3.0, 0.85 * Math.sqrt(tp * tp + rp * rp));
        const a = s5[(j - 1) * NT + ((i + 1) % NT)];
        const b = s5[(j + 1) * NT + ((i - 1 + NT) % NT)];
        const hi = (a > b ? a : b) + K, lo = (a < b ? a : b) - K;
        if (GY[k] > hi) GY[k] = hi; else if (GY[k] < lo) GY[k] = lo;
      }
      /* --- the TWO-CELL sweeps ---------------------------------------- */
      /* Reach 2 in i, then reach 2 in j. K = 1.7 x cell rather than 0.85,
         because the reference is now two cells away and a genuine slope
         legitimately covers twice the height over that span — anything steeper
         than a 1.7-cell-per-cell gradient sustained across four cells is not a
         fracture face, it is a blade. A bedding riser is still monotone in j
         and a joint wall still monotone in i at reach 2, so neither is an
         extremum and neither is a candidate. */
      const s6 = GY.slice();
      for (let j = 2; j < NR - 2; j++) for (let i = 0; i < NT; i++) {
        const k = j * NT + i;
        const K = Math.max(3.0, 1.7 * RD[k] * TAN2);
        const a = s6[j * NT + ((i - 2 + NT) % NT)], b = s6[j * NT + ((i + 2) % NT)];
        const hi = (a > b ? a : b) + K, lo = (a < b ? a : b) - K;
        if (GY[k] > hi) GY[k] = hi; else if (GY[k] < lo) GY[k] = lo;
      }
      const s7 = GY.slice();
      for (let j = 2; j < NR - 2; j++) for (let i = 0; i < NT; i++) {
        const k = j * NT + i;
        const K = Math.max(3.0, 1.7 * dsR[j]);
        const a = s7[k - NT * 2], b = s7[k + NT * 2];
        const hi = (a > b ? a : b) + K, lo = (a < b ? a : b) - K;
        if (GY[k] > hi) GY[k] = hi; else if (GY[k] < lo) GY[k] = lo;
      }
      /* --- reach 3, tangential only ------------------------------------ */
      /* The reach-2 sweep left a shorter comb still standing on the E terrace
         lip: a THREE-cell tooth is monotone at reach 1 and its reach-2
         neighbours are still on the blade, so it clears both. Tangential only,
         because that is the axis the comb runs across — a radial 3-cell feature
         is a joint wall, which is real and must not be touched. K = 2.4 x cell
         at reach 3 is a very loose bound: it removes only what stands 2.4 cells
         of height proud of BOTH neighbours three cells away, which no dip slope
         or riser can do, so this cannot plane the geology the way twelve
         K = 0.85 sweeps were doing. */
      const s8 = GY.slice();
      for (let j = 1; j < NR - 1; j++) for (let i = 0; i < NT; i++) {
        const k = j * NT + i;
        const K = Math.max(3.0, 2.4 * RD[k] * TAN2);
        const a = s8[j * NT + ((i - 3 + NT * 3) % NT)], b = s8[j * NT + ((i + 3) % NT)];
        const hi = (a > b ? a : b) + K, lo = (a < b ? a : b) - K;
        if (GY[k] > hi) GY[k] = hi; else if (GY[k] < lo) GY[k] = lo;
      }

      /* --- 2d. TANGENTIAL NYQUIST SUPPRESSOR ---------------------------- */
      /* Every filter above is an extremum test with a K generous enough not to
         plane a bedding riser, and generous enough is 1.8-4.7 m at the rim. So
         each of them left the comb standing at ~5 m — which is 8-11 px from the
         approach camera, and with the facet normal driven hard those 5 m print
         as a row of near-white blades. The measured artifact was never a 20 m
         spike the despikers missed; it was a 5 m one they were designed to
         permit.
         The property no amount of amplitude-tuning captures is PHASE. A comb
         alternates: the residual against the tangential midpoint flips sign at
         every step. Nothing in this geology does that — a riser is constant
         along i, a joint wall is a monotone step, a radial ridge holds one sign
         over several cells. So the test is the alternation itself, over three
         consecutive vertices, and only where it holds is the residual clamped —
         to a third of a cell, which is far tighter than any extremum test could
         safely be. It is a NOTCH at the one frequency the grid cannot carry, so
         it cannot touch anything the grid can. */
      /* K = 0.14 of a cell, and TWO passes. The first version allowed 0.30 of a
         cell — 1.41 m at the rim — and killed the white blades but left the
         terrace lip carrying a fan of ribs at the grid pitch: a 1.4 m alternation
         across a 4.7 m cell is still a 17 degree normal flip, and a facet normal
         prints that. At 0.14 it is 8 degrees, which is under the surface's own
         roughness. Two passes because an imperfect alternation (a run of three
         with one flat vertex) only becomes a clean one after the first sweep has
         levelled its neighbours. */
      for (let np = 0; np < 2; np++) {
        const s9 = GY.slice();
        const res = (j, i) => {
          const c = j * NT;
          return s9[c + i] - 0.5 * (s9[c + ((i - 1 + NT) % NT)] + s9[c + ((i + 1) % NT)]);
        };
        for (let j = 1; j < NR - 1; j++) {
          let rPrev = res(j, NT - 1), rHere = res(j, 0);
          for (let i = 0; i < NT; i++) {
            const rNext = res(j, (i + 1) % NT);
            const k = j * NT + i;
            if (rHere * rPrev < 0 && rHere * rNext < 0) {
              const K = Math.max(0.35, 0.14 * RD[k] * TAN2);
              if (rHere > K) GY[k] -= rHere - K;
              else if (rHere < -K) GY[k] -= rHere + K;
            }
            rPrev = rHere; rHere = rNext;
          }
        }
      }

      /* --- 2e. THE PERIOD-FOUR CASE ------------------------------------- */
      /* The reach-1 notch above sees +,-,+,- and nothing else. A quantiser
         sampled at a slightly different phase produces +,+,-,- — two vertices on
         the riser, two beside it — and every reach-1 test reads that as monotone.
         It printed as the surviving fan of pale wedges along the SE lip: wider
         teeth, softer, but the same uniform pitch and the same rake, because the
         generator is the same. The same notch at reach 2 catches it, and it is
         equally blind to anything real: a feature four cells wide in the
         tangential direction alone does not exist in this geology. */
      for (let np = 0; np < 2; np++) {
        const sA = GY.slice();
        const res2 = (j, i) => {
          const c = j * NT;
          return sA[c + i] - 0.5 * (sA[c + ((i - 2 + NT * 2) % NT)] + sA[c + ((i + 2) % NT)]);
        };
        for (let j = 1; j < NR - 1; j++) {
          for (let i = 0; i < NT; i++) {
            const rHere = res2(j, i);
            const rPrev = res2(j, (i - 2 + NT * 2) % NT);
            const rNext = res2(j, (i + 2) % NT);
            if (rHere * rPrev < 0 && rHere * rNext < 0) {
              const k = j * NT + i;
              const K = Math.max(0.70, 0.28 * RD[k] * TAN2);
              if (rHere > K) GY[k] -= rHere - K;
              else if (rHere < -K) GY[k] -= rHere + K;
            }
          }
        }
      }

      /* --- 2f. THE RIM CANNOT CARRY TANGENTIAL DETAIL. STOP PRETENDING. --- */
      /* NT is fixed for every ring, so the tangential pitch runs under 1 m near
         the centre and 4.75 m at the rim. Everything in heightAt is written in
         world metres and knows nothing about that, so out at the rim the field
         is being asked for structure two to five times finer than the grid can
         express — and a phase-selective notch can only remove the frequencies it
         is tuned to. What survived both notches was the same generator at a
         phase neither one matches: a fan of pale wedges along the SE terrace lip,
         uniform pitch, uniform rake.
         The honest answer is a band limit, applied where and only where the grid
         is coarse: a [1,2,1] tangential lerp whose weight ramps from nothing at a
         3.2 m cell to full at 4.8 m. Nothing is lost, because at 1000 m one rim
         cell is 10 px and structure finer than a cell was never going to be
         drawn — it was only ever going to alias. The mid band, where every
         terrace the frame reads actually lives, is untouched. */
      for (let np = 0; np < 2; np++) {
        const sB = GY.slice();
        for (let j = 1; j < NR - 1; j++) {
          const c = j * NT;
          const w = clamp((RD[c] * TAN2 - 3.2) / 1.6, 0, 1) * 0.55;
          if (w <= 0.001) continue;
          for (let i = 0; i < NT; i++) {
            const a = sB[c + ((i - 1 + NT) % NT)], b = sB[c + ((i + 1) % NT)];
            GY[c + i] = sB[c + i] + w * ((a + 2 * sB[c + i] + b) * 0.25 - sB[c + i]);
          }
        }
      }
    }
  }

  /* --- 3. a band-limited height reference for the horizontal sculpt ----- */
  /* The notch and cave profiles are gaussians in height. Fed the raw y they
     inherit its noise, and since a metre of height noise between rings 1.4 m
     apart turns into metres of *radial* displacement, the strip folds. Drive
     them from a smoothed copy instead. */
  const HS = new Float32Array(nv);
  {
    const tmp = new Float32Array(nv);
    for (let j = 0; j < NR; j++) {
      const a = Math.max(j - 2, 0) * NT, b = Math.max(j - 1, 0) * NT;
      const c = j * NT, d = Math.min(j + 1, NR - 1) * NT, e = Math.min(j + 2, NR - 1) * NT;
      for (let i = 0; i < NT; i++) {
        tmp[c + i] = (GY[a + i] + 4 * GY[b + i] + 6 * GY[c + i] + 4 * GY[d + i] + GY[e + i]) * 0.0625;
      }
    }
    for (let j = 0; j < NR; j++) for (let i = 0; i < NT; i++) {
      const c = j * NT;
      HS[c + i] = (tmp[c + ((i - 1 + NT) % NT)] + 2 * tmp[c + i] + tmp[c + ((i + 1) % NT)]) * 0.25;
    }
  }

  /* --- 4. horizontal sculpt: wave-cut notch + sea caves ----------------- */
  /* THE SHARD BUG, AND ITS ACTUAL CAUSE.
     This pass moves x and z inward while y stays at whatever heightAt returned
     for the ORIGINAL position — which is correct, and is the only way to build
     an overhang out of a heightfield. What is not correct is letting that
     displacement change faster between two neighbouring grid vertices than the
     distance between them. When a cave mouth pulled one vertex in by 13 m and
     left its neighbour 1.4 m away untouched, the quad they shared became a
     13 m x 1.4 m sliver lying nearly edge-on to the camera: a long thin
     degenerate triangle whose normal is meaningless and which renders as a
     black shard. Nothing about the SURFACE was wrong; the SAMPLING was.
     So the fix is a Lipschitz clamp on the displacement field against the local
     grid spacing, applied per edge, in both grid directions:

         | IN[a] - IN[b] |  <=  L * | position[a] - position[b] |

     Radially L = 0.60, so a ring can never move more than 60% of its gap toward
     its neighbour and the rings can never cross or collapse. Tangentially
     L = 1.00, so the sculpted wall never leans more than 45 degrees in plan
     against the arc pitch. The clamp only ever LOWERS a value, and only where
     the gradient is illegal, so the deep interior of a cave keeps its full
     depth and only the rim tapers — at exactly the rate this grid can draw.
     This replaces the old fix (smoothing the whole surface), which removed the
     shards by removing the geology. */
  const SD = new Float64Array(nv);
  {
    const IN = new Float64Array(nv);
    for (let j = 0; j < NR; j++) {
      // a smoothstep, not a hard `steep > 0.12` gate: the gate stepped a whole
      // ring several metres inward between one radius and the next
      const steep = smoothstep(0.10, 0.34, profileSlope(RU[j]) / 430);
      if (steep <= 0.002) continue;
      for (let i = 0; i < NT; i++) {
        const k = j * NT + i;
        const h = HS[k];
        if (h <= -22 || h >= 46) continue;
        /* THE NOTCH IS THE HIGHEST-VALUE ITEM IN THE MODULE AND IT WAS 4.2 m TALL.
           A 3.4 m sigma centred on h = 0.4 is a feature ~7 m high whose whole
           lower half is under water, and the surf sprites cover the 20 m above
           the waterline in every hero frame — so the one piece of geometry that
           tells the eye the cliff STANDS IN the sea was drawn entirely inside the
           part of the frame that is white. Scaled to the swell that is actually
           breaking on it: 9.5 m of undercut, and asymmetric, because the sea
           planes the rock back hardest at the mean swell top and leaves a hard
           roof above it. The upper sigma is deliberately the tight one — the roof
           of a notch is a line, the floor of it is a ramp of fallen blocks. */
        const hn = h - 4.5;
        let v = 9.5 * Math.exp(-Math.pow(hn / (hn > 0 ? 6.2 : 10.5), 2)) * steep;
        for (let c = 0; c < CAVES.length; c++) {
          const cv = CAVES[c];
          const da = angDiff(angs[i], cv.a);
          if (Math.abs(da) > cv.w * 3.2) continue;
          v += cv.depth * steep * Math.exp(-(da * da) / (2 * cv.w * cv.w))
            * Math.exp(-Math.pow((h - cv.y) / cv.h, 2));
        }
        IN[k] = v;
      }
    }

    const TAN = (Math.PI * 2) / NT;
    const LIM_R = 0.60, LIM_T = 1.00;
    for (let pass = 0; pass < 5; pass++) {
      // tangential sweeps, wrapping, forward then back
      for (let j = 0; j < NR; j++) {
        const c = j * NT;
        for (let i = 0; i < NT; i++) {
          const a = c + i, b = c + ((i + 1) % NT);
          const lim = LIM_T * (RD[a] + RD[b]) * 0.5 * TAN + 0.02;
          if (IN[b] > IN[a] + lim) IN[b] = IN[a] + lim;
        }
        for (let i = NT - 1; i >= 0; i--) {
          const a = c + i, b = c + ((i + 1) % NT);
          const lim = LIM_T * (RD[a] + RD[b]) * 0.5 * TAN + 0.02;
          if (IN[a] > IN[b] + lim) IN[a] = IN[b] + lim;
        }
      }
      /* radial sweeps, clamped at both ends.
         THE SPACING IS THE 3D EDGE LENGTH, NOT THE PLAN-RADIUS DIFFERENCE, AND
         THIS IS WHY THERE HAS NEVER BEEN A NOTCH. The clamp's own stated
         contract three comments up is |IN[a] - IN[b]| <= L * |pos[a] - pos[b]|.
         RD[b] - RD[a] is only the horizontal component of that, and the rings
         are distributed by ARC LENGTH — which means that on the one part of the
         mesh this pass exists for, the 81 degree sea cliff, consecutive rings
         are 2-3 m apart vertically and about 0.3 m apart in plan. The limit
         evaluated to ~0.19 m per ring there, so the notch was clamped from 4.2 m
         down to under 1 m before it was ever drawn, on every ring of every
         sector, for three rounds. Using the true edge length restores 1.3-1.8 m
         per ring on the cliff and changes nothing on the flat, where the two
         measures agree — the shard guarantee is untouched because it was always
         supposed to be measured this way. */
      for (let i = 0; i < NT; i++) {
        for (let j = 1; j < NR; j++) {
          const a = (j - 1) * NT + i, b = a + NT;
          const lim = LIM_R * Math.max(Math.hypot(RD[b] - RD[a], GY[b] - GY[a]), 0.02);
          if (IN[b] > IN[a] + lim) IN[b] = IN[a] + lim;
        }
        for (let j = NR - 2; j >= 0; j--) {
          const a = j * NT + i, b = a + NT;
          const lim = LIM_R * Math.max(Math.hypot(RD[b] - RD[a], GY[b] - GY[a]), 0.02);
          if (IN[a] > IN[b] + lim) IN[a] = IN[b] + lim;
        }
      }
    }

    for (let j = 0; j < NR; j++) {
      const c = j * NT;
      for (let i = 0; i < NT; i++) {
        const k = c + i;
        SD[k] = RD[k] - (IN[c + ((i - 1 + NT) % NT)] + 2 * IN[k] + IN[c + ((i + 1) % NT)]) * 0.25;
      }
    }
    /* Hard anti-fold guarantee, kept as a belt on top of the braces: the clamp
       above bounds the displacement against PLAN spacing, this one bounds the
       undercut against the VERTICAL drop, which the clamp knows nothing about.
       An undercut may lean inward at most OVER metres for every metre the rock
       drops, and never more than MAXCUT in one ring step. */
    /* AND IT HAS TO BE ITERATED AGAINST THE TANGENTIAL CLAMP, because on its own
       it reopens the hole the Lipschitz clamp just closed. This pass runs per-i
       with no tangential coupling at all: two neighbouring columns whose GY drop
       differs get corrections that differ by up to MAXCUT, and the correction
       accumulates ring over ring, so the sculpted wall can come out of here with
       a 3 m tangential step between adjacent vertices that IN never had. That is
       a long thin sliver quad lying edge-on to the camera — the shard mechanism
       this whole section exists to prevent, arriving after the guard rather than
       before it. Alternating the two to a fixed point costs four sweeps and
       satisfies both constraints at once. */
    const OVER = 0.85, MAXCUT = 3.0;
    for (let it = 0; it < 4; it++) {
      for (let i = 0; i < NT; i++) for (let j = 1; j < NR; j++) {
        const k = j * NT + i, kp = k - NT;
        const drop = GY[kp] - GY[k];
        const lim = SD[kp] + 0.02 - (drop > 0 ? Math.min(OVER * drop, MAXCUT) : 0);
        if (SD[k] < lim) SD[k] = lim;
      }
      for (let j = 0; j < NR; j++) {
        const c = j * NT;
        for (let i = 0; i < NT; i++) {
          const a = c + i, b = c + ((i + 1) % NT);
          const lim = LIM_T * (RD[a] + RD[b]) * 0.5 * TAN + 0.02;
          if (SD[b] > SD[a] + lim) SD[b] = SD[a] + lim;
        }
        for (let i = NT - 1; i >= 0; i--) {
          const a = c + i, b = c + ((i + 1) % NT);
          const lim = LIM_T * (RD[a] + RD[b]) * 0.5 * TAN + 0.02;
          if (SD[a] > SD[b] + lim) SD[a] = SD[b] + lim;
        }
      }
    }
    for (let j = 0; j < NR; j++) for (let i = 0; i < NT; i++) {
      const k = j * NT + i;
      GX[k] = CX + SD[k] * CJ[k];
      GZ[k] = CZ + SD[k] * SJ[k];
    }
  }

  /* --- vertex AO: multi-scale horizon sweep over the grid --------------- */
  const AO = new Float32Array(nv);
  const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]];
  /* Sweep to ~19 cells (45 m), not 31 (75 m). At 75 m the sweep stops measuring
     crevices and starts measuring the island's own dome, so every open flank
     came back 0.7 occluded and the whole mass lost a third of its sky light for
     no reason. AO is for the slots between plates; the macro shape is the
     lighting's job. */
  const STEPS = [1, 2, 4, 9, 19];
  for (let j = 0; j < NR; j++) for (let i = 0; i < NT; i++) {
    const k = j * NT + i;
    const x = GX[k], y = GY[k], z = GZ[k];
    let occ = 0;
    for (let dq = 0; dq < 8; dq++) {
      const di = DIRS[dq][0], dj = DIRS[dq][1];
      let best = 0;
      for (let sq = 0; sq < 5; sq++) {
        const s = STEPS[sq];
        const ii = ((i + di * s) % NT + NT) % NT;
        let jj = j + dj * s;
        if (jj < 0) jj = 0; else if (jj > NR - 1) jj = NR - 1;
        const kk = jj * NT + ii;
        const dx = GX[kk] - x, dy = GY[kk] - y, dz = GZ[kk] - z;
        const dh2 = dx * dx + dz * dz;
        if (dh2 < 0.02) continue;
        const sn = dy / Math.sqrt(dh2 + dy * dy);
        if (sn > best) best = sn;
      }
      occ += best;
    }
    /* Deeper than before. The joint grooves and the bedding risers are now real
       slots in the mesh, and the reference plates put those slots at 10-14%
       screen value against 40-55% tops — that split IS the look, and a 0.36
       floor cannot express it. */
    AO[k] = clamp(Math.pow(1 - occ / 8, 0.95), 0.19, 1.0);
  }

  /* --- pack, plus a skirt and a base cap so the solid is closed -------- */
  const skirtY = -170;
  const totalV = nv + NT + 1;
  const pos = new Float32Array(totalV * 3);
  const occA = new Float32Array(totalV);
  for (let k = 0; k < nv; k++) {
    pos[k * 3] = GX[k]; pos[k * 3 + 1] = GY[k]; pos[k * 3 + 2] = GZ[k];
    occA[k] = AO[k];
  }
  for (let i = 0; i < NT; i++) {
    const k = nv + i, src = (NR - 1) * NT + i;
    pos[k * 3] = GX[src]; pos[k * 3 + 1] = skirtY; pos[k * 3 + 2] = GZ[src];
    occA[k] = 0.2;
  }
  const centreIdx = nv + NT;
  pos[centreIdx * 3] = CX; pos[centreIdx * 3 + 1] = skirtY; pos[centreIdx * 3 + 2] = CZ;
  occA[centreIdx] = 0.2;

  /* WINDING. On this grid `+i` runs anticlockwise in (x, z) and `+j` runs
     outward, so r_hat x theta_hat = -Y: the order (a, d, c) puts the top surface
     face-down. Every triangle in the rock was wound inside out, which culled the
     whole outer skin, left three.js shading the *interior* of the far side, and
     turned every overhang and undercut into a black shard hanging in mid air.
     Ordering is now (a, c, d) / (a, b, c) — outward everywhere. */
  const idx = new Uint32Array((NT * (NR - 1) * 2 + NT * 2 + NT) * 3);
  let t = 0;
  /* DIAGONAL CHOICE. A fixed diagonal cuts across every bedding riser at 45
     degrees, so the two triangles of a quad end up with very different normals
     and the surface shades as a herringbone of thin dark fins — invisible at
     low uFacet, glaring once the facet normal is doing real work. Splitting
     along the shorter diagonal makes the triangulation follow the ridge and
     valley lines instead of cutting them, which is free and removes the fins
     at the source. */
  for (let j = 0; j < NR - 1; j++) for (let i = 0; i < NT; i++) {
    const i2 = (i + 1) % NT;
    const a = j * NT + i, b = j * NT + i2, c = (j + 1) * NT + i2, d = (j + 1) * NT + i;
    if (Math.abs(GY[a] - GY[c]) <= Math.abs(GY[b] - GY[d])) {
      idx[t++] = a; idx[t++] = c; idx[t++] = d;
      idx[t++] = a; idx[t++] = b; idx[t++] = c;
    } else {
      idx[t++] = a; idx[t++] = b; idx[t++] = d;
      idx[t++] = b; idx[t++] = c; idx[t++] = d;
    }
  }
  for (let i = 0; i < NT; i++) {
    const i2 = (i + 1) % NT;
    const a = (NR - 1) * NT + i, b = (NR - 1) * NT + i2, c = nv + i2, d = nv + i;
    idx[t++] = a; idx[t++] = c; idx[t++] = d;
    idx[t++] = a; idx[t++] = b; idx[t++] = c;
  }
  for (let i = 0; i < NT; i++) { idx[t++] = nv + i; idx[t++] = nv + ((i + 1) % NT); idx[t++] = centreIdx; }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aOcc', new THREE.BufferAttribute(occA, 1));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return { geo, GX, GY, GZ, RU, PHI, NT, NR };
}

/* ------------------------------------------------------------------ */
/* 9. sea stacks and skerries                                           */
/* ------------------------------------------------------------------ */
/** `brk` > 0 shears the crown off on a tilted plane — a stack that has lost its
 *  cap, which is what stops a field of them reading as traffic cones. */
function stackGeo(cx, cz, base, top, rad, sides, levels, twist, seed, lean, brk = 0, hero = 0, basalN = 0) {
  const r = rng(seed);
  const prof = [];
  for (let s = 0; s < sides; s++) prof.push(rad * (0.60 + 0.50 * r() + 0.24 * Math.abs(S.noise2(s * 0.9, seed * 0.13))));
  const V = [], IDX = [], OCC = [];
  const leanX = Math.cos(lean.a) * lean.k, leanZ = Math.sin(lean.a) * lean.k;
  const H = top - base;
  const brkA = r.f(-Math.PI, Math.PI);
  /* THE CROWN NOTCH, for the two hero stacks only. A single planar shear leaves
     one flat 40 m plane pointed at the sky — a pale card stuck on the island.
     Collapsing two or three ADJACENT side columns over the top three levels
     takes a wedge out of the crown instead, which is what a stack that has lost
     part of its cap actually looks like, and it keeps the shell closed (a
     deleted column would leave a hole showing background through the silhouette,
     which is a worse artifact than the one it fixes). */
  const notchA = r.f(-Math.PI, Math.PI), notchW = 0.42 + 0.28 * r();
  /* THE STACKS ARE MADE OF THE SAME ROCK AS THE ISLAND, so their strata have to
     line up with it across the water gap. Anything else and they read as objects
     placed near a cliff rather than as the last standing pieces of one. The bed
     index is taken on the SAME uBed plane family heightAt quantises onto, so a
     bed traced across the island continues onto the stack in front of it. */
  const bedPl0 = DIP_X * (cx - CX) + DIP_Z * (cz - CZ);
  for (let l = 0; l <= levels; l++) {
    const f = l / levels;
    let y = base + H * f;
    /* Quantise the profile onto the bedding, not onto a horizontal ruler. A
       smooth taper is a traffic cone; a stack of unequally resistant beds is a
       silhouette with steps in it, which is what every plate shows. */
    const bedI = Math.floor((y + bedPl0) / 9.5);
    const bedR = hashCell(bedI, 3 + (seed | 0), 811);
    const bed = bedI;
    /* A sea stack is an erosion remnant of the cliff it broke off, so it keeps
       the cliff's near-vertical face: 42% of the base radius is still there at
       the crown. pow(1 - f, 0.42) made a smooth traffic cone with no silhouette
       break and no scale read at all. */
    /* The uniform alternating +/-8% ledge printed as a stack of coins — a
       perfectly periodic silhouette is as artificial as no silhouette at all.
       A 1-D fbm down the height gives ledges at irregular spacing, which is what
       differential erosion of unequal beds actually produces. */
    /* AND IT WAS APPLIED TO THE TWO HERO STACKS ONLY, which left the other five
       and all nineteen skerries on the uniform alternating +/-8% — a perfectly
       periodic silhouette, which at sides = 8 / levels = 12 draws a turned
       bollard with a straight-chorded octagonal profile. The left stack in the
       castle frame is a chess piece. The fbm ledge costs three simplex calls a
       level and there is no reason any stack should not have it. */
    const ledge = 1 + 0.15 * S.fbm2(f * 6.1 + seed * 0.017, 2.3, 3)
                    + 0.06 * S.noise2(f * 19.0, seed * 0.05);
    /* 0.06 -> 0.22 of per-bed resistance. At 6% the bedding was invisible in the
       silhouette and every stack came out a smooth tapered post with a rounded
       cap — a concrete bollard, uniformly mid-grey and LIGHTER than the cliff
       behind it, so it read as a flat card pasted on. At 22% a soft bed is a
       genuine waist and the resistant one above it overhangs, which is what puts
       a hard horizontal break every few metres down the silhouette. */
    const taper = (0.42 + 0.58 * Math.pow(1 - f, 0.90)) * ledge * (1 - 0.22 * bedR);
    /* and the level itself LIES ON the bedding plane rather than being level,
       so the break wraps the stack obliquely exactly as it does on the island */
    const bedTilt = 1;
    const tw = twist * f;
    const cut = brk > 0 && !hero ? brk * H * 0.34 * smoothstep(0.62, 1.0, f) : 0;
    const nf = hero ? smoothstep(1 - 3.2 / levels, 1, f) : 0;
    /* THE BASAL NOTCH. Every silhouette in this module tapers monotonically
       from base to crown, and a monotone taper is a traffic cone no matter what
       the surface does — there is no overhang anywhere in the frame for the eye
       to read the form against. The sea undercuts a stack all the way round, so
       unlike the crown wedge this one is axisymmetric: a 30% pinch at a fifth
       of the height, which puts the widest part of the stack ABOVE its waist
       and a genuine overhang into the profile. */
    /* THE UNDERCUT GOES AT THE WATERLINE, NOT AT A FIXED FRACTION OF THE HEIGHT.
       At f = 0.17 of a base that starts 26-34 m under water the pinch was 19-24 m
       below the surface, where the sea cannot see it and neither can the camera.
       Solved from the geometry instead: the notch centres on y = 0 and is 3.4 m
       tall, which is the swell range, so every stack gets the same wave-cut
       undercut the island's own sculpt gives the cliff. That overhang is the only
       thing that stops a lofted post reading as a traffic cone. */
    const fW = clamp((0 - base) / Math.max(H, 1), 0.06, 0.94);
    const bnT = (f - fW) / (3.4 / Math.max(H, 1));
    const bn = basalN ? 0.30 * Math.exp(-bnT * bnT) : 0;
    for (let s = 0; s < sides; s++) {
      const a = (s / sides) * Math.PI * 2 + tw;
      let rr = prof[s] * taper * (1 + 0.16 * S.noise2(s * 1.7 + seed, f * 5.2)) * (1 - bn);
      if (nf > 0) rr *= 1 - 0.82 * nf * smoothstep(notchW, notchW * 0.30, Math.abs(angDiff(a, notchA)));
      const vdx = Math.cos(a) * rr + leanX * f * H;
      const vdz = Math.sin(a) * rr + leanZ * f * H;
      V.push(cx + vdx,
        y - bedTilt * (DIP_X * vdx + DIP_Z * vdz)
          - cut * (0.5 + 0.5 * Math.cos(a - brkA))
          - nf * H * 0.14 * smoothstep(notchW, notchW * 0.30, Math.abs(angDiff(a, notchA))),
        cz + vdz);
      OCC.push(clamp(0.40 + 0.60 * f, 0.2, 1));
    }
  }
  V.push(cx + leanX * H, top + rad * (brk > 0 && !hero ? -0.30 : r.f(0.10, 0.45)) - (hero ? 0 : brk * H * 0.17), cz + leanZ * H);
  OCC.push(1.0);
  const crown = V.length / 3 - 1;
  for (let l = 0; l < levels; l++) for (let s = 0; s < sides; s++) {
    const s2 = (s + 1) % sides;
    const a = l * sides + s, b = l * sides + s2, c = (l + 1) * sides + s2, d = (l + 1) * sides + s;
    IDX.push(a, d, c, a, c, b);
  }
  for (let s = 0; s < sides; s++) IDX.push(levels * sides + s, crown, levels * sides + ((s + 1) % sides));
  const botC = V.length / 3;
  V.push(cx, base, cz); OCC.push(0.2);
  for (let s = 0; s < sides; s++) IDX.push(s, (s + 1) % sides, botC);

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(V, 3));
  g.setAttribute('aOcc', new THREE.Float32BufferAttribute(OCC, 1));
  g.setIndex(IDX);
  g.computeVertexNormals();
  return g;
}

/* every hero camera sits on the a = 0.97 .. 1.58 arc, so the first two stacks
   are pinned into it and given broken crowns — those are the two the approach
   shot puts beside the fleet, and they carry the scale read for the whole base */
const STACK_A = [1.34, 1.72, -0.42, 2.60, -1.55, 0.44, -2.70];

function buildStacks(R) {
  const geos = [];
  for (let i = 0; i < N_STACK; i++) {
    const a = STACK_A[i] + R.f(-0.07, 0.07), ca = Math.cos(a), sa = Math.sin(a);
    /* INSIDE THE FOOTPRINT. tools/inspect measured dragonstone-stacks at
       919.7 x 93.3 x 876.9 — wider than the rock's own 845.6 and over the 860
       ctx.layout.island specifies, entirely because the multiplier ran to 1.19 of
       a plan radius the mesh itself stops at 0.99 of. A stack is a piece of the
       cliff the sea has cut off; it stands ON the drowned apron, not 80 m out in
       open water with no seabed under it. */
    const d = planformR(ca, sa) * R.f(0.93, 1.03);
    /* The two hero stacks are ~45 px wide in the approach frame and an 8-gon at
       that size is a visibly straight-chorded polygon. 14 sides / 18 levels for
       those two only: about 900 extra triangles against a 3,584 tri budget, and
       it is the only place in the module where extra silhouette resolution is
       actually seen. */
    /* 14 x 18 is about 530 triangles, and 163 triangles a stack across seven of
       them is why they read as smooth posts. The two hero stacks stand beside
       the fleet in the approach frame and carry the scale read for the entire
       base of the island; 20 x 30 is ~1,250 each, which is what buys enough
       levels for the bedding steps to actually be drawn rather than skipped
       between samples. The other five stay cheap. */
    const hero = i < 2 ? 1 : 0;
    /* 8 -> 11 sides on the non-hero five. An octagon at 25-40 px is a visibly
       straight-chorded polygon and it is half of why they read as turned
       bollards; 11 costs ~120 triangles each and is odd, so no two chords are
       parallel across the silhouette. Stacks 2 and 4 get the basal notch. */
    /* SEVEN STACKS, SEVEN SILHOUETTES. They were tapered dominoes: one profile
       rotated, a rounded top, a straight side. Three things fix that and all of
       them are per-stack. The lean now runs 5-12 degrees off vertical instead of
       1-7, which is what breaks the vertical-post read at silhouette scale. The
       basal notch is on ALL of them (it is a wave-cut undercut, and every one of
       them stands in the same sea). And the crown shear is no longer reserved
       for the non-hero five — a stack that has lost its cap is the most legible
       shape in the set and the two the approach frame puts beside the fleet had
       neither that nor anything else. */
    const leanK = 0.09 + 0.12 * R();          // tan(5 deg) .. tan(12 deg)
    geos.push(stackGeo(CX + d * ca, CZ + d * sa, -34, R.f(21, 56), R.f(8.5, 18),
      hero ? 20 : 11, hero ? 30 : 12,
      R.f(-0.35, 0.35), 1000 + i * 37, { a: R.f(-Math.PI, Math.PI), k: leanK },
      // a full 1.0 shear presents a single 40 m flat plane to the camera, which
      // catches the sky and reads as a pale card stuck on the island
      R() < 0.55 ? R.f(0.25, 0.55) : 0, hero, 1));
  }
  for (let i = 0; i < 19; i++) {
    const a = R.f(-Math.PI, Math.PI), ca = Math.cos(a), sa = Math.sin(a);
    // 1.48 put skerries 220 m clear of the shore, standing in open water with
    // no seabed under them and no visual tie to the island at all
    const d = planformR(ca, sa) * R.f(0.90, 1.06);
    const top = R() < 0.42 ? R.f(0.35, 2.2) : R.f(2.4, 9.5);
    geos.push(stackGeo(CX + d * ca, CZ + d * sa, -26, top, R.f(4.5, 13), 9, 7,
      R.f(-0.35, 0.35), 4000 + i * 53, { a: R.f(-Math.PI, Math.PI), k: R.f(0.04, 0.16) },
      R() < 0.4 ? R.f(0.4, 0.9) : 0, 0, 1));
  }
  const merged = BGU.mergeGeometries(geos, false);
  for (const g of geos) g.dispose();
  merged.computeBoundingSphere();
  return merged;
}

/* ------------------------------------------------------------------ */
/* 10. vegetation                                                       */
/* ------------------------------------------------------------------ */
function tuftTexture(size, cols, seed, bendK) {
  const c = makeCanvas(size);
  const g = c.getContext('2d');
  g.clearRect(0, 0, size, size);
  const r = rng(seed);
  const N = 30;
  for (let i = 0; i < N; i++) {
    const x0 = size * (0.05 + 0.90 * (i / N) + r.f(-0.03, 0.03));
    const h = size * r.f(0.50, 0.99);
    const w = size * r.f(0.009, 0.024);
    const bend = size * r.f(-bendK, bendK);
    const col = cols[(r() * cols.length) | 0];
    const grad = g.createLinearGradient(x0, size, x0 + bend, size - h);
    grad.addColorStop(0, col.root); grad.addColorStop(0.55, col.mid); grad.addColorStop(1, col.tip);
    g.fillStyle = grad;
    g.beginPath();
    g.moveTo(x0 - w, size);
    g.quadraticCurveTo(x0 - w * 0.5 + bend * 0.45, size - h * 0.55, x0 + bend, size - h);
    g.quadraticCurveTo(x0 + w * 0.5 + bend * 0.45, size - h * 0.55, x0 + w, size);
    g.closePath();
    g.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

function clumpGeo(nQuads, w, h, seg, seed) {
  const r = rng(seed);
  const gs = [];
  for (let i = 0; i < nQuads; i++) {
    const g = new THREE.PlaneGeometry(w * r.f(0.8, 1.15), h * r.f(0.75, 1.2), 1, seg);
    const p = g.attributes.position, hh = g.parameters.height;
    for (let v = 0; v < p.count; v++) {
      const py = p.getY(v), t = (py + hh * 0.5) / hh;
      p.setX(v, p.getX(v) * (1 - 0.34 * t));
      p.setY(v, py + hh * 0.5);
      p.setZ(v, p.getZ(v) + t * t * hh * 0.30);
    }
    g.computeVertexNormals();
    const m = new THREE.Matrix4().makeRotationY(r.f(0, Math.PI * 2));
    m.setPosition(r.f(-0.22, 0.22), 0, r.f(-0.22, 0.22));
    g.applyMatrix4(m);
    gs.push(g);
  }
  const out = BGU.mergeGeometries(gs, false);
  for (const g of gs) g.dispose();
  return out;
}

function tuftMaterial(tex, rough, uni) {
  const m = new THREE.MeshStandardMaterial({
    map: tex, alphaTest: 0.44, side: THREE.DoubleSide, roughness: rough, metalness: 0, color: 0xffffff,
  });
  m.customProgramCacheKey = () => 'vv-island-tuft-1';
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uni);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', 'uniform float uTime; uniform vec2 uWind; uniform float uGust;\n#include <common>')
      .replace('#include <begin_vertex>', `
        #include <begin_vertex>
        #ifdef USE_INSTANCING
          vec2 _ip = vec2(instanceMatrix[3][0], instanceMatrix[3][2]);
        #else
          vec2 _ip = vec2(0.0);
        #endif
        float _ph = _ip.x * 0.117 + _ip.y * 0.091;
        float _b = clamp(uv.y, 0.0, 1.0); _b *= _b;
        float _s = sin(uTime * 1.85 + _ph) * 0.55 + sin(uTime * 3.35 + _ph * 1.7) * 0.26
                 + sin(uTime * 0.72 + _ph * 0.4) * 0.36;
        transformed.xz += uWind * (_s * uGust * _b);
        transformed.y -= abs(_s) * uGust * _b * 0.24;`);
    // Blades are thin and translucent. With a purely opaque BRDF every tuft
    // facing away from the low sun goes to near-black, and a hillside covered
    // in them reads as holes punched in the rock rather than turf. Lift them
    // with a cheap transmission term weighted toward the tips, where the blade
    // is thinnest — uTurfLift is in the scene's ~21-unit radiance scale.
    // Beyond ~250 m a 0.6 m tuft is under a pixel: it cannot draw a blade, it can
    // only add pale noise on top of the rock and fight the rock shader's own turf
    // term for the same pixels. Fade the alpha out and let alphaTest kill them,
    // so the far turf is carried entirely by the mat in the rock shader.
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', 'uniform float uTurfLift;\n#include <common>')
      .replace('#include <alphatest_fragment>', `
        diffuseColor.a *= smoothstep(268.0, 196.0, length(vViewPosition));
        #include <alphatest_fragment>`)
      .replace('#include <tonemapping_fragment>', `
        gl_FragColor.rgb += diffuseColor.rgb * uTurfLift * (0.35 + 0.65 * vMapUv.y);
        #include <tonemapping_fragment>`);
  };
  return m;
}

function boulderGeo(detail, seed) {
  const g = new THREE.IcosahedronGeometry(1, detail);
  g.deleteAttribute('uv');
  const p = g.attributes.position;
  const r = rng(seed), off = r.f(0, 60);
  for (let v = 0; v < p.count; v++) {
    let x = p.getX(v), y = p.getY(v), z = p.getZ(v);
    const k = 1 + S.fbm3(x * 1.6 + off, y * 1.6, z * 1.6, 3) * 0.32
                + S.fbm3(x * 4.4 + off, y * 4.4, z * 4.4, 2) * 0.14;
    x *= k; y *= k * 0.74; z *= k;
    p.setXYZ(v, x, Math.round(y / 0.26) * 0.26, z);   // knock flats on: fractured basalt
  }
  g.computeVertexNormals();
  return fillOcc(g, 0.82);
}

function deadTree(seed) {
  const r = rng(seed);
  const parts = [];
  const lean = r.f(0.30, 0.62), leanA = r.f(-Math.PI, Math.PI);
  const lx = Math.cos(leanA), lz = Math.sin(leanA);

  const limb = (x0, y0, z0, dx, dy, dz, len, r0, r1, segs, depth) => {
    const pts = [];
    let cx = x0, cy = y0, cz = z0, vx = dx, vy = dy, vz = dz;
    for (let i = 0; i <= segs; i++) {
      pts.push(new THREE.Vector3(cx, cy, cz));
      const s = len / segs;
      cx += vx * s; cy += vy * s; cz += vz * s;
      vx += lx * lean * 0.10 + r.f(-0.07, 0.07);
      vz += lz * lean * 0.10 + r.f(-0.07, 0.07);
      vy -= lean * 0.055;
      const m = 1 / Math.max(Math.hypot(vx, vy, vz), 1e-4);
      vx *= m; vy *= m; vz *= m;
    }
    const tube = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), segs, r0, depth > 0 ? 6 : 4, false);
    const p = tube.attributes.position, uv = tube.attributes.uv;
    for (let v = 0; v < p.count; v++) {
      const c = pts[Math.min(segs, Math.round(uv.getX(v) * segs))];
      const k = lerp(1, r1 / r0, uv.getX(v));
      p.setXYZ(v, c.x + (p.getX(v) - c.x) * k, c.y + (p.getY(v) - c.y) * k, c.z + (p.getZ(v) - c.z) * k);
    }
    tube.deleteAttribute('uv');
    tube.computeVertexNormals();
    parts.push(tube);
    if (depth > 0) {
      for (let b = 0; b < (depth === 2 ? 3 : 2); b++) {
        const f = r.f(0.42, 0.92);
        const c = pts[Math.min(segs, Math.round(f * segs))];
        const ba = r.f(-Math.PI, Math.PI);
        const bx = Math.cos(ba) * 0.72 + lx * 0.35, bz = Math.sin(ba) * 0.72 + lz * 0.35;
        const m = 1 / Math.hypot(bx, 0.62, bz);
        limb(c.x, c.y, c.z, bx * m, 0.62 * m, bz * m, len * r.f(0.30, 0.52),
          r0 * lerp(1, r1 / r0, f) * 0.62, r1 * 0.35, Math.max(2, segs - 2), depth - 1);
      }
    }
  };
  limb(0, 0, 0, lx * 0.16, 0.986, lz * 0.16, r.f(4.6, 8.4), r.f(0.20, 0.34), 0.045, 7, 2);
  const g = BGU.mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  return g;
}

/* ------------------------------------------------------------------ */
/* BUILD                                                                */
/* ------------------------------------------------------------------ */
export async function build(ctx) {
  const T0 = performance.now();
  const group = new THREE.Group();
  const R = rng(0x0d2a57);

  const qname = (ctx.params && ctx.params.quality) || 'high';
  const DENS = ({ low: 0.30, med: 0.58, high: 1.0, ultra: 1.35 })[qname] || 1.0;
  /* NT buys TANGENTIAL pitch, and tangential pitch is what decides whether the
     columnar prisms are drawn or aliased. At 480 the shoreline gets a vertex
     every 5.2 m against a 9.6 m column: under two per prism, which can only
     ever be speckle. 576 puts it at 4.4 m and the flutes resolve. The rings
     freed by U_MAX 1.10 -> 1.02 pay most of it back. */
  const NT = qname === 'low' ? 336 : qname === 'med' ? 448 : 576;
  const NR = qname === 'low' ? 200 : qname === 'med' ? 264 : 336;
  // heightAt clamps the bedding riser against this; it MUST be set before
  // buildSDF or buildRock evaluate the field, or the two disagree
  GRID_NT = NT;
  // both LUTs the riser-width clamp reads. They must exist before ANY full
  // heightAt call — buildSDF makes 83k of them — or the SDF and the mesh
  // disagree about where the land is.
  buildRingPitch(NR);
  buildGradField();

  buildSDF();

  /* --- textures + the one material family ------------------------------ */
  /* Darkening this base does NOTHING to the albedo — islNorm at line 1353
     normalises basalt()'s luminance to 0..1 before it is used, so the texture
     only supplies pattern and the VALUE comes entirely from the uDark/uLight/
     uWarm ramp below. Tried 0x191a1d here first and the frame did not move. */
  const rockTex = basalt({ size: 1024, base: 0x2a2b2e, key: 'islandBasalt' });
  const stats = lumStats(rockTex.map.image);

  /* uFacet mixes the smooth vertex normal toward the true triangle normal. It
     has to go UP, not down: computeVertexNormals averages across a bedding
     riser that is only two or three cells wide, so with a smooth normal the
     plates and the risers shade into each other and the whole mass reads as one
     tone no matter what the albedo does. The chroma fringing it used to cause
     is handled properly now, by the normal-divergence roughening in ROCK_BODY
     and the 0.35 roughness floor, rather than by throwing the facets away. */
  /* 0.72 was too much once the mesh started carrying real steps: the geometric
     normal flips across every triangle edge, and on a polar grid whose cells
     are 3:1 elongated that prints as a herringbone of bright slivers. The mesh
     no longer needs the facet term to look hard. */
  /* 0.62 -> 0.44. The mesh now carries genuinely linear strata with hard risers,
     so it does not need the facet term to look hard, and every point of uFacet
     is paid for in per-triangle normal discontinuity — which is what the blown
     slivers along the crests were made of. */
  /* 0.44 -> 0.58, because the mesh now has something to show. computeVertexNormals
     averages across a riser that is only one or two cells wide, so a smooth
     normal turns every hard terrace edge back into a rolled shoulder in the
     shading no matter how sharp it is in the geometry — which is the shading
     half of the same soap failure. The divergence roughening below keeps the
     specular slivers off. */
  /* 0.58 -> 0.72. Measured: 81% of the above-water area is steeper than 45 deg
     and 56% steeper than 70. The mesh is not soft, and averaging its true facet
     normal 42% of the way back toward a smoothed one is throwing away geometry
     that was expensive to build. The divergence roughening in ROCK_BODY (1.60,
     with a 0.60 floor) is what keeps the specular slivers off. */
  /* 0.72 -> 0.42, AND THE COMMENT THREE BLOCKS UP ALREADY SAID SO. A one-cell
     residual fin is 2-5 m of geometry; at uFacet 0.72 the facet normal turns
     each one into a near-white specular blade against rock at a fifth of that
     value, which is why the frame measured p95 160 against a median 39. The
     hardness the term was bought for comes back from the sub-bed lamination and
     the cavity darkening instead, both of which are per-pixel, neither of which
     can manufacture a highlight out of a sampling error. */
  /* Turf goes to full and it goes GREEN. Both reference plates cap every
     horizontal shoulder in an olive mat with a torn edge and run tongues of it
     down into the gullies; this build had no green anywhere and gave the caps to
     a bleach-white that reads as snow. Guano off the island entirely — on a
     Norse volcanic plug the top surfaces are turf, and the birds are on the
     stacks and the tide zone. */
  /* 0.40 -> 0.58, AND THE ARTIFACT THAT BOUGHT 0.40 IS GONE. uFacet went
     0.72 -> 0.42 -> 0.40 to stop one-cell residual fins turning into near-white
     specular blades. The critic's round-3 sweep — connected-component bright
     outlier scan over the island in all three frames — found no blade anywhere:
     every hit resolved to a tan crest cap. So the mesh is now paying for a
     defect it no longer has, and it is paying in exactly the currency it is
     short of: computeVertexNormals averages across a joint wall that is one or
     two cells wide, so at 0.40 sixty percent of every hard fracture face is
     shaded as a rolled shoulder. That is the shading half of the poured-wax
     read, and it is why the coarse (8 px) high-pass RMS measures 44% of the
     plate's while the mesh underneath genuinely carries the form. The
     divergence roughening in ROCK_BODY comes down to compensate, because it
     scales with uFacet and at 0.70 x 0.58 it would take the lit population out
     again. */
  const rockMat = makeRockMaterial(rockTex, stats, { facet: 0.58, guano: 0.0, turf: 1.0, lichen: 0.62 });
  /* guano 1.45 -> 0.70. Between the guano and the smooth rounded crowns the
     stacks measured LIGHTER than the cliff behind them, which inverts the depth
     cue and is most of why they read as cards pasted on rather than as rock
     standing in front of rock. Seabirds do whiten a stack crown; they do not
     whiten the whole post. */
  /* A STACK MUST NEVER BE LIGHTER THAN THE CLIFF BEHIND IT — that inverts the
     depth cue and is most of why seven of them read as cards pasted on the
     island. Their own ladder now sits a stop under the rock's. */
  /* AND THE TOP OF THEIR LADDER WAS A SAND TAN. 0x9b8f79 is B:R 0.79 at 0.29
     linear, so every stack crown — which is up-facing, on the skyline, and
     collecting the whole sky dome — came out as a warm dust smear. That is the
     "windblown dust" read, and the stacks stand right at the waterline where the
     plate is at its darkest and wettest. Cooler and a third down. */
  const stackMat = makeRockMaterial(rockTex, stats, {
    facet: 0.58, guano: 0.55, turf: 0.10, lichen: 0.45, seam: 0.20,
    dark: 0x4b4438, light: 0x7f7b6e, warm: 0x6f6553,
  });
  const rubbleMat = makeRockMaterial(rockTex, stats, { facet: 0.48, guano: 0.0, turf: 0.25, lichen: 0.9, detailFade: 140, seam: 0 });
  /* THE TRACK IS PALER THAN THE ROCK, NOT DARKER. 0x201e1a / 0x565043 is a
     ladder entirely BELOW the rock's, and it measured near 0.02 luminance in the
     castle frame — flatter and darker than any shadowed slot anywhere else in
     the shot, with hard vector edges and a constant width. That is a painted
     stripe, not a road. In SWNS and in gotspain7 the track is the BRIGHTEST
     linear thing on the hillside: crushed rock, dust-dry, walked and carted for
     centuries, with a cut bank above it and a low retaining wall below. Inverted,
     and given a sub-bed amplitude of zero so a graded surface does not come out
     combed like the cliff beside it. */
  /* AND THEN IT CAME OUT BLUE. "Paler than the rock" is right and it stays, but
     the deck is the only large DEAD-FLAT up-facing surface on the island, and in
     two of the three hero frames the sun is behind the mass — so the one thing
     the deck collects is the sky dome, which is cold. Measured on the plateau
     crop: a pale blue-grey ribbon winding across dark rock, reading as a
     meltwater stream rather than a track. The rock ladder already carries a
     pre-compensation for exactly this (R/G 1.36, B/G 0.61 in linear, solved
     backwards from the illuminant); the road never got one, so at B:R 0.65 it
     was the LEAST warm albedo on the island sitting on the surface that receives
     the most blue. Warmed to B:R 0.45 linear and brought down a third — dry
     crushed rock is the brightest linear thing on the hillside, not the
     brightest thing in the frame. */
  const roadMat = makeRockMaterial(rockTex, stats, {
    facet: 0.22, guano: 0, turf: 0, lichen: 0.30, seam: 0, sub: 0, capSup: 0,
    dark: 0x413729, light: 0x958166, warm: 0x8a7350,
  });
  const wallMat = makeRockMaterial(rockTex, stats, {
    facet: 0.18, guano: 0, turf: 0, lichen: 0.7, seam: 0, capSup: 0, dark: 0x171614, light: 0x4c473e, warm: 0x453d31,
  });
  /* The switchback parapet. Same family, a stop and a half under the running
     surface: laid stone weathers to the hill, crushed rock does not. */
  const kerbMat = makeRockMaterial(rockTex, stats, {
    facet: 0.24, guano: 0, turf: 0.15, lichen: 0.8, seam: 0.10, sub: 0.5, capSup: 0,
    dark: 0x312c25, light: 0x6e6a5e, warm: 0x625a4b,
  });
  /* FrontSide, with the winding solved per quad where the ribbon is built. A
     DoubleSide sheet that does stand clear of the ground reads as an opaque
     black card; a FrontSide one reads as a hole, which is at least honest and
     is what makes the remaining cases findable. */
  /* polygonOffset was -3/-3, which is a depth trick and cannot fix a GEOMETRIC
     disagreement: at castle-crop x960-1010 y780-830 the ribbon stood clear of
     the rock as a flap with its culled underside showing. The fix is the skirt
     added on both edges of the deck below, which closes the sheet into a bench
     with no visible underside at all; the offset only has to beat z-fighting on
     the stretches where the deck genuinely lies on the carve. */
  roadMat.polygonOffset = true; roadMat.polygonOffsetFactor = -2; roadMat.polygonOffsetUnits = -2;

  /* --- the rock -------------------------------------------------------- */
  const built = buildRock(NT, NR);
  const rock = new THREE.Mesh(built.geo, rockMat);
  rock.castShadow = true; rock.receiveShadow = true;
  rock.name = 'dragonstone-rock';
  group.add(rock);

  /* --- stacks and skerries --------------------------------------------- */
  const stacks = new THREE.Mesh(buildStacks(R), stackMat);
  stacks.castShadow = true; stacks.receiveShadow = true;
  stacks.name = 'dragonstone-stacks';
  group.add(stacks);

  /* ------------------------------------------------------------------ */
  /* scatter — sampled off the built grid, so nothing floats or sinks     */
  /* ------------------------------------------------------------------ */
  const { GX, GY, GZ, RU, PHI } = built;

  /* THE DRAWN SURFACE, NOT THE ANALYTIC ONE.
     heightAt is a continuous field; the mesh is a piecewise-linear sample of it
     on a 2.4-4.4 m grid, and wherever the field is locally concave the drawn
     triangle sits SEVERAL METRES above the analytic value. Anything that has to
     lie on the rock — the road ribbon, the wall foot, the landing — has to ask
     the same surface the camera sees, not the field it was sampled from. The
     round-1 road asked heightAt and papered over the disagreement with +0.55 m
     of fudge, which does not begin to cover it: that mismatch IS why the ribbon
     punched out through the hillside as a knife-edged wedge. This bilerps the
     built GY grid through the polar index (u, a) -> (j, i), including the
     per-ring phase offset. */
  function gridY(x, z) {
    const px = x - CX, pz = z - CZ;
    const d = Math.hypot(px, pz);
    const inv = d > 1e-4 ? 1 / d : 0;
    const u = d / planformR(px * inv, pz * inv);
    const a = Math.atan2(pz, px);
    let lo = 0, hi = NR - 1;
    if (u >= RU[NR - 1]) lo = NR - 2;
    else { while (hi - lo > 1) { const m = (lo + hi) >> 1; if (RU[m] <= u) lo = m; else hi = m; } }
    hi = lo + 1;
    const tr = clamp((u - RU[lo]) / Math.max(RU[hi] - RU[lo], 1e-9), 0, 1);
    const ring = (j) => {
      let f = ((a - PHI[j] + Math.PI) / (Math.PI * 2)) * NT;
      f -= Math.floor(f / NT) * NT;
      const i0 = f | 0, i1 = (i0 + 1) % NT, ti = f - i0;
      const k0 = j * NT + i0, k1 = j * NT + i1;
      return GY[k0] + (GY[k1] - GY[k0]) * ti;
    };
    const ya = ring(lo);
    return ya + (ring(hi) - ya) * tr;
  }
  const ringCum = new Float64Array(NR);
  {
    let acc = 0;
    const w = new Float64Array(NR);
    for (let j = 1; j < NR; j++) w[j] = Math.max(0, (RU[j] + RU[j - 1]) * 0.5 * (RU[j] - RU[j - 1])) * RAD * RAD;
    let tot = 0; for (let j = 0; j < NR; j++) tot += w[j];
    for (let j = 0; j < NR; j++) { acc += w[j]; ringCum[j] = acc / tot; }
  }

  const _p = new THREE.Vector3(), _n = new THREE.Vector3();
  function sampleSurface(rr) {
    const t = rr();
    let lo = 1, hi = NR - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (ringCum[mid] < t) lo = mid + 1; else hi = mid; }
    const j = lo, i = (rr() * NT) | 0;
    const k = j * NT + i, k2 = j * NT + ((i + 1) % NT), k3 = (j - 1) * NT + i;
    const f = rr(), g2 = rr() * (1 - f);
    _p.set(
      GX[k] + (GX[k2] - GX[k]) * f + (GX[k3] - GX[k]) * g2,
      GY[k] + (GY[k2] - GY[k]) * f + (GY[k3] - GY[k]) * g2,
      GZ[k] + (GZ[k2] - GZ[k]) * f + (GZ[k3] - GZ[k]) * g2,
    );
    const ax = GX[k2] - GX[k], ay = GY[k2] - GY[k], az = GZ[k2] - GZ[k];
    const bx = GX[k3] - GX[k], by = GY[k3] - GY[k], bz = GZ[k3] - GZ[k];
    _n.set(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx).normalize();
    if (_n.y < 0) _n.negate();
  }

  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), QL = new THREE.Quaternion();
  const E = new THREE.Euler(), V = new THREE.Vector3(), AX = new THREE.Vector3();
  const windDir = (PARAMS.windDir || new THREE.Vector2(0.82, -0.57)).clone().normalize();
  const windLean = Math.atan2(windDir.y, windDir.x);
  const scatterUni = {
    uTime: { value: 0 },
    uWind: { value: new THREE.Vector2(windDir.x, windDir.y) },
    uGust: { value: 0.20 },
    // 1.15 made the tufts the brightest thing in the frame — pale stringy lint
    // sitting on the wind-scoured crests, the opposite of both the plates and
    // this module's own stated intent. Down again now the rock underneath is
    // three and a half stops darker: the same lift reads twice as loud.
    /* 0.26 -> 0.11. This is an ADDITIVE lift in the scene's ~21-unit radiance
       scale, applied after the tuft albedo just came down 55%, so left alone it
       would have become most of the tuft's whole value and the cream sheet would
       have survived the colour fix. */
    uTurfLift: { value: 0.11 },
  };

  /* --- grass and heather ----------------------------------------------- */
  /* THE TUFTS WERE THE SHADER MAT'S CORRECTION UNDONE IN A SECOND MATERIAL.
     Tips at rgb(146,138,78) and rgb(164,142,84) are a bright warm straw — three
     stops over the rock they stand on and warmer than anything in either plate —
     and with uTurfLift added on top the near cameras came back with a cream
     fibrous sheet on every flat block top, feather-edged, the brightest thing in
     the frame. That is the same "poured wax cap" defect the rock shader has now
     had corrected twice, arriving from the one surface the rock shader does not
     draw. SWNS's bench mat is rgb(53,56,66): darker than its cliff and cool.
     Everything comes down to roughly 45% and the yellow comes out of it, so the
     tufts and uTurfCol are finally the same plant. */
  const grassTex = tuftTexture(256, [
    { root: 'rgba(23,26,19,1)', mid: 'rgba(45,50,31,1)', tip: 'rgba(72,74,50,0.92)' },
    { root: 'rgba(20,24,18,1)', mid: 'rgba(38,45,29,1)', tip: 'rgba(60,66,45,0.88)' },
    { root: 'rgba(25,25,19,1)', mid: 'rgba(50,47,32,1)', tip: 'rgba(78,72,52,0.85)' },
  ], 91, 0.30);
  const heathTex = tuftTexture(256, [
    { root: 'rgba(19,18,18,1)', mid: 'rgba(39,32,32,1)', tip: 'rgba(62,49,56,0.90)' },
    { root: 'rgba(18,19,17,1)', mid: 'rgba(34,34,26,1)', tip: 'rgba(55,50,42,0.88)' },
  ], 137, 0.22);

  // Clump footprints are METRES. The previous 2.6 x 2.0 far-clump, instanced up
  // to 1.9x, produced 4.9 m wide "grass" — bushes the size of a cottage, which
  // backlit against pale rock read as black shards scattered over the island.
  // Real wind-flattened turf on a sea cliff is ankle-to-knee high, so the tufts
  // go down to well under a metre and the counts go up to keep the coverage.
  // Counts follow the 250 m cull: only the plateau shoulder and the road margin
  // are ever inside it, so 23,700 tufts were paying for 20,000 sub-pixel ones.
  /* CULLED TO THE CAMERA'S REAL REACH. 5,200 + 2,400 + 1,800 tufts are 82,800
     triangles and the tuft alpha is killed by smoothstep(268, 196, viewDepth) —
     while every hero camera stands 600-900 m off. Not one blade was visible in
     any of the three hero frames: 4.4% of the whole 1.88 M scene budget drawing
     literally nothing. The far ring is deleted outright (it existed only to
     cover ground no camera reaches), and the near ring is cut to what the 250 m
     radius around the keep can actually hold. Anything past the fade is the rock
     shader's turf mat, which is where it always belonged. */
  const N_NEAR = Math.round(1500 * DENS), N_FAR = 0, N_HEATH = Math.round(600 * DENS);
  const grassNear = new THREE.InstancedMesh(clumpGeo(3, 0.60, 0.52, 2, 71), tuftMaterial(grassTex, 0.92, scatterUni), Math.max(N_NEAR, 1));
  /* Math.max(N_FAR, 1), like its two siblings. Hard-coding the capacity to 1
     while the scatter loop below is still willing to write N_FAR entries is an
     out-of-bounds setMatrixAt armed and waiting for whoever raises N_FAR. */
  const grassFar = new THREE.InstancedMesh(clumpGeo(2, 0.95, 0.76, 1, 73), tuftMaterial(grassTex, 0.94, scatterUni), Math.max(N_FAR, 1));
  const heather = new THREE.InstancedMesh(clumpGeo(3, 0.48, 0.32, 1, 79), tuftMaterial(heathTex, 0.95, scatterUni), Math.max(N_HEATH, 1));
  for (const m of [grassNear, grassFar, heather]) { m.castShadow = false; m.receiveShadow = true; }

  const gr = rng(0x51a7);
  let nNear = 0, nFar = 0, nHeath = 0;
  const NEAR_R2 = 250 * 250;
  for (let tries = 0; tries < 260000 && (nNear < N_NEAR || nFar < N_FAR || nHeath < N_HEATH); tries++) {
    sampleSurface(gr);
    if (_p.y < 42 || _p.y > PLAT + 46 || _n.y < 0.70) continue;
    if (roadQuery(_p.x, _p.z).d < 5.0) continue;
    // patchy: turf survives in the lee, not on the wind-scoured crests
    if (fbm(_p.x * 0.017, _p.z * 0.017, 3) * 0.5 + 0.5 < 0.36 + 0.22 * gr()) continue;

    E.set(gr.f(-0.10, 0.10), gr.f(0, Math.PI * 2), 0);
    Q.setFromEuler(E);
    AX.set(-Math.sin(windLean), 0, Math.cos(windLean));
    Q.premultiply(QL.setFromAxisAngle(AX, gr.f(0.20, 0.44)));   // permanent downwind lean

    const heathy = fbm(_p.x * 0.009 + 40, _p.z * 0.009 - 12, 3) > 0.16;
    const d2 = (_p.x - KX) * (_p.x - KX) + (_p.z - KZ) * (_p.z - KZ);
    if (heathy && nHeath < N_HEATH) {
      M.compose(_p, Q, V.setScalar(gr.f(0.72, 1.20)));
      heather.setMatrixAt(nHeath++, M);
    } else if (d2 < NEAR_R2 && nNear < N_NEAR) {
      M.compose(_p, Q, V.set(gr.f(0.80, 1.18), gr.f(0.75, 1.30), gr.f(0.80, 1.18)));
      grassNear.setMatrixAt(nNear++, M);
    } else if (nFar < N_FAR) {
      M.compose(_p, Q, V.set(gr.f(0.90, 1.35), gr.f(0.85, 1.35), gr.f(0.90, 1.35)));
      grassFar.setMatrixAt(nFar++, M);
    }
  }
  grassNear.count = nNear; grassFar.count = nFar; heather.count = nHeath;
  for (const m of [grassNear, grassFar, heather]) { m.instanceMatrix.needsUpdate = true; m.computeBoundingSphere(); }
  /* A 0-instance InstancedMesh still ships as a draw call and a bounding-sphere
     test every frame while drawing nothing. */
  for (const m of [grassNear, grassFar, heather]) if (m.count > 0) group.add(m);

  /* --- boulders and scree at the cliff feet ---------------------------- */
  // 1.1-4.2 m boulders and 0.3-1.15 m scree printed as sub-pixel dark speckle at
  // 400-800 m and did nothing but dirty the value. Fewer, bigger, readable.
  /* 380 + 470 rubble instances are 39,800 triangles of 1-4 m rock at 700 m —
     under 3 px each, so they contributed sub-pixel speckle and nothing else.
     The boulders stay, thinned, because the talus fans at the cleft mouths do
     want a few readable blocks; the scree is gone, because a 0.6-2.1 m stone at
     this distance cannot be anything but noise. */
  /* THE SCREE IS BACK, AND CONFINED. Deleting it was wrong and the comment at
     the apron in heightAt says why: the broken apron is the only thing that
     makes the 80 degree face read as 60 m rather than 20, because it puts a
     band of readable rubble at its foot for the eye to scale against. Both
     plates carry it and both plates read their height because of it.
     The previous version failed because it was scattered over the WHOLE island,
     where a 1 m stone at 700 m is sub-pixel speckle that only dirties the value.
     Confined to the apron band (u 0.874..0.972, the same window the heightAt
     apron lift uses) and to y < 18, the same instances become a dense LINE at
     the cliff foot — and at 700 m a 2 m stone is 2-3 px, which is exactly the
     size that reads as a rubble band rather than as noise. */
  const N_BOULD = Math.round(150 * DENS), N_SCREE = Math.round(760 * DENS);
  const boulders = new THREE.InstancedMesh(boulderGeo(1, 11), rubbleMat, Math.max(N_BOULD, 1));
  const scree = new THREE.InstancedMesh(boulderGeo(0, 17), rubbleMat, Math.max(N_SCREE, 1));
  for (const m of [boulders, scree]) { m.castShadow = true; m.receiveShadow = true; }

  const br = rng(0x77c3);
  let nB = 0, nS = 0;
  for (let tries = 0; tries < 400000 && (nB < N_BOULD || nS < N_SCREE); tries++) {
    sampleSurface(br);
    if (_p.y < 1.6 || _p.y > 62) continue;
    /* sampleSurface negates a downward normal, so an overhang passes the slope
       test and drops its boulder into thin air underneath — which is what put
       9 m blocks hanging clear of the cliff in the hero shot. Agreeing with the
       analytic field is the cheap proof that this point is really the top
       surface and not the underside of a notch. */
    if (Math.abs(_p.y - heightAt(_p.x, _p.z)) > 3.5) continue;
    if (roadQuery(_p.x, _p.z).d < 4.0) continue;
    const pdx = _p.x - CX, pdz = _p.z - CZ;
    const pd = Math.hypot(pdx, pdz);
    const pu = pd > 1e-4 ? pd / planformR(pdx / pd, pdz / pd) : 0;
    E.set(br.f(0, Math.PI * 2), br.f(0, Math.PI * 2), br.f(0, Math.PI * 2));
    Q.setFromEuler(E);
    /* Boulders come to REST. The old weighting favoured steep ground, which
       plastered blocks onto vertical cliff faces where they read as chips glued
       to a wall. They belong on the ledges and talus aprons under the cliffs. */
    const wantB = smoothstep(0.58, 0.88, _n.y) * smoothstep(52, 3, _p.y);
    if (nB < N_BOULD && br() < wantB * 0.95 && br() < 0.42) {
      const s = br.f(2.4, 6.5);
      V.set(s * br.f(0.75, 1.3), s * br.f(0.5, 0.95), s * br.f(0.75, 1.3));
      _p.y -= V.y * 0.30;                    // bedded in, not balanced on top
      M.compose(_p, Q, V);
      boulders.setMatrixAt(nB++, M);
      continue;
    }
    /* TALUS AT THE FOOT OF EVERY FACE, not only at the waterline. Both plates
       carry a cone of angular blocks 8-25 m across under every cliff, and it is
       the second scale cue in the frame after the towers: it says the face above
       it is tall enough to shed. The shore band alone left the whole interior of
       the mass with no rubble anywhere.
       "At the foot of a face" is cheap to test and does not need a new field:
       stand on ground the scree can rest on, then look 9 m out in four
       directions — if any of them is 11 m higher, there is a cliff above and its
       wreckage lands here. Four heightAt calls, only for candidates that have
       already passed every other gate. */
    if (nS < N_SCREE && _n.y > 0.50 && _p.y > 16.0 && _p.y < 96.0 && br() < 0.5) {
      let up9 = -1e9;
      for (let q = 0; q < 4; q++) {
        const qa = q * 1.5708;
        const hv = heightAt(_p.x + Math.cos(qa) * 9.0, _p.z + Math.sin(qa) * 9.0);
        if (hv > up9) up9 = hv;
      }
      if (up9 - _p.y > 11.0) {
        const s = br.f(0.75, 2.60);
        V.set(s * br.f(0.8, 1.4), s * br.f(0.45, 0.9), s * br.f(0.8, 1.4));
        _p.y -= V.y * 0.34;
        M.compose(_p, Q, V);
        scree.setMatrixAt(nS++, M);
        continue;
      }
    }
    /* Scree lies at the angle of repose, ~34 degrees, so the slope gate is far
       looser than the boulders' — but the BAND gate is hard, and it is the band
       gate that turns speckle into a scale cue. */
    if (nS < N_SCREE && pu > 0.874 && pu < 0.972 && _p.y < 18.0 && _n.y > 0.42) {
      const s = br.f(0.60, 2.10);
      V.set(s * br.f(0.8, 1.4), s * br.f(0.45, 0.9), s * br.f(0.8, 1.4));
      _p.y -= V.y * 0.34;
      M.compose(_p, Q, V);
      scree.setMatrixAt(nS++, M);
    }
  }
  boulders.count = nB; scree.count = nS;
  for (const m of [boulders, scree]) { m.instanceMatrix.needsUpdate = true; m.computeBoundingSphere(); }
  for (const m of [boulders, scree]) if (m.count > 0) group.add(m);

  /* --- dead wind-bent trees -------------------------------------------- */
  {
    const tr = rng(0x2b19);
    const parts = [];
    for (let tries = 0; tries < 60000 && parts.length < 11; tries++) {
      sampleSurface(tr);
      if (_p.y < 54 || _p.y > PLAT + 30 || _n.y < 0.80) continue;
      if (roadQuery(_p.x, _p.z).d < 9) continue;
      if (Math.hypot(_p.x - KX, _p.z - KZ) < PAD_R + 16) continue;
      const g = deadTree(300 + parts.length * 13);
      g.scale(tr.f(0.8, 1.5), tr.f(0.85, 1.35), tr.f(0.8, 1.5));
      g.rotateY(tr.f(0, Math.PI * 2));
      g.translate(_p.x, _p.y - 0.35, _p.z);
      parts.push(g);
    }
    if (parts.length) {
      const tg = BGU.mergeGeometries(parts, false);
      for (const p of parts) p.dispose();
      const trees = new THREE.Mesh(tg, new THREE.MeshStandardMaterial({ color: 0x3a342b, roughness: 0.95, metalness: 0 }));
      trees.castShadow = true; trees.receiveShadow = true;
      group.add(trees);
    }
  }

  /* ------------------------------------------------------------------ */
  /* the switchback: gravel ribbon + retaining walls                      */
  /* ------------------------------------------------------------------ */
  {
    const pts = ROAD.pts;
    const rv = [], ri = [], wallV = [], wallI = [];
    const OUT = [];                       // outward unit vector at each station

    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      // the bench the carve actually cut, station by station — a constant 2.6 m
      // for 700 m was half of why the ribbon read as a drawn stripe
      const HW = p.hw;
      const q = pts[Math.min(i + 1, pts.length - 1)], o = pts[Math.max(i - 1, 0)];
      let tx = q.x - o.x, tz = q.z - o.z;
      const tl = Math.max(Math.hypot(tx, tz), 1e-5); tx /= tl; tz /= tl;
      const sgn = ((p.x - CX) * -tz + (p.z - CZ) * tx) > 0 ? 1 : -1;
      const ox = -tz * sgn, oz = tx * sgn;   // always points downhill / seaward
      OUT.push(ox, oz);

      const ix = p.x - ox * HW, iz = p.z - oz * HW;
      const ex = p.x + ox * HW, ez = p.z + oz * HW;
      /* A CUT BENCH IS FLAT ACROSS AND CLOSED AT ITS EDGES.
         Sampling gridY separately at each edge let the deck inherit the rock's
         own cross-slope, so on any station where the carve had not fully taken
         one edge stood proud and the sheet showed its culled underside as a
         black flap. polygonOffset -3/-3 was masking that rather than fixing it —
         a depth bias cannot seat a polygon that is genuinely 2 m in the air.
         One height for the whole cross-section (which is what grading a road
         means) plus a skirt on the inboard edge driven under the ground closes
         the sheet into a solid bench: there is no underside left to see. */
      /* CROSSFALL. One height for the whole 5.2 m section is a drawing-board
         road, and on ground the module's own measurement says is steeper than 45
         degrees over 81% of its area it reads as a dead-flat sage plane with a
         hard straight lower edge. A built hill road is graded to shed water
         outboard: 5% across the section is 0.26 m from kerb to bank, which is
         under a pixel from the hero cameras but is the whole difference at the
         castle camera between a bench cut into a hill and a card lying on one. */
      const deckY = gridY(p.x, p.z) + 0.24;
      const inY = deckY + HW * 0.05, exY = deckY - HW * 0.05;
      const kx = ix - ox * 0.9, kz = iz - oz * 0.9;
      /* AND THE OUTBOARD EDGE IS CLOSED TOO. Three vertices give the deck a
         buried skirt on the INBOARD side and a bare open edge on the outboard
         one — which is the edge every hero camera looks at, and it is the edge
         the critic measured sky under at approach frac 0.33-0.40 x 0.65-0.72 and
         a black culled underside at 0.05-0.14 x 0.90-0.99. A sheet with one open
         edge is a sheet. A fourth vertex driven under the ground outboard turns
         it into a solid prism with a fill face: there is no underside left to
         cull and no gap left to see sky through, at any station, whatever the
         rock under it does. Driven from the LOWEST of three probes stepping out
         from the edge, so on a shoulder that falls away it reaches, and on flat
         ground it is a shallow kerb rather than a curtain. */
      const fx = ex + ox * 0.55, fz = ez + oz * 0.55;
      let fill = Math.min(gridY(fx, fz), gridY(ex + ox * 2.4, ez + oz * 2.4), gridY(ex + ox * 5.0, ez + oz * 5.0));
      fill = Math.min(fill - 1.1, exY - 0.65);
      rv.push(
        kx, Math.min(gridY(kx, kz), inY) - 1.7, kz,
        ix, inY, iz,
        ex, exY, ez,
        fx, fill, fz,
      );

      /* A PARAPET WITH A BURIED SKIRT. Two vertices per station and a foot at
         roadY - 1.3 is a guess about the ground, and on fractured terraced rock
         the guess is wrong wherever the wall passes over a joint slot or the
         outboard side of a riser — which is where it stood 15-20 m clear of the
         hillside with its bottom edge hanging in open air. A third vertex fixes
         it by not guessing: the skirt is driven to below the LOWEST of four
         probes 3 m around the station, minus another 3 m, so there is no local
         concavity it can fail to reach. It is buried at every station by
         construction rather than by luck. */
      /* A 1.2 M KERB, not a 0.6 m lip. The outboard parapet is the one thing
         that tells the eye the track is BUILT rather than painted on, and at
         0.62 m it was under a pixel from every hero camera. At 1.2 m it casts a
         line of its own shadow along the whole switchback. */
      /* A COURSE OF LAID BLOCKS, NOT A HAIRLINE. Two vertices give the parapet a
         single top EDGE, and an edge has no width — from every hero camera it
         printed as a 2-4 px near-white line at luminance 200+ running dead
         straight for hundreds of pixels against rock at 45, which was the first
         thing the eye found in the whole frame. The fix is thickness: a coping
         0.44 m wide with a real inboard face, so the top is a lit STRIP with a
         shadow under its outboard edge, and the wall draws itself the way a
         built wall does. The value comes down with it (kerbMat), because a dry
         stone parapet is the same rock as the hill it stands on. */
      const wx = p.x + ox * (HW + 0.30), wz = p.z + oz * (HW + 0.30);
      const roadY = exY;
      const top = roadY + 1.18 + 0.17 * Math.sin(p.s * 0.55) + 0.10 * Math.sin(p.s * 1.9)
                + 0.07 * Math.sin(p.s * 4.7);
      const face = roadY - 0.55;
      /* THE PROBES HAVE TO WALK OUTBOARD, not sit in a 3 m box around the wall.
         Four corners at +/-3 m all land ON the bench the carve just flattened,
         so on any station where the hillside falls away seaward the "lowest
         probe" was the deck itself and the wall's bottom edge finished 10-20 m
         clear of the rock in open air — a pale quad with two dead-straight edges
         standing out of the hillside, which is what item 1 measured at 0.72
         against rock at 0.12. Stepping 2 / 6 / 12 m down the outboard direction
         samples the ground the wall is actually retaining. */
      let skirt = 1e9;
      for (const t of [2.0, 6.0, 12.0]) {
        const gv = gridY(wx + ox * t, wz + oz * t);
        if (gv < skirt) skirt = gv;
      }
      skirt = Math.min(skirt - 2.5, face - 0.4);
      wallV.push(
        wx - ox * 0.44, top - 0.09, wz - oz * 0.44,   // inboard coping edge
        wx, top, wz,                                   // outboard coping edge
        wx + ox * 0.40, face, wz + oz * 0.40,
        wx + ox * 0.55, skirt, wz + oz * 0.55,
      );
    }

    /* WINDING, SOLVED PER QUAD, so DoubleSide can go.
       The road switchbacks, so the tangent reverses at every hairpin while the
       outward direction does not — which means a fixed index order is
       front-facing on the way out and back-facing on the way back. That is why
       both materials were DoubleSide, and DoubleSide is exactly what turned a
       sheet that does clear the ground into a solid black card instead of a
       hole you can see through and diagnose. Testing the triangle normal
       against a known reference direction costs one cross product per quad and
       is correct at hairpins, on the flat, and everywhere else. */
    const quad = (V, IX, a0, a1, b1, b0, rx, ry, rz) => {
      const ax = V[a0 * 3], ay = V[a0 * 3 + 1], az = V[a0 * 3 + 2];
      const e1x = V[a1 * 3] - ax, e1y = V[a1 * 3 + 1] - ay, e1z = V[a1 * 3 + 2] - az;
      const e2x = V[b0 * 3] - ax, e2y = V[b0 * 3 + 1] - ay, e2z = V[b0 * 3 + 2] - az;
      const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
      if (nx * rx + ny * ry + nz * rz > 0) IX.push(a0, a1, b0, a1, b1, b0);
      else IX.push(a0, b0, a1, a1, b0, b1);
    };

    for (let i = 0; i < pts.length - 1; i++) {
      const ox = OUT[i * 2], oz = OUT[i * 2 + 1];
      const a = i * 4, b = (i + 1) * 4;
      // the inboard skirt faces uphill; the deck faces up; the fill face seaward
      quad(rv, ri, a, a + 1, b + 1, b, -ox, 0, -oz);
      quad(rv, ri, a + 1, a + 2, b + 2, b + 1, 0, 1, 0);
      quad(rv, ri, a + 2, a + 3, b + 3, b + 2, ox, 0, oz);
      // parapet: coping top faces up, then two downhill faces
      const w = i * 4, w2 = (i + 1) * 4;
      quad(wallV, wallI, w, w + 1, w2 + 1, w2, 0, 1, 0);
      quad(wallV, wallI, w + 1, w + 2, w2 + 2, w2 + 1, ox, 0, oz);
      quad(wallV, wallI, w + 2, w + 3, w2 + 3, w2 + 2, ox, 0, oz);
    }

    const mk = (v, ix) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
      g.setIndex(ix); g.computeVertexNormals(); g.computeBoundingSphere();
      return fillOcc(g, 0.94);
    };
    const road = new THREE.Mesh(mk(rv, ri), roadMat);
    road.receiveShadow = true;
    /* NOT the road material. It was shared so the wall would not read as a
       separate strip, and the cost of that was a parapet as bright as the
       crushed-rock running surface — 200+ luminance on a 2-4 px line, the single
       loudest object on the island. A dry stone wall is the hill it is built out
       of; the road is walked, carted and dust-dry, and only the road should be
       pale. The shadow the coping now casts is what separates the two, which is
       how it works on a real hillside. */
    const wall = new THREE.Mesh(mk(wallV, wallI), kerbMat);
    wall.castShadow = true; wall.receiveShadow = true;
    group.add(road, wall);

    /* WAYMARKERS — a ruler laid up the whole flank.
       The landing gives the eye a 4 m object at the waterline and a stair
       climbing the first 25 m; above that there is nothing on 400 m of rock at a
       size anyone can name, so the mass measures 120-150 m against the 31 m
       ships instead of 430. A line of standing markers every ~34 m along the
       switchback is the cheapest ruler there is: 1.9 m of dressed stone is
       exactly a man, the spacing is regular so the eye reads the perspective
       gradient as distance, and they run from the shore to the plateau rim, so
       whatever the frame crops it still has three or four of them in it. This is
       also what the SWNS plate does — the reason its cliff reads its true height
       is the row of posts along the path, not the rock. */
    {
      const wr = rng(0x5c31);
      const mv = [], mi = [];
      const post = (px, pz, h, w, lean) => {
        const base = gridY(px, pz);
        const b0 = mv.length / 3;
        const c = Math.cos(lean.a) * lean.t, s = Math.sin(lean.a) * lean.t;
        // a tapered four-sided post, bottom driven under the rock so it cannot
        // stand off a joint slot the way every earlier prop on this island did
        for (let lv = 0; lv < 2; lv++) {
          const t = lv, yy = base - 0.8 + (h + 0.8) * t, k = 1 - 0.34 * t;
          const ox2 = c * h * t, oz2 = s * h * t;
          for (let q = 0; q < 4; q++) {
            const ang = q * Math.PI * 0.5 + lean.r;
            mv.push(px + ox2 + Math.cos(ang) * w * k, yy, pz + oz2 + Math.sin(ang) * w * k);
          }
        }
        for (let q = 0; q < 4; q++) {
          const a0 = b0 + q, a1 = b0 + ((q + 1) & 3);
          mi.push(a0, a1, a1 + 4, a0, a1 + 4, a0 + 4);
        }
        mi.push(b0 + 4, b0 + 5, b0 + 6, b0 + 4, b0 + 6, b0 + 7);
      };
      const step = 34.0;
      const total = pts[pts.length - 1].s;
      for (let d = 26.0; d < total - 12.0; d += step) {
        // nearest station by arc length
        let bi = 0;
        for (let i = 1; i < pts.length; i++) if (Math.abs(pts[i].s - d) < Math.abs(pts[bi].s - d)) bi = i;
        const p = pts[bi], ox = OUT[bi * 2], oz = OUT[bi * 2 + 1];
        const off = p.hw + 0.95 + wr.f(-0.25, 0.25);
        /* 0.17-0.24 m WAS SUB-PIXEL AND IT SHOWED. At the approach camera's
           ~1.2 px/m a 0.2 m post is a quarter of a pixel wide: the critic found
           the two that survive as "thin vertical objects reading as twigs and
           doing nothing for scale". A ruler the frame cannot resolve is not a
           ruler. Standing stones instead — 0.55-0.85 m of dressed rock, which is
           still an object of known size (a menhir, a mooring pillar; SWNS has
           two of exactly these at its bottom centre) and is three to four times
           the width, so it survives the downsample as a mark rather than a
           speckle. Taller with it, because a 2 m post beside a 3 m stone reads
           as neither. */
        post(p.x + ox * off, p.z + oz * off, wr.f(2.5, 3.2), wr.f(0.55, 0.85),
          { a: wr.f(-Math.PI, Math.PI), t: wr.f(0.0, 0.09), r: wr.f(0, 1.57) });
      }
      /* and three cairns on the plateau rim, at 2.6 m — the same ruler carried to
         the top of the mass, where the castle is the only other object and it is
         too big to measure anything by. */
      for (let k = 0; k < 3; k++) {
        const a = 1.02 + k * 0.27, ca = Math.cos(a), sa = Math.sin(a);
        let dd = planformR(ca, sa) * 0.30;
        for (let s2 = 0; s2 < 40; s2++) {
          const gv = gridY(CX + dd * ca, CZ + dd * sa);
          if (gv > PLAT * 0.72) break;
          dd -= 3.0;
        }
        post(CX + dd * ca, CZ + dd * sa, wr.f(2.3, 2.9), wr.f(0.55, 0.78),
          { a: wr.f(-Math.PI, Math.PI), t: wr.f(0.0, 0.05), r: wr.f(0, 1.57) });
      }
      const mg = new THREE.BufferGeometry();
      mg.setAttribute('position', new THREE.Float32BufferAttribute(mv, 3));
      mg.setIndex(mi); mg.computeVertexNormals(); mg.computeBoundingSphere();
      const marks = new THREE.Mesh(fillOcc(mg, 0.92), kerbMat);
      marks.castShadow = true; marks.receiveShadow = true;
      group.add(marks);
    }
  }

  /* ------------------------------------------------------------------ */
  /* the landing — the only 1-4 m object on the island                    */
  /* ------------------------------------------------------------------ */
  /* SCALE. Nothing else on the rock is at a size a human eye can measure, so
     the cliff reads as 40 m rather than 200. SWNS island 07a has exactly this
     at bottom centre — two mooring pillars and a stub of jetty at the foot of
     the stair — and it is the single reason that frame's cliff reads its true
     height. Everything here is deliberately at 1-4 m. */
  {
    /* PUT IT WHERE THE CAMERA IS. Hung off ROAD.pts[0] it sat at a = 1.085, off
       the edge of every hero frame, so the island's only human-scale object was
       invisible in all three shots and nothing in the rock let the eye measure
       200 m. Every hero camera sits on the a = 0.9 .. 1.6 arc; a = 1.24 is the
       middle of it. The shore radius is found by marching the DRAWN surface
       outward, not guessed from the profile. */
    const LA = 1.24, lca = Math.cos(LA), lsa = Math.sin(LA);
    let ld = planformR(lca, lsa) * 1.00;
    for (let s = 0; s < 260 && ld > RAD * 0.4; s++) {
      if (gridY(CX + ld * lca, CZ + ld * lsa) > 3.2) break;
      ld -= 1.1;
    }
    const foot = { x: CX + ld * lca, z: CZ + ld * lsa };
    const rx = lca, rz = lsa;                      // seaward
    const sx = -rz, sz = rx;                       // along shore
    /* rotateY(t) sends local +z to (sin t, cos t), so the yaw that puts a box's
       DEPTH axis out to sea is atan2(rx, rz), not atan2(rz, rx). With the old
       value the 4 x 12 m jetty ran 40 degrees across the shore while its six
       piles were placed along the seaward ray — the piles stood beside the
       jetty rather than under it. */
    const AXY = Math.atan2(rx, rz);
    const lr = rng(0x1a9d);
    const parts = [];

    /* SEAT THE UNDERSIDE, DO NOT GUESS IT. A part whose bottom face is at a
       fixed world height STANDS ON the rock wherever the face is steeper than
       the part is deep, and on an 81 degree sea cliff that is everywhere. The
       castle frame showed the result at x0.47 y0.48: a pale flat plate with a
       hard straight top edge, a thin pale stalk descending from its left end,
       and open space visible under most of it, standing in the surf — inspect
       put the whole landing at 27 m tall with its foot 4.7 m under water, so it
       was not seated on the rock, it was standing on it.
       Same trick as the road parapet skirt: drive every vertex in the lower
       half of the part below the LOWEST of four probes 3 m around it, minus
       another 2 m, so there is no local concavity it can fail to reach and no
       underside left open. Opt-in, because the two mooring pillar CAPS and the
       crane are supposed to stand clear — they are the human-scale cues and
       burying them is the one way to lose what the landing is for. */
    const seat = (g) => {
      const p = g.attributes.position;
      let lo = Infinity, hi = -Infinity;
      for (let v = 0; v < p.count; v++) {
        const y = p.getY(v);
        if (y < lo) lo = y;
        if (y > hi) hi = y;
      }
      const mid = (lo + hi) * 0.5;
      for (let v = 0; v < p.count; v++) {
        if (p.getY(v) > mid) continue;
        const vx = p.getX(v), vz = p.getZ(v);
        let fl = 1e9;
        for (let a = -1; a <= 1; a += 2) for (let b = -1; b <= 1; b += 2) {
          const gv = gridY(vx + a * 3.0, vz + b * 3.0);
          if (gv < fl) fl = gv;
        }
        p.setY(v, Math.min(p.getY(v), fl - 2.0));
      }
      p.needsUpdate = true;
      g.computeVertexNormals();
      return g;
    };

    const box = (cx, cy, cz, w, h, d, rotY, taper, doSeat) => {
      const g = new THREE.BoxGeometry(w, h, d, 1, 1, 1);
      if (taper) {
        const p = g.attributes.position;
        for (let v = 0; v < p.count; v++) {
          if (p.getY(v) > 0) { p.setX(v, p.getX(v) * taper); p.setZ(v, p.getZ(v) * taper); }
        }
        g.computeVertexNormals();
      }
      g.deleteAttribute('uv');
      g.rotateY(rotY);
      g.translate(cx, cy, cz);
      if (doSeat) seat(g);
      return fillOcc(g, 0.9);
    };

    /* two mooring pillars flanking the stair head, 4 m of dressed stone.
       The seaward offset used to be rx * 1.6 in x and rx * 0 in z — the z
       component of the seaward vector was simply never applied, which skewed
       the pair 1.6 m off the stair axis instead of standing them square on it. */
    for (let k = -1; k <= 1; k += 2) {
      const px = foot.x + sx * 4.4 * k + rx * 1.6;
      const pz = foot.z + sz * 4.4 * k + rz * 1.6;
      const base = gridY(px, pz);
      parts.push(box(px, base + 1.4, pz, 1.25, 5.2, 1.25, lr.f(-0.2, 0.2), 0.74, 1));
      // the cap stands clear on purpose — it is the top of the 4 m ruler
      parts.push(box(px, base + 4.15, pz, 1.55, 0.32, 1.55, lr.f(-0.2, 0.2), 0.9, 0));
    }

    /* THE QUAY DECK IS TIED TO THE GROUND, NOT CLAMPED ABOVE IT.
       max(heightAt(...), 2.6) set the deck to 2.6 m whenever the true ground was
       lower, and the box is 2.4 m tall centred at deckY - 1.1, so its underside
       sat at 0.3 m. Anywhere the rock there is below 0.3 the whole quay hung in
       open water on nothing. The deck now follows the ground and the PILES are
       what reach the water — which is how a quay is actually built. */
    const qx = foot.x + rx * 7.0, qz = foot.z + rz * 7.0;
    const qg = gridY(qx, qz);
    const qy = Math.max(qg, 2.2);
    // deck slab: top at qy, bottom driven down to the ground or to -4, whichever
    // is lower, so there is never daylight under it
    const qBot = Math.min(qg - 1.2, -4.0);
    parts.push(box(qx, (qy + qBot) * 0.5, qz, 12.0, qy - qBot, 9.5, AXY, 0.96, 1));
    /* THE TIMBER STUB IS NOW A STONE MOLE. As a 0.55 m plate pinned at a fixed
       y = 1.55, fifteen metres out from the shore over water the seabed is 6-10 m
       below, it was a flat plate with a hard straight top edge and daylight
       under it — the automatic fail. Six 0.42 m piles do not read as support at
       700 m, they read as a stalk. A mole is what a quay this exposed would
       actually be built as, its top is the same 2 m above the water the plate
       was, and it cannot float because its underside is driven under the rock. */
    const mx = foot.x + rx * 13.0, mz = foot.z + rz * 13.0;
    const mg = gridY(mx, mz);
    const mTop = Math.max(mg, 2.0);
    parts.push(box(mx, mTop - 4.0, mz, 4.6, 8.0, 13.0, AXY, 0.90, 1));

    /* THE CUT STAIR — the second scale cue, partway UP the face.
       Two mooring pillars at the waterline prove the base is 4 m; they say
       nothing about the 190 m above them. A flight of 0.30 m treads climbing the
       face gives the eye a ruler it can carry upward, which is exactly the job
       the switchback in SWNS does. Each tread's top is a running height so the
       0.30 m rise is exact and readable; each tread's bottom is driven under the
       lowest of its own corners so no step can ever stand off the rock. */
    const stairA = AXY;
    let sxp = foot.x - rx * 1.0, szp = foot.z - rz * 1.0;
    let sy = gridY(sxp, szp);
    let ledgeX = 0, ledgeZ = 0, ledgeY = 0, ledgeSet = 0;
    for (let st = 0; st < 74; st++) {
      // walk inland until the ground has risen one tread, capped so a vertical
      // face becomes a genuinely cut step rather than a 20 m leap
      let dr = 0.34;
      for (let probe = 0; probe < 12; probe++) {
        if (gridY(sxp - rx * dr, szp - rz * dr) >= sy + 0.30) break;
        dr += 0.30;
      }
      sxp -= rx * dr; szp -= rz * dr;
      sy += 0.30;
      /* The two probes at +/-1.3 m along the shore are not enough on a face this
         broken: a tread whose own centre is on rock but whose seaward corner
         hangs over a joint slot stood clear of the hillside, and 74 of those in
         a row are the thin pale stalk in the castle crop. seat() below drives
         every lower vertex under four probes at 3 m regardless, so this is only
         the first guess. */
      let low = 1e9;
      for (let c = -1; c <= 1; c += 2) {
        const gv = Math.min(gridY(sxp + sx * 1.3 * c, szp + sz * 1.3 * c), gridY(sxp - rx * dr, szp - rz * dr));
        if (gv < low) low = gv;
      }
      const bot = Math.min(low - 0.9, sy - 1.4);
      parts.push(box(sxp, (sy + bot) * 0.5, szp, 2.6, sy - bot, Math.max(dr, 0.34) * 1.15, stairA, 0, 1));
      if (!ledgeSet && st > 40) { ledgeX = sxp; ledgeZ = szp; ledgeY = sy; ledgeSet = 1; }
    }

    /* a 2 m timber crane on the ledge at the stair head — a derrick for landing
       stores off a boat, and the one object in the frame whose size the eye
       already knows */
    if (ledgeSet) {
      const bx = ledgeX + sx * 3.2, bz = ledgeZ + sz * 3.2;
      const by = gridY(bx, bz);
      parts.push(box(bx, by + 0.20, bz, 2.6, 0.40, 2.2, stairA, 0, 1));       // sill
      parts.push(box(bx, by + 1.55, bz, 0.30, 2.30, 0.30, stairA, 0.85, 0));   // mast
      // jib, leaning seaward
      const jb = new THREE.BoxGeometry(0.24, 0.24, 2.6);
      jb.deleteAttribute('uv');
      jb.rotateX(-0.42); jb.rotateY(stairA);
      jb.translate(bx + rx * 1.1, by + 2.45, bz + rz * 1.1);
      parts.push(fillOcc(jb, 0.9));
      parts.push(box(bx - rx * 0.9, by + 1.05, bz - rz * 0.9, 0.20, 1.70, 0.20, stairA, 0.9, 0));  // back stay
    }
    const lg = BGU.mergeGeometries(parts, false);
    for (const p of parts) p.dispose();
    lg.computeBoundingSphere();
    const landing = new THREE.Mesh(lg, wallMat);
    landing.castShadow = true; landing.receiveShadow = true;
    landing.name = 'dragonstone-landing';
    group.add(landing);
  }

  /* ------------------------------------------------------------------ */
  /* the y = 0 contour, published so the surf can be bound to it           */
  /* ------------------------------------------------------------------ */
  /* Sprites scattered on a radius guess never sit on the rock; they float in
     front of it or behind it, which is why the base of the island had a band of
     unbound white puffs and a dead-straight waterline with no surf on it. This
     is the actual contour of the built mesh — one point per tangential index,
     walking outward until GY crosses zero and interpolating. */
  /* ONE POINT PER TANGENTIAL INDEX, ALWAYS. The old form did `continue` when GY
     never crossed zero along a column, which silently dropped those indices —
     so a consumer binding surf to it got an open, gapped ring and had no way to
     tell a gap from a genuine bend. Every index now emits a point; where there
     is no crossing (a sector that drowns entirely, which the per-sector
     waterline offset now deliberately creates) it clamps to the outermost ring
     and the parallel `shoreRingOn` flag says so. */
  const shoreRingOn = new Uint8Array(NT);
  const shoreRing = (() => {
    const out = [];
    for (let i = 0; i < NT; i++) {
      let hit = -1;
      for (let j = 1; j < NR; j++) {
        const k = j * NT + i;
        if (GY[k] <= 0 && GY[k - NT] > 0) { hit = j; break; }
      }
      if (hit < 0) {
        const k = (NR - 1) * NT + i;
        out.push(new THREE.Vector3(GX[k], 0, GZ[k]));
        continue;
      }
      shoreRingOn[i] = 1;
      const k = hit * NT + i, kp = k - NT;
      const t = GY[kp] / Math.max(GY[kp] - GY[k], 1e-4);
      out.push(new THREE.Vector3(
        GX[kp] + (GX[k] - GX[kp]) * t, 0,
        GZ[kp] + (GZ[k] - GZ[kp]) * t,
      ));
    }
    return out;
  })();

  /* Four probes on the real shoreline, one per quadrant, used to drive the wet
     line off waves.seaHeight instead of off a free-running sine sum. */
  const surgeProbe = [0, 1, 2, 3].map((q) => {
    const want = q * Math.PI * 0.5;                 // +x, +z, -x, -z
    let best = shoreRing[0], bd = 1e9;
    for (let i = 0; i < shoreRing.length; i++) {
      if (!shoreRingOn[i]) continue;
      const p = shoreRing[i];
      const d = Math.abs(angDiff(Math.atan2(p.z - CZ, p.x - CX), want));
      if (d < bd) { bd = d; best = p; }
    }
    return best;
  });

  const uniAll = [rockMat, stackMat, rubbleMat, roadMat, wallMat, kerbMat].map((m) => m.userData.uniforms);
  const _sq = new THREE.Vector4();
  const ms = performance.now() - T0;
  if (ms > 6000) console.warn('[island] slow build: ' + ms.toFixed(0) + ' ms');

  return {
    object3D: group,
    api: {
      heightAt,
      surfaceNormalAt,
      distanceToShore,
      plateauY: PLAT,
      peakY: PEAK,
      centre: new THREE.Vector3(CX, 0, CZ),
      radius: RAD,
      isLand: (x, z) => heightAt(x, z) > 0,
      road: ROAD.pts.map((p) => new THREE.Vector3(p.x, p.y, p.z)),
      /**
       * Closed polyline of the y = 0 contour, one point per tangential index of
       * the rock grid — bind surf and spray to this. Never gapped: where a
       * sector drowns and GY never crosses zero the point is clamped to the
       * outermost ring and `shoreRingOn[i]` is 0, so a consumer can skip those
       * rather than having to infer a hole from the spacing.
       */
      shoreRing,
      shoreRingOn,
    },
    update(dt, t) {
      const surge = 0.35 + PARAMS.sea * 1.05;
      /* BIND THE WET LINE TO THE WATER. The splash band used to slide on its own
         three-sine sum, which beat against itself on a 4.7 / 7.8 / 12.1 s cycle
         and disagreed with the sea drawn right beside it — the rock was wet two
         metres above where the water actually was. Sampling the real surface at
         four points on the shore and letting the shader interpolate them by
         bearing costs four evaluations a frame and makes the two agree. */
      const A = ctx.api || {};
      const sh = (A.waves && A.waves.seaHeight) || (A.ocean && A.ocean.seaHeight) || ctx.seaHeight;
      if (sh) {
        for (let q = 0; q < 4; q++) {
          const p = surgeProbe[q];
          _sq.setComponent(q, sh(p.x, p.z, t, PARAMS.sea));
        }
      } else {
        for (let q = 0; q < 4; q++) _sq.setComponent(q, 0);
      }
      for (let i = 0; i < uniAll.length; i++) uniAll[i].uSurgeQ.value.copy(_sq);
      for (let i = 0; i < uniAll.length; i++) { uniAll[i].uTime.value = t; uniAll[i].uSurge.value = surge; }
      scatterUni.uTime.value = t;
      scatterUni.uGust.value = 0.13 + PARAMS.sea * 0.22;
      if (PARAMS.windDir) scatterUni.uWind.value.set(PARAMS.windDir.x, PARAMS.windDir.y);
    },
    setQuality(qual) {
      const d = ({ 1024: 0.30, 2048: 0.58, 3072: 1.0, 4096: 1.35 })[qual.shadowMap] || 1.0;
      grassNear.count = Math.min(nNear, Math.round(N_NEAR * d));
      grassFar.count = Math.min(nFar, Math.round(N_FAR * d));
      heather.count = Math.min(nHeath, Math.round(N_HEATH * d));
      boulders.count = Math.min(nB, Math.round(N_BOULD * d));
      scree.count = Math.min(nS, Math.round(N_SCREE * d));
    },
  };
}
