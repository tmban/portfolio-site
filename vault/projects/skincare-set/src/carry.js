// Drag and carry: every product and the bag picks up, moves, and drops, and a
// product dropped over an open case goes INTO it in whatever order the user
// works. No fixed slots, no scripted packing sequence.
//
// WHY NOTHING IS REPARENTED INTO THE BAG
// ---------------------------------------------------------------------------
// Making a carried product a child of the bag is the obvious implementation and
// it is the wrong one here, for a reason that has nothing to do with transforms:
// tools/check.js asserts containment by comparing VV.bounds(product) against
// VV.bounds('bag'), and Box3 unions a whole subtree. Parent the contents into
// the bag and the bag's box grows to include them, so "is the product inside the
// bag" becomes "is the product inside a box drawn round the product" - an
// assertion that cannot fail. It would also silently inflate every camera fit
// that frames the bag, and break the exterior-dimension checks the same way.
//
// So containment is a SET, not a parenting, and the bag carries its contents by
// translating them with it. That is exact, because a carry only ever translates:
// nothing here rotates the bag, and the two staging functions re-place every
// object from scratch anyway.

import * as THREE from 'three';
import { mm, BAG, TABLE } from './params.js';

const Y = new THREE.Vector3(0, 1, 0);

// The lying pose, at zero yaw. IDENTICAL to the one stagePacked() uses, so a
// product carried into the case lands in exactly the pose the packing solution
// was gated against.
const Q_LYING = new THREE.Quaternion().setFromEuler(
  new THREE.Euler(-Math.PI / 2, 0, -Math.PI / 2, 'XYZ')
);
const Q_STANDING = new THREE.Quaternion();

// Yaw is composed on the OUTSIDE of the pose, as a real world-space yaw. Writing
// it into the middle slot of an XYZ Euler - rotation.set(-PI/2, yaw, -PI/2) -
// applies it in an intermediate frame instead, which is fine for the packing
// yaw it was written for and wrong the moment a bag yaw has to compose with it.
function poseQuat(pose, yaw) {
  return new THREE.Quaternion().setFromAxisAngle(Y, yaw)
    .multiply(pose === 'lying' ? Q_LYING : Q_STANDING);
}

// Clearance held between packed items, and between an item and the interior
// wall. Real washbag contents touch; this is here so that "not intersecting"
// survives a float epsilon, not to model anything.
const PACK_CLEAR = 1.5;    // mm
const TABLE_CLEAR = 9.0;   // mm between things standing on the table
const CARRY_LIFT = 34.0;   // mm an item rises while it is being carried

// THE RESOLVER SNAPS TO CONTACT, and the reason is arithmetic rather than taste.
// The three lying bottles are 47.0 + 44.4 + 42.7 = 134.1 mm across a 141 mm
// interior, so the whole packing has 6.9 mm of slack in it. A resolver that
// drops each item at the nearest FREE point leaves a sliver of that slack either
// side of everything it places, and the case runs out after four - which is what
// the first build of this did, 3 to 4 items packed out of 5 depending on order,
// with no overlap and no complaint, because "did it fit" and "did it collide"
// are different questions.
//
// So an item never floats: it lands flush against a wall or against the face of
// something already in there. That is also just what things do in a bag.

