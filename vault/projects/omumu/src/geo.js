// Small geometry kernel. No character or village knowledge lives here.
//
// One function generates every hand-written index buffer in the build, and it
// self-checks its own winding. The studio log has three separate entries about
// this: a backwards-wound shell does not look like a winding bug, it looks like
// a missing part or a lighting problem, and it costs a render every time.

import * as THREE from '../vendor/three.module.js';

const TAU = Math.PI * 2;

// Lofts a stack of elliptical rings into a closed, domed tube.
//
// rows: [{ y, rx, rz, ox?, oz? }] bottom to top. ox/oz offset the ring's centre,
//       which is what lets a torso lean or a limb bend without a second mesh.
// Both ends are closed with THREE concentric sub-rings down to a pole rather
// than one fan from the centre. A single fan over a 0.15 m shoulder gives
// triangles long enough to interpolate their own shading across, which is the
// "a cap is not a fan" lesson from the espresso build at a smaller scale.
export function loftTube(rows, segments = 16, opts = {}) {
  const { domeBottom = 0.55, domeTop = 0.55, capRings = 3 } = opts;

  const all = [];
  // Bottom dome: sub-rings shrinking below the first real row.
  if (domeBottom > 0) {
    const r0 = rows[0];
    const drop = Math.min(r0.rx, r0.rz) * domeBottom;
    for (let k = capRings; k >= 1; k--) {
      const t = k / (capRings + 1);            // 1 at the row, 0 at the pole
      const s = Math.sin((t * Math.PI) / 2);   // circular falloff, no vertical tangent
      all.push({ y: r0.y - drop * Math.cos((t * Math.PI) / 2), rx: r0.rx * s, rz: r0.rz * s, ox: r0.ox || 0, oz: r0.oz || 0 });
    }
  }
  for (const r of rows) all.push({ ox: 0, oz: 0, ...r });
  if (domeTop > 0) {
    const rN = rows[rows.length - 1];
    const rise = Math.min(rN.rx, rN.rz) * domeTop;
    for (let k = 1; k <= capRings; k++) {
      const t = k / (capRings + 1);
      const s = Math.cos((t * Math.PI) / 2);
      all.push({ y: rN.y + rise * Math.sin((t * Math.PI) / 2), rx: rN.rx * s, rz: rN.rz * s, ox: rN.ox || 0, oz: rN.oz || 0 });
    }
  }

  const cols = segments + 1;   // seam vertex duplicated so uv can wrap
  const pos = [];
  const uv = [];
  for (let i = 0; i < all.length; i++) {
    const r = all[i];
    const v = i / (all.length - 1);
    for (let j = 0; j < cols; j++) {
      const a = (j / segments) * TAU;
      pos.push(r.ox + Math.cos(a) * r.rx, r.y, r.oz + Math.sin(a) * r.rz);
      uv.push(j / segments, v);
    }
  }

  // Winding derived once, here, rather than assumed per caller. For rows going
  // up in y and theta going counter-clockwise seen from +y, (a,c,b) faces out.
  const idx = [];
  for (let i = 0; i < all.length - 1; i++) {
    for (let j = 0; j < segments; j++) {
      const a = i * cols + j;
      const b = a + 1;
      const c = (i + 1) * cols + j;
      const d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// Votes every face's normal against its own offset from the tube's axis. A
// closed vertical sweep cannot be judged on the y component alone - its upper
// and lower halves cancel - so this dots against the radial direction instead.
// Returns the fraction facing outward; anything below 0.5 is inside out.
export function outwardFraction(geometry, axis = { x: 0, z: 0 }) {
  const p = geometry.getAttribute('position');
  const index = geometry.getIndex();
  let out = 0, total = 0;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), n = new THREE.Vector3(), r = new THREE.Vector3();
  for (let i = 0; i < index.count; i += 3) {
    a.fromBufferAttribute(p, index.getX(i));
    b.fromBufferAttribute(p, index.getX(i + 1));
    c.fromBufferAttribute(p, index.getX(i + 2));
    e1.subVectors(b, a); e2.subVectors(c, a);
    n.crossVectors(e1, e2);
    if (n.lengthSq() < 1e-12) continue;      // a degenerate face at a pole
    r.set((a.x + b.x + c.x) / 3 - axis.x, 0, (a.z + b.z + c.z) / 3 - axis.z);
    if (r.lengthSq() < 1e-10) continue;      // dead on the axis, no opinion
    total += 1;
    if (n.dot(r) > 0) out += 1;
  }
  return total ? out / total : 1;
}

// A capsule spanning exactly `span` from y=0, along +y with dir 1 or -y with -1.
//
// SPAN IS TIP TO TIP, NOT CYLINDER LENGTH. three's CapsuleGeometry takes the
// cylinder length and adds a hemisphere at each end, so passing a bone length
// straight through overshoots the far joint by one radius. On a shin that is
// 5 cm of leg below the ankle, which puts the figure's shell through the floor
// while the foot itself sits correctly - and it reads as "the character is
// floating" when you then lift it clear. The subtraction is done here, once,
// rather than at nine call sites.
//
// dir exists so a limb that hangs downward is BUILT downward. The other obvious
// route - build it up and set scale.y = -1 - mirrors the mesh, and a mirrored
// mesh is a negative-determinant world matrix. three does compensate (it flips
// gl.frontFace per object), but relying on it puts every limb one refactor away
// from the inside-out shell failure that costs a render to diagnose.
export function limbCapsule(radius, span, radial = 12, dir = 1) {
  const cyl = Math.max(0.001, span - radius * 2);
  const g = new THREE.CapsuleGeometry(radius, cyl, 4, radial);
  g.translate(0, dir * (cyl / 2 + radius), 0);
  return g;
}

// An ellipsoid. Used for heads, hands, feet, fruit, pots.
export function ellipsoid(rx, ry, rz, w = 16, h = 12) {
  const g = new THREE.SphereGeometry(1, w, h);
  g.scale(rx, ry, rz);
  return g;
}

// A box with rounded-ish proportions, sitting on y=0 with its base at the origin.
export function slab(w, h, d) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(0, h / 2, 0);
  return g;
}

// A truncated cone standing on y=0. Wrappers, roofs, baskets, tree canopies.
export function cone(rBottom, rTop, h, radial = 12, open = false) {
  const g = new THREE.CylinderGeometry(rTop, rBottom, h, radial, 1, open);
  g.translate(0, h / 2, 0);
  return g;
}

// Deterministic noise from a string. Every villager, every prop scatter and
// every cloth pattern is seeded so the village is the same on every load and a
// screenshot means something.
export function seeded(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return function rng() {
    h += 0x6D2B79F5;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export { TAU };
