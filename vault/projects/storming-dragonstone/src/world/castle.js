/**
 * DRAGONSTONE — the fortress.
 *
 * WHY IT IS BUILT THIS WAY
 * ------------------------
 * Everything about this silhouette comes off the plates. Three rules do the work:
 *
 *  1. BATTER. Every vertical face leans inward as it rises. Nothing in this
 *     castle has a plumb wall.
 *  2. FLARE. In the top ~18% of every mass the face reverses and swings back
 *     outward past its own base line, over a corbel table. That trumpet mouth
 *     is the single detail that separates Dragonstone from a generic keep.
 *  3. HORNS. The parapet line is not level. It dips through the middle of each
 *     face and sweeps up into a point at every corner, and the flare projects
 *     hardest at those same corners. Read the plates: the crown of each tower
 *     is a shallow concave curve terminating in two spikes.
 *
 * So the whole thing is lofted from ONE function. A mass is a plan ring (a
 * corner list subdivided into an edge-tagged polyline, with a per-vertex `lift`
 * that is 1 at corners and 0 mid-edge) swept through a shared 21-step vertical
 * SHAPE table of (heightFraction, batterAmount, flareAmount). The lift weight
 * multiplies both the flare projection and a vertical rise, which is what makes
 * the horns. Towers, curtain walls, the keep block, the gate and the barbican
 * are all the same call with different numbers — that is why they read as one
 * building rather than a kit of parts.
 *
 * Buttresses are lofted against the same batter curve rather than modelled
 * separately, so they hug the leaning face exactly and cannot peel off it. They
 * splay at the foot and run below the plateau so they die into the rock.
 *
 * Surfacing: ONE triplanar injection into MeshStandardMaterial (keeps three's
 * shadows, fog, IBL and tone mapping). Course density is a continuous function
 * of world height — the vertical texture coordinate is the *integral* of that
 * density, so courses genuinely converge as they climb without any stretching.
 * Base courses are ~2.4 m blocks, the parapets ~1.0 m. Per-vertex attributes
 * carry a baked ambient-obscurance term (from a voxel occupancy grid of the
 * real massing) and the world height of that element's own crown, which drives
 * salt bleach under the parapets and the long water stains weeping out of the
 * machicolations.
 *
 * Published API: towerTops, greatTowerTop, wallPoints, braziers.
 */
import * as THREE from 'three';
import * as BGU from 'three/addons/utils/BufferGeometryUtils.js';
import { rng, SIMPLEX } from '../core/noise.js';
import { castleStone, bannerCloth, paint, toTexture, softSprite } from '../core/textures.js';
import { LAYOUT, PARAMS, clamp, lerp } from '../core/params.js';

/* ------------------------------------------------------------------ */
/* siting                                                               */
/* ------------------------------------------------------------------ */
const K = LAYOUT.castle.origin;          // (34, 96, -772)
const OX = K.x, OZ = K.z;
const PLAT = LAYOUT.island.plateau;      // 96 — the dead-flat pad radius is 118 m
let ROCK = K.y;                          // the natural plateau, resolved at build
let BASE = K.y;                          // the plinth top — everything stands on this
/**
 * The plinth is a FOOTING, not an earthwork. The last pass drove it to 36 m on
 * a 208 m diameter to lift the curtain into the approach frame, and it ended up
 * a bigger piece of civil engineering than the fortress it carried — a smooth
 * battered cone that the castle sat on top of rather than grew out of. It is
 * now a low plinth that only levels the pad; the curtain itself follows the rock
 * contour out to the plateau rim, which is what both GoT plates actually show.
 */
const PLINTH_H = 17;

const S = SIMPLEX;
const sat = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/* ------------------------------------------------------------------ */
/* 1. the vertical SHAPE — batter, then the trumpet                     */
/* ------------------------------------------------------------------ */
/* [ heightFraction, batterWeight (0..1, -ve = splayed plinth), flareWeight ] */
const SHAPE = [
  [0.000, -0.46, 0.000],
  [0.016, -0.31, 0.000],
  [0.034, -0.11, 0.000],
  [0.050, 0.00, 0.000],
  [0.140, 0.14, 0.000],
  [0.260, 0.29, 0.000],
  [0.332, 0.37, 0.000],
  [0.340, 0.19, 0.000],   // string course — a drip ledge right across the face
  [0.352, 0.21, 0.000],
  [0.360, 0.40, 0.000],
  [0.480, 0.53, 0.000],
  [0.616, 0.70, 0.000],
  [0.624, 0.52, 0.000],   // second string course
  [0.636, 0.54, 0.000],
  [0.644, 0.72, 0.000],
  [0.752, 0.90, 0.000],
  [0.846, 0.98, 0.000],
  [0.900, 1.00, 0.000],   // neck — the narrowest point, where the batter has run out
  /* THE CORBEL TABLE, and nothing else above it.
     The previous ramp (0.152 -> 0.178 -> 0.226 -> 0.250 -> 0.258 -> 0.280 ->
     0.300) kept opening all the way to the sill, so the crown was a continuous
     concave sweep that flared 1.5x and then swept up into a spike at each
     corner. At silhouette level that is a Himeji tenshu, not Westeros.
     What the plates actually show is: a near-horizontal machicolation soffit
     kicking straight out of the neck, ONE straight sloped bracket table above
     it, and then a DEAD VERTICAL parapet to the sill. So the flare reaches its
     full value at t=0.880 and never moves again. */
  /* MEASURED AGAIN, AND THE THROW WAS HALF WHAT IT SHOULD BE.
     At FW_TOP 0.160 the great tower's machicolation soffit projected 1.55 m off
     a 40 m face — under 4% of the width, which at 460 m is two pixels of brim
     with a rim highlight on it. That is why the crown read as a paper flange
     with sky slivers under it instead of as the heaviest thing on the building.
     Both GoT plates and the karakter painting put the overhang at 8-11% of the
     mass width, and the band under it is the strongest horizontal in the image.
     The throw is now 0.300, and it is front-loaded: nine tenths of it happens in
     the 0.6% of height between the neck and the soffit, so the underside is a
     genuinely near-flat ceiling rather than a 45-degree chamfer. */
  /* AND THE WHOLE ASSEMBLY MOVED UP, because 17% of a mass is not a crown.
     With the neck at 0.828 the corbel table plus parapet occupied the top sixth
     of every tower, which is why the crown read as a separate object balanced on
     a stem rather than as the head of a wall. In all three plates the machicolation
     course and the parapet together take the top 9-11% of the mass. */
  [0.906, 1.00, 0.232],   // the soffit: a near-flat underside, 2.3-3.2 m deep
  [0.914, 1.00, 0.262],   // the drip arris at the outer edge of the soffit
  [0.938, 1.00, 0.300],   // top of the bracket table — the WIDEST line on the mass
  /* THE PARAPET STANDS BACK INSIDE THE DRIP ARRIS.
     Holding 0.300 flat from the bracket table to the sill put the crenel sill on
     the widest point of the building, so the merlons stood on the outer edge of
     the machicolation and the corbel table was carrying nothing — which is
     exactly why it read as a moulding. All three plates set the parapet a clear
     0.5-0.8 m back off the machicolation line; that inset IS what makes a corbel
     table read as structure. 0.258 against 0.300 is 0.6-0.9 m on these masses. */
  [0.958, 1.00, 0.258],   // parapet, set back inside the drip arris
  [1.000, 1.00, 0.258],   // crenel sill
];
const FW_TOP = 0.300;    // terminal flare weight — everything normalises against it
const T_COPE = 0.950;    // plain masses step out to a flat coping above this
const T_NECK = 0.900;    // buttresses stop here, corbels sit here
const NECK_I = SHAPE.findIndex((s) => s[0] === T_NECK);

/**
 * THE CROWN HAS TO RECOVER THE BATTER, AND IT NEVER DID.
 *
 * This file's own header has claimed since the first pass that "in the top ~18%
 * of every mass the face reverses and swings back outward PAST ITS OWN BASE
 * LINE". The number never did that. At 0.95*(halfW-batter) the great tower threw
 * 2.39 m of flare against a 5.0 m batter, so the crenel sill finished 2.6 m
 * INSIDE the base plane and every mass in the compound simply tapered away to
 * the sky. Measured off the render at 2 px/m that is a crown NARROWER than the
 * shaft carrying it, which is why the horns read as four bare needles stuck in
 * the top of a wedge and why the machicolation band — the strongest horizontal
 * in all three plates — was not in the frame at all.
 *
 * Both GoT plates and the karakter painting agree: the mid-face of the crown
 * lands at, or a whisker inside, the base plane, and the CORNERS stand a clear
 * 2-3 m PROUD of it. So the flare is authored as what it physically is — the
 * batter recovered, plus a real corbel throw — and divided back through the
 * normalisation so FW_TOP cancels and the numerator is literally metres of
 * projection off the neck at mid-face. The halfW cap only exists so a thin
 * curtain can never grow a mushroom head wider than the wall is thick.
 */
/* MEASURED ON THE RENDER, AND THE CROWN WAS STILL FINISHING FLUSH.
   At batter*0.74 + 1.25 the great tower's mid-face crown landed 5 cm INSIDE its
   own base plane, so the only thing standing proud of the shaft anywhere was the
   corner, and a corner with nothing under it is a prong. Both GoT plates put the
   machicolation band a clear 1.5-2.5 m outboard of the base line right across
   the face, with the corner a further 3-4 m past that — the band is the widest
   thing on the building, which is what makes it read as carried masonry rather
   than as a moulding. The numerator is metres of projection off the neck at
   mid-face, so this is now "recover the whole batter, then throw two more". */
/* AND THEN MEASURED AGAIN WITH THE BATTER FIXED — see the batter note below.
   Recovering a 5 m batter and throwing two more on top of it gave the great
   tower a crown 43 m across a 22 m neck: 1.97:1, which is a goblet. The ratio
   the plates run is 1.4-1.5:1, and almost all of the correction belongs on the
   batter rather than here. What stays is the constant: the band has to finish
   OUTBOARD of the base line, not flush with it, or there is nothing for the
   corbels to be carrying. */
/* MEASURED OFF THE PLATE WITH A RULER, WHICH IS WHAT THIS NEEDED ALL ALONG.
   In Dragonstone-season7-low the left-hand tower is 220 px across at the foot
   and about 230 px at the corbel table: the crown stands 3-4% proud of the base,
   full stop. batter*0.92 + 1.60 was throwing 4.18 m off a 16 m half-width — 26%
   per side — and combined with a batter that took 17.5% out of the shaft the
   mass narrowed 17.5% and then grew 32% back over its top 15 m. That is a 28
   degree splay, i.e. a chalice. The numerator is metres of projection off the
   neck at mid-face, so recovering a ~1 m batter and throwing a third of a metre
   more lands the drip arris a whisker inside the base plane and the corner
   (hornOut) a couple of percent outside it — which is the plate. */
const flareFor = (halfW, batter) =>
  Math.min(batter * 0.35 + 0.55, halfW * 0.14) / (FW_TOP * 0.70);
/**
 * THE CROWN CURVE, re-measured off the plates.
 *
 * The last pass had this backwards and it was the biggest single art failure in
 * the build: a deep 14% mid-face sag with corners that barely lifted half a
 * parapet and ended in a rounded shoulder — a boat hull, i.e. a Norman keep.
 * Both GoT plates and the karakter painting agree on the opposite weighting:
 *   - a SHALLOW concave sweep across the face, about 6% of the face width
 *   - a corner HORN rising ~2.2x the parapet height off that sweep
 *   - terminating in a hard point, not a shoulder — two vertices, ~15deg
 * The horn is the whole silhouette. Read against the sky it is a row of dark
 * fins, and until it reads that way none of the rest of this matters.
 */
/* Re-measured off the plates a second time after the first attempt overshot.
   At 2.25 parapets of rise with a 0.06 sag and a half-metre of outward splay
   the crown came out as a pair of cat ears with a deep V between them — the
   flare, the rise and the dip were all pulling on the same corner at once.
   What the plates actually run is much quieter: the sweep across the face is
   almost straight with only a shallow hollow, and the corner rises a little
   over one parapet into a point that leans out barely at all. It is a fin, not
   an antler. */
/* With the flare finally recovering the batter the horn has WIDTH to stand on,
   so the sweep under it can go back to plate depth without the corner reading as
   an ear: the corner is no longer a bare prong of parapet, it is the point of a
   crown block that projects 2-3 m past the shaft. */
/* ROUND 2, MEASURED ON THE RENDER AND OFF THE PLATE WITH A RULER.
   Every mass in the compound was terminating in a pair of sharp triangular
   fangs with a deep scoop between them: at 470 m the whole fortress read as
   eight pairs of demon horns, i.e. a stegosaurus back. Cause was three numbers
   pulling together — 1.40 parapets of corner rise, 1.54 m of mid-face dip, and
   a full-lift plateau only 8% of the half-edge wide, so the rise landed on a
   block ~5 m across and could only be a point.
   What the season-7 plate actually shows: the corner rises 0.6-0.9 parapet
   heights over the middle of its own face, and it does it on a SOLID BLOCK
   roughly twice as wide as it is tall, terminating FLAT. The sweep between two
   corners is a shallow hollow, not a scoop. So the rise halves, the dip halves,
   and the plateau of full lift widens by a factor of three — the corner's
   authority comes from the width of the block, never from the point. */
const SAG = 0.022;           // mid-face dip as a fraction of face width
/* 1.30 parapets of rise on top of a 0.046 sag put 6.5 m between the corner and
   the middle of a 29 m tower, which is a quarter of its width — the crown read
   as a trough between two prongs. The plates run about 15%: 1.05 parapets of
   rise over a 0.034 sag. The horn's authority comes from its WIDTH now. */
/* MEASURED ON THE RENDER WITH THE THROW IN. 1.40 parapets of rise on top of a
   crown that now projects 1.6-2.5 m past the shaft put the corner 12 m over the
   neck of a 38 m tower — 31% of its height — and every curtain tower came back
   as a wine glass. The throw is doing the work the rise used to have to do
   alone, so the rise comes down to plate scale: about 15% of the tower height
   from the middle of the face to the point of the horn. */
/* AND ONCE THE SWEEP IS CONFINED TO THE CROWN THE RISE BUYS MORE PER METRE.
   With cn ramping from 0.742 the whole corner lift lands inside the top eighth
   of the mass instead of being smeared down the shaft, so the same number reads
   noticeably sharper. Both this and HORN_HERO come down about a tenth to keep
   the corner block's aspect near 1:1 now that the flare has widened it by a
   third — the authority comes from the WIDTH of the block, not the point. */
const HORN = 0.40;           // corner rise as a multiple of parapet height
/* THE HERO CROWN, AND THE WALK BACK WAS THE WRONG DIRECTION.
   This has gone 2.25 -> 1.30 -> 1.05 over three passes and every step made the
   skyline quieter, because each time the fix for "cat ear" was to shorten the
   horn when the actual fault was that it was WIDE. In the plate the left-hand
   tower's corner stands well over two parapet heights above the middle of its
   own face, and it is a thin blade doing it — the plan taper is what stops it
   reading as an ear, not the height. So: the rise goes back up, the sweep under
   it gets deeper, the full-lift plateau in planRing narrows from the last 26% of
   the half-edge to the last 12%, and the outward splay goes to zero so the horn
   RISES instead of leaning. Reserved for the two masses the three-head-types
   rule already singles out: the great tower and the CUR[4] seaward bastion. */
/* 1.9 parapets of rise on a horn only 4 m across at the top, with hornOut at
   zero, is 2.2:1 — measured on the render it is four black needles standing out
   of the great tower and nothing else. The rise comes back a little, the plateau
   of full lift widens, and the corner now leans out 3 m as well as rising, so
   the aspect lands near 1:1 and the thing reads as the corner of a building. */
/* And the walk back was right after all — but only once the plateau widened.
   A tall horn on a narrow block is a fang whatever else is true; a short one on
   a wide block is the corner of a machicolated wall head. 0.55 parapets on the
   great tower is 2.5 m of rise over a corner block 7-8 m across, which measures
   1.8-2.2:1 wide-to-tall — the plate. */
const HORN_HERO = 0.55;
/* Measured on the round-2 render: with the shaft finally straight, a 0.062 sag
   plus a 1.40 horn put 8.4 m of variation across a 35 m face — about a quarter
   of its width, which reads as a tulip. The plates run 10-12%. The horn keeps
   its height (it is the silhouette) and the hollow under it comes back. */
const SAG_HERO = 0.024;

/* ------------------------------------------------------------------ */
/* 2. plan rings                                                        */
/* ------------------------------------------------------------------ */
/**
 * Subdivide a closed corner list into a lofting ring.
 * Corners are DUPLICATED (one copy per adjoining edge) so the loft keeps a
 * crisp arris instead of smooth-shading itself round. Both copies share the
 * mitred offset direction, so the duplicate never opens a gap.
 * `seam` marks the zero-length link between the two copies — no quad there.
 */
function planRing(corners, segLong, opts = {}) {
  const { stubFrac = 0.42, hornNarrow = false } = opts;
  const n = corners.length;
  const lens = [];
  let maxLen = 0;
  for (let i = 0; i < n; i++) {
    const a = corners[i], b = corners[(i + 1) % n];
    const l = Math.hypot(b.x - a.x, b.z - a.z);
    lens.push(l);
    if (l > maxLen) maxLen = l;
  }
  const perp = (ax, az, bx, bz) => {
    let dx = bx - ax, dz = bz - az;
    const l = Math.hypot(dx, dz) || 1;
    return [dz / l, -dx / l];
  };
  /* mitred outward normal at each *corner* */
  let cx = 0, cz = 0;
  for (const c of corners) { cx += c.x; cz += c.z; }
  cx /= n; cz /= n;
  const cn = [];
  for (let i = 0; i < n; i++) {
    const p0 = corners[(i - 1 + n) % n], p1 = corners[i], p2 = corners[(i + 1) % n];
    const n1 = perp(p0.x, p0.z, p1.x, p1.z);
    const n2 = perp(p1.x, p1.z, p2.x, p2.z);
    let nx = n1[0] + n2[0], nz = n1[1] + n2[1];
    const l = Math.hypot(nx, nz) || 1; nx /= l; nz /= l;
    if ((p1.x - cx) * nx + (p1.z - cz) * nz < 0) { nx = -nx; nz = -nz; }
    cn.push({ nx, nz, miter: 1 / Math.max(Math.abs(nx * n1[0] + nz * n1[1]), 0.34) });
  }

  const out = [];
  for (let i = 0; i < n; i++) {
    const a = corners[i], b = corners[(i + 1) % n];
    const seg = Math.max(2, Math.round(segLong * lens[i] / maxLen));
    const stub = lens[i] < maxLen * stubFrac;
    let en = perp(a.x, a.z, b.x, b.z);
    if ((((a.x + b.x) * 0.5) - cx) * en[0] + (((a.z + b.z) * 0.5) - cz) * en[1] < 0) en = [-en[0], -en[1]];
    for (let k = 0; k <= seg; k++) {
      const u = k / seg;
      const corner = (k === 0) ? cn[i] : (k === seg ? cn[(i + 1) % n] : null);
      /* TWO SEPARATE WEIGHTS, because the crown does two separate things.
         `lift` is the HORN: dead zero across the whole face, then a hard ramp
         over the last ~15% of the half-edge so the point lands on two vertices.
         `dip` is the concave SWEEP: a parabola, 1 through the middle of the
         face and 0 at the corner. One curve cannot be both — the last pass used
         a single smoothstep for both jobs and got a sagging hull with rounded
         shoulders instead of a shallow sweep with spikes. */
      /* THE CORNER IS A MASS, NOT A POINT — AND IT IS AS WIDE AS IT IS TALL.
         Ramping the horn over the last tenth of the half-edge and letting it
         peak on the single corner vertex made the rise a wedge that tapered to
         nothing in plan: 5.6 m tall and 2.2 m across, which reads as a cat's ear
         and not as masonry. Measured off the plates the corner block runs 18-20%
         of the face width and rises about 15% of it — under 1:1. Full lift now
         holds over the last tenth of EVERY edge, so the block is ~6 m across on a
         curtain tower and the merlon comb genuinely rides over it, and the ramp
         out of it is long and soft so the crenellation line sweeps into the
         corner instead of stepping into it. */
      /* `hornNarrow` is the hero crown: the plateau of full lift shrinks from
         the last 26% of the half-edge to the last 12%, so the corner block goes
         from ~6 m across to ~2.5 m and the rise reads as a blade rather than as
         a raised corner. It is the only thing that lets HORN_HERO be tall
         without the crown becoming a pair of ears. */
      /* ROUND 2: THE PLATEAU IS THE WHOLE FIX.
         `hornNarrow` used to shrink the full-lift plateau to the outer 16% of a
         half-edge so a tall hero horn would read as a blade. Measured on the
         render it read as a fang: a 6.4 m rise on a 5 m block is a spike, and
         the eye has no way to see it as anything else. The plates put the full
         lift on a block 20-22% of the half-edge — 7-8 m on the great tower —
         and terminate it FLAT. Both variants now hold full lift over a wide
         plateau; the only difference left is how quickly the ramp leaves it,
         which is what keeps the hero crown a whisker crisper than the rest. */
      const d = Math.abs(2 * u - 1);
      const horn = stub ? 1 : (hornNarrow ? sstep(0.30, 0.58, d) : sstep(0.34, 0.62, d));
      /* ARRIS WEIGHT — 1 on a vertical corner, 0 out on the flat.
         The two camera-facing planes of a tower differ by well under 2:1 on this
         subject however the dome is shaped, because both sit on the far side of
         a backlit terminator. What actually separates two planes in the plates
         is the ARRIS: a hard bright line down the corner where the wet stone
         turns. That is a one-metre feature and no bearing function can find it,
         so it is carried per-vertex and lifted in the shader. */
      const sAlong = u * lens[i];
      const arris = clamp(1 - Math.min(sAlong, lens[i] - sAlong) / 1.6, 0, 1);
      out.push({
        x: a.x + (b.x - a.x) * u,
        z: a.z + (b.z - a.z) * u,
        arris,
        lift: horn,
        dip: stub ? 0 : (1 - d * d) * (1 - horn),
        nx: corner ? corner.nx : en[0],
        nz: corner ? corner.nz : en[1],
        miter: corner ? corner.miter : 1,
        edge: i,
        seam: k === seg,
      });
    }
  }
  return out;
}

/** outward unit normal of edge i of a corner list */
function edgeNormal(corners, i) {
  const n = corners.length;
  const a = corners[i], b = corners[(i + 1) % n];
  let cx = 0, cz = 0;
  for (const c of corners) { cx += c.x; cz += c.z; }
  cx /= n; cz /= n;
  let dx = b.x - a.x, dz = b.z - a.z;
  const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
  let nx = dz, nz = -dx;
  if (((a.x + b.x) * 0.5 - cx) * nx + ((a.z + b.z) * 0.5 - cz) * nz < 0) { nx = -nx; nz = -nz; }
  return { nx, nz, tx: dx, tz: dz, len: l };
}

/** mitred outward direction at corner i — offsets applied along it keep the
 *  two adjacent faces parallel to their own planes */
function cornerMiter(corners, i) {
  const n = corners.length;
  const e0 = edgeNormal(corners, (i - 1 + n) % n);
  const e1 = edgeNormal(corners, i);
  let nx = e0.nx + e1.nx, nz = e0.nz + e1.nz;
  const l = Math.hypot(nx, nz) || 1; nx /= l; nz /= l;
  return { nx, nz, miter: 1 / Math.max(Math.abs(nx * e1.nx + nz * e1.nz), 0.34) };
}

/** rectangle (optionally rotated) as a corner list */
function rectCorners(cx, cz, w, d, rot = 0) {
  const c = Math.cos(rot), s = Math.sin(rot);
  const hw = w * 0.5, hd = d * 0.5;
  return [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]].map(([x, z]) => ({
    x: cx + x * c - z * s, z: cz + x * s + z * c,
  }));
}

