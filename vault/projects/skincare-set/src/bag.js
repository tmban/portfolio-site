// The Vaultine case: matte leather-look, gold three-sided zip, small stamped
// wordmark, and a working open state.
//
// ---------------------------------------------------------------------------
// WHY THIS IS A STRUCTURED CASE AND NOT A POUCH
// ---------------------------------------------------------------------------
// The brief needs a valid OPEN state with the five products visible sitting
// inside. A soft pouch only reads correctly open if its walls slump, which is
// cloth simulation. A structured case's open state is rigid geometry: it splits
// at the zip line and two leaves rotate apart about it, and every intermediate
// angle is a real position rather than a lerp between two hand-placed poses.
//
// ---------------------------------------------------------------------------
// THE ZIP RUNS BEFORE THE LID MOVES
// ---------------------------------------------------------------------------
// Same rig shape as Console+Controller's slide-before-lift panels. The slider
// travels most of its run FIRST, and the leaves only start parting once it has
// passed 45%. A case whose lid lifts while the zip is still shut is the bag
// equivalent of a portafilter that locks without rotating: both end poses look
// fine and the move between them is a lie.
//
// ---------------------------------------------------------------------------
// GEOMETRY NOTES THAT COST SOMETHING TO REDISCOVER
// ---------------------------------------------------------------------------
// * The leaf pivot sits EXACTLY on the outer surface at the split line. Put it
//   inboard of that and the leaf's own outer wall swings below the split line
//   and buries itself in the base.
// * Both leaves are cut from the SAME full-width sweep rather than each being
//   built from half a plan. Same parameterisation on both halves is what makes
//   the parting line close; two independently-resampled half-plans do not agree
//   about where their shared edge is.
// * Teeth on the two sides are offset by HALF A PITCH. Real zip teeth interlock,
//   and two aligned rows read as wrong even to someone who has never once
//   thought about how a zip works.

import * as THREE from 'three';
import * as GEO from './geo.js';
import * as S from './shapes.js';
import * as TEX from './textures.js';
import { clearance, fits } from './assert.js';
import { mm, BAG, BRAND } from './params.js';

const D2R = THREE.MathUtils.degToRad;

const add = (parent, geo, mat, name) => {
  const m = new THREE.Mesh(geo, mat);
  m.castShadow = true; m.receiveShadow = true;
  if (name) m.name = name;
  parent.add(m);
  return m;
};

// ---------------------------------------------------------------------------
// the zip path
// ---------------------------------------------------------------------------
// Three sided: up the left end, across the top, down the right end. It lives on
// the plane z = 0, which is exactly where the two leaves meet, so the zip is on
// the parting line by construction rather than by being placed near it.
//
// Returned as a polyline with arc length. The slider, both rows of teeth, both
// tapes and the opening curve all read this ONE object, so nothing in the
// mechanism can disagree with anything else about where the zip is.
function zipPath(L, topY, rise, cr, endInset) {
  // Inset far enough that the SLIDER parks on the case rather than hanging off
  // the end of it. A zip's end stop is inboard of the seam for the same reason.
  const hx = L / 2 - endInset;
  const pts = [];
  const P = (x, y) => pts.push(new THREE.Vector3(x, y, 0));

  P(-hx, topY - rise);
  const NC = 7;
  for (let i = 0; i <= NC; i++) {
    const a = Math.PI - (i / NC) * (Math.PI / 2);
    P(-hx + cr + cr * Math.cos(a), topY - cr + cr * Math.sin(a));
  }
  const NT = 26;
  for (let i = 1; i < NT; i++) P(-hx + cr + (2 * hx - 2 * cr) * (i / NT), topY);
  for (let i = 0; i <= NC; i++) {
    const a = (Math.PI / 2) * (1 - i / NC);
    P(hx - cr + cr * Math.cos(a), topY - cr + cr * Math.sin(a));
  }
  P(hx, topY - rise);

  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + pts[i].distanceTo(pts[i - 1]));
  const total = cum[cum.length - 1];
  return {
    pts, cum, total,
    at(s) {
      const t = THREE.MathUtils.clamp(s, 0, total);
      let k = 0;
      while (k < cum.length - 2 && cum[k + 1] < t) k++;
      const span = cum[k + 1] - cum[k] || 1;
      const f = (t - cum[k]) / span;
      return {
        p: pts[k].clone().lerp(pts[k + 1], f),
        dir: pts[k + 1].clone().sub(pts[k]).normalize(),
      };
    },
  };
}

