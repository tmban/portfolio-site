// The five Vaultine products.
//
// Each returns { group, api } where api exposes the mechanism as a function of a
// single normalised parameter, plus the numbers that other code needs (footprint
// for the contact shadow, bounds for packing, the seat clearances).
//
// TWO RULES RUN THROUGH ALL FIVE:
//
//   1. AN INTERACTION IS A MECHANISM, SO SOLVE ITS PATH, NOT JUST ITS ENDPOINTS.
//      Both poses of a dropper are easy; the failure is in between, when the
//      pipette is still inside the neck and the bulb is already squeezing. Every
//      mechanism here is driven by one t and every intermediate state is a real
//      position, not a lerp between two hand-placed poses.
//
//   2. TWO HALVES OF AN INTERFACE ARE PLACED FROM EACH OTHER, NEVER BOTH BY EYE.
//      The pump collar is derived from the bottle's neck. The cap plug is derived
//      from the cap's own orifice. The spatula's rest position is derived from
//      the jar's rim. Anything hand-placed silently rots the moment a dimension
//      upstream moves.

import * as THREE from 'three';
import * as GEO from './geo.js';
import * as S from './shapes.js';
import * as TEX from './textures.js';
import { clearance, fits, overPath } from './assert.js';
import { mm, PRODUCTS, PLAN_R_FRAC, CLEANSER, TONER, SERUM, JAR, TUBE, BRAND } from './params.js';
import { packMaterial, closureMaterial } from './materials.js';

const TAU = Math.PI * 2;
const add = (parent, geo, mat, name) => {
  const m = new THREE.Mesh(geo, mat);
  m.castShadow = true; m.receiveShadow = true;
  if (name) m.name = name;
  parent.add(m);
  return m;
};

// Shade the closure a step off the body colour. Real packaging does this: the
// cap is a different resin from a different tool and it never comes out exactly
// the same. Matching them perfectly is one of the tells that says "rendered".
function closureShade(hex, k = 0.93) {
  const c = new THREE.Color(hex);
  c.multiplyScalar(k);
  return c.getHex();
}

// The wrapped label for a rounded-rect bottle. Built here rather than in
// textures.js because it needs the body's own solved geometry - the perimeter
// and the profile arc length come out of the sweep, not out of params.
function labelFor(key, body, opts) {
  return TEX.wrapLabel(PRODUCTS[key], {
    W: body.W, D: body.D, r: body.r,
    bodyH: body.bodyH,
    profileLen: body.profileLen,
    tilt: BRAND.wordmarkTiltDeg,
    ...opts,
  }, { W: 1280 });
}

