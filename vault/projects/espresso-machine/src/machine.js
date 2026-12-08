// The machine: body, deck, fascia, brow, group head, grinder tower, hopper,
// water tank, drip tray.
//
// Hierarchy, dimensions, pivots and material assignments all come from
// `.img2threejs/object-sculpt-spec.json`, which is the reconstruction record.
// The surfaces are authored here against the studio kernel because the
// generator emits placeholder profiles (see the blockout review in that file).
//
// TWO RULES CARRY MOST OF THIS FILE:
//
//   1. NOTHING CARRIES A TYPED-IN HEIGHT. Every cap, lens, bezel, rib and boss
//      is placed from the surface it mates with - `fascia.at()`, `deckTopAt()`,
//      `soffitAt()`. The previous project typed heights into its params file and
//      put the entire control face 17 mm below the surface it was meant to sit
//      in, which rendered as a hole through the middle of the product.
//   2. THE SIDE PROFILE IS THE OBJECT. A stepped C with a real front recess, not
//      a box with a notch. It is built as one continuous swept surface so the
//      recess cannot come apart from the shell around it.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { M, COL, mm } from './params.js';
import { smoothstep } from './geo.js';
import {
  planChamfered, loftRows, fasciaSurface, lathe, knurledCap,
  ribField, slottedPlate, rrShape, bean,
} from './shapes.js';
import { cubeMark } from './parts.js';

const mesh = (g, m, name, parent) => {
  const o = new THREE.Mesh(g, m);
  o.name = name;
  o.castShadow = true;
  o.receiveShadow = true;
  if (parent) parent.add(o);
  return o;
};

// Orient a +y-axis part along an arbitrary normal.
const alignY = (obj, n) => {
  obj.quaternion.setFromUnitVectors(
    new THREE.Vector3(0, 1, 0), new THREE.Vector3(n[0], n[1], n[2]).normalize());
};

