// Shared builders for the hardware that appears in both products.
//
// Nothing here knows what product it is on. A fin stack is a fin stack whether
// it sits on a console's main chip or anywhere else, and a flexible ribbon
// cable is the same part in both.
//
// Everything returns a THREE.BufferGeometry in world units (cm); arguments are
// in millimetres, per the scale contract in params.js.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mm } from './params.js';
import { roundedRectShape, roundedBox, faceY } from './geo.js';

const M = (g, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => {
  const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz));
  m.setPosition(mm(x), mm(y), mm(z));
  return g.applyMatrix4(m);
};

// ---------------------------------------------------------------------------
// plates, boxes, boards
// ---------------------------------------------------------------------------

// A flat plate with an optional list of rectangular / circular cut-outs.
// ExtrudeGeometry builds it in the XY plane, so it is laid down onto XZ here
// and every caller can think in plan view.
// curveSegments is 12 by default, not 4. A circular hole is a Path arc and its
// resolution comes from this number: at 4, a button bezel's holes come out as
// literal squares, which is exactly what the first face-button render showed.
export function plate(w, d, t, r = 1.5, holes = [], curve = 12) {
  const shape = roundedRectShape(mm(w), mm(d), mm(r));
  for (const h of holes) {
    if (h.r !== undefined) {
      const c = new THREE.Path();
      c.absarc(mm(h.x), mm(-h.z), mm(h.r), 0, Math.PI * 2, true);
      shape.holes.push(c);
    } else {
      const p = roundedRectShape(mm(h.w), mm(h.d), mm(h.r0 ?? 0.6), THREE.Path);
      p.getPoints(24);
      const pts = p.getPoints(24).map((v) => new THREE.Vector2(v.x + mm(h.x), v.y - mm(h.z)));
      pts.reverse();
      shape.holes.push(new THREE.Path(pts));
    }
  }
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: mm(t), bevelEnabled: true, bevelThickness: mm(0.12),
    bevelSize: mm(0.12), bevelSegments: 1, curveSegments: curve,
  });
  g.rotateX(-Math.PI / 2);
  g.translate(0, mm(t / 2), 0);   // centred on its own thickness
  return g;
}

// A perforated panel: speaker grille, dust vent, chassis breather.
export function grille(w, d, t, cols, rows, holeR, r = 1.2) {
  const holes = [];
  const px = w / cols, pz = d / rows;
  for (let i = 0; i < cols; i++) {
    for (let j = 0; j < rows; j++) {
      const x = -w / 2 + px * (i + 0.5);
      const z = -d / 2 + pz * (j + 0.5) + (i % 2 ? pz * 0.25 : 0);
      if (Math.abs(x) > w / 2 - holeR - 1 || Math.abs(z) > d / 2 - holeR - 1) continue;
      holes.push({ x, z, r: holeR });
    }
  }
  return plate(w, d, t, r, holes, 8);
}

export function box(w, h, d) {
  return new THREE.BoxGeometry(mm(w), mm(h), mm(d));
}

export function cyl(r, h, seg = 24, r2 = null) {
  return new THREE.CylinderGeometry(mm(r2 ?? r), mm(r), mm(h), seg);
}

// ---------------------------------------------------------------------------
// fasteners and mounts
// ---------------------------------------------------------------------------

export function screwBoss(rOuter, rInner, h, seg = 16) {
  const g = new THREE.CylinderGeometry(mm(rOuter), mm(rOuter * 1.18), mm(h), seg, 1, true);
  const cap = new THREE.RingGeometry(mm(rInner), mm(rOuter), seg);
  cap.rotateX(-Math.PI / 2);
  cap.translate(0, mm(h / 2), 0);
  const bore = new THREE.CylinderGeometry(mm(rInner), mm(rInner), mm(h), seg, 1, true);
  bore.scale(-1, 1, 1);            // seen from inside
  return mergeGeometries([g, cap, bore], false);
}

// Pan-head machine screw with a cross recess. Small, but a teardown with no
// visible fasteners reads as a render of a toy.
export function screw(rHead, hHead, rShank, lShank, seg = 14) {
  const parts = [];
  const head = new THREE.CylinderGeometry(mm(rHead), mm(rHead * 0.94), mm(hHead), seg);
  parts.push(M(head, 0, hHead / 2, 0));
  const shank = new THREE.CylinderGeometry(mm(rShank), mm(rShank), mm(lShank), seg);
  parts.push(M(shank, 0, -lShank / 2, 0));
  // Recess: two crossed slots sunk into the head.
  const a = box(rHead * 1.45, hHead * 0.5, rHead * 0.34);
  parts.push(M(a, 0, hHead * 0.86, 0));
  const b = box(rHead * 0.34, hHead * 0.5, rHead * 1.45);
  parts.push(M(b, 0, hHead * 0.86, 0));
  return mergeGeometries(parts, false);
}