export function buildBag(M, q) {
  const B = BAG;
  const outer = {
    L: B.inner.L + B.wall * 2,
    H: B.inner.H + B.wall * 2,
    D: B.inner.D + B.wall * 2,
  };
  const group = new THREE.Group();
  group.name = 'bag';

  const seg = q.planSeg;
  const planOut = GEO.planRoundedRect(outer.L / 2, outer.D / 2, B.cornerR, seg);
  const rimR = B.rimR;
  const leafH = outer.H - B.splitH;
  const CROWN = 6.0;                       // the lid's gentle rise to its centre

  // -------------------------------------------------------------------------
  // the base
  // -------------------------------------------------------------------------
  // ONE WALL PROFILE FOR THE WHOLE CASE, and that is the point of writing it as
  // a function. The base and the leaves are two separate sweeps that meet at the
  // split line, and two independently authored offset curves WILL disagree there
  // by a fraction of a millimetre and leave a visible ring right where the zip
  // draws the eye. Both sweeps read this, so they meet by construction.
  //
  // Positive is inward. Returns the offset at height y, measured from the table.
  const SOFT = B.soft;
  const wallOff = (y) => {
    const u = Math.min(1, Math.max(0, y / outer.H));
    // Below the full-width line the wall eases in slightly toward the base, and
    // above it draws in hard toward the zip. Asymmetric on purpose: a filled
    // case is broad low down where the weight is, and gathers at the top because
    // a zip is a line and the leather has to reach it.
    const below = SOFT.baseTaper * (1 - Math.min(1, u / SOFT.fullAt)) ** 2;
    const above = SOFT.rimDraw * Math.max(0, (u - SOFT.fullAt) / (1 - SOFT.fullAt)) ** 1.5;
    // The soft radius where the wall turns under to the base.
    const foot = y >= SOFT.baseR ? 0
      : SOFT.baseR - Math.sqrt(Math.max(0, SOFT.baseR * SOFT.baseR - (SOFT.baseR - y) ** 2));
    return below + above + foot;
  };

  // THE INTERIOR IS MEASURED AT THE PRODUCT BASE PLANE, not at the split line
  // and not at the nominal dimension. The packing solver reads BAG.inner from
  // params and has no way to know the wall has moved, so this is the only thing
  // standing between a soft wall profile and five products packed into leather.
  //
  // Asserting it at the split line was the first mistake and it hid the real
  // one: the wall is at its widest around 40% of the height, so a check up there
  // passes comfortably while the floor - where every lying bottle actually sits -
  // is 4 mm narrower.
  const floorY = B.wall;
  clearance('bag: interior LENGTH at the product base plane',
    outer.L - 2 * wallOff(floorY) - 2 * B.wall, B.inner.L - 0.5,
    'measured where the contents sit, not where the case is widest');
  clearance('bag: interior DEPTH at the product base plane',
    outer.D - 2 * wallOff(floorY) - 2 * B.wall, B.inner.D - 0.5,
    'the three lying bottles need every millimetre of this one');

  const baseRows = [];
  const NFT = 6;
  for (let i = 0; i <= NFT; i++) {
    const a = (i / NFT) * (Math.PI / 2);
    const y = SOFT.baseR * (1 - Math.cos(a));
    baseRows.push({ y, t: 0, off: wallOff(y) });
  }
  const NBS = 16;
  for (let i = 1; i <= NBS; i++) {
    const y = SOFT.baseR + (B.splitH - SOFT.baseR) * (i / NBS);
    baseRows.push({ y, t: 0, off: wallOff(y) });
  }
  add(group, S.sweepMorph(planOut, planOut, baseRows, { capStart: 'down' }), M.leather, 'bag.base');

  // The base lining. Without it the open case is a black cavity and the products
  // in it read as floating in ink.
  const linerRows = baseRows.map((r) => ({ ...r, off: (r.off || 0) + B.wall }));
  const liner = add(group, S.sweepMorph(planOut, planOut, linerRows, { capStart: 'up', invert: true }), M.liner, 'bag.liner');
  liner.castShadow = false;
  liner.position.y = mm(B.wall);

  // -------------------------------------------------------------------------
  // the two leaves
  // -------------------------------------------------------------------------
  // Each row carries `h`, how horizontal the surface is there: 0 on the vertical
  // wall, 1 across the flat top. The lining is offset along the SURFACE NORMAL,
  // and on a wall that is inward while on a top face it is downward - so `h` is
  // what tells the lining which.
  //
  // Offsetting the top face inward instead (the obvious `off + wall` everywhere)
  // walks it PAST the centre line by a full wall thickness, and the far leaf's
  // lining pokes out through the near leaf's shell as two pale wedges either
  // side of the zip. That is the "can you see anything you should not, from any
  // angle, in every state" failure, and it is only visible when the case is shut.
  // The leaf's y is measured from the SPLIT LINE, so the shared wall profile is
  // read at splitH + y. That is what makes the leaf continue the base's curve
  // instead of restarting a straight wall on top of a barrelled one.
  const leafRows = [];
  const NW = 10;
  for (let i = 0; i <= NW; i++) {
    const y = (leafH - rimR) * (i / NW);
    leafRows.push({ y, t: 0, off: wallOff(B.splitH + y), h: 0 });
  }
  leafRows[leafRows.length - 1].dup = true;
  const rimOff = wallOff(B.splitH + leafH - rimR);
  const NR = 7;
  for (let i = 1; i <= NR; i++) {
    const a = (i / NR) * (Math.PI / 2);
    leafRows.push({
      y: leafH - rimR + rimR * Math.sin(a), t: 0,
      off: rimOff + rimR * (1 - Math.cos(a)), h: Math.sin(a),
    });
  }
  // The top face, walking inward to the centre line and rising gently as it goes.
  const NF = 9;
  for (let i = 1; i <= NF; i++) {
    const u = i / NF;
    leafRows.push({
      y: leafH + CROWN * u, t: 0,
      off: rimOff + rimR + (outer.D / 2 - rimR - rimOff) * u, h: 1,
    });
  }
  const topY = B.splitH + leafH + CROWN;

  // The base and the leaf are two SEPARATE sweeps that have to meet at the split
  // line. Comparing wallOff(splitH) to itself would be an assertion that cannot
  // fail; this compares the ROWS THE TWO SWEEPS WERE ACTUALLY BUILT FROM, so an
  // edit to either loop that breaks the join is caught by the thing it breaks.
  fits('bag: the base and leaf walls meet at the split line',
    leafRows[0].off, baseRows[baseRows.length - 1].off, 1e-6,
    'a step here lands exactly where the zip draws the eye');

  const shellGeo = S.sweepMorph(planOut, planOut, leafRows, {});
  const innerRows = leafRows.map((r) => ({
    ...r,
    off: (r.off || 0) + B.wall * (1 - r.h),
    y: r.y - B.wall * r.h,
  }));
  const innerGeo = S.sweepMorph(planOut, planOut, innerRows, {});

  const makeLeaf = (sign) => {
    const pivot = new THREE.Group();
    pivot.name = sign > 0 ? 'bag.leafFront' : 'bag.leafBack';
    // EXACTLY on the outer surface at the split line - see the header note.
    pivot.position.set(0, mm(B.splitH), mm(sign * outer.D / 2));

    const leaf = new THREE.Group();
    leaf.name = sign > 0 ? 'bag.leafFrontBody' : 'bag.leafBackBody';
    leaf.position.set(0, 0, mm(-sign * outer.D / 2));

    const shell = add(leaf, cutHalf(shellGeo, sign), M.leather, `bag.leafShell${sign > 0 ? 'F' : 'B'}`);
    const li = add(leaf, cutHalf(innerGeo, sign, true), M.liner, `bag.leafLiner${sign > 0 ? 'F' : 'B'}`);
    li.castShadow = false;

    // Keep the rest positions so the soft fold below is applied to the ORIGINAL
    // shape every time rather than compounding on the last deformed state.
    const soft = [shell, li].map((m) => ({
      mesh: m,
      rest: Float32Array.from(m.geometry.attributes.position.array),
    }));

    // Measured off the leaf's own geometry so the fold scales with the bag.
    const bb = new THREE.Box3().setFromBufferAttribute(shell.geometry.attributes.position);
    pivot.userData.spanX = (bb.max.x - bb.min.x);
    // The hinge, expressed in the LEAF's own coordinates. The leaf is offset
    // from the pivot by -sign*D/2, so the hinge sits at +sign*D/2 in leaf space -
    // measuring reach from the leaf's origin instead put the "free edge" in the
    // wrong place and the fold only varied 2.9 mm across a 300 mm case.
    pivot.userData.hingeZ = mm(sign * outer.D / 2);
    let far = 0.001;
    const pa = shell.geometry.attributes.position;
    for (let i = 0; i < pa.count; i++) {
      far = Math.max(far, Math.hypot(pa.getY(i), pa.getZ(i) - pivot.userData.hingeZ));
    }
    pivot.userData.reach = far;

    pivot.add(leaf);
    group.add(pivot);
    return { pivot, leaf, soft };
  };

  const front = makeLeaf(1);
  const back = makeLeaf(-1);

  // -------------------------------------------------------------------------
  // the zip
  // -------------------------------------------------------------------------
  // THE ZIP READS THE SAME WALL PROFILE THE SHELL DOES. It used to be built at
  // the nominal outer.L, which was right only while the walls were vertical.
  // Once the case draws in toward its rim, a zip at the nominal width is left
  // hanging past the leather at both ends, and the open frame showed it as two
  // black flaps at the lid corners. A zip is sewn to the edge it closes, so it
  // has to be derived from that edge rather than from the case's maximum.
  const zipInset = wallOff(topY - 34.0 * 0.5);
  const path = zipPath(outer.L - 2 * zipInset, topY, 34.0, 20.0, 2.0 + B.zip.sliderL / 2);
  // Half the tooth length, less a little, so the two rows INTERLOCK across the
  // centre line the way real teeth do. They can overlap because alternate teeth
  // are offset by half a pitch along the run and therefore never collide.
  const toothOff = B.zip.toothL * 0.30;

  // Each side's tape and teeth are parented into that side's leaf, so they part
  // WITH it. The leaf's own frame is offset from the case frame by the pivot, so
  // everything authored in case-frame mm gets that offset undone once, here.
  const zipHolder = (leaf) => {
    const g = new THREE.Group();
    g.name = leaf.name + '.zip';
    g.position.set(0, -mm(B.splitH), 0);
    leaf.add(g);
    return g;
  };
  const zipF = zipHolder(front.leaf);
  const zipB = zipHolder(back.leaf);

  const toothGeo = S.toothGeometry(B.zip, q);
  const nTeeth = Math.floor(path.total / B.zip.toothPitch) - 1;

  const mkTeeth = (parent, sign, phase) => {
    const im = new THREE.InstancedMesh(toothGeo, M.gold, nTeeth);
    im.name = `bag.teeth${sign > 0 ? 'F' : 'B'}`;
    im.castShadow = true;
    const dummy = new THREE.Object3D();
    for (let i = 0; i < nTeeth; i++) {
      const { p, dir } = path.at((i + phase) * B.zip.toothPitch);
      dummy.position.set(mm(p.x), mm(p.y), mm(sign * toothOff));
      // toothGeometry sweeps up +y with its WIDTH along x and its LENGTH along
      // z, which is already the right orientation on the top run: width follows
      // the run, length points across the zip, height rises off the tape. Only
      // the roll about z needs setting, and it comes from the path tangent
      // rather than a fixed axis - the tangent turns through 90 degrees at each
      // end of the run, and the end teeth would otherwise lie on their sides.
      dummy.rotation.set(0, 0, Math.atan2(dir.y, dir.x));
      dummy.updateMatrix();
      im.setMatrixAt(i, dummy.matrix);
    }
    parent.add(im);
    return im;
  };
  const teethF = mkTeeth(zipF, 1, 0);
  const teethB = mkTeeth(zipB, -1, 0.5);

  // The tapes, as ribbons that follow the path round its corners. A straight
  // rectangle would leave the case at both ends.
  const mkTape = (parent, sign) => {
    const N = path.pts.length;
    const pos = new Float32Array(N * 2 * 3);
    const uv = new Float32Array(N * 2 * 2);
    const idx = [];
    for (let i = 0; i < N; i++) {
      const p = path.pts[i];
      for (let k = 0; k < 2; k++) {
        const z = sign * (toothOff + B.zip.toothL * 0.30 + (k === 1 ? B.zip.tapeW : 0));
        const o = (i * 2 + k) * 3;
        pos[o] = mm(p.x); pos[o + 1] = mm(p.y); pos[o + 2] = mm(z);
        const u = (i * 2 + k) * 2;
        uv[u] = (path.cum[i] / 12); uv[u + 1] = k;
      }
      if (i < N - 1) {
        const a = i * 2, b = i * 2 + 1, c = (i + 1) * 2 + 1, d = (i + 1) * 2;
        idx.push(a, b, c, a, c, d);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    const mat = M.tape.clone();
    mat.side = THREE.DoubleSide;
    const m = new THREE.Mesh(g, mat);
    m.name = `bag.tape${sign > 0 ? 'F' : 'B'}`;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  };
  mkTape(zipF, 1);
  mkTape(zipB, -1);

  // --- slider and pull ------------------------------------------------------
  // NOT parented to a leaf. When the case is open the slider is parked at one
  // end while the leaves have swung away from it, so it rides the path in the
  // case's own frame.
  const slider = new THREE.Group();
  slider.name = 'bag.slider';
  const sPlan = GEO.planRoundedRect(B.zip.sliderL / 2, B.zip.sliderW / 2, B.zip.sliderW * 0.30, 44);
  add(slider, S.plate(sPlan, B.zip.sliderH), M.gold, 'bag.sliderBody');
  add(slider, S.lathe([[0, 0], [2.1, 0], [2.1, 3.2], [1.4, 3.2]], 22), M.gold, 'bag.sliderPost')
    .position.y = mm(B.zip.sliderH);

  // The pull hangs from the post. It swings under its own weight and never rises
  // above horizontal - a pull sticking up in the air is the tell that nothing in
  // the scene has any weight.
  const pull = new THREE.Group();
  pull.name = 'bag.pull';
  const pPlan = GEO.planRoundedRect(B.zip.pullW / 2, B.zip.pullL / 2, B.zip.pullW * 0.42, 36);
  const pullPlate = add(pull, S.plate(pPlan, B.zip.pullT), M.gold, 'bag.pullPlate');
  pullPlate.rotation.x = Math.PI / 2;
  pullPlate.position.z = mm(-B.zip.pullL / 2);
  const tPlan = GEO.planRoundedRect(B.zip.tabW / 2, B.zip.tabL / 2, B.zip.tabW * 0.35, 32);
  const tab = add(pull, S.plate(tPlan, 2.6), M.leatherSmall, 'bag.tab');
  tab.rotation.x = Math.PI / 2;
  tab.position.z = mm(-B.zip.pullL - B.zip.tabL / 2 + 4);
  pull.position.y = mm(B.zip.sliderH + 2.6);
  slider.add(pull);
  group.add(slider);

  // -------------------------------------------------------------------------
  // the stamped wordmark
  // -------------------------------------------------------------------------
  // Small, low on the front face, gold, and the SAME glyphs as the bottles -
  // same table in textures.js, so the family holds together by construction
  // rather than by care. Debossed: a height map drives the normal so the mark
  // catches the key along its edges the way a real foil stamp does.
  // ENGRAVED, not applied.
  //
  // It used to be a PlaneGeometry floating 0.30 mm proud of the front face with
  // a normal map on it - a decal stuck on the bag, which is what Thomas said it
  // must not be.
  //
  // Displacing the SHELL's own vertices was the first attempt and it does not
  // work: the base sweep carries about 6.8 mm between plan segments, so a 74 mm
  // mark only had ~11 columns to resolve eight letters in, and exactly 30
  // vertices ever moved. Subdividing the whole shell to fix that is a lot of
  // triangles everywhere to serve one small patch.
  //
  // So the mark is a DENSE PATCH conformal to the face, cut inward from it. The
  // front face is planar across the stamp's box (it sits on the plan's straight
  // run, well inside the corner radius), so a flat grid lies exactly on the
  // surface - it is the same hide, in the same plane, with real displaced
  // geometry, not a sticker. Its outermost surface sits 0.05 mm proud purely to
  // avoid coplanar z-fighting with the shell behind it, and it cuts 0.55 mm IN
  // from there, so every visible edge of the mark is a real cut edge that
  // self-shadows and catches the key from any angle.
  {
    const cover = TEX.stampCoverage({ tilt: BRAND.wordmarkTiltDeg });
    const DEPTH = 0.55, PROUD = 0.05;
    const NX = 230, NY = 64;
    const pg = new THREE.PlaneGeometry(mm(B.stamp.W), mm(B.stamp.H), NX, NY);
    const pos = pg.attributes.position;
    let cut = 0;
    for (let i = 0; i < pos.count; i++) {
      // PlaneGeometry is centred on its own origin in xy, facing +z.
      const u = pos.getX(i) / mm(B.stamp.W) + 0.5;
      const v = 0.5 - pos.getY(i) / mm(B.stamp.H);
      const a = cover(u, v);
      if (a > 0.01) cut++;
      pos.setZ(i, mm(PROUD - DEPTH * a));
    }
    pos.needsUpdate = true;
    pg.computeVertexNormals();
    const engraved = add(group, pg, M.leather, 'bag.stamp');
    engraved.position.set(mm(B.stamp.x), mm(B.stamp.y), mm(outer.D / 2));
    engraved.castShadow = false;
    pg.userData.engravedVerts = cut;
  }

  // -------------------------------------------------------------------------
  // the mechanism
  // -------------------------------------------------------------------------
  const ZIP_END = 0.60;
  const OPEN_START = 0.45;

  const api = {
    outer, inner: B.inner,
    splitH: B.splitH,
    topY,
    zipLength: path.total,
    teeth: nTeeth * 2,
    // t = 0 zipped shut, slider parked at the left end.
    // t = 1 fully open, slider parked at the right.
    // The zip finishes at 0.60 and the leaves start at 0.45, so there is a real
    // overlap where the zip is most of the way round and the case has just begun
    // to yawn. That overlap is what it looks like in life.
    setOpen(t) {
      const k = THREE.MathUtils.clamp(t, 0, 1);
      const zipT = THREE.MathUtils.clamp(k / ZIP_END, 0, 1);
      const openT = THREE.MathUtils.clamp((k - OPEN_START) / (1 - OPEN_START), 0, 1);
      // Weighty easing. Nothing bounces (studio motion rule).
      const e = openT * openT * (3 - 2 * openT);

      const { p, dir } = path.at(zipT * path.total);
      slider.position.set(mm(p.x), mm(p.y), 0);
      slider.rotation.set(0, 0, Math.atan2(dir.y, dir.x));
      pull.rotation.x = -Math.atan2(dir.x, Math.abs(dir.y) + 0.001) * 0 - Math.PI * 0.44;

      front.pivot.rotation.x = D2R(BAG.openDeg) * e;
      back.pivot.rotation.x = -D2R(BAG.openDeg) * e;
      softFold(front, 1, e);
      softFold(back, -1, e);
      return { zipT, openT };
    },
    zipPath: path,
    leafFront: front.pivot, leafBack: back.pivot,
    slider, pull, teethF, teethB,
  };
  api.setOpen(0);
  return { group, api };
}

// ---------------------------------------------------------------------------
// the soft fold
// ---------------------------------------------------------------------------
// A rigid rotation about one axis is a LUNCHBOX LID, and that is exactly what
// Thomas said this read as. Leather does not do that: it creases along the fold
// rather than pivoting on it, the free edge sags under its own weight, and the
// mouth gapes widest in the middle where nothing is holding it.
//
// So on top of the rigid hinge, every vertex gets an EXTRA rotation about the
// same axis, scaled by two terms:
//
//   bell(x)   how far along the length it is. The two ends are pinned by the
//             zip's end stops and the case's own corners, the middle is not, so
//             the middle opens further. cos^2 falls to zero exactly at the ends.
//   reach(d)  how far the vertex is from the hinge line. Material at the fold
//             barely moves; the free edge moves most. Squared, because a bend
//             accumulates curvature along its length rather than shearing.
//
// Applied from the STORED REST POSITIONS each time, never to the current state,
// or the deformation compounds and the lid folds itself inside out over a few
// frames.
//
// computeBoundingBox() is called explicitly: Three does not refresh a cached
// bounding box when a position buffer changes, and every camera fit, packing
// assertion and gate measurement in this project reads that box.
function softFold(leafRec, sign, e) {
  if (!leafRec.soft) return;
  const AMP = D2R(30);          // extra swing at the middle of the free edge
  const SAG = D2R(8);           // constant droop once open, gravity on the rim
  const ud = leafRec.leaf.parent.userData;
  const halfL = 0.5 * (ud.spanX || 1);
  const hz = ud.hingeZ || 0;
  for (const { mesh, rest } of leafRec.soft) {
    const pos = mesh.geometry.attributes.position;
    const arr = pos.array;
    for (let i = 0; i < arr.length; i += 3) {
      const x = rest[i], y = rest[i + 1], z = rest[i + 2];
      const t = halfL > 0 ? Math.min(1, Math.abs(x) / halfL) : 0;
      const bell = Math.cos(t * Math.PI * 0.5) ** 2;
      // distance from the HINGE LINE, normalised by the leaf's own furthest
      // point from it
      const ry = y, rz = z - hz;
      const reach = Math.min(1, Math.hypot(ry, rz) / (ud.reach || 1));
      const delta = sign * (AMP * bell + SAG) * reach * reach * e;
      // rotate about the hinge, not about the leaf's origin
      const c = Math.cos(delta), s2 = Math.sin(delta);
      arr[i + 1] = ry * c - rz * s2;
      arr[i + 2] = hz + ry * s2 + rz * c;
    }
    pos.needsUpdate = true;
    mesh.geometry.computeVertexNormals();
    mesh.geometry.computeBoundingBox();
    mesh.geometry.computeBoundingSphere();
  }
}

// Drop the half of a swept shell on the far side of z = 0, so two leaves share
// one plan and still meet exactly on the centre line.
//
// The discarded vertices are REMOVED, not merely unindexed. Leaving them in the
// position buffer is invisible in every render and still wrong twice over:
// Box3.setFromObject reads the position attribute rather than the index, so each
// leaf reports the full 134 mm depth of a shell it only owns half of - and the
// moment the leaf rotates open, that phantom half swings the other way and
// inflates the box the camera fit is computed from. Measured, not assumed: the
// probe printed leafShellF spanning z -67.1..67.1 when it renders only z >= 0.
function cutHalf(geo, sign, invert = false) {
  const src = geo.attributes.position.array;
  const suv = geo.attributes.uv ? geo.attributes.uv.array : null;
  const idx = geo.index.array;
  const remap = new Int32Array(src.length / 3).fill(-1);
  const pos = [], uv = [], keep = [];
  const vert = (i) => {
    if (remap[i] < 0) {
      remap[i] = pos.length / 3;
      pos.push(src[i * 3], src[i * 3 + 1], src[i * 3 + 2]);
      if (suv) uv.push(suv[i * 2], suv[i * 2 + 1]);
    }
    return remap[i];
  };
  for (let i = 0; i < idx.length; i += 3) {
    let zc = 0;
    for (let k = 0; k < 3; k++) zc += src[idx[i + k] * 3 + 2];
    zc /= 3;
    if (sign > 0 ? zc >= -1e-6 : zc <= 1e-6) {
      const a = vert(idx[i]), b = vert(idx[i + 1]), c = vert(idx[i + 2]);
      if (invert) keep.push(a, c, b); else keep.push(a, b, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  if (suv) g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(keep);
  g.computeVertexNormals();
  return g;
}