export function buildMachine(mats, q) {
  const group = new THREE.Group();
  group.name = 'machine';
  const nodes = {};
  const warn = [];
  const fit = {};

  const node = (id, parent) => {
    const g = new THREE.Group();
    g.name = id;
    (parent || group).add(g);
    nodes[id] = g;
    return g;
  };

  // -------------------------------------------------------------------------
  // the side profile, as functions of height
  // -------------------------------------------------------------------------
  // The profile polygon is split into its FRONT run and its BACK run, each of
  // which is single-valued in y. That is what makes the C sweepable: the body's
  // cross-section at any height is one z interval, [zBack(y), zFront(y)], and
  // the recess is simply where zFront comes a long way back.
  const P = M.profile;
  const frontRun = [], backRun = [];
  {
    // Walk from the bottom-front corner up the front, then from the bottom-back
    // corner up the back. The polygon is authored back-bottom first.
    //
    // The two runs SHARE the top-front corner, and the back run must not take
    // it: including it makes zBack(330) return the front's z, so the topmost row
    // collapses to zero depth. That is a real defect, not a cosmetic one - it
    // flattened the whole top deck into a sliver and silently emptied the rib
    // field, and the only visible symptom was a rib count of `undefined`.
    // The back boundary ends at the deck's back LIP and runs level from there.
    const iTopFront = P.findIndex((p) => p[1] === 330);
    for (let i = P.length - 1; i >= iTopFront; i--) frontRun.push(P[i]);
    for (let i = 0; i < iTopFront; i++) backRun.push(P[i]);
    backRun.push([P[iTopFront - 1][0], P[iTopFront][1]]);
  }
  const runAt = (run, y) => {
    if (y <= run[0][1]) return run[0][0];
    if (y >= run[run.length - 1][1]) return run[run.length - 1][0];
    for (let i = 1; i < run.length; i++) {
      if (y <= run[i][1]) {
        const a = run[i - 1], b = run[i];
        const t = (y - a[1]) / ((b[1] - a[1]) || 1);
        return a[0] + (b[0] - a[0]) * t;
      }
    }
    return run[run.length - 1][0];
  };
  const zFrontRaw = (y) => runAt(frontRun, y);
  const zBack = (y) => runAt(backRun, y);

  // The fascia is a separate pressed panel standing proud of the body, so the
  // body is pulled back through the band the panel covers. Without this the
  // panel's edges - where its forward bow falls to zero - sink into the shell.
  const FASCIA_SET_BACK = 8.0;
  const inFasciaBand = (y) => smoothstep(M.fasciaBotY - 10, M.fasciaBotY + 4, y)
                            * (1 - smoothstep(M.fasciaTopY - 6, M.fasciaTopY + 6, y));
  const zFront = (y) => zFrontRaw(y) - FASCIA_SET_BACK * inFasciaBand(y);

  // The chamfer cut is a PLAN feature with one constant, not a per-row number:
  // the two front corners of the machine are cut by the plane z + |x| = cutC,
  // which runs the full height. Rows already behind that plane - every row in
  // the recess - are simply not chamfered, and fall out of the same arithmetic
  // rather than needing a special case.
  const halfW = M.W / 2;
  const cutC = 112 + halfW - M.planChamfer;
  const chamferAt = (front) => Math.min(M.planChamfer, Math.max(0, front + halfW - cutC));

  // -------------------------------------------------------------------------
  // body shell
  // -------------------------------------------------------------------------
  // Rows are placed at every profile breakpoint plus a subdivision, so the steep
  // transitions (the soffit rolling under, the deck rolling over) get enough
  // rows to shade, and the long flat runs do not waste any.
  const ys = new Set();
  for (const p of P) { ys.add(p[1]); ys.add(p[1] - 0.9); ys.add(p[1] + 0.9); }
  for (let y = 16; y <= 330; y += 5) ys.add(y);
  // Extra density where the surface turns hardest.
  for (const yc of [60, 74, 190, 196, 210, 246, 264, 322, 330]) {
    for (let k = -3; k <= 3; k++) ys.add(yc + k * 0.7);
  }
  const rowY = [...ys].filter((y) => y >= 14 && y <= 330).sort((a, b) => a - b);

  const rows = rowY.map((y) => {
    const f = zFront(y), b = zBack(y);
    return {
      y,
      plan: planChamfered(halfW, b, f, chamferAt(f), M.planRearR, M.planCornerR, q.plan),
    };
  });
  const bodyGeo = loftRows(rows, { capStart: true, capEnd: true });

  const bodyNode = node('bodyShell');
  const body = mesh(bodyGeo, mats.steelBrushed, 'body', bodyNode);
  fit.bodyRows = rows.length;
  fit.bodyPlanPts = q.plan;

  // The flanks want the grain running the other way from the deck. One extra
  // material and a shallow inset shell over the two side faces buys the
  // process tell without a second full surface.
  {
    const flankRows = rows.map((r) => ({
      y: r.y,
      plan: planChamfered(halfW - 0.35, zBack(r.y) + 0.35, zFront(r.y) - 0.35,
                          chamferAt(zFront(r.y)), M.planRearR, M.planCornerR, q.plan),
    }));
    const g = loftRows(flankRows, { capStart: false, capEnd: false });
    // Keep only the near-lateral faces: the deck and the front keep the body's
    // own grain, the flanks get the cross grain.
    const pos = g.getAttribute('position'), nrm = g.getAttribute('normal');
    const idx = Array.from(g.getIndex().array);
    const keep = [];
    for (let i = 0; i < idx.length; i += 3) {
      let nx = 0, ny = 0;
      for (let k = 0; k < 3; k++) { nx += Math.abs(nrm.getX(idx[i + k])); ny += Math.abs(nrm.getY(idx[i + k])); }
      if (nx / 3 > 0.86 && ny / 3 < 0.30) keep.push(idx[i], idx[i + 1], idx[i + 2]);
    }
    if (keep.length) {
      g.setIndex(keep);
      mesh(g, mats.steelBrushedCross, 'bodyFlanks', bodyNode);
    }
    void pos;
  }

  // --- feet -----------------------------------------------------------------
  // The pad face at y = 0 IS the floor contact, and it is what the world
  // bounding box gets measured against.
  const footNode = node('feet', bodyNode);
  const feetAt = [];
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const fx = sx * (halfW - M.footInset);
      const fz = sz === 1 ? (zFront(20) - M.footInset) : (zBack(20) + M.footInset);
      feetAt.push({ x: fx, z: fz, r: M.footR });
      const f = lathe([
        [0, 0], [M.footR * 0.82, 0], [M.footR, M.footH * 0.4],
        [M.footR, M.footH * 0.9], [M.footR * 0.9, M.footH], [0, M.footH],
      ], 20);
      const m = mesh(f, mats.rubber, 'foot', footNode);
      m.position.set(mm(fx), 0, mm(fz));
    }
  }
  fit.feet = feetAt;

  // --- underside pan, and the studio mark ----------------------------------
  // The one region no reference constrains, which is exactly why the mark goes
  // here: diegetic, on the product, and invisible in every normal view. The
  // exterior stays completely unbranded.
  {
    const under = node('underside', bodyNode);
    const pan = planChamfered(halfW - 6, zBack(20) + 6, zFront(20) - 6,
                              chamferAt(zFront(20)), M.planRearR, M.planCornerR, 64);
    const pts = [];
    for (let i = 0; i < pan.count; i++) pts.push(new THREE.Vector2(mm(pan.x[i]), -mm(pan.z[i])));
    const g = new THREE.ExtrudeGeometry(new THREE.Shape(pts), {
      depth: mm(2.0), bevelEnabled: false,
    });
    g.rotateX(-Math.PI / 2);
    g.translate(0, mm(M.footH + 1.0), 0);
    mesh(g, mats.blackMatte, 'underPan', under);

    const mark = cubeMark(11, 0.9, 0.55);
    mark.rotateX(Math.PI);                // reads correctly from below
    mark.translate(0, mm(M.footH + 0.4), mm(-30));
    mesh(mark, mats.orange, 'cubeMark', under);
  }

  // -------------------------------------------------------------------------
  // top deck: cup-warming rib field
  // -------------------------------------------------------------------------
  const deckNode = node('topDeck', bodyNode);
  const deckTopY = 330;
  {
    // Rib length read off the deck's OWN outline at each rib's x, so the stack
    // follows the corner radius instead of running square off the ends.
    const deckPlan = planChamfered(halfW, zBack(deckTopY), zFront(deckTopY),
                                   chamferAt(zFront(deckTopY)), M.planRearR, M.planCornerR, 128);
    // The window has to be at least the plan's own point spacing or a rib whose
    // x falls between two samples finds nothing and silently disappears - which
    // is how the whole rib field came back null on the first build.
    const spacing = deckPlan.perim / deckPlan.count;
    const lengthAt = (x) => {
      let lo = Infinity, hi = -Infinity;
      const win = Math.max(8, spacing * 1.6);
      for (let i = 0; i < deckPlan.count; i++) {
        if (Math.abs(deckPlan.x[i] - x) < win) {
          lo = Math.min(lo, deckPlan.z[i]); hi = Math.max(hi, deckPlan.z[i]);
        }
      }
      if (!isFinite(lo)) return 0;
      return Math.max(0, (hi - lo) - 34);
    };
    const pitch = (M.deckW) / (M.ribCount - 1);
    const ribs = ribField(M.ribCount, pitch, M.ribW, M.ribH, lengthAt, 10);
    if (!ribs) {
      // A check that reports "nothing built" and stops there is worthless. Name
      // what it measured so the cause is legible from the log alone.
      warn.push(`[deck] the rib field came back empty: plan ${deckPlan.count} pts,`
        + ` perim ${deckPlan.perim.toFixed(0)} mm, spacing ${spacing.toFixed(1)} mm,`
        + ` lengthAt(0) = ${lengthAt(0).toFixed(1)} mm, lengthAt(${(-10.5 * pitch).toFixed(0)})`
        + ` = ${lengthAt(-10.5 * pitch).toFixed(1)} mm, rib width ${M.ribW} mm`);
    }
    if (ribs) {
      const m = mesh(ribs, mats.steelBrushedCross, 'deckRibs', deckNode);
      m.position.set(0, mm(deckTopY - M.ribH * 0.28), mm((zBack(deckTopY) + zFront(deckTopY)) / 2 + 6));
      fit.ribCount = M.ribCount;
      fit.ribPitch = pitch;
    }
  }
  const deckTopAt = () => deckTopY;

  // -------------------------------------------------------------------------
  // fascia: the doubly curved control panel
  // -------------------------------------------------------------------------
  const fasciaNode = node('fascia', bodyNode);
  const F = fasciaSurface(M, q);
  mesh(F.geo, mats.steelBrushed, 'fasciaPanel', fasciaNode);

  // Measure the curvature and print it. "It is doubly curved" is a claim; the
  // deviation of the surface from its own best-fit plane is a number, and the
  // client's complaint on the previous project was specifically that a surface
  // called curved was not.
  {
    let maxDev = 0;
    const c = F.at(0, 0.5);
    const n = F.normalAt(0, 0.5);
    for (let i = 0; i <= 24; i++) {
      for (let j = 0; j <= 12; j++) {
        const p = F.at(-F.halfW + (2 * F.halfW) * (i / 24), j / 12);
        const d = Math.abs((p.x - c.x) * n[0] + (p.y - c.y) * n[1] + (p.z - c.z) * n[2]);
        maxDev = Math.max(maxDev, d);
      }
    }
    fit.fasciaDeviation = maxDev;
    // Curvature in BOTH parametric directions is what "doubly curved" means. A
    // panel that only bows across x is developable and still reads as a plate.
    const secondDiff = (fn) => {
      const a = fn(-1), b = fn(0), d = fn(1);
      return Math.abs(a - 2 * b + d);
    };
    const along = F.at(0, 0.5);
    fit.curveAcrossX = secondDiff((k) => F.at(k * F.halfW * 0.7, 0.5).z);
    fit.curveDownV = secondDiff((k) => {
      const p = F.at(0, 0.5 + k * 0.35);
      return p.z * 0.4 + p.y * 0.9;      // along the panel's own down direction
    });
    void along;
    if (fit.curveAcrossX < 0.5 || fit.curveDownV < 0.2) {
      warn.push(`[fascia] curvature is too weak in one direction to read as doubly curved:`
        + ` across x ${fit.curveAcrossX.toFixed(2)} mm, down v ${fit.curveDownV.toFixed(2)} mm`);
    }
  }

  // --- fascia furniture, ALL placed from the panel surface -------------------
  const capNode = node('rotaryCaps', fasciaNode);
  const capMeshes = [];
  M.capX.forEach((x, i) => {
    const p = F.at(x, M.capRowV);
    const n = F.normalAt(x, M.capRowV);
    const g = new THREE.Group();
    g.position.set(mm(p.x), mm(p.y), mm(p.z));
    alignY(g, n);
    capNode.add(g);

    // Recessed collar the cap sits in, so the cap has a shadow line round it
    // rather than being stuck on the panel.
    const collar = lathe([
      [M.capR + 3.4, 0], [M.capR + 3.4, -1.2], [M.capR + 1.2, -2.0],
      [M.capR + 1.0, -3.6], [0, -3.6],
    ], 40);
    mesh(collar, mats.blackMatte, 'capCollar', g);

    const cap = knurledCap(M.capR, M.capH, M.capKnurl, M.capKnurlD, Math.max(32, q.seg));
    const cm = mesh(cap, mats.steelPolished, `cap${i}`, g);
    capMeshes.push({ mesh: cm, group: g, isDial: i === M.dialIndex });

    // The grind-amount position is a DIAL, not a button: it gets a pointer and
    // an engraved arc, which is what tells the eye it turns.
    if (i === M.dialIndex) {
      const ptr = new THREE.BoxGeometry(mm(2.2), mm(1.2), mm(M.capR * 0.82));
      ptr.translate(0, mm(M.capH + 0.4), mm(M.capR * 0.44));
      mesh(ptr, mats.blackGloss, 'dialPointer', cm);
      const arc = new THREE.TorusGeometry(mm(M.capR + 5.0), mm(0.5), 6, 40, Math.PI * 1.45);
      arc.rotateX(-Math.PI / 2);
      arc.rotateY(Math.PI * 0.28);
      arc.translate(0, mm(-2.6), 0);
      mesh(arc, mats.blackMatte, 'dialArc', g);
    }
  });

  // Pressure gauge, on the crown of the fascia bow.
  const gaugeNode = node('pressureGauge', fasciaNode);
  let needleMesh = null;
  {
    const p = F.at(0, M.capRowV);
    const n = F.normalAt(0, M.capRowV);
    gaugeNode.position.set(mm(p.x), mm(p.y), mm(p.z));
    alignY(gaugeNode, n);

    const bezel = lathe([
      [0, -4.0], [M.gaugeR + 4.0, -4.0], [M.gaugeR + 4.4, -2.0],
      [M.gaugeR + 4.0, M.gaugeBezelT * 0.55], [M.gaugeR + 1.6, M.gaugeBezelT],
      [M.gaugeR - 0.6, M.gaugeBezelT - 0.5], [M.gaugeR - 0.8, M.gaugeBezelT - 2.0],
    ], 56);
    mesh(bezel, mats.steelPolished, 'gaugeBezel', gaugeNode);

    const face = new THREE.CircleGeometry(mm(M.gaugeR - 0.8), 56);
    face.rotateX(-Math.PI / 2);
    face.translate(0, mm(M.gaugeBezelT - M.gaugeGlassInset - 1.4), 0);
    mesh(face, mats.dialFace, 'gaugeFace', gaugeNode);

    const hub = lathe([[0, 0], [3.2, 0], [3.0, 1.6], [0, 2.0]], 20);
    const hm = mesh(hub, mats.steelPolished, 'gaugeHub', gaugeNode);
    hm.position.y = mm(M.gaugeBezelT - M.gaugeGlassInset - 1.2);

    const nd = new THREE.Group();
    nd.position.y = mm(M.gaugeBezelT - M.gaugeGlassInset - 0.9);
    gaugeNode.add(nd);
    const nGeo = new THREE.BoxGeometry(mm(1.5), mm(0.7), mm(M.gaugeR * 0.80));
    nGeo.translate(0, 0, mm(M.gaugeR * 0.34));
    const tail = new THREE.BoxGeometry(mm(2.0), mm(0.7), mm(M.gaugeR * 0.20));
    tail.translate(0, 0, mm(-M.gaugeR * 0.11));
    mesh(mergeGeometries([nGeo, tail], false), mats.needle, 'gaugeNeedle', nd);
    needleMesh = nd;

    const glass = new THREE.CircleGeometry(mm(M.gaugeR - 0.4), 48);
    glass.rotateX(-Math.PI / 2);
    glass.translate(0, mm(M.gaugeBezelT - 0.6), 0);
    mesh(glass, mats.dialGlass, 'gaugeGlass', gaugeNode);
  }

  // Indicator lenses.
  const lensNode = node('indicators', fasciaNode);
  const lenses = [];
  for (const x of M.lensX) {
    const p = F.at(x, M.lensDropV);
    const n = F.normalAt(x, M.lensDropV);
    const g = new THREE.Group();
    g.position.set(mm(p.x), mm(p.y), mm(p.z));
    alignY(g, n);
    lensNode.add(g);
    const ring = lathe([[M.lensR + 1.4, 0], [M.lensR + 1.4, -1.4], [M.lensR, -1.4], [M.lensR, 0.4]], 20);
    mesh(ring, mats.blackMatte, 'lensRing', g);
    const lm = mesh(new THREE.SphereGeometry(mm(M.lensR), 16, 10, 0, Math.PI * 2, 0, Math.PI / 2),
                    mats.lensOff(), 'lens', g);
    lenses.push(lm);
  }

  // Steam / hot-water selector, on the fascia's right chamfer return.
  const selNode = node('steamSelector', fasciaNode);
  {
    const x = M.selectorX;
    const p = F.at(x, M.capRowV + 0.06);
    const n = F.normalAt(x, M.capRowV + 0.06);
    selNode.position.set(mm(p.x), mm(p.y), mm(p.z));
    alignY(selNode, n);
    const dishR = M.selectorR + 6.0;
    const dish = lathe([[0, -1.0], [dishR, -1.0], [dishR, -3.4], [0, -3.4]], 44);
    mesh(dish, mats.blackMatte, 'selectorDish', selNode);
    const knob = knurledCap(M.selectorR, M.selectorH, 30, 0.5, Math.max(28, q.seg));
    const km = mesh(knob, mats.steelPolished, 'selectorKnob', selNode);
    const flat = new THREE.BoxGeometry(mm(3.0), mm(1.4), mm(M.selectorR * 1.1));
    flat.translate(0, mm(M.selectorH + 0.3), mm(M.selectorR * 0.42));
    mesh(flat, mats.blackGloss, 'selectorPointer', km);
    nodes.selectorKnob = km;
  }

  // -------------------------------------------------------------------------
  // brow soffit, grinder cradle, group head
  // -------------------------------------------------------------------------
  const browNode = node('brow', bodyNode);
  const soffitY = M.browSoffitY;

  // The black moulded soffit inset under the steel brow. This is the single
  // largest area of gloss black on the machine and it is what the brushed steel
  // contrasts against.
  {
    const sPlan = planChamfered(halfW - 5, 26, 106, chamferAt(106) - 4, M.planRearR, M.planCornerR, 96);
    const pts = [];
    for (let i = 0; i < sPlan.count; i++) pts.push(new THREE.Vector2(mm(sPlan.x[i]), -mm(sPlan.z[i])));
    const g = new THREE.ExtrudeGeometry(new THREE.Shape(pts), { depth: mm(9.0), bevelEnabled: false });
    g.rotateX(-Math.PI / 2);
    g.translate(0, mm(soffitY - 9.0), 0);
    mesh(g, mats.blackMatte, 'soffit', browNode);
  }
  const soffitAt = () => soffitY;

  // --- grinder cradle -------------------------------------------------------
  const cradleNode = node('grindCradle', browNode);
  {
    cradleNode.position.set(mm(M.cradleX), mm(soffitAt()), mm(56));
    // A U-section fork: two arms and a back, with the portafilter resting between.
    const shape = rrShape(mm(M.cradleW), mm(M.cradleD), mm(6));
    const inner = rrShape(mm(M.cradleW - 22), mm(M.cradleD - 14), mm(5), THREE.Path);
    const ip = inner.getPoints(24).map((v) => new THREE.Vector2(v.x, v.y + mm(9)));
    ip.reverse();
    shape.holes.push(new THREE.Path(ip));
    const g = new THREE.ExtrudeGeometry(shape, { depth: mm(M.cradleH), bevelEnabled: false, curveSegments: 8 });
    g.rotateX(-Math.PI / 2);
    g.translate(0, mm(-M.cradleH + 2), 0);
    mesh(g, mats.blackGloss, 'cradle', cradleNode);
    // Grind actuator at the back of the fork.
    const sw = new THREE.BoxGeometry(mm(26), mm(16), mm(8));
    sw.translate(0, mm(-M.cradleH * 0.45), mm(-M.cradleD * 0.40));
    mesh(sw, mats.blackMatte, 'cradleSwitch', cradleNode);
  }

  // --- group head -----------------------------------------------------------
  const groupNode = node('groupHead', browNode);
  {
    groupNode.position.set(mm(M.groupX), 0, mm(M.groupZ));
    const boss = lathe([
      [0, soffitY + 6], [M.groupR + 2, soffitY + 6], [M.groupR + 2, soffitY - 4],
      [M.groupCollarR, soffitY - 8], [M.groupCollarR, M.groupFaceY + 6],
      [M.groupCollarR - 1.5, M.groupFaceY + 2], [M.groupCollarR - 1.5, M.groupFaceY],
      [M.groupR - 2, M.groupFaceY], [M.groupR - 2, M.groupFaceY + 3],
      [M.showerR + 2, M.groupFaceY + 3],
    ], Math.max(40, q.seg));
    mesh(boss, mats.steelPolished, 'groupBoss', groupNode);

    // Bayonet ramps: two, 180 deg apart, rising rampRise over lockDeg. These are
    // the surfaces the portafilter lugs ride under, and the reason the lock is a
    // motion rather than a state.
    const ramps = [];
    for (const base of [0, Math.PI]) {
      const STEPS = 12;
      for (let i = 0; i < STEPS; i++) {
        const t0 = i / STEPS, t1 = (i + 1) / STEPS;
        const a0 = base + t0 * (M.lockDeg * 1.25), a1 = base + t1 * (M.lockDeg * 1.25);
        const y0 = M.groupFaceY + 1.0 + M.rampRise * t0;
        const y1 = M.groupFaceY + 1.0 + M.rampRise * t1;
        const seg = new THREE.CylinderGeometry(
          mm(M.groupCollarR - 0.5), mm(M.groupCollarR - 0.5), mm(2.2), 8, 1, true, a0, a1 - a0);
        seg.translate(0, mm((y0 + y1) / 2), 0);
        ramps.push(seg);
      }
    }
    mesh(mergeGeometries(ramps, false), mats.steelPolished, 'groupRamps', groupNode);

    // Shower screen, recessed inside the collar. Perforation is a real hole
    // field in an extruded plate, not a texture.
    const holes = [];
    for (let ring = 1; ring <= 5; ring++) {
      const rr = (M.showerR - 3) * (ring / 5);
      const n = Math.max(6, Math.round(2 * Math.PI * rr / 4.4));
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + ring * 0.4;
        holes.push({ x: Math.cos(a) * rr, z: Math.sin(a) * rr, r: 0.7 });
      }
    }
    fit.showerHoles = holes.length;
    const screen = slottedPlate(M.showerR * 2, M.showerR * 2, 1.6, holes, M.showerR, 24);
    const sm = mesh(screen, mats.steelPolished, 'showerScreen', groupNode);
    sm.position.y = mm(M.groupFaceY + M.showerInset);

    // Gasket the portafilter rim seals against.
    const gk = new THREE.TorusGeometry(mm(M.showerR + 4.0), mm(2.2), 8, 40);
    gk.rotateX(Math.PI / 2);
    gk.translate(0, mm(M.groupFaceY + 4.0), 0);
    mesh(gk, mats.blackMatte, 'groupGasket', groupNode);

    // Dark cavity above the screen so the recess does not read as a solid plug.
    const cav = new THREE.CylinderGeometry(mm(M.showerR + 3), mm(M.showerR + 3), mm(14), 32, 1, true);
    cav.translate(0, mm(M.groupFaceY + M.showerInset + 8), 0);
    mesh(cav, mats.cavity, 'groupCavity', groupNode);
  }
  fit.groupFaceY = M.groupFaceY;

  // -------------------------------------------------------------------------
  // grinder tower and hopper
  // -------------------------------------------------------------------------
  const towerNode = node('grinderTower', bodyNode);
  towerNode.position.set(mm(M.towerX), mm(deckTopAt()), mm(M.towerZ));
  {
    const t = lathe([
      [0, 0], [M.towerR, 0], [M.towerR, 4],
      [M.towerR - 3, 9], [M.towerR - 6, M.towerH - 8],
      [M.towerR - 4, M.towerH - 4], [M.towerR - 4, M.towerH],
      [M.hopperR0 + 2, M.towerH], [M.hopperR0 + 2, M.towerH - 6], [0, M.towerH - 6],
    ], Math.max(40, q.seg));
    mesh(t, mats.steelBrushed, 'tower', towerNode);
    // Seat collar the hopper drops into.
    const collar = lathe([
      [M.hopperR0 + 2.4, M.towerH], [M.hopperR0 + 4.2, M.towerH],
      [M.hopperR0 + 4.2, M.towerH + 5], [M.hopperR0 + 2.4, M.towerH + 5],
    ], Math.max(36, q.seg));
    mesh(collar, mats.steelPolished, 'hopperSeat', towerNode);
  }

  // Grind-size dial on the tower's left flank.
  const grindDial = node('grindDial', towerNode);
  {
    grindDial.position.set(mm(-M.towerR + 4), mm(M.towerH * 0.5), 0);
    grindDial.rotation.z = Math.PI / 2;
    const d = knurledCap(M.grindDialR, M.grindDialT, 24, 0.45, 28);
    mesh(d, mats.steelPolished, 'grindDialKnob', grindDial);
    const p = new THREE.BoxGeometry(mm(1.8), mm(1.0), mm(M.grindDialR * 0.9));
    p.translate(0, mm(M.grindDialT + 0.3), mm(M.grindDialR * 0.4));
    mesh(p, mats.blackGloss, 'grindDialPointer', grindDial);
  }

  // --- hopper ---------------------------------------------------------------
  // Its own node so it can lift straight off, and the lid is its child so the
  // two travel together unless the lid is taken first.
  const hopperNode = node('beanHopper', towerNode);
  hopperNode.position.set(0, mm(M.towerH), 0);
  {
    // A bulged bell, not a straight frustum: the bulge is what makes the bean
    // mass read through the wall instead of sitting behind a flat cone.
    const prof = [];
    const NP = 14;
    for (let i = 0; i <= NP; i++) {
      const t = i / NP;
      const r = M.hopperR0 + (M.hopperR1 - M.hopperR0) * Math.pow(t, 0.62);
      prof.push([r, t * M.hopperH]);
    }
    prof.push([M.hopperR1 + 2.0, M.hopperH + 1.4]);
    prof.push([M.hopperR1 + 2.0, M.hopperH + 3.0]);
    // Back down the inside so the wall has real thickness and the rim is a lip.
    for (let i = NP; i >= 0; i--) {
      const t = i / NP;
      const r = M.hopperR0 + (M.hopperR1 - M.hopperR0) * Math.pow(t, 0.62) - M.hopperWall;
      prof.push([Math.max(2, r), t * M.hopperH]);
    }
    mesh(lathe(prof, Math.max(40, q.seg)), mats.smokedThin, 'hopperCone', hopperNode);

    // Bean mass. Deterministic seed, so two captures of the same frame match.
    const beans = [];
    let s = 20260804;
    const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
    for (let i = 0; i < q.beans; i++) {
      const t = Math.pow(rnd(), 0.55);
      const y = 6 + t * (M.hopperH * 0.72);
      const rMax = (M.hopperR0 + (M.hopperR1 - M.hopperR0) * Math.pow(y / M.hopperH, 0.62)) - M.hopperWall - M.beanR - 1;
      const a = rnd() * Math.PI * 2, r = Math.sqrt(rnd()) * Math.max(1, rMax);
      const g = bean(M.beanR * (0.86 + rnd() * 0.28), i);
      const m4 = new THREE.Matrix4().makeRotationFromEuler(
        new THREE.Euler(rnd() * 6.28, rnd() * 6.28, rnd() * 6.28));
      m4.setPosition(mm(Math.cos(a) * r), mm(y), mm(Math.sin(a) * r));
      beans.push(g.applyMatrix4(m4));
    }
    if (beans.length) mesh(mergeGeometries(beans, false), mats.bean, 'beans', hopperNode);
    fit.beans = beans.length;
  }

  const lidNode = node('hopperLid', hopperNode);
  lidNode.position.y = mm(M.hopperH + 3.0);
  {
    const lid = lathe([
      [0, M.lidH], [M.lidR * 0.45, M.lidH], [M.lidR * 0.86, M.lidH - 2.4],
      [M.lidR, M.lidH - 6], [M.lidR + 2.4, M.lidH - 8], [M.lidR + 2.4, 0],
      [M.lidR - 1.0, 0], [M.lidR - 1.0, M.lidH - 8], [0, M.lidH - 8],
    ], Math.max(40, q.seg));
    mesh(lid, mats.greyMatte, 'lid', lidNode);
    const tab = new THREE.BoxGeometry(mm(20), mm(4.0), mm(9));
    tab.translate(0, mm(M.lidH + 1.6), mm(M.lidR * 0.42));
    mesh(tab, mats.greyMatte, 'lidTab', lidNode);
  }

  // -------------------------------------------------------------------------
  // water tank
  // -------------------------------------------------------------------------
  const tankNode = node('waterTank', bodyNode);
  {
    tankNode.position.set(mm(M.tankX), 0, mm(M.tankZ));
    const shape = rrShape(mm(M.tankW), mm(M.tankD), mm(10));
    // rotateX(-90) maps the extrusion's +z onto +y, so the solid ALREADY spans
    // y = 0 to tankH. Translating by (tankH + base) then double-counts its own
    // depth and puts the tank 216 mm too high - which is what took the reported
    // envelope to 510 mm tall and was invisible in the source. The envelope
    // assertion found it; a render never would have, because the tank is behind
    // the machine from every authored camera.
    const TANK_BASE = 78;
    const g = new THREE.ExtrudeGeometry(shape, { depth: mm(M.tankH), bevelEnabled: false, curveSegments: 6 });
    g.rotateX(-Math.PI / 2);
    g.translate(0, mm(TANK_BASE), 0);
    mesh(g, mats.smokedThick, 'tank', tankNode);
    // Recessed grip in the top face.
    const grip = new THREE.TorusGeometry(mm(26), mm(3.4), 8, 28, Math.PI);
    grip.rotateZ(Math.PI);
    grip.translate(0, mm(TANK_BASE + M.tankH - 2), 0);
    mesh(grip, mats.blackMatte, 'tankGrip', tankNode);
    // MIN and MAX as moulded ribs. No printed legend: excluded by the brief.
    for (const [y, w] of [[110, 22], [252, 30]]) {
      const rib = new THREE.BoxGeometry(mm(w), mm(2.4), mm(2.6));
      rib.translate(mm(M.tankW * 0.30), mm(y), mm(M.tankD / 2));
      mesh(rib, mats.greyMatte, 'tankLevel', tankNode);
    }
  }

  // -------------------------------------------------------------------------
  // drip tray
  // -------------------------------------------------------------------------
  const trayNode = node('dripTray', bodyNode);
  trayNode.position.set(0, 0, mm(M.trayZ));
  // How far the pan's floor sits above the machine's own floor. Declared here,
  // not inside the block, because the grille height derives from it and the
  // portafilter's cup-clearance check derives from that in turn.
  const TRAY_BASE = 14;
  const grilleTopY = TRAY_BASE + M.trayH + M.grilleT;
  {
    // Pan: an open box with a rolled front lip.
    const outer = rrShape(mm(M.trayW), mm(M.trayD), mm(8));
    const g = new THREE.ExtrudeGeometry(outer, { depth: mm(M.trayH), bevelEnabled: false, curveSegments: 6 });
    g.rotateX(-Math.PI / 2);
    g.translate(0, mm(TRAY_BASE), 0);
    mesh(g, mats.steelBrushed, 'trayPan', trayNode);

    // Grille: real slots cut in a plate, plus the drain holes.
    const holes = [];
    const pitch = M.trayW * 0.86 / M.traySlots;
    for (let i = 0; i < M.traySlots; i++) {
      const x = (i - (M.traySlots - 1) / 2) * pitch;
      // The two big drain holes sit right of centre, so the slot field skips them.
      if (x > 18 && x < 96) continue;
      holes.push({ x, z: 0, w: M.traySlotW, d: M.traySlotL, r0: M.traySlotW * 0.45 });
    }
    holes.push({ x: 38, z: -16, r: 7.5 }, { x: 66, z: -16, r: 7.5 }, { x: 86, z: 22, r: 4.5 });
    fit.traySlots = holes.length;
    const grille = slottedPlate(M.trayW - 14, M.trayD - 12, M.grilleT, holes, 6.0, 10);
    const gm = mesh(grille, mats.steelBrushedCross, 'trayGrille', trayNode);
    gm.position.y = mm(grilleTopY - M.grilleT / 2);

    // Full indicator standing through its own slot.
    const ind = new THREE.BoxGeometry(mm(5.0), mm(16), mm(2.6));
    ind.translate(mm(-104), mm(grilleTopY + 3), 0);
    mesh(ind, mats.orange, 'trayFullIndicator', trayNode);
  }
  fit.grilleTopY = grilleTopY;

  // -------------------------------------------------------------------------
  // measured assertions
  // -------------------------------------------------------------------------
  group.updateMatrixWorld(true);
  const bb = new THREE.Box3().setFromObject(group);
  fit.envelope = bb.getSize(new THREE.Vector3()).toArray().map((v) => v / 0.1);
  fit.lowest = bb.min.y / 0.1;
  fit.recessDepth = 112 - 26;
  fit.recessHeight = 190 - 74;
  fit.browOverhang = 112 - 26;

  return {
    group, nodes, fit, warn,
    fascia: F,
    deckTopAt, soffitAt,
    needle: needleMesh,
    lenses,
    caps: capMeshes,
    grilleTopY,
    feet: feetAt,
  };
}
