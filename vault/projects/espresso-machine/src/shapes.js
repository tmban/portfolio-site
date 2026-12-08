// Machine-specific surface builders, layered on the studio kernel in geo.js.
//
// geo.js stays product-agnostic (plan curves, SDF outlines, height shells,
// lofts, superellipsoids). What lives here is the handful of forms this object
// needs that the kernel does not already have:
//
//   planChamfered   a CHAMFERED rectangle, not a rounded one. The 45 degree cut
//                   at the two front corners is what makes the fascia read as a
//                   faceted panel rather than a curved one, and no amount of
//                   corner radius substitutes for it.
//   loftRows        a loft where EVERY ROW CARRIES ITS OWN PLAN CURVE. The body
//                   is a stepped C in side elevation, so its cross-section
//                   changes shape with height rather than just scaling. The
//                   kernel's loft() scales or insets one fixed plan, which
//                   cannot produce a front recess.
//   fasciaSurface   a genuinely DOUBLY CURVED panel: it tilts back about x, bows
//                   forward at the centre across its width, AND curves through
//                   its own height, with a scalloped lower edge. Flat-plate-plus-
//                   rim-treatment is the documented failure mode for this class
//                   of surface (studio lesson, 2026-08-04) and the reason the
//                   previous project closed disputed.
//
// Inputs are in millimetres; mm() converts to world units (cm) at the end.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mm } from './params.js';
import { faceY, smoothstep } from './geo.js';

// ---------------------------------------------------------------------------
// chamfered plan
// ---------------------------------------------------------------------------
// A rectangle whose two FRONT corners are cut at 45 degrees. `front` is the z of
// the front face, so the same routine serves every row of the body: the recess
// rows simply pass a smaller front.
//
// Returned in the kernel's plan-record shape so loft/heightShell/planToPath all
// accept it unchanged.
// A NOTE ON PARAMETERISATION, because this is the whole reason the outline is
// not simply resampled by arc length.
//
// Every row of the body gets its own plan, and those plans are DIFFERENT shapes:
// the front moves back through the recess and the chamfer grows and shrinks with
// it. If each row is resampled by arc length independently, vertex i lands on a
// different feature from one row to the next - a third of the way along the
// chamfer facet in one row, on the corner arc in the row above. The quads
// between them come out skewed, and every hard edge on the machine renders as a
// SAWTOOTH running up it. That is what the chamfer return read as at macro
// range, and it survived a wrong diagnosis (shadow aliasing) and a full round of
// bias tuning before a raycast put the hits on the body's chamfer facet.
//
// The fix is a FIXED POINT BUDGET PER SEGMENT: each of the eight corners gets
// the same number of points in every row, and so does each of the eight runs
// between them. Index i is then always the same topological place on the
// outline, whatever the row's shape, and the surface between rows is quads
// rather than shears. Degenerate segments (a zero-width chamfer on a recess row)
// still spend their budget, on coincident points - which is exactly what keeps
// the correspondence intact across the rows where the chamfer opens up.
export function planChamfered(halfW, back, front, chamfer, rearR, cornerR, seg) {
  const c = Math.max(0, Math.min(chamfer, halfW - 1, (front - back) - 1));
  // Corner list, clockwise from the front-right chamfer, in (x, z).
  const corners = [
    [halfW - c, front, cornerR], [halfW, front - c, cornerR],
    [halfW, back + rearR, rearR], [halfW - rearR, back, rearR],
    [-halfW + rearR, back, rearR], [-halfW, back + rearR, rearR],
    [-halfW, front - c, cornerR], [-halfW + c, front, cornerR],
  ];
  // Fixed budget: every row spends the same points in the same places.
  const N = corners.length;                        // 8
  const per = Math.max(6, Math.floor(seg / N));    // points per corner+run pair
  const cornerPts = Math.max(2, Math.round(per * 0.38));
  const runPts = Math.max(1, per - cornerPts);

  // Where each corner's arc starts and ends, given the neighbouring corners.
  const arcs = corners.map(([x, z, r], i) => {
    const p = corners[(i - 1 + N) % N];
    const n = corners[(i + 1) % N];
    const dIn = len2(x - p[0], z - p[1]), dOut = len2(n[0] - x, n[1] - z);
    const rr = Math.min(r, dIn * 0.49, dOut * 0.49);
    if (rr < 1e-6) return { a: [x, z], k: [x, z], b: [x, z] };
    const inDir = norm2(x - p[0], z - p[1]);
    const outDir = norm2(n[0] - x, n[1] - z);
    return {
      a: [x - inDir[0] * rr, z - inDir[1] * rr],
      k: [x, z],
      b: [x + outDir[0] * rr, z + outDir[1] * rr],
    };
  });

  const px = new Float64Array(seg), pz = new Float64Array(seg);
  let w = 0;
  for (let i = 0; i < N && w < seg; i++) {
    const A = arcs[i];
    // Corner arc: a quadratic bezier through the corner point. Tangent-continuous
    // with the straights either side, which is all a 4 mm break needs.
    for (let k = 0; k < cornerPts && w < seg; k++, w++) {
      const t = cornerPts === 1 ? 0.5 : k / (cornerPts - 1);
      const mt = 1 - t;
      px[w] = mt * mt * A.a[0] + 2 * mt * t * A.k[0] + t * t * A.b[0];
      pz[w] = mt * mt * A.a[1] + 2 * mt * t * A.k[1] + t * t * A.b[1];
    }
    // Straight run from this corner's exit to the next corner's entry.
    const B = arcs[(i + 1) % N];
    for (let k = 1; k <= runPts && w < seg; k++, w++) {
      const t = k / (runPts + 1);
      px[w] = A.b[0] + (B.a[0] - A.b[0]) * t;
      pz[w] = A.b[1] + (B.a[1] - A.b[1]) * t;
    }
  }
  // Any remainder from the integer division goes on the last run rather than
  // being dropped, so every row really does have `seg` points.
  for (; w < seg; w++) { px[w] = px[w - 1]; pz[w] = pz[w - 1]; }

  return finishPlanXZ(px, pz, seg);
}