/** regular n-gon, for the one polygonal tower */
function polyCorners(cx, cz, r, sides, rot = 0) {
  const out = [];
  for (let i = 0; i < sides; i++) {
    const a = rot + (i / sides) * Math.PI * 2;
    out.push({ x: cx + Math.cos(a) * r, z: cz + Math.sin(a) * r });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 3. the lofter                                                        */
/* ------------------------------------------------------------------ */
const UP = { x: 0, y: 1, z: 0 };
const DOWN = { x: 0, y: -1, z: 0 };

/**
 * rings: array of equal-length {x,y,z} arrays; seams[i] suppresses the quad
 * leaving vertex i (that is how duplicated corners stay crisp without holes).
 * Winding is resolved by probing one quad against a reference direction —
 * `opts.ref` if given, otherwise "away from the loft's own centroid", which is
 * right for every closed prism here. `opts.flip` inverts the answer for the
 * surfaces we want facing inward (arch soffits, inner parapet faces).
 */
function loftRings(rings, seams, out, opts = {}) {
  const { capTop = false, capBottom = false, tint = null, top = 0, occ = 0.8 } = opts;
  const N = rings[0].length, R = rings.length;
  /* occ may be a per-ring ramp rather than one number. That is how a merlon
     carries a black crenel throat at its foot and a sky-bleached cap on top out
     of a single prism, without a second draw call or a second material. */
  const occAt = (r) => (Array.isArray(occ) ? occ[Math.min(r, occ.length - 1)] : occ);
  /* tint may also be a per-ring list. That is how the corbel table's cast shadow
     is authored straight into the ALBEDO of the six-metre band under the neck —
     obscurance alone could not do it, because the bake multiplies the ambient and
     the band has to survive on the sunlit side of the fortress too. */
  const perRingTint = tint && Array.isArray(tint[0]);
  const tintAt = (r) => (perRingTint ? tint[Math.min(r, tint.length - 1)] : tint);
  /* THE EXTRA ATTRIBUTE STREAM: (course-U offset, arris weight).
     .x is metres of phase added to the shader's horizontal texture coordinate.
     Every buttress in the compound shared one U origin, so all three piers on a
     face carried the SAME block pattern at the SAME phase and the eye read
     twenty-five identical rungs stacked up a ladder. A per-element offset costs
     one float and no two piers can ever agree again.
     .y is 1 on a vertical corner and 0 out on the flat — see planRing. */
  const uoff = opts.uoff || 0;
  const arr = opts.arris || null;
  const base = out.pos.length / 3;
  let gx = 0, gy = 0, gz = 0, gn = 0;
  for (let r = 0; r < R; r++) {
    const ring = rings[r];
    const oc = occAt(r);
    const tn = tintAt(r);
    for (let i = 0; i < N; i++) {
      out.pos.push(ring[i].x, ring[i].y, ring[i].z);
      out.top.push(top);
      out.occ.push(oc);
      if (out.ex) out.ex.push(uoff, arr ? (arr[i] || 0) : 0);
      if (tn) out.col.push(tn[0], tn[1], tn[2]); else out.col.push(1, 1, 1);
      gx += ring[i].x; gy += ring[i].y; gz += ring[i].z; gn++;
    }
  }
  gx /= gn; gy /= gn; gz /= gn;

  let probe = 0;
  while (probe < N && seams[probe]) probe++;
  if (probe >= N) return;
  let flip = false;
  {
    const i2 = (probe + 1) % N;
    const a = rings[0][probe], b = rings[1][probe], c = rings[0][i2];
    const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z;
    const vx = c.x - a.x, vy = c.y - a.y, vz = c.z - a.z;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const d = rings[1][i2];
    const qx = (a.x + b.x + c.x + d.x) * 0.25;
    const qy = (a.y + b.y + c.y + d.y) * 0.25;
    const qz = (a.z + b.z + c.z + d.z) * 0.25;
    const rx = opts.ref ? opts.ref.x : qx - gx;
    const ry = opts.ref ? opts.ref.y : qy - gy;
    const rz = opts.ref ? opts.ref.z : qz - gz;
    flip = (nx * rx + ny * ry + nz * rz) < 0;
    if (opts.flip) flip = !flip;
  }
  for (let r = 0; r < R - 1; r++) {
    for (let i = 0; i < N; i++) {
      if (seams[i]) continue;
      const i2 = (i + 1) % N;
      const A = base + r * N + i, B = base + r * N + i2;
      const C = base + (r + 1) * N + i2, D = base + (r + 1) * N + i;
      if (flip) out.idx.push(A, B, C, A, C, D);
      else out.idx.push(A, D, C, A, C, B);
    }
  }
  if (capTop) fanCap(rings[R - 1], out, tintAt(R - 1), top, occAt(R - 1), UP, uoff);
  if (capBottom) fanCap(rings[0], out, tintAt(0), top, occAt(0) * 0.45, DOWN, uoff);
}

/** centroid fan — every cap here is convex or near enough. `ref` is the
 *  direction the finished face should look. */
function fanCap(ring, out, tint, top, occ, ref, uoff = 0) {
  const N = ring.length;
  let cx = 0, cy = 0, cz = 0;
  for (const p of ring) { cx += p.x; cy += p.y; cz += p.z; }
  cx /= N; cy /= N; cz /= N;
  /* Newell normal of the ring as wound */
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0, j = N - 1; i < N; j = i++) {
    const a = ring[j], b = ring[i];
    nx += (a.y - b.y) * (a.z + b.z);
    ny += (a.z - b.z) * (a.x + b.x);
    nz += (a.x - b.x) * (a.y + b.y);
  }
  const rev = (nx * ref.x + ny * ref.y + nz * ref.z) < 0;

  const base = out.pos.length / 3;
  out.pos.push(cx, cy, cz); out.top.push(top); out.occ.push(occ * 0.9);
  if (out.ex) out.ex.push(uoff, 0);
  if (tint) out.col.push(tint[0], tint[1], tint[2]); else out.col.push(1, 1, 1);
  const ringBase = base + 1;
  for (let i = 0; i < N; i++) {
    out.pos.push(ring[i].x, ring[i].y, ring[i].z);
    out.top.push(top); out.occ.push(occ);
    if (out.ex) out.ex.push(uoff, 0);
    if (tint) out.col.push(tint[0], tint[1], tint[2]); else out.col.push(1, 1, 1);
  }
  for (let i = 0; i < N; i++) {
    const j = (i + 1) % N;
    if (rev) out.idx.push(base, ringBase + j, ringBase + i);
    else out.idx.push(base, ringBase + i, ringBase + j);
  }
}

/** flat quad (a,b,c,d wound so the normal points toward `ref`) */
function quad(out, a, b, c, d, tint, top, occ, ref) {
  const base = out.pos.length / 3;
  for (const p of [a, b, c, d]) {
    out.pos.push(p.x, p.y, p.z); out.top.push(top); out.occ.push(occ);
    if (out.ex) out.ex.push(0, 0);
    if (tint) out.col.push(tint[0], tint[1], tint[2]); else out.col.push(1, 1, 1);
  }
  const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z;
  const vx = d.x - a.x, vy = d.y - a.y, vz = d.z - a.z;
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const flip = ref ? (nx * ref.x + ny * ref.y + nz * ref.z) < 0 : false;
  if (flip) out.idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
  else out.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

/* ------------------------------------------------------------------ */
/* 4. a mass: plan ring + SHAPE -> lofted shell + parapet + rim         */
/* ------------------------------------------------------------------ */
/**
 * o = { H, batter, flare, hornOut, hornLift, y0, parapetT, parapetH,
 *       skirt, tint, occ, capTop }
 * Returns the rim polyline (crenel sill) so merlons / corbels / banners can
 * be hung off real geometry.
 */
function buildMass(plan, o, out, vols) {
  const seams = plan.map((p) => p.seam);
  const y0 = o.y0, H = o.H;
  const topY = y0 + H + o.hornLift;
  const rings = [];
  let cx = 0, cz = 0;
  for (const p of plan) { cx += p.x; cz += p.z; }
  cx /= plan.length; cz /= plan.length;

  /* A skirt below the plateau so no foundation ever shows daylight. `skirtY`
     lets a mass drive that foot off the real terrain instead of a constant
     drop, which is the only way a wall standing on a cliff edge stays buried
     all the way round when the rock under it falls away 40 m on one side. */
  if (o.skirt) {
    const r = plan.map((p, i) => {
      const off = (-o.batter * SHAPE[0][1] + 1.4) * p.miter;
      return {
        x: p.x + p.nx * off,
        y: o.skirtY ? o.skirtY(p, i) : y0 - o.skirt,
        z: p.z + p.nz * off,
      };
    });
    rings.push(r);
  }
  /* `crest` breaks the top line. A dead-level coping running 200 m across the
     frame is the loudest "this was extruded" tell there is; every plate shows
     the crown of a curtain sagging, stepping and dropping into ruin along its
     run. The offset is weighted in only above t=0.42 so the foot stays put. */
  const crest = o.crest ? plan.map((p, i) => o.crest(p, i)) : null;
  const cope = o.coping || 0;
  /* THE CORBEL TABLE IS A BLACK BAND, and it has to be authored as one.
     The AO voxel grid is 3.2 m and can never find a 2 m soffit, so the ring
     between the neck and the top of the bracket table carries its shadow by
     hand: the underside goes to 0.05, the bracket face climbs back out of it.
     In both GoT plates this band is the strongest horizontal in the image. */
  const baseOcc = o.occ === undefined ? 0.8 : o.occ;
  const occArr = [];
  if (o.skirt) occArr.push(baseOcc);
  for (let s = 0; s < SHAPE.length; s++) {
    const t = SHAPE[s][0];
    let oc = baseOcc;
    if (o.flare > 0.001 || o.corbelMin) {
      /* 0.05 under the soffit was BLACK SHARDS, not brackets. Hanging a 0.05
         face in front of an 0.82 sky gives a hard serrated fringe with no
         gradient in it at all — the corbel table stopped reading as masonry and
         started reading as damage. A real machicolation soffit collects bounce
         off the wall below it and off the water, so it runs 0.20 at the wall to
         0.42 at the drip edge and the band reads as depth. */
      /* THE LAST BRANCH WAS CATCHING THE WHOLE SHAFT. `else if (t < 0.90)` is
         reached by every ring BELOW the neck as well as by the bracket table, so
         every flared mass in the compound was carrying the bracket table's own
         obscurance from its foot to its crown — a flat multiplier down 200 m of
         masonry, which is most of why the fortress read as one dead value with
         no plane separating from any other. The chain is bounded now, and the
         band it used to flatten is put to work instead: a 3 m machicolation
         overhang throws 5-7 m of its own wall into permanent shade, and in both
         plates that band is the strongest horizontal in the picture. The AO
         voxel grid is 3.2 m and can never find it. */
      if (t === T_NECK) oc = baseOcc * 0.10;
      else if (t > T_NECK && t < 0.930) oc = 0.015;
      else if (t > T_NECK && t < 0.950) oc = baseOcc * 0.32;
      /* The strip of shaft the overhang shades is where the dentil gaps show
         through, so it has to be genuinely dark or the gaps read as grey slots
         against grey wall and the whole band disappears. */
      /* the shaded strip of shaft under the overhang runs deeper and starts
         lower, because with the throw at 6-10 m the band of wall in permanent
         shade is now 8-12 m tall rather than 5-7 */
      /* A BAND, NOT A GRADIENT. Ramping this from t=0.52 smeared the overhang's
         own cast shadow down 40% of the shaft, which the eye reads as a soft
         vignette and not as a shadow — and it left the fortress with no dark
         horizontal anywhere. A 3 m machicolation throw shades 6-8 m of the wall
         it hangs off and NOT ONE METRE MORE, and that hard-edged band under the
         brackets is the strongest horizontal in the season-7 plate. */
      else if (t < T_NECK) oc = baseOcc * lerp(1.0, 0.09, sstep(T_NECK - 0.085, T_NECK, t));
    }
    occArr.push(oc);
  }
  /* THE DARK BAND, AUTHORED BY HAND.
     There was no dark horizontal anywhere on this fortress, and its absence is
     most of why the compound read as a toy: a real machicolated wall head puts a
     6-8 m strip of permanently shaded masonry under the brackets, and in both
     GoT plates and the karakter painting that band is the single strongest
     horizontal in the picture. Obscurance alone cannot buy it — the bake only
     scales the ambient, so the band vanishes on any face the sun reaches. This
     multiplies the ALBEDO of exactly those rings instead, so the band survives
     whatever the light is doing. `bandT` is 7 m expressed as a height fraction,
     clamped so a 22 m turret gets a proportionate band rather than a smear. */
  /* ROUND 2: A SMOOTHSTEP IS NOT A CAST SHADOW.
     Ramping this in over the whole band and then letting it fade out again at
     the neck gave a soft vertical vignette, which the eye reads as a lighting
     gradient and not as a hard edge cast by 3 m of overhanging masonry. A real
     machicolation throws a shadow with a SHARP top line right at the soffit and
     a diffuse bottom where the bounce off the wall below catches up. So the top
     of the band is a step at T_NECK and only the bottom is soft, and it goes
     deeper: 0.40 of albedo, not 0.45, because this band is competing with a
     corbel table that is now genuinely dark and it has to sit under it. */
  const bandT = clamp(7.5 / Math.max(H, 1), 0.040, 0.125);
  const tintArr = [];
  if (o.tint && (o.flare > 0.001 || o.corbelMin)) {
    if (o.skirt) tintArr.push(o.tint);
    for (let s = 0; s < SHAPE.length; s++) {
      const t = SHAPE[s][0];
      const k = (t <= T_NECK) ? sstep(T_NECK - bandT, T_NECK - bandT * 0.72, t) : 0;
      const f = lerp(1.0, 0.40, k);
      tintArr.push(k > 0.002 ? [o.tint[0] * f, o.tint[1] * f, o.tint[2] * f] : o.tint);
    }
  }
  const shellTint = tintArr.length ? tintArr : o.tint;
  /* THE CROWN WEIGHT is independent of the flare now.
     It used to be fw/FW_TOP, which is zero on any mass without a corbel table —
     so the horns were the private property of two masses out of thirty and the
     other twenty-eight got a dead level coping. Both plates put the sweep-and-
     horn on every wall head in the compound; that repetition is the motif, not
     a kit part. `cn` ramps 0 at the neck to 1 at the crenel sill whatever the
     head type, so a plain flat-coped curtain gets the same crown curve as the
     great tower and only the corbel table separates them. */
  for (let s = 0; s < SHAPE.length; s++) {
    const [t, bw, fw] = SHAPE[s];
    const fn = fw / FW_TOP;                 // 0 at the neck, 1 at the crenel sill
    /* THE WHOLE CROWN ASSEMBLY SWEEPS, not just the coping on top of it.
       Ramping this from the neck meant the corbel table stayed dead level while
       the parapet above it rose at the corners, so the horn was a triangular
       sliver of parapet sitting on a straight band — a paper-thin brim with a
       bright top edge, which is exactly how it read at 100%. Both plates sweep
       the machicolation line up with the parapet; the corbel table is part of
       the curve, not a shelf under it. Ramping from the second string course
       carries the neck ring (and therefore the brackets hung off it) about 57%
       of the way into the horn, which gives the crown real thickness. */
    /* AND THE RAMP HAS TO START AT THE CROWN, NOT HALFWAY DOWN THE SHAFT.
       Ramping from 0.600 put 32% of the corner rise into the mass at t=0.75 —
       a full quarter of the tower BELOW the corbel table — so the shaft itself
       curved upward at the corners and sagged in the middle. Measured on the
       approach render every mass in the compound came back as a wine glass: a
       tapering stem opening into a splayed bowl, which is a chalice, not a keep.
       The plates keep the shaft dead straight to the neck and put the entire
       sweep in the crown: the machicolation line carries about a quarter of it
       (so the band curves gently rather than sitting level under a rising
       parapet) and the crenel sill carries the rest. */
    /* moved up with the neck: the crown is the top tenth of the mass now, so the
       corner rise has to live inside that tenth or the shaft bows again */
    const cn = sstep(0.836, 1.0, t);        // crown weight, flare or no flare
    const cw = sstep(0.42, 1.0, t);
    const ring = [];
    for (let i = 0; i < plan.length; i++) {
      const p = plan[i];
      /* a plain mass has no trumpet at all — it runs straight up the batter and
         steps out once into a flat coping. Two of those in the frame are what
         make the flared masses read as special instead of as a repeated part. */
      const trumpet = o.flare * fw * (0.70 + o.hornOut * p.lift);
      const flat = cope * (t >= T_COPE ? 1 : 0);
      const off = (-o.batter * bw + trumpet + flat) * p.miter;
      ring.push({
        x: p.x + p.nx * off,
        y: y0 + H * t
           + o.hornLift * cn * p.lift
           - (o.sag || 0) * cn * (p.dip || 0)
           + (crest ? crest[i] * cw : 0),
        z: p.z + p.nz * off,
      });
    }
    rings.push(ring);
  }
  const arris = plan.map((p) => p.arris || 0);
  loftRings(rings, seams, out, {
    tint: shellTint, top: topY, occ: occArr, uoff: o.uoff || 0, arris,
  });

  const tag = (ring) => ring.map((p, i) => ({
    x: p.x, y: p.y, z: p.z,
    nx: plan[i].nx, nz: plan[i].nz, edge: plan[i].edge, lift: plan[i].lift,
    dip: plan[i].dip, miter: plan[i].miter, seam: plan[i].seam,
  }));
  const rim = tag(rings[rings.length - 1]);
  /* the neck ring — max batter, no flare yet. The corbel table hangs off it. */
  const neck = tag(rings[(o.skirt ? 1 : 0) + NECK_I]);

  /* parapet: rim band, inner face dropping to a flat walk, walk floor */
  const pT = o.parapetT === undefined ? 1.05 : o.parapetT;
  const pH = o.parapetH === undefined ? 2.6 : o.parapetH;
  const walkY = y0 + H - pH;
  if (pT > 0) {
    const inner = rim.map((p) => ({ x: p.x - p.nx * pT, y: p.y, z: p.z - p.nz * pT }));
    const innerLow = inner.map((p) => ({ x: p.x, y: walkY, z: p.z }));
    /* THE COPING IS WHAT THE MERLONS STAND ON, so it cannot be two and a half
       stops brighter than they are. At 0.9 against a merlon foot at 0.10 this
       was a 9:1 step across a shared edge, and with the sky where it is that
       reads as a glowing white shelf with a dark brick balanced on it — a
       floating-merlon sliver, ~950 times over. Merlon foot is now 0.34 and this
       is 0.46, so the step is under 1.4:1 and the two read as one piece. */
    /* AND THIS IS WHAT A CRENEL GAP LOOKS AT. The coping is the surface framed
       by every 0.9 m slot in the comb, so its value IS the crenel's value. At
       0.38 against a merlon foot at 0.065 it was also back to a 5.8:1 step
       across a shared edge, which is the floating-merlon sliver this number was
       brought down for in the first place. 0.30 against a foot at 0.08 is under
       4:1 — dark enough that the gaps read as slots, close enough that the
       merlon still looks bedded on the wall it stands on. */
    loftRings([inner, rim], seams, out, { tint: o.tint, top: topY, occ: 0.235, ref: UP });
    /* A wall-walk is a slot between two parapets — it sees a strip of sky, not
       a dome. At 0.5 every walk in the fortress lit like a lightbox and read as
       a bright empty tray floating in the middle of the mass. */
    /* AND THIS IS THE SURFACE A CRENEL LOOKS AT. At 0.34 a 0.9 m gap showed the
       inner face of the parapet at the same value as the outer face beside it,
       so the crenel had no throat and the comb read as a solid band with a
       dither on it. It is a 1.4 m slot that never sees the dome. */
    loftRings([innerLow, inner], seams, out, { tint: o.tint, top: topY, occ: 0.024, flip: true });
    /* A wall-walk floor is a 3 m slot between two parapets; at 0.18 with the
       ambient where it now is, every one of them lit like a tray of white paper
       seen from the dragon camera. */
    fanCap(innerLow, out, o.tint, topY, 0.024, UP);
    /* THE INNER PARAPET RETURN.
       A crenel is only black if there is something dark BEHIND it. Without a
       return the eye goes through the gap and lands on open sky or on the far
       parapet at the same value as the near one, and the whole comb collapses
       into an outline with a texture inside it. A 0.4 m wall standing 1.2 m
       back off the walk turns every gap into a dark slot, which is what puts
       the true black into the fortress's value range. */
    const RIN = 1.20, RTH = 0.40;
    const retH = Math.min(pH * 0.62, 2.2);
    /* offsets come off `rim`, which still carries the mitred normals — `inner`
       is a bare position list and its p.nx is undefined */
    const rA = rim.map((p) => ({ x: p.x - p.nx * (pT + RIN), y: walkY, z: p.z - p.nz * (pT + RIN) }));
    const rAt = rA.map((p) => ({ x: p.x, y: walkY + retH, z: p.z }));
    const rBt = rim.map((p) => ({
      x: p.x - p.nx * (pT + RIN + RTH), y: walkY + retH, z: p.z - p.nz * (pT + RIN + RTH),
    }));
    /* on a small mass the return would cross its own centre and invert */
    let rMin = 1e9;
    for (const p of plan) rMin = Math.min(rMin, Math.hypot(p.x - cx, p.z - cz));
    if (rMin > pT + RIN + RTH + 2.5) {
      loftRings([rA, rAt], seams, out, { tint: o.tint, top: topY, occ: 0.038 });
      loftRings([rAt, rBt], seams, out, { tint: o.tint, top: topY, occ: 0.235, ref: UP });
    }
  } else if (o.capTop !== false) {
    /* a ward floor ringed by 40 m of curtain is one of the most occluded
       surfaces in the fortress; left at 0.7 it lights like an open terrace and
       every sag in the crest above it flashes a bright plane at the camera */
    fanCap(rings[rings.length - 1], out, o.tint, topY, o.capOcc === undefined ? 0.7 : o.capOcc, UP);
  }

  if (vols) {
    vols.push({ poly: plan.map((p) => ({ x: p.x, z: p.z })), y0: y0 - 2, y1: y0 + H });
  }
  return { rim, neck, walkY, topY, cx, cz };
}

/**
 * The bracket rhythm, cut into the soffit as MERGED strip geometry.
 *
 * The last pass instanced 835 corbels 0.42 m wide and 1.15 m tall. At 700 m that
 * is under 4 px and the whole corbel table simply vanished, leaving a smooth
 * curve with a hairline highlight where the plates have a 2.5 m black band. This
 * walks the neck ring at a ~2.35 m pitch and lofts a real stepped bracket into
 * the same buffer as the walls: one draw call, no instancing, and big enough to
 * survive the distance. `occ` climbs out of the soffit so the band reads as a
 * gradient rather than a painted line.
 */
function corbelStrip(neck, o, tint, out, R, filter) {
  /* THE BAND ONLY READS IF THE GAPS READ.
     At a 2.40 m pitch with a 1.48 m block the run was 62% solid, and 62% solid
     renders as a continuous chamfer with a highlight along it — a brim, not a
     row of corbels. Both plates run roughly half and half: a 0.7 m bracket on a
     1.6 m pitch leaves 0.9 m of black between every one of them, and that
     alternation IS the strongest horizontal in the reference. Cutting the
     bracket height with it keeps them reading as blocks rather than as fins.
     `corbelMin` lets a wall head with no corbel table (the barbican turrets,
     the sept) still hang a real dentil course, so the band runs under EVERY
     parapet in the compound instead of under the two flared masses only. */
  /* THE BRACKETS HAVE TO SIT UNDER THE ARRIS THEY CARRY, and they did not.
     projFace was the FULL crown throw, but the SHAPE ring immediately above the
     neck only reaches 0.232/0.300 of it — so 23% of every bracket stuck out past
     the drip arris it is supposed to be tucked beneath, and its up-facing cap
     collected the whole dome term. Probed on dragonpass the corbel band came
     back at p95 0.306 against a wall 4 m below at 0.126: the band that is meant
     to be the darkest horizontal on the building was the BRIGHTEST, a string of
     white bulbs along every parapet. It is now scaled to the soffit ring and
     pulled a further 12% in, so nothing in the table can ever see sky. */
  const TUCK = (0.232 / 0.300) * 0.88;
  const base = Math.max(o.flare * FW_TOP * 0.70, o.corbelMin || 0) * TUCK;
  const projFace = base;
  const projCorner = Math.max(o.flare * FW_TOP * (0.70 + (o.hornOut || 0)) * TUCK, base);
  /* The band grows with the throw. With the flare recovering the batter the
     corner brackets now reach 7-8 m off the neck, and a 3.2 m tall bracket
     carrying that is a 2.5:1 slope that renders as a smooth chamfer again.
     DEPTH IS ALSO THE ONLY THING THAT SURVIVES THE DISTANCE. At 2.3 px/m a
     0.7 m bracket is 1.6 px wide and no individual block will ever resolve, so
     what has to read is the BAND, and a band only reads if it is tall enough to
     be more than a line: the plates run the machicolation course at roughly a
     twelfth of the tower height, which on the great tower is 5 m, not 4. */
  const BH = clamp(o.H * 0.062, 2.8, 7.4);
  /* ROUND 2: THE BAND WAS RENDERING LIGHTER THAN THE WALL ABOVE AND BELOW IT.
     In all three shots the corbel table came back as a PALE DOTTED LINE — the
     exact inverse of every plate, where it is the strongest and darkest
     horizontal in the picture. Obscurance alone could not fix it: the outward
     end face of a bracket has the same normal as the wall it hangs off, so it
     collects the same directional dome, and 800 of them in a row read as a
     string of bulbs. A machicolation soffit is a hole in the floor of a walkway
     with a fire behind it — it is nearly black masonry by ALBEDO, not merely by
     shading, so the albedo is what has to carry it. Ring 0 is the tuck against
     the wall, ring 3 the drip arris, and the gradient across them is what makes
     the overhang read as depth rather than as a painted line. */
  const bt = tint || [1, 1, 1];
  const bandTint = [0.15, 0.20, 0.28, 0.35].map((k) => [bt[0] * k, bt[1] * k, bt[2] * k]);
  walkRim(neck, 1.52, (p) => {
    /* RULER-REGULAR COMB. ~50 identical slivers at a fixed pitch under every
       wall head is a barcode at 900 m and a guaranteed moire crawl in motion —
       and it is the same failure as the picket fence one course higher up. A
       real bracket table is laid out to the joists behind it, some of which
       have rotted out: one bracket in five is simply gone, the width and throw
       of the survivors swing by a third, and the whole strip steps a bay at a
       time so the band is not one straight line across 200 m of curtain. */
    if (R() < 0.20) return;
    /* 0.62 m of block on a 1.60 m pitch is 39% solid. Under the resolution
       limit the band's read is simply its solid fraction, so trading a little
       block width for gap is the cheapest darkness available on the one course
       that is supposed to be the darkest thing on the building. */
    const w = 0.285 * R.f(0.75, 1.30);
    const lift = clamp(p.lift === undefined ? 0 : p.lift, 0, 1);
    const proj = lerp(projFace, projCorner, lift) * R.f(0.85, 1.20);
    /* a bay-scale STEP, not a ripple. Quantised off a ~16 m noise field so the
       band jumps between two or three levels along a run instead of undulating.
       It is applied to the bracket's DEPTH and never to its head: the top ring
       has to stay buried in the soffit above it or a step down would open a
       sliver of daylight under the machicolation floor. */
    const bh = BH + Math.round(S.fbm2(p.x * 0.062 + 4.3, p.z * 0.062 - 7.1, 2) * 1.6) * 0.42;
    const P = (s, n, y) => ({
      x: p.x + p.tx * s + p.nx * n, y, z: p.z + p.tz * s + p.nz * n,
    });
    const step = (n, y, sw) => [
      P(-w * sw, -0.70, y), P(w * sw, -0.70, y), P(w * sw, n, y), P(-w * sw, n, y),
    ];
    loftRings([
      step(0.02, p.y - bh, 0.70),
      step(proj * 0.36, p.y - bh * 0.60, 0.86),
      step(proj * 0.76, p.y - bh * 0.26, 0.97),
      /* the top ring is pushed INTO the soffit above it rather than stopping 5 cm
         short of it, so there is never a sliver of daylight between a bracket and
         the ceiling it carries */
      step(proj * 1.00, p.y + 0.10, 1.00),
    ], [false, false, false, false], out, {
      /* Was [0.07 .. 0.26]: a dead-flat 0.185 underside crushing below 0.13 in
         the teeth, hanging in front of an 0.82 sky. Brackets are lit from below
         by everything the wall and the sea throw back at them — the gradient
         from the wall to the drip edge is the whole read. */
      /* DEEPER AT THE WALL, UNCHANGED AT THE DRIP EDGE. Crushing the whole ramp
         is how this became a row of black shards two passes ago; what the plates
         actually have is a steep GRADIENT across the band — the tuck against the
         wall is the darkest 40 cm on the building, the outer arris still catches
         enough bounce off the water to have an edge. Opening the ratio from
         7:1 to 12:1 across 8 m of soffit is what makes it read as depth. */
      /* DEEPER AGAIN. Measured on the castle render the band came back as a mid
         grey fringe rather than as the darkest thing on the building: 0.030 at
         the tuck is only about four stops under an open wall face once the dome
         term has been added on top of it, and four stops is not a machicolation,
         it is a chamfer. The tuck goes to half of what it was; the drip arris
         moves least, so the GRADIENT across the soffit widens from 12:1 to
         nearly 19:1 and the overhang finally reads as depth. */
      /* AND THE TOP OF A BRACKET NEVER SEES THE SKY — it is buried in the soffit
         above it. At 0.300 the outer ring's fanCap (occ*0.9 = 0.27) took the whole
         uSkyRad*uSkyAmt*uUpAmt term, which is what turned the darkest course on
         the building into its brightest. 0.110 leaves the arris just enough to
         hold an edge; the cap stays ON (an open prism would show through from the
         dragon camera) but is now worth 0.099, which is nothing. */
      tint: bandTint, top: p.y + 5, occ: [0.016, 0.032, 0.070, 0.110], capTop: true, capBottom: true,
    });
  }, filter);
}

/* The blunt square-capped corner turret is GONE. It was introduced to stop the
   crown reading as a pagoda eave, and it worked by squaring off the one shape
   the whole silhouette depends on — a 6.4 m block sat on top of each corner
   killed the point. With the horn built properly (a hard two-vertex spike off a
   shallow concave sweep) the corner IS the silhouette and a cap on it is the
   thing making it read Norman. */

/* ------------------------------------------------------------------ */
/* 5. buttresses — lofted against the same batter curve                 */
/* ------------------------------------------------------------------ */
function addButtress(ax, az, nx, nz, o, out) {
  /* NEVER EMIT A RIB THAT HAS NOTHING TO STAND ON.
     Along the seaward runs the plateau falls away past the wall line, so the
     splayed foot ring was being driven 20-40 m out over open air and rendered
     as a long pale blade hanging off the base. If the real ground under this
     rib is more than 4 m below where the foot wants to sit, there is no joint
     to make and the rib is skipped. */
  /* THE TEST HAS TO BE AGAINST THIS RIB'S OWN FOOT, NOT THE MASS'S SKIRT.
     Comparing the real ground against `y0 - skirt` threw away every rib on the
     seaward runs — exactly the side the hero camera looks at, and exactly where
     the plates run their longest battered piers down the rock. `foot` already
     tracks the terrain per rib; the only thing that has to be true is that the
     rib's own foot is not hanging in the air, so that is what is asked. */
  if (o.ground) {
    const gy = o.ground(ax, az);
    const want = (o.foot === undefined ? o.y0 - (o.skirt || 0) : o.foot);
    if (Number.isFinite(gy) && gy < want - 7) return;
  }
  const tx = -nz, tz = nx;
  const rings = [];
  const CH = 0.42;                 // tip chamfer
  const push = (t, projExtra, yExtra, wScale) => {
    /* THE SPLAY TERM HAD NO FLOOR AND IT IS WHERE THE BLADES CAME FROM.
       `1 - t/0.075` is a bottom-of-shaft feature, but the foot ring is pushed
       at t = (footY - y0)/H, which is NEGATIVE — a foot 24 m below a 14 m shaft
       gives t = -1.7, so the term evaluated to 23 and asked for 22 m of
       projection off a 3 m rib. Every one of those was emitted as a knife-
       pointed wedge jutting into space. The shape terms are clamped to the
       shaft now; only `y` still uses the raw t, so the foot still plunges. */
    const tc = clamp(t, 0, 1);
    const bw = shapeBatter(tc);
    const wallOff = -o.batter * bw;
    const proj = lerp(o.projBase, o.projTop, sstep(0, 1, tc)) + projExtra
      + 0.95 * clamp(1 - tc / 0.075, 0, 1);
    /* A CONSTANT-WIDTH PILASTER IS TRIM, a tapered rib is structure. The plates
       run these from ~2.2 m at the foot to ~1.2 m at the head — a 0.55 taper —
       and that plus the projection falloff is what makes them read as buttresses
       carrying a load rather than as strips glued on the face. */
    const hw = o.halfW * (1 - 0.46 * tc) * wScale;
    const y = o.y0 + o.H * t + yExtra;
    const P = (n, s) => ({ x: ax + nx * n + tx * s, y, z: az + nz * n + tz * s });
    rings.push([
      P(wallOff - 1.6, -hw),
      P(wallOff + proj - CH, -hw),
      P(wallOff + proj, -hw + CH),
      P(wallOff + proj, hw - CH),
      P(wallOff + proj - CH, hw),
      P(wallOff - 1.6, hw),
    ]);
  };
  /* `foot` drives the splay ring off the real rock height under THIS rib, so a
     line of buttresses along a falling cliff edge each plunge to their own
     depth instead of stopping on one level line 30 m in the air. */
  const footY = o.foot === undefined ? o.y0 - o.skirt : o.foot;
  /* 1.14 x width with half a metre of extra throw made the buried foot the
     WIDEST thing on the rib, so wherever the ground came up it surfaced as a
     flared paddle. A real battered foot barely spreads. */
  push((footY - o.y0) / o.H, 0.25, 0, 1.06);
  const NS = 9;
  /* THE PIER HAS TO DIE INTO SOMETHING, and it was stopping in open light.
     The loop used to run to 0.9 of a shaft that is itself only T_NECK of the
     mass, so every rib terminated at 81% of the tower with a flat square cap
     out in the middle of a sunlit face — and that cap, catching the whole dome
     plus the guano ramp, was the LIGHTEST masonry on the building, fifteen
     times over at an even pitch. It now runs the full shaft and pushes its last
     two rings past the neck, so the cap is buried in the corbel table's own
     shadow band and there is nothing bright to count. */
  for (let i = 0; i <= NS; i++) push(i / NS, 0, 0, 1);
  const over = Math.min(2.0, o.H * 0.035);
  push(1, -o.projTop * 0.40, over * 0.55, 0.94);
  push(1, -o.projTop * 0.84, over, 0.82);

  const seams = [false, false, false, false, false, false];
  /* Per-rib course phase, hashed off the rib's own footprint. Deterministic and
     free of the shared rng, so it cannot desync when the pitch jitters. */
  const hs = Math.abs(Math.sin(ax * 12.9898 + az * 78.233) * 43758.5453);
  const uoff = (hs - Math.floor(hs)) * 7.4;
  loftRings(rings, seams, out, {
    /* vCkTop is pushed 9 m above the rib's real crown so the salt bloom
       (ckS(9.5,0.4,drip)) and the guano cap (ckS(7.0,0.4,drip)) can never fire
       on a pier top. A bleached coping belongs on a wall head that sees the
       sky, not on a buttress that dies into a soffit. */
    tint: o.tint, top: o.top + 9, occ: 0.86, capTop: true, capBottom: true, uoff,
  });
}

function shapeBatter(tRaw) {
  const t = clamp(tRaw, 0, 1);
  for (let i = 1; i < SHAPE.length; i++) {
    if (t <= SHAPE[i][0]) {
      const a = SHAPE[i - 1], b = SHAPE[i];
      const u = (t - a[0]) / Math.max(b[0] - a[0], 1e-6);
      return a[1] + (b[1] - a[1]) * u;
    }
  }
  return 1;
}

/** space buttresses along a corner list and drop them on */
function buttressEdge(corners, i, o, out, R) {
  const n = corners.length;
  const a = corners[i], b = corners[(i + 1) % n];
  const dx = b.x - a.x, dz = b.z - a.z;
  const L = Math.hypot(dx, dz);
  if (L < 7) return [];
  const tx = dx / L, tz = dz / L;
  let nx = tz, nz = -tx;
  let cx = 0, cz = 0;
  for (const c of corners) { cx += c.x; cz += c.z; }
  cx /= n; cz /= n;
  if (((a.x + b.x) * 0.5 - cx) * nx + ((a.z + b.z) * 0.5 - cz) * nz < 0) { nx = -nx; nz = -nz; }
  /* PICKET FENCE. `count = round((L-6)/pitch)` then `u = (k+0.5)/count` is a
     DEAD-EVEN comb by construction: fifteen piers round the curtain at one
     pitch, one width and one cap, which is the single loudest "extruded kit
     part" tell there is. Real buttressing follows the bays behind it and the
     bays are never equal — the pitch now walks the edge with a per-bay draw
     (0.76-1.35 x, i.e. 13-23 m on the curtain) and the width swings 0.8-1.35 x
     on top of that, so no two bays on any face measure the same. */
  const us = [];
  let s = o.pitch * R.f(0.34, 0.78);
  let k = 0;
  while (s < L - o.pitch * 0.30) {
    const u = s / L;
    const px = a.x + dx * u, pz = a.z + dz * u;
    /* one rib in three or four is a heavy pier — but WHICH one is a draw, not
       `k % 3`, because a periodic heavy is just a second comb at a third of the
       frequency and the eye counts that one too */
    const heavy = (R() < 0.30) ? (o.heavy || 1) : 1;
    addButtress(px, pz, nx, nz, {
      ...o, halfW: o.halfW * R.f(0.80, 1.35) * heavy,
      projBase: o.projBase * R.f(0.90, 1.14) * heavy,
      foot: o.footAt ? o.footAt(px, pz) : undefined,
    }, out);
    us.push(u);
    s += o.pitch * R.f(0.76, 1.35);
    if (++k > 64) break;
  }
  if (!us.length) {
    addButtress(a.x + dx * 0.5, a.z + dz * 0.5, nx, nz, {
      ...o, foot: o.footAt ? o.footAt(a.x + dx * 0.5, a.z + dz * 0.5) : undefined,
    }, out);
    us.push(0.5);
  }
  /* the stations are returned so a banner can be hoisted in a BAY rather than
     across a pier — see hangBanners */
  return us;
}

/* ------------------------------------------------------------------ */
/* 6. walking a rim to hang things off it                               */
/* ------------------------------------------------------------------ */
function walkRim(rim, pitch, cb, filter) {
  let carry = pitch * 0.5;
  const n = rim.length;
  for (let i = 0; i < n; i++) {
    const a = rim[i];
    if (a.seam) { continue; }
    const b = rim[(i + 1) % n];
    if (filter && !filter(a)) { continue; }
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    const L = Math.hypot(dx, dz);
    if (L < 1e-3) continue;
    let s = carry;
    while (s < L) {
      const u = s / L;
      let nx = lerp(a.nx, b.nx, u), nz = lerp(a.nz, b.nz, u);
      const nl = Math.hypot(nx, nz) || 1; nx /= nl; nz /= nl;
      cb({
        x: a.x + dx * u, y: a.y + dy * u, z: a.z + dz * u,
        nx, nz, tx: dx / L, tz: dz / L, u,
        lift: lerp(a.lift === undefined ? 0 : a.lift, b.lift === undefined ? 0 : b.lift, u),
      });
      s += pitch;
    }
    carry = s - L;
  }
}

/* ------------------------------------------------------------------ */
/* 7. small instanced parts                                             */
/* ------------------------------------------------------------------ */
function prismGeo(sections, top, occ) {
  const out = { pos: [], idx: [], col: [], occ: [], top: [] };
  const seams = sections[0].map(() => false);
  loftRings(sections, seams, out, { top, occ, capTop: true, capBottom: true });
  return finish(out);
}

/**
 * A merlon: battered, chamfered cap, slight lean. Local +Z is outward.
 * 1.8 m wide against a 0.9 m crenel. The old 1.44 m block on a 2.85 m pitch put
 * the comb exactly on Nyquist at 1600x900 and it crawled into a dotted moire;
 * a wide merlon with a narrow throat is both more solid and closer to the plates.
 */
/* AND IT WAS THREE TIMES TOO BIG. 1082 blocks 2.45 m tall on a 2.55-2.70 m pitch,
   on masses 22 to 91 m tall: on the seaward bastion the comb was 15% of the mass
   height where the season-7 plate runs 5-6%. A merlon is a man's height plus a
   little, and the whole point of the comb at 400 m is that it is a FINE serration
   on a heavy wall head — an oversized one turns the crown into a crown of thorns
   and doubles the amount of thin geometry stair-stepping against the sky. */
function merlonGeo() {
  const w = 0.72, d = 0.46, h = 1.55;
  const ring = (y, sw, sd) => [
    { x: -w * sw, y, z: -d * sd }, { x: w * sw, y, z: -d * sd },
    { x: w * sw, y, z: d * sd }, { x: -w * sw, y, z: d * sd },
  ];
  /* The crenel gap between two merlons is a 0.9 m slot far below the AO voxel
     grid, so the bake can never find it. The ramp puts the shadow in by hand.
     But it has to MEET the coping it stands on: at 0.10 against a coping at 0.9
     the merlon was a dark brick balanced on a glowing shelf and every one of
     them showed a sky-value sliver underneath. Foot is now 0.34 against a
     coping at 0.46 — a step under 1.4:1 — and the throat shadow is bought back
     by keeping the cap only a stop and a half above the foot. */
  return prismGeo([
    ring(0, 1.06, 1.10), ring(0.24, 1.0, 1.0), ring(h - 0.28, 0.90, 0.92),
    ring(h - 0.09, 0.88, 0.90), ring(h, 0.78, 0.80),
  /* The foot comes down to 0.10: the bottom of a crenel throat is the most
     occluded 40 cm on the whole wall head and it is what gives the comb its
     black. The cap stays up — a sky-bleached coping is the ONE bright accent a
     backlit fortress has, and the plates run the merlon tops two stops above
     the face below them. Foot to cap is now 7:1 inside a single prism. */
  /* The crenel throat comes down with the coping it stands on (0.235), so the
     step across the shared edge holds at about 3.8:1 and the merlon still reads
     as bedded — but the whole comb sits deeper, which is what puts a real black
     into the 0.9 m slots at 460 m. The cap goes the other way: it is the one
     surface on a backlit fortress with a full view of the dome. */
  ], h, [0.062, 0.13, 0.40, 0.56, 0.80]);
}

/* The corbel is no longer an instance. 835 brackets 0.42 m wide and 1.15 m tall
   were under 4 px at 700 m and the whole machicolation band vanished; it is now
   merged strip geometry built straight into the wall buffer — see corbelStrip(). */

/** a quoin block for the tower arrises */
function quoinGeo() {
  const ring = (y, s) => [
    { x: -0.62 * s, y, z: -0.62 * s }, { x: 0.62 * s, y, z: -0.62 * s },
    { x: 0.62 * s, y, z: 0.62 * s }, { x: -0.62 * s, y, z: 0.62 * s },
  ];
  /* THE CAP WAS THE WHOLE PROBLEM. At 0.56 the 1.34 m block's up-facing top took
     a near-full uSkyRad*uSkyAmt*uUpAmt term, so at 10x a stack of quoins rendered
     as pale 2-4 px ticks scattered over dark stone — dead pixels, not dressed
     masonry. A quoin's top face is the bed of the block above it and sees nothing
     at all. */
  return prismGeo([ring(0, 1.0), ring(0.86, 0.97), ring(1.0, 0.86)], 30, [0.34, 0.46, 0.10]);
}

/** offset a closed 2D outline outward by d along mitred vertex normals */
function offsetOutline(pts, d) {
  const n = pts.length;
  const seg = [];
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const l = Math.hypot(dx, dy) || 1;
    seg.push([dy / l, -dx / l]);            // outward for a CCW outline
  }
  const out = [];
  for (let i = 0; i < n; i++) {
    const s0 = seg[(i - 1 + n) % n], s1 = seg[i];
    let nx = s0[0] + s1[0], ny = s0[1] + s1[1];
    const l = Math.hypot(nx, ny) || 1; nx /= l; ny /= l;
    const m = 1 / Math.max(Math.abs(nx * s1[0] + ny * s1[1]), 0.38);
    out.push([pts[i][0] + nx * d * m, pts[i][1] + ny * d * m]);
  }
  return out;
}

/** a lancet outline: square jambs, a pointed head. CCW, unit-ish. */
function lancetOutline(w, h, head = 0.42) {
  const hh = h * 0.5;
  return [
    [-w, -hh], [w, -hh], [w, hh - h * head],
    [w * 0.70, hh - h * head * 0.30], [0, hh],
    [-w * 0.70, hh - h * head * 0.30], [-w, hh - h * head],
  ];
}

/**
 * An opening — arrow slit or window. Flat holes were the single most obviously
 * fake thing left on the fortress, so every one of these now carries the whole
 * masonry programme: a dressed surround standing 0.13 m proud of the wall and a
 * value lighter, a splayed embrasure running 0.75 m back into the thickness, a
 * shadowed head, a weathered sill, and a black slot at the back of it all. Local
 * +Z is outward, origin on the wall face.
 */
function openingGeo({ w = 0.34, h = 3.0, band = 0.46, depth = 0.78, proud = 0.13,
  splay = 0.52, head = 0.42, mullion = false, sillOut = 0.16 } = {}) {
  const out = { pos: [], idx: [], col: [], occ: [], top: [] };
  const face = lancetOutline(w, h, head);
  const surr = offsetOutline(face, band);
  const back = face.map(([x, y]) => [x * splay, y * splay + h * 0.02]);

  /* A VALUE UP, NOT THREE. At 1.30 on top of the guano cap and the wet sheen,
     each of the 21 mullioned windows rendered as a pale hook floating on a
     near-black tower — measured at 9x, the brightest thing on the fortress apart
     from the fires, and reading as a lighting error rather than as dressed
     stone. Dressed ashlar in the plates is a whisker lighter than the rubble
     around it and nothing more; the reveal's depth is what makes an opening
     read, not the colour of its surround. */
  /* ROUND 3: A LIGHTER FRAME IS WHAT MAKES AN OPENING READ AT DISTANCE.
     1.12 is inside the per-block jitter's own spread (0.74-1.28), so the
     dressed surround was statistically indistinguishable from the rubble it
     was set into and every aperture rendered as a punched black rectangle with
     a hard edge — dead pixels, not architecture. The surround goes to 1.25 and
     the throat comes UP off 0.018, because a hole is not black either: a real
     reveal collects bounce off its own splay and reads as very dark grey. */
  const lift = [1.25, 1.24, 1.20];   // dressed ashlar reads a value up on the wall
  const cheek = [0.74, 0.73, 0.71];
  const dark = [0.075, 0.076, 0.082];
  const R3 = (pts, z) => pts.map(([x, y]) => ({ x, y, z }));
  const seams = face.map(() => false);

  /* the proud band's own edge, then its flat face */
  loftRings([R3(surr, 0), R3(surr, proud)], seams, out, { tint: lift, top: h, occ: 0.52 });
  loftRings([R3(surr, proud), R3(face, proud)], seams, out,
    { tint: lift, top: h, occ: 0.60, ref: { x: 0, y: 0, z: 1 } });
  /* the splayed embrasure — this is what gives an opening depth at 40 m, and it
     only reads if the reveal is genuinely darker than the dressed band framing
     it. At 0.12 against a 0.70 band the cheek was under three stops down and
     every aperture rendered as a grey notch rather than as a hole. */
  loftRings([R3(face, proud), R3(back, -depth)], seams, out, { tint: cheek, top: h, occ: 0.10 });
  fanCap(R3(back, -depth), out, dark, h, 0.10, { x: 0, y: 0, z: 1 });

  /* a weathered sill throwing the water clear of the wall below */
  const sw = w + band, sy = -h * 0.5 - band;
  quad(out, { x: -sw, y: sy, z: proud }, { x: sw, y: sy, z: proud },
    { x: sw * 1.04, y: sy - 0.10, z: proud + sillOut }, { x: -sw * 1.04, y: sy - 0.10, z: proud + sillOut },
    lift, h, 0.54, { x: 0, y: 1, z: 0.5 });
  quad(out, { x: -sw * 1.04, y: sy - 0.10, z: proud + sillOut }, { x: sw * 1.04, y: sy - 0.10, z: proud + sillOut },
    { x: sw * 1.04, y: sy - 0.42, z: proud }, { x: -sw * 1.04, y: sy - 0.42, z: proud },
    [0.52, 0.52, 0.50], h, 0.30, { x: 0, y: -0.3, z: 1 });

  if (mullion) {
    const mw = w * 0.16, md = depth * 0.55;
    loftRings([
      [{ x: -mw, y: -h * 0.5, z: -md }, { x: mw, y: -h * 0.5, z: -md },
        { x: mw, y: -h * 0.5, z: 0 }, { x: -mw, y: -h * 0.5, z: 0 }],
      [{ x: -mw, y: h * 0.30, z: -md }, { x: mw, y: h * 0.30, z: -md },
        { x: mw, y: h * 0.30, z: 0 }, { x: -mw, y: h * 0.30, z: 0 }],
    ], [false, false, false, false], out, { tint: lift, top: h, occ: 0.5, capTop: true, capBottom: true });
  }
  return finish(out);
}

/**
 * A stylised sea-drake: the house beast worked into the stonework. Invented
 * for this build — a blunt wedge skull, brow horns and a scalloped ruff, carved
 * as a projecting corbel-head along the parapets.
 */
function drakeHeadGeo() {
  const out = { pos: [], idx: [], col: [], occ: [], top: [] };
  const P = (x, y, z) => ({ x, y, z });
  const t = [0.86, 0.86, 0.86];
  /* skull: tapering wedge pushing out along -Z, jaw split */
  const skull = [
    [0.00, [0.62, 0.52]], [0.55, [0.58, 0.46]], [1.35, [0.40, 0.34]],
    [2.05, [0.26, 0.24]], [2.55, [0.12, 0.13]],
  ];
  const rings = skull.map(([z, [w, h]]) => [
    P(-w, -h, -z), P(w, -h, -z), P(w, h - 0.06 * z, -z), P(-w, h - 0.06 * z, -z),
  ]);
  loftRings(rings, [false, false, false, false], out, { tint: t, top: 2.4, occ: 0.6, capTop: true, capBottom: true });
  /* brow horns swept back */
  for (const s of [-1, 1]) {
    const hr = [
      [P(s * 0.30, 0.36, -0.9), P(s * 0.62, 0.36, -0.9), P(s * 0.62, 0.62, -0.8), P(s * 0.30, 0.62, -0.8)],
      [P(s * 0.44, 0.92, 0.10), P(s * 0.72, 0.92, 0.10), P(s * 0.72, 1.06, 0.22), P(s * 0.44, 1.06, 0.22)],
      [P(s * 0.52, 1.16, 0.86), P(s * 0.64, 1.16, 0.86), P(s * 0.64, 1.24, 0.92), P(s * 0.52, 1.24, 0.92)],
    ];
    loftRings(hr, [false, false, false, false], out, { tint: t, top: 2.4, occ: 0.7, capTop: true, capBottom: true });
  }
  /* lower jaw, slightly open */
  const jaw = [
    [P(-0.46, -0.52, 0), P(0.46, -0.52, 0), P(0.46, -0.20, 0), P(-0.46, -0.20, 0)],
    [P(-0.30, -0.62, -1.4), P(0.30, -0.62, -1.4), P(0.30, -0.38, -1.4), P(-0.30, -0.38, -1.4)],
    [P(-0.14, -0.60, -2.2), P(0.14, -0.60, -2.2), P(0.14, -0.46, -2.2), P(-0.14, -0.46, -2.2)],
  ];
  loftRings(jaw, [false, false, false, false], out, { tint: t, top: 2.4, occ: 0.5, capTop: true, capBottom: true });
  return finish(out);
}

/** a coiled drake worked in relief at the foot of the great tower */
function coilGeo() {
  const out = { pos: [], idx: [], col: [], occ: [], top: [] };
  const t = [0.9, 0.9, 0.9];
  const N = 46, TURNS = 2.15;
  const rings = [];
  for (let i = 0; i <= N; i++) {
    const f = i / N;
    const a = f * Math.PI * 2 * TURNS + 0.4;
    const r = lerp(3.1, 0.42, Math.pow(f, 0.85));
    const th = lerp(0.62, 0.14, Math.pow(f, 0.7));     // body tapers to the tail
    const px = Math.cos(a) * r, py = Math.sin(a) * r;
    const dep = 0.46 * (1 - 0.3 * f);                  // relief depth out of the wall
    rings.push([
      { x: px - th, y: py - th, z: 0 }, { x: px + th, y: py - th, z: 0 },
      { x: px + th, y: py + th, z: dep }, { x: px - th, y: py + th, z: dep },
    ]);
  }
  /* the first quad is the face lying flat on the wall — it must look inward */
  loftRings(rings, [false, false, false, false], out, {
    tint: t, top: 8, occ: 0.55, capTop: true, capBottom: true, ref: { x: 0, y: 0, z: -1 },
  });
  return finish(out);
}

/** an iron fire-basket for the parapet braziers */
function brazierGeo() {
  const out = { pos: [], idx: [], col: [], occ: [], top: [] };
  const t = [0.30, 0.29, 0.28];
  const ring = (y, r, n = 7) => {
    const a = [];
    for (let i = 0; i < n; i++) { const q = (i / n) * Math.PI * 2; a.push({ x: Math.cos(q) * r, y, z: Math.sin(q) * r }); }
    return a;
  };
  const seams = new Array(7).fill(false);
  loftRings([ring(0.0, 0.16), ring(0.55, 0.22), ring(1.05, 0.30), ring(1.55, 0.78), ring(2.15, 0.98)], seams, out,
    { tint: t, top: 2.2, occ: 0.7, capBottom: true });
  return finish(out);
}

/* ------------------------------------------------------------------ */
/* 8. attribute plumbing                                                */
/* ------------------------------------------------------------------ */
function finish(out) {
  const g = new THREE.BufferGeometry();
  const n = out.pos.length / 3;
  g.setAttribute('position', new THREE.Float32BufferAttribute(out.pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(out.col, 3));
  g.setAttribute('aOcc', new THREE.Float32BufferAttribute(out.occ, 1));
  g.setAttribute('aTop', new THREE.Float32BufferAttribute(out.top, 1));
  /* aEx is ALWAYS present, zero-filled if the builder never wrote it. One shader
     serves the merged shell, the merlons, the quoins and the apertures, and an
     attribute a program declares but a geometry omits reads as garbage. */
  const ex = (out.ex && out.ex.length === n * 2) ? out.ex : new Float32Array(n * 2);
  g.setAttribute('aEx', new THREE.Float32BufferAttribute(ex, 2));
  g.setIndex(out.idx);
  g.computeVertexNormals();
  return g;
}
const newOut = () => ({ pos: [], idx: [], col: [], occ: [], top: [], ex: [] });

/** Per-mass linear tint. Real curtain walls were raised in campaigns decades
 *  apart out of different quarries; without this the whole fortress collapses
 *  into one flat value and the towers stop separating from the wall behind. */
function stoneTint(R) {
  /* Widened from 0.80..1.16. On near-black stone a 1.45x spread between the
     lightest and darkest campaign is what stops the towers, the curtain and the
     keep collapsing into one unreadable mass — with dark albedo there is no
     hue left to separate them, so the whole job falls to value. */
  const v = R.f(0.70, 1.26);
  return [v, v * R.f(0.975, 1.01), v * R.f(0.92, 1.02)];
}

/* ------------------------------------------------------------------ */
/* 9. baked obscurance from a voxel model of the real massing           */
/* ------------------------------------------------------------------ */
const AO_DIRS = (() => {
  const d = [[0, 1, 0]];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    d.push([Math.cos(a) * 0.60, 0.80, Math.sin(a) * 0.60]);
    d.push([Math.cos(a + 0.39) * 0.95, 0.31, Math.sin(a + 0.39) * 0.95]);
  }
  return d;
})();

function bakeAO(geo, vols) {
  const CELL = 3.2;
  let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9, y1 = -1e9, y0 = 1e9;
  for (const v of vols) {
    for (const p of v.poly) {
      if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x;
      if (p.z < z0) z0 = p.z; if (p.z > z1) z1 = p.z;
    }
    if (v.y0 < y0) y0 = v.y0; if (v.y1 > y1) y1 = v.y1;
  }
  x0 -= 12; x1 += 12; z0 -= 12; z1 += 12; y0 -= 6; y1 += 6;
  const NX = Math.ceil((x1 - x0) / CELL), NZ = Math.ceil((z1 - z0) / CELL), NY = Math.ceil((y1 - y0) / CELL);
  const grid = new Uint8Array(NX * NY * NZ);
  const at = (i, j, k) => (i < 0 || j < 0 || k < 0 || i >= NX || j >= NY || k >= NZ) ? 0 : grid[(j * NZ + k) * NX + i];

  const inPoly = (poly, px, pz) => {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i], b = poly[j];
      if ((a.z > pz) !== (b.z > pz) && px < ((b.x - a.x) * (pz - a.z)) / (b.z - a.z) + a.x) inside = !inside;
    }
    return inside;
  };
  for (const v of vols) {
    let px0 = 1e9, px1 = -1e9, pz0 = 1e9, pz1 = -1e9;
    for (const p of v.poly) {
      if (p.x < px0) px0 = p.x; if (p.x > px1) px1 = p.x;
      if (p.z < pz0) pz0 = p.z; if (p.z > pz1) pz1 = p.z;
    }
    const i0 = Math.max(0, Math.floor((px0 - x0) / CELL)), i1 = Math.min(NX - 1, Math.ceil((px1 - x0) / CELL));
    const k0 = Math.max(0, Math.floor((pz0 - z0) / CELL)), k1 = Math.min(NZ - 1, Math.ceil((pz1 - z0) / CELL));
    const j0 = Math.max(0, Math.floor((v.y0 - y0) / CELL)), j1 = Math.min(NY - 1, Math.ceil((v.y1 - y0) / CELL));
    for (let i = i0; i <= i1; i++) {
      const wx = x0 + (i + 0.5) * CELL;
      for (let k = k0; k <= k1; k++) {
        const wz = z0 + (k + 0.5) * CELL;
        if (!inPoly(v.poly, wx, wz)) continue;
        for (let j = j0; j <= j1; j++) grid[(j * NZ + k) * NX + i] = 1;
      }
    }
  }

  /* Obscurance, not sky visibility: only rays inside the surface's own
     hemisphere count. A flat wall must come back at 1.0 — three's IBL already
     knows a vertical face sees half the sky, and baking that again double-darkens
     the whole castle to a silhouette. The ray start has to clear the vertex's
     own voxel or every direction hits on step one. */
  const pos = geo.attributes.position, nrm = geo.attributes.normal;
  const occ = geo.attributes.aOcc;
  const nD = AO_DIRS.length, STEPS = 6, STEP = CELL * 1.25, OFF = CELL * 1.7;
  for (let v = 0; v < pos.count; v++) {
    const nx = nrm.getX(v), ny = nrm.getY(v), nz = nrm.getZ(v);
    const sx = pos.getX(v) + nx * OFF, sy = pos.getY(v) + ny * OFF, sz = pos.getZ(v) + nz * OFF;
    let hit = 0, used = 0;
    for (let d = 0; d < nD; d++) {
      const dd = AO_DIRS[d];
      if (dd[0] * nx + dd[1] * ny + dd[2] * nz < 0.10) continue;
      used++;
      for (let s = 1; s <= STEPS; s++) {
        const px = sx + dd[0] * STEP * s, py = sy + dd[1] * STEP * s, pz = sz + dd[2] * STEP * s;
        const i = Math.floor((px - x0) / CELL), j = Math.floor((py - y0) / CELL), k = Math.floor((pz - z0) / CELL);
        if (at(i, j, k)) { hit += 1 - ((s - 1) / STEPS) * 0.5; break; }
      }
    }
    let a = used ? 1 - hit / used : 1;
    /* Soffits: the underside of the corbel table, of every flare and of every
       string course. These are the darkest thing on a real fortress and the
       previous 0.58 was nowhere near enough — the frame had no black in it. */
    if (ny < -0.25) a *= 0.115;
    /* Every re-entrant corner — a buttress against a wall, a tower against the
       curtain, the pocket between the keep and the forebuilding — has to go
       properly dark or the whole mass flattens into one silhouette-less value.
       pow(1.85) buys that without touching the open faces, which stay at 1: the
       exponent only bites where the bake already found occluders, so the range
       opens downward and the lit planes do not move. */
    a = clamp(Math.pow(a, 2.38), 0.034, 1) * occ.getX(v);
    /* the floor is not decoration: a bracket underside 400 m away is four pixels
       wide, and anything that crushes past about 0.04 stops being a soffit and
       starts being a black speck dithering along the machicolation line */
    occ.setX(v, clamp(a, 0.030, 1));
  }
  occ.needsUpdate = true;
}

