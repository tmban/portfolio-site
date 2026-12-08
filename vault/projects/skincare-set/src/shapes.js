// The forms this project needs, authored on the geo.js kernel.
//
// geo.js owns the generic machinery (plan curves, arc-length resampling, lofts,
// height shells) and has no product knowledge. This file has all of it.
//
// ---------------------------------------------------------------------------
// THE ONE NEW PRIMITIVE: sweepMorph
// ---------------------------------------------------------------------------
// loft() sweeps ONE plan curve up a profile, scaling it (`s`) and offsetting it
// inward along its own normal (`off`). That covers a huge amount of hard-surface
// work and it cannot do the two things this project needs most:
//
//   1. A BOTTLE SHOULDER. The body is a 47 x 29 rounded rectangle and the neck
//      is a 24 mm circle. Offsetting a rounded rect inward by t gives a smaller
//      rounded rect, never a circle - at the offset that brings the depth to 24
//      the width is still 42. A real bottle's shoulder genuinely morphs one
//      section into the other, and faking it with a scale leaves a 42 mm-wide
//      neck that no closure will fit.
//
//   2. A TUBE CRIMP. The SPF tube's section is a 38 x 19 oval and its sealed top
//      is a 38 x 3 flat. That is a non-uniform squash, and `s` is uniform.
//
// So sweepMorph interpolates between TWO plans per row. The trap it has to avoid
// is twist: blending index i of one plan with index i of another only works if
// those indices sit at the same place on the outline, and two independently
// arc-length-resampled curves do NOT agree about that. planRoundedRect starts at
// the back end of the right-hand face; a circle built the same way starts at the
// middle of it. Blending those directly shears the shoulder round by a quarter
// of a face.
//
// planLike() fixes it at the source: it builds the target plan by sampling the
// SOURCE plan's own angles, so index i is at the same bearing on both curves by
// construction and the morph cannot twist.

import * as THREE from 'three';
import * as GEO from './geo.js';
import { mm } from './params.js';

const TAU = Math.PI * 2;

// ---------------------------------------------------------------------------
// plans
// ---------------------------------------------------------------------------

// A plan built at the same per-index bearings as `ref`, from a radius function
// of angle. This is what makes sweepMorph twist-free.
export function planLike(ref, rFn) {
  const n = ref.count;
  const px = new Float64Array(n), pz = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.atan2(ref.z[i], ref.x[i]);
    const r = rFn(a, i);
    px[i] = Math.cos(a) * r;
    pz[i] = Math.sin(a) * r;
  }
  return finish(px, pz);
}

// A circle at `ref`'s bearings.
export const circleLike = (ref, R) => planLike(ref, () => R);

// An ellipse at `ref`'s bearings. Used for the tube crimp, where the section
// squashes in depth but not in width.
export const ellipseLike = (ref, a, b) => planLike(ref, (t) => {
  const c = Math.cos(t), s = Math.sin(t);
  return (a * b) / Math.hypot(b * c, a * s);
});

// Rebuild the plan record (positions, perimeter, arc length, outward normals)
// after we have moved the points. Same contract as geo.js's own plans.
function finish(px, pz) {
  const n = px.length;
  const out = {
    count: n, perim: 0,
    x: px, z: pz,
    nx: new Float64Array(n), nz: new Float64Array(n), s: new Float64Array(n),
  };
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    out.perim += Math.hypot(px[j] - px[i], pz[j] - pz[i]);
    out.s[i] = i === 0 ? 0 : out.s[i - 1] + Math.hypot(px[i] - px[i - 1], pz[i] - pz[i - 1]);
  }
  for (let i = 0; i < n; i++) {
    const a1 = (i + 1) % n, a0 = (i - 1 + n) % n;
    const dx = out.x[a1] - out.x[a0], dz = out.z[a1] - out.z[a0];
    const L = Math.hypot(dx, dz) || 1;
    out.nx[i] = dz / L; out.nz[i] = -dx / L;
  }
  return out;
}

// A fluted cylinder plan: the knurl on a pump collar, a dropper skirt and a jar
// lid. `n` flutes of `depth`, cosine-profiled so the ribs are rounded rather
// than sawtoothed - a real knurl is rolled, not cut, and rolled ribs are round.
export function planFlute(R, n, depth, seg) {
  const px = new Float64Array(seg), pz = new Float64Array(seg);
  for (let i = 0; i < seg; i++) {
    const a = (i / seg) * TAU;
    const r = R - depth * 0.5 * (1 - Math.cos(n * a));
    px[i] = Math.cos(a) * r; pz[i] = Math.sin(a) * r;
  }
  return finish(px, pz);
}