// ---------------------------------------------------------------------------
// 1. CLEANSER - pump bottle
// ---------------------------------------------------------------------------
// The mechanism is a lock-down pump: the head presses through a measured 8.4 mm
// stroke and the whole spout goes with it, because on a real pump the head, the
// beak and the nozzle are one moulding riding on the piston stem. Animating the
// head alone and leaving the spout behind is the obvious mistake and it reads
// instantly as wrong.
export function buildCleanser(M, q) {
  const P = CLEANSER, pu = P.pump;
  const group = new THREE.Group();
  group.name = 'cleanser';

  const body = S.bottleBody({ ...P, rFrac: PLAN_R_FRAC }, q);
  const tex = labelFor('cleanser', body, { wordmarkVertical: false, wordmarkSpan: 0.86, wordmarkAt: 0.74 });
  add(group, body.geometry, packMaterial(M, tex), 'cleanser.body');

  const closure = closureMaterial(M, closureShade(PRODUCTS.cleanser.body));

  // --- the pump, as one moving assembly ------------------------------------
  const pump = new THREE.Group();
  pump.name = 'cleanser.pump';

  // The collar is the ONE part that does not move: it screws to the neck. Its
  // inner diameter is taken from the bottle's neck, so it fits by construction.
  //
  // Seated at the shoulder/neck junction, which is a STATED rule. It used to sit
  // at `bodyH + neckH - collarH*0.62`, and that magic 0.62 put the collar's
  // bottom cap (r 13.45) exactly where the body measures 13.474 - a 0.024 mm
  // interference, i.e. zero clearance by coincidence rather than by design.
  const collarY = P.bodyH;
  const collar = S.fluteRing(pu.collarDia / 2, pu.collarH, pu.collarKnurlN, 0.34, q.planSeg, {
    y0: collarY, capStart: 'down',
  });
  add(group, collar, closure, 'cleanser.collar');
  // Close the top of the collar down onto the neck, so you cannot see into the
  // gap between the two. A closed state that lets you see something you should
  // not is a fit-and-finish tell a client spots instantly.
  add(group, S.lathe([
    [P.neckDia / 2 - 0.4, 0], [pu.collarDia / 2 - 0.3, 0], [pu.collarDia / 2 - 0.3, 1.2],
    [P.neckDia / 2 - 0.4, 1.2],
  ], q.latheSeg), closure, 'cleanser.collarTop').position.y = mm(collarY + pu.collarH - 1.2);

  // --- the actuator, and why the cap zone gets spent on a SKIRT ------------
  //
  // The head's crown still lands exactly on CLEANSER.H, which is the measured
  // constant-cap-zone rule and is not negotiable. What changed is WHERE the
  // zone's slack goes.
  //
  // The old code derived `stemGap = P.H - (collarY + collarH + travel + headH)`
  // and then added `travel` straight back, so the term CANCELLED - the variable
  // was a no-op and the expression only ever said `headY = P.H - headH`. Its
  // real effect was to leave 19.8 mm of bare 15.4 mm piston spanning the joint,
  // which is 43% of the cap zone rendered as air. The silhouette gate now proves
  // it: the pump head came back as a 6,760 px DISCONNECTED component, because
  // the stem also stopped 1.0 mm short of the head and left a genuine hole.
  //
  // The two siblings already had this right - the toner spends its zone on a
  // shroud, the serum on a barrel. Only the cleanser spent it on nothing.
  const mouthY = P.bodyH + P.neckH;          // the plane bottleBody caps: 150.5
  const MOUTH_CLEAR = 1.0;                   // the one free number, stated
  const headY = P.H - pu.headH;              // unchanged: crown lands on H
  // The skirt bottoms out MOUTH_CLEAR above the sealed mouth at full press, so
  // the stroke is limited by a real part meeting a real part.
  const skirtBottom = mouthY + MOUTH_CLEAR + pu.travel;
  // The skirt travels DOWN by pu.travel, so its clearance at full press is
  // whatever is left after the stroke is spent. Asserted here rather than in the
  // suite because MOUTH_CLEAR is the one free number in this closure and this is
  // where it is spent.
  clearance('cleanser: actuator skirt over the sealed mouth at full press',
    skirtBottom - pu.travel - mouthY, MOUTH_CLEAR,
    'the skirt must not sit down on the bottle mouth when the pump bottoms out');
  const skirtTop = headY + 1.4;              // 1.4 is the head's own flank point
  const skirtH = skirtTop - skirtBottom;

  // The stem runs 0.5 mm INTO the head rather than stopping short of it, so the
  // two cannot part company in the silhouette.
  add(pump, S.lathe([
    [0, 0], [pu.stemDia / 2, 0], [pu.stemDia / 2, headY + 0.5 - (collarY + 1.0)],
  ], q.latheSeg), closure, 'cleanser.stem').position.y = mm(collarY + 1.0);

  // The actuator skirt. Rides with the head, closes the joint, and returns a lip
  // at its bottom so you cannot see up inside it.
  add(pump, S.lathe([
    [pu.headDia / 2, skirtH],
    [pu.headDia / 2, 0.8],
    [pu.headDia / 2 - 0.5, 0.0],
    [pu.stemDia / 2 + 0.4, 0.0],
    [pu.stemDia / 2 + 0.4, 2.5],
  ], q.latheSeg), closure, 'cleanser.shroud').position.y = mm(skirtBottom);

  // The head, as ONE closed lathe including its dish.
  //
  // It used to be two meshes: a head whose profile ended [0,13.5]->[0,0], which
  // revolves into an axis needle rather than a bottom cap, plus a separate
  // "dish" whose highest point was on the axis - a pip, not a dish - floating
  // 0.4 mm above it. A ray at y=188.4 hit both shells with an open annulus
  // between them, and the pair measured 189.20 against a stated H of 188.7.
  // Authored bottom-up here so the underside is genuinely capped, and the
  // maximum profile y is exactly pu.headH so the total lands on H.
  const headPts = [[0, 0], [pu.headDia / 2 - 1.2, 0], [pu.headDia / 2, 1.4]];
  for (let i = 1; i <= 6; i++) {
    const a = (i / 6) * (Math.PI / 2);
    headPts.push([pu.headDia / 2 * Math.cos(a * 0.001) * (1 - 0.14 * (1 - Math.cos(a))),
      1.4 + (pu.headH - 1.4) * Math.sin(a)]);
  }
  // the dish: a raised rim, a wall falling inward, and a floor on the axis
  headPts.push([pu.headDia / 2 - 2.6, pu.headH]);
  headPts.push([pu.headDia / 2 - 3.5, pu.headH - 0.75]);
  headPts.push([0, pu.headH - 1.1]);
  add(pump, S.lathe(headPts, q.latheSeg), closure, 'cleanser.head').position.y = mm(headY);

  // The beak. A tapering tube that projects forward and turns down at the tip,
  // built as a swept oval so it is a moulding and not a cylinder stuck on.
  const beakSeg = Math.max(28, Math.floor(q.planSeg / 3));
  const beakPlan = GEO.planRoundedRect(pu.spoutW / 2, pu.spoutH / 2, pu.spoutH / 2 - 0.1, beakSeg);
  const beakRows = [];
  const NB = 12;
  for (let i = 0; i <= NB; i++) {
    const u = i / NB;
    beakRows.push({ y: pu.spoutReach * u, t: 0, s: 1 - 0.34 * u * u, off: 0 });
  }
  const beak = new THREE.Mesh(S.sweepMorph(beakPlan, beakPlan, beakRows, { capStart: 'down' }), closure);
  beak.castShadow = true;
  // Built along +y then laid down along +z, and tilted 8 degrees nose-down the
  // way a real beak is so the last drop runs off the lip instead of back inside.
  beak.rotation.x = Math.PI / 2 + THREE.MathUtils.degToRad(8);
  beak.position.set(0, mm(headY + pu.headH * 0.30), mm(pu.headDia / 2 - 1.5));
  beak.name = 'cleanser.beak';
  pump.add(beak);

  // The nozzle bore, as a real recess. A painted dot would vanish at the macro
  // that a working pump invites.
  const nose = new THREE.Mesh(S.lathe([
    [pu.nozzleDia / 2, 0], [pu.nozzleDia / 2, 2.0], [pu.nozzleDia / 2 + 0.9, 2.0], [pu.nozzleDia / 2 + 0.9, 0],
  ], q.latheSeg), closure);
  nose.rotation.x = Math.PI / 2 + THREE.MathUtils.degToRad(8);
  const reach = pu.spoutReach;
  nose.position.set(
    0,
    mm(headY + pu.headH * 0.30 - Math.sin(THREE.MathUtils.degToRad(8)) * reach),
    mm(pu.headDia / 2 - 1.5 + Math.cos(THREE.MathUtils.degToRad(8)) * reach)
  );
  nose.name = 'cleanser.nozzle';
  pump.add(nose);

  // --- the dispensed dose ---------------------------------------------------
  // MISSING SPEC FEATURE. The brief specified a working pump and nothing ever
  // came out of it.
  //
  // A milk cleanser is viscous, so it leaves the nozzle as a short column that
  // necks down and then breaks into a falling bead, rather than as a thin jet.
  // Built as one tapered lathe hanging from the nozzle mouth and scaled along
  // its length by the stroke - a stream that GROWS as you press.
  //
  // Parented to `pump`, so it travels with the moving assembly and stays on the
  // nozzle through the whole stroke. OPAQUE, per the #12 lesson that a
  // transmissive fluid is excluded from the buffer other transmissive surfaces
  // refract and renders as nothing.
  const doseMat = M.cream.clone();
  doseMat.color = new THREE.Color(0xfdf6ec);
  const DOSE_LEN = 26.0, DOSE_R = 1.5;
  const dosePts = [];
  for (let i = 0; i <= 12; i++) {
    const u = i / 12;
    // necks down along the fall, then swells into the bead at the tip
    const r = DOSE_R * (1 - 0.45 * u) + DOSE_R * 1.5 * Math.pow(u, 6);
    dosePts.push([r, -DOSE_LEN * u]);
  }
  dosePts.push([0, -DOSE_LEN * 1.06]);
  const dose = add(pump, S.lathe(dosePts, q.latheSeg), doseMat, 'cleanser.dose');
  dose.castShadow = false;
  dose.visible = false;
  // Hung from the nozzle mouth, which is itself derived from the beak's reach
  // and tilt - so if the beak moves, the dose follows without being re-placed.
  dose.position.copy(nose.position);
  dose.rotation.set(0, 0, 0);

  group.add(pump);

  const api = {
    height: P.H,
    footprint: { r: P.W / 2, rz: P.D / 2 },
    // t: 0 = up and locked, 1 = fully pressed. One parameter drives the whole
    // assembly, so the middle of the stroke is a real position.
    setPump(t) {
      const k = THREE.MathUtils.clamp(t, 0, 1);
      pump.position.y = -mm(pu.travel * k);
      // Product only leaves the nozzle once the stroke is genuinely under way -
      // a real pump primes before it delivers.
      const flow = THREE.MathUtils.clamp((k - 0.35) / 0.65, 0, 1);
      dose.visible = flow > 0.02;
      if (dose.visible) dose.scale.set(1, flow, 1);
    },
    dose,
    travel: pu.travel,
    pumpGroup: pump,
  };
  api.setPump(0);
  return { group, api };
}

