// The portafilter, and its engagement with the group head.
//
// THE LOCK IS A MECHANISM, NOT A STATE. The brief is explicit and so is the
// studio's own lesson from the earbuds ("an interaction is a mechanism, so solve
// its PATH, not just its endpoints"). A real portafilter goes in along the group
// axis until its lugs are above the collar ramps, and only THEN rotates - and as
// it rotates the ramps draw the whole unit UP against the gasket. Both phases
// exist here, they are gated against each other, and the rise is measured rather
// than asserted.
//
// Local frame: the basket axis is +y, the rim sits at y = 0, the handle runs
// along +z. That puts the origin exactly on the group head's own axis at its
// face, so seating is a placement and locking is a rotation about the part's own
// origin - no offset arithmetic in the animation.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { M, mm } from './params.js';
import { lathe } from './shapes.js';

const mesh = (g, m, name, parent) => {
  const o = new THREE.Mesh(g, m);
  o.name = name;
  o.castShadow = true;
  o.receiveShadow = true;
  if (parent) parent.add(o);
  return o;
};

export function buildPortafilter(mats, q) {
  const group = new THREE.Group();
  group.name = 'portafilter';
  const fit = {};
  const warn = [];
  const seg = Math.max(36, q.seg);

  // --- bowl and rim ---------------------------------------------------------
  // One revolve from the rim down to the spout boss, with the basket seat cut
  // into it. Real portafilters are a single machined body, so this is one lathe
  // rather than a stack of cylinders.
  const bowl = lathe([
    [0, 0.0],
    [M.pfBasketR + 1.0, 0.0],
    [M.pfBasketR + 1.0, -1.4],
    [M.pfBowlR, -3.0],
    [M.pfRimR, -3.4],
    [M.pfRimR, -M.pfRimT],
    [M.pfBowlR, -M.pfRimT - 2.2],
    [M.pfBowlR, -M.pfBowlH * 0.62],
    [M.pfBowlR - 5, -M.pfBowlH * 0.88],
    [M.pfBowlR - 11, -M.pfBowlH],
    [12, -M.pfBowlH - 5],
    [10, -M.pfBowlH - 9],
    [0, -M.pfBowlH - 9],
  ], seg);
  mesh(bowl, mats.chrome, 'pfBowl', group);

  // Inner wall of the bowl, drawn from the inside so the basket sits in a real
  // cavity rather than on a flat disc.
  const inner = lathe([
    [M.pfBasketR + 0.6, 0.0],
    [M.pfBasketR + 0.6, -M.pfBasketH - 2],
    [M.pfBasketR - 6, -M.pfBasketH - 6],
    [0, -M.pfBasketH - 6],
  ], seg);
  const im = mesh(inner, mats.chrome, 'pfBore', group);
  im.material = mats.chrome;

  // --- locking lugs ---------------------------------------------------------
  // Two, 180 degrees apart and PERPENDICULAR to the handle, which is where they
  // sit on the real part: that is what lets the handle sweep through its arc
  // while the lugs travel under the ramps.
  {
    const lugs = [];
    for (const base of [Math.PI / 2, -Math.PI / 2]) {
      const half = Math.asin((M.pfLugW / 2) / M.pfLugR);
      const g = new THREE.CylinderGeometry(
        mm(M.pfLugR), mm(M.pfLugR), mm(M.pfLugH), 14, 1, false, base - half, half * 2);
      g.translate(0, mm(-M.pfRimT * 0.5), 0);
      lugs.push(g);
      // The lug's own top face is what rides the ramp; give it a lead-in bevel
      // or it catches on the first degree of rotation.
      const lead = new THREE.CylinderGeometry(
        mm(M.pfLugR), mm(M.pfLugR - 1.6), mm(1.6), 14, 1, false, base - half, half * 2);
      lead.translate(0, mm(-M.pfRimT * 0.5 + M.pfLugH * 0.5 + 0.8), 0);
      lugs.push(lead);
    }
    mesh(mergeGeometries(lugs, false), mats.chrome, 'pfLugs', group);
    fit.lugR = M.pfLugR;
    fit.lugSpanDeg = 2 * Math.asin((M.pfLugW / 2) / M.pfLugR) * 180 / Math.PI;
  }

  // --- filter basket and puck ----------------------------------------------
  {
    const basket = lathe([
      [M.pfBasketR, 1.2], [M.pfBasketR, 0.4], [M.pfBasketR - 0.9, -0.6],
      [M.pfBasketR - 0.9, -M.pfBasketH + 5], [M.pfBasketR - 5, -M.pfBasketH],
      [0, -M.pfBasketH],
      [0, -M.pfBasketH + 1.0], [M.pfBasketR - 6, -M.pfBasketH + 1.0],
      [M.pfBasketR - 1.9, -M.pfBasketH + 5.6], [M.pfBasketR - 1.9, -0.2],
    ], seg);
    mesh(basket, mats.chrome, 'pfBasket', group);

    // The puck. A dosed basket is what says the machine is mid-use rather than
    // showroom, and it is the only high-frequency relief on the whole object.
    const puck = new THREE.CylinderGeometry(mm(M.pfBasketR - 2.4), mm(M.pfBasketR - 3.2), mm(11), 40);
    puck.translate(0, mm(-M.pfBasketH + 10), 0);
    mesh(puck, mats.grounds, 'pfPuck', group);
  }

  // --- twin spouts ----------------------------------------------------------
  {
    const spouts = [];
    for (const s of [-1, 1]) {
      const drop = M.spoutDrop;
      const g = new THREE.CylinderGeometry(mm(M.spoutR * 0.62), mm(M.spoutR), mm(drop * 0.62), 18, 1, true);
      const m4 = new THREE.Matrix4()
        .makeRotationZ(s * M.spoutSplay)
        .setPosition(mm(s * M.spoutX), mm(-M.pfBowlH - 9 - drop * 0.31), 0);
      spouts.push(g.applyMatrix4(m4));
      // Tip ring, so the outlet is an edge rather than an open tube end.
      const t = new THREE.TorusGeometry(mm(M.spoutR * 0.62), mm(0.7), 6, 16);
      t.rotateX(Math.PI / 2);
      const m5 = new THREE.Matrix4()
        .makeRotationZ(s * M.spoutSplay)
        .setPosition(mm(s * M.spoutX), mm(-M.pfBowlH - 9 - drop * 0.62), 0);
      spouts.push(t.applyMatrix4(m5));
    }
    // The boss the two spouts come out of.
    const boss = lathe([[0, -M.pfBowlH - 5], [13, -M.pfBowlH - 5], [16, -M.pfBowlH - 9],
                        [14, -M.pfBowlH - 13], [0, -M.pfBowlH - 13]], 24);
    spouts.push(boss);
    mesh(mergeGeometries(spouts, false), mats.chrome, 'pfSpouts', group);
  }

  // Where the coffee actually leaves. Read off the geometry above rather than
  // typed, so it cannot drift when the spout changes.
  const spoutTips = [-1, 1].map((s) => new THREE.Vector3(
    mm(s * M.spoutX + Math.sin(s * M.spoutSplay) * -M.spoutDrop * 0.62),
    mm(-M.pfBowlH - 9 - M.spoutDrop * 0.62),
    0));
  fit.spoutTipY = spoutTips[0].y / 0.1;

  // --- handle ---------------------------------------------------------------
  {
    const hz0 = M.pfRimR - 4;
    const ferrule = lathe([
      [M.pfFerruleR * 0.55, 0], [M.pfFerruleR, 3],
      [M.pfFerruleR, M.pfFerruleL - 4], [M.pfFerruleR * 0.86, M.pfFerruleL],
      [0, M.pfFerruleL],
    ], 28);
    ferrule.rotateX(Math.PI / 2);
    const fm = new THREE.Matrix4().makeRotationX(M.pfHandleDrop);
    fm.setPosition(0, mm(-M.pfRimT - 3), mm(hz0));
    mesh(ferrule.applyMatrix4(fm), mats.chrome, 'pfFerrule', group);

    // Waisted handle: fat at the ferrule, pinched, then swelling to a rounded
    // butt. A straight taper reads as a dowel.
    const prof = [];
    const NH = 16;
    for (let i = 0; i <= NH; i++) {
      const t = i / NH;
      const waist = 1 - 0.22 * Math.sin(Math.PI * Math.min(1, t * 1.35));
      const r = (M.pfHandleR0 + (M.pfHandleR1 - M.pfHandleR0) * t) * waist;
      prof.push([r, t * M.pfHandleL]);
    }
    prof.push([M.pfHandleR1 * 0.72, M.pfHandleL + 5], [0, M.pfHandleL + 8]);
    const h = lathe(prof, 30);
    h.rotateX(Math.PI / 2);
    const hm = new THREE.Matrix4().makeRotationX(M.pfHandleDrop);
    hm.setPosition(0, mm(-M.pfRimT - 3), mm(hz0 + M.pfFerruleL - 2));
    mesh(h.applyMatrix4(hm), mats.blackGloss, 'pfHandle', group);
  }

  // -------------------------------------------------------------------------
  // engagement
  // -------------------------------------------------------------------------
  // t = 0     parked in the grinder cradle
  // t < 0.55  travelling to under the group and rising to the seat
  // t = 0.55  SEATED: rim on the gasket, lugs above the ramps, not yet turned
  // t > 0.55  TWISTING: rotating through lockDeg while the ramps draw it up
  // t = 1     LOCKED
  //
  // The gate is that the rotation cannot begin before the rim has arrived. That
  // is the same shape of constraint as the earbuds' "a bud must rise clear of
  // its well before it may rotate", and it is the difference between a lock and
  // a snap.
  const seat = new THREE.Vector3(mm(M.groupX), mm(M.groupFaceY), mm(M.groupZ));
  const park = new THREE.Vector3(mm(M.pfRestX), mm(M.pfRestY), mm(M.pfRestZ));
  const PHASE = 0.55;
  const ease = (x) => 1 - Math.pow(1 - x, 3);

  function setLock(t) {
    const tt = Math.min(1, Math.max(0, t));
    if (tt <= PHASE) {
      // Approach. Lift clear of the cradle first, then track across and up, so
      // the unit never drives through the cradle wall it is sitting in.
      const u = ease(tt / PHASE);
      const lift = Math.sin(Math.PI * Math.min(1, u * 1.25)) * mm(26);
      group.position.set(
        park.x + (seat.x - park.x) * u,
        park.y + (seat.y - park.y) * u + lift,
        park.z + (seat.z - park.z) * u);
      // It rests tilted in the cradle and comes level as it arrives.
      group.rotation.set(0.30 * (1 - u), -M.lockDeg, 0);
    } else {
      const u = ease((tt - PHASE) / (1 - PHASE));
      // The ramps draw it UP as it turns. This rise is the whole reason the lock
      // reads as engaging something rather than as a part rotating in mid air.
      group.position.set(seat.x, seat.y + mm(M.rampRise) * u, seat.z);
      group.rotation.set(0, -M.lockDeg * (1 - u), 0);
    }
    return tt;
  }

  fit.lockDeg = M.lockDeg * 180 / Math.PI;
  fit.rampRise = M.rampRise;
  fit.phase = PHASE;

  // --- the "would a human do this" arithmetic, printed ----------------------
  // A cup has to fit under the spouts with the tray in place. Every number in
  // this chain is derived; if any of them moves the check moves with it.
  const grilleTop = 14 + M.trayH + M.grilleT;
  const cupRim = grilleTop + M.cupH;
  const spoutOutletY = M.groupFaceY + M.rampRise + fit.spoutTipY;
  fit.grilleTop = grilleTop;
  fit.cupRim = cupRim;
  fit.spoutOutletY = spoutOutletY;
  fit.cupClearance = spoutOutletY - cupRim;
  if (fit.cupClearance < 4) {
    warn.push(`[portafilter] the spouts clear the cup rim by only ${fit.cupClearance.toFixed(1)} mm`
      + ` (outlets at y ${spoutOutletY.toFixed(1)}, rim at ${cupRim.toFixed(1)}).`
      + ` A cup that does not fit under the group is a would-a-human-do-this failure,`
      + ` not a rendering one.`);
  }
  // ...and the whole assembly has to clear the drip tray grille when locked.
  const lowest = M.groupFaceY + M.rampRise + (-M.pfBowlH - 13);
  fit.trayClearance = lowest - grilleTop;
  if (fit.trayClearance < 10) {
    warn.push(`[portafilter] only ${fit.trayClearance.toFixed(1)} mm between the spout boss`
      + ` and the grille; a cup will not pass under it`);
  }

  setLock(0);
  return { group, setLock, fit, warn, spoutTips, PHASE };
}