// ---------------------------------------------------------------------------
// connectors and ports
// ---------------------------------------------------------------------------

// Board-to-board / FPC connector: a moulded body with a row of contacts.
export function connector(w, d, h, pins = 12) {
  const parts = [box(w, h, d)];
  parts[0].translate(0, mm(h / 2), 0);
  const slot = box(w - 1.4, h * 0.55, d - 1.2);
  slot.translate(0, mm(h * 0.78), 0);
  slot.scale(-1, 1, 1);
  parts.push(slot);
  for (let i = 0; i < pins; i++) {
    const x = -w / 2 + (w / pins) * (i + 0.5);
    const p = box(w / pins * 0.42, h * 0.5, d * 0.72);
    p.translate(mm(x), mm(h * 0.5), 0);
    parts.push(p);
  }
  return { body: mergeGeometries([parts[0], parts[1]], false),
           pins: mergeGeometries(parts.slice(2), false) };
}

// A rectangular data port: outer shell, and a BackSide bore so the eye looks
// down a real barrel instead of at a flat plug. `tongue` is the plastic insert
// a flat data connector has; pass null for a plain rectangular opening.
export function port(w, h, depth, wallT = 0.5, tongue = null) {
  const shellParts = [];
  const outer = box(w, h, depth);
  outer.translate(0, 0, mm(-depth / 2));
  shellParts.push(outer);
  // The bore is drawn from the INSIDE, which the BackSide material handles.
  // Do not mirror the geometry to get that: scale(1,1,-1) reflects it about the
  // origin, so the barrel jumps to the far side of the face and pokes 12 mm out
  // of the back of the machine. The envelope check found it there.
  const inner = box(w - wallT * 2, h - wallT * 2, depth + 0.4);
  inner.translate(0, 0, mm(-depth / 2));
  const out = { shell: mergeGeometries(shellParts, false), bore: inner };
  if (tongue) {
    const t = box(w - wallT * 3.4, tongue.h, depth * 0.72);
    t.translate(0, mm(tongue.y), mm(-depth * 0.5));
    out.tongue = t;
    const c = box(w - wallT * 5.0, 0.22, depth * 0.5);
    c.translate(0, mm(tongue.y + tongue.h / 2 + 0.11), mm(-depth * 0.42));
    out.contacts = c;
  }
  return out;
}

// Oval reversible port (the modern small one). Built from a rounded-rect
// section so the radius is real rather than a chamfer.
export function ovalPort(w, h, depth) {
  const shape = roundedRectShape(mm(w), mm(h), mm(h / 2));
  const hole = roundedRectShape(mm(w - 1.0), mm(h - 1.0), mm((h - 1.0) / 2), THREE.Path);
  shape.holes.push(new THREE.Path(hole.getPoints(28).reverse()));
  const g = new THREE.ExtrudeGeometry(shape, { depth: mm(depth), bevelEnabled: false, curveSegments: 10 });
  g.translate(0, 0, mm(-depth));
  const inner = roundedRectShape(mm(w - 1.0), mm(h - 1.0), mm((h - 1.0) / 2));
  const bore = new THREE.ExtrudeGeometry(inner, { depth: mm(depth), bevelEnabled: false, curveSegments: 10 });
  bore.translate(0, 0, mm(-depth));
  const tongue = box(w - 3.0, h - 2.0, depth * 0.6);
  tongue.translate(0, 0, mm(-depth * 0.55));
  return { shell: g, bore, tongue };
}

// ---------------------------------------------------------------------------
// thermal
// ---------------------------------------------------------------------------

// Extruded fin stack over a machined base. Fins run along z.
export function finStack(w, d, baseT, finH, finT, n) {
  const parts = [];
  const gap = (w - n * finT) / (n - 1);
  for (let i = 0; i < n; i++) {
    const x = -w / 2 + finT / 2 + i * (finT + gap);
    // Fins taper very slightly toward the tip: real extrusions have draft, and
    // a perfectly parallel-sided fin catches the light as a flat grey band.
    const f = new THREE.CylinderGeometry(mm(finT * 0.40), mm(finT * 0.5), mm(finH), 4, 1, false);
    f.rotateY(Math.PI / 4);
    f.scale(1, 1, mm(d) / (mm(finT) * Math.SQRT1_2));
    f.translate(mm(x), mm(baseT / 2 + finH / 2), 0);
    parts.push(f);
  }
  return { fins: mergeGeometries(parts, false), base: box(w, baseT, d) };
}