// ---------------------------------------------------------------------------
// 2. TONER - mist spray
// ---------------------------------------------------------------------------
// A mist actuator is NOT a pump with a different hat. It is a squat block with a
// flat trigger pad on top and the orifice let into the FRONT FACE, and that
// difference is legible at silhouette range - which matters, because the toner
// and the cleanser are the same bottle and the closure is the only thing telling
// them apart in a lineup.
export function buildToner(M, q) {
  const P = TONER, sp = P.spray;
  const group = new THREE.Group();
  group.name = 'toner';

  const body = S.bottleBody({ ...P, rFrac: PLAN_R_FRAC }, q);
  const tex = labelFor('toner', body, { wordmarkVertical: false, wordmarkSpan: 0.86, wordmarkAt: 0.74 });
  add(group, body.geometry, packMaterial(M, tex), 'toner.body');

  const closure = closureMaterial(M, closureShade(PRODUCTS.toner.body));

  const collarY = P.bodyH + P.neckH - sp.collarH * 0.62;
  add(group, S.fluteRing(sp.collarDia / 2, sp.collarH, sp.collarKnurlN, 0.32, q.planSeg, {
    y0: collarY, capStart: 'down',
  }), closure, 'toner.collar');

  // The moving actuator.
  const act = new THREE.Group();
  act.name = 'toner.actuator';
  const padY = collarY + sp.collarH;

  // The shroud: a plain skirt that hides the stem and gives the actuator its
  // squat proportion. It moves with the pad.
  //
  // Its height is DERIVED so the pad's top lands on the family's stated total
  // height, same reasoning as the cleanser's stem gap.
  const shroudH = P.H - sp.padH + 2.0 - padY;
  add(act, S.lathe([
    [sp.shroudDia / 2 - 1.0, 0], [sp.shroudDia / 2, 1.1],
    [sp.shroudDia / 2, shroudH - 2.0], [sp.shroudDia / 2 - 0.6, shroudH],
  ], q.latheSeg), closure, 'toner.shroud').position.y = mm(padY - 1.5);

  // The trigger pad. A rounded slab with a shallow finger dish, sitting square
  // on the shroud - square, not round, which is the tell.
  const padSeg = Math.max(40, Math.floor(q.planSeg / 2));
  const padPlan = GEO.planRoundedRect(sp.padW / 2, sp.padD / 2, sp.padR, padSeg);
  const padRows = [];
  padRows.push({ y: 0, t: 0, off: 1.1 });
  padRows.push({ y: 1.1, t: 0, off: 0, dup: true });
  padRows.push({ y: sp.padH - 2.4, t: 0, off: 0, dup: true });
  for (let i = 1; i <= 5; i++) {
    const a = (i / 5) * (Math.PI / 2);
    padRows.push({ y: sp.padH - 2.4 + 2.4 * Math.sin(a), t: 0, off: 2.4 * (1 - Math.cos(a)) });
  }
  const pad = add(act, S.sweepMorph(padPlan, padPlan, padRows, { capStart: 'down', capEnd: 'up' }), closure, 'toner.pad');
  pad.position.y = mm(padY + shroudH - 2.0);

  // The orifice, let into the front face of the pad. A real recess with a rim,
  // not a decal.
  const orY = padY + shroudH - 2.0 + sp.padH * 0.52;
  const orifice = new THREE.Mesh(S.lathe([
    [sp.orificeDia / 2, 0], [sp.orificeDia / 2, sp.orificeInset],
    [sp.orificeDia / 2 + 1.5, sp.orificeInset], [sp.orificeDia / 2 + 1.5, 0],
  ], q.latheSeg), closure);
  orifice.rotation.x = Math.PI / 2;
  orifice.position.set(0, mm(orY), mm(sp.padD / 2 - sp.orificeInset + 0.3));
  orifice.name = 'toner.orifice';
  act.add(orifice);

  group.add(act);

  // --- the mist -------------------------------------------------------------
  // A cone of small sprites emitted from the orifice in the ACTUATOR's frame, so
  // it stays attached to the nozzle wherever the actuator is in its travel.
  // --- the mist -------------------------------------------------------------
  // A cone of particles emitted from the orifice in the ACTUATOR's frame, so it
  // stays on the nozzle wherever the actuator is in its travel.
  //
  // The first version was one layer of 130 square points at a flat 0.42 opacity,
  // and it read as almost nothing. Three things were wrong and all three are
  // fixed here:
  //
  //   SQUARE POINTS read as confetti. PointsMaterial takes a map, so each
  //   particle is now a soft radial sprite with no hard edge, which lets
  //   overlapping particles merge into a cloud instead of stacking as dots.
  //
  //   ONE SIZE cannot describe a spray. A real plume atomises: fine and dense at
  //   the orifice, coarse and sparse at the far end. PointsMaterial has a single
  //   size uniform and per-particle size needs a custom shader, which this
  //   project does not allow - so the plume is THREE layers with different sizes,
  //   counts and opacities, which gives the same falloff with no GLSL.
  //
  //   WHITE ON A PALE SWEEP is invisible. The backdrop is warm off-white, so the
  //   mist is tinted slightly COOL: it separates by hue rather than by value,
  //   which is what keeps it legible without making it look like smoke.
  const MIST_LAYERS = [
    { n: 220, size: 1.5, opacity: 0.30, spread: 0.30, reach: 0.55 },
    { n: 150, size: 3.2, opacity: 0.20, spread: 0.55, reach: 0.85 },
    { n: 90, size: 6.0, opacity: 0.11, spread: 0.85, reach: 1.00 },
  ];
  const sprite = TEX.mistSprite();
  const mistLayers = MIST_LAYERS.map((L, li) => {
    const geo = new THREE.BufferGeometry();
    const arr = new Float32Array(L.n * 3);
    geo.setAttribute('position', new THREE.BufferAttribute(arr, 3));
    const mat = new THREE.PointsMaterial({
      color: 0xdfe9f2,                  // cool, so it separates from a warm sweep
      map: sprite,
      size: mm(L.size),
      transparent: true, opacity: 0,
      depthWrite: false, sizeAttenuation: true,
      blending: THREE.NormalBlending,
    });
    const pts = new THREE.Points(geo, mat);
    pts.name = `toner.mist${li}`;
    pts.frustumCulled = false;
    act.add(pts);
    // Deterministic seeds. Math.random would make the capture non-reproducible.
    const seed = [];
    for (let i = 0; i < L.n; i++) {
      const h = Math.sin((i + li * 977) * 12.9898) * 43758.5453;
      const h2 = Math.sin((i + li * 977) * 78.233) * 12345.6789;
      seed.push([h - Math.floor(h), h2 - Math.floor(h2), ((i * 7 + li * 3) % 23) / 23]);
    }
    return { L, geo, mat, arr, seed };
  });

  const MIST_REACH = 62;                 // mm the plume carries
  // Frozen at the parked extent: a sphere just big enough for the collapsed
  // plume, reused every frame so the transient never enters any measurement.
  const parkedSphere = new THREE.Sphere(new THREE.Vector3(0, mm(orY), mm(sp.padD / 2)), mm(2));
  for (const { geo } of mistLayers) {
    geo.computeBoundingBox();
    geo.boundingSphere = parkedSphere;
  }

  const api = {
    height: P.H,
    footprint: { r: P.W / 2, rz: P.D / 2 },
    travel: sp.travel,
    setSpray(t) {
      const k = THREE.MathUtils.clamp(t, 0, 1);
      act.position.y = -mm(sp.travel * k);
      const origin = new THREE.Vector3(0, mm(orY), mm(sp.padD / 2));

      for (const { L, geo, mat, arr, seed } of mistLayers) {
        // The plume only exists while the pad is actually down, and each layer
        // fades in on its own ramp so the fine near-field appears before the
        // coarse far-field has had time to travel.
        mat.opacity = L.opacity * Math.min(1, k * 2.4);

        // Parked, the plume collapses INTO the orifice. Leaving the particles
        // spread through the cone at zero opacity is invisible in every render
        // and still inflates the toner's bounding box by 38 mm of empty air,
        // which then quietly wrecks every camera fit and packing assertion that
        // reads that box. An invisible defect is a defect with a timer on it.
        if (k <= 0) {
          for (let i = 0; i < L.n; i++) {
            arr[i * 3] = origin.x; arr[i * 3 + 1] = origin.y; arr[i * 3 + 2] = origin.z;
          }
          geo.attributes.position.needsUpdate = true;
          continue;
        }

        for (let i = 0; i < L.n; i++) {
          const [a, b, phase] = seed[i];
          // Each particle runs its own loop through the plume, offset by phase,
          // so the cone is populated all the way along instead of pulsing as one
          // shell.
          const u = (k * 1.7 + phase) % 1;
          const dist = u * MIST_REACH * L.reach;
          // The cone widens with distance, and each layer occupies a different
          // shell of it - fine particles near the axis, coarse ones out at the
          // edge, which is how an atomised spray actually distributes.
          const spread = 0.22 + u * L.spread;
          const ang = a * TAU;
          const rad = Math.sqrt(b) * dist * spread;
          arr[i * 3] = origin.x + mm(Math.cos(ang) * rad);
          // gravity: the plume droops more the further it has travelled
          arr[i * 3 + 1] = origin.y + mm(Math.sin(ang) * rad - dist * dist * 0.0032);
          arr[i * 3 + 2] = origin.z + mm(dist);
        }
        geo.attributes.position.needsUpdate = true;
        // DELIBERATELY NOT recomputing the bounding box. The plume is a
        // transient effect, not part of the product, and letting it into the
        // box would blow up every camera fit and packing measurement the moment
        // the toner sprays - the same class of defect as the old parked-particle
        // bug, just from the other direction. The box is frozen at the parked
        // extent below, once, at construction.
        geo.boundingSphere = parkedSphere;
      }
    },
    mistLayers,
    actuator: act,
  };
  api.setSpray(0);
  return { group, api };
}