// ---------------------------------------------------------------------------
// the cup
// ---------------------------------------------------------------------------
// A double-wall espresso glass, plus the liquid surface that rises as the shot
// pulls. The liquid is a separate lathe whose height is driven, not a scaled
// solid: scaling a filled solid moves its BOTTOM as well as its top and the
// coffee appears to grow out of the middle of the glass.
export function buildCup(mats, q) {
  const group = new THREE.Group();
  group.name = 'cup';
  const seg = Math.max(32, q.seg);

  const outer = lathe([
    [0, 0], [M.cupR0, 0], [M.cupR0 + 1.2, 2.4],
    [M.cupR0 + 2.0, M.cupH * 0.30],
    [M.cupR1, M.cupH * 0.78], [M.cupR1, M.cupH],
    [M.cupR1 - M.cupWall, M.cupH],
    [M.cupR1 - M.cupWall, M.cupH * 0.78],
    [M.cupR0 + 2.0 - M.cupWall, M.cupH * 0.30],
    [M.cupR0 - 1.0, 4.0], [M.cupR0 - 3.0, 3.4], [0, 3.4],
  ], seg);
  const glass = new THREE.Mesh(outer, mats.glass);
  glass.name = 'cupGlass';
  glass.castShadow = false;             // a transmissive glass casting an opaque
  glass.receiveShadow = true;           // shadow reads as a plastic beaker
  group.add(glass);

  // Liquid: rebuilt on fill change rather than scaled.
  let liquid = null, cremaDisc = null;
  const rAt = (y) => {
    const t = Math.min(1, Math.max(0, y / M.cupH));
    const inner = t < 0.30
      ? (M.cupR0 - 1.0) + ((M.cupR0 + 2.0 - M.cupWall) - (M.cupR0 - 1.0)) * (t / 0.30)
      : (M.cupR0 + 2.0 - M.cupWall) + ((M.cupR1 - M.cupWall) - (M.cupR0 + 2.0 - M.cupWall)) * ((t - 0.30) / 0.70);
    return Math.max(1, inner - 0.35);
  };

  function setFill(f) {
    const frac = Math.min(1, Math.max(0, f));
    if (liquid) { group.remove(liquid); liquid.geometry.dispose(); liquid = null; }
    if (cremaDisc) { group.remove(cremaDisc); cremaDisc.geometry.dispose(); cremaDisc = null; }
    if (frac < 0.004) return;
    const top = 3.6 + (M.cupH * M.shotVolume) * frac;
    const prof = [[0, 3.6]];
    for (let i = 0; i <= 8; i++) {
      const y = 3.6 + (top - 3.6) * (i / 8);
      prof.push([rAt(y), y]);
    }
    prof.push([0, top]);
    liquid = new THREE.Mesh(lathe(prof, seg), mats.espresso);
    liquid.name = 'cupLiquid';
    group.add(liquid);

    // Crema. It only exists once there is enough shot to carry it, and it is
    // FAR lighter than the liquid under it - that contrast is the whole tell.
    const cr = rAt(top) - 0.2;
    const disc = new THREE.CylinderGeometry(mm(cr), mm(cr), mm(1.6), seg);
    disc.translate(0, mm(top - 0.4), 0);
    cremaDisc = new THREE.Mesh(disc, mats.crema);
    cremaDisc.name = 'cupCrema';
    // Crema builds through the pull rather than appearing at the end.
    cremaDisc.material = mats.crema.clone();
    cremaDisc.material.opacity = 1;
    cremaDisc.material.transparent = true;
    cremaDisc.material.opacity = Math.min(1, frac * 2.4);
    group.add(cremaDisc);
  }

  setFill(0);
  const surfaceY = (f) => 3.6 + (M.cupH * M.shotVolume) * Math.min(1, Math.max(0, f));
  return { group, setFill, surfaceY, rAt };
}