// Build the kernel's plan record from an already-parameterised point list.
// Deliberately does NOT resample: the parameterisation above is the point.
function finishPlanXZ(px, pz, seg) {
  const out = {
    count: seg, perim: 0,
    x: new Float64Array(seg), z: new Float64Array(seg),
    nx: new Float64Array(seg), nz: new Float64Array(seg), s: new Float64Array(seg),
  };
  out.x.set(px); out.z.set(pz);
  for (let i = 0; i < seg; i++) {
    const j = (i + 1) % seg;
    out.perim += Math.hypot(px[j] - px[i], pz[j] - pz[i]);
    out.s[i] = i === 0 ? 0 : out.s[i - 1] + Math.hypot(px[i] - px[i - 1], pz[i] - pz[i - 1]);
  }
  for (let i = 0; i < seg; i++) {
    // Skip over coincident neighbours when differencing the tangent, or a
    // degenerate segment hands back a zero-length normal.
    let a1 = (i + 1) % seg, a0 = (i - 1 + seg) % seg, guard = 0;
    while (guard++ < seg && Math.hypot(out.x[a1] - out.x[a0], out.z[a1] - out.z[a0]) < 1e-9) {
      a1 = (a1 + 1) % seg; a0 = (a0 - 1 + seg) % seg;
    }
    const dx = out.x[a1] - out.x[a0], dz = out.z[a1] - out.z[a0];
    const L = Math.hypot(dx, dz) || 1;
    out.nx[i] = dz / L;
    out.nz[i] = -dx / L;
  }
  return out;
}