// Heat pipes: flattened tubes running across the base and up into the fins.
export function heatPipe(pts, r, seg = 40) {
  const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(mm(p[0]), mm(p[1]), mm(p[2]))));
  const g = new THREE.TubeGeometry(curve, seg, mm(r), 14, false);
  g.scale(1, 0.62, 1);             // real pipes are flattened where they lie on the base
  return g;
}

// ---------------------------------------------------------------------------
// centrifugal blower
// ---------------------------------------------------------------------------
// A squirrel-cage wheel: a hub, two shrouds, and a ring of forward-curved
// blades. The curve is the whole point - a radial straight blade reads as a
// paddle wheel, and the wrap is what makes it read as a blower.
export function blowerWheel(rOuter, rInner, h, blades, wrap, bladeT, hubR) {
  const parts = [];
  const SEG = 7;
  for (let b = 0; b < blades; b++) {
    const a0 = (b / blades) * Math.PI * 2;
    const pts = [];
    for (let i = 0; i <= SEG; i++) {
      const t = i / SEG;
      const r = rInner + (rOuter - rInner) * t;
      const a = a0 + wrap * t;
      pts.push([Math.cos(a) * r, Math.sin(a) * r]);
    }
    // Sweep the 2D blade curve vertically into a thin wall.
    parts.push(sweptWall(pts, -h / 2, h / 2, bladeT, false));
  }
  const wheel = mergeGeometries(parts, false);
  const shroudA = new THREE.RingGeometry(mm(rInner - 1), mm(rOuter + 0.6), 64);
  shroudA.rotateX(-Math.PI / 2);
  const ringGeo = (y, ri, ro) => {
    const g = new THREE.CylinderGeometry(mm(ro), mm(ro), mm(1.2), 64, 1, true);
    g.translate(0, mm(y), 0);
    const cap = new THREE.RingGeometry(mm(ri), mm(ro), 64);
    cap.rotateX(-Math.PI / 2);
    cap.translate(0, mm(y + 0.6), 0);
    const cap2 = new THREE.RingGeometry(mm(ri), mm(ro), 64);
    cap2.rotateX(Math.PI / 2);
    cap2.translate(0, mm(y - 0.6), 0);
    return mergeGeometries([g, cap, cap2], false);
  };
  shroudA.dispose();
  const shrouds = mergeGeometries([
    ringGeo(-h / 2 - 0.6, hubR, rOuter + 1.0),
    ringGeo(h / 2 + 0.6, rInner - 2.0, rOuter + 1.0),
  ], false);
  const hub = new THREE.CylinderGeometry(mm(hubR), mm(hubR), mm(h * 0.5), 40);
  hub.translate(0, mm(-h * 0.2), 0);
  return { wheel, shrouds, hub };
}

// ---------------------------------------------------------------------------
// swept wall: a 2D polyline extruded vertically with real thickness
// ---------------------------------------------------------------------------
// The workhorse for chassis ribs, blower blades and the volute scroll. Closed
// on all four sides so it is a solid wall rather than a sheet, which matters
// the moment anything sees its edge.
export function sweptWall(pts, y0, y1, t, closed = false) {
  const n = pts.length;
  const nrm = [];
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const L = Math.hypot(dx, dz) || 1;
    nrm.push([dz / L, -dx / L]);
  }
  const pos = [], idx = [], uv = [];
  // Four corner rings per station: (-t/2,y0) (+t/2,y0) (+t/2,y1) (-t/2,y1)
  // UVs are not optional even on an internal part: mergeGeometries refuses a
  // set where some geometries carry uv and others do not, and the failure comes
  // back as a null geometry and a morphAttributes error three frames later.
  let run = 0;
  for (let i = 0; i < n; i++) {
    const [px, pz] = pts[i], [nx, nz] = nrm[i];
    if (i > 0) run += Math.hypot(px - pts[i - 1][0], pz - pts[i - 1][1]);
    const half = t / 2;
    const c = [
      [px - nx * half, y0, pz - nz * half],
      [px + nx * half, y0, pz + nz * half],
      [px + nx * half, y1, pz + nz * half],
      [px - nx * half, y1, pz - nz * half],
    ];
    for (let k = 0; k < 4; k++) {
      pos.push(mm(c[k][0]), mm(c[k][1]), mm(c[k][2]));
      uv.push(mm(run), k / 3);
    }
  }
  const last = closed ? n : n - 1;
  for (let i = 0; i < last; i++) {
    const a = i * 4, b = ((i + 1) % n) * 4;
    for (let k = 0; k < 4; k++) {
      const k1 = (k + 1) % 4;
      idx.push(a + k, b + k, b + k1, a + k, b + k1, a + k1);
    }
  }
  if (!closed) {
    // Cap both open ends so the wall is a closed solid.
    const e0 = 0, e1 = (n - 1) * 4;
    idx.push(e0, e0 + 2, e0 + 1, e0, e0 + 3, e0 + 2);
    idx.push(e1, e1 + 1, e1 + 2, e1, e1 + 2, e1 + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// ---------------------------------------------------------------------------
// springs
// ---------------------------------------------------------------------------
// A real helical compression spring, swept as a tube. Both a stick's centring
// spring and a trigger's return spring are this part at different sizes, and a
// straight rod in their place is the single clearest tell that a mechanism was
// faked.
export function spring(r, wireR, turns, len, seg = 120, tube = 8) {
  const pts = [];
  const N = Math.max(24, Math.floor(seg));
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const a = t * turns * Math.PI * 2;
    // Closed-and-ground ends: the first and last half turn sit flat, which is
    // what stops a spring reading as a corkscrew floating in a hole.
    const flat = Math.min(1, t * turns * 2) * Math.min(1, (1 - t) * turns * 2);
    const rr = r * (0.82 + 0.18 * flat);
    pts.push(new THREE.Vector3(mm(Math.cos(a) * rr), mm(-len / 2 + len * t), mm(Math.sin(a) * rr)));
  }
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), N, mm(wireR), tube, false);
}