// ---------------------------------------------------------------------------
// 3. SERUM - dropper
// ---------------------------------------------------------------------------
// Two mechanisms on one part and they are independent: the bulb SQUEEZES and the
// whole dropper LIFTS. That is how a real one works, and gating them against
// each other matters - squeezing the bulb while the pipette is still down in the
// neck is fine, but drawing serum up the pipette only means anything once the
// tip is clear of the liquid.
export function buildSerum(M, q) {
  const P = SERUM, dr = P.dropper;
  const group = new THREE.Group();
  group.name = 'serum';

  const body = S.bottleBody({ ...P, rFrac: PLAN_R_FRAC }, q);
  // The serum is short, so its wordmark runs HORIZONTALLY - which is exactly
  // what the reference family does on its short SKU.
  const tex = labelFor('serum', body, { wordmarkVertical: false, wordmarkSpan: 0.86, wordmarkAt: 0.74 });
  add(group, body.geometry, packMaterial(M, tex), 'serum.body');

  const closure = closureMaterial(M, closureShade(PRODUCTS.serum.body));

  // --- the dropper, one assembly that lifts as a unit ----------------------
  const drop = new THREE.Group();
  drop.name = 'serum.dropper';
  const skirtY = P.bodyH + P.neckH - dr.skirtH * 0.66;

  add(drop, S.fluteRing(dr.skirtDia / 2, dr.skirtH, dr.skirtKnurlN, 0.30, q.planSeg, {
    y0: skirtY, capStart: 'down',
  }), closure, 'serum.skirt');

  // The step from skirt to barrel. Measured off the 3/4 reference as a hard
  // shoulder, not a fillet.
  const barrelY = skirtY + dr.skirtH;
  add(drop, S.lathe([
    [dr.barrelDia / 2, 0], [dr.skirtDia / 2, 0], [dr.skirtDia / 2, -0.9],
  ], q.latheSeg), closure, 'serum.step').position.y = mm(barrelY);

  // The barrel and its domed crown. The bulb is INSIDE this - the reference
  // shows no rubber teat, which is the modern moulded-cap dropper.
  // A straight barrel, then a quarter-round crown. The barrel's length is
  // DERIVED so the crown lands exactly on the family's stated total height -
  // same rule as the cleanser's stem and the toner's shroud.
  const barrelH = P.H - barrelY;
  const bp = [[0, 0], [dr.barrelDia / 2, 0], [dr.barrelDia / 2, barrelH - dr.crownR]];
  for (let i = 1; i <= 8; i++) {
    const a = (i / 8) * (Math.PI / 2);
    bp.push([(dr.barrelDia / 2) * Math.cos(a), barrelH - dr.crownR + dr.crownR * Math.sin(a)]);
  }
  add(drop, S.lathe(bp, q.latheSeg), closure, 'serum.barrel').position.y = mm(barrelY);

  // The bulb. Lives inside the barrel and is only visible as the crown's own
  // deformation, which is the honest way to show a squeeze: the crown pinches.
  const bulbMesh = add(drop, S.lathe([
    [0, 0], [dr.bulbDia / 2, dr.bulbH * 0.30], [dr.bulbDia / 2 * 0.92, dr.bulbH * 0.78], [0, dr.bulbH],
  ], q.latheSeg), closure, 'serum.bulb');
  bulbMesh.position.y = mm(barrelY + barrelH - dr.crownR - dr.bulbH * 0.5);
  bulbMesh.visible = false;   // structural: the crown deforms in its place

  // The pipette. Real glass, tapering to a tip, hanging from the skirt.
  const pipY = skirtY + 1.0;
  const pip = add(drop, S.lathe([
    [0, -dr.pipetteLen],
    [dr.pipetteTipDia / 2, -dr.pipetteLen + 1.2],
    [dr.pipetteTipDia / 2, -dr.pipetteLen + 5.0],
    [dr.pipetteTopDia / 2, -dr.pipetteLen + 16.0],
    [dr.pipetteTopDia / 2, 0],
    [0, 0],
  ], q.latheSeg), M.glass, 'serum.pipette');
  pip.position.y = mm(pipY);
  pip.castShadow = false;   // a 4 mm glass rod casting a hard shadow reads wrong

  // The serum column inside the pipette. Opaque, because a transmissive fluid
  // inside transmissive glass is excluded from the buffer the glass refracts and
  // renders as nothing at all (studio lesson, #12).
  const fluidMat = M.fluid.clone();
  fluidMat.color = new THREE.Color(PRODUCTS.serum.body).offsetHSL(0, -0.12, 0.10);
  const fluid = add(drop, S.lathe([
    [0, 0], [dr.pipetteTipDia / 2 - 0.35, 0], [dr.pipetteTopDia / 2 - 0.5, 11.0], [dr.pipetteTopDia / 2 - 0.5, 26.0], [0, 26.0],
  ], q.latheSeg), fluidMat, 'serum.fluid');
  fluid.position.y = mm(pipY - dr.pipetteLen + 2.0);
  fluid.castShadow = false;
  fluid.scale.y = 0.001;

  // --- the hanging droplet --------------------------------------------------
  // MISSING SPEC FEATURE, same as the pump: the brief specified a working
  // dropper and nothing ever came out of it.
  //
  // A droplet forms at the pipette tip when the bulb is RELEASED, which is when
  // a real dropper delivers - squeezing it charges the pipette, releasing it
  // pushes the dose out. Parented to the dropper so it rides the lift.
  const dropMat = M.fluid.clone();
  dropMat.color = new THREE.Color(PRODUCTS.serum.body).offsetHSL(0, -0.06, 0.10);
  const BEAD = 2.6;
  const dPts = [[0, 0]];
  for (let i = 1; i <= 9; i++) {
    const a = (i / 9) * Math.PI * 0.94;
    dPts.push([BEAD * Math.sin(a) * (0.30 + 0.70 * Math.sin(a)), -BEAD * Math.cos(a)]);
  }
  const droplet = add(drop, S.lathe(dPts, q.latheSeg), dropMat, 'serum.droplet');
  droplet.castShadow = false;
  droplet.visible = false;
  droplet.position.y = mm(pipY - dr.pipetteLen - BEAD * 0.5);

  group.add(drop);

  // The neck bore. Without it the lifted dropper reveals a solid-coloured disc
  // where the bottle's mouth should be, which is the "can you see anything you
  // should not, in every state" failure.
  const bore = add(group, S.lathe([
    [P.neckDia / 2 - 1.6, 0], [P.neckDia / 2 - 1.6, -16.0], [0, -16.0],
  ], q.latheSeg), closureMaterial(M, closureShade(PRODUCTS.serum.body, 0.42)), 'serum.bore');
  bore.position.y = mm(P.bodyH + P.neckH - 0.3);

  // Where the pipette tip sits when the dropper is home, and how far it has to
  // rise before the tip is clear of the neck. DERIVED, so it cannot drift.
  const tipAtRest = pipY - dr.pipetteLen;
  const neckMouth = P.bodyH + P.neckH;
  const clearAt = (neckMouth - tipAtRest) / dr.lift;
  // The lift has to be long enough that the tip actually leaves the neck. The
  // first build's 34 mm lift never withdrew a 48 mm pipette, so every "open"
  // frame showed a tip still submerged and both end poses looked fine.
  clearance('serum: pipette tip clears the bottle mouth within the lift',
    tipAtRest + dr.lift - neckMouth, 2.0,
    'a dropper that never withdraws is two poses, not a mechanism');

  const api = {
    height: P.H,
    footprint: { r: P.W / 2, rz: P.D / 2 },
    lift: dr.lift,
    tipAtRest,
    // The fraction of the lift at which the pipette tip clears the bottle mouth.
    clearAt: Math.min(1, clearAt),
    setLift(t) {
      const k = THREE.MathUtils.clamp(t, 0, 1);
      drop.position.y = mm(dr.lift * k);
    },
    // The bulb squeeze. Pinches the crown in x and lets it grow slightly in y,
    // which is what a rubber bulb actually does - it conserves volume.
    setSqueeze(t) {
      const k = THREE.MathUtils.clamp(t, 0, 1);
      // A droplet hangs at the tip only when the pipette is CLEAR OF THE BOTTLE
      // and the bulb is being pressed - i.e. delivering. Gating on both is the
      // point: a drop forming while the tip is still submerged would be
      // physically backwards.
      const lifted = drop.position.y / mm(dr.lift);
      const out = THREE.MathUtils.clamp((lifted - api.clearAt) / (1 - api.clearAt), 0, 1);
      const amt = out * k;
      droplet.visible = amt > 0.05;
      if (droplet.visible) {
        const sc = 0.45 + 0.55 * amt;
        droplet.scale.set(sc, sc * (1 + 0.3 * amt), sc);
      }
      const pinch = 1 - dr.bulbSquash * k;
      const barrel = drop.getObjectByName('serum.barrel');
      barrel.scale.set(pinch, 1 + dr.bulbSquash * k * 0.42, pinch);
      // Serum only draws up the pipette when the tip is out of the liquid AND
      // the bulb is being released. Squeezing it while it is submerged is what
      // charges it, so the column follows the RELEASE, not the press.
      fluid.scale.y = Math.max(0.001, (1 - k) * (lifted > 0.15 ? 1 : 0.001));
    },
    dropperGroup: drop,
    droplet,
  };
  api.setLift(0); api.setSqueeze(0);
  return { group, api };
}