export function buildCarry({ world, products, bag, KEYS }) {
  // --- pose boxes ----------------------------------------------------------
  // Measured once, from the built geometry, in each pose at zero yaw and with
  // the origin at the world origin. Because a carried product always shares the
  // bag's yaw, this measured box IS its box in the bag's own frame, offset by
  // its position - so every placement decision below is arithmetic on numbers
  // that came off the actual meshes rather than off params.
  //
  // MEASURED IN BOTH PACKED STATES, WHICH IS NOT A DETAIL. The moisturizer's
  // spatula rests on the TABLE 52 mm in front of its jar, so measured in its
  // table state the jar is 145.9 mm deep - deeper than the 141 mm case - and the
  // solver concluded the moisturizer does not fit in its own bag. It measures
  // 56.5 mm packed. A product with a detachable part has two different sizes and
  // asking for "its" size is the wrong question.
  const boxOf = (p, pose) => {
    p.group.quaternion.copy(poseQuat(pose, 0));
    p.group.position.set(0, 0, 0);
    p.group.updateWorldMatrix(true, true);
    const b = new THREE.Box3().setFromObject(p.group);
    return { min: b.min.clone(), max: b.max.clone(), size: b.getSize(new THREE.Vector3()) };
  };

  const poseBox = {};   // packed state: every in-case decision
  const tableBox = {};  // table state: every on-table decision
  for (const k of KEYS) {
    const p = products[k];
    const q0 = p.group.quaternion.clone();
    const p0 = p.group.position.clone();
    const v0 = p.group.visible;
    p.group.visible = true;

    if (p.api.setPacked) p.api.setPacked(true);
    poseBox[k] = { standing: boxOf(p, 'standing'), lying: boxOf(p, 'lying') };
    if (p.api.setPacked) p.api.setPacked(false);
    tableBox[k] = boxOf(p, 'standing');

    p.group.quaternion.copy(q0);
    p.group.position.copy(p0);
    p.group.visible = v0;
    p.group.updateWorldMatrix(true, true);
  }

  // --- the interior, in world units, in the bag's own frame ----------------
  const IN = {
    x0: mm(-BAG.inner.L / 2), x1: mm(BAG.inner.L / 2),
    z0: mm(-BAG.inner.D / 2), z1: mm(BAG.inner.D / 2),
    y0: mm(BAG.wall), y1: mm(BAG.wall + BAG.inner.H),
  };
  const clear = mm(PACK_CLEAR);

  // A product too tall to stand under the lid lies down. DERIVED, not listed:
  // this is the rule that produced the packing solution in params.js rather than
  // a restatement of it, so a bottle that changes height re-poses itself.
  const poseFor = (k) =>
    (poseBox[k].standing.size.y <= IN.y1 - IN.y0 ? 'standing' : 'lying');

  // Does this item physically fit the case in this pose, at all?
  function fits(k, pose) {
    const s = poseBox[k][pose].size;
    return s.x <= IN.x1 - IN.x0 && s.z <= IN.z1 - IN.z0 && s.y <= IN.y1 - IN.y0;
  }

  const carried = new Set();

  // --- placement -----------------------------------------------------------
  // Footprint of item k, in the bag's frame, if its origin sits at (x, z).
  const rectAt = (k, pose, x, z) => {
    const b = poseBox[k][pose];
    return { x0: x + b.min.x, x1: x + b.max.x, z0: z + b.min.z, z1: z + b.max.z };
  };
  const overlaps = (a, b, pad) =>
    a.x0 < b.x1 + pad && b.x0 < a.x1 + pad && a.z0 < b.z1 + pad && b.z0 < a.z1 + pad;

  // Every already-packed item's footprint, in the bag's frame.
  function occupied(except) {
    const out = [];
    for (const k of carried) {
      if (k === except) continue;
      const p = products[k];
      const local = bag.group.worldToLocal(p.group.position.clone());
      out.push(rectAt(k, p.group.userData.pose || poseFor(k), local.x, local.z));
    }
    return out;
  }

  // The nearest valid origin to (wantX, wantZ), or null if the case is full.
  function solveSlot(k, pose, wantX, wantZ) {
    const b = poseBox[k][pose];
    const lo = { x: IN.x0 - b.min.x + clear, z: IN.z0 - b.min.z + clear };
    const hi = { x: IN.x1 - b.max.x - clear, z: IN.z1 - b.max.z - clear };
    if (lo.x > hi.x || lo.z > hi.z) return null;

    const others = occupied(k);
    const free = (x, z) => !others.some((o) => overlaps(rectAt(k, pose, x, z), o, clear));

    const cx = THREE.MathUtils.clamp(wantX, lo.x, hi.x);
    const cz = THREE.MathUtils.clamp(wantZ, lo.z, hi.z);

    // Contact positions on each axis: flush to either wall, flush to either face
    // of anything already packed, plus the requested value itself so an item can
    // slide ALONG a contact rather than only sitting in a corner.
    const axis = (loV, hiV, want, bMin, bMax, faces) => {
      const out = [want];
      out.push(loV, hiV);
      for (const f of faces) { out.push(f[1] + clear - bMin); out.push(f[0] - clear - bMax); }
      return [...new Set(out.map((v) => THREE.MathUtils.clamp(v, loV, hiV)))];
    };
    const xs = axis(lo.x, hi.x, cx, b.min.x, b.max.x, others.map((o) => [o.x0, o.x1]));
    const zs = axis(lo.z, hi.z, cz, b.min.z, b.max.z, others.map((o) => [o.z0, o.z1]));

    let best = null, bestD = Infinity;
    for (const x of xs) for (const z of zs) {
      const d = (x - cx) * (x - cx) + (z - cz) * (z - cz);
      if (d >= bestD) continue;
      if (!free(x, z)) continue;
      best = { x, z }; bestD = d;
    }
    return best;
  }

  // Put k into the case near the world point it was dropped at. Returns false
  // and leaves the item alone if there is no room, so the caller can fall back
  // to the table rather than pushing geometry through leather.
  function placeInBag(k, wantWorld) {
    const pose = poseFor(k);
    if (!fits(k, pose)) return false;
    const p = products[k];
    const want = bag.group.worldToLocal((wantWorld || p.group.position).clone());
    const slot = solveSlot(k, pose, want.x, want.z);
    if (!slot) return false;

    // The geometry has to end up in the state its box was measured in.
    if (p.api.setPacked) p.api.setPacked(true);
    const b = poseBox[k][pose];
    const local = new THREE.Vector3(slot.x, IN.y0 - b.min.y, slot.z);
    p.group.position.copy(bag.group.localToWorld(local));
    p.group.quaternion.copy(poseQuat(pose, bag.group.rotation.y));
    p.group.userData.pose = pose;
    p.group.updateWorldMatrix(true, true);
    carried.add(k);
    return true;
  }

  // --- the table -----------------------------------------------------------
  // Exterior footprint of the case, in its own frame, inflated by the item's
  // half-extents, so an item never lands standing inside the bag's outline.
  function pushOffBag(k, x, z) {
    const b = tableBox[k];
    const l = bag.group.worldToLocal(new THREE.Vector3(x, 0, z));
    const ex = mm(bag.api.outer.L / 2) - b.min.x + mm(TABLE_CLEAR);
    const ez = mm(bag.api.outer.D / 2) - b.min.z + mm(TABLE_CLEAR);
    const px = mm(bag.api.outer.L / 2) - b.max.x + mm(TABLE_CLEAR);
    const pz = mm(bag.api.outer.D / 2) - b.max.z + mm(TABLE_CLEAR);
    if (l.x > -ex && l.x < px && l.z > -ez && l.z < pz) {
      // Out along whichever wall is nearest.
      const d = [
        { v: l.x - (-ex), set: () => { l.x = -ex; } },
        { v: px - l.x, set: () => { l.x = px; } },
        { v: l.z - (-ez), set: () => { l.z = -ez; } },
        { v: pz - l.z, set: () => { l.z = pz; } },
      ].sort((a, c) => a.v - c.v)[0];
      d.set();
    }
    const w = bag.group.localToWorld(l);
    return { x: w.x, z: w.z };
  }

  function placeOnTable(k, wantWorld) {
    const p = products[k];
    if (p.api.setPacked) p.api.setPacked(false);
    const want = (wantWorld || p.group.position).clone();
    let { x, z } = pushOffBag(k, want.x, want.z);

    // Then off any other product standing out. Circles, because on the table
    // everything is upright and a radius is what the contact term uses anyway.
    const r = (key) => products[key].api.footprint.r;
    for (let pass = 0; pass < 8; pass++) {
      let moved = false;
      for (const other of KEYS) {
        if (other === k || carried.has(other)) continue;
        const o = products[other].group.position;
        const dx = x - o.x, dz = z - o.z;
        const need = mm(r(k) + r(other) + TABLE_CLEAR);
        const d = Math.hypot(dx, dz);
        if (d >= need) continue;
        const ux = d > 1e-6 ? dx / d : 1, uz = d > 1e-6 ? dz / d : 0;
        x = o.x + ux * need; z = o.z + uz * need;
        moved = true;
      }
      if (!moved) break;
    }
    ({ x, z } = pushOffBag(k, x, z));

    const b = tableBox[k];
    p.group.quaternion.copy(poseQuat('standing', 0));
    p.group.position.set(x, -b.min.y, z);
    p.group.userData.pose = 'standing';
    p.group.updateWorldMatrix(true, true);
    carried.delete(k);
    return true;
  }

  // --- carrying ------------------------------------------------------------
  let held = null;

  function begin(id, grabWorld) {
    const obj = id === 'bag' ? bag.group : products[id]?.group;
    if (!obj) return false;
    held = {
      id,
      base: obj.position.clone(),
      grab: grabWorld.clone(),
      lift: 0,
      // Contents move WITH the case, so a half-packed bag can be picked up and
      // set down somewhere else without spilling.
      riders: id === 'bag'
        ? [...carried].map((k) => ({ k, at: products[k].group.position.clone() }))
        : [],
    };
    if (id !== 'bag') carried.delete(id);
    return true;
  }

  function move(atWorld) {
    if (!held) return;
    const obj = held.id === 'bag' ? bag.group : products[held.id].group;
    held.lift = Math.min(1, held.lift + 0.18);
    const d = new THREE.Vector3().subVectors(atWorld, held.grab);
    // The case slides; a product is lifted clear and flown.
    const up = held.id === 'bag' ? 0 : mm(CARRY_LIFT) * held.lift;
    obj.position.set(held.base.x + d.x, held.base.y + up, held.base.z + d.z);
    for (const r of held.riders) {
      products[r.k].group.position.set(r.at.x + d.x, r.at.y, r.at.z + d.z);
    }
  }

  // Drop. A product goes into the case if it was let go over the interior and
  // the case is open enough to admit it; otherwise it lands on the table.
  function end(openT) {
    if (!held) return null;
    const id = held.id;
    held = null;
    if (id === 'bag') return { id, into: false };

    const p = products[id];
    const at = p.group.position.clone();
    const l = bag.group.worldToLocal(at.clone());
    const over = l.x > IN.x0 && l.x < IN.x1 && l.z > IN.z0 && l.z < IN.z1;
    // The leaves start parting at 0.45 of the open move; below that the case is
    // still shut and there is nothing to drop through.
    const open = openT > 0.55;
    if (over && open && placeInBag(id, at)) return { id, into: true };
    placeOnTable(id, at);
    return { id, into: false, refused: over && open };
  }

  function cancel() { held = null; }

  // --- bookkeeping ---------------------------------------------------------
  // The staging functions own every position, so they own this too.
  const setAll = (on) => { carried.clear(); if (on) for (const k of KEYS) carried.add(k); };

  // Footprints for the contact term, from where things ACTUALLY are now rather
  // than from where a staging function put them.
  function feet() {
    const out = [];
    for (const k of KEYS) {
      if (carried.has(k)) continue;
      const p = products[k];
      out.push({
        x: p.group.position.x / mm(1), z: p.group.position.z / mm(1),
        r: p.api.footprint.r * 1.06,
        rz: (p.api.footprint.rz || p.api.footprint.r) * 1.06,
      });
    }
    out.push({
      x: bag.group.position.x / mm(1), z: bag.group.position.z / mm(1),
      L: bag.api.outer.L, D: bag.api.outer.D, rot: bag.group.rotation.y,
    });
    return out;
  }

  return {
    poseBox, tableBox, poseFor, fits, interior: IN,
    carried, isCarried: (k) => carried.has(k), setAll,
    placeInBag, placeOnTable, begin, move, end, cancel, feet,
    get holding() { return held ? held.id : null; },
  };
}