// ---------------------------------------------------------------------------
// flexible ribbon cable
// ---------------------------------------------------------------------------
// A flat polyimide flex, swept along a curve. Real trigger assemblies are wired
// to the board rather than being islands, and the cable is what says so.
export function ribbon(pts, w, t = 0.22, seg = 48) {
  const curve = new THREE.CatmullRomCurve3(
    pts.map((p) => new THREE.Vector3(mm(p[0]), mm(p[1]), mm(p[2]))));
  const shape = roundedRectShape(mm(w), mm(t), mm(t * 0.45));
  return new THREE.ExtrudeGeometry(shape, {
    steps: seg, bevelEnabled: false, extrudePath: curve,
  });
}

// ---------------------------------------------------------------------------
// the studio mark
// ---------------------------------------------------------------------------
// Three tilted rhombi standing proud, which read as an isometric cube. Modelled
// relief, not a decal and not a texture, and it lives on an INTERNAL part so
// the outside of both products stays unbranded.
export function cubeMark(R, rise, gap) {
  const parts = [];
  const c = [0, 0];
  for (let f = 0; f < 3; f++) {
    const a0 = (f * 2 - 0.5) * Math.PI / 3;
    const v = [];
    for (let k = 0; k < 3; k++) {
      const a = a0 + k * Math.PI / 3;
      v.push([Math.cos(a) * R, Math.sin(a) * R]);
    }
    // Rhombus: centre, two outer vertices, and the corner between them.
    const quad = [c, v[0], v[1], v[2]];
    const cx = quad.reduce((s, p) => s + p[0], 0) / 4;
    const cz = quad.reduce((s, p) => s + p[1], 0) / 4;
    const shrunk = quad.map((p) => {
      const dx = p[0] - cx, dz = p[1] - cz;
      const L = Math.hypot(dx, dz) || 1;
      return new THREE.Vector2(mm(p[0] - dx / L * gap), mm(-(p[1] - dz / L * gap)));
    });
    const g = new THREE.ExtrudeGeometry(new THREE.Shape(shrunk), {
      depth: mm(rise), bevelEnabled: true, bevelThickness: mm(rise * 0.3),
      bevelSize: mm(rise * 0.4), bevelSegments: 1,
    });
    g.rotateX(-Math.PI / 2);
    parts.push(g);
  }
  return mergeGeometries(parts, false);
}

export { M as place, mergeGeometries, roundedBox, faceY };

// A plate standing in the XY plane, facing +z. `plate` lays its result down
// into XZ, which is right for a board and wrong for an I/O bezel; rotating one
// afterwards moves its hole list with it and is easy to get backwards.
export function vplate(w, h, t, r = 1.5, holes = [], curve = 12) {
  const shape = roundedRectShape(mm(w), mm(h), mm(r));
  for (const o of holes) {
    if (o.r !== undefined) {
      const c = new THREE.Path();
      c.absarc(mm(o.x), mm(o.y), mm(o.r), 0, Math.PI * 2, true);
      shape.holes.push(c);
    } else {
      const p = roundedRectShape(mm(o.w), mm(o.h), mm(o.r0 ?? 0.6), THREE.Path);
      const pts = p.getPoints(20).map((v) => new THREE.Vector2(v.x + mm(o.x), v.y + mm(o.y)));
      pts.reverse();
      shape.holes.push(new THREE.Path(pts));
    }
  }
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: mm(t), bevelEnabled: true, bevelThickness: mm(0.12),
    bevelSize: mm(0.12), bevelSegments: 1, curveSegments: curve,
  });
  g.translate(0, 0, mm(-t / 2));
  return g;
}