// ---------------------------------------------------------------------------
// 4. MOISTURIZER - jar with a removable lid and a spatula
// ---------------------------------------------------------------------------
// The lid UNSCREWS before it lifts. A lid that rises straight off a threaded jar
// is the same class of error as a portafilter that locks without rotating: both
// poses look fine and the move between them is a lie.
export function buildMoisturizer(M, q) {
  const P = JAR;
  const group = new THREE.Group();
  group.name = 'moisturizer';

  const closure = closureMaterial(M, closureShade(PRODUCTS.moisturizer.body));
  const packMat = closureMaterial(M, PRODUCTS.moisturizer.body);

  // --- the jar body ---------------------------------------------------------
  // Tapers from the shoulder down to a smaller foot, per the reference profile.
  const bodyH = P.H - P.lidH - P.lidCrown;
  const bp = [
    [0, 0], [P.footDia / 2 - 1.6, 0],
  ];
  for (let i = 1; i <= 4; i++) {
    const a = (i / 4) * (Math.PI / 2);
    bp.push([P.footDia / 2 - 1.6 + 1.6 * Math.sin(a), 1.6 * (1 - Math.cos(a))]);
  }
  bp.push([P.dia / 2, bodyH - 1.2], [P.dia / 2, bodyH]);
  add(group, S.lathe(bp, q.latheSeg), packMat, 'moisturizer.jar');

  // The internal well and the cream in it. The well is a real cavity: the open
  // jar is a hero shot and a flat disc of colour where the cream should be is
  // exactly the kind of thing that survives every technical check.
  const wellR = P.dia / 2 - P.wall;
  add(group, S.lathe([
    [wellR, bodyH], [wellR, bodyH - P.wellDepth], [0, bodyH - P.wellDepth],
  ], q.latheSeg), closureMaterial(M, closureShade(PRODUCTS.moisturizer.body, 0.55)), 'moisturizer.well');

  // The cream surface, dished slightly the way a used jar is.
  const creamPts = [];
  for (let i = 0; i <= 10; i++) {
    const u = i / 10;
    creamPts.push([wellR * 0.985 * u, -1.1 * (1 - u * u)]);
  }
  const cream = add(group, S.lathe(creamPts.reverse(), q.latheSeg), M.cream, 'moisturizer.cream');
  cream.position.y = mm(bodyH - P.creamDrop);

  // The rim the lid seats on, so there is a real step rather than two cylinders
  // meeting at a line.
  add(group, S.lathe([
    [wellR, 0], [P.dia / 2, 0], [P.dia / 2, -1.0],
  ], q.latheSeg), packMat, 'moisturizer.rim').position.y = mm(bodyH);

  // --- the lid --------------------------------------------------------------
  const lid = new THREE.Group();
  lid.name = 'moisturizer.lid';

  // Ribbed grip band around the lid's full height, per the reference.
  add(lid, S.fluteRing(P.lidDia / 2, P.lidH, P.lidRibN, P.lidRibDepth, q.planSeg, { y0: 0 }), closure, 'moisturizer.lidBand');
  // The crown: a flat disc carrying the wordmark, sitting on a shallow dome.
  // Flat rather than domed on purpose - the stamp has to read, and a wordmark
  // wrapped over a curve at this scale smears at the ends.
  const crown = new THREE.Mesh(
    new THREE.CircleGeometry(mm(P.lidDia / 2 - 0.6), q.latheSeg),
    (() => {
      const m = closure.clone();
      // The mark is the ACCENT, and it must come out EXACTLY the accent - the
      // same ink as every bottle in the set.
      //
      // A map MULTIPLIES with the material's own colour, and this material was
      // cloned from the orange closure. So the slate accent was being tinted by
      // the orange underneath it and arriving as a muddy red. The map has to
      // carry the whole colour and the material has to be white, which is
      // exactly what packMaterial() already does for the bottles - this was the
      // one printed surface not going through it.
      m.map = TEX.stampTexture(
        PRODUCTS.moisturizer.accent,
        '#' + new THREE.Color(closureShade(PRODUCTS.moisturizer.body)).getHexString(),
        { tilt: BRAND.wordmarkTiltDeg, cap: 0.26 }
      );
      m.color = new THREE.Color(0xffffff);
      // The circle's UVs run 0..1 over its bounding square, so the strip maps
      // straight across the lid face without further work.
      return m;
    })()
  );
  crown.rotation.x = -Math.PI / 2;
  crown.position.y = mm(P.lidH + P.lidCrown);
  crown.castShadow = true; crown.receiveShadow = true;
  crown.name = 'moisturizer.crown';
  lid.add(crown);
  // The dome the crown sits on.
  add(lid, S.lathe([
    [P.lidDia / 2, P.lidH - 0.2], [P.lidDia / 2 - 0.6, P.lidH + P.lidCrown],
  ], q.latheSeg), closure, 'moisturizer.dome');
  // A blind inner skirt, so an open lid does not show you through itself.
  add(lid, S.lathe([
    [P.dia / 2 - 1.2, 0], [P.dia / 2 - 1.2, P.lidH - 1.0], [0, P.lidH - 1.0],
  ], q.latheSeg), closureMaterial(M, closureShade(PRODUCTS.moisturizer.body, 0.5)), 'moisturizer.lidInner');

  lid.position.y = mm(bodyH);
  group.add(lid);

  // --- the spatula ----------------------------------------------------------
  const spat = new THREE.Group();
  spat.name = 'moisturizer.spatula';
  const sPlan = S.spatulaPlan(P.spatula, Math.max(60, q.planSeg));
  add(spat, S.plate(sPlan, P.spatula.T), M.spatula, 'moisturizer.spatulaBlade');
  group.add(spat);

  // Where the spatula rests: laid on the lid crown when the jar is shut, and
  // beside the jar when it is open. Both derived from the jar, not typed in.
  // --- the spatula rests on the TABLE, in front of the jar --------------------
  // It used to ride on the lid crown, where it also floated 2.55 mm above it -
  // one of the joint gaps in item 1 - and then slid sideways as the lid opened.
  // A scoop lives next to its jar, not balanced on the lid, and its rest pose is
  // now FIXED: nothing about it moves when the lid does, so there is no pose to
  // get wrong mid-move and nothing to float.
  const spatulaOnTable = () => {
    // y = 0: S.plate already builds the plate from y = 0 up to its thickness, so
    // offsetting by half a thickness lifted it 0.95 mm off the table.
    spat.position.set(mm(P.spatula.restX), 0, mm(P.spatula.restZ));
    spat.rotation.set(0, THREE.MathUtils.degToRad(P.spatula.restYaw), 0);
  };
  // PACKED, it lies on the lid - which is exactly how you would pack a scoop,
  // and the reason it cannot keep its table pose is arithmetic rather than
  // taste: 74 mm of spatula standing 52 mm in front of the jar puts it 94 mm
  // from the jar's centre, and the bag's interior half-depth is 70.5.
  const spatulaPacked = () => {
    spat.position.set(0, mm(P.H + P.lidCrown), 0);
    spat.rotation.set(0, 0, 0);
  };
  spatulaOnTable();

  // The lid's set-down, derived so it CANNOT reach a neighbour.
  //
  // The old path sent the lid to x = dia*0.92 = 57 mm - straight sideways, in the
  // product's own local frame, with no knowledge of what was standing there. On
  // the table row that is where the SPF is, and the lid drove 38 x 84 x 30 mm
  // into it.
  //
  // The row runs along x, so +z (toward the viewer) is the ONE bearing that is
  // always free whatever the neighbours are. A lid comes off toward you anyway.
  const setDownZ = P.lidSetZ;
  const clearY = bodyH + P.lidLift;          // high enough to clear the jar rim

  const api = {
    height: P.H,
    footprint: { r: P.footDia / 2 },
    lidLift: P.lidLift,
    setDownZ,
    // FOUR phases from one t, overlapping, so every intermediate frame is a real
    // position: unscrew -> lift clear -> traverse forward -> set down.
    setLid(t) {
      const k = THREE.MathUtils.clamp(t, 0, 1);
      const ease = (u) => { const c = THREE.MathUtils.clamp(u, 0, 1); return c * c * (3 - 2 * c); };
      const twist = ease(k / 0.30);
      const rise = ease((k - 0.22) / 0.33);            // starts before the twist ends
      const move = ease((k - 0.45) / 0.40);
      const drop = ease((k - 0.72) / 0.28);

      lid.rotation.y = -THREE.MathUtils.degToRad(P.lidTwistDeg) * twist;
      lid.position.x = 0;                              // never sideways
      lid.position.z = mm(setDownZ * move);
      // Rises clear of the rim, then descends to the table once it is out over
      // open floor. The lid's own height is what it lands on.
      // The lid group's own geometry starts at y = 0, so putting the group at 0
      // lands its base ON the table. Subtracting to P.lidH instead left it
      // floating exactly one lid-height (11.00 mm) in the air.
      lid.position.y = mm(bodyH + (clearY - bodyH) * rise - clearY * drop);
    },
    lidGroup: lid,
    spatulaGroup: spat,
    // Stated tolerances. "Does it float?" is a fair question and both answers
    // are numbers.
    spatulaClearance: 0,
    lidLandsAt: 0,
    // The staging owns which pose the loose accessory takes; the product owns
    // both poses. Nothing about the JAR changes between them.
    setPacked(on) { if (on) spatulaPacked(); else spatulaOnTable(); },
  };
  api.setLid(0);
  return { group, api };
}