function norm2(x, z) { const l = Math.hypot(x, z) || 1; return [x / l, z / l]; }
function len2(x, z) { return Math.hypot(x, z); }

// Resample a closed polyline to `seg` points evenly spaced by arc length, and
// build the kernel's plan record. Uneven spacing shows as banding under a
// highlight, which on a 310 mm brushed panel is the first thing that reads wrong.
function resample(poly, seg) {
  const N = poly.length;
  const cum = new Float64Array(N + 1);
  for (let i = 0; i < N; i++) {
    const j = (i + 1) % N;
    cum[i + 1] = cum[i] + Math.hypot(poly[j][0] - poly[i][0], poly[j][1] - poly[i][1]);
  }
  const perim = cum[N];
  const out = {
    count: seg, perim,
    x: new Float64Array(seg), z: new Float64Array(seg),
    nx: new Float64Array(seg), nz: new Float64Array(seg), s: new Float64Array(seg),
  };
  let k = 0;
  for (let i = 0; i < seg; i++) {
    const target = (i / seg) * perim;
    while (k < N - 1 && cum[k + 1] < target) k++;
    const span = cum[k + 1] - cum[k];
    const f = span > 1e-12 ? (target - cum[k]) / span : 0;
    const j = (k + 1) % N;
    out.x[i] = poly[k][0] + (poly[j][0] - poly[k][0]) * f;
    out.z[i] = poly[k][1] + (poly[j][1] - poly[k][1]) * f;
    out.s[i] = target;
  }
  for (let i = 0; i < seg; i++) {
    const a1 = (i + 1) % seg, a0 = (i - 1 + seg) % seg;
    const dx = out.x[a1] - out.x[a0], dz = out.z[a1] - out.z[a0];
    const L = Math.hypot(dx, dz) || 1;
    out.nx[i] = dz / L;
    out.nz[i] = -dx / L;
  }
  return out;
}