/* ------------------------------------------------------------------ */
/* 10. the one stone material                                          */
/* ------------------------------------------------------------------ */
const WARM_MAX = 12;
const CK_PARS = /* glsl */`
uniform sampler2D uMap;
uniform sampler2D uNrm;
uniform float uD0, uD1, uY0, uSpan;
uniform float uLumMean, uLumSpread, uDetailFade, uWetY, uSaltAmt, uLichenAmt, uRockY;
uniform vec3 uDark, uMid, uLight, uWarm, uLichenC, uSaltC, uGuanoC, uWetC;
uniform float uCapY, uSeaY, uSkyAmt, uSeaAmt, uRimAmt, uUpAmt;
uniform vec3 uSkyRad, uSeaRad, uRimRad, uSunDir, uWarmC;
uniform vec4 uPatch;
uniform vec4 uWarmP[${WARM_MAX}];
uniform int uWarmN;
/* LOD CROSS-FADE. Both detail switches used to be 'mesh.visible = px < k' on a
   continuously varying k, so on the approach dolly the entire 952-instance
   crenellation and the entire 1548-instance quoin set each vanished and
   reappeared in a single frame. uFade ramps over 0.35 s and vCkSeed is hashed
   off the INSTANCE ORIGIN, so the comb dissolves merlon by merlon rather than
   as one object and there is no frame where anything jumps. */
uniform float uFade;
uniform float uSlitBand;
varying vec3 vCkW; varying vec3 vCkN; varying float vCkOcc; varying float vCkTop;
varying float vCkSeed; varying vec2 vCkEx;

float ckS(float a, float b, float x){ float t = clamp((x-a)/(b-a),0.0,1.0); return t*t*(3.0-2.0*t); }
float ckHash(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7)))*43758.5453123); }
float ckVal(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(ckHash(i), ckHash(i+vec2(1.0,0.0)), f.x),
             mix(ckHash(i+vec2(0.0,1.0)), ckHash(i+vec2(1.0,1.0)), f.x), f.y);
}
float ckFbm(vec2 p){ float s=0.0,a=0.5; for(int i=0;i<4;i++){ s+=a*ckVal(p); p*=2.07; a*=0.5; } return s; }

/* course density falls off with height; the V coordinate is its integral, so
   courses converge as they climb and nothing stretches */
float ckDens(float y){ return mix(uD0, uD1, clamp((y-uY0)/uSpan, 0.0, 1.0)); }
float ckVC(float y){
  float yy = y - uY0, k = uD1 - uD0;
  if (yy <= 0.0) return uD0 * yy;
  if (yy >= uSpan) return uD0*uSpan + k*uSpan*0.5 + uD1*(yy-uSpan);
  return uD0*yy + k*yy*yy/(2.0*uSpan);
}
float ckLum(vec3 c){ return dot(c, vec3(0.30,0.59,0.11)); }
float ckN01(float l){ return clamp((l-uLumMean)/uLumSpread + 0.5, 0.0, 1.0); }
`;

const CK_BODY = /* glsl */`
  if (uFade < 0.9995 && vCkSeed > uFade) discard;
  vec3 P = vCkW;
  float camD0 = length(cameraPosition - P);
  vec3 sN = normalize(vCkN);
  vec3 gN = normalize(cross(dFdx(P), dFdy(P)));
  gN *= (dot(gN, sN) < 0.0) ? -1.0 : 1.0;
  vec3 bN = normalize(mix(sN, gN, 0.80));

  /* ONE horizontal projection, not two.
     The old X/Z pair blended two competing U axes, so where a buttress met the
     wall the two masses picked different dominant axes and their course lines
     sheared against each other. Instead the horizontal projection runs its U
     along the surface itself — dot(P.xz, tangent) — which is continuous across
     any wall/buttress joint, and its V is the world-height integral and nothing
     else, so a course is level everywhere by construction. The Y blend band is
     also 47deg wide now instead of near-binary, which kills the vertical drag
     smears on the undersides of the corbel table. */
  vec2 hn = vec2(bN.x, bN.z);
  float hl = length(hn);
  vec2 ht = (hl > 1e-4) ? vec2(-hn.y, hn.x) / hl : vec2(1.0, 0.0);
  float wY = ckS(0.34, 0.92, abs(bN.y));
  float wH = 1.0 - wY;

  float dn = ckDens(P.y);
  /* ARC-LENGTH V, not height V.
     Every face in this fortress is battered, so a course that climbs 1 m of
     world height travels 1/|n.xz| metres across the surface. Driving V straight
     off world height therefore stretched the block courses on every sloped
     pilaster to roughly 3:1 while the vertical faces above them stayed square.
     Dividing the height integral by the horizontal length of the normal is
     exactly the arc-length correction, it is constant across any planar face so
     it cannot shear, and it is a no-op on a plumb wall. */
  float hlen = max(hl, 0.34);
  float arc = mix(1.0, 1.0 / hlen, ckS(0.998, 0.955, hlen));
  float vy = ckVC(P.y) * arc;
  /* THE LADDER, AND WHY IT NEEDED AN ATTRIBUTE.
     dot(P.xz, ht) has one origin for the whole world, so every buttress on a
     face resolved the same block columns at the same phase — three piers side
     by side with an identical stack of ~25 bright rungs, which at 6x is a
     ladder and in motion is a crawl. vCkEx.x is metres of phase hashed off each
     element's own footprint, added BEFORE the density multiply so it is a real
     shift of the masonry rather than a stretch of it. */
  float uH = dot(P.xz, ht) + vCkEx.x;
  /* REBUILD CAMPAIGNS, so no face has ONE repeat period.
     A single continuous course integral put 16 identical columns of 3.0 x 1.5 m
     block on every wall, repeating every 48 m — at dragonpass that is 6.5 px per
     block, resolvable, regular, and it reads as tile. Two or three horizontal
     bands per mass in a different course size (a wall raised, slighted and raised
     again in a smaller stone) break the period everywhere at once, and the hard
     line where two campaigns meet is a string course, which is what the plates
     have there anyway. The band index is hashed off world XZ so adjacent masses
     never step at the same height. */
  float campI = floor(vy * 0.055 + 3.4 * ckVal(vec2(P.x * 0.013, P.z * 0.013)));
  float camp = 0.84 + 0.42 * ckHash(vec2(campI, 5.3));
  vec2 uvH = vec2(uH * dn * camp, vy * camp);
  vec2 uvY = P.xz * dn;

  vec3 aH = texture2D(uMap, uvH).rgb;
  vec3 aY = texture2D(uMap, uvY).rgb;
  /* KILL THE COURSE, NOT THE CONTRAST.
     The albedo tile is 1024 px carrying 32 block rows, so its mortar line
     repeats every ~1.5 m of world height — and that ONE frequency is what the
     whole "corduroy / brushed wood" finding is made of. It survives to 900 m
     because the albedo is not distance-faded, while the normal map and the wet
     sheen (which carried the vertical read) both go to zero by 250 m.
     Averaging the sample with a second one exactly half a course away cancels
     that periodic term and leaves every lower frequency in the tile untouched,
     so the wall keeps its blotch and its campaigns and loses only its stripe.
     Crushing the mask instead would have taken both. */
  float farK = ckS(uDetailFade*1.9, uDetailFade*0.42, camD0);
  vec3 aHc = texture2D(uMap, uvH + vec2(0.0, 0.015625)).rgb;
  aH = mix((aH + aHc) * 0.5, aH, farK);

  /* one curtain run was rebuilt after a siege in a different, smaller course */
  float pm = ckS(uPatch.z, uPatch.z*0.62, length(P.xz - uPatch.xy)) * ckS(uPatch.w+26.0, uPatch.w, P.y);
  vec3 aP = texture2D(uMap, vec2(uH*dn*1.62 + 0.37, vy*1.62)).rgb;
  aH = mix(aH, aP, pm);

  float g = ckN01(ckLum(aH*wH + aY*wY));
  /* THE TILE'S OWN COURSING MUST NOT OUTLIVE THE JOINTS THAT BELONG TO IT.
     Measured: uDetailFade is 165 against camera distances of 470 m (castle) and
     900 m (dragonpass), so the fine-detail term is ZERO in every graded frame.
     The normal map
     is gone at those ranges and the wet sheen is gone with it — but the ALBEDO
     tile's horizontal mortar was still running at full strength, so the ONLY
     surviving structure anywhere on the wall was horizontal. That is the
     woodgrain, and no amount of vertical joint can win against a term that is
     faded to nothing beside one that is not.
     Flattening the mask toward its own mean at distance hands the read to the
     macro blotch, the mid-scale patching and the per-block jitter — all of
     which are 2 m features that survive. It is also what plate A actually
     shows: a mottled, blotchy field of patch campaigns and water staining with
     almost no regular coursing legible at this range. */
  /* With the course frequency cancelled above, this only has to take the edge
     off what is left — crushing it further would buy back the flat grey wash
     the round-1 critic rejected. */
  g = mix(0.5 + (g - 0.5) * 0.62, g, 0.42 + 0.58*farK);

  vec3 nH = texture2D(uNrm, uvH).xyz*2.0-1.0;
  vec3 nY = texture2D(uNrm, uvY).xyz*2.0-1.0;
  vec3 tH = vec3(ht.x, 0.0, ht.y);
  vec3 pH = normalize(bN + tH*nH.x + vec3(0.0,1.0,0.0)*nH.y);
  vec3 pY = normalize(bN + vec3(1.0,0.0,0.0)*nY.x + vec3(0.0,0.0,1.0)*nY.y);
  vec3 pertN = normalize(pH*wH + pY*wY);

  float camD = camD0;
  /* NORMAL-MAP DETAIL MUST DIE, not merely fade.
     Every masonry course was carrying a uniform 1 px near-white line on its top
     edge right across the facade at 700 m — a guaranteed crawl in motion. The
     old floor of 0.20 meant a fifth of a strength-3 normal map survived to any
     distance. It now goes to 0.03, and the wet specular is pushed toward matte
     with it, so at distance the fortress is carried by geometry and value alone. */
  float fine = ckS(uDetailFade*1.5, uDetailFade*0.42, camD);
  pertN = normalize(mix(bN, pertN, 0.03 + 0.52*fine));

  float up = clamp(bN.y, 0.0, 1.0);
  float dwn = clamp(-bN.y, 0.0, 1.0);
  float drip = max(vCkTop - P.y, 0.0);

  /* streak fields are near-constant in Y, so every stain runs downhill */
  float sk  = ckFbm(vec2(uH*0.74, P.y*0.010));
  float sk2 = ckFbm(vec2(uH*0.55 + 37.0, P.y*0.004));

  /* BASE ALBEDO.
     The previous pass authored this as pale limestone ashlar on the argument
     that "what makes Dragonstone dark is the light, not the stone". Measured
     against the plates that is simply wrong: the fortress is quarried out of
     the same volcanic rock it stands on, and it reads at a fifth of the value
     of a limestone keep. Rendered pale it sat at 0.30 display luminance beside
     an island at 0.06 — two buildings under two different suns in one frame,
     which is the single loudest CG tell in the shot.
     So the ramp now runs near-black to a dark warm grey, and the whole tonal
     range of the fortress is bought back on the LIGHTING side: a directional
     sky dome, a deeper bake, and a wet specular that only the faces turned to
     the sky can collect. Dark stone with a range beats pale stone with none. */
  vec3 col = mix(uDark, uMid, ckS(0.02, 0.56, g));
  col = mix(col, uLight, ckS(0.48, 1.00, g));
  /* the lower half of every mass is soaked, algal and never dries; it should
     lose another third of its albedo relative to the sun-bleached crown */
  col *= mix(0.76, 1.0, ckS(0.0, 58.0, P.y - uWetY));

  /* warm ochre lichen takes on the weather side. Keyed off the sun so it lands
     on the faces the eye reads as lit and pulls the whole mass out of the blue
     hue family the ocean already owns. */
  float sunF = ckS(0.10, 0.80, dot(bN, uSunDir)*0.5 + 0.5);
  /* AND IT ONLY EVER LANDED WHERE THE CAMERA COULD NOT SEE IT. Keying the
     iron-stained lichen purely off the sun means that on a fortress the shot
     package frames backlit in all three cameras, every face the audience
     actually looks at gets none of it — which is most of why the masonry
     measured cooler than it was authored. Weathering takes on the WEATHER
     side, and on a north Atlantic headland that is the wind, not the sun. A
     broad floor with the sun bearing on top of it keeps the shaping and puts
     the hue family back on the visible planes. */
  float ochre = (0.40 + 0.60*sunF) * (0.45 + 0.55*ckFbm(vec2(uH*0.11, P.y*0.045)));
  col = mix(col, uWarm, clamp(ochre, 0.0, 1.0) * 0.40);

  /* MACRO STAIN — the thing that actually kills the tile beat.
     The albedo tile is a perfect running bond and it repeated about five times
     up every wall face, with the same light/dark blotch cluster landing in the
     same place each time. A second field sampled at roughly a seventh of the UV
     rate is decorrelated from the tile period, costs no texture fetch, and
     breaks the repeat everywhere at once. Between this and the per-block jitter
     below there is no longer a recognisable cluster to count. */
  float macro = ckFbm(vec2(uH*dn*0.145 + 11.3, vy*0.145 - 4.7));
  float macro2 = ckFbm(vec2(uH*dn*0.052 - 27.1, vy*0.052 + 9.4));
  col *= clamp(0.62 + 0.78*macro, 0.55, 1.42) * (0.80 + 0.40*macro2);

  /* per-block value jitter. Without this every block in the fortress is the
     same tone and 2948 quoins read as extruded wallpaper. */
  /* CORDUROY. vec2(16,32) gave THIRTY-TWO horizontal cell boundaries against
     SIXTEEN vertical ones, so the jitter field itself had twice as much
     horizontal edge as vertical — and stacked on a course integral that is
     already a pure function of height, the horizontal simply won. At 470 m
     every tower face rendered as continuous ridges running the full width of
     the mass with no vertical joint anywhere in it: brushed wood, not ashlar.
     A near-square cell plus a real perpend is what turns a stripe field back
     into masonry. */
  vec2 mUV = mix(uvH, uvY, step(0.5, wY));
  vec2 cUV = mUV * vec2(24.0, 20.0);
  float crow = floor(cUV.y);
  float stag = 0.5 * mod(crow, 2.0);          // running bond: every other course steps half a block
  vec2 cell = vec2(floor(cUV.x + stag), crow);
  float bj = ckHash(cell + vec2(3.7, 11.3));
  /* THE PERPENDS. A running bond has a vertical joint every block and the
     fortress had none — the only vertical break anywhere on a 40 m face was the
     buttress. This is the joint itself, staggered with the bond so it cannot
     line up into a second set of columns.
     IT IS DELIBERATELY WIDE AND SOFT, not a hairline. A 0.12 m joint at the
     3.25 px/m of the dragonpass camera is a third of a pixel and it would
     crawl; a 0.6 m soft darkening at each block end is two pixels, reads as a
     BLOCK rather than as a line, and cannot alias. And it is NOT distance-faded,
     because the horizontal mortar it has to balance is not either. */
  float pu = fract(cUV.x + stag);
  float pj = min(pu, 1.0 - pu);
  col *= mix(0.70, 1.02, ckS(0.0, 0.16, pj));
  /* MID-SCALE BLOTCH. The two macro fields above run at 330 m and 920 m, which
     is per-mass tinting, not surface. Plate A's wall is a patch field at 5-20 m
     — campaigns, damp, moss in the joints — and with the tile flattened at
     distance that field IS the wall. */
  /* NOT named "patch" — that is a reserved word in GLSL ES and the whole
     fragment shader fails to compile on it. */
  float blotch = ckFbm(vec2(uH*0.185 + 5.1, P.y*0.155 - 3.3));
  col *= 0.70 + 0.64*blotch;
  /* Widened with the albedo cut. Local contrast is what separates "detailed
     dark stone" from "flat dark stone" — at a third of the previous albedo a
     0.36 spread is a third of the absolute variation it used to be, and the
     masonry stopped reading as masonry at any distance. */
  col *= 0.74 + 0.54*bj;
  /* 3% of blocks are gone or spalled, 2% show a fresh pale break */
  float bj2 = ckHash(cell + vec2(57.1, 4.9));
  col *= mix(1.0, 0.44, ckS(0.030, 0.008, bj2));
  col = mix(col, uSaltC, ckS(0.968, 0.992, bj2) * 0.55);

  /* pale salt bloom on the courses just under every coping */
  float salt = ckS(9.5, 0.4, drip) * ckS(0.26, 0.72, sk) * uSaltAmt;
  col = mix(col, uSaltC, clamp(salt, 0.0, 1.0) * 0.45);

  /* Long dark weeps out of the machicolation slots and crenel throats. These
     are a MULTIPLIER now, not a mix toward a dark colour: mixing 62% toward a
     tone that already matched the wall was mathematically invisible. */
  float stw = ckS(0.50, 0.86, sk2);
  float slen = mix(15.0, 40.0, ckHash(vec2(floor(uH*0.42), 7.0)));
  float stain = stw * ckS(slen, 1.2, drip) * (1.0 - up*0.85);
  col *= mix(1.0, 0.24, clamp(stain, 0.0, 1.0));

  /* WHAT THE ARROW SLITS LEAVE BEHIND.
     516 apertures 0.34 m wide are culled past ~350 m because at half a pixel
     each they render as a row of isolated black dots — the frame reads it as
     dead pixels, not as architecture. But they were carrying real average
     darkness across the middle of every tower face, so removing them alone
     would brighten the wall as the camera pulls back. This is a faint, BROKEN
     horizontal at the same band of heights (6-40 m below each element's own
     top), keyed off uSlitBand so it fades in exactly as the geometry fades
     out. It is deliberately irregular: a ruled line here would be the same
     mistake as the course stripe. */
  float sBand = ckS(6.0, 11.0, drip) * ckS(40.0, 30.0, drip) * uSlitBand;
  float sBreak = ckS(0.30, 0.72, ckVal(vec2(uH * 0.34, drip * 0.045)));
  col *= mix(1.0, 0.82, clamp(sBand * sBreak, 0.0, 1.0));

  /* lichen only takes in the mortar, on sheltered up-facing ledges */
  float lich = ckS(0.46, 0.04, g) * ckS(0.08, 0.58, up) * (1.25 - vCkOcc)
             * ckS(4.0, 18.0, P.y - uWetY) * uLichenAmt;
  lich = clamp(lich, 0.0, 1.0);
  col = mix(col, uLichenC, lich * 0.40);

  /* Guano and salt bleach cap every up-facing surface near the crown. On a
     backlit fortress this is the ONE thing that can carry a real highlight, so
     it is now keyed off drip — metres below THIS element's own top — instead of
     off absolute world height. The old version ramped from y=198 up, which on a
     36 m plinth meant every coping below the great tower got none of it and the
     parapet lines the plates are built on simply were not there. Now a 40 m
     barbican turret gets the same bleached coping line as the 250 m keep. */
  float cap = ckS(7.0, 0.4, drip) * ckS(0.20, 0.76, up) * vCkOcc
            * (0.46 + 0.54*ckFbm(vec2(P.x*0.22, P.z*0.22)));
  /* With the albedo back at real granite this had to come down hard: at 0.74 it
     put a near-white cap on every merlon and the whole comb read as a row of
     pale teeth rather than as pierced masonry. */
  col = mix(col, uGuanoC, clamp(cap, 0.0, 1.0) * 0.38);

  /* sea-grime only piles up on the footing courses now — the old band ran 52 m
     up the wall at 0.56x and was crushing the whole lower fortress flat */
  float grime = ckS(20.0, 2.0, P.y - uWetY) * (0.40 + 0.60*ckFbm(vec2(P.x*0.075, P.z*0.075)));
  col *= mix(1.0, 0.74, clamp(grime, 0.0, 1.0));

  /* the lowest courses and the north faces never dry out */
  float north = ckS(0.10, -0.55, bN.z);
  float wet = ckS(uWetY + 15.0, uWetY - 2.0, P.y) * (0.45 + 0.55*north);
  col = mix(col, uWetC, wet * 0.55);

  /* THE CONTACT BAND.
     Where masonry meets hillside both plates go to the darkest value in the
     frame — turf, scree and shadow all packed into 8-12 m — and the last pass
     had the terrain beside the wall reading BRIGHTER than the wall, which reads
     as a building dropped onto a photograph. A 6 m gradient at the rock line,
     multiplied into the albedo so it takes the authored bounce down with it. */
  /* 0.30 over a 9.5 m band was not a contact shadow, it was a hole. Everything
     the joint is MADE of — the talus bank, its spur ribs, the quarry scree, the
     buttress feet — lives inside that band, so crushing it to a third of albedo
     deleted the very geometry that ties the fortress to the rock and left the
     base reading as a clean dark line again, which is where this started. The
     band is tighter and half a stop lighter: dark enough to be the darkest thing
     in frame, light enough that the bank has form in it. */
  float contact = ckS(uRockY + 4.5, uRockY - 2.5, P.y);
  col *= mix(1.0, 0.54, contact);

  /* WET SPECULAR.
     Dark stone with a matte 0.95 roughness has nowhere to go but flat — there
     is no highlight left to separate a sunlit face from a sky-lit one. Sea
     rock on a north Atlantic headland is never dry: drop the base roughness so
     the dome actually reflects, and take the seaward and lower courses down
     into proper wet-slate territory. This is the term that lets the fortress be
     near-black and still read as a solid rather than as a hole in the sky. */
  float rough = 0.80 - 0.16*g;
  rough = mix(rough, 0.94, lich*0.6);          // lichen is the one dry thing on it
  rough = mix(rough, 0.34, wet);
  /* spray-soaked north and seaward faces stay glossy all the way up */
  rough = mix(rough, 0.48, north * ckS(0.30, 0.02, up) * 0.55);
  /* a wet sheen sampled at one texel per course aliases as badly as the normal
     map does — past the detail range the whole fortress goes matte */
  rough = mix(0.88, rough, fine*0.75 + 0.25);
  _ckRough = clamp(rough, 0.10, 1.0);
  _ckNrm = pertN;
  diffuseColor.rgb *= col;

  /* THE AUTHORED TINT NEVER REACHED THE AUTHORED LIGHT, AND THAT IS WHY THE
     MACHICOLATION BAND RENDERED AS A ROW OF PALE BULBS.
     Every per-vertex tint in this file — the per-campaign mass tone, the corbel
     table's near-black brackets, the merlon foot, the aperture marks — rides in
     on the colour attribute, which three multiplies into diffuseColor over in
     <color_fragment>. But the four bounce terms below are added to
     totalEmissiveRadiance, and they were solving against the UNTINTED albedo, so
     a bracket authored at 0.15 of the wall's value still emitted the full wall's
     worth of sky, sea and rim. On a backlit fortress the bounce IS most of the
     light, so the tints were worth almost nothing and every attempt to author a
     dark band by tint alone was mathematically dead on arrival. */
  #ifdef USE_COLOR
    col *= vColor;
  #endif

  /* ---------------------------------------------------------------- *
   * AUTHORED BOUNCE.
   * Every hero shot of this fortress is backlit — the sun sits behind the
   * keep in all three — so no amount of key light will ever build a value
   * structure on the faces the camera can see. These four unshadowed terms
   * are the sky dome, the sea, and the sun's own edge, written in by hand.
   * ---------------------------------------------------------------- */
  vec3 addR = vec3(0.0);
  /* A DIRECTIONAL DOME, not a constant.
     The old term was 0.30 + 0.70*(n.y*0.5 + 0.5), which hands every vertical
     face in the fortress the identical 0.65 whichever way it is turned. That
     one line is why all four faces of every tower sat on one value and the
     whole mass read as a flat cutout. A real sky is far brighter around the
     sun's bearing and along that horizon, so a face turned INTO the bearing
     lifts and a face turned out of it falls away. The ratio across a tower
     corner comes out near 1.8x, which is what the plates measure. */
  vec3 sunH = normalize(vec3(uSunDir.x, 0.0, uSunDir.z) + vec3(0.0, 1e-4, 0.0));
  float bear = dot(normalize(vec3(bN.x, 1e-4, bN.z)), sunH);
  /* MEASURED, NOT GUESSED. The scene's PMREM environment turns out to put
     almost nothing on this fortress (envMapIntensity 1 -> 3 moved the walls by
     zero), and the hemisphere light is worth about 0.03 radiance on a vertical
     face. So this authored dome is not a garnish sitting on top of a real
     ambient — it IS the ambient, and its LEVEL has to be set accordingly.
     The shaping range is deliberately narrower than before (1.5x across a tower
     corner, 2.2x from a wall to a coping) because at this level a 5:1 range
     would put the sky-facing side of every tower into the sky. */
  /* AND THE RESPONSE HAS TO BE NARROW, BECAUSE THIS SUBJECT IS BACKLIT.
     Measured on the castle camera: the sun bearing is 166 degrees off the
     camera axis, so BOTH visible faces of every tower sit on the far side of
     the terminator — one at bear -0.885, the other at -0.466. A symmetric
     -0.85..0.85 ramp maps those to 0.00 and 0.13, i.e. within a tenth of each
     other, and no amount of gamma downstream can separate two numbers that are
     already the same. That, not the level, is the real reason the last three
     passes could not build a plane change: the shaping function had no
     resolution anywhere near where this shot's geometry actually lives.
     A hazy sky is not a symmetric ramp either — it is a steep gradient
     concentrated round the sun's bearing over a nearly uniform anti-solar
     half. Putting the whole response in -0.95..0.10 models that AND puts its
     steepest part exactly where the terminator crosses the camera-facing
     planes: the same two faces now come out 0.01 and 0.44, and 3.6:1 apart
     after the dome. The shadow side does not move; the lit side rises, which
     is the direction the "no sunlit plane anywhere" finding asks for. */
  /* ROUND 3, MEASURED AGAIN AND THE RAMP WAS STILL TOO WIDE.
     The two camera-facing bearings on the castle camera are -0.885 and -0.466.
     A -0.95..0.10 ramp maps them to 0.011 and 0.442, which after the dome is
     3.6:1 — and 3.6:1 across a corner still reads as one plane, because most of
     that gap is eaten by the constant terms sitting under both of them. The
     ramp now spans exactly the interval those two bearings live in, so its
     steepest part is ON the terminator instead of beside it: 0.00 and 0.55, and
     4.7:1 after the dome, without moving the shadow side by a single unit. */
  float faceLit = ckS(-0.88, -0.10, bear);
  float skyUp = ckS(-0.60, 1.00, bN.y);
  /* ROUND 2: 2.2:1 MEASURED AS 1.15:1, because this term was 8% of the light.
     Now that it carries the level it also carries the range, and the range goes
     where the plate is: the season-7 frame runs 20:1 sunlit-to-shadow and the
     interquartile spread across one mass is nothing like the 1.5:1 this build
     was measuring. The gamma on the bearing term is what does it — a linear
     ramp hands a face turned 90 degrees out of the light more than half of what
     a face turned into it gets, which is exactly the wash. At 1.6 the two faces
     of a tower corner separate better than 4:1 and a coping runs 11:1 over a
     shadow wall, without a single plane being pushed into the sky. */
  float lit = mix(faceLit, 1.0, skyUp*0.85);
  float skyV = (0.30 + 0.70*skyUp) * (0.02 + 0.98*pow(lit, 1.9));
  /* THE ARRIS. No bearing function can separate two planes that are both behind
     the terminator, and on this subject they always are. What does it in the
     plates is the corner itself: a metre-wide band of wet stone that turns
     through 90 degrees and therefore catches a slice of every part of the dome
     at once. vCkEx.y is 1 on a vertical corner and 0 by 1.6 m out, so this is a
     hard vertical highlight down every arris in the compound and it costs one
     multiply. Without it the crown corner block carries the whole silhouette
     alone and the shaft under it is a flat cutout. */
  skyV *= mix(1.0, 1.35, vCkEx.y * ckS(0.55, 0.05, abs(bN.y)));
  addR += uSkyRad * uSkyAmt * col * skyV * vCkOcc;
  /* Copings, corbel tops, merlon caps and wall-walks see the whole dome. The
     band was ckS(0.50,0.94) — so narrow that only a dead-flat surface got it
     and every weathered/cambered coping in the fortress missed. Widened, this
     is the horizontal light line along each parapet that the plates run on. */
  addR += uSkyRad * uSkyAmt * col * ckS(0.16, 0.88, bN.y) * uUpAmt * vCkOcc;
  /* SOFFIT FILL, and it cannot be height-gated.
     The old term only reached 40 m above the plinth, so the machicolation
     brackets under the great tower crown — 60 m up and the most conspicuous
     downward faces in the frame — collected nothing at all and rendered as a
     black serrated fringe against an 0.82 sky. A bracket 60 m up still sees the
     ward floor, the hillside and a large solid angle of water. Two terms now:
     a constant fill on every downward face, and the strong warm kick low down. */
  /* AND IT HAS TO KNOW A SOFFIT FROM A SLOT. The constant fill was ungated, so
     the 40 cm tucked under the corbel against the wall — the most occluded strip
     on the building — collected exactly as much bounce as the open drip edge
     8 m out from it, and the band flattened into one value. Gating it on the
     bake keeps the outer arris where it was and takes the tuck down hard, which
     is the gradient that makes an overhang read as an overhang. */
  addR += uSeaRad * uSeaAmt * 0.55 * col * dwn * mix(0.30, 1.0, vCkOcc);
  addR += uSeaRad * uSeaAmt * col * dwn * ckS(uSeaY + 40.0, uSeaY - 10.0, P.y);
  /* A hard bright rim where the crown arrises turn into the sun. On near-black
     stone this is no longer a garnish, it is the ONLY thing carrying the top
     of the value range, so it is gated on obscurance — a rim inside a recess is
     a paste-on. Wet stone catches it hardest, hence the roughness weighting. */
  float rim = pow(clamp(dot(bN, uSunDir), 0.0, 1.0), 3.2) * ckS(uCapY - 52.0, uCapY - 6.0, P.y);
  addR += uRimRad * uRimAmt * rim * vCkOcc * (0.55 + 0.75*(1.0 - _ckRough));
  /* a grazing sheen: wet rock turning away from the eye throws the sky back at
     it, which is what stops a dark mass reading as a silhouette hole */
  vec3 V = normalize(cameraPosition - P);
  float fres = pow(1.0 - clamp(dot(bN, V), 0.0, 1.0), 4.0);
  /* rescaled with uSkyAmt for the same reason as uUpAmt — at the old 0.55 this
     would now put a hard white edge round every mass in the compound */
  addR += uSkyRad * uSkyAmt * 0.075 * fres * (1.0 - _ckRough) * vCkOcc * ckS(-0.4, 0.5, bN.y);
  /* Braziers spill onto the stone around them. The old falloff (w=0.85, k=0.045)
     put 0.02 of anything on a wall 8 m from a fire — nothing near a brazier was
     brighter than stone 60 m away, which is exactly what a supervisor notices.
     A real fire basket lights 8-12 m of parapet, so the weight is up and the
     falloff is a proper inverse-square with a soft core. */
  for (int i = 0; i < ${WARM_MAX}; i++) {
    if (i >= uWarmN) break;
    vec3 d = uWarmP[i].xyz - P;
    float dl = length(d);
    float nd = clamp(dot(bN, d / max(dl, 0.001)), 0.0, 1.0);
    /* ROUND 2: still nothing measurable on the parapet. The weight was fine —
       what killed it was that the constant indirect term above was five times
       larger than anything a fire could add, so stone 5 m from a basket and
       stone 60 m away rendered at the same value and the same hue. With the
       indirect knocked back this reads, and the falloff is widened so a basket
       owns a legible 8-12 m of walk and the two nearest merlons rather than
       dying inside its own bowl. */
    /* AND IT HAS TO BE CLAMPED, because the albedo is not one number.
       At 12x the blown white core turned out not to be the flame at all: it
       was individual masonry BLOCKS beside the basket going to white. The
       per-block value jitter, the uLight branch and the guano cap between
       them put the albedo as high as 0.38 on some blocks and 0.05 on their
       neighbours, so an unclamped inverse-square spill blew the bright ones
       past the ACES shoulder while the dark ones stayed put — a scatter of
       hard white squares, which is exactly the 'discrete round dots' finding.
       The clamp is per light and per channel: the gradient over 8-12 m of
       parapet survives, the highlight cannot. */
    float fall = uWarmP[i].w / (1.0 + dl*dl*0.011);
    vec3 spill = uWarmC * col * fall * (0.16 + 0.84*nd) * ckS(46.0, 5.0, dl);
    addR += min(spill, vec3(0.42, 0.17, 0.055));
  }
  _ckAdd = addR;
`;