// ---------------------------------------------------------------------------
// 5. SPF - squeeze tube with a working flip cap
// ---------------------------------------------------------------------------
// THE TUBE STANDS ON ITS CAP. Every tube in the reference set does, and it is
// the thing that makes this pass the would-a-human-do-this check: the crimp is
// uppermost, the cap is the base, and the flip therefore opens downward-facing
// when the product is stood up.
//
// The hinge is a real hinge: the lid rotates about an axis at the back of the
// cap's parting line, and the sealing plug is derived from the orifice it seals
// into rather than placed to look right.
export function buildSpf(M, q) {
  const P = TUBE, cp = P.cap;
  const group = new THREE.Group();
  group.name = 'spf';

  // Everything mechanical hangs off `present`, never off `group`. The staging
  // (stageTable / stagePacked / applyShot) writes group.position and
  // group.rotation, so a mechanism that wrote them too would fight the restage
  // contract and VV.bounds would stop meaning anything.
  const present = new THREE.Group();
  present.name = 'spf.present';
  group.add(present);

  const closure = closureMaterial(M, closureShade(PRODUCTS.spf.body));

  // --- the cap, at the BOTTOM ----------------------------------------------
  // THE STACK ORDER MATTERS AND THE FIRST VERSION HAD IT INVERTED. On a stand-up
  // tube the closure is the base, and the order from the table upward is:
  //
  //     lid (closed, it is what touches the table)
  //     deck + orifice, facing DOWN
  //     cap body
  //     tube neck, body, crimp
  //
  // Built the other way round - cap body on the floor and the lid hinged above
  // it - the lid ends up nested INSIDE the tube and the orifice points up into
  // the product it is supposed to dispense. Both poses still looked plausible;
  // what caught it was the height assertion, because lid + base + body + crimp
  // is exactly the 142 mm the params already stated and the wrong stack came out
  // at 133.
  //
  // The physical consequence is real and is honoured in the shot list: a tube
  // standing on its cap CANNOT be opened, because the table is in the way. The
  // action frame lays it down, which is also how a person actually uses one.
  const lidH = cp.lidH;

  // The lid. Closed, it occupies y 0..lidH and its underside is the standing
  // face. The hinge is at the back of the parting line.
  // The knuckle sits OUTSIDE the cap wall, offset radially by hingeStandoff.
  // Inside the wall the lid has to pass through the cap body to open; outside it,
  // the swing is clear by construction and the standoff is the clearance.
  const lidPivot = new THREE.Group();
  lidPivot.name = 'spf.lidPivot';
  lidPivot.position.set(0, mm(lidH), mm(-(cp.dia / 2 + cp.hingeStandoff)));

  const lid = new THREE.Group();
  lid.position.set(0, 0, mm(cp.dia / 2 + cp.hingeStandoff));
  // Authored downward from the parting line, so the crown is at the bottom.
  const lidPts = [[0, 0], [cp.dia / 2, 0], [cp.dia / 2, -(lidH - 1.8)]];
  for (let i = 1; i <= 5; i++) {
    const a = (i / 5) * (Math.PI / 2);
    lidPts.push([(cp.dia / 2) * Math.cos(a), -(lidH - 1.8) - 1.8 * Math.sin(a)]);
  }
  add(lid, S.lathe(lidPts, q.latheSeg), closure, 'spf.lid');

  // The sealing plug, DERIVED from the orifice it seals into: same axis, and its
  // diameter comes from cp.plugDia which the orifice bore is cut to accept. Two
  // halves of an interface placed from each other. It stands UP off the lid's
  // inner face to meet the deck above it.
  add(lid, S.lathe([
    [0, 0], [cp.plugDia / 2, 0], [cp.plugDia / 2 - 0.3, cp.plugH], [0, cp.plugH],
  ], q.latheSeg), closureMaterial(M, closureShade(PRODUCTS.spf.body, 0.86)), 'spf.plug');

  lidPivot.add(lid);
  present.add(lidPivot);

  // The deck the lid shuts onto, with the orifice let into it FACING DOWN.
  const deck = new THREE.Group();
  deck.name = 'spf.deck';
  deck.position.y = mm(lidH);
  add(deck, S.lathe([
    [cp.orificeDia / 2, 0], [cp.dia / 2, 0], [cp.dia / 2, 0.8],
  ], q.latheSeg), closure, 'spf.capDeck');
  add(deck, S.lathe([
    [cp.orificeDia / 2, 0], [cp.orificeDia / 2, 3.2], [0, 3.2],
  ], q.latheSeg), closureMaterial(M, closureShade(PRODUCTS.spf.body, 0.5)), 'spf.capBore');

  // The optional silicone applicator dome, protruding DOWN into the lid's
  // cavity. The brief calls this nice-to-have; it is in because it costs one
  // lathe and it is a real MATERIAL tell - moulded rubber with no clearcoat next
  // to satin plastic is a difference the eye reads immediately, and it is the
  // same lever that separated an earbud tip from metal in #09.
  // Its reach is DERIVED from the cavity it hangs into, not typed in. At tipH
  // 5.2 it spanned y 4.9..10.7 against a lid occupying 0..9.0 - it passed
  // straight through the closed lid, which is the same class of error as the
  // slot above and equally invisible in a still.
  const LID_CAVITY = 2.0;                       // floor thickness of the lid cup
  const TIP_CLEAR = 0.6;                        // silicone must not be crushed
  const tipReach = Math.max(1.2, lidH - LID_CAVITY - TIP_CLEAR);
  const tipPts = [];
  for (let i = 0; i <= 10; i++) {
    const a = ((i / 10) * Math.PI) / 2;
    tipPts.push([(cp.tipDia / 2) * Math.cos(a), -tipReach * Math.sin(a)]);
  }
  tipPts.unshift([cp.tipDia / 2, 0.6]);
  const tip = add(deck, S.lathe(tipPts, q.latheSeg), M.silicone, 'spf.tip');
  tip.renderOrder = 1;

  // --- the dispensed product ------------------------------------------------
  // MISSING SPEC FEATURE: the brief specified a working squeeze tube and nothing
  // ever came out of it. A bead of SPF forms at the aperture as the tube is
  // squeezed, hanging from the tip.
  //
  // OPAQUE, deliberately. A transmissive fluid is excluded from the buffer other
  // transmissive objects refract, so a transparent product hanging off a
  // transparent tip renders as nothing at all (studio lesson, #12).
  //
  // Parented to `deck`, so it inherits the lift and tilt and stays on the nozzle
  // wherever the mechanism has carried it.
  const beadMat = M.cream.clone();
  beadMat.color = new THREE.Color(PRODUCTS.spf.body).offsetHSL(0, -0.10, 0.06);
  const BEAD_R = 3.4;
  const beadPts = [[0, 0]];
  for (let i = 1; i <= 9; i++) {
    const a = (i / 9) * Math.PI * 0.92;
    // a hanging droplet: round at the bottom, drawn to a pendant neck at the top
    beadPts.push([BEAD_R * Math.sin(a) * (0.35 + 0.65 * Math.sin(a)), -BEAD_R * Math.cos(a)]);
  }
  const bead = add(deck, S.lathe(beadPts, q.latheSeg), beadMat, 'spf.bead');
  bead.castShadow = false;
  // Parked INSIDE the nozzle at zero size when nothing is being dispensed.
  // Box3.setFromObject ignores `visible`, so a hidden bead hanging below the
  // aperture still drags the product's measured bounds under the table - which
  // then fails the floor-contact assertion for a mesh nobody can see.
  bead.visible = false;
  bead.scale.setScalar(0.001);
  bead.position.y = mm(-tipReach * 0.5);

  present.add(deck);

  // The cap body, above the deck, carrying the tube's neck.
  const capBase = new THREE.Group();
  capBase.name = 'spf.capBase';
  capBase.position.y = mm(lidH);
  add(capBase, S.lathe([
    [cp.dia / 2, 0], [cp.dia / 2, cp.baseH - 1.4],
  ].concat((() => {
    const p = [];
    for (let i = 1; i <= 4; i++) {
      const a = (i / 4) * (Math.PI / 2);
      p.push([cp.dia / 2 - 1.4 * (1 - Math.cos(a)), cp.baseH - 1.4 + 1.4 * Math.sin(a)]);
    }
    return p;
  })().concat([[cp.dia / 2 - 1.4, cp.baseH + cp.neckGrip]])), q.latheSeg), closure, 'spf.capBody');
  present.add(capBase);

  // --- the tube itself ------------------------------------------------------
  const tubeGroup = new THREE.Group();
  tubeGroup.name = 'spf.tube';
  tubeGroup.position.y = mm(cp.lidH + cp.baseH);
  const tube = S.squeezeTube(P, q);
  const tex = TEX.wrapLabel(PRODUCTS.spf, {
    W: P.W, D: P.D, r: P.D / 2,
    bodyH: P.bodyH,
    profileLen: tube.profileLen,
    tilt: BRAND.wordmarkTiltDeg,
    wordmarkVertical: false, wordmarkSpan: 0.86, wordmarkAt: 0.74,
  }, { W: 1280 });
  const tubeMat = packMaterial(M, tex);
  add(tubeGroup, tube.bodyGeo, tubeMat, 'spf.tubeBody');
  add(tubeGroup, tube.crimpGeo, tubeMat, 'spf.crimp');

  // The crimp's ribs. A heat seal is pressed by a knurled jaw and the ribbing is
  // the clearest tell that this is a sealed tube and not a moulded bottle.
  const ribGroup = new THREE.Group();
  const ribGeo = new THREE.CylinderGeometry(mm(0.42), mm(0.42), mm(P.crimpT + 0.5), 6);
  ribGeo.rotateX(Math.PI / 2);
  const ribMesh = new THREE.InstancedMesh(ribGeo, tubeMat, P.crimpRibN);
  ribMesh.name = 'spf.crimpRibs';
  ribMesh.castShadow = true;
  const dummy = new THREE.Object3D();
  // The crimp sweep runs from y = bodyH to y = bodyH + crimpH in the tube's own
  // frame. An earlier version added the shoulder height on top of that as well,
  // which is already inside bodyH, and left the whole rib field hovering 10 mm
  // above the seal it belongs to - clearly visible in any elevation and
  // invisible in the source.
  const crimpY = P.bodyH + P.crimpH * 0.60;
  for (let i = 0; i < P.crimpRibN; i++) {
    const u = (i + 0.5) / P.crimpRibN;
    dummy.position.set(mm((u - 0.5) * P.crimpW * 0.94), mm(crimpY), 0);
    dummy.updateMatrix();
    ribMesh.setMatrixAt(i, dummy.matrix);
  }
  ribGroup.add(ribMesh);
  tubeGroup.add(ribGroup);

  present.add(tubeGroup);

  // --- how far the product must rise before the lid can swing ---------------
  // DERIVED, not chosen. The lid's furthest point from the hinge is the far edge
  // of its crown: radially (dia/2 + standoff) across and lidH down. Swinging
  // through openDeg sweeps that point to its lowest at the hinge's own height
  // minus that radius, so the product has to be at least that high off the table
  // plus a stated clearance.
  // Three terms, all closed form:
  //   swingDrop  the lid's far crown corner swings to swingR below the hinge,
  //              and the hinge is lidH above the product's own base.
  //   tiltDrop   tilting about the base centre drops the cap's leading edge by
  //              (dia/2) sin(tilt). Leaving this term out is what let the tube
  //              dip 7.08 mm through the table at cap=0.6 - the endpoints were
  //              both clear and the MIDDLE of the move was not.
  //   tableClear the stated air gap.
  const swingR = Math.hypot(cp.lidH, cp.dia / 2 + cp.hingeStandoff);
  //
  // A closed form on each term separately is NOT enough here, and the build
  // proved it: swingDrop + tiltDrop + tableClear gave 16.08 mm and the tube
  // still dipped 3.20 mm through the table at t = 0.65. The two rotations share
  // an axis, so the tilt rotates the ALREADY-SWINGING lid further down and the
  // terms compound rather than add. Both endpoints were clear; the middle was
  // not - the exact failure mode the "solve the path, not the poses" rule names.
  //
  // So the lift is solved over the whole path against the lid's own corner set,
  // which is exact for the mechanism (the lid is rigid, so four corners bound
  // it) and cheap. Still derived, never eyeballed.
  const hingeZ = -(cp.dia / 2 + cp.hingeStandoff);
  const lidCorners = [
    [0, 0], [-cp.lidH, 0],
    [0, cp.dia + 2 * cp.hingeStandoff], [-cp.lidH, cp.dia + 2 * cp.hingeStandoff],
  ];
  const scheduleRise = (k) => { const r = THREE.MathUtils.clamp(k / 0.40, 0, 1); return r * r * (3 - 2 * r); };
  const scheduleFlip = (k) => THREE.MathUtils.clamp((k - 0.30) / 0.70, 0, 1);
  //
  // Lift enters linearly through the rise schedule, so the requirement at each
  // sample is just (tableClear - y) / rise and the answer is their maximum. One
  // pass, no iteration.
  const liftForOpen = (() => {
    let need = 0;
    for (let i = 0; i <= 120; i++) {
      const k = i / 120;
      const flip = scheduleFlip(k);
      // Before the lid starts to move the product is simply STANDING, and it is
      // supposed to be: demanding table clearance there divides by a rise that
      // is still ~0 and the solve runs away (it returned 1951 mm). The
      // constraint only exists once the lid is actually swinging, and by then
      // the rise schedule is already at 0.84.
      if (flip <= 0) continue;
      const rise = scheduleRise(k);
      const phi = THREE.MathUtils.degToRad(cp.openDeg) * flip;
      const th = THREE.MathUtils.degToRad(cp.tiltDeg) * rise;
      for (const [dy, dz] of lidCorners) {
        const py = cp.lidH + (dy * Math.cos(phi) - dz * Math.sin(phi));
        const pz = hingeZ + (dy * Math.sin(phi) + dz * Math.cos(phi));
        const wy = py * Math.cos(th) - pz * Math.sin(th);
        need = Math.max(need, (cp.tableClear - wy) / rise);
      }
    }
    return Math.max(0, need);
  })();

  // Now PROVE the solve, over the same path, using the lift it produced. The
  // solve and the check are deliberately separate passes: the first computes a
  // lift, the second asks whether that lift actually keeps every corner of the
  // lid off the table at every instant. An algebra slip in the first would
  // otherwise be invisible, because a wrong number still returns a number.
  overPath('spf: lid corners clear the table across the whole swing', 240, (k) => {
    const flip = scheduleFlip(k);
    if (flip <= 0) return Infinity;          // still standing, nothing swinging
    const rise = scheduleRise(k);
    const phi = THREE.MathUtils.degToRad(cp.openDeg) * flip;
    const th = THREE.MathUtils.degToRad(cp.tiltDeg) * rise;
    let lowest = Infinity;
    for (const [dy, dz] of lidCorners) {
      const py = cp.lidH + (dy * Math.cos(phi) - dz * Math.sin(phi));
      const pz = hingeZ + (dy * Math.sin(phi) + dz * Math.cos(phi));
      lowest = Math.min(lowest, py * Math.cos(th) - pz * Math.sin(th) + liftForOpen * rise);
    }
    return lowest;
  }, cp.tableClear - 0.01, 'tilt and hinge share an axis, so their contributions compound mid-swing');

  const api = {
    height: P.H,
    footprint: { r: cp.dia / 2 },
    openDeg: cp.openDeg,
    swingR,
    liftForOpen,
    // ONE t drives a compound move, the same rig shape as the bag's
    // zip-before-lift: the product is PICKED UP first and the lid only swings
    // once there is room under it.
    //
    // This exists because a tube that stands on its cap physically cannot be
    // opened while it is standing - the table is where the lid needs to go. The
    // previous build dodged that by laying the tube down in one shot preset and
    // left the default standing pose swinging the lid straight through the
    // floor, which is what "doesn't read as mechanically sensible" meant.
    setCap(t) {
      const k = THREE.MathUtils.clamp(t, 0, 1);
      const rise = THREE.MathUtils.clamp(k / 0.40, 0, 1);
      const eased = rise * rise * (3 - 2 * rise);
      present.position.y = mm(liftForOpen * eased);
      present.rotation.x = THREE.MathUtils.degToRad(cp.tiltDeg) * eased;
      // The flip starts at 0.30, so there is a real overlap where the tube is
      // still rising and the lid has just begun to crack open.
      const flip = THREE.MathUtils.clamp((k - 0.30) / 0.70, 0, 1);
      lidPivot.rotation.x = THREE.MathUtils.degToRad(cp.openDeg) * flip;
      api._capT = k;
      api._emit();
    },
    // The tube's squeeze. Still a section scale rather than a true non-uniform
    // deformation - stated as an approximation - but it now also DISPENSES.
    setSqueeze(t) {
      const k = THREE.MathUtils.clamp(t, 0, 1);
      tubeGroup.scale.set(1 - 0.10 * k, 1 + 0.03 * k, 1 + 0.20 * k);
      api._squeezeT = k;
      api._emit();
    },
    _capT: 0,
    _squeezeT: 0,
    // Product only appears when the cap is actually OPEN and the tube is being
    // squeezed. Gating on both is the point: a bead emerging through a shut lid
    // would be exactly the kind of physically impossible detail this pass exists
    // to remove.
    _emit() {
      const open = THREE.MathUtils.clamp((api._capT - 0.55) / 0.45, 0, 1);
      const amt = open * api._squeezeT;
      bead.visible = amt > 0.02;
      if (!bead.visible) { bead.scale.setScalar(0.001); bead.position.y = mm(-tipReach * 0.5); return; }
      // The bead grows as more is squeezed out, and sags a little as it does.
      const s = 0.35 + 0.65 * amt;
      bead.scale.set(s, s * (1 + 0.25 * amt), s);
      bead.position.y = mm(-tipReach - BEAD_R * 0.35 * s);
    },
    bead,
    lidPivot,
    tubeGroup,
    present,
  };
  api.setCap(0); api.setSqueeze(0);
  return { group, api };
}

export const BUILDERS = {
  cleanser: buildCleanser,
  toner: buildToner,
  serum: buildSerum,
  moisturizer: buildMoisturizer,
  spf: buildSpf,
};