// ---------------------------------------------------------------------------
// loftRows: a loft where every row carries its own plan curve
// ---------------------------------------------------------------------------
// rows: [{ plan, y }, ...] ascending in y. All plans must have the same count.
// Caps the two ends. This is what makes the stepped C possible: the front of the
// plan moves with height, so the recess is part of ONE continuous surface rather
// than a notch cut into a box afterwards.
export function loftRows(rows, opts = {}) {
  const { capStart = true, capEnd = true, uvScale = 0.06, faceOut = true, capRings = 4 } = opts;

  // A CAP IS NOT A FAN. Closing a 310 x 198 mm deck with a single triangle fan
  // from its centroid gives ~270 triangles that are each nearly 200 mm long and
  // a couple of millimetres wide at the rim. Their vertex normals interpolate
  // across that whole length, the anisotropic tangent frame degenerates at the
  // shared pole, and the entire top deck renders as a granular speckle.
  //
  // A raycast is what settled it: only ONE surface was hit, so it was never
  // z-fighting between the ribs and the deck, which is what two rounds of
  // sinking the ribs assumed. The cap gets concentric rings instead, shrinking
  // toward the centre, so the face is quads everywhere except a small fan at the
  // very middle. Same lesson as the earbuds' backdrop and the console's pole
  // sub-rings: subdivide any large surface that sits under a falloff.
  if (capRings > 0 && (capStart || capEnd)) {
    const shrunk = (plan, u) => {
      let cx = 0, cz = 0;
      for (let i = 0; i < plan.count; i++) { cx += plan.x[i]; cz += plan.z[i]; }
      cx /= plan.count; cz /= plan.count;
      const out = {
        count: plan.count, perim: plan.perim * u,
        x: new Float64Array(plan.count), z: new Float64Array(plan.count),
        nx: plan.nx, nz: plan.nz, s: plan.s,
      };
      for (let i = 0; i < plan.count; i++) {
        out.x[i] = cx + (plan.x[i] - cx) * u;
        out.z[i] = cz + (plan.z[i] - cz) * u;
      }
      return out;
    };
    const extraTop = [], extraBot = [];
    for (let k = 1; k <= capRings; k++) {
      const u = Math.pow(1 - k / (capRings + 1), 1.25);
      if (capEnd) extraTop.push({ y: rows[rows.length - 1].y, plan: shrunk(rows[rows.length - 1].plan, u) });
      if (capStart) extraBot.unshift({ y: rows[0].y, plan: shrunk(rows[0].plan, u) });
    }
    rows = extraBot.concat(rows, extraTop);
  }

  const R = rows.length, N = rows[0].plan.count;
  const pos = new Float32Array((R * N + 2) * 3);
  const uv = new Float32Array((R * N + 2) * 2);

  // v runs by real arc length up the surface, not by row index. Rows are not
  // evenly spaced (the recess wall is 116 mm of one row pair, the brow 14 mm of
  // another) and an index-based v stretches every map across the tall spans.
  const vAt = [0];
  for (let j = 1; j < R; j++) {
    const a = rows[j - 1], b = rows[j];
    vAt.push(vAt[j - 1] + Math.hypot(b.plan.x[0] - a.plan.x[0], b.plan.z[0] - a.plan.z[0], b.y - a.y));
  }

  for (let j = 0; j < R; j++) {
    const { plan, y } = rows[j];
    for (let i = 0; i < N; i++) {
      const o = (j * N + i) * 3;
      pos[o] = mm(plan.x[i]); pos[o + 1] = mm(y); pos[o + 2] = mm(plan.z[i]);
      const t = (j * N + i) * 2;
      uv[t] = plan.s[i] * uvScale;
      uv[t + 1] = vAt[j] * uvScale;
    }
  }

  const idx = [];
  for (let j = 0; j < R - 1; j++) {
    for (let i = 0; i < N; i++) {
      const i1 = (i + 1) % N;
      const a = j * N + i, b = j * N + i1, c = (j + 1) * N + i1, d = (j + 1) * N + i;
      idx.push(a, d, c, a, c, b);
    }
  }

  let n = R * N;
  const cap = (row, dir) => {
    const base = n++;
    let sx = 0, sy = 0, sz = 0;
    for (let i = 0; i < N; i++) {
      const o = (row * N + i) * 3;
      sx += pos[o]; sy += pos[o + 1]; sz += pos[o + 2];
    }
    pos[base * 3] = sx / N; pos[base * 3 + 1] = sy / N; pos[base * 3 + 2] = sz / N;
    uv[base * 2] = 0; uv[base * 2 + 1] = vAt[row] * uvScale;
    for (let i = 0; i < N; i++) {
      const i1 = (i + 1) % N;
      const a = row * N + i, b = row * N + i1;
      if (dir > 0) idx.push(base, b, a); else idx.push(base, a, b);
    }
  };
  if (capStart) cap(0, -1);
  if (capEnd) cap(R - 1, 1);

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos.subarray(0, n * 3), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv.subarray(0, n * 2), 2));
  g.setIndex(idx);
  g.computeVertexNormals();

  // MEASURE, DO NOT ASSUME. Whether this index order faces outward depends on
  // which way round the plan curve was authored, and getting it wrong does not
  // look like a winding bug: with FrontSide materials the shell simply becomes
  // invisible from outside and you see straight through it to whatever is
  // inside, which reads as "there is a dark panel stuck on the side of the
  // product". Two of four hand-written index buffers shipped inside out on the
  // earbuds build for exactly this reason.
  //
  // The test is lateral, not vertical: faceY() cannot judge a closed vertical
  // sweep, because its up-facing and down-facing halves cancel. Dot each face
  // normal against its own offset from the axis instead.
  return faceOut ? faceOutward(g) : faceY(g, -1);
}