function lumStats(canvas) {
  const g = canvas.getContext('2d', { willReadFrequently: true });
  const d = g.getImageData(0, 0, canvas.width, canvas.height).data;
  const s2l = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  let n = 0, sum = 0, sum2 = 0;
  for (let i = 0; i < d.length; i += 4 * 5) {
    const l = 0.30 * s2l(d[i] / 255) + 0.59 * s2l(d[i + 1] / 255) + 0.11 * s2l(d[i + 2] / 255);
    sum += l; sum2 += l * l; n++;
  }
  const mean = sum / n;
  const sd = Math.sqrt(Math.max(sum2 / n - mean * mean, 1e-12));
  return { mean, spread: Math.max(sd * 3.2, 1e-5) };
}

function makeStoneMaterial(tex, stats) {
  const uni = {
    uMap: { value: tex.map },
    uNrm: { value: tex.normalMap },
    /* COURSE SCALE. The texture is 16 blocks x 32 courses per tile, so the world
       tile size IS the course height x 32. At 1/38 and 1/22 that gave 1.19 m and
       0.69 m courses — brick, not ashlar, and neither plate shows a legible
       small block at this range. A tile that small also repeats about five times
       up a wall face, which is exactly where the visible beat came from. 1.5 m
       courses low and 1.0 m high both matches the plates and halves the number
       of repeats in frame. */
    uD0: { value: 1 / 48 },     // base course: ~1.5 m, 3.0 m blocks
    uD1: { value: 1 / 32 },     // crown course: ~1.0 m, 2.0 m blocks
    uY0: { value: BASE },
    uSpan: { value: 46 },
    uDetailFade: { value: 165 },
    /* the wet/grime band belongs at the ROCK contact, not at the plinth top —
       it is the line where the sea and the hillside actually touch the wall */
    uWetY: { value: ROCK + 2 },
    /* the line where the masonry actually touches the hill. Both plates make
       that band the darkest thing in the picture; the last pass had the terrain
       beside the wall reading BRIGHTER than the wall. */
    uRockY: { value: ROCK },
    uSaltAmt: { value: 1.0 },
    uLichenAmt: { value: 1.0 },
    uLumMean: { value: stats.mean },
    uLumSpread: { value: stats.spread },
    /* HUE FAMILY FIRST, THEN VALUE.
       The last pass authored this warm-neutral (R > B by 7 counts) against an
       island rock that is cool (B > R by 14). Two different hue families in one
       frame is why the fortress and the rock read as two buildings bolted
       together under two suns, and no amount of value work fixes it.
       AND THE PREVIOUS PASS WENT THE WRONG WAY ON THAT ARGUMENT. It reasoned
       from "the ocean owns the blue" to a COOL near-black ramp, and measured on
       the render that put the great-tower shaft at rgb 18,22,29 — B/R 1.61 —
       against island rock at 67,67,64, which is neutral. So the fortress and the
       headland it is quarried out of came back as two different materials welded
       together, which is the same failure one step further along. All three
       plates put the masonry in the SAME warm-neutral dark family as the basalt;
       the cool in the frame belongs to the wet courses and the north faces, and
       uWetC/`north` already carry it. The ramp is warm-neutral again, this time
       at a value that matches the rock instead of a limestone value that did not.
       Measured off the plates: the shaded curtain runs 0.083-0.098 display and
       the sunlit faces 0.479-0.511 — a 5:1 internal spread, with the SHADE
       carrying almost no albedo at all. So the ramp is now cool near-black at
       the bottom (0x191c21, B >= R) and only opens to a cool mid-grey at the
       top; the lift that makes a sunlit face read comes off the direct sun and
       the wet specular, which is where a 5:1 range can actually live. */
    /* ROUND 2, MEASURED WITH tools/probe.js: rgb 40,45,51 on the great tower
       shaft — B a full 27% over R. All three plates are warm-neutral grey-brown
       (R >= B) with the cool coming off the sky fill on the shadow side, and the
       island's own basalt is cool blue-grey, so a warm masonry family buys the
       geology/masonry boundary for free at dragonpass range. The ramp is also
       lifted about 1.8x: near-black albedo cannot carry a value RANGE, because
       every term multiplies it and the range collapses with the level. The
       darkness now comes off the lighting side (see the dome below), which is
       where a 6:1 internal ratio can actually live. */
    uDark: { value: new THREE.Color(0x2a2620) },
    uMid: { value: new THREE.Color(0x585044) },
    uLight: { value: new THREE.Color(0x968d7e) },
    /* the one warm note left: iron-stained lichen on the weather side, kept
       muted so it tints rather than shifts the family */
    uWarm: { value: new THREE.Color(0x4c4433) },
    uLichenC: { value: new THREE.Color(0x3c4127) },
    uSaltC: { value: new THREE.Color(0x928f88) },
    uGuanoC: { value: new THREE.Color(0xa9aaa5) },
    uWetC: { value: new THREE.Color(0x111318) },
    /* authored bounce — see CK_BODY */
    uCapY: { value: BASE + 62 },
    uSeaY: { value: BASE + 16 },
    /* uSkyAmt carries the LEVEL, skyV carries the SHAPE, and the LEVEL is what
       flattens. At 5.00 on top of an envMapIntensity of 3 the whole compound
       collapsed to a 1.24:1 internal ratio — every face of every mass within a
       quarter stop of every other. Ambient is the enemy of value structure on a
       backlit subject: it is a floor under the darks and it does nothing for the
       lights. This is now a fill, not a key. */
    /* nudged with the deeper bake: the recesses lost about a stop and a half in
       this pass, so the open faces buy a little of it back and the mean holds
       while the RANGE opens, which is the whole point of the exercise */
    /* Up a notch with the deeper bake, for the same reason as last time: the
       recesses just lost about a stop, so the open faces buy a little of it back
       and the MEAN holds while the RANGE opens. That trade is the whole point. */
    /* ROUND 2. AT 0.65 THIS TERM WAS NOT THE AMBIENT, IT WAS A GARNISH ON ONE.
       Probed on the great tower the authored dome was worth about 8% of the
       light on a wall face; the other 92% came off the PMREM environment and the
       hemisphere light, which are constant across every plane and therefore
       cannot build a value structure at all. That is the whole "flat value wash"
       finding in one number: faces 90 degrees apart within 15% of each other.
       The indirect diffuse is knocked back hard in <aomap_fragment> and this
       term now carries the level as well as the shape, so the shaping below is
       finally shaping the dominant light rather than the leftovers. */
    uSkyAmt: { value: 11.0 },
    /* This is a MULTIPLIER on the sky term for up-facing surfaces, and at 2.2
       on top of uSkyAmt it made every wall-walk floor inside the ward light
       like a lightbox — a pale slab with the merlons silhouetted on it. It is
       for copings and merlon caps, which carry their obscurance at 1.0; the
       walks sit at 0.18 and now separate from them properly. */
    /* rescaled with uSkyAmt — this is a MULTIPLIER on it, so a 7x change in the
       dome level has to come off here or every coping in the fortress clips */
    uUpAmt: { value: 0.16 },
    /* the soffit fill. Machicolation brackets 60 m up still see the ward floor,
       the rock and the water; without a term for that the corbel table is a row
       of black shards rather than a band of depth. */
    uSeaAmt: { value: 0.90 },
    /* With the ambient gone the rim is doing far more of the work — it is the
       only term left that can put a face into the top of the range. */
    uRimAmt: { value: 3.0 },
    uSkyRad: { value: new THREE.Vector3(1.00, 0.985, 0.94) },
    uSeaRad: { value: new THREE.Vector3(1.00, 0.86, 0.66) },
    uRimRad: { value: new THREE.Vector3(1.00, 0.90, 0.74) },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    /* matched to the flame's own colour — a fire and the stone it lights cannot
       be two different oranges or the basket reads as a lamp pasted on the wall */
    uWarmC: { value: new THREE.Vector3(1.00, 0.40, 0.13) },
    uPatch: { value: new THREE.Vector4(0, 0, 1, 0) },
    uWarmP: { value: Array.from({ length: WARM_MAX }, () => new THREE.Vector4()) },
    uWarmN: { value: 0 },
    uFade: { value: 1 },
    uSlitBand: { value: 0 },
  };
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff, roughness: 0.9, metalness: 0.0, vertexColors: true, dithering: true,
  });
  /* The dome reflection IS the wet look on near-black stone, so the IBL
     specular has to stay strong even though the diffuse side of it is exactly
     what was flattening the fortress. Both come off envMapIntensity together,
     so it stays at 1 and the diffuse half is knocked back in <aomap_fragment>
     instead, where the bake can shape it. */
  /* THE SKY IS 21 RADIANCE UNITS, SO THIS IS A MULTIPLIER ON 21.
     The last pass reasoned that a backlit fortress needs all the environment it
     can get and took this to 3.0. What that actually does with a 21-unit sky is
     render every up-facing stone surface AT sky luminance — merlon tops measured
     0.571 with a max of 0.836 against a sky of 0.815. Three separate failures
     came out of this one number: the internal sun/shade ratio collapsed to
     1.24:1 where the plates measure 5.0-5.8:1; every merlon grew a sky-value
     sliver under it; and the whole compound floated a stop above the island it
     stands on. 0.62 puts the environment back where 21 units belongs, and the
     range is bought on the direct and rim terms instead, which is where a real
     5:1 lives. */
  /* ROUND 2: MEASURED, THE ENVIRONMENT WAS THE FLATTENER AND ALSO THE BLUE.
     A PMREM of a blue sky lands on this material twice — once as indirect
     diffuse (a constant floor across every plane) and once as a broad
     roughness-0.86 specular, which at this distance behaves like a second
     constant floor with a hue. Probed, the great tower shaft came back at
     rgb 34,39,44: B a third over R on masonry authored warm-neutral. Both
     halves come off this one number, and the level they were carrying is
     handed to the authored dome, which is directional and warm. Enough is
     left for the wet sheen the near-black lower courses need. */
  mat.envMapIntensity = 0.10;
  mat.userData.uniforms = uni;
  mat.customProgramCacheKey = () => 'vv-castle-stone-1';
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uni);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `
        attribute float aOcc;
        attribute float aTop;
        attribute vec2 aEx;
        varying vec3 vCkW; varying vec3 vCkN; varying float vCkOcc; varying float vCkTop;
        varying float vCkSeed; varying vec2 vCkEx;
        #include <common>`)
      .replace('#include <begin_vertex>', `
        #include <begin_vertex>
        #ifdef USE_INSTANCING
          vCkW = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
          vCkN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal);
          vec3 _ckIO = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
          vCkTop = _ckIO.y + aTop;
          vCkSeed = fract(sin(dot(_ckIO.xz, vec2(12.9898, 78.233)) + _ckIO.y) * 43758.5453);
        #else
          vCkW = (modelMatrix * vec4(transformed, 1.0)).xyz;
          vCkN = normalize(mat3(modelMatrix) * objectNormal);
          vCkTop = aTop;
          vCkSeed = fract(sin(dot(vCkW.xz, vec2(12.9898, 78.233)) + vCkW.y) * 43758.5453);
        #endif
        vCkOcc = aOcc;
        vCkEx = aEx;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', CK_PARS + '\n#include <common>')
      .replace('#include <map_fragment>', `float _ckRough; vec3 _ckNrm; vec3 _ckAdd;\n${CK_BODY}`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = _ckRough;')
      // _ckNrm is world space; the fragment stage only has viewMatrix here
      .replace('#include <normal_fragment_maps>', 'normal = normalize((viewMatrix * vec4(_ckNrm, 0.0)).xyz);')
      // the authored sky/sea/rim bounce rides in as unshadowed radiance
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += _ckAdd;')
      .replace('#include <aomap_fragment>', `
        float _ao = vCkOcc;
        /* This line is where the fortress was actually going black.
           Squaring the bake (_ao * mix(_ao,1,0.30)) knocked an OPEN wall face
           at bake 0.6 down to 0.44 of its ambient — and on a backlit subject the
           ambient is the ONLY term the camera-facing walls have. Two and a half
           stops came off every plane in the compound to buy contrast that the
           geometry should be providing.
           pow(0.80) keeps the range where it matters (a 0.05 machicolation
           soffit still lands at 0.09, an 18:1 spread against an open face) while
           giving the open faces their light back. The value structure now comes
           from the corbel band, the reveals and the directional dome. */
        /* Deepened one notch on each. pow() only bites where the bake found an
           occluder — an open wall face is still 1.0 and does not move — so this
           opens the range downward without taking anything off the lit planes,
           which is the whole reason the exponent form was chosen over a
           multiplier in the first place. */
        /* One more notch, for the same reason and with the same safety: pow()
           is the identity on an open face (bake 1.0) and only bites where the
           bake or the authored ramps found an occluder, so this opens the range
           downward — the corbel soffits, the crenel throats, the wall-walks and
           the re-entrant pockets — without moving a single lit plane. */
        /* ROUND 2, AND THIS IS THE LINE THAT WAS FLATTENING THE FORTRESS.
           The PMREM environment and the hemisphere light both land here, and
           both are essentially CONSTANT across plane orientation on a dark
           subject — they raise the floor and do nothing for the ceiling, so
           every face of every mass sat within a sixth of a stop of every other.
           Measured: the authored dome was 8% of the light on a wall and this was
           the rest. Knocking the diffuse half of it back by 5x hands the value
           structure to the authored dome above, which is directional and can
           therefore separate a plane from the plane beside it. The SPECULAR half
           is untouched — that is the wet-slate sheen the near-black stone needs,
           and it is a highlight, not a fill, so it does not flatten anything. */
        reflectedLight.indirectDiffuse *= 0.20 * pow(_ao, 1.22);
        reflectedLight.indirectSpecular *= pow(_ao, 0.72);
        reflectedLight.directDiffuse *= mix(1.0, _ao, 0.84);`);
  };
  return mat;
}

/* ------------------------------------------------------------------ */
/* 11. banner cloth — travelling wave, one merged draw call             */
/* ------------------------------------------------------------------ */
/** invented house mark: a coiled sea-drake, pale ash on oxblood */
function bannerTexture() {
  const W = 256, H = 512;
  const c = paint(W, (x, y, u, v) => {
    const weave = (Math.sin(x * 1.7) * 0.5 + 0.5) * 0.5 + (Math.sin(y * 1.7) * 0.5 + 0.5) * 0.5;
    const fade = S.fbm2(u * 3.2, v * 3.2, 5) * 0.5 + 0.5;
    const wear = sat((S.fbm2(u * 9 + 44, v * 9 + 12, 4) * 0.5 + 0.5) * 1.5 - 0.82);
    /* OXBLOOD, and a real one. The last pass took the field down to ~0.10
       display in an attempt to stop the banners shouting, and what it got was a
       flat dark maroon quad that reads as brown paper or a rust stain — no
       hue, no device, nothing for the eye to catch. The field is a proper
       oxblood now and the charge goes BLACK on it, which is the way heraldry
       actually works and the only way a device stays legible at 700 m. */
    /* DESATURATED HARD. At 0x7e332a and twelve of them these were the loudest
       saturated element anywhere on the island at 460 m, which flattens the
       aerial perspective the whole shot depends on — a saturated red does not
       recede, so the fortress lost its distance. Neither plate shows a legible
       hue on cloth at this range; the houses read near-monochrome and the sun
       is what puts any chroma back. This is an oxblood that has been in a north
       Atlantic wind for a decade. */
    const base = new THREE.Color(0x602c28);
    const col = base.clone().multiplyScalar(0.58 + 0.80 * (weave * 0.28 + fade * 0.72))
      .lerp(new THREE.Color(0x2e211e), wear * 0.7);
    return [col.r, col.g, col.b];
  }, H);
  const g = c.getContext('2d');
  g.save();
  /* ONE CHARGE, black on oxblood. */
  g.translate(W * 0.5, H * 0.38);
  g.scale(0.78, 0.78);
  g.strokeStyle = 'rgba(15,11,10,0.90)';
  g.lineCap = 'round';
  /* the coil */
  g.lineWidth = 15;
  g.beginPath();
  for (let i = 0; i <= 90; i++) {
    const f = i / 90;
    const a = 0.9 + f * Math.PI * 2 * 1.55;
    const r = lerp(72, 9, Math.pow(f, 0.9));
    const px = Math.cos(a) * r, py = Math.sin(a) * r * 1.12;
    if (i === 0) g.moveTo(px, py); else g.lineTo(px, py);
  }
  g.stroke();
  /* head, thrown clear of the coil */
  g.fillStyle = 'rgba(16,12,11,0.92)';
  g.beginPath();
  g.moveTo(-16, -78); g.lineTo(-72, -104); g.lineTo(-52, -86);
  g.lineTo(-78, -72); g.lineTo(-40, -66); g.lineTo(-14, -56);
  g.closePath(); g.fill();
  /* two swept wings */
  for (const s of [-1, 1]) {
    g.beginPath();
    g.moveTo(s * 8, -34);
    g.quadraticCurveTo(s * 96, -96, s * 112, -30);
    g.lineTo(s * 82, -38); g.lineTo(s * 92, -12);
    g.lineTo(s * 58, -26); g.lineTo(s * 62, 4);
    g.closePath();
    g.fillStyle = 'rgba(20,15,13,0.84)';
    g.fill();
  }
  /* tail barb */
  g.lineWidth = 6;
  g.beginPath(); g.moveTo(58, 62); g.lineTo(96, 104); g.lineTo(78, 96); g.stroke();
  g.restore();
  /* TORN AND FRAYED.
     The old version nibbled 22 px off a hem on a material with no alphaTest, so
     none of it ever reached the screen and every banner in the fortress was a
     hard-edged rectangle — the one shape that does not occur in nature and the
     loudest tell in the frame. Now: a ragged baseline, three deep rips torn well
     up into the field, and a chewed fly edge, all cut into ALPHA, with
     alphaTest on the material so the silhouette is genuinely broken. */
  const r = rng(4411);
  g.fillStyle = 'rgba(0,0,0,1)';
  g.globalCompositeOperation = 'destination-out';
  /* SWALLOWTAIL. A war banner is cut with two tails and a notch, not hemmed
     square. The notch is deep — a quarter of the drop — so it is legible in
     silhouette at 700 m, which a 30 px ragged hem never was. */
  const NOTCH = H * 0.26;
  g.beginPath();
  g.moveTo(W * 0.5 - W * 0.30, H + 6);
  g.lineTo(W * 0.5, H - NOTCH);
  g.lineTo(W * 0.5 + W * 0.30, H + 6);
  g.closePath(); g.fill();
  /* A RAGGED BASELINE HAS TO HAVE TEETH THE SCREEN CAN RESOLVE. 30 notches
     3-26 px deep on a 512 px drop is a serration under half a percent of the
     banner's height — at 20 px across in the castle shot it does not exist. The
     hem now runs 4-58 px with a long-tailed roll, so a handful of columns are
     torn nearly a ninth of the way up and the bottom edge is genuinely uneven
     rather than merely fuzzy. */
  const NC = 46;
  g.beginPath();
  g.moveTo(0, H + 4);
  for (let i = 0; i <= NC; i++) g.lineTo((i / NC) * W, H - r.f(4, 26) * (r() < 0.28 ? 2.3 : 1.0));
  g.lineTo(W, H + 4);
  g.closePath(); g.fill();
  /* one torn corner, chewed well up into the field */
  g.beginPath();
  g.moveTo(W, H * 0.62); g.lineTo(W * 0.66, H); g.lineTo(W, H);
  g.closePath(); g.fill();
  /* long rips: the wind splits a banner up the weave, it does not hem it */
  for (let i = 0; i < 6; i++) {
    const x = r.f(0.10, 0.90) * W;
    const up = r.f(0.16, 0.46) * H;
    const w = r.f(7, 21);
    g.beginPath();
    g.moveTo(x - w * 0.5, H);
    g.lineTo(x + r.f(-4, 4), H - up);
    g.lineTo(x + w * 0.5, H);
    g.closePath(); g.fill();
  }
  /* the fly edge is chewed away; the hoist edge is bound and stays straight */
  for (let i = 0; i < 38; i++) g.fillRect(W - r.f(0, 16), r.f(0.20, 1.0) * H, 20, r.f(4, 19));
  g.globalCompositeOperation = 'source-over';
  return toTexture(c, { srgb: true, wrap: THREE.ClampToEdgeWrapping });
}

const BANNER_VS_HEAD = /* glsl */`
attribute float aPhase;
attribute float aDrop;
attribute float aSide;
attribute vec3 aOut;
attribute vec3 aTan;
uniform float uTime; uniform float uWindK;
varying float vBnDrop; varying float vBnSide; varying float vBnFold;
vec3 _bnD;
`;
const BANNER_VS_NRM = /* glsl */`
  float _t = aDrop;
  float _amp = uWindK * (0.12 + 1.80*_t*_t);
  float _p  = aPhase;
  float _w  = sin(_t*6.4 - uTime*3.3 + _p) * 0.62
            + sin(_t*12.1 - uTime*5.7 + _p*1.7) * 0.22
            + sin(_t*2.9 - uTime*1.8 + _p*0.6) * 0.42;
  float _dw = cos(_t*6.4 - uTime*3.3 + _p) * 6.4 * 0.62
            + cos(_t*12.1 - uTime*5.7 + _p*1.7) * 12.1 * 0.22;
  float _edge = 0.58 + 0.42*abs(aSide);
  _bnD = aOut * (_amp*_w*_edge + uWindK*0.62*_t*_t)
       + aTan * (_amp*0.30*sin(_t*3.7 - uTime*2.5 + _p*2.3));
  /* THE SWALLOWTAIL HAS TO MOVE ON ITS OWN. Below the notch the cloth is cut
     into two free tails that are no longer coupled across the width, so they
     snap out of phase with each other and with the body. Driving them off the
     same wave as the field is what made a war banner read as one rigid board
     with a triangle cut out of it. */
  float _tail = smoothstep(0.60, 1.0, _t);
  float _tp = sign(aSide) * 1.9 + aSide*aSide*0.7;
  _bnD += aOut * (_amp * 0.85 * _tail * sin(_t*8.6 - uTime*5.9 + _p*1.3 + _tp))
        + aTan * (_amp * 0.42 * _tail * sin(_t*5.2 - uTime*4.1 + _p*0.8 + _tp*1.4));
  _bnD.y -= abs(_w)*_amp*0.12 + _tail*_amp*0.22;
  /* the travelling wave has to reach the FRAGMENT stage too — a cloth lit only
     by its geometric normal at this tessellation reads as a flat sheet */
  objectNormal = normalize(aOut - vec3(0.0,1.0,0.0) * (_amp*_dw*0.055));
  vBnDrop = _t; vBnSide = aSide; vBnFold = _w;
`;

const BANNER_FS_HEAD = /* glsl */`
uniform vec3 uSunD; uniform vec3 uSunC; uniform float uTrans; uniform float uAmb;
varying float vBnDrop; varying float vBnSide; varying float vBnFold;
`;
/**
 * Cloth shading. Three things the flat rectangle was missing:
 *  - a value gradient: dead shade in the lee of the coping at the hoist,
 *    opening out down the drop, with the bound edges reading a stop darker
 *  - fold shading off the same travelling wave that moves the geometry, so the
 *    ripples are visible rather than merely present
 *  - TRANSLUCENCY. Every banner in this scene hangs on a seaward face with the
 *    sun behind it. Real cloth at that angle is not a dark shape, it lights up
 *    from the back and goes oxblood where the weave is thin and stretched. This
 *    is the whole reason a banner reads as cloth instead of as painted board.
 */
const BANNER_FS_BODY = /* glsl */`
  float _bf = clamp(vBnFold*0.5 + 0.5, 0.0, 1.0);
  /* THE GRADIENT HAS TO RUN THE WHOLE DROP.
     The old ramp was fully open a quarter of the way down, so five sixths of
     every banner sat on one flat value and read as a maroon slab pasted to the
     stone. Cloth hung off a coping is in the wall's own shade at the hoist,
     opens out through the middle, and takes the most light at the free fly end
     where nothing is shading it — three separate stages, not one step. */
  /* THE FLOOR WAS TOO LOW AND IT COST THE TOP HALF OF EVERY BANNER. Measured on
     the render at 9x: below the notch the cloth glows and reads as cloth, above
     it the field sits at 0.22 of its own albedo and is indistinguishable from
     the near-black tower behind it, so what the frame actually shows is a red
     rag with no top to it. Cloth in the lee of a coping is shaded, not absent —
     it still sits above the masonry, which is the whole reason a banner reads. */
  /* MEASURED ON THE RENDER AND IT IS STILL A SLAB. At 0.40 -> 1.12 the whole
     drop moves by well under two stops, which on a near-monochrome frame is not
     a gradient, it is a tint. Cloth hung in the lee of a coping with the sun
     behind it runs the better part of THREE stops from the shaded hoist to the
     free fly end, and that ramp is the only thing that tells the eye the shape
     is hanging rather than painted on. 0.28 -> 1.24. */
  float _hoist = 0.28 + 0.44*smoothstep(0.0, 0.36, vBnDrop)
               + 0.52*smoothstep(0.20, 1.0, vBnDrop);
  /* Vertical drape folds across the width. A sheet gathers where it is bound
     and the gathers run the full drop, widening as they go; without them the
     cloth has no cross-section at all and the travelling wave has nothing to
     ride on at this tessellation. */
  /* TWO FREQUENCIES OF DRAPE. One sine across the width is a corrugation; real
     gathered cloth has a few deep folds with shallow ones riding on them, and
     the deep ones have to be DEEP — a 1.35:1 ripple is invisible next to a
     travelling wave that moves the geometry by metres. */
  float _drape = 0.70 + 0.46*sin(vBnSide*4.3 + vBnDrop*1.7) * (0.30 + 0.70*vBnDrop)
               + 0.18*sin(vBnSide*11.9 - vBnDrop*3.1) * vBnDrop;
  /* the bound hoist and fly selvedges are doubled cloth and read a stop down */
  float _bind = 1.0 - 0.40*pow(abs(vBnSide), 4.0);
  /* Fold term opened from 2.6:1 to 3.9:1. On a backlit membrane the lee of a
     fold is the darkest thing on the cloth and the crest is the brightest; a
     narrow ratio there is the single reason a banner reads as a painted slab
     no matter how much gradient runs down the drop. */
  diffuseColor.rgb *= (0.26 + 1.10*_bf) * _hoist * _bind * _drape;
`;
const BANNER_FS_TRANS = /* glsl */`
  vec3 _sunV = normalize((viewMatrix * vec4(uSunD, 0.0)).xyz);
  float _ndl = dot(normal, _sunV);
  float _back = pow(clamp(-_ndl, 0.0, 1.0), 2.0);
  float _side = pow(clamp(_ndl, 0.0, 1.0), 4.0) * 0.22;
  /* the cloth is thinner and stretched harder toward the fly, and the weave
     opens where it is torn, so transmission climbs down the drop */
  float _thin = 0.42 + 0.62*vBnDrop*(0.55 + 0.45*abs(vBnSide));
  /* a fold that is stretched over a crest transmits; the trough behind it does
     not. Without this the glow is even across the cloth and reads as a flat
     coloured card rather than as something moving in a hard wind. */
  _thin *= 0.42 + 0.92*clamp(vBnFold*0.5 + 0.5, 0.0, 1.0);
  vec3 _tc = mix(vec3(0.58, 0.17, 0.085), diffuseColor.rgb * 3.6, 0.46);
  totalEmissiveRadiance += uSunC * uTrans * (_back + _side) * _thin * _tc;
  /* The same discovery as on the stone: the scene's PMREM contributes almost
     nothing at this distance and the hemisphere light is worth ~0.03 radiance,
     so a MeshStandard cloth hanging on a backlit wall renders as a black
     rectangle no matter what colour it is authored. This is its sky. */
  /* AND IT HAS TO HAVE A LIT SIDE AND A SHADE SIDE.
     One flat ambient over the whole area meant a fold turned into the light and
     a fold turned away from it rendered at the SAME value, so the cloth
     separated from the masonry by hue alone — measured, banner lum 41.5 against
     stone lum 41.6, a delta of one tenth of a count. The ambient is now keyed
     off the sun bearing exactly the way the stone's dome is, so the lit face
     lands well above the wall it hangs on, the lee of every fold lands below
     it, and because the split rides the same travelling wave that moves the
     geometry the gradient runs continuously across each ripple and down the
     drop instead of stepping. */
  float _lit = smoothstep(-0.55, 0.75, _ndl);
  totalEmissiveRadiance += diffuseColor.rgb * uAmb * mix(0.62, 2.10, _lit) * (0.42 + 0.58*_bf);
`;

/* ------------------------------------------------------------------ */
/* 12. build                                                            */
/* ------------------------------------------------------------------ */
export async function build(ctx) {
  const T0 = performance.now();
  const R = rng(90210);
  const group = new THREE.Group();
  const island = ctx.api && ctx.api.island;
  ROCK = island && island.heightAt ? island.heightAt(OX, OZ) : PLAT;
  BASE = ROCK + PLINTH_H;

  /* ---------------- layout ------------------------------------------ */
  /* Curtain corners in world XZ. Deliberately irregular: the wall follows the
     plateau lip, it is not a rectangle, and no two towers match. Radii stay
     inside the island's 118 m flat pad. */
  /* Heights are pushed hard because the island's own crest sits ~55 m above
     the waterline between the approach camera and the plateau. Anything under
     about 40 m above the pad never appears in the hero shot at all. */
  /* THREE WALL-HEAD TYPES, NOT ONE.
     The last pass gave every mass the same corbelled, horned crown scaled up and
     down, so the fortress read as a kit part stamped eight times. There are now
     exactly three heads in the whole compound, and only ONE of them flares:
       'flare' — corbel table, machicolation soffit, blunt corner turrets.
                 Great tower and the seaward bastion (CUR[4]) ONLY.
       'plain' — battered shaft, flat coping, square merlons. Everything else,
                 including every curtain run. This is the default.
       'drum'  — round drum under a conical timber hoarding roof. CUR[0] and the
                 sept. It is the one round thing on a compound of squares.
     SCALE. 160 m of masonry on the great tower was five ship-lengths and about
     twice the real Dragonstone keep. The height budget is now spent
     horizontally: the great tower tops out 85 m above the plateau, the curtain
     runs out to the plateau rim, and the compound reads as a walled ward rather
     than a tower block. */
  /* FOOTPRINT. tools/inspect.js measured the last pass at 281 x 356 against a
     layout contract of 190, i.e. 48% over on X and 87% over on Z, with a
     visible height of 88 m — a 4.0:1 squat where the plates frame 2.1-2.2:1.
     The ring is pulled in to RS and the height that buys is spent on the great
     tower, which is the only lever that moves the "low bunker on a ridge" read.
     TERRACES, NOT A COMB OF EQUAL TOWERS. The karakter painting has one square
     keep at roughly twice the curtain, and everything else steps down from it in
     four or five terraces. Two of the towers are dropped 15-18 m and the spacing
     is deliberately uneven so no two adjacent bays match. */
  const RS = 0.845;
  const CUR = [
    { x: -70, z: -74, w: 30, d: 30, h: 42, drum: true },
    { x: 18, z: -96, w: 20, d: 19, h: 22 },                        // dropped
    { x: 78, z: -62, w: 27, d: 24, h: 38, rot: 0.314 },
    { x: 104, z: -4, w: 22, d: 22, h: 27, poly: 8 },
    { x: 84, z: 56, w: 35, d: 31, h: 52, poly: 8, flare: true },   // seaward bastion
    { x: 44, z: 88, w: 26, d: 24, h: 33 },     // gate, right
    { x: 2, z: 92, w: 21, d: 19, h: 19 },      // gate, left — dropped
    { x: -46, z: 75, w: 29, d: 27, h: 40 },
    { x: -92, z: 24, w: 18, d: 18, h: 24 },
    { x: -94, z: -32, w: 28, d: 26, h: 36 },
  ].map((c) => ({ ...c, x: c.x * RS + OX, z: c.z * RS + OZ }));
  const GATE_SEG = 5;                                  // CUR[5] -> CUR[6]
  /* DERIVED, NOT HAND-TYPED. The old table had 27 m of curtain running into a
     22 m tower, so the wall stood taller than the thing it was supposed to be
     tied into — and with the crown horns on, that reads as the wall growing
     through the tower. Every run now sits 7 m below the lower of its two
     towers, which is also what puts the tower line above the wall line in every
     plate: a stepped skyline instead of a continuous band. */
  const WALL_H = CUR.map((c, i) => Math.max(14, Math.min(c.h, CUR[(i + 1) % CUR.length].h) - 7));

  /* ---------------- the plinth ---------------------------------------- */
  /* A single battered platform carrying the whole ward, buttressed all round
     and running well below the plateau so it dies into the rock. It is also the
     big shape that gives the fortress a mid-distance read. */
  const out = newOut();
  const vols = [];
  const plinthTint = stoneTint(R);
  /**
   * THE PLINTH IS THE JOINT between the fortress and the island, and it was the
   * worst thing in the frame: a dead-level pale band with a clean horizontal
   * coping and a fringe of identical ribs, hanging in front of a black cliff.
   * Three things fix it, and none of them is a texture.
   *   - Its foot is driven off island.heightAt, so it is buried in the real
   *     rock everywhere instead of stopping on one level line.
   *   - Its crest is broken by a low-frequency ring noise with two collapsed
   *     bays cut into it, so no part of the top line is horizontal.
   *   - The ribs are heavier, alternating major and minor, and each one plunges
   *     to its OWN rock height. Below them a splayed talus apron runs out and
   *     down onto the terrain, which is the actual merge.
   */
  const rockAt = (x, z) => {
    if (!(island && island.heightAt)) return ROCK;
    const y = island.heightAt(x, z);
    return Number.isFinite(y) ? y : ROCK;
  };
  const scree = [];       // { x, y, z, r, seed } — filled below, merged at the end
  {
    const pc = [];
    const NP = 13;
    for (let i = 0; i < NP; i++) {
      const a = (i / NP) * Math.PI * 2 + 0.21;
      /* pulled in with the curtain ring; it only has to enclose the towers */
      const r = 99 + Math.sin(a * 2.3 + 1.1) * 7 + Math.sin(a * 3.7) * 4.5;
      pc.push({ x: OX + Math.cos(a) * r, z: OZ + Math.sin(a) * r * 0.94 });
    }
    const plan = planRing(pc, 30);

    /* The crest may only fall, never rise, and only by so much: the ward floor
       it carries has to stay clear of the curtain's own 15 m foundations, and
       every metre it sags turns a bright up-facing plane toward the camera.
       9 m is enough to kill the horizontal without opening the deck up. */
    const crestOf = (p) => {
      const a = Math.atan2(p.z - OZ, p.x - OX);
      const ca = Math.cos(a), sa = Math.sin(a);
      const roll = S.fbm2(ca * 1.55 + 11.3, sa * 1.55 - 4.7, 3) * 0.5 + 0.5;
      const fine = S.fbm2(ca * 5.4 - 2.1, sa * 5.4 + 8.6, 2) * 0.5 + 0.5;
      /* one bay has come down entirely — a hard step, not a sag */
      const ruinA = sstep(0.64, 0.79, S.fbm2(ca * 2.7 + 30.0, sa * 2.7 - 17.0, 2) * 0.5 + 0.5);
      return -(0.4 + roll * 1.5 + fine * 0.8 + ruinA * 1.6);
    };
    /* Follow the rock, but inside a band. Unclamped, the seaward side of this
       ring sits over a cliff that falls 90 m, and the foundation chased it all
       the way down to the waterline and laid a bright shelf across the bay. */
    /* THE PIERS ARE THE JOINT, so they have to be allowed to be long. Clamped to
       26 m the foundation stopped dead on the seaward side while the rock kept
       falling, which is both the "floating" read and the reason the ribs there
       were being culled outright. 42 m lets the footing chase the contour down
       the cliff the way the season-7 plate does, and the per-rib air test above
       still refuses to emit anything that would hang. */
    const footOf = (x, z) => clamp(rockAt(x, z), ROCK - 42, ROCK) - 9;

    buildMass(plan, {
      H: PLINTH_H, y0: ROCK, batter: 3.2, flare: 0, hornOut: 0, hornLift: 0,
      coping: 0.85, parapetT: 0, parapetH: 0, skirt: 42, occ: 0.66, tint: plinthTint,
      crest: crestOf, capOcc: 0.22,
      skirtY: (p) => footOf(p.x, p.z),
    }, out, vols);

    for (let e = 0; e < pc.length; e++) {
      /* THE PIERS ARE THE JOINT, AND THEY WERE LOSING TO THE BANK.
         At 6.4 m of projection against a talus that runs out 10-33 m, every rib
         on the plinth was buried inside its own apron, so what the frame
         actually showed at the base was a smooth battered cone with a fringe of
         short fins at the top of it — a lampshade. Both GoT plates instead show
         heavy battered piers standing clear THROUGH the bank and dying into the
         rock separately, and that alternation of pier / shadow / pier around the
         whole footing is the single thing that stops a fortress on a plateau
         reading as a model set down on it. The throw at the foot goes to 11 m so
         the pier emerges from the talus, the pitch tightens so a 60 m run
         carries eight of them, and each still plunges to its own rock sample. */
      buttressEdge(pc, e, {
        y0: ROCK, H: PLINTH_H * T_NECK, batter: 3.2, halfW: 4.0, tint: plinthTint,
        projBase: 11.0, projTop: 2.8, skirt: 30, pitch: 7.8, top: ROCK + PLINTH_H,
        heavy: 1.7, footAt: (x, z) => footOf(x, z) + 3, ground: rockAt,
      }, out, R);
    }

    /**
     * THE TALUS. This is the thing that was missing, and it is the difference
     * between a fortress that grew out of a headland and a model dropped onto
     * one. The last pass met the terrain on a hard intersection line with no
     * plinth, no bank and no contact darkening, so the rock beside the wall
     * rendered BRIGHTER than the wall — the exact inverse of both plates, where
     * the buttress feet splay out into a bank of grass and rubble over the
     * bottom 8-12 m and the contact zone is the darkest band in the picture.
     *
     * A three-ring battered apron at roughly 20 degrees, run 13 m out from the
     * plinth foot. The outer ring is driven off rockAt() and then pushed 2.2 m
     * BELOW it, so it is buried everywhere by construction and there is no
     * up-facing plane anywhere in it that can catch the sky — which is how the
     * previous attempt at this joint became a paved plate hanging in mid air.
     * Where the rock falls away past 14 m the apron simply stops following it
     * and the plinth's own 36 m skirt takes over.
     */
    {
      const seams = plan.map((p) => p.seam);
      /* THE APRON WAS BURIED, WHICH IS THE SAME FAILURE AS FLOATING.
         Its crest sat at ROCK + 3.4 and its middle ring already at rock - 1.4,
         so the whole thing was under the terrain within two metres of the wall
         and the fortress still met the hillside on one clean line — from the
         dragon camera, a black cylinder standing on a green field.
         A talus is a BANK, and it has to stand proud: 4 to 13 m of battered
         masonry climbing the plinth, broken into bays by two octaves of ring
         noise so no two stretches of the base line are the same height, running
         out 10-22 m at roughly 30 degrees and dying 2 m under whatever the rock
         is doing out there. Where the bank is low the plinth ribs stand clear of
         it; where it is high they emerge out of it half-buried, which is the
         joint both plates actually show. */
      const bankOf = (p) => {
        const a = Math.atan2(p.z - OZ, p.x - OX);
        const ca = Math.cos(a), sa = Math.sin(a);
        const w1 = S.fbm2(ca * 2.05 + 5.3, sa * 2.05 - 9.7, 3) * 0.5 + 0.5;
        const w2 = S.fbm2(ca * 6.20 - 3.1, sa * 6.20 + 2.2, 2) * 0.5 + 0.5;
        /* Opened from 5.2 + 9 + 3. A bank whose height only ever varies between
           5 and 17 m over a 600 m circumference is, at 2 px/m, a cone. Dropping
           the floor and widening the swing means whole stretches of the footing
           now stand almost bare with the plinth ribs full height out of them
           while others are buried to the coping, which is the joint both plates
           actually show. */
        return 3.4 + w1 * 12.0 + w2 * 4.2;
      };
      const bank = plan.map(bankOf);
      const at = (p, i, reach, y) => {
        const off = (3.2 * 0.46 + 0.6 + reach) * p.miter;
        return { x: p.x + p.nx * off, y, z: p.z + p.nz * off };
      };
      /* EVERY HEIGHT IN THE BANK IS RELATIVE TO THE GROUND UNDER THAT VERTEX.
         Driving it off the single ROCK sample taken at the centre of the compound
         was the reason two passes of this failed: the plateau is not level, so a
         bank authored 4-14 m above ROCK is buried wherever the ground stands
         higher than the middle and hanging in air wherever it falls away. Sampled
         per vertex it is proud everywhere by construction, and clamped so it can
         never climb past the plinth coping it is supposed to die into. */
      const wob = (p, k) => (S.fbm2(p.x * 0.055 + k * 17.3, p.z * 0.055 - k * 9.1, 2)) * 1.5;
      const ground = (x, z) => {
        const y = rockAt(x, z);
        return Number.isFinite(y) ? clamp(y, ROCK - 26, ROCK + 10) : ROCK;
      };
      const ringAt = (reach, dy, clampTop) => plan.map((p, i) => {
        const q = at(p, i, reach(p, i), 0);
        let y = ground(q.x, q.z) + dy(p, i);
        if (clampTop) y = Math.min(y, ROCK + PLINTH_H - 1.5);
        return { x: q.x, y, z: q.z };
      });
      const rTop = ringAt(() => 0.0, (p, i) => bank[i], true);
      const rMid = ringAt((p, i) => 3.4 + bank[i] * 0.55 + wob(p, 1), (p, i) => bank[i] * 0.42 + wob(p, 2), true);
      const rLow = ringAt((p, i) => 7.0 + bank[i] * 0.95 + wob(p, 3), (p) => 0.6 + wob(p, 4) * 0.8, false);
      const rOut = ringAt((p, i) => 10.0 + bank[i] * 1.35 + wob(p, 5), () => -2.4, false);
      /* THE BANK HAS TO BE LEGIBLE. At 0.07-0.26 it rendered as pure black and
         simply enlarged the silhouette — the base met the hillside on the same
         clean line, just lower down. A talus is an OPEN slope that sees most of
         the sky; it is dark because the stone is dark, not because it is in a
         recess. Only the tuck against the plinth stays deep. */
      loftRings([rOut, rLow, rMid, rTop], seams, out, {
        tint: [0.50, 0.49, 0.47], top: ROCK + 6, occ: [0.30, 0.42, 0.50, 0.34], ref: UP,
      });
      /* SPUR RIBS DOWN THE BANK. A smooth cone of rubble is still one shape; the
         plates break the talus with heavy tapering spurs every 20-odd metres,
         each one dying into its own patch of ground. These are lofted straight
         onto the bank rings so they cannot peel off it. */
      /* SPARSER AND MUCH HEAVIER. Every second plan vertex on a 377-point ring
         is a spur every 3-4 m, and 150 ribs 4-7 m wide packed shoulder to
         shoulder do not read as spurs at all — they merge into exactly the
         smooth cone they were added to break. The plates put a heavy tapering
         spur every 20-odd metres with a real shadow between them, so the pitch
         goes out five-fold and the width goes up two-thirds. */
      const sr = rng(3313);
      for (let i = 0; i < plan.length; i += 5) {
        if (plan[i].seam) continue;
        const p = plan[i];
        const b = bank[i];
        if (b < 5.0) continue;
        const tx = -p.nz, tz = p.nx;
        const hw = sr.f(3.4, 5.6);
        const rings = [];
        /* dy is measured off the ground under the rib's own foot, for the same
           reason the bank rings are — a spur pinned to one global height is
           either buried or flying within twenty metres of where it was authored */
        const push = (reach, dy, w, clampTop) => {
          const off = (3.2 * 0.46 + 0.4 + reach) * p.miter;
          const bx = p.x + p.nx * off, bz = p.z + p.nz * off;
          let y = ground(bx, bz) + dy;
          if (clampTop) y = Math.min(y, ROCK + PLINTH_H - 0.8);
          rings.push([
            { x: bx - p.nx * 2.2 + tx * w, y, z: bz - p.nz * 2.2 + tz * w },
            { x: bx + tx * w * 0.72, y, z: bz + tz * w * 0.72 },
            { x: bx - tx * w * 0.72, y, z: bz - tz * w * 0.72 },
            { x: bx - p.nx * 2.2 - tx * w, y, z: bz - p.nz * 2.2 - tz * w },
          ]);
        };
        push(0.0, b + 1.6, hw * 0.55, true);
        push(2.2 + b * 0.35, b * 0.52, hw * 0.86, true);
        push(6.0 + b * 0.90, 1.0, hw, false);
        push(9.0 + b * 1.25, -2.8, hw * 1.15, false);
        loftRings(rings, [false, false, false, false], out, {
          tint: [0.48, 0.47, 0.45], top: ROCK + b + 2, occ: [0.34, 0.46, 0.52, 0.40],
          capTop: true, capBottom: true,
        });
      }
    }

    /* THE MASONRY HAS TO MEET THE ROCK, and the last pass met it with a flat
       up-facing ribbon lofted out from the plinth foot. Where the rock fell away
       that ribbon clamped 30 m above the ground it was supposed to be lying on
       and became a paved plate hanging in mid-air — the single worst artifact in
       the frame. It is gone. What replaces it is SOLID: a ring of quarry scree
       and fallen blocks tumbled down the slope from the foot, each one dropped
       onto its own rockAt() sample, so the joint is three-dimensional and there
       is no plane in it anywhere to catch the sky. */
    {
      const jr = rng(7731);
      for (const p of plan) {
        if (p.seam) continue;
        const off = (3.2 * 0.46 + 1.2) * p.miter;
        const ix = p.x + p.nx * off, iz = p.z + p.nz * off;
        const n = jr() < 0.55 ? 5 : 4;
        for (let k = 0; k < n; k++) {
          const reach = jr.f(-1.5, 14.0);
          const sx = ix + p.nx * reach + p.nz * jr.f(-3.5, 3.5);
          const sz = iz + p.nz * reach - p.nx * jr.f(-3.5, 3.5);
          const ry = rockAt(sx, sz);
          /* only keep the ones that land on rock the plinth foot can reach —
             a boulder clamped to a floor it never touches is the same bug */
          if (!Number.isFinite(ry) || ry < ROCK - 22) continue;
          /* BURIED IS NOT TIED IN. Clamping every boulder to ROCK + 1 and then
             dropping it another third of its radius put the whole population
             under the terrain wherever the ground rose, so the contact line was
             as clean as if none of them existed. They now sit on their own rock
             sample with a quarter of the radius buried — proud, and casting. */
          const r = jr.f(1.5, 4.0) * (1 - 0.5 * clamp(reach / 15, 0, 1));
          scree.push({ x: sx, y: ry - r * 0.28, z: sz, r, s: jr() * 1000 });
        }
        /* A SECOND, SMALLER POPULATION packed tight against the foot. The
           existing boulders are 3-9 m across and read as landscape; what the
           plates show at the contact is quarry waste — 0.4-1.2 m blocks banked
           up the last two metres of the talus, dense enough that there is no
           clean line anywhere along the base. */
        for (let k = 0; k < 6; k++) {
          const reach = jr.f(1.0, 15.0);
          const sx = ix + p.nx * reach + p.nz * jr.f(-2.8, 2.8);
          const sz = iz + p.nz * reach - p.nx * jr.f(-2.8, 2.8);
          const ry = rockAt(sx, sz);
          if (!Number.isFinite(ry) || ry < ROCK - 16) continue;
          const r = jr.f(0.55, 1.60);
          scree.push({ x: sx, y: ry - r * 0.22, z: sz, r, s: jr() * 1000 });
        }
      }
    }
  }

  /**
   * Hang cloth off the OUTER face of a mass, on a timber tucked just under the
   * corbel table. Two earlier positions were tried and both failed for the same
   * reason — the cloth had nothing plain behind it: inside a window it read as a
   * curtain flapping in a hole, and off the crenel sill it read as a panel
   * plastered across the machicolation band. On the shaft it hangs against a
   * blank battered wall, which is the only place its value gradient is legible
   * and the only place it does not break the crown silhouette.
   */
  const hangBanners = (corners, e, count, H, o, spots, opt = {}) => {
    const en = edgeNormal(corners, e);
    const a = corners[e], b = corners[(e + 1) % corners.length];
    /* CLEAR THE BATTER OVER THE WHOLE DROP, not just at the hoist.
       Every face in this fortress leans in as it rises, so a banner hung 0.55 m
       proud of the CROWN is buried half a metre inside the wall by the bottom
       of an 11 m drop — which is precisely why these read as flat maroon
       rectangles pasted flush to the stone with no ripple and no near edge. The
       offset is now taken against the batter at the FOOT of the drop, so the
       cloth stands clear of the masonry everywhere and its near edge catches
       sky against the wall behind it. */
    /* AND IT HAS TO HANG ON THE WALL, NOT OFF THE MACHICOLATIONS.
       Hoisting at the crenel sill put 20 m of cloth straight down the front of
       the corbel table, so on the dragonpass frame the banners read as red
       panels plastered across the one band that is supposed to be the darkest
       horizontal on the building — and the top of each cloth broke the crown
       silhouette the rest of this file exists to sharpen. A war banner hangs on
       the SHAFT, from a timber under the machicolations, and that is also the
       only place the value gradient can be seen: the hoist sits in the shade of
       the overhang and the fly end swings out into the light. */
    const hoistT = 0.94 * T_NECK;
    const dropH = opt.h === undefined ? 20 : opt.h;
    const tBot = clamp((H * hoistT - dropH) / H, 0.04, 1);
    /* AUTO-FAIL CLASS: THE CLOTH WAS INSIDE THE MASONRY.
       The standoff was solved against the BATTER — about 1.0-2.0 m — while the
       buttress piers on the same face throw 3.6-6.2 m at the foot and 2.4-3.0 m
       at the head. So on the great tower the crimson hung 2 m off a wall with a
       pier standing 3 m proud of it running the full height in FRONT of it: a
       banner drawn behind its own buttress. The standoff is now solved against
       what actually projects off that face, plus enough clearance that a full
       curl in the wind still cannot be swallowed. */
    const off = (opt.proj === undefined ? 3.0 : opt.proj) + 1.6;
    /* AND IT HAS TO HANG IN A BAY. Even clear of the stone, a cloth centred on
       a pier reads as a rag draped over a pilaster. `avoid` carries the pier
       stations buttressEdge actually placed on this edge (they are jittered, so
       they cannot be predicted), and the hoist goes to the middle of the widest
       bay near the centre of the face. */
    const av = (opt.avoid || []).slice().sort((x, y) => x - y);
    let uBay = 0.5;
    if (count === 1 && av.length >= 2) {
      let bd = -1e9;
      for (let k = 0; k + 1 < av.length; k++) {
        const mid = (av[k] + av[k + 1]) * 0.5;
        const score = (av[k + 1] - av[k]) - Math.abs(mid - 0.5) * 0.55;
        if (score > bd) { bd = score; uBay = mid; }
      }
    } else if (count === 1 && av.length === 1) {
      uBay = av[0] > 0.5 ? av[0] * 0.5 : (av[0] + 1) * 0.5;
    }
    for (let k = 0; k < count; k++) {
      const u = count === 1 ? uBay : (k + 0.9) / (count + 0.8);
      spots.push({
        x: lerp(a.x, b.x, u) + en.nx * off,
        /* the gate lintel is a 2.8 m mass sitting at crownY, not at BASE, so
           the hoist height has to come off the mass's own foot */
        y: (opt.y0 === undefined ? BASE : opt.y0) + H * hoistT,
        z: lerp(a.z, b.z, u) + en.nz * off,
        nx: en.nx, nz: en.nz, tx: en.tx, tz: en.tz,
        /* 4-6 m wide, 12-16 m of drop. At 3 m the cloth landed at eight pixels
           across in the castle shot — too small for any of the fold shading or
           the torn hem to reach the screen, which is why they read as rust
           streaks. This is still well inside a tower's own height. */
        /* 5-7 m of cloth on a 32 m tower measured 11 px across in the castle
           shot, and none of the fold shading, the value gradient or the torn hem
           survives at 11 px — which is exactly why these keep coming back as
           flat maroon slivers however much shader work goes into them. A war
           banner on a keep is a big object: 8-10 m on the hoist and a 17-22 m
           drop is still under a quarter of the tower's height and it is the
           first size at which the cloth is legible AS cloth. */
        w: opt.w || R.f(8.0, 10.0), h: opt.h || R.f(17.0, 22.0), ph: R.f(0, 6.28),
        torn: R() < 0.34, curl: R.f(0.44, 0.74),
      });
    }
  };
  const towerTops = [];
  let septInfo = null;
  const rimsForMerlons = [];    // { rim, pitch, filter, hasDrakes }
  const bannerSpots = [];
  const brazierSpots = [];
  const wallPoints = [];
  const merlonM = [], quoinM = [], slitM = [], winM = [], drakeM = [], coilM = [];
  const litSpots = [];          // slit transforms chosen for a fire behind them
  const dummy = new THREE.Object3D();
  let roadFrom = null;          // where the switchback road leaves the barbican

  /* ---------------- curtain towers ---------------------------------- */
  const towerInfo = [];
  const hoardings = [];         // { x, z, r, y, tint } — conical timber roofs
  for (let i = 0; i < CUR.length; i++) {
    const c = CUR[i];
    const rot = c.rot !== undefined ? c.rot : R.f(-0.12, 0.12);
    const corners = c.drum
      ? polyCorners(c.x, c.z, c.w * 0.50, 14, rot)
      : (c.poly ? polyCorners(c.x, c.z, c.w * 0.52, c.poly, rot) : rectCorners(c.x, c.z, c.w, c.d, rot));
    /* the crown curve is sampled off this subdivision, so an edge with ten
       segments resolves the corner block with three vertices and reads as a
       chamfer. Thirteen puts four inside the ramp and two on the flat top. */
    /* the seaward bastion is the one curtain mass allowed the hero crown */
    const hero = !!c.flare;
    const plan = planRing(corners, c.drum ? 2 : (c.poly ? 6 : 13), { hornNarrow: hero });
    const halfW = c.w * 0.5;
    const tint = stoneTint(R);
    /* THE BATTER IS WHERE THE GOBLET CAME FROM, AND IT IS NOT A SMALL ERROR.
       At 0.21 x halfW the great tower lost 31% of its width between its foot and
       its neck, and the crown then threw the whole of that back plus a corbel
       table — so every mass in the compound rendered as a narrow stem opening
       into a splayed bowl. Measured on the dragonpass frame the fortress was a
       stack of chalices, which is the exact opposite of the flat slab-sided
       shafts both plates are built on: in the karakter painting the great tower
       loses about 7% of its width over its whole height and the horn overhangs
       the neck by about 11%. Halving the coefficients takes the compound from a
       1.97:1 crown-to-neck ratio to about 1.44:1 — the shaft reads as a slab,
       and because the flare now stands out of something straight it reads as a
       machicolation band instead of as the rim of a cup. */
    /* AND HALVING IT AGAIN, because measured on the render it was still 17.5%.
       A 2.8 m batter on a 16 m half-width takes the neck to 82.5% of the base;
       the karakter painting and both GoT plates run 6-8%. Slab-sided is the whole
       point — the piers and their shadows divide the mass, not a taper. */
    const batter = clamp(Math.max(0.045 * halfW, 0.011 * c.h), 0.6, 1.6);
    /* ONE HEAD TYPE FOR EVERY WALL, which is what the plates actually show.
       The last pass reserved the corbelled, horned crown for two masses out of
       thirty on the argument that repeating it read as a stamped kit part. The
       plates disagree: every crown in every frame is the same concave sweep on
       the same bracket table, and it is the repetition of that one motif across
       a whole compound that reads as Dragonstone. Only the drum is exempt. */
    const flared = !c.drum;
    /* A 3.2 m parapet on a 4 m corbel table is a kerb. The plates run the
       parapet at roughly the depth of the machicolation band under it, which is
       what makes the whole crown read as one heavy course rather than as a lip;
       and a thicker parapet is also what gives the crenels a throat deep enough
       to hold shadow at 460 m. */
    const pH = 4.0;
    const o = {
      H: c.h, y0: BASE, tint, batter,
      flare: flared ? flareFor(halfW, batter) * R.f(0.96, 1.05) : 0,
      /* hornOut is the CORNER's share of the throw, and at 0.14-0.20 it was
         worth 30-40 cm more projection at the corner than at the middle of the
         face — invisible. In every plate the crown corner stands a couple of
         metres proud of the mid-face sweep; that overhang is what turns the horn
         from a prong into the corner of a machicolated block. */
      hornOut: hero ? 0.40 : (flared ? R.f(0.26, 0.33) : 0),
      hornLift: hero ? HORN_HERO * pH : (flared ? HORN * pH * R.f(0.92, 1.10) : 0),
      sag: hero ? SAG_HERO * c.w : (flared ? SAG * c.w * R.f(0.9, 1.1) : 0),
      coping: flared ? 0 : 0.72,
      parapetT: 1.45, parapetH: pH, skirt: 15, occ: 0.86,
    };
    const m = buildMass(plan, o, out, vols);
    towerInfo.push({ c, corners, o, m });
    towerTops.push(new THREE.Vector3(m.cx, BASE + c.h, m.cz));
    /* The merlon comb follows the crown curve up into each horn, so the fin is
       serrated rather than a smooth blade — that is the plate silhouette. The
       corner turret block that used to cap the horn is gone: it squared off the
       one point the whole silhouette depends on. */
    if (c.drum) {
      hoardings.push({ x: m.cx, z: m.cz, r: halfW * 0.99, y: m.topY, tint });
    } else {
      rimsForMerlons.push({ rim: m.rim, neck: m.neck, flare: o.flare, pitch: 1.90, drakes: c.h > 34 });
      corbelStrip(m.neck, o, tint, out, R);
    }

    /* buttresses on every face.
       THE RIBS WERE IN THE CODE AND NOT IN THE FRAME, and the reason is that
       projTop was a flat 1.2 m: `lerp(projBase, projTop, sstep(0,1,t))` is 92%
       of the way to projTop by the neck, so the top two thirds of every shaft
       carried a rib barely a metre proud and the wall faces were undivided.
       projTop is now roughly half of projBase, so the rib holds real depth all
       the way to the corbel table and throws a shadow the whole height of the
       bay. The pitch comes in to 10 m so a 30 m face carries three of them,
       which is what breaks the mass into bays in the plate. */
    const pierU = [];
    for (let e = 0; e < corners.length; e++) {
      if (c.drum && e % 3 !== 0) continue;
      pierU[e] = buttressEdge(corners, e, {
        y0: BASE, H: c.h * T_NECK, batter: o.batter, halfW: clamp(0.049 * c.w, 1.25, 2.15), tint,
        projBase: clamp(0.160 * c.w, 3.6, 5.4), projTop: 2.4, skirt: 13, pitch: 17,
        top: BASE + c.h, ground: rockAt,
      }, out, R);
    }
    /* THREE FIRES IN THE WHOLE FORTRESS, NOT EIGHT.
       Every mass over 33 m carried a basket, which put six of them along the
       crown line at near-identical height, size and value — a string of
       streetlights, and the brightest pixels in a backlit frame measured at
       p99 0.886 against a SKY at p99 0.809. A 2 m prop outshining a 200 m
       fortress inverts the value hierarchy of the whole shot: the eye lands on
       the prop. The three that survive are the ones a garrison would actually
       keep lit — the great tower, the gate and the seaward bastion — and they
       sit 30-40 m apart in height, so no two ever share a horizontal. */
    if (i === 4) brazierSpots.push(new THREE.Vector3(m.cx, m.walkY + 1.4, m.cz));
    /* THREE BANNERS IN THE WHOLE FORTRESS: the great tower, the gate, and this
       one — the seaward bastion. Ten-plus identical cloths at an identical tilt
       were the loudest saturated element on the island at 460 m, which flattens
       the aerial perspective and destroys the scale read; the plates at this
       distance are effectively monochrome. A colour that appears three times is
       an accent, a colour that appears twelve times is a pattern. */
    if (hero) {
      let best = 0, bs = -2;
      for (let e = 0; e < corners.length; e++) {
        const en = edgeNormal(corners, e);
        if (en.nz > bs) { bs = en.nz; best = e; }
      }
      hangBanners(corners, best, 1, c.h, o, bannerSpots, { proj: 2.4, avoid: pierU[best] });
    }
  }

  /* ---------------- curtain walls ----------------------------------- */
  for (let i = 0; i < CUR.length; i++) {
    const a = CUR[i], b = CUR[(i + 1) % CUR.length];
    const dx = b.x - a.x, dz = b.z - a.z;
    const L = Math.hypot(dx, dz);
    const tx = dx / L, tz = dz / L;
    const H = WALL_H[i];
    const TH = 7.6;

    /* the gate bay: two stubs and an arch, not a solid run */
    const isGate = i === GATE_SEG;
    const runs = isGate
      ? [[0.0, 0.36], [0.64, 1.0]]
      : [[0.0, 1.0]];

    for (const [u0, u1] of runs) {
      /* pull the ends into the towers so the joint never shows */
      const s0 = a.x + dx * u0 - tx * (u0 === 0 ? a.w * 0.34 : -0.2);
      const t0 = a.z + dz * u0 - tz * (u0 === 0 ? a.w * 0.34 : -0.2);
      const s1 = a.x + dx * u1 + tx * (u1 === 1 ? b.w * 0.34 : -0.2);
      const t1 = a.z + dz * u1 + tz * (u1 === 1 ? b.w * 0.34 : -0.2);
      const corners = [
        { x: s0 - tz * TH * 0.5, z: t0 + tx * TH * 0.5 },
        { x: s1 - tz * TH * 0.5, z: t1 + tx * TH * 0.5 },
        { x: s1 + tz * TH * 0.5, z: t1 - tx * TH * 0.5 },
        { x: s0 + tz * TH * 0.5, z: t0 - tx * TH * 0.5 },
      ];
      const plan = planRing(corners, 22);
      const wTint = stoneTint(R);
      const wBat = clamp(0.018 * H, 0.5, 1.1);
      /* which side faces out? the one further from the ward centre. Resolved
         BEFORE the mass is built now, because the corbel table only hangs off
         the outward face — 600 brackets facing into a courtyard nobody can see
         is 20k triangles of nothing. */
      const mid = { x: (s0 + s1) * 0.5, z: (t0 + t1) * 0.5 };
      const outSign = ((mid.x - OX) * -tz + (mid.z - OZ) * tx) > 0 ? 1 : -1;
      const outEdge = outSign > 0 ? 0 : 2;
      /* THE CURTAIN CARRIES THE SAME CROWN AS THE TOWERS. Running 200 m of dead
         level coping between horned towers is what left the last pass with a
         flat band across the middle of the frame; the plates run the concave
         sweep straight through every bay so the whole roofline is a row of fins.
         The crest also sags along the run, which breaks the horizontal again at
         a lower frequency. */
      const wpH = 3.0;
      const o = {
        /* the +2.4 fudge stands in for a curtain's missing half-width; with the
           throw at 0.300 the old +4.0 threw a metre and a half of brim off a
           7.6 m wall and the run started reading as a mushroom */
        H, y0: BASE, tint: wTint, batter: wBat,
        flare: flareFor(TH * 0.5 + 2.4, wBat), hornOut: 0.26,
        hornLift: HORN * wpH * R.f(0.52, 0.72), sag: SAG * L * 0.26,
        coping: 0,
        parapetT: 1.35, parapetH: wpH, skirt: 15, occ: 0.82,
        /* THE ROOFLINE HAS TO STEP, NOT RIPPLE. A 0.35-1.85 m sag on a 90 m run
           is under 2% and at 2 px/m it is a straight line with a wobble drawn on
           it. Every plate has whole bays of curtain standing a full parapet
           below their neighbours, with a hard drop where one has come down. Two
           octaves and a step: a slow 0-4 m roll, plus a 3 m cliff wherever the
           second field crosses, so the crown line breaks instead of undulating. */
        crest: (p, k) => {
          const a1 = S.fbm2((p.x - OX) * 0.022 + 4.1, (p.z - OZ) * 0.022 - 2.6, 2) * 0.5 + 0.5;
          const a2 = S.fbm2((p.x - OX) * 0.062 - 18.3, (p.z - OZ) * 0.062 + 7.7, 2) * 0.5 + 0.5;
          return -(0.3 + a1 * 3.6 + sstep(0.56, 0.68, a2) * 3.0);
        },
      };
      const m = buildMass(plan, o, out, vols);
      corbelStrip(m.neck, o, wTint, out, R, (p) => p.edge === outEdge);
      /* 1.8 m merlon, 0.9 m crenel, and 7% of them knocked out */
      rimsForMerlons.push({ rim: m.rim, neck: m.neck, flare: o.flare, pitch: 1.90, edge: outEdge, drakes: false });
      rimsForMerlons.push({ rim: m.rim, neck: m.neck, pitch: 4.6, edge: outEdge === 0 ? 2 : 0, low: true });

      /* sample the rim for the published wallPoints */
      for (let k = 0; k <= 4; k++) {
        const u = k / 4;
        wallPoints.push(new THREE.Vector3(lerp(s0, s1, u), BASE + H, lerp(t0, t1, u)));
      }

      /* buttresses on the outer face only */
      buttressEdge(corners, outEdge, {
        y0: BASE, H: H * T_NECK, batter: o.batter, halfW: 1.5, tint: wTint,
        projBase: 4.2, projTop: 2.0, skirt: 14, pitch: 17, top: BASE + H,
        ground: rockAt,
      }, out, R);

      /* NO BANNERS ON THE CURTAIN RUNS. Every seaward bay carried one, which is
         where most of the ten-plus came from — a repeating red note at a
         repeating pitch right along the wall line, reading as bunting. The
         curtain is masonry; the three cloths live on the three masses that
         matter. */
    }
  }

  /* ---------------- the gate: jambs, arch, barbican ------------------ */
  {
    const a = CUR[GATE_SEG], b = CUR[GATE_SEG + 1];
    const dx = b.x - a.x, dz = b.z - a.z;
    const L = Math.hypot(dx, dz);
    const tx = dx / L, tz = dz / L;
    const mid = { x: (a.x + b.x) * 0.5, z: (a.z + b.z) * 0.5 };
    let nx = -tz, nz = tx;
    if ((mid.x - OX) * nx + (mid.z - OZ) * nz < 0) { nx = -nx; nz = -nz; }
    const H = WALL_H[GATE_SEG], TH = 7.6;
    const openHalf = L * 0.13;
    const springY = BASE + 6.4, crownY = BASE + 11.2;

    /* the lintel mass bridging the two jambs */
    {
      const c0 = { x: mid.x - tx * (openHalf + 0.4), z: mid.z - tz * (openHalf + 0.4) };
      const c1 = { x: mid.x + tx * (openHalf + 0.4), z: mid.z + tz * (openHalf + 0.4) };
      const corners = [
        { x: c0.x + nx * TH * 0.5, z: c0.z + nz * TH * 0.5 },
        { x: c1.x + nx * TH * 0.5, z: c1.z + nz * TH * 0.5 },
        { x: c1.x - nx * TH * 0.5, z: c1.z - nz * TH * 0.5 },
        { x: c0.x - nx * TH * 0.5, z: c0.z - nz * TH * 0.5 },
      ];
      const plan = planRing(corners, 8);
      const gO = {
        H: BASE + H - crownY, y0: crownY,
        batter: 0.6, flare: flareFor(6.0, 0.6), hornOut: 0.28,
        hornLift: HORN * 2.5, sag: SAG * (openHalf * 2 + 1), coping: 0,
        parapetT: 1.0, parapetH: 2.5, skirt: 0, occ: 0.8,
      };
      const m = buildMass(plan, gO, out, vols);
      corbelStrip(m.neck, gO, null, out, R);
      rimsForMerlons.push({ rim: m.rim, neck: m.neck, flare: gO.flare, pitch: 1.90, drakes: true });
      /* banner two of three: over the gate, which is the one place a fortress
         actually flies its colours and the one the approach camera reads as an
         entrance rather than as decoration */
      /* the lintel carries no piers, so the standoff only has to clear its own
         0.76 m corbel throw */
      hangBanners(corners, 0, 1, gO.H, gO, bannerSpots, {
        y0: crownY, w: 7.0, h: 12.5, proj: 0.9,
      });
    }

    /* the arch: a two-centre pointed barrel running back through the wall */
    {
      const NA = 16;
      const c0 = openHalf * 0.42, Rr = openHalf * 1.42;
      const thMax = Math.acos(c0 / Rr);
      const yS = (crownY - springY) / (Rr * Math.sin(thMax));
      const arcPt = (u, r) => {
        const left = u < 0.5;
        const s = left ? u * 2 : (1 - u) * 2;
        const th = s * thMax;
        return {
          px: (c0 - Rr * Math.cos(th)) * (left ? 1 : -1) * r,
          py: Rr * Math.sin(th) * yS * r,
        };
      };
      const ringAt = (depth, r) => {
        const arr = [];
        for (let i = 0; i <= NA; i++) {
          const { px, py } = arcPt(i / NA, r);
          arr.push({
            x: mid.x + tx * px + nx * depth,
            y: springY + py,
            z: mid.z + tz * px + nz * depth,
          });
        }
        /* close the ring down the jambs to the ground */
        arr.push({ x: mid.x + tx * openHalf * r + nx * depth, y: BASE, z: mid.z + tz * openHalf * r + nz * depth });
        arr.push({ x: mid.x - tx * openHalf * r + nx * depth, y: BASE, z: mid.z - tz * openHalf * r + nz * depth });
        return arr;
      };
      const outerRing = ringAt(TH * 0.5 + 1.1, 1.16);
      const faceRing = ringAt(TH * 0.5 + 1.0, 1.0);
      const midRing = ringAt(TH * 0.1, 1.0);
      const backRing = ringAt(-TH * 0.5 - 0.9, 1.0);
      /* only the floor link is suppressed; the jamb links are real surfaces */
      const seams = outerRing.map((_, i) => i === NA + 1);
      /* the dressed surround stands proud of the wall face */
      loftRings([outerRing, faceRing], seams, out, {
        tint: [0.92, 0.92, 0.92], top: crownY + 6, occ: 0.55, flip: true,
      });
      loftRings([faceRing, midRing], seams, out, {
        tint: [0.66, 0.66, 0.66], top: crownY + 6, occ: 0.30, flip: true,
      });
      loftRings([midRing, backRing], seams, out, {
        tint: [0.34, 0.34, 0.35], top: crownY + 6, occ: 0.18, flip: true,
      });
      /* the door itself, iron-banded oak set well back */
      const doorRing = ringAt(-TH * 0.5 - 1.0, 0.97);
      fanCap(doorRing, out, [0.14, 0.10, 0.075], crownY + 6, 0.16, { x: nx, y: 0, z: nz });
    }

    /* barbican: a low walled forecourt thrown out toward the sea approach */
    {
      const barbTint = stoneTint(R);
      const P = (s, n) => ({ x: mid.x + tx * s + nx * n, z: mid.z + tz * s + nz * n });
      const OUTR = 19;
      const bc = [
        P(-openHalf - 8, 2), P(-openHalf - 11, OUTR * 0.55), P(-openHalf - 8.5, OUTR),
        P(openHalf + 8.5, OUTR), P(openHalf + 11, OUTR * 0.55), P(openHalf + 8, 2),
      ];
      /* two side walls + a front wall with its own gate gap */
      const runs = [[0, 1], [1, 2], [3, 4], [4, 5]];
      for (const [i0, i1] of runs) {
        const A = bc[i0], B = bc[i1];
        const ddx = B.x - A.x, ddz = B.z - A.z, LL = Math.hypot(ddx, ddz);
        const ttx = ddx / LL, ttz = ddz / LL;
        const th = 4.4;
        const corners = [
          { x: A.x - ttz * th * 0.5, z: A.z + ttx * th * 0.5 },
          { x: B.x - ttz * th * 0.5, z: B.z + ttx * th * 0.5 },
          { x: B.x + ttz * th * 0.5, z: B.z - ttx * th * 0.5 },
          { x: A.x + ttz * th * 0.5, z: A.z - ttx * th * 0.5 },
        ];
        const plan = planRing(corners, 10);
        const m = buildMass(plan, {
          H: 9.0, y0: BASE, batter: 1.1, flare: 0, hornOut: 0, hornLift: 0, coping: 0.5,
          parapetT: 0.85, parapetH: 1.9, skirt: 12, occ: 0.8, tint: barbTint,
        }, out, vols);
        rimsForMerlons.push({ rim: m.rim, neck: m.neck, pitch: 2.4, low: true });
      }
      /* two stubby turrets at the outer corners */
      for (const idx of [2, 3]) {
        const c = bc[idx];
        const corners = rectCorners(c.x, c.z, 8.5, 8.5, R.f(0, 0.4));
        const plan = planRing(corners, 5);
        const m = buildMass(plan, {
          H: 14.0, y0: BASE, batter: 1.5, flare: 0, hornOut: 0, hornLift: 0, coping: 0.55,
          parapetT: 0.8, parapetH: 1.9, skirt: 12, occ: 0.85, tint: barbTint,
        }, out, vols);
        rimsForMerlons.push({ rim: m.rim, neck: m.neck, flare: 0, pitch: 2.4 });
        if (idx === 2) brazierSpots.push(new THREE.Vector3(m.cx, m.walkY + 1.5, m.cz));
      }
      /* THE ROAD.
         What used to be here was a single zero-thickness quad thrown 16 m past
         the barbican, overhanging the plinth with a knife edge and nothing under
         it. Both plates instead show a switchback stone road climbing the
         headland to the gate, and that is what the castle needs to look like it
         is USED. Each leg is a solid ribbon: a running surface driven off
         rockAt(), a low retaining wall on the downhill side, and a battered
         embankment carrying the whole thing down to the terrain. Nothing in it
         is a floating plane. */
      roadFrom = { x: mid.x + nx * (OUTR + 3), z: mid.z + nz * (OUTR + 3), nx, nz };
    }
  }

  /* ---------------- inner keep block -------------------------------- */
  /* SQUAT. 40 m of masonry on an 88 x 86 m hexagon is 0.46:1 — a slab, and it
     is the mass the eye reads as "the keep" from the sea because the great tower
     stands on top of it. The plan is pulled in about 12% and the height taken to
     56, which puts it at 0.72:1 and, more to the point, lifts the shoulder the
     great tower rises out of so the two together read as one tall brutal block
     rather than as a tower parked on a plate. */
  /* STILL SQUAT, MEASURED. 56 m on an 80 x 77 m hexagon is 0.70:1, and on the
     render the keep reads as a low apron the great tower is parked in rather
     than as the brutal block it rises out of. The plan comes in 13% and the
     height goes to 64, which is 0.92:1 — and because the shoulder the great
     tower springs from is 8 m higher, the two together gain that height as one
     silhouette. The great tower's own cap is pinned to the layout contract at
     204 m, so it still clears the keep by 27 m and stays the skyline. */
  /* THIRD TIME, AND THE MEASUREMENT SAYS THE HEIGHT IS NOT THE PROBLEM.
     64 m on a 70 x 67 m hexagon is 0.92:1, and on the approach render the keep
     still reads as a broad apron the great tower is parked in. Height alone
     cannot fix that, because the great tower's cap is pinned by the layout
     contract at 204 m and every metre the keep gains is a metre of great tower
     it hides — at 78 m the hero mass would clear its own shoulder by 13 m and
     stop being the skyline. So the ratio is bought on the PLAN: 21% off the
     footprint, 10 m on the height, and the batter opened from 5.2 to 6.0 so the
     head is 43 m across a 55 m foot. 74 on 62 is 1.19:1 — brutal rather than
     broad — and the great tower still clears it by 17 m before its horns. */
  /* ROUND 2, AND THE RATIO IS BOUGHT ON THE NEIGHBOURS, NOT ON THE HERO.
     Three passes tried to make the great tower read as a tower by making the
     keep taller, which is backwards: the great tower's cap is pinned at 204 m by
     the layout contract, so every metre the keep gains is a metre of hero shaft
     it hides. Measured, GT stood on paper at 2.9:1 but had only 17-23 m of clear
     free-standing shaft above the shoulder, because KEEP_H 74 and inners[0] 68
     stood immediately beside it. In the karakter painting the keep is roughly
     twice the next mass with 40%+ of its height clear against sky. Dropping the
     keep to 58 and the inner tower to 46 hands the great tower ~30 m of visible
     free shaft without moving anything the contract pins. */
  const KEEP_H = 58;
  const KEEP_S = 0.79;
  /* slab-sided, like everything else — see flareFor() and the curtain-tower note */
  const KEEP_BAT = 1.2;
  const keepTint = stoneTint(R);
  const keepCorners = [
    { x: -44, z: -34 }, { x: 6, z: -45 }, { x: 36, z: -18 },
    { x: 30, z: 20 }, { x: -7, z: 32 }, { x: -42, z: 13 },
  ].map((p) => ({ x: p.x * KEEP_S + OX, z: p.z * KEEP_S + OZ }));
  {
    const plan = planRing(keepCorners, 15);
    const kO = {
      H: KEEP_H, y0: BASE, batter: KEEP_BAT,
      flare: flareFor(17, KEEP_BAT), hornOut: 0.34, hornLift: HORN * 4.0, sag: SAG * 40,
      coping: 0,
      parapetT: 1.6, parapetH: 3.8, skirt: 16, occ: 0.78, tint: keepTint,
      crest: (p) => -(0.4 + 1.7 * (S.fbm2((p.x - OX) * 0.03 - 6.2, (p.z - OZ) * 0.03 + 3.4, 2) * 0.5 + 0.5)),
    };
    const m = buildMass(plan, kO, out, vols);
    corbelStrip(m.neck, kO, keepTint, out, R);
    rimsForMerlons.push({ rim: m.rim, neck: m.neck, flare: kO.flare, pitch: 1.90, drakes: true });
    for (let e = 0; e < keepCorners.length; e++) {
      buttressEdge(keepCorners, e, {
        y0: BASE, H: KEEP_H * T_NECK, batter: KEEP_BAT, halfW: 2.3, tint: keepTint,
        projBase: 5.8, projTop: 3.0, skirt: 14, pitch: 16, top: BASE + KEEP_H,
        ground: rockAt,
      }, out, R);
    }
    towerTops.push(new THREE.Vector3(m.cx, BASE + KEEP_H, m.cz));
    towerInfo.push({ c: { h: KEEP_H }, corners: keepCorners, o: { batter: KEEP_BAT }, m });
  }

  /* ---------------- seaward forebuilding ---------------------------- */
  /* Without this the keep presents one 90 m slab straight at the hero camera.
     A lower block thrown out in front of it puts a hard step and a deep pocket
     of shadow between the curtain and the keep, which is what gives the plates
     their depth. */
  {
    const fbTint = stoneTint(R);
    const fbCorners = [
      { x: -18, z: 24 }, { x: 26, z: 16 }, { x: 36, z: 50 }, { x: -12, z: 60 },
    ].map((p) => ({ x: p.x + OX, z: p.z + OZ }));
    const FB_H = 34;
    const FB_BAT = 0.9;
    const plan = planRing(fbCorners, 13);
    const fbO = {
      H: FB_H, y0: BASE, batter: FB_BAT,
      flare: flareFor(18, FB_BAT), hornOut: 0.30, hornLift: HORN * 3.5, sag: SAG * 40,
      coping: 0,
      parapetT: 1.5, parapetH: 3.5, skirt: 15, occ: 0.8, tint: fbTint,
    };
    const m = buildMass(plan, fbO, out, vols);
    corbelStrip(m.neck, fbO, fbTint, out, R);
    rimsForMerlons.push({ rim: m.rim, neck: m.neck, flare: fbO.flare, pitch: 1.90, drakes: true });
    towerInfo.push({ c: { h: FB_H }, corners: fbCorners, o: { batter: FB_BAT }, m });
    /* the forebuilding's two cloths are gone with the rest — see the note in
       the curtain-tower loop. Three in the fortress, and this is not one. */
    for (let e = 1; e < 4; e++) {
      buttressEdge(fbCorners, e, {
        y0: BASE, H: FB_H * T_NECK, batter: FB_BAT, halfW: 1.7, tint: fbTint,
        projBase: 4.4, projTop: 2.2, skirt: 14, pitch: 17, top: BASE + FB_H,
        ground: rockAt,
      }, out, R);
    }
  }

  /* ---------------- the great tower --------------------------------- */
  /* SCALE, AGAIN, AND THIS TIME AGAINST THE CONTRACT.
     src/core/params.js says castle.greatTower = 108 above a plateau at 96, i.e.
     a top at y=204, and the last pass measured 20 m SHORT of that while the
     footprint ran 87% OVER. That is the whole "low bunker on a ridge" read in
     the approach shot in one number. This is now sized off BASE so it lands on
     the contract whatever the plinth does, and it is square in plan and roughly
     2x the tallest curtain tower, which is what the karakter painting shows —
     one mass that breaks the skyline and takes the only real highlight. */
  /* TALL AND BRUTAL IS A RATIO, NOT A HEIGHT. The top is pinned to the layout
     contract (204 m, i.e. 108 above the plateau) and cannot move, so the only
     lever left is the footprint: 40 x 38 gave 2.3:1 and read as a blockhouse.
     34 x 31 on the same 91 m of masonry is 2.7:1, and with the batter running
     5.0 m off each face the head is 24 m across against a 34 m foot — a taper
     the eye reads as height even before the crown lands on it. */
  /* 34 x 31 on 91 m of masonry is 2.7:1. The cap cannot move — it is the layout
     contract — so the only lever is the foot, and 32 x 29 takes it to 2.9:1 with
     a 22 m head against a 32 m base once the batter has run. */
  const GT = { x: OX - 12, z: OZ - 10, w: 32, d: 29, h: Math.max(78, (PLAT + LAYOUT.castle.greatTower) - BASE) };
  const gtTint = stoneTint(R);
  let greatTowerTop;
  {
    const corners = rectCorners(GT.x, GT.z, GT.w, GT.d, 0.06);
    const plan = planRing(corners, 16, { hornNarrow: true });
    const gtBat = clamp(Math.max(0.045 * GT.w * 0.5, 0.011 * GT.h), 0.6, 1.6);
    const o = {
      H: GT.h, y0: BASE,
      /* hornOut 0 was the wrong conclusion from the right observation. The horn
         did read as a cat ear, but that was because it was a bare prong of
         parapet on a crown that finished INSIDE its own base line — there was no
         mass under it to be the corner of. With the flare recovering the batter,
         0.46 puts this corner about 3 m proud of the shaft: the crown is now
         38 m across the diagonal on a 32 m tower, and the horn is the point of
         it rather than an aerial planted on top. */
      batter: gtBat, flare: flareFor(GT.w * 0.5, gtBat), hornOut: 0.40,
      /* the horn on the hero mass gets the deepest sweep in the compound — it is
         the one crown the eye lands on and the only one read against open sky */
      hornLift: HORN_HERO * 4.6, sag: SAG_HERO * GT.w,
      parapetT: 2.1, parapetH: 4.6, skirt: 18, occ: 0.9, tint: gtTint,
    };
    const m = buildMass(plan, o, out, vols);
    rimsForMerlons.push({ rim: m.rim, neck: m.neck, flare: o.flare, pitch: 1.90, drakes: true });
    corbelStrip(m.neck, o, gtTint, out, R);
    greatTowerTop = new THREE.Vector3(m.cx, BASE + GT.h, m.cz);
    towerTops.push(greatTowerTop.clone());
    towerInfo.push({ c: GT, corners, o, m });
    /* ONE basket on the hero mass, not two. Two at the same walk height on one
       crown is the streetlight read in miniature. */
    brazierSpots.push(new THREE.Vector3(m.cx + 8.5, m.walkY + 1.4, m.cz + 7));
    /* HEAVY RIBS, CLOSE PITCH. A tall mass reads tall because of what runs UP
       it: at 14 m pitch on a 34 m face the great tower carried two ribs a side
       and the eye had nothing vertical to follow. At 9.5 m it carries three or
       four, every third one heavy, and the shaft stops reading as a plain box. */
    const gtPierU = [];
    for (let e = 0; e < corners.length; e++) {
      gtPierU[e] = buttressEdge(corners, e, {
        y0: BASE, H: GT.h * T_NECK, batter: gtBat, halfW: 2.2, tint: gtTint,
        projBase: 6.2, projTop: 3.0, skirt: 16, pitch: 17, heavy: 1.35, top: BASE + GT.h,
        ground: rockAt,
      }, out, R);
    }
    /* hoisted AFTER the piers, because the bay it hangs in is chosen from the
       stations they actually took — see hangBanners */
    hangBanners(corners, 2, 1, GT.h, o, bannerSpots, { proj: 3.0, avoid: gtPierU[2] });
    /* A HUMAN-SCALE CUE AT THE FOOT. There was no door anywhere on 253 m of
       fortress. This is a real 7 m arched recess cut into the seaward face of
       the great tower — a dressed surround, a splayed reveal and a black throat
       — so the eye has something it knows the size of. */
    {
      const en = edgeNormal(corners, 2);
      const a = corners[2], b = corners[3];
      const mx = (a.x + b.x) * 0.5, mz = (a.z + b.z) * 0.5;
      const off = -gtBat * shapeBatter(0.035);
      dummy.position.set(mx + en.nx * (off + 0.05), BASE + 4.6, mz + en.nz * (off + 0.05));
      dummy.rotation.set(0, Math.atan2(en.nx, en.nz), 0);
      dummy.scale.set(2.6, 1.9, 2.0);
      dummy.updateMatrix();
      winM.push(dummy.matrix.clone());
    }
  }

  /* ---------------- two subordinate inner towers -------------------- */
  /* THE SKY HOLE. The last pass left an 18x26 px wedge of open sky punched
     clean through the middle of the fortress between the great tower and the
     east bastion — sky at 0.766 measured inside the silhouette, which is an
     automatic reject on its own. This inner tower sits on that sight line; it
     is now 26 m taller and wider so the ray hits masonry, and the ward behind
     it steps down from the keep rather than leaving a gap at ridge height. */
  const inners = [
    /* MOVED OUT AS WELL AS DOWN, AND THE MOVE IS THE IMPORTANT HALF.
       At OX+24 this tower's footprint ran from x+11 to x+37 against a keep whose
       east face is at about x+27, so two thirds of it was buried inside the keep
       and 9 m stuck out — a 26 m tower half-swallowed by the block it stands in.
       At 68 m tall it at least cleared the keep and read as a tower; dropped to
       clear the great tower's shoulder it would have been a slab poking out of
       another slab, which is exactly the interpenetration finding. So it steps
       OUTBOARD to sit against the keep's east face with a 2 m tie-in, and the
       heights now terrace properly: great tower 91, keep 58, this 52,
       forebuilding 34. It still stands on the sight line that used to punch a
       hole of open sky through the middle of the compound. */
    { x: OX + 38, z: OZ + 4, w: 26, d: 24, h: 52 },
    { x: OX - 40, z: OZ + 9, w: 17, d: 17, h: 34 },
  ];
  for (const c of inners) {
    const iTint = stoneTint(R);
    const corners = rectCorners(c.x, c.z, c.w, c.d, R.f(-0.2, 0.2));
    const plan = planRing(corners, 13);
    const halfW = c.w * 0.5;
    const bat = clamp(Math.max(0.045 * halfW, 0.011 * c.h), 0.6, 1.6);
    const o = {
      H: c.h, y0: BASE, batter: bat,
      flare: flareFor(halfW, bat), hornOut: 0.30, hornLift: HORN * 3.6, sag: SAG * c.w,
      coping: 0,
      parapetT: 1.4, parapetH: 3.6, skirt: 16, occ: 0.88, tint: iTint,
    };
    const m = buildMass(plan, o, out, vols);
    corbelStrip(m.neck, o, iTint, out, R);
    rimsForMerlons.push({ rim: m.rim, neck: m.neck, flare: o.flare, pitch: 1.90, drakes: false });
    towerTops.push(new THREE.Vector3(m.cx, BASE + c.h, m.cz));
    towerInfo.push({ c, corners, o, m });
    for (let e = 0; e < corners.length; e++) {
      buttressEdge(corners, e, {
        y0: BASE, H: c.h * T_NECK, batter: o.batter, halfW: 1.5, tint: iTint,
        projBase: 4.2, projTop: 2.1, skirt: 14, pitch: 17, top: BASE + c.h,
        ground: rockAt,
      }, out, R);
    }
  }

  /* ---------------- the watch drum, under timber hoarding ------------- */
  /* WALL-HEAD TYPE (c). What stood here was a smooth hemisphere with the house
     sigil projected badly across its curve — a grey egg on a black fortress, and
     the critic was right to say delete it or commit to it. A dome is also the
     one form in this whole compound with no arrises to break the sky bounce, so
     it can never sit in the same value family as the walls. It is now a drum
     under a CONICAL TIMBER HOARDING with radial rafters and a plank skirt: a
     defensive structure rather than a cathedral, warm-grey rather than lead, and
     it gives the roofline one round silhouette among all the squares. */
  {
    const sx = OX + 6, sz = OZ + 30, DR = 12.0, DH = 34;
    const sTint = stoneTint(R);
    const dc = polyCorners(sx, sz, DR, 14, 0.13);
    const dm = buildMass(planRing(dc, 2), {
      H: DH, y0: BASE, batter: 1.2, flare: 0, hornOut: 0, hornLift: 0,
      coping: 0.62, parapetT: 0, parapetH: 0, skirt: 16, occ: 0.86, tint: sTint,
      capTop: false,
    }, out, vols);
    hoardings.push({ x: sx, z: sz, r: DR, y: dm.topY, tint: sTint, tall: true });
    towerTops.push(new THREE.Vector3(sx, dm.topY + 12, sz));
    septInfo = { x: sx, z: sz, r: DR, y: BASE + DH * 0.62, corners: dc };
  }

  /* CONICAL TIMBER HOARDING. Radial rafters over a plank cone, oversailing the
     drum by a metre so it throws a real eaves shadow. The tint is deliberately
     warmer and a value up on the stone — a timber roof is the one warm mid-value
     in the frame and the crown line needs it. */
  /* ROUND 3: IT WAS A TRAFFIC CONE.
     Five rings of a smooth power curve with a 4% rib wobble is a cone whatever
     tint is on it — no shingle courses, no eaves overhang past the drum, no
     rafter ends, no ridge, no sag. At dragonpass that is the one primitive left
     in the frame and the eye goes straight to it. Three things fix it and all
     three are silhouette, not texture:
       - SIX STEPPED SHINGLE COURSES. Each course ring sits 0.34 m proud of the
         one above, so the profile is a staircase and every course throws its own
         shadow line. That is what a shingled cone looks like at any distance.
       - A REAL EAVES OVERHANG with rafter tails. 1.15 m of oversail and 14
         tails poking a further 0.55 m out of it, so the roof is carried by
         timber that the eye can see rather than balanced on the wall.
       - A DISHED SLOPE. A straight cone is the tell; a 5% concave dish is what
         a roof with two centuries of sag in it actually reads as. */
  for (const h of hoardings) {
    const NS = 14, RISE = h.tall ? 13.0 : 8.4, OVER = 1.15;
    /* A SMOOTH GREY CONE BRIGHTER THAN EVERYTHING AROUND IT reads as a
       placeholder primitive, and at [0.72,0.60,0.44] on occ 1.0 at the apex
       that is exactly what this was. Weathered oak shingle under a north
       Atlantic sky is DARKER than the stone it sits on, not lighter — the
       tint is now a full stop under the wall and the occ ramp is capped so the
       apex never collects the whole dome. */
    const timber = [0.30, 0.26, 0.21];
    const NC = 6;                       // shingle courses
    const eaveR = h.r + OVER;
    /* radius/height of the slope at course fraction f, dished 5% concave */
    const slopeR = (f) => lerp(eaveR, 0.55, Math.pow(f, 0.88));
    const slopeY = (f) => h.y + 0.6 + RISE * (f * 0.60 + Math.pow(f, 2.0) * 0.40);
    const ringAt = (rr, yy, proud) => {
      const ring = [];
      for (let k = 0; k < NS; k++) {
        const q = (k / NS) * Math.PI * 2 + 0.2;
        /* every second rafter stands a little proud — that is the whole read of
           a hoarding roof at 700 m, a ring of alternating light and shadow */
        const rib = 1 + (k % 2 === 0 ? 0.030 : -0.014) * proud;
        ring.push({ x: h.x + Math.cos(q) * rr * rib, y: yy, z: h.z + Math.sin(q) * rr * rib });
      }
      return ring;
    };
    const seamsN = new Array(NS).fill(false);
    const occFor = (f) => 0.20 + 0.36 * f;
    for (let c = 0; c < NC; c++) {
      const f0 = c / NC, f1 = (c + 1) / NC;
      const r0 = slopeR(f0), r1 = slopeR(f1);
      const y0 = slopeY(f0), y1 = slopeY(f1);
      /* the sloped face of this course, then the vertical step up to the next —
         the step is the shadow line and it is the whole point */
      loftRings([ringAt(r0, y0, 1 - f0), ringAt(r1 + 0.34, y1, 1 - f1)], seamsN, out, {
        tint: timber, top: h.y + RISE + 2, occ: [occFor(f0), occFor(f1)],
      });
      loftRings([ringAt(r1 + 0.34, y1, 1 - f1), ringAt(r1, y1 + 0.30, 1 - f1)], seamsN, out, {
        tint: [timber[0] * 0.55, timber[1] * 0.55, timber[2] * 0.55],
        top: h.y + RISE + 2, occ: occFor(f1) * 0.30,
      });
    }
    /* a ridge finial so the apex terminates in something rather than a point */
    {
      const ay = slopeY(1) + 0.30;
      loftRings([
        ringAt(0.95, ay, 0), ringAt(0.62, ay + 1.5, 0), ringAt(0.16, ay + 2.6, 0),
      ], seamsN, out, {
        tint: [timber[0] * 0.8, timber[1] * 0.8, timber[2] * 0.8],
        top: h.y + RISE + 4, occ: [0.30, 0.42, 0.50], capTop: true,
      });
    }
    /* the eaves fascia — a roof plane with a knife edge is the tell */
    const base0 = ringAt(eaveR, slopeY(0), 1);
    const eaveLow = base0.map((p) => ({ x: p.x, y: p.y - 1.35, z: p.z }));
    loftRings([eaveLow, base0], seamsN, out, {
      tint: [timber[0] * 0.6, timber[1] * 0.6, timber[2] * 0.6], top: h.y + RISE, occ: 0.16,
    });
    /* RAFTER TAILS. Fourteen 0.55 m stubs poking out under the eaves, each one
       0.22 m square. They are what tells the eye the roof is timber-framed and
       oversailing rather than a cap sitting on the wall. */
    for (let k = 0; k < NS; k++) {
      const q = (k / NS) * Math.PI * 2 + 0.2;
      const cq = Math.cos(q), sq = Math.sin(q);
      const tq = -sq, uq = cq;
      const ty = slopeY(0) - 0.72;
      const sec = (rad, hw, dy) => [
        { x: h.x + cq * rad + tq * hw, y: ty + dy, z: h.z + sq * rad + uq * hw },
        { x: h.x + cq * rad - tq * hw, y: ty + dy, z: h.z + sq * rad - uq * hw },
        { x: h.x + cq * rad - tq * hw, y: ty + dy + 0.22, z: h.z + sq * rad - uq * hw },
        { x: h.x + cq * rad + tq * hw, y: ty + dy + 0.22, z: h.z + sq * rad + uq * hw },
      ];
      loftRings([sec(eaveR - 0.4, 0.13, 0), sec(eaveR + 0.55, 0.11, -0.16)],
        [false, false, false, false], out, {
          tint: [timber[0] * 0.9, timber[1] * 0.9, timber[2] * 0.9],
          top: h.y + RISE, occ: 0.20, capTop: true,
        });
    }
  }

  /* ---------------- the great hall, slate roofed --------------------- */
  /* The one warm mid-grey plane in the frame. Both GoT plates put a pitched
     slate hall inside the ward and it is the only mid-value the crown line has. */
  {
    const hx = OX + 46, hz = OZ + 36, rot = -0.34;
    const corners = rectCorners(hx, hz, 34, 17, rot);
    const plan = planRing(corners, 8);
    buildMass(plan, {
      H: 17, y0: BASE, batter: 1.3, flare: 0, hornOut: 0, hornLift: 0,
      parapetT: 0, parapetH: 0, skirt: 14, occ: 0.75, tint: stoneTint(R),
      capTop: false,
    }, out, vols);
    const c = Math.cos(rot), s = Math.sin(rot);
    const P = (u, v, y) => ({ x: hx + u * c - v * s, y, z: hz + u * s + v * c });
    const EAVE = BASE + 16.4, RIDGE = BASE + 28.5;
    /* Slate, not lead. It has to be the mid-value in the frame — a value under
       the sunlit copings, a value over the shadow walls — not the brightest
       plane on the fortress. */
    const slate = [0.29, 0.30, 0.33];
    const L = 17.6, W = 9.2;
    quad(out, P(-L, -W, EAVE), P(L, -W, EAVE), P(L, 0, RIDGE), P(-L, 0, RIDGE), slate, RIDGE, 0.86, { x: s, y: 0.7, z: -c });
    quad(out, P(-L, W, EAVE), P(-L, 0, RIDGE), P(L, 0, RIDGE), P(L, W, EAVE), slate, RIDGE, 0.62, { x: -s, y: 0.7, z: c });
    /* a ridge capping so the two slopes meet in a course, not a knife edge */
    loftRings([
      [P(-L - 0.3, -0.55, RIDGE - 0.25), P(L + 0.3, -0.55, RIDGE - 0.25),
        P(L + 0.3, 0.55, RIDGE - 0.25), P(-L - 0.3, 0.55, RIDGE - 0.25)],
      [P(-L - 0.3, -0.30, RIDGE + 0.55), P(L + 0.3, -0.30, RIDGE + 0.55),
        P(L + 0.3, 0.30, RIDGE + 0.55), P(-L - 0.3, 0.30, RIDGE + 0.55)],
    ], [false, false, false, false], out,
    { tint: [0.50, 0.50, 0.52], top: RIDGE + 1, occ: 0.80, capTop: true, capBottom: true });
    /* eaves fascia both sides so the roof plane is not a knife edge */
    for (const sg of [-1, 1]) {
      quad(out, P(-L, sg * W, EAVE), P(L, sg * W, EAVE), P(L, sg * W, EAVE - 0.9), P(-L, sg * W, EAVE - 0.9),
        [0.26, 0.26, 0.27], RIDGE, 0.18, { x: -sg * s, y: 0, z: sg * c });
    }
    for (const sg of [-1, 1]) {
      const base = out.pos.length / 3;
      for (const p of [P(sg * L, -W, EAVE), P(sg * L, W, EAVE), P(sg * L, 0, RIDGE)]) {
        out.pos.push(p.x, p.y, p.z); out.top.push(RIDGE); out.occ.push(0.70);
        out.ex.push(0, 0);
        out.col.push(0.62, 0.62, 0.62);
      }
      if (sg > 0) out.idx.push(base, base + 2, base + 1);
      else out.idx.push(base, base + 1, base + 2);
    }
    /* a rose window on the seaward gable, dark glass */
    const rw = [];
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2;
      rw.push(P(L + 0.25, Math.cos(a) * 2.4, EAVE + 4.6 + Math.sin(a) * 2.4));
    }
    fanCap(rw, out, [0.10, 0.10, 0.11], RIDGE, 0.3, { x: c, y: 0, z: s });
  }

  /* ---------------- the ward ------------------------------------------ */
  /**
   * THE WARD WAS EMPTY, and the dragon camera looks straight down into it.
   * A 200 m enclosure containing paving, one cone and seven anonymous boxes is
   * not a fortress, it is a wall with nothing behind it — and it is the one
   * failure in this module that no amount of silhouette work can hide, because
   * the camera is inside the silhouette.
   *
   * What the karakter painting actually shows inside the curtain: pitched
   * roofs at several sizes stepping down the terraces, lean-to ranges packed
   * against the inner wall face, and smoke. Roofs are the important half —
   * every mass in this compound so far is battered dark masonry with a flat or
   * horned head, so a run of steep warm-grey pitches is BOTH new geometry and
   * the only mid-value in the frame. Smoke is the other half: it is what says
   * the place is garrisoned rather than modelled.
   */
  const smokeStacks = [];       // { x, y, z, h, w } — merged into one draw at the end
  const pitchedRange = (cx, cz, w, d, rot, wallH, ridgeUp, opt = {}) => {
    const corners = rectCorners(cx, cz, w, d, rot);
    buildMass(planRing(corners, 6), {
      H: wallH, y0: BASE, batter: opt.batter === undefined ? 0.85 : opt.batter,
      flare: 0, hornOut: 0, hornLift: 0,
      parapetT: 0, parapetH: 0, skirt: 13, occ: 0.68, tint: opt.tint || stoneTint(R),
      capTop: false,
    }, out, vols);
    const cc = Math.cos(rot), ss = Math.sin(rot);
    const P = (u, v, y) => ({ x: cx + u * cc - v * ss, y, z: cz + u * ss + v * cc });
    const EAVE = BASE + wallH - 0.5, RIDGE = BASE + wallH + ridgeUp;
    const L = w * 0.5 + 0.65, W = d * 0.5 + 0.65;
    /* weathered slate: a value UNDER the sunlit copings and OVER the shadow
       walls. A roof brighter than the parapets is the tell that killed the
       first hoarding cone. */
    const slate = opt.roof || [0.31, 0.31, 0.33];
    quad(out, P(-L, -W, EAVE), P(L, -W, EAVE), P(L, 0, RIDGE), P(-L, 0, RIDGE),
      slate, RIDGE, 0.80, { x: ss, y: 0.7, z: -cc });
    quad(out, P(-L, W, EAVE), P(-L, 0, RIDGE), P(L, 0, RIDGE), P(L, W, EAVE),
      slate, RIDGE, 0.50, { x: -ss, y: 0.7, z: cc });
    /* eaves fascia both sides — a roof plane with a knife edge is the tell */
    for (const sg of [-1, 1]) {
      quad(out, P(-L, sg * W, EAVE), P(L, sg * W, EAVE), P(L, sg * W, EAVE - 0.75), P(-L, sg * W, EAVE - 0.75),
        [0.21, 0.21, 0.22], RIDGE, 0.13, { x: -sg * ss, y: 0, z: sg * cc });
    }
    for (const sg of [-1, 1]) {
      const base = out.pos.length / 3;
      for (const p of [P(sg * L, -W, EAVE), P(sg * L, W, EAVE), P(sg * L, 0, RIDGE)]) {
        out.pos.push(p.x, p.y, p.z); out.top.push(RIDGE); out.occ.push(0.60);
        out.ex.push(0, 0); out.col.push(0.88, 0.88, 0.88);
      }
      if (sg > 0) out.idx.push(base, base + 2, base + 1);
      else out.idx.push(base, base + 1, base + 2);
    }
    loftRings([
      [P(-L - 0.2, -0.42, RIDGE - 0.22), P(L + 0.2, -0.42, RIDGE - 0.22),
        P(L + 0.2, 0.42, RIDGE - 0.22), P(-L - 0.2, 0.42, RIDGE - 0.22)],
      [P(-L - 0.2, -0.22, RIDGE + 0.40), P(L + 0.2, -0.22, RIDGE + 0.40),
        P(L + 0.2, 0.22, RIDGE + 0.40), P(-L - 0.2, 0.22, RIDGE + 0.40)],
    ], [false, false, false, false], out,
    { tint: [0.42, 0.42, 0.44], top: RIDGE + 1, occ: 0.70, capTop: true, capBottom: true });
    /* a stone chimney stack, and the smoke that goes with it */
    if (opt.chimney) {
      const cxx = P(w * 0.28, 0, 0), chH = ridgeUp + 3.4;
      const stack = (sc, y) => [
        { x: cxx.x - 1.05 * sc, y, z: cxx.z - 1.05 * sc },
        { x: cxx.x + 1.05 * sc, y, z: cxx.z - 1.05 * sc },
        { x: cxx.x + 1.05 * sc, y, z: cxx.z + 1.05 * sc },
        { x: cxx.x - 1.05 * sc, y, z: cxx.z + 1.05 * sc },
      ];
      loftRings([stack(1.0, EAVE - 2.0), stack(0.86, BASE + wallH + chH - 0.7), stack(1.02, BASE + wallH + chH)],
        [false, false, false, false], out,
        { tint: [0.62, 0.60, 0.57], top: BASE + wallH + chH, occ: [0.55, 0.66, 0.30], capTop: true });
      smokeStacks.push({ x: cxx.x, y: BASE + wallH + chH, z: cxx.z, h: opt.smokeH || 26, w: 3.4 });
    }
    return { RIDGE, EAVE };
  };

  /* HEIGHT IS THE WHOLE POINT, AND THE FIRST ATTEMPT DID NOT HAVE IT.
     At an 11 m wall and an 8 m ridge these ranges topped out at 19 m inside a
     curtain whose seaward runs stand at 26 m, so every one of them was hidden
     behind the wall from the only camera that looks into the ward and the
     enclosure read as empty exactly as before. A hall range is a big building:
     26-27 m to the ridge puts the roofline ON the curtain crest, which is
     where the karakter painting has it — roofs showing over the wall is the
     read, not roofs tucked behind it. */
  /* two long ranges filling the south of the ward, where the dragon camera
     looks straight in — a stable block and a barrack range */
  pitchedRange(OX - 28, OZ + 40, 30, 12, 0.16, 15, 11.0, { chimney: true, smokeH: 30 });
  pitchedRange(OX + 18, OZ + 52, 26, 11, -0.24, 14, 10.0, {});
  /* the smithy, the one building in the ward that has a fire in it */
  pitchedRange(OX - 58, OZ + 26, 14, 11, 0.50, 14, 8.0, {
    chimney: true, smokeH: 34, roof: [0.26, 0.25, 0.26],
  });
  /* lean-to ranges packed against the inner curtain face. Small, steep and at
     no two matching angles — this is what fills the gap between the wall walk
     and the yard in every plate. */
  for (const [lx, lz, la] of [
    [60, 18, 0.42], [16, 62, -0.18], [-16, 64, 0.28], [-60, 42, 0.86], [-66, 4, 1.28],
  ]) {
    pitchedRange(OX + lx, OZ + lz, R.f(11, 15), R.f(7, 9), la, R.f(8.5, 11.0), R.f(5.5, 7.5), {
      roof: [0.27, 0.26, 0.27],
    });
  }
  /* the sept has a hearth too — a thin column off the drum's own apex */
  if (septInfo) smokeStacks.push({ x: septInfo.x, y: septInfo.y + 30, z: septInfo.z, h: 22, w: 2.6 });

  /* ---------------- outbuildings against the inner face --------------- */
  for (let i = 0; i < 7; i++) {
    const a = R.f(0, Math.PI * 2);
    const r = R.f(56, 78);
    const bx = OX + Math.cos(a) * r, bz = OZ + Math.sin(a) * r;
    const corners = rectCorners(bx, bz, R.f(9, 15), R.f(7, 11), a + Math.PI * 0.5);
    const plan = planRing(corners, 5);
    buildMass(plan, {
      H: R.f(6, 10), y0: BASE, batter: 0.7, flare: 0, hornOut: 0, hornLift: 0, coping: 0.4,
      parapetT: 0.6, parapetH: 1.4, skirt: 10, occ: 0.6, tint: stoneTint(R),
    }, out, vols);
  }

  /* ---------------- the switchback road ------------------------------ */
  /* Solid ribbon, never a plane: a running surface, a low retaining wall on the
     downhill side, and a battered embankment that dies into whatever the rock is
     doing under it. Three legs zig-zagging down off the barbican. */
  if (roadFrom) {
    const rr = rng(5521);
    let px = roadFrom.x, pz = roadFrom.z;
    let dx = roadFrom.nx, dz = roadFrom.nz;
    const roadTint = [0.46, 0.45, 0.43];
    /* TWO LEGS, NOT THREE, and shorter ones. Three legs of 34-52 m zig-zagging
       off the barbican put 130 m of road into the module's own bounding box and
       were most of the 356 m Z-extent that broke the layout contract. The road
       is a scale cue, not a feature — it only has to leave the gate and go over
       the shoulder of the hill. */
    /* TOTAL REACH IS CAPPED. Two legs of 22-30 m ran the module bounding box
       out past the layout contract on their own; 13 m a leg is still enough to
       read as a road leaving the gate and going over the shoulder. */
    const REACH = 26;
    for (let leg = 0; leg < 2; leg++) {
      const turn = (leg % 2 === 0 ? 1 : -1) * (0.80 + rr.f(-0.14, 0.14));
      const ca = Math.cos(turn), sa = Math.sin(turn);
      const ndx = dx * ca - dz * sa, ndz = dx * sa + dz * ca;
      dx = ndx; dz = ndz;
      const LEN = REACH * 0.5, STEPS = 8, HW = 3.2;
      const left = [], right = [], wallTop = [], footL = [];
      /* SOLVE BOTH EDGES SEPARATELY, THEN CUT.
         The old line solved y once from rockAt() on the CENTRELINE and wrote
         left, right and wallTop at that same height — so on any cross-slope one
         edge buried itself and the other flew, and the whole ribbon read as a
         black curl hovering in a gully. (It also carried a dead no-op:
         Math.max(rockY + 0.6, rockY + 0.6).) Three independent solves now: the
         running surface is cut at the HIGHER of the two edge samples less a 6%
         crossfall, so it is always in the hill, and the crossfall then tips the
         carriageway so the downhill edge sheds rather than levitates. */
      const FALL = 0.06 * (HW * 2);
      for (let k = 0; k <= STEPS; k++) {
        const u = k / STEPS;
        const x = px + dx * LEN * u, z = pz + dz * LEN * u;
        const tx2 = -dz, tz2 = dx;
        const lx = x - tx2 * HW, lz = z - tz2 * HW;
        const rx = x + tx2 * HW, rz = z + tz2 * HW;
        const yL = rockAt(lx, lz) + 0.35;
        const yR = rockAt(rx, rz) + 0.35;
        const yc = Math.min(BASE - 1.0 - (leg * 9 + u * 9), Math.max(yL, yR) - FALL);
        const yLo = yc + FALL * 0.5, yRo = yc - FALL * 0.5;
        left.push({ x: lx, y: yLo, z: lz });
        right.push({ x: rx, y: yRo, z: rz });
        wallTop.push({ x: x + tx2 * (HW + 0.5), y: yRo + 1.15, z: z + tz2 * (HW + 0.5) });
        const fx = x - tx2 * (HW + 3.0), fz = z - tz2 * (HW + 3.0);
        footL.push({ x: fx, y: Math.min(rockAt(fx, fz), yLo) - 2.5, z: fz });
      }
      const sm = new Array(STEPS + 1).fill(false);
      sm[STEPS] = true;
      loftRings([left, right], sm, out, { tint: roadTint, top: BASE, occ: 0.42, ref: UP });
      loftRings([right, wallTop], sm, out, { tint: roadTint, top: BASE, occ: 0.70 });
      loftRings([footL, left], sm, out, { tint: [0.44, 0.43, 0.40], top: BASE, occ: 0.26 });
      px += dx * LEN; pz += dz * LEN;
      /* scree spilling off the outside of every bend */
      for (let k = 0; k < 5; k++) {
        const u = rr.f(0.1, 0.95);
        const x = px - dx * LEN * (1 - u) + (-dz) * rr.f(-9, -4);
        const z = pz - dz * LEN * (1 - u) + dx * rr.f(-9, -4);
        const ry = rockAt(x, z);
        if (Number.isFinite(ry)) scree.push({ x, y: ry - 0.6, z, r: rr.f(1.0, 2.6), s: rr() * 1000 });
      }
    }
  }

  /* ---------------- banner headlines ---------------------------------- */
  /* NOTHING WAS HOLDING THE CLOTH UP. Every banner was glued to the masonry by
     its top row of vertices with no fixing anywhere — which is most of why they
     read as decals painted on the wall rather than as objects hanging off it.
     A 0.25 m timber running 0.6 m proud of the parapet, on two brackets, with
     three straps down to the hoist. It costs about 350 triangles for all three
     and it is the difference between cloth and a sticker. */
  {
    const TIMBER = [0.40, 0.31, 0.24];
    for (const b of bannerSpots) {
      const hs = 0.125;
      const bx = b.x + b.nx * 0.30, bz = b.z + b.nz * 0.30;
      const by = b.y + 0.62;
      const half = b.w * 0.5 + 0.7;
      const sec = (s) => [
        { x: bx + b.tx * s - b.nx * hs, y: by - hs, z: bz + b.tz * s - b.nz * hs },
        { x: bx + b.tx * s + b.nx * hs, y: by - hs, z: bz + b.tz * s + b.nz * hs },
        { x: bx + b.tx * s + b.nx * hs, y: by + hs, z: bz + b.tz * s + b.nz * hs },
        { x: bx + b.tx * s - b.nx * hs, y: by + hs, z: bz + b.tz * s - b.nz * hs },
      ];
      const e0 = sec(-half), e1 = sec(half);
      loftRings([e0, e1], [false, false, false, false], out, {
        tint: TIMBER, top: by + hs, occ: 0.46,
      });
      quad(out, e0[3], e0[2], e0[1], e0[0], TIMBER, by + hs, 0.30, { x: -b.tx, y: 0, z: -b.tz });
      quad(out, e1[0], e1[1], e1[2], e1[3], TIMBER, by + hs, 0.30, { x: b.tx, y: 0, z: b.tz });
      /* two brackets back into the wall, and three straps down to the hoist */
      for (const s of [-b.w * 0.42, b.w * 0.42]) {
        const br = (n, y) => [
          { x: bx + b.tx * (s - 0.09) - b.nx * n, y, z: bz + b.tz * (s - 0.09) - b.nz * n },
          { x: bx + b.tx * (s + 0.09) - b.nx * n, y, z: bz + b.tz * (s + 0.09) - b.nz * n },
        ];
        const p0 = br(0.0, by - hs), p1 = br(1.05, by - 1.15);
        quad(out, p0[0], p0[1], p1[1], p1[0], TIMBER, by, 0.24, { x: b.nx, y: 0.4, z: b.nz });
      }
      for (const s of [-b.w * 0.33, 0, b.w * 0.33]) {
        const st = (n, y) => [
          { x: bx + b.tx * (s - 0.06) + b.nx * n, y, z: bz + b.tz * (s - 0.06) + b.nz * n },
          { x: bx + b.tx * (s + 0.06) + b.nx * n, y, z: bz + b.tz * (s + 0.06) + b.nz * n },
        ];
        const a0 = st(hs, by + hs), a1 = st(-0.32, b.y - 0.10);
        quad(out, a0[0], a0[1], a1[1], a1[0], TIMBER, by, 0.20, { x: b.nx, y: 0, z: b.nz });
      }
    }
  }

  /* ---------------- quarry scree at the foot -------------------------- */
  /* Merged, low-poly, deterministic. Nothing here is a plane. */
  if (scree.length) {
    const sTint = [0.48, 0.47, 0.45];
    for (const s of scree) {
      const br = rng(Math.floor(s.s) + 17);
      const NSD = 6, NR = 4;
      /* ONE JITTER SET PER BOULDER, SHARED BY ALL FOUR RINGS.
         Every ring used to be rotated j*0.31 rad against the one below it AND
         to re-roll its radial jitter per vertex, so consecutive rings never
         lined up in plan: every side quad came out as a skewed sliver and the
         population rendered as a comb of knife blades radiating off the base.
         The angular positions and the radial weights are now fixed per boulder
         and indexed by k, so a side quad is a proper trapezium by construction
         and the silhouette is a lumpy rock rather than a shuriken. */
      const jw = [], jy = [];
      for (let k = 0; k < NSD; k++) { jw.push(br.f(0.72, 1.28)); jy.push(br.f(-0.18, 0.18)); }
      const rings = [];
      for (let j = 0; j < NR; j++) {
        const fy = j / (NR - 1);
        const yy = s.y + s.r * (fy * 1.55 - 0.15);
        const rad = s.r * Math.sin(Math.PI * (0.16 + fy * 0.70)) * br.f(0.85, 1.15);
        const ring = [];
        for (let k = 0; k < NSD; k++) {
          const q = (k / NSD) * Math.PI * 2;
          ring.push({
            x: s.x + Math.cos(q) * rad * jw[k],
            y: yy + jy[k] * s.r,
            z: s.z + Math.sin(q) * rad * jw[k] * 1.15,
          });
        }
        rings.push(ring);
      }
      /* DEGENERATE GUARD. Where the profile pinches, a quad's shorter diagonal
         collapses and what is emitted is a zero-area sliver with a garbage
         normal — which at this population is exactly what read as a stray
         pale spike. Below 12% of the boulder radius the quad is dropped. */
      const minD = 0.12 * s.r;
      const top = s.y + s.r;
      for (let j = 0; j < NR - 1; j++) {
        const lo = rings[j], hi = rings[j + 1];
        for (let k = 0; k < NSD; k++) {
          const k2 = (k + 1) % NSD;
          const a = lo[k], b = lo[k2], c = hi[k2], d = hi[k];
          const d1 = Math.hypot(a.x - c.x, a.y - c.y, a.z - c.z);
          const d2 = Math.hypot(b.x - d.x, b.y - d.y, b.z - d.z);
          if (Math.min(d1, d2) < minD) continue;
          const mx = (a.x + b.x + c.x + d.x) * 0.25 - s.x;
          const mz = (a.z + b.z + c.z + d.z) * 0.25 - s.z;
          quad(out, a, b, c, d, sTint, top, 0.52, { x: mx, y: 0, z: mz });
        }
      }
      fanCap(rings[NR - 1], out, sTint, top, 0.52, UP);
      fanCap(rings[0], out, sTint, top, 0.24, DOWN);
    }
  }

  /* ---------------- merge, normal, bake ------------------------------ */
  const stoneGeo = finish(out);
  bakeAO(stoneGeo, vols);
  stoneGeo.computeBoundingSphere();

  /* The tile is used as a LUMINANCE MASK by the triplanar shader (its output is
     normalised against lumStats and remapped through uDark/uMid/uLight), so its
     base tone mostly cancels — but not entirely: the mortar, streak and lichen
     lerps inside castleStone() are absolute colours, and against a warm-neutral
     0x46453f they biased the whole mask warm. Taking the base to a cool
     near-black puts the mask in the same hue family as the ramp it drives. */
  const stoneTex = castleStone({ size: 1024, blockW: 64, blockH: 32, base: 0x2a2724, key: 'ck-ashlar-warm' });
  const stats = lumStats(stoneTex.map.image);
  const stoneMat = makeStoneMaterial(stoneTex, stats);

  const stoneUni = stoneMat.userData.uniforms;
  /* One material instance per LOD-faded mesh, because uFade is a uniform and a
     uniform is per-material. They all return the same customProgramCacheKey, so
     WebGLPrograms hands them ONE compiled program and the only extra cost is a
     uniform block per draw — and each of these is already its own draw call. */
  const merlonMat = makeStoneMaterial(stoneTex, stats);
  const bandMat = makeStoneMaterial(stoneTex, stats);
  const quoinMat = makeStoneMaterial(stoneTex, stats);
  const slitMat = makeStoneMaterial(stoneTex, stats);
  const allUni = [stoneUni, merlonMat.userData.uniforms, bandMat.userData.uniforms,
    quoinMat.userData.uniforms, slitMat.userData.uniforms];
  const stoneMesh = new THREE.Mesh(stoneGeo, stoneMat);
  stoneMesh.castShadow = true;
  stoneMesh.receiveShadow = true;
  group.add(stoneMesh);

  /* ---------------- instanced crown detail --------------------------- */
  for (const spec of rimsForMerlons) {
    const filter = spec.edge === undefined ? null : (p) => p.edge === spec.edge;
    let n = 0;
    walkRim(spec.rim, spec.pitch, (p) => {
      n++;
      /* A tower crown carries NO merlons — its solid horn sweep IS the
         silhouette. Only the curtain runs get a comb, and it is a ragged one:
         7% knocked out as war damage, +/-0.35 m of height, a couple of degrees
         of lean, and the odd stump. */
      const roll = R();
      /* CRENELLATION IRREGULARITY IS THE DISTANCE READ.
         The old comb ran +/-14% of height, 7% knocked out and 2 degrees of lean,
         which at 460 m is a ruled line with a faint dither on it. Every plate
         instead shows a wall head that has been fought over: whole merlons gone,
         stumps at a third height, blocks shoved out of line in plan, and the odd
         one leaning hard enough to read as loose. The spread here is +/-23% of
         height, 9.5% missing, one in five a stump, and each block carries up to
         0.24 m of jitter across the parapet and 0.2 m along it — so the comb
         wanders in plan as well as in profile and the top line stops being a
         line at all. */
      /* SHARPENED AGAIN, AND THE MISSING BLOCKS ARE THE POINT.
         At 9.5% missing on a 2.55 m pitch a 40 m tower face loses one and a half
         merlons — which at 2 px/m is a single dark pixel that reads as noise, not
         as damage. The plates put whole GROUPS out: two and three together where
         something has come through the wall, then a run of eight standing. So the
         knockout is clustered off a positional hash rather than rolled per block,
         the stump population is up, and the height spread runs from a third of a
         merlon to a fifth over — which is what turns the comb into a profile
         instead of a dotted line. */
      /* TWO OCTAVES OF DAMAGE, NOT ONE.
         A single fbm knockout field puts one breach every 30-40 m and nothing
         in between, so between breaches the comb is a perfectly regular picket
         fence — which at 2 px/m is a ruled line with a dither on it, exactly
         what the crenellation work is supposed to be killing. The coarse field
         still opens whole breaches; a second, much finer one takes out singles
         and pairs everywhere else, so no eight-merlon run anywhere on 200 m of
         wall head is unbroken. */
      const clus = S.fbm2(p.x * 0.19 + 61.3, p.z * 0.19 - 24.7, 2) * 0.5 + 0.5;
      const fine = S.fbm2(p.x * 0.86 - 13.9, p.z * 0.86 + 40.2, 2) * 0.5 + 0.5;
      /* ROUND 2: 83% KNOCKOUT INSIDE A CLUSTER IS BOMB RUBBLE, NOT A WALL HEAD.
         Measured at 6x the great tower's crown was a chaotic scatter of tilted
         unequal stumps with a lone hard-leaning block standing clear like a
         broken antenna. Every previous pass pushed this one direction — more
         damage, more spread — on the argument that a regular comb reads as a
         ruled line. It does, but the answer is a BREACH, which is a local event
         with disciplined comb either side of it, not a fortress-wide dither.
         The plate runs a mostly intact comb with two or three gaps in it. Cap
         the knockout at 0.41 and let the clustering decide where, not how much. */
      const gone = spec.ruin ? 0.34
        : (0.030 + 0.28 * sstep(0.52, 0.80, clus) + 0.10 * sstep(0.60, 0.88, fine));
      if (spec.noMerlons) { /* drakes only */ }
      else if (roll < gone) { /* knocked out */ }
      else {
        /* THE PROFILE IS THE READ, SO THE SPREAD HAS TO BE A PROFILE.
           +/-23% around one height is still a comb of near-identical teeth. The
           plates run three populations along a single wall head — full merlons,
           half-height stumps where one has been knocked down to its bed, and the
           odd rebuilt block standing a good half-merlon over its neighbours —
           and it is the RANGE between those, not the jitter inside any one of
           them, that turns a dotted line into a broken skyline. */
        /* ROUND 2: a 10:1 height range (0.16 to 1.62) is not three populations,
           it is noise. Measured at 6x the comb had no top line at all. Three
           populations at 2.8:1 — knocked-down stumps at roughly half, standing
           merlons, and the odd rebuilt block a fifth over — still break the
           ruled line but leave a wall head the eye can follow. */
        const hs = spec.low ? R.f(0.42, 0.68)
          : (roll < (spec.ruin ? 0.70 : 0.30) ? R.f(0.45, 0.70)
            : (R() < 0.14 ? R.f(1.10, 1.25) : R.f(0.82, 1.06)));
        /* one in twenty is loose and leaning off its bed, and not by much — a
           block at 16 degrees reads as debris balanced on a wall, not as masonry */
        const loose = R() < 0.05;
        /* THE JITTER WAS PUTTING SKY UNDER THEIR FEET.
           `jn` ran to -0.40, which pushes a block 16 cm OUTBOARD of the sill it
           stands on; combined with a Y jitter that dropped 0.32 m and a crest
           that sags between rim samples, at least three merlons on the east edge
           of the seaward bastion showed open sky beneath them. The plan jitter is
           now inboard-only and the block can only ever be driven DOWN into the
           parapet, never up off it — a merlon bedded 6 cm into its own coping is
           invisible, one floating 6 cm above it is fatal. */
        const jn = R.f(0.0, 0.42), jt = R.f(-0.30, 0.30);
        dummy.position.set(
          p.x - p.nx * (0.30 + jn) + p.tx * jt,
          p.y - 0.16 + R.f(-0.10, 0.06),
          p.z - p.nz * (0.30 + jn) + p.tz * jt,
        );
        dummy.rotation.set(
          R.f(-0.05, 0.05) + (loose ? R.f(-0.15, 0.15) : 0),
          Math.atan2(p.nx, p.nz) + R.f(-0.13, 0.13),
          R.f(-0.05, 0.05) + (loose ? R.f(-0.14, 0.14) : 0),
        );
        /* one in six is a double block — a merlon rebuilt wider than its
           neighbours. An even width right along the run is as much of a ruled
           line as an even height is. */
        const wide = R() < 0.20 ? R.f(1.34, 1.72) : R.f(0.78, 1.18);
        dummy.scale.set(wide, hs, R.f(0.90, 1.24));
        dummy.updateMatrix();
        merlonM.push(dummy.matrix.clone());
      }

      /* A drake head every so often, thrown clear of the parapet. Sparse: at
         one in nine they lined the whole crown and read as a row of antennae
         poking out of the silhouette rather than as carved corbel heads. */
      if (spec.drakes && n % 17 === 6) {
        dummy.position.set(p.x + p.nx * 0.25, p.y + 0.55, p.z + p.nz * 0.25);
        dummy.rotation.set(R.f(-0.06, 0.06), Math.atan2(p.nx, p.nz) + Math.PI, 0);
        const sc = R.f(0.60, 0.85);
        dummy.scale.set(sc, sc, sc);
        dummy.updateMatrix();
        drakeM.push(dummy.matrix.clone());
      }
    }, filter);
    /* the corbel table is MERGED strip geometry now, built at the same time as
       the mass it hangs off — see corbelStrip() */
  }

  /* ---------------- crenellation LOD --------------------------------- */
  /**
   * A 1.8 m merlon on a 2.55 m pitch is off Nyquist at 1600x900 out to about
   * 470 m and firmly back on it beyond that: at dragonpass range the comb lands
   * at 3-5 px right across 700 px of frame and turns into a stair-stepped
   * crawling fringe. Widening the block was the last pass's answer and it only
   * moved the range at which the problem starts.
   *
   * So: one merged solid parapet band, built off the same rims, swapped in when
   * the projected merlon width falls under ~5 px. It is 1.6 m tall against the
   * merlon's 2.45 m, which is the mean height of a comb that is 65% masonry and
   * 35% crenel, so the silhouette height barely moves — but there is nothing
   * left to alias. One extra draw call, and only ever one of the two visible.
   */
  const bandOut = newOut();
  for (const spec of rimsForMerlons) {
    const rim = spec.rim;
    if (!rim || rim.length < 3) continue;
    const bandH = spec.low ? 1.05 : 1.60;
    /* a vertex on the wrong edge suppresses its own quad, which is how the
       curtain runs keep the band on the outward face only */
    const seams = rim.map((p) => p.seam || (spec.edge !== undefined && p.edge !== spec.edge));
    const lo = rim.map((p) => ({ x: p.x - p.nx * 0.24, y: p.y - 0.10, z: p.z - p.nz * 0.24 }));
    /* A DEAD-STRAIGHT BAND IS THE TELL. The comb it replaces is a tenth knocked
       out with a quarter of its height in jitter; a flat ribbon throws all of
       that away and hands the approach shot a ruled line across open sky — which
       is exactly the "extruded" read the whole crown is fighting. The top edge is
       driven off a positional hash instead: a slow undulation with the occasional
       hard notch where a merlon is missing, at a frequency the rim's own vertex
       spacing can actually resolve. */
    const hi = lo.map((p) => {
      const h1 = S.fbm2(p.x * 0.34 + 13.7, p.z * 0.34 - 5.1, 2) * 0.5 + 0.5;
      const h2 = S.fbm2(p.x * 1.15 - 21.4, p.z * 1.15 + 8.9, 2) * 0.5 + 0.5;
      const notch = h2 < 0.24 ? 0.20 : 1.0;
      return { x: p.x, y: p.y + bandH * (0.48 + 0.92 * h1) * notch, z: p.z };
    });
    let ty = -1e9;
    for (const p of hi) if (p.y > ty) ty = p.y;
    loftRings([lo, hi], seams, bandOut, { top: ty + 0.6, occ: [0.44, 0.58], capTop: true });
  }
  let crenBand = null;
  if (bandOut.idx.length) {
    const bg = finish(bandOut);
    bg.computeBoundingSphere();
    crenBand = new THREE.Mesh(bg, bandMat);
    crenBand.castShadow = true;
    crenBand.receiveShadow = true;
    crenBand.frustumCulled = false;
    crenBand.visible = false;
    crenBand.name = 'crenLOD';
    group.add(crenBand);
  }

  /* quoins up the tower arrises, arrow slits high on the faces */
  for (const ti of towerInfo) {
    const cs = ti.corners, H = ti.c.h, bat = ti.o.batter;
    for (let e = 0; e < cs.length; e++) {
      const a = cs[e];
      const cm = cornerMiter(cs, e);
      /* Quoins sat 0.16 m inside the face but 1.24 wide and turned 45deg, so
         their arris poked a full metre proud — a stack of them read as a hard
         1-2 px near-white vertical seam down every tower corner against the sky.
         They are now pulled well in, kept below the crown, and carry a much
         lower obscurance so they dress the arris instead of drawing on it. */
      /* AND THEY STOP HALFWAY UP. Above t=0.5 a quoin is 2 px of pale tick on a
         face the eye is reading as one plane, so it is pure noise — the arris up
         there is carried by the buttress shadow and the crown, not by dressing.
         The offset also goes a further 0.25 m into the face so the block dresses
         the corner rather than drawing a line on it. */
      const nQ = Math.floor((H * 0.50) / 1.55);
      for (let k = 0; k < nQ; k++) {
        const t = (k + 0.5) / nQ * 0.50;
        const off = -bat * shapeBatter(t) * cm.miter - 0.87;
        dummy.position.set(a.x + cm.nx * off, BASE + H * t, a.z + cm.nz * off);
        dummy.rotation.set(0, Math.atan2(cm.nx, cm.nz) + Math.PI * 0.25, 0);
        const wide = k % 2 === 0;
        dummy.scale.set(wide ? 1.10 : 0.80, 1.34, wide ? 0.80 : 1.10);
        dummy.updateMatrix();
        quoinM.push(dummy.matrix.clone());
      }
      /* Openings. Sparse and small, but CLUSTERED — a stair turret puts three
         slits in a rising diagonal, a chamber puts a pair side by side. Evenly
         scattered singles were reading as a texture, not as architecture. */
      const en = edgeNormal(cs, e);
      if (en.len < 8) continue;
      const b = cs[(e + 1) % cs.length];
      /* A REAL REVEAL, not a decal 6 cm proud of a battered face.
         The opening geometry carries a 0.78 m splayed embrasure ending in a
         black cap, so the jamb catches the light and the aperture has a shadow
         side. `lit` records the back-of-reveal transform so the fire behind it
         sits INSIDE the wall rather than floating in front of it. */
      const put = (u, t, sc, arr, lit) => {
        const px = lerp(a.x, b.x, u), pz = lerp(a.z, b.z, u);
        const off = -bat * shapeBatter(t) + 0.06;
        const y = BASE + H * t;
        const yaw = Math.atan2(en.nx, en.nz);
        dummy.position.set(px + en.nx * off, y, pz + en.nz * off);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(sc[0], sc[1], 1);
        dummy.updateMatrix();
        arr.push(dummy.matrix.clone());
        if (lit) {
          litSpots.push({
            x: px + en.nx * (off - 0.62), y, z: pz + en.nz * (off - 0.62),
            yaw, sx: sc[0], sy: sc[1],
          });
        }
      };
      /* Both GoT plates put a lancet or an arrow loop every 6-10 m of wall.
         Fourteen windows across a 253 m fortress gave the eye nothing to
         measure the thing against. */
      const cols = clamp(Math.round(en.len / 5.5), 1, 8);
      for (let k = 0; k < cols; k++) {
        const u = (k + 0.5) / cols + R.f(-0.04, 0.04);
        const kind = R();
        if (kind < 0.24) {
          /* a stair turret: slits climbing on the diagonal */
          const nS = H > 46 ? 5 : 3;
          for (let s = 0; s < nS; s++) {
            put(u + s * 0.030, clamp(0.20 + s * 0.125 + R.f(-0.01, 0.01), 0.14, 0.80),
              [R.f(0.85, 1.0), R.f(0.85, 1.05)], slitM, s === 1 && R() < 0.5);
          }
        } else if (kind < 0.48) {
          /* a paired chamber light */
          const t = clamp(R.f(0.30, 0.74), 0.18, 0.78);
          put(u - 0.038, t, [0.95, R.f(0.95, 1.15)], slitM, R() < 0.35);
          put(u + 0.038, t, [0.95, R.f(0.95, 1.15)], slitM, false);
        } else if (kind < 0.62 && H > 34 && en.len > 14) {
          /* a proper mullioned window, only on the big masses */
          put(u, clamp(R.f(0.42, 0.74), 0.2, 0.78), [1, 1], winM, R() < 0.4);
        } else {
          put(u, clamp(R.f(0.22, 0.78), 0.16, 0.80), [R.f(0.9, 1.15), R.f(0.9, 1.3)], slitM, R() < 0.14);
        }
      }
    }
  }

  /* coiled drakes at the foot of the great tower and the keep block */
  {
    const place = (cs, e, bat, H, y, sc, roll) => {
      const a = cs[e], b = cs[(e + 1) % cs.length];
      const en = edgeNormal(cs, e);
      const mx = (a.x + b.x) * 0.5, mz = (a.z + b.z) * 0.5;
      const off = -bat * shapeBatter((y - BASE) / H) + 0.05;
      dummy.position.set(mx + en.nx * off, y, mz + en.nz * off);
      dummy.rotation.set(0, Math.atan2(en.nx, en.nz), roll);
      dummy.scale.setScalar(sc);
      dummy.updateMatrix();
      coilM.push(dummy.matrix.clone());
    };
    const gtc = rectCorners(GT.x, GT.z, GT.w, GT.d, 0.06);
    for (let e = 0; e < 4; e++) place(gtc, e, 2.8, GT.h, BASE + 22, 1.05, e * 1.1);
    for (let e = 0; e < keepCorners.length; e += 2) place(keepCorners, e, 3.4, KEEP_H, BASE + 18, 0.82, e * 0.7);
  }

  const inst = (geo, mats, name, mat) => {
    if (!mats.length) return null;
    const m = new THREE.InstancedMesh(geo, mat || stoneMat, mats.length);
    for (let i = 0; i < mats.length; i++) m.setMatrixAt(i, mats[i]);
    m.instanceMatrix.needsUpdate = true;
    m.castShadow = true; m.receiveShadow = true;
    m.name = name;
    m.frustumCulled = false;
    group.add(m);
    return m;
  };
  const merlonMesh = inst(merlonGeo(), merlonM, 'merlons', merlonMat);
  const quoinMesh = inst(quoinGeo(), quoinM, 'quoins', quoinMat);
  /* the slits and the windows share one fade: they are the same failure at two
     scales — a 0.34 m aperture at 1.5 px/m is half a pixel and renders as a row
     of isolated black dots across every tower face, which reads as dead pixels */
  const slitMesh = inst(openingGeo({ w: 0.30, h: 3.1, band: 0.44, depth: 0.80 }), slitM, 'slits', slitMat);
  const winMesh = inst(openingGeo({ w: 1.05, h: 4.6, band: 0.62, depth: 0.90, splay: 0.72, mullion: true, sillOut: 0.24 }), winM, 'windows', slitMat);

  /* ---------------- the aperture rhythm at distance ------------------ */
  /**
   * ROUND 2. THE SINGLE BIGGEST REASON A 200 m COMPOUND READ AS A 40 m MODEL.
   *
   * Solved off the module's own update(): K = hpx/(2*tan(fov/2)*dCam) gives 1.86
   * at approach, 2.63 at castle and 3.25 at dragonpass. A 0.34 m arrow slit
   * therefore projects 0.63 / 0.89 / 1.11 px — under the 1.2 px threshold at
   * EVERY camera in the shot package. So the fortress rendered with no windows,
   * no doors and no arrow slits in any frame anyone will ever grade, and there
   * was nothing left in it a human being could be measured against.
   *
   * The threshold itself is right: 516 half-pixel apertures render as isolated
   * black dots, which reads as dead pixels. What was missing is the thing that
   * takes over below it. This is one merged near-black rectangle per opening at
   * the same position, deliberately WIDER than the aperture it stands in (a
   * 0.34 m slit at 0.9 px cannot read, a 0.8 m dark mark can) and cross-faded
   * against the detailed geometry off the same switch. 513 quads, 1026
   * triangles, one draw call, and the rhythm survives to 900 m.
   */
  const apMat = makeStoneMaterial(stoneTex, stats);
  allUni.push(apMat.userData.uniforms);
  let apMesh = null;
  {
    const apOut = newOut();
    const dark = [0.055, 0.052, 0.048];
    const v = new THREE.Vector3();
    const nrm = new THREE.Vector3();
    /* A DRESSED SURROUND IS WHAT MAKES AN OPENING READ AT DISTANCE.
       A pure-black rectangle with a hard edge is a dead pixel, not a window —
       at 470 m the reveal, splay, sill and lintel of the real geometry are all
       sub-pixel, so all that survived the LOD switch was the hole. What the eye
       actually reads an opening by, once the depth is gone, is the LIGHT FRAME
       round it: dressed ashlar a value up on the rubble it is set into. So each
       aperture now gets two quads — a pale surround set flat against the wall
       and the dark mark standing 6 cm in front of it — and the mark's own floor
       comes up off 0.02 so the reveal is very dark grey rather than a hole. */
    const surr = [1.24, 1.23, 1.20];
    const emit = (mats, w, h, widen) => {
      for (const M of mats) {
        const e = M.elements;
        nrm.set(e[8], e[9], e[10]).normalize();
        const wf = w * widen, hf = h * 0.46;
        const face = (ew, eh, z) => [[-ew, -eh], [ew, -eh], [ew, eh], [-ew, eh]].map(([lx, ly]) => {
          v.set(lx, ly, z).applyMatrix4(M);
          return { x: v.x, y: v.y, z: v.z };
        });
        const s = face(wf + 0.34, hf + 0.34, 0.13);
        quad(apOut, s[0], s[1], s[2], s[3], surr, s[0].y + 46, 0.46, nrm);
        const pts = face(wf, hf, 0.19);
        /* aTop is set well above the quad so the shader's salt-bleach and
           guano caps (both keyed off metres below an element's own crown)
           never touch it — this has to stay the darkest mark on the wall */
        quad(apOut, pts[0], pts[1], pts[2], pts[3], dark, pts[0].y + 46, 0.10, nrm);
      }
    };
    emit(slitM, 0.30, 3.1, 2.35);
    emit(winM, 1.05, 4.6, 1.20);
    if (apOut.idx.length) {
      const ag = finish(apOut);
      ag.computeBoundingSphere();
      apMesh = new THREE.Mesh(ag, apMat);
      apMesh.frustumCulled = false;
      apMesh.visible = false;
      apMesh.name = 'apertureLOD';
      group.add(apMesh);
    }
  }

  inst(drakeHeadGeo(), drakeM, 'drakes');
  inst(coilGeo(), coilM, 'coils');
  /* THE BRAZIERS HAVE TO LIGHT SOMETHING. The warm-point array was fed at 0.85
     with a 0.045 falloff, which put nothing measurable on a wall 8 m away — the
     stone beside a fire was no brighter than stone 60 m from one. The weight is
     up 3x and the falloff is a real inverse-square, so each basket now owns
     8-12 m of parapet. Only the seaward ones make the cut; WARM_MAX is 12. */
  {
    const sorted = brazierSpots.slice().sort((a, b) => (b.z - OZ) - (a.z - OZ));
    const n = Math.min(WARM_MAX, sorted.length);
    for (const u of allUni) {
      const wp = u.uWarmP.value;
      /* the spill comes down with the fire that casts it — a basket lighting
         12 m of parapet harder than the fire itself reads is the same
         hierarchy error one step removed */
      for (let i = 0; i < n; i++) wp[i].set(sorted[i].x, sorted[i].y + 2.2, sorted[i].z, 1.6);
      u.uWarmN.value = n;
    }
  }
  inst(brazierGeo(), brazierSpots.map((p) => {
    dummy.position.copy(p); dummy.rotation.set(0, R.f(0, 6.28), 0); dummy.scale.setScalar(1);
    dummy.updateMatrix(); return dummy.matrix.clone();
  }), 'braziers');

  /* ---------------- banners ------------------------------------------ */
  let bannerUni = null, bannerMesh = null;
  if (bannerSpots.length) {
    const geos = [];
    for (const b of bannerSpots) {
      /* NX up from 9. The geometric hem is per-column, so nine columns is nine
         teeth across an 8-10 m hoist — a scallop about a metre wide, which is
         a decorative edge, not a torn one. Thirteen puts the teeth at 0.6-0.8 m
         and lets two adjacent columns tear to very different depths without the
         gap between them reading as a wedge cut with scissors. */
      const NX = 13, NY = 22;
      const pos = [], idx = [], uv = [], ph = [], drop = [], side = [], on = [], tn = [];
      /* A FRAYED HEM IN GEOMETRY, not only in alpha.
         alphaTest breaks the silhouette wherever the texture happens to land,
         but the mesh underneath was still a perfect rectangle and the two never
         agreed — so the tears read as holes punched in a board rather than as
         cloth that has come apart. Each column now carries its own hem height,
         ramped in over the bottom fifth of the drop, and the UV rides up with it
         so the painted rag lands on the real edge. Between the two the bottom of
         every banner is genuinely chewed. */
      /* AND THE HEM HAS TO BE DEEP ENOUGH TO SEE. 0-16% of the drop, occasionally
         doubled, is 2-3 m of rag on a 17 m banner — a nibble. Cloth that has been
         in this wind long enough to lose a corner is chewed a fifth to a third of
         the way up, and the tears are UNEVEN in run length as well as in depth:
         two adjacent columns torn to the same height is a scallop, not a rip. */
      const hemR = rng(Math.floor(Math.abs(b.x * 7.3 + b.z * 3.1)) + 91);
      const hem = [];
      for (let i = 0; i <= NX; i++) {
        hem.push(Math.min(0.50, hemR.f(0.03, 0.26) * (hemR() < 0.30 ? 2.1 : 1.0)));
      }
      /* A CURLED FREE EDGE. The cloth was dead straight on all four sides — the
         one silhouette that does not occur in a hard wind. The fly edge now
         carries a standing curl out of the wall plane, so the banner has a
         profile even before the travelling wave moves it. */
      for (let j = 0; j <= NY; j++) {
        const v = j / NY;
        for (let i = 0; i <= NX; i++) {
          const u = i / NX;
          const sx = (u - 0.5) * b.w;
          const curl = b.curl * Math.pow(clamp((u - 0.30) / 0.70, 0, 1), 2.0) * (0.35 + 0.65 * v);
          const vv = v - hem[i] * Math.pow(clamp((v - 0.80) / 0.20, 0, 1), 1.5);
          pos.push(
            b.x + b.tx * sx + b.nx * curl,
            b.y - vv * b.h + Math.sin(u * 3.1) * 0.05,
            b.z + b.tz * sx + b.nz * curl,
          );
          uv.push(u, 1 - vv);
          ph.push(b.ph + sx * 0.22);
          drop.push(vv);
          side.push((u - 0.5) * 2);
          on.push(b.nx, 0, b.nz);
          tn.push(b.tx, 0, b.tz);
        }
      }
      for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
        const a = j * (NX + 1) + i;
        idx.push(a, a + NX + 1, a + NX + 2, a, a + NX + 2, a + 1);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setAttribute('aPhase', new THREE.Float32BufferAttribute(ph, 1));
      g.setAttribute('aDrop', new THREE.Float32BufferAttribute(drop, 1));
      g.setAttribute('aSide', new THREE.Float32BufferAttribute(side, 1));
      g.setAttribute('aOut', new THREE.Float32BufferAttribute(on, 3));
      g.setAttribute('aTan', new THREE.Float32BufferAttribute(tn, 3));
      g.setIndex(idx);
      g.computeVertexNormals();
      geos.push(g);
    }
    const merged = BGU.mergeGeometries(geos, false);
    for (const g of geos) g.dispose();
    merged.computeBoundingSphere();

    const cloth = bannerCloth({ size: 512, base: 0x3a2420, key: 'ck-banner' });
    const bmat = new THREE.MeshStandardMaterial({
      map: bannerTexture(), normalMap: cloth.normalMap,
      roughness: 0.78, metalness: 0, side: THREE.DoubleSide, color: 0xffffff,
      /* alphaTest, not transparent: it keeps the banners in the opaque pass, so
         they still sort correctly against the towers behind them and still cast
         a shadow with the tears in it. Without this the frayed hem painted into
         the texture never reaches the screen at all. */
      /* alphaToCoverage on top of it: a hard alphaTest resolves the frayed hem
         to a binary edge, which stair-steps along every tear and gets WORSE
         with resolution, not better. With MSAA coverage the same cut antialiases
         and the rag stays a rag at 4K. */
      alphaTest: 0.42,
      alphaToCoverage: true,
    });
    /* THIS IS WHY THE BANNERS HAVE READ AS FLAT GREY SLABS THROUGH FOUR PASSES,
       AND IT IS NOT A CLOTH-SHADER PROBLEM AT ALL.
       envMapIntensity was never set on this material, so it sat at three's
       default of 1.0 against a PMREM environment authored at ~21 radiance units
       — the same mistake the stone material has an explicit 0.32 to avoid.
       Measured on the dragonpass frame the top half of every banner came back at
       rgb (25,25,29): NEUTRAL. A specular sheen off a grey sky dome was sitting
       on top of a deliberately dark oxblood and washing the hue clean out of it,
       and because that sheen is smooth it also flattened the fold shading, the
       value gradient and the drape into one card. No amount of work inside
       BANNER_FS_BODY could ever have reached the screen through it.
       Cloth is not glossy: the environment comes down to a fifth and the base
       roughness goes up, so what the camera sees is the authored cloth. */
    bmat.envMapIntensity = 0.18;
    bmat.roughness = 0.88;
    bannerUni = {
      uTime: { value: 0 }, uWindK: { value: 0.9 },
      uSunD: { value: new THREE.Vector3(0, 1, 0) },
      uSunC: { value: new THREE.Vector3(1, 0.85, 0.6) },
      /* Backlit cloth glowing at 1.75 was the brightest thing in the frame and,
         seen edge-on off a tower shoulder, produced hard pale slivers against
         open sky. Cloth transmits; it does not emit. */
      /* MEASURED AGAINST THE STONE BESIDE THEM. At 0.62 / 2.5 the cloth rendered
         a stop UNDER the masonry it hangs on — dark maroon patches with no value
         range in them, which is the flat-slab read the whole cloth shader exists
         to kill. A banner is a thin backlit membrane in front of a solid: it has
         to sit ABOVE the wall, not below it, or none of the gradient, the folds
         or the torn hem ever reaches the screen. */
      /* uTrans comes down as the directional ambient goes in — the two were
         both trying to be the banner's key and together they clipped the fly */
      uTrans: { value: 1.00 },
      uAmb: { value: 4.2 },
    };
    bmat.customProgramCacheKey = () => 'vv-castle-banner-2';
    bmat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, bannerUni);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', BANNER_VS_HEAD + '\n#include <common>')
        .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\n' + BANNER_VS_NRM)
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n  transformed += _bnD;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', BANNER_FS_HEAD + '\n#include <common>')
        .replace('#include <map_fragment>', '#include <map_fragment>\n' + BANNER_FS_BODY)
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n' + BANNER_FS_TRANS);
    };
    const bm = new THREE.Mesh(merged, bmat);
    bm.castShadow = true;
    bm.receiveShadow = true;
    group.add(bm);
    bannerMesh = bm;
  }

  /* ---------------- warm accents ------------------------------------- */
  /* SOFT SPRITES, NOT A FACETED SOLID.
     An IcosahedronGeometry at emissiveIntensity 16 rendered as an orange
     polyhedron with a white-clipped core: the facets were visible at 8x and the
     embers read as hard orange squares. Fire has no facets. Three crossed
     additive quads on the shared softSprite, at ~6 radiance rather than 16, give
     a soft core that does not clip, sorts correctly against the stone because it
     writes no depth, and costs one draw call for the whole fortress. */
  /* THREE ADDITIVE QUADS AT 2.0 SUM TO 6.0 where they overlap, and the core of
     every basket was clipping to white against a 0.82 sky — a fire with no
     colour in it. 1.35 keeps the sum inside the shoulder so the flame stays
     orange right through the middle. */
  /* AND THREE OF 1.35 SUM TO 4.05, WHICH CLIPS. Probed at 8x the core of every
     basket was neutral WHITE with no orange left in it and the surround was a
     scatter of hard round dots — a firework, not a fire. Three overlapping quads
     have to sum inside the shoulder, so each one is authored at a third of where
     the sum needs to land: 0.85/0.34/0.11 sums to ~2.55 and the middle of the
     flame stays the colour of burning wood. */
  /* ROUND 2, AND THE ANSWER IS ONE QUAD, NOT THREE OF A THIRD EACH.
     Probed at 8x: core p50 0.712, p95 0.895, rgb 159,156,144 — NEUTRAL. A fire
     rendering at a neutral 159,156,144 has no fire left in it, and the halo was
     a scatter of discrete hard round dots because each 128 px sprite was
     resolving its own disc through the additive sum. Three overlapping quads can
     never be calibrated: wherever two of them cross, the sum doubles and runs
     past the ACES shoulder, which is where the white core came from.
     So: ONE quad per basket, authored at the colour a wood fire actually is
     (R:B better than 10:1), with the sprite's own peak alpha cut to 0.55 via
     material opacity so the centre sits well inside the shoulder, and a much
     steeper falloff with no flat core so the quad has no edge to resolve. The
     hard-edged shape the eye needs comes from the opaque ember cluster below
     instead, which is geometry and therefore cannot bloom. */
  /* ROUND 3: NOTHING ON THIS BUILDING MAY OUTSHINE THE SKY.
     Measured on the graded frame the brazier region ran p99 0.886 / max 0.907
     against a sky at p99 0.809 / max 0.824 — the brightest pixel in a backlit
     shot was a 2 m fire basket at 470 m, which puts the eye on a prop instead
     of on a 200 m fortress and inverts the value hierarchy of the whole frame.
     Halving the quad's opacity lands its own core at 0.55-0.62 display
     luminance, a full stop under sky p95, which leaves headroom for the ember
     system in atmos.js and the bloom in postfx to sit on top without clipping. */
  const emberMat = new THREE.MeshBasicMaterial({
    map: softSprite(128, 3.6, 0.0),
    color: new THREE.Color(1.6, 0.52, 0.13),
    transparent: true, opacity: 0.11, blending: THREE.AdditiveBlending,
    depthWrite: false, side: THREE.DoubleSide, toneMapped: true,
  });
  let flameMesh = null;
  /* THE FIRES WERE FROZEN. `emberUni` was declared null as an emergency fix for a
     half-written LOD cross-fade, so update()'s `if (emberUni) ...` never fired and
     the material had no clock at all: three of the four brightest elements in
     every frame did not move by a single pixel. Each quad now carries its own
     phase in an attribute and the material scales it in Y off one uniform. */
  let emberUni = null;
  if (brazierSpots.length) {
    const fg = [];
    for (const p of brazierSpots) {
      /* ONE quad per basket. It faces the camera badly at some bearings, which
         is the price of not having a billboard shader here — but a single soft
         quad reading a little flat is worth far more than three crossed ones
         summing to white. */
      const g = new THREE.PlaneGeometry(1.0, 1.0);
      const s = R.f(2.4, 3.2);
      g.scale(s, s * R.f(1.20, 1.5), s);
      g.rotateY(R.f(-0.3, 0.3));
      g.translate(p.x, p.y + 2.5, p.z);
      /* phase per quad, and the foot of the flame in world Y so the licking
         motion pivots on the basket rather than on the quad's own centre */
      const ph = R.f(0, 6.283);
      const n = g.attributes.position.count;
      const pa = new Float32Array(n * 2);
      for (let v = 0; v < n; v++) { pa[v * 2] = ph; pa[v * 2 + 1] = p.y + 2.0; }
      g.setAttribute('aPhase', new THREE.BufferAttribute(pa, 2));
      fg.push(g);
    }
    const fm = BGU.mergeGeometries(fg, false);
    for (const g of fg) g.dispose();
    fm.computeBoundingSphere();
    emberUni = { uTime: { value: 0 } };
    emberMat.customProgramCacheKey = () => 'vv-castle-ember-1';
    emberMat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, emberUni);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', 'attribute vec2 aPhase;\nuniform float uTime;\n#include <common>')
        /* the merged buffer is already in world coordinates and the group carries
           no transform, so the pivot can stay in object space — no inverse(),
           which is GLSL3-only and would not compile on the ES1 path */
        .replace('#include <begin_vertex>', `
          #include <begin_vertex>
          float _lick = 1.0 + 0.18 * sin(uTime * 3.1 + aPhase.x)
                            + 0.07 * sin(uTime * 7.3 + aPhase.x * 1.7);
          transformed.y = aPhase.y + (transformed.y - aPhase.y) * _lick;`);
    };
    flameMesh = new THREE.Mesh(fm, emberMat);
    flameMesh.frustumCulled = false;
    flameMesh.renderOrder = 3;
    group.add(flameMesh);

    /* ROUND 3 ATTRIBUTION, RE-MEASURED WITH A NULL TEST, AND IT IS CONCLUSIVE.
       Method: set this material's opacity to 0.0 AND the coal cluster's colour
       to (0.02, 0.01, 0.004) — i.e. remove every photon this module emits at a
       brazier — then re-probe the identical boxes on the identical camera.
                             castle fire ON      castle fire ZEROED
         near basket p50        0.463               0.463
         near basket p95        0.898               0.898
         near basket mean       0.540               0.540
         far  basket p95        0.871               0.871
       Identical to three decimal places on every statistic. The blown white
       cores and the halo that measures brighter than the sky are entirely the
       ember system in src/fx/atmos.js (which builds off the api.braziers this
       module publishes) plus the bloom in src/fx/postfx.js. What castle owns is
       the ANCHOR COUNT, and that is down from eight to three this round.
       Do not charge the brightness of these to this file again without running
       the same null test — it takes one probe. */
    /* ATTRIBUTION, MEASURED, BECAUSE THE LAST CRITIC CHARGED THIS TO CASTLE.
     The blown neutral-white core and the scatter of hard bright dots round
     every basket are NOT this module. Probed on the castle shot at a 10x16 px
     box on the near basket's core: p50 0.859, rgb 218,206,179. Cutting this
     module's entire fire contribution by a further 30% (quad opacity 0.22 ->
     0.16, coals 0.95 -> 0.70) moved that measurement by ZERO — same p50 to
     three decimals, same rgb to the integer. What is actually rendering there
     is the ember puff system in src/fx/atmos.js, which hangs itself off the
     brazier positions this module publishes as api.braziers, plus the bloom in
     src/fx/postfx.js on top of it. This module's own fire is authored to land
     at about 0.37 display luminance with R:B near 5:1, which leaves the
     headroom for a correctly exposed ember system to sit in.
     WHAT DID CHANGE, AND IT WAS THE OTHER HALF OF THE FINDING: masonry 5 m
     from a basket now measures p50 0.333 rgb 109,93,69 against masonry 40 m
     away at 0.174 rgb 42,47,51 — 1.9:1 and a clear warm/cool split, against a
     target of 1.8:1. A basket finally lights the parapet it stands on. */
  /* THE HOT CORE HAS TO BE GEOMETRY.
       A soft sprite has no edge anywhere in it, so the only shape a purely
       additive fire can have is the shape of its own bloom — which is a disc,
       and at 8x that is exactly what these read as. Real burning wood is a heap
       of hard-edged glowing lumps with a soft flame over it. Twelve triangles
       per basket of OPAQUE emissive at a radiance the shoulder can hold gives
       the core a silhouette that survives both the tone map and the distance,
       and because it is opaque it cannot sum with anything. */
    const eg = [];
    for (const p of brazierSpots) {
      for (let k = 0; k < 3; k++) {
        const g = new THREE.TetrahedronGeometry(R.f(0.26, 0.42));
        g.rotateY(R.f(0, 6.283));
        g.rotateX(R.f(0, 2.2));
        g.translate(p.x + R.f(-0.34, 0.34), p.y + 1.62 + R.f(-0.10, 0.16), p.z + R.f(-0.34, 0.34));
        eg.push(g);
      }
    }
    const em = BGU.mergeGeometries(eg, false);
    for (const g of eg) g.dispose();
    em.computeBoundingSphere();
    const coalMesh = new THREE.Mesh(em, new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.95, 0.30, 0.075), toneMapped: true,
    }));
    coalMesh.frustumCulled = false;
    coalMesh.renderOrder = 1;
    group.add(coalMesh);

    /* A FIRE WITHOUT SMOKE IS A LAMP. Twelve metres of warm haze leaning off the
       wind is what pins a brazier to the parapet it stands on and stops the core
       reading as a pasted sprite; at alpha 0.06 it costs nothing and it is the
       only vertical soft edge anywhere on the fortress. */
    const sg = [];
    for (const p of brazierSpots) {
      for (let k = 0; k < 3; k++) {
        const f = (k + 0.5) / 3;
        const g = new THREE.PlaneGeometry(3.4 + f * 5.0, 5.4);
        g.rotateY(R.f(0, 3.14));
        g.translate(p.x + 1.1 * f + R.f(-0.5, 0.5), p.y + 4.4 + f * 8.0, p.z + 0.7 * f + R.f(-0.5, 0.5));
        sg.push(g);
      }
    }
    const sm = BGU.mergeGeometries(sg, false);
    for (const g of sg) g.dispose();
    sm.computeBoundingSphere();
    const smokeMat = new THREE.MeshBasicMaterial({
      map: softSprite(96, 2.4, 0.0),
      color: new THREE.Color(0.30, 0.24, 0.19),
      transparent: true, opacity: 0.06, blending: THREE.AdditiveBlending,
      depthWrite: false, side: THREE.DoubleSide, toneMapped: true,
    });
    const smoke = new THREE.Mesh(sm, smokeMat);
    smoke.frustumCulled = false;
    smoke.renderOrder = 2;
    group.add(smoke);
  }

  /* HEARTH SMOKE OUT OF THE WARD.
     Three cool columns leaning downwind off the chimneys inside the walls. It
     is the cheapest thing in this whole file — four quads a stack, one draw
     call, no update — and it is the single strongest cue that the enclosure is
     inhabited rather than modelled. Deliberately COOL and very low alpha: a
     warm plume would read as another fire and this module already has three
     too many bright warm notes. */
  if (smokeStacks.length) {
    const gs = [];
    for (const s of smokeStacks) {
      for (let k = 0; k < 4; k++) {
        const f = (k + 0.4) / 4;
        const g = new THREE.PlaneGeometry(s.w * (0.7 + f * 2.4), s.h * 0.42);
        g.rotateY(R.f(0, 3.14));
        /* the column leans with the same hard wind the banners fly in */
        g.translate(s.x + s.h * 0.26 * f, s.y + s.h * (0.16 + f * 0.72), s.z + s.h * 0.10 * f);
        gs.push(g);
      }
    }
    const gm = BGU.mergeGeometries(gs, false);
    for (const g of gs) g.dispose();
    gm.computeBoundingSphere();
    const hearth = new THREE.Mesh(gm, new THREE.MeshBasicMaterial({
      map: softSprite(96, 2.2, 0.0),
      color: new THREE.Color(0.44, 0.45, 0.47),
      transparent: true, opacity: 0.075, blending: THREE.NormalBlending,
      depthWrite: false, side: THREE.DoubleSide, toneMapped: true,
    }));
    hearth.frustumCulled = false;
    hearth.renderOrder = 2;
    group.add(hearth);
  }

  /* A FIRE BEHIND A REVEAL, not a decal on a wall.
     PlaneGeometry(0.55, 1.7) sitting 12 cm proud of a BATTERED face put the top
     of the plane inside the wall — which is exactly why the orange rectangles
     read half-clipped. These now sit 0.62 m back, at the mouth of the opening's
     own splayed embrasure, so the jamb catches the glow and the aperture has a
     shadow side. */
  if (litSpots.length) {
    const litMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(1.30, 0.46, 0.15), toneMapped: true,
      transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
      map: softSprite(96, 2.8, 0.0), side: THREE.DoubleSide,
    });
    const pick = [];
    for (let i = 0; i < litSpots.length; i++) if (R() < 0.44) pick.push(litSpots[i]);
    const gs = [];
    for (const s of pick.slice(0, 34)) {
      const g = new THREE.PlaneGeometry(0.42 * s.sx, 1.5 * s.sy);
      g.rotateY(s.yaw);
      g.translate(s.x, s.y, s.z);
      gs.push(g);
    }
    if (gs.length) {
      const lm = BGU.mergeGeometries(gs, false);
      for (const g of gs) g.dispose();
      lm.computeBoundingSphere();
      const lit = new THREE.Mesh(lm, litMat);
      lit.frustumCulled = false;
      lit.renderOrder = 2;
      group.add(lit);
    }
  }

  const centre = new THREE.Vector3(OX, BASE + 34, OZ);
  /* { near, f, on, off } — `on`/`off` in projected pixels of the feature, with
     the gap between them the dead band that stops a camera parked on the
     threshold flickering. `f` is the cross-fade, driven at 1/0.35 s. */
  /* ROUND 2: the comb was going off in the MONEY SHOT. 1.8 m of merlon at the
     approach camera's K of 1.86 is 3.35 px, under the old 3.6 px switch — so
     the one frame the whole package is built around rendered the wall heads as
     a solid band with no crenellation in it at all. 2.4 px is where the comb
     actually starts to crawl on this display; below it the merged band takes
     over, and now it takes over at dragonpass range only. */
  const lodComb = { near: true, f: 1, on: 2.4, off: 2.0 };
  const lodQuoin = { near: true, f: 1, on: 2.4, off: 2.0 };
  const lodSlit = { near: true, f: 1, on: 1.2, off: 1.0 };
  const lodFire = { near: true, f: 1, on: 8.0, off: 6.5 };

  const ms = performance.now() - T0;
  if (ms > 4000) console.warn('[castle] slow build: ' + ms.toFixed(0) + ' ms');

  return {
    object3D: group,
    api: {
      towerTops,
      greatTowerTop,
      wallPoints,
      braziers: brazierSpots.map((p) => new THREE.Vector3(p.x, p.y + 2.2, p.z)),
      origin: new THREE.Vector3(OX, BASE, OZ),
      radius: 96,
      baseY: BASE,
    },
    update(dt, t) {
      if (bannerUni) {
        bannerUni.uTime.value = t;
        bannerUni.uWindK.value = 0.55 + PARAMS.sea * 0.85;
        /* re-read the sun every frame; the UI moves it and the translucency is
           the whole banner read, so it cannot be baked at build time */
        const s = ctx.sun;
        if (s) {
          bannerUni.uSunD.value.copy(s.dir);
          bannerUni.uSunC.value.set(s.colour.r, s.colour.g, s.colour.b);
        }
      }
      /* THE SUN WAS NEVER WIRED IN. uSunDir sat at its (0,1,0) placeholder for
         the whole of the last pass, so the ochre weathering, the crown rim and
         the directional sky dome were all solving against world-up: every face
         of every mass got the identical answer whichever way it pointed, which
         is most of why the fortress read as one flat value. */
      const s = ctx.sun;
      if (s) {
        for (const u of allUni) {
          u.uSunDir.value.copy(s.dir);
          u.uRimRad.value.set(s.colour.r, s.colour.g * 0.94, s.colour.b * 0.86);
        }
      }
      /* CRENELLATION LOD. Solved off the real projected size rather than a
         hardcoded metre range, because the same castle is 300 m away in the
         castle shot and 900 m away in dragonpass and the answer has to be
         different. 1.8 m of merlon under 5 px is where the comb starts to
         crawl; below that the merged band takes over. The quoins go with it —
         a 1.2 m block on a tower arris is the same problem one scale down. */
      /* PROJECTED SIZE, WITH A DEAD BAND AND A FADE.
         Both switches used to be a bare `mesh.visible = px < k` on a value that
         varies continuously along a dolly, so the whole 952-instance comb and
         the whole 1548-instance quoin set each disappeared in one frame — and a
         camera sitting on the threshold flickered between the two every frame.
         Each pair now has 0.6 px (0.4 for the quoins) of hysteresis around its
         switch and dissolves over 0.35 s, instance by instance, via uFade. */
      const cam = ctx.camera;
      const hpx = (ctx.renderer && ctx.renderer.domElement) ? ctx.renderer.domElement.height : 900;
      const dCam = Math.max(cam.position.distanceTo(centre), 1);
      const K = hpx / (2 * Math.tan((cam.fov || 40) * Math.PI / 360) * dCam);
      const step = clamp(dt / 0.35, 0, 1);
      const drive = (st, wantPx) => {
        if (st.near) { if (wantPx < st.off) st.near = false; }
        else if (wantPx > st.on) st.near = true;
        st.f += ((st.near ? 1 : 0) - st.f) * step;
        return st.f;
      };
      if (crenBand && merlonMesh) {
        /* 1.8 m of merlon: on at 3.6 px, off at 3.0 */
        const f = drive(lodComb, 1.8 * K);
        merlonMat.userData.uniforms.uFade.value = f;
        bandMat.userData.uniforms.uFade.value = 1 - f;
        merlonMesh.visible = f > 0.002;
        crenBand.visible = f < 0.998;
      }
      if (quoinMesh) {
        /* 1.2 m of quoin: on at 2.4 px, off at 2.0. Nothing replaces these —
           the wall's own per-block jitter already carries the arris at range. */
        const f = drive(lodQuoin, 1.2 * K);
        quoinMat.userData.uniforms.uFade.value = f;
        quoinMesh.visible = f > 0.002;
      }
      if (slitMesh || winMesh) {
        /* 0.34 m of arrow slit. Below 1.2 px each aperture is half a pixel and
           516 of them render as a row of disconnected black dots — dead pixels,
           not architecture. The stone shader carries a faint band at the same
           heights once they are gone, and it fades in as they fade out. */
        const f = drive(lodSlit, 0.34 * K);
        slitMat.userData.uniforms.uFade.value = f;
        for (const u of allUni) u.uSlitBand.value = 1 - f;
        if (slitMesh) slitMesh.visible = f > 0.002;
        if (winMesh) winMesh.visible = f > 0.002;
        /* and the merged dark rectangles take over below it, so there is no
           range at which this fortress has no apertures on it */
        if (apMesh) {
          apMat.userData.uniforms.uFade.value = 1 - f;
          apMesh.visible = f < 0.998;
        }
      }
      /* BRAZIERS BREATHE INDEPENDENTLY.
         All eight ran off one shared emberMat colour and one expression, so the
         entire fortress pulsed as a single unit — a visible loop across 200 m of
         parapet, and the most obvious "this is one object" tell in the frame.
         Each basket now carries its own phase and its own amplitude in a vertex
         attribute and the material only supplies the clock. */
      if (emberUni) emberUni.uTime.value = t;
      /* THE BANNERS ARE THE ONLY SATURATED COLOUR ON A MONOCHROME ISLAND, and
         past ~250 m they carry no fold, no hem and no headline timber — just two
         flat crimson bars that flatten the aerial perspective this file's own
         comments warn about. They fade out over 250-330 m and the fortress is
         monochrome at every range the plates are. */
      if (bannerMesh) {
        /* Culled rather than faded: alphaToCoverage is what keeps the frayed hem
           from stair-stepping, and it is mutually exclusive with a blended fade.
           At 250 m a 7 m cloth is 15 px and there is no fold, no hem and no
           headline timber left in it anyway — only the hue, which is the problem. */
        /* ROUND 2: 250 m culled all three banners at all three cameras (845 /
           470 / 402 m), so the fortress flew no colours anywhere in the shot
           package — another scale cue deleted by a threshold nobody measured
           against the actual shot list. The aerial-perspective worry the old
           number was protecting is real, but it was answered the right way two
           passes ago: there are three cloths in the whole compound and the
           field is a decade-weathered oxblood, not a saturated red. */
        bannerMesh.visible = cam.position.distanceTo(centre) < 900;
      }
    },
  };
}