// ---------------------------------------------------------------------------
// sweepMorph
// ---------------------------------------------------------------------------
// profile rows: { y, t, s, off, dup }
//   t    0 = plan A, 1 = plan B
//   s    uniform scale of the blended plan
//   off  inward offset along the blended plan's outward normal
//   dup  duplicate this row to split normal averaging and make a hard edge.
//        NEVER on the first or last row: the duplicate's only neighbours are the
//        zero-area faces between the pair, so those vertices get a zero normal
//        and shade as a flickering zipper (studio lesson, 2026-08-03).
//
// opts: { capStart, capEnd, invert, uPlan }
//   uPlan  which plan's arc length drives u ('a' default, or 'b'). The wrapped
//          label is printed on whichever section is the BODY. On a bottle that
//          is plan A (the rounded rect, morphing up to a neck circle); on the
//          squeeze tube it is plan B (the stadium, morphing DOWN to a neck), and
//          the two perimeters differ by 32% there.
export function sweepMorph(planA, planB, profile, opts = {}) {
  const { capStart = false, capEnd = false, invert = false, uPlan = 'a' } = opts;
  const N = planA.count;
  // Which plan's arc length drives u. The wrapped label is printed on whichever
  // section the BODY is, and on the squeeze tube that is plan B - getting this
  // wrong scales the print by the ratio of the two perimeters.
  const uSrc = uPlan === 'b' ? planB : planA;
  const rows = [];
  profile.forEach((r, i) => {
    rows.push(r);
    if (r.dup && i > 0 && i < profile.length - 1) rows.push(r);
  });
  const R = rows.length;

  const pos = new Float32Array(N * R * 3);
  const uv = new Float32Array(N * R * 2);

  // v accumulates real arc length up the swept profile, measured on the widest
  // point of the section, so the label's aspect is right.
  const vAt = [0];
  const radAt = (row) => {
    const t = row.t ?? 0, s = row.s ?? 1, off = row.off ?? 0;
    const x = (planA.x[0] * (1 - t) + planB.x[0] * t) * s;
    const z = (planA.z[0] * (1 - t) + planB.z[0] * t) * s;
    return Math.hypot(x, z) - off;
  };
  for (let j = 1; j < R; j++) {
    vAt.push(vAt[j - 1] + Math.hypot(radAt(rows[j]) - radAt(rows[j - 1]), rows[j].y - rows[j - 1].y));
  }

  for (let j = 0; j < R; j++) {
    const row = rows[j];
    const t = row.t ?? 0, s = row.s ?? 1, off = row.off ?? 0;
    for (let i = 0; i < N; i++) {
      const bx = planA.x[i] * (1 - t) + planB.x[i] * t;
      const bz = planA.z[i] * (1 - t) + planB.z[i] * t;
      const bnx = planA.nx[i] * (1 - t) + planB.nx[i] * t;
      const bnz = planA.nz[i] * (1 - t) + planB.nz[i] * t;
      const nl = Math.hypot(bnx, bnz) || 1;
      const x = bx * s - (bnx / nl) * off;
      const z = bz * s - (bnz / nl) * off;
      const o = (j * N + i) * 3;
      pos[o] = mm(x); pos[o + 1] = mm(row.y); pos[o + 2] = mm(z);
      const u = (j * N + i) * 2;
      uv[u] = uSrc.s[i] * 0.1;
      uv[u + 1] = vAt[j] * 0.1;
    }
  }

  // Winding depends on which way the profile runs. Derive it rather than assume
  // it: a base authored bottom-up and a lid authored top-down get opposite
  // normals from the same index order, and getting it wrong does not look like a
  // winding bug - with FrontSide materials the shell just goes invisible from
  // outside and you see through to whatever is inside.
  const ascending = rows[R - 1].y >= rows[0].y;
  const outward = (ascending !== invert);
  const idx = [];
  for (let j = 0; j < R - 1; j++) {
    for (let i = 0; i < N; i++) {
      const i1 = (i + 1) % N;
      const a = j * N + i, b = j * N + i1, c = (j + 1) * N + i1, d = (j + 1) * N + i;
      if (outward) idx.push(a, d, c, a, c, b); else idx.push(a, b, c, a, c, d);
    }
  }

  let posF = pos, uvF = uv;
  const extra = (capStart ? 1 : 0) + (capEnd ? 1 : 0);
  if (extra) {
    posF = new Float32Array(pos.length + extra * 3); posF.set(pos);
    uvF = new Float32Array(uv.length + extra * 2); uvF.set(uv);
    let w = 0;
    const cap = (rowIdx, dir) => {
      const base = pos.length / 3 + w; w++;
      let sx = 0, sy = 0, sz = 0;
      for (let i = 0; i < N; i++) {
        const o = (rowIdx * N + i) * 3;
        sx += pos[o]; sy += pos[o + 1]; sz += pos[o + 2];
      }
      posF[base * 3] = sx / N; posF[base * 3 + 1] = sy / N; posF[base * 3 + 2] = sz / N;
      uvF[base * 2] = 0; uvF[base * 2 + 1] = vAt[rowIdx] * 0.1;
      for (let i = 0; i < N; i++) {
        const i1 = (i + 1) % N;
        const a = rowIdx * N + i, b = rowIdx * N + i1;
        if (dir === 'up') idx.push(base, b, a); else idx.push(base, a, b);
      }
    };
    if (capStart) cap(0, capStart);
    if (capEnd) cap(R - 1, capEnd);
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(posF, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uvF, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  g.userData.profileLen = vAt[R - 1];
  g.userData.perim = uSrc.perim;
  return g;
}

// ---------------------------------------------------------------------------
// the shared bottle body
// ---------------------------------------------------------------------------
// Three of the five products are the same object with different numbers: a
// straight-sided rounded-rect prism, filleted at the base, rolled into a round
// neck at the shoulder. That is what the measurement pass found - the width
// profile of all four reference SKUs is flat 1.000 at every station between the
// corner radii, so there is no taper and no waisting to model.
//
// Returns the geometry plus the numbers the label needs, so the texture is laid
// out on the surface's own parameterisation instead of on a guess.
export function bottleBody(spec, q) {
  const { W, D, bodyH, shoulderH, neckDia, neckH } = spec;
  const r = W * spec.rFrac;
  const seg = q.planSeg;
  const baseR = Math.min(2.6, D * 0.10);

  const plan = GEO.planRoundedRect(W / 2, D / 2, r, seg);
  const neck = circleLike(plan, neckDia / 2);

  const rows = [];
  // Base fillet: a quarter round from the underside out to the full section.
  // Not a chamfer - a blow-moulded bottle has a radius here and it is the first
  // thing the low kick light finds.
  const NB = 5;
  for (let i = 0; i <= NB; i++) {
    const a = (i / NB) * (Math.PI / 2);
    rows.push({ y: baseR * (1 - Math.cos(a)), t: 0, off: baseR * (1 - Math.sin(a)) });
  }
  // Straight run. Subdivided rather than left as two rows: this is where the
  // label lives and where the tall narrow key panel's falloff has to be resolved
  // into a gradient, and a long thin quad interpolates that across its whole
  // length and prints its own tessellation.
  const straightTop = bodyH - shoulderH;
  const NS = 16;
  for (let i = 1; i <= NS; i++) rows.push({ y: baseR + (straightTop - baseR) * (i / NS), t: 0, off: 0 });

  // Shoulder: the section morphs to the neck circle while the profile turns over.
  // Both happen on the same rows, which is what makes it one continuous surface.
  const NSH = 12;
  for (let i = 1; i <= NSH; i++) {
    const u = i / NSH;
    // Ease the section change so it starts flat against the body and arrives
    // perpendicular at the neck; a linear morph creases visibly at both ends.
    const t = u * u * (3 - 2 * u);
    const y = straightTop + shoulderH * Math.sin((u * Math.PI) / 2);
    rows.push({ y, t, off: 0 });
  }
  // Neck: straight, and a hard edge where it meets the shoulder because a real
  // bottle has a moulded step there that the closure seats against.
  rows[rows.length - 1].dup = true;
  for (let i = 1; i <= 2; i++) rows.push({ y: bodyH + neckH * (i / 2), t: 1, off: 0 });

  const g = sweepMorph(plan, neck, rows, { capStart: 'down', capEnd: 'up' });
  return {
    geometry: g,
    plan,
    r,
    profileLen: g.userData.profileLen,
    perim: plan.perim,
    W, D, bodyH,
  };
}

// ---------------------------------------------------------------------------
// lathes
// ---------------------------------------------------------------------------
// A closure is a turned part, so a lathe is the honest way to build one. Note
// the studio finding that a CONCENTRIC normal map on a lathe unwraps into radial
// spokes - a turned crown is nearly smooth and the right answer is no normal map
// at all, which is why nothing here asks for one.
export function lathe(pts, seg, opts = {}) {
  const v = pts.map(([x, y]) => new THREE.Vector2(Math.max(1e-4, mm(x)), mm(y)));
  const g = new THREE.LatheGeometry(v, seg, opts.phiStart || 0, opts.phiLength || TAU);
  return g;
}

// A fluted (knurled) ring: the grip band on a pump collar, a dropper skirt and a
// jar lid. Built as a loft over a fluted plan so the ribs are real geometry and
// survive a macro, rather than a normal map that vanishes at a grazing angle.
export function fluteRing(R, h, n, depth, seg, opts = {}) {
  const { y0 = 0, chamfer = 0.35, taper = 1 } = opts;
  const plan = planFlute(R, n, depth, seg);
  const rows = [
    { y: y0, s: (R - chamfer) / R },
    { y: y0 + chamfer, s: 1, dup: true },
    { y: y0 + h - chamfer, s: taper, dup: true },
    { y: y0 + h, s: taper * ((R - chamfer) / R) },
  ];
  return sweepMorph(plan, plan, rows, {
    capStart: opts.capStart || false, capEnd: opts.capEnd || false,
  });
}

// ---------------------------------------------------------------------------
// the squeeze tube
// ---------------------------------------------------------------------------
// Section is a stadium (a rounded rect whose corner radius is half its depth),
// which is what a real extruded tube is. The measured Summer Fridays profile has
// the CRIMP as the widest section and the base at 0.66 of it, falling
// monotonically - so this tapers downward, not upward.
//
// The crimp itself is the section morphing to a flat: the depth collapses to the
// seal thickness while the width holds. That is exactly what sweepMorph's plan B
// is for.
export function squeezeTube(spec, q) {
  const { W, D, bodyH, crimpH, crimpT, taperAtBase, neckDia } = spec;
  const seg = q.planSeg;
  const plan = GEO.planRoundedRect(W / 2, D / 2, D / 2, seg);
  const flat = ellipseLike(plan, W / 2, crimpT / 2);
  const neck = circleLike(plan, neckDia / 2);

  // The sweep runs UPWARD from the neck (which is at the BOTTOM, because this
  // tube stands on its cap) to the crimp. Plan A is the neck circle and plan B
  // is the tube's stadium section, so t runs 0 -> 1 up the shoulder.
  //
  // `s` has to be continuous across the shoulder/body join or the tube pinches
  // in by a third one row above the neck. At the neck it must be 1.0, so the
  // neck comes out at its stated diameter; by the top of the shoulder it has
  // reached taperAtBase, which is where the body's own taper picks it up.
  const rows = [];
  const shoulderH = 9.0;
  const NSH = 10;
  for (let i = 0; i <= NSH; i++) {
    const u = i / NSH;
    const e = u * u * (3 - 2 * u);
    rows.push({ y: shoulderH * u, t: e, s: 1 + (taperAtBase - 1) * e, off: 0 });
  }
  const NS = 18;
  for (let i = 1; i <= NS; i++) {
    const u = i / NS;
    const y = shoulderH + (bodyH - shoulderH) * u;
    // The measured taper, as a uniform scale of the section: 0.66 at the base
    // rising to 1.00 at the crimp, which is the direction the Summer Fridays
    // plate actually measures (the crimp is the widest part of a tube).
    const s = taperAtBase + (1 - taperAtBase) * u;
    rows.push({ y, t: 1, s, off: 0 });
  }
  const bodyRows = rows.map((r) => ({ ...r }));
  // u must run on the STADIUM's arc length, not the neck circle's: the label is
  // printed on the body, and the two perimeters differ by 32% here.
  const bodyGeo = sweepMorph(neck, plan, bodyRows, { capStart: 'down', uPlan: 'b' });

  // --- crimp ----------------------------------------------------------------
  // A separate sweep because it blends between a DIFFERENT pair of plans. The
  // two meet exactly at y = bodyH with the same section, so the join is
  // invisible and neither surface has to know about the other's plan B.
  const crimpRows = [{ y: bodyH, t: 0, s: 1, off: 0 }];
  const NC = 7;
  for (let i = 1; i <= NC; i++) {
    const u = i / NC;
    crimpRows.push({ y: bodyH + crimpH * 0.62 * u, t: u * u * (3 - 2 * u), s: 1, off: 0 });
  }
  // The sealed flange above the squash: parallel-sided, and a hard edge where it
  // starts, because a heat seal is a pressed step and not a curve.
  crimpRows[crimpRows.length - 1].dup = true;
  crimpRows.push({ y: bodyH + crimpH, t: 1, s: 1, off: 0 });
  const crimpGeo = sweepMorph(plan, flat, crimpRows, { capEnd: 'up' });

  return { bodyGeo, crimpGeo, plan, profileLen: bodyGeo.userData.profileLen, perim: plan.perim };
}

// ---------------------------------------------------------------------------
// flat plates: the spatula, the zip pull, the leather tab
// ---------------------------------------------------------------------------
// A plate is a plan swept a short way in y with a rolled edge at both faces, so
// it has a real thickness with a radius on it. A box with a bevel reads as a
// box; a plate with a rolled edge reads as moulded.
export function plate(plan, thick, seg = 5) {
  const r = thick / 2;
  const rows = [];
  for (let i = 0; i <= seg; i++) {
    const a = (i / seg) * (Math.PI / 2);
    rows.push({ y: r * (1 - Math.cos(a)), t: 0, off: r * (1 - Math.sin(a)) });
  }
  for (let i = 1; i <= seg; i++) {
    const a = (i / seg) * (Math.PI / 2);
    rows.push({ y: r + r * Math.sin(a), t: 0, off: r * (1 - Math.cos(a)) });
  }
  return sweepMorph(plan, plan, rows, { capStart: 'down', capEnd: 'up' });
}

// The spatula's outline: a narrow handle blending into a wide paddle. Built from
// a signed distance field because that is what gives a real blend between the
// two rather than a step, and geo.js already has the machinery.
export function spatulaPlan(spec, seg) {
  const { L, W, bladeL, bladeW } = spec;
  const handleL = L - bladeL;
  // The handle's centre is derived from the OVERALL length so the two boxes
  // actually meet. Placed at -handleL/2 they stop 10 mm short of the blade, and
  // planFromSDF ray-casts outward from the centre so it finds only the first
  // crossing: the paddle silently vanished and the part measured 49 mm instead
  // of 74. Two solids that are meant to be one part have to overlap.
  return GEO.planFromSDF((x, z) => {
    const handle = GEO.sdRoundBox2(x, z, 0, -L / 2 + handleL / 2, W / 2, handleL / 2, W / 2 - 0.2);
    const blade = GEO.sdRoundBox2(x, z, 0, L / 2 - bladeL / 2, bladeW / 2, bladeL / 2, bladeW / 2 - 0.2);
    return GEO.smin(handle, blade, 5.5);
  }, seg, [0, 0], L);
}

// ---------------------------------------------------------------------------
// the zip
// ---------------------------------------------------------------------------
// Teeth are real geometry, instanced along a path. A zip is the single most
// recognisable piece of hardware on a bag and a normal-mapped stripe does not
// survive the macro that an "open the bag" interaction invites.
//
// Each tooth is a rounded wedge: wide at the tape, narrowing to a nose, with the
// nose rolled. Real moulded zip teeth interlock, so alternate teeth are offset
// by half a pitch across the gap and the two rows mesh where the zip is closed.
export function toothGeometry(spec, q) {
  const { toothL, toothW, toothH } = spec;
  const seg = Math.max(20, Math.floor(q.planSeg / 5) * 4);
  const plan = GEO.planRoundedRect(toothW / 2, toothL / 2, toothW * 0.34, seg);
  const rows = [];
  const r = toothH * 0.34;
  const NR = 4;
  for (let i = 0; i <= NR; i++) {
    const a = (i / NR) * (Math.PI / 2);
    rows.push({ y: r * (1 - Math.cos(a)), t: 0, s: 0.72 + 0.28 * Math.sin(a), off: 0 });
  }
  rows.push({ y: toothH - r, t: 0, s: 1, off: 0 });
  for (let i = 1; i <= NR; i++) {
    const a = (i / NR) * (Math.PI / 2);
    rows.push({ y: toothH - r + r * Math.sin(a), t: 0, s: 1 - 0.30 * (1 - Math.cos(a)), off: 0 });
  }
  return sweepMorph(plan, plan, rows, { capStart: 'down', capEnd: 'up' });
}

// ---------------------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------------------
export function roundedBoxGeo(w, h, d, rPlan, rEdge, seg = 40, rows = 5) {
  return GEO.roundedBox(w, h, d, rPlan, rEdge, seg, rows);
}

// Count triangles off the scene graph. renderer.info.render describes the LAST
// pass, and with a composer attached that is a fullscreen quad, so the whole
// product reports as one triangle (studio lesson, 2026-08-03).
export function countTriangles(root) {
  let tris = 0, meshes = 0;
  root.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    meshes++;
    const g = o.geometry;
    const n = g.index ? g.index.count : (g.attributes.position ? g.attributes.position.count : 0);
    tris += (n / 3) * (o.isInstancedMesh ? o.count : 1);
  });
  return { tris: Math.round(tris), meshes };
}