// Flip a closed vertical sweep's winding if its normals point inward. Samples
// the whole index buffer and votes, so one bad face cannot swing it.
export function faceOutward(g) {
  const pos = g.getAttribute('position'), nrm = g.getAttribute('normal');
  let cx = 0, cz = 0;
  for (let i = 0; i < pos.count; i++) { cx += pos.getX(i); cz += pos.getZ(i); }
  cx /= pos.count; cz /= pos.count;
  let vote = 0;
  for (let i = 0; i < pos.count; i++) {
    const dx = pos.getX(i) - cx, dz = pos.getZ(i) - cz;
    const L = Math.hypot(dx, dz);
    if (L < 1e-6) continue;
    vote += (nrm.getX(i) * dx + nrm.getZ(i) * dz) / L;
  }
  if (vote < 0) {
    const idx = g.getIndex().array;
    for (let i = 0; i < idx.length; i += 3) {
      const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t;
    }
    g.getIndex().needsUpdate = true;
    g.computeVertexNormals();
  }
  return g;
}

// ---------------------------------------------------------------------------
// fasciaSurface: the doubly curved control panel
// ---------------------------------------------------------------------------
// Returns { geo, at(x, v) } where at() gives the panel's own surface point and
// normal at a plan x and a down-panel parameter v. EVERY cap, lens and bezel on
// this panel is placed through at(), never by a typed height - the previous
// project typed them and put the whole face 17 mm below the surface it was meant
// to sit in.
//
// The curvature is real and in two independent directions:
//   across x   the panel bows FORWARD at the centre by P.fasciaBow, and rolls
//              off harder over each chamfer return
//   down v     the surface is an arc, not a chord: the top rolls back into the
//              deck rather than meeting it at a crease
// That is what makes it doubly curved. A tilt alone is a developable surface and
// reads as a flat plate however it is angled.
export function fasciaSurface(P, q) {
  const NU = Math.max(64, q.plan >> 1), NV = 18;
  const halfW = P.fasciaHalfW;

  // How far down the panel runs at a given x. The lower edge DIPS at the centre
  // and lifts over the chamfers - a real edge curve, and one of the eight
  // identity features. Reading it as a shadow and building a straight edge is
  // exactly the kind of miss that reads as "close but wrong".
  const vLen = (x) => {
    const t = Math.abs(x) / halfW;
    return 1 + (P.fasciaScallop / 60) * (1 - t * t) - (P.fasciaScallopLift / 60) * smoothstep(0.72, 1.0, t);
  };

  // Forward bow across the width, plus the extra roll-off at the chamfer returns.
  const bow = (x) => {
    const t = Math.abs(x) / halfW;
    return P.fasciaBow * (1 - t * t) - P.fasciaRoll * smoothstep(0.74, 1.0, t);
  };

  // Chord from the top edge to the bottom edge, then arched off it.
  const dz = P.fasciaBotZ - P.fasciaTopZ, dy = P.fasciaBotY - P.fasciaTopY;
  const chord = Math.hypot(dz, dy);
  // Unit normal of the chord in the zy plane, pointing forward and up.
  const nz = -dy / chord, ny = dz / chord;

  const at = (x, v) => {
    const vv = v * vLen(x);
    const z0 = P.fasciaTopZ + dz * vv;
    const y0 = P.fasciaTopY + dy * vv;
    // Arc through the panel's own height: zero at both ends, maximum mid-panel.
    const arch = P.fasciaBow * 0.42 * Math.sin(Math.PI * Math.min(1, Math.max(0, vv)));
    const out = bow(x) + arch;
    return {
      x, y: y0 + ny * out, z: z0 + nz * out,
      // Surface normal, differenced off the surface itself rather than assumed
      // from the tilt. With a bow in both directions the tilt normal is wrong
      // everywhere except dead centre.
      n: null,
    };
  };

  const pos = [], uv = [], idx = [];
  for (let j = 0; j <= NV; j++) {
    const v = j / NV;
    for (let i = 0; i <= NU; i++) {
      const x = -halfW + (2 * halfW) * (i / NU);
      const p = at(x, v);
      pos.push(mm(p.x), mm(p.y), mm(p.z));
      uv.push((i / NU) * (2 * halfW) * 0.06, v * 0.06 * chord);
    }
  }
  for (let j = 0; j < NV; j++) {
    for (let i = 0; i < NU; i++) {
      const a = j * (NU + 1) + i, b = a + 1, c = a + NU + 2, d = a + NU + 1;
      idx.push(a, d, c, a, c, b);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();

  // Give the panel real thickness by shelling it backward.
  //
  // The offset uses the ANALYTIC normal of the surface, not computeVertexNormals'
  // per-vertex one. At the boundary a vertex normal is averaged from fewer faces
  // than an interior one, so it skews - and shelling along it makes the back
  // sheet's edge wobble in and out row by row. That rendered as a SERRATED edge
  // all down the fascia's chamfer return, which at macro range is the first
  // thing the eye lands on. Analytic normals are smooth by construction.
  const back = g.clone();
  const bp = back.getAttribute('position');
  for (let j = 0, i2 = 0; j <= NV; j++) {
    for (let i = 0; i <= NU; i++, i2++) {
      const x = -halfW + (2 * halfW) * (i / NU);
      const n = analyticNormal(at, x, j / NV, halfW);
      bp.setXYZ(i2,
        bp.getX(i2) - n[0] * mm(P.fasciaT),
        bp.getY(i2) - n[1] * mm(P.fasciaT),
        bp.getZ(i2) - n[2] * mm(P.fasciaT));
    }
  }
  const bidx = Array.from(back.getIndex().array);
  for (let i = 0; i < bidx.length; i += 3) { const t = bidx[i + 1]; bidx[i + 1] = bidx[i + 2]; bidx[i + 2] = t; }
  back.setIndex(bidx);
  back.computeVertexNormals();

  // Rim band closing the two sheets round the whole boundary.
  const rim = rimBand(g, back, NU, NV);

  const geo = mergeGeometries([g, back, rim], false);

  // The analytic surface + its normal. This is the contract the rest of the build
  // places furniture against.
  const normalAt = (x, v) => analyticNormal(at, x, v, halfW);

  return { geo, at, normalAt, vLen, halfW };
}

// Central-differenced surface normal. One-sided at the boundary would skew it
// exactly where the shelling needs it most, so the sample is stepped inward
// there rather than clamped.
function analyticNormal(at, x, v, halfW) {
  const e = Math.min(0.8, halfW * 0.01);
  const x0 = Math.max(-halfW + e, Math.min(halfW - e, x));
  const v0 = Math.max(0.006, Math.min(0.994, v));
  const px = at(x0 + e, v0), mx = at(x0 - e, v0);
  const pv = at(x0, v0 + 0.005), mv = at(x0, v0 - 0.005);
  const ax = [px.x - mx.x, px.y - mx.y, px.z - mx.z];
  const av = [pv.x - mv.x, pv.y - mv.y, pv.z - mv.z];
  const n = [ax[1] * av[2] - ax[2] * av[1], ax[2] * av[0] - ax[0] * av[2], ax[0] * av[1] - ax[1] * av[0]];
  const L = Math.hypot(n[0], n[1], n[2]) || 1;
  // Point it out of the front of the machine.
  const s = n[2] < 0 ? -1 : 1;
  return [s * n[0] / L, s * n[1] / L, s * n[2] / L];
}

// Close two facing sheets of the same NU x NV grid round their shared boundary.
function rimBand(front, back, NU, NV) {
  const fp = front.getAttribute('position'), bp = back.getAttribute('position');
  const pos = [], uv = [], idx = [];
  const ring = [];
  const at = (j, i) => j * (NU + 1) + i;
  for (let i = 0; i <= NU; i++) ring.push(at(0, i));
  for (let j = 1; j <= NV; j++) ring.push(at(j, NU));
  for (let i = NU - 1; i >= 0; i--) ring.push(at(NV, i));
  for (let j = NV - 1; j >= 1; j--) ring.push(at(j, 0));
  ring.forEach((v, k) => {
    pos.push(fp.getX(v), fp.getY(v), fp.getZ(v));
    pos.push(bp.getX(v), bp.getY(v), bp.getZ(v));
    uv.push(k / ring.length, 0, k / ring.length, 1);
  });
  for (let k = 0; k < ring.length; k++) {
    const a = k * 2, b = a + 1;
    const c = ((k + 1) % ring.length) * 2, d = c + 1;
    idx.push(a, c, d, a, d, b);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// ---------------------------------------------------------------------------
// small repeated forms
// ---------------------------------------------------------------------------

// A lathe from a [radius, y] profile, with the seam closed.
export function lathe(profile, seg = 40, y0 = 0) {
  const pts = profile.map((p) => new THREE.Vector2(Math.max(1e-4, mm(p[0])), mm(p[1] + y0)));
  return new THREE.LatheGeometry(pts, seg);
}

// A turned control cap: dished crown, knurled band, plinth.
//
// The knurl is parameterised BY ANGLE, not by width. A constant-width tooth at
// radius r subtends atan(w/r), so a tooth stack cut by width fans open toward
// the rim and closes to nothing at the centre - which is exactly how the
// previous project's d-pad came out as a chequered octagon (studio lesson,
// 2026-08-04). Anything arrayed about a centre wants angular parameters.
export function knurledCap(r, h, teeth, depth, seg = 64) {
  const body = lathe([
    [0, 0], [r * 0.97, 0], [r, h * 0.10],
    [r, h * 0.72], [r * 0.985, h * 0.80],
    [r * 0.90, h * 0.86], [r * 0.62, h * 0.94],
    [r * 0.30, h * 0.985], [0, h],
  ], seg);
  const parts = [body];
  const halfAngle = (Math.PI / teeth) * 0.42;
  for (let i = 0; i < teeth; i++) {
    const a = (i / teeth) * Math.PI * 2;
    // Each tooth is a thin wedge standing on the band, sized in ANGLE so the
    // gaps stay even all the way round.
    //
    // The tooth sits mostly INSIDE the band and stands only `depth` proud.
    // Straddling the band (depth*2 centred on r) leaves half of it hanging in
    // the air, and at macro range that rendered as a ring of separate white
    // teeth rather than as a knurl cut into the metal.
    const w = 2 * r * Math.sin(halfAngle);
    const t = new THREE.BoxGeometry(mm(w), mm(h * 0.52), mm(depth * 2.4));
    t.translate(0, mm(h * 0.38), mm(r - depth * 0.9));
    t.rotateY(a);
    parts.push(t);
  }
  return mergeGeometries(parts, false);
}

// A rib field on a flat deck: n half-round ribs running along z.
// Each rib's LENGTH is read off the deck outline at its own x, so the stack
// follows the corner radius instead of running square off the ends.
export function ribField(n, pitch, w, h, lengthAt, seg = 10) {
  const parts = [];
  for (let i = 0; i < n; i++) {
    const x = (i - (n - 1) / 2) * pitch;
    const L = lengthAt(x);
    if (L <= w) continue;
    // A CylinderGeometry's axis is +y. ONE rotation lays it along z; the first
    // version applied two and left the ribs standing up the machine like a comb,
    // which took the reported envelope from 400 mm to 510 mm tall. The envelope
    // assertion is what found it - nothing in the source looks wrong.
    // A half cylinder with thetaLength PI keeps the x >= 0 half, so the round
    // side starts facing +x. rotateX(90) lays the axis along z and leaves it
    // there; rotateZ must then be POSITIVE to bring +x round to +y. Negative
    // pointed the round side down and buried all 22 ribs inside the deck - the
    // deck rendered dead flat and it took a top elevation to notice, because
    // from every three-quarter angle a buried rib and a missing rib look alike.
    const rib = new THREE.CylinderGeometry(mm(w / 2), mm(w / 2), mm(L), seg, 1, false, 0, Math.PI);
    rib.rotateX(Math.PI / 2);         // axis +y -> +z
    rib.rotateZ(Math.PI / 2);         // round side up, flat face down
    rib.scale(1, h / (w / 2), 1);     // squash to the stated proud height
    rib.translate(mm(x), 0, 0);
    parts.push(rib);
  }
  return parts.length ? mergeGeometries(parts, false) : null;
}

// A perforated / slotted plate laid in the XZ plane, built from a rounded-rect
// shape with real holes rather than dropped quads. An ExtrudeGeometry hole is a
// clean boundary; a dropped-quad hole leaves a sawtooth about one cell deep and
// needs a bezel over it.
export function slottedPlate(w, d, t, holes, r = 3.0, curve = 8) {
  const shape = rrShape(mm(w), mm(d), mm(r));
  for (const h of holes) {
    if (h.r !== undefined) {
      const c = new THREE.Path();
      c.absarc(mm(h.x), mm(-h.z), mm(h.r), 0, Math.PI * 2, true);
      shape.holes.push(c);
    } else {
      const p = rrShape(mm(h.w), mm(h.d), mm(h.r0 ?? Math.min(h.w, h.d) * 0.4), THREE.Path);
      const pts = p.getPoints(16).map((v) => new THREE.Vector2(v.x + mm(h.x), v.y - mm(h.z)));
      pts.reverse();
      shape.holes.push(new THREE.Path(pts));
    }
  }
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: mm(t), bevelEnabled: true, bevelThickness: mm(0.18),
    bevelSize: mm(0.18), bevelSegments: 1, curveSegments: curve,
  });
  g.rotateX(-Math.PI / 2);
  g.translate(0, mm(t / 2), 0);
  return g;
}

export function rrShape(w, h, r, Cls = THREE.Shape) {
  const s = new Cls();
  const hw = w / 2, hh = h / 2, rr = Math.min(r, hw, hh);
  s.moveTo(-hw + rr, -hh);
  s.lineTo(hw - rr, -hh);
  s.absarc(hw - rr, -hh + rr, rr, -Math.PI / 2, 0, false);
  s.lineTo(hw, hh - rr);
  s.absarc(hw - rr, hh - rr, rr, 0, Math.PI / 2, false);
  s.lineTo(-hw + rr, hh);
  s.absarc(-hw + rr, hh - rr, rr, Math.PI / 2, Math.PI, false);
  s.lineTo(-hw, -hh + rr);
  s.absarc(-hw + rr, -hh + rr, rr, Math.PI, Math.PI * 1.5, false);
  return s;
}

// A coffee bean: a superellipsoid squashed on one axis with a crease pressed
// down its long face. The crease is the whole tell - without it a bean reads as
// a brown pebble at any distance.
export function bean(r, seed) {
  const g = new THREE.SphereGeometry(mm(r), 12, 9);
  const p = g.getAttribute('position');
  const h = (n) => { const s = Math.sin(seed * 12.9898 + n * 78.233) * 43758.5453; return s - Math.floor(s); };
  for (let i = 0; i < p.count; i++) {
    let x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    y *= 0.72; z *= 0.86;
    // Crease down the +x face, deepest at the equator.
    const t = Math.max(0, 1 - Math.abs(y) / (mm(r) * 0.62));
    if (x > 0) x -= mm(r) * 0.34 * t * Math.exp(-Math.pow(z / (mm(r) * 0.34), 2));
    const wob = 1 + (h(i) - 0.5) * 0.06;
    p.setXYZ(i, x * wob, y * wob, z * wob);
  }
  g.computeVertexNormals();
  return g;
}
