// The village. Five zones, sized for eight villagers, and nothing else.
//
// CONCEPT.md is explicit that no zone exists without an NPC or a vocabulary set
// to populate it, so there is no sixth zone here and no market economy. What is
// here is what the roster and the deck actually support.
//
// ASSET SOURCING, stated per the house rule in CLAUDE.md:
//   HERO / procedural - every building, prop, tree and the ground itself. All of
//     it is generated in code below. Nothing is imported.
//   SUPPORTING / sourced - nothing. The rule permits sourcing background meshes,
//     but at this scale and this stylisation there was no element where
//     hand-authoring cost real time without banking anything: a thatched hut is
//     a cone on a cylinder. The one category the rule sends to sourcing by
//     default is human figures, and the brief for this project directs a
//     procedural rig explicitly - see the note at the top of humanoid.js.

import * as THREE from '../vendor/three.module.js';
import { loftTube, ellipsoid, slab, cone, limbCapsule, seeded, TAU } from './geo.js';
import { SCENE } from './palette.js';
import { ZONES, ZONE_BY_ID, WORLD, MOTION, phaseForHour } from './config.js';

const M = (colour, o = {}) => new THREE.MeshStandardMaterial({ color: colour, roughness: 0.92, metalness: 0, ...o });

// ---------------------------------------------------------------- ground

// The paths the village actually walks: every zone joins the market, because the
// market is the crossroads. Painted into the ground's vertex colours rather than
// built as geometry - a path mesh at this size would z-fight the ground and buy
// nothing.
function pathNetwork() {
  const m = ZONE_BY_ID.market.centre;
  return ZONES.filter((z) => z.id !== 'market').map((z) => ({ a: m, b: z.centre, w: 3.4 }));
}

function distToSegment(px, pz, a, b) {
  const vx = b.x - a.x, vz = b.z - a.z;
  const wx = px - a.x, wz = pz - a.z;
  const len2 = vx * vx + vz * vz;
  const t = len2 ? Math.max(0, Math.min(1, (wx * vx + wz * vz) / len2)) : 0;
  const dx = px - (a.x + vx * t), dz = pz - (a.z + vz * t);
  return Math.hypot(dx, dz);
}

function buildGround() {
  // Wider than the tree line by a long way. At 210 the plane's own edge was
  // visible against the sky from any raised angle - the same "a flat sweep has
  // an edge and an interactive piece will find it" problem the studio logged on
  // the earbuds backdrop, at village scale.
  const size = 400;
  // Segment count is set from the CELL SIZE it has to resolve, not picked. The
  // zone and path edges are painted into vertex colours, so a cell wider than
  // about 2 m turns a soft edge into a visible staircase across the ground.
  // Widening the plane from 210 to 400 at a fixed 96 segments did exactly that,
  // which is the trap in every "just make it bigger" change.
  const seg = Math.ceil(size / 1.9);
  // Also: a flat plane under a light gradient with long thin triangles prints
  // its own tessellation as faint diagonals, logged twice in the studio lessons.
  const g = new THREE.PlaneGeometry(size, size, seg, seg);
  g.rotateX(-Math.PI / 2);

  const pos = g.getAttribute('position');
  const colours = new Float32Array(pos.count * 3);
  const grass = new THREE.Color(SCENE.grass);
  const grassDark = new THREE.Color(SCENE.grassDark);
  const earth = new THREE.Color(SCENE.earth);
  const path = new THREE.Color(SCENE.path);
  const paths = pathNetwork();
  const rng = seeded('ground');
  const c = new THREE.Color();

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    // Two octaves of cheap value noise, seeded, so the field is the same every
    // load and a screenshot is comparable to the last one.
    const n = (Math.sin(x * 0.13 + z * 0.07) + Math.sin(x * 0.041 - z * 0.053) * 0.7) * 0.5 + rng() * 0.18;
    c.copy(grass).lerp(grassDark, Math.max(0, Math.min(1, n * 0.5 + 0.5)));

    // Zones are swept earth, paths are worn earth, everything else is grass.
    let zoneAmt = 0;
    for (const zn of ZONES) {
      const d = Math.hypot(x - zn.centre.x, z - zn.centre.z);
      zoneAmt = Math.max(zoneAmt, 1 - Math.max(0, Math.min(1, (d - zn.radius * 0.55) / (zn.radius * 0.55))));
    }
    c.lerp(earth, zoneAmt * 0.88);

    let pathAmt = 0;
    for (const p of paths) {
      const d = distToSegment(x, z, p.a, p.b);
      pathAmt = Math.max(pathAmt, 1 - Math.max(0, Math.min(1, (d - p.w * 0.5) / (p.w * 0.8))));
    }
    c.lerp(path, pathAmt * 0.9);

    colours[i * 3] = c.r; colours[i * 3 + 1] = c.g; colours[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(colours, 3));

  const mesh = new THREE.Mesh(g, M(0xffffff, { vertexColors: true, roughness: 1.0 }));
  mesh.receiveShadow = true;
  mesh.name = 'ground';
  return mesh;
}

// ---------------------------------------------------------------- buildings

// A round mud-brick hut with a conical thatch roof. The oldest building type in
// the village and the one the family compound is made of.
function hutRound({ radius = 2.6, wall = 2.3, roof = 2.0, colour = SCENE.wallOchre, thatch = SCENE.thatch, door = 0 }) {
  const g = new THREE.Group();
  const w = new THREE.Mesh(loftTube([
    { y: 0, rx: radius * 1.04, rz: radius * 1.04 },
    { y: wall * 0.5, rx: radius, rz: radius },
    { y: wall, rx: radius * 0.99, rz: radius * 0.99 },
  ], 20, { domeBottom: 0, domeTop: 0 }), M(colour, { roughness: 0.98 }));
  w.castShadow = true; w.receiveShadow = true;
  g.add(w);

  const r = new THREE.Mesh(new THREE.ConeGeometry(radius * 1.34, roof, 20, 2), M(thatch, { roughness: 1.0 }));
  r.position.y = wall + roof / 2 - 0.05;
  r.castShadow = true; r.receiveShadow = true;
  g.add(r);
  // A second, shallower skirt so the thatch does not read as one smooth cone.
  const skirt = new THREE.Mesh(new THREE.ConeGeometry(radius * 1.42, roof * 0.34, 20, 1), M(SCENE.thatchDark, { roughness: 1.0 }));
  skirt.position.y = wall + roof * 0.16;
  skirt.castShadow = true;
  g.add(skirt);

  const d = new THREE.Mesh(slab(0.95, 1.85, 0.22), M(SCENE.timberDark, { roughness: 0.9 }));
  d.position.set(Math.sin(door) * radius * 0.99, 0, Math.cos(door) * radius * 0.99);
  d.rotation.y = door;
  g.add(d);
  // Each helper declares its own footprint. Collision is then collected in one
  // traversal instead of a second list of typed positions that can drift out of
  // step with the geometry.
  g.userData.block = { round: true, r: radius * 1.12 };
  return g;
}

// A rectangular block with a hipped roof. School, university and workplace are
// all this shape at different sizes, which is honest - they are the same kind of
// building in a village of this size.
function blockHouse({ w = 8, d = 5, h = 3.1, roof = 1.5, colour = SCENE.wallLime, roofColour = SCENE.roofTin, veranda = false, windows = 3 }) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(slab(w, h, d), M(colour, { roughness: 0.95 }));
  body.castShadow = true; body.receiveShadow = true;
  g.add(body);

  // A hipped roof as a 4-sided cone. The rotation is baked into the GEOMETRY,
  // not set on the object: an object's matrix applies scale before rotation, so
  // rotating the mesh 45 degrees and then scaling z would shear the square base
  // into a diamond instead of stretching it to the building's footprint. Base
  // radius sqrt(2) puts the rotated corners at +-1, so the scale below is
  // directly the half-span, with 12% overhang past the walls.
  const rg = new THREE.ConeGeometry(Math.SQRT2, roof, 4, 1);
  rg.rotateY(Math.PI / 4);
  rg.scale(w * 0.56, 1, d * 0.56);
  const r = new THREE.Mesh(rg, M(roofColour, { roughness: 0.62, metalness: 0.08 }));
  r.position.y = h + roof / 2 - 0.02;
  r.castShadow = true; r.receiveShadow = true;
  g.add(r);

  const dark = M(0x2b2723, { roughness: 0.8 });
  const doorM = new THREE.Mesh(slab(1.05, 2.1, 0.18), M(SCENE.timberDark));
  doorM.position.set(0, 0, d / 2 + 0.02);
  g.add(doorM);
  for (let i = 0; i < windows; i++) {
    const t = windows === 1 ? 0.5 : i / (windows - 1);
    const x = (t - 0.5) * (w - 2.6);
    if (Math.abs(x) < 1.0) continue;
    const win = new THREE.Mesh(slab(1.05, 1.05, 0.14), dark);
    win.position.set(x, h * 0.42, d / 2 + 0.02);
    g.add(win);
    const back = win.clone();
    back.position.z = -d / 2 - 0.02;
    g.add(back);
  }

  if (veranda) {
    const depth = 1.8;
    const slabM = new THREE.Mesh(slab(w + 0.6, 0.18, depth), M(SCENE.wallLime, { roughness: 0.98 }));
    slabM.position.set(0, 0, d / 2 + depth / 2);
    slabM.receiveShadow = true;
    g.add(slabM);
    const canopy = new THREE.Mesh(slab(w + 0.8, 0.14, depth + 0.5), M(roofColour, { roughness: 0.62, metalness: 0.08 }));
    canopy.position.set(0, h * 0.86, d / 2 + depth / 2);
    canopy.rotation.x = -0.10;
    canopy.castShadow = true;
    g.add(canopy);
    for (const s of [-1, 1]) {
      const post = new THREE.Mesh(limbCapsule(0.09, h * 0.86, 8), M(SCENE.timber));
      post.position.set(s * (w / 2 - 0.4), 0, d / 2 + depth - 0.15);
      post.castShadow = true;
      g.add(post);
    }
  }
  g.userData.block = { hw: w / 2, hd: d / 2 };
  return g;
}

function marketStall(colour) {
  const g = new THREE.Group();
  const wood = M(SCENE.timber, { roughness: 0.95 });
  for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    const post = new THREE.Mesh(limbCapsule(0.055, 2.15, 8), wood);
    post.position.set(sx * 1.3, 0, sz * 0.85);
    post.castShadow = true;
    g.add(post);
  }
  const canopy = new THREE.Mesh(new THREE.ConeGeometry(2.15, 0.75, 4, 1), M(colour, { roughness: 0.9, side: THREE.DoubleSide }));
  canopy.position.y = 2.42;
  canopy.rotation.y = Math.PI / 4;
  canopy.scale.set(1, 1, 0.78);
  canopy.castShadow = true;
  g.add(canopy);
  const table = new THREE.Mesh(slab(2.5, 0.10, 1.5), wood);
  table.position.y = 0.86;
  table.castShadow = true; table.receiveShadow = true;
  g.add(table);
  for (const sx of [-1, 1]) {
    const leg = new THREE.Mesh(limbCapsule(0.05, 0.86, 6), wood);
    leg.position.set(sx * 1.05, 0, 0);
    g.add(leg);
  }
  // The table blocks, the canopy does not. Half-depth is the table's, so a
  // player can stand at the stall front rather than being held a stall away
  // from the very objects they are meant to walk up to and name.
  g.userData.block = { hw: 1.3, hd: 0.78 };
  return g;
}

function tree(rng) {
  const g = new THREE.Group();
  const h = 3.4 + rng() * 3.2;
  const trunk = new THREE.Mesh(cone(0.24 + rng() * 0.10, 0.14, h * 0.62, 8), M(SCENE.trunk, { roughness: 1 }));
  trunk.castShadow = true;
  g.add(trunk);
  const n = 2 + Math.floor(rng() * 2);
  for (let i = 0; i < n; i++) {
    const r = h * (0.30 - i * 0.055) + rng() * 0.3;
    const c = new THREE.Mesh(ellipsoid(r, r * 0.72, r, 10, 8), M(i % 2 ? SCENE.foliage : SCENE.foliageLt, { roughness: 1 }));
    c.position.set((rng() - 0.5) * 0.9, h * (0.58 + i * 0.20), (rng() - 0.5) * 0.9);
    c.castShadow = true;
    g.add(c);
  }
  g.userData.block = { round: true, r: 0.42 };
  return g;
}

// ---------------------------------------------------------------- props

function waterPot(scale = 1) {
  const g = new THREE.Mesh(loftTube([
    { y: 0, rx: 0.16, rz: 0.16 },
    { y: 0.16, rx: 0.31, rz: 0.31 },
    { y: 0.38, rx: 0.34, rz: 0.34 },
    { y: 0.56, rx: 0.20, rz: 0.20 },
    { y: 0.62, rx: 0.22, rz: 0.22 },
  ], 16, { domeBottom: 0.3, domeTop: 0 }), M(SCENE.wallClay, { roughness: 0.95 }));
  g.castShadow = true; g.receiveShadow = true;
  g.scale.setScalar(scale);
  return g;
}

function stool() {
  const g = new THREE.Group();
  const wood = M(SCENE.timber, { roughness: 0.95 });
  const top = new THREE.Mesh(cone(0.22, 0.24, 0.07, 10), wood);
  top.position.y = 0.36;
  top.castShadow = true;
  g.add(top);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * TAU;
    const leg = new THREE.Mesh(limbCapsule(0.033, 0.36, 6), wood);
    leg.position.set(Math.cos(a) * 0.15, 0, Math.sin(a) * 0.15);
    leg.rotation.set(Math.sin(a) * 0.12, 0, -Math.cos(a) * 0.12);
    g.add(leg);
  }
  return g;
}

function bench(len = 2.2) {
  const g = new THREE.Group();
  const wood = M(SCENE.timber, { roughness: 0.95 });
  const top = new THREE.Mesh(slab(len, 0.09, 0.42), wood);
  top.position.y = 0.42;
  top.castShadow = true; top.receiveShadow = true;
  g.add(top);
  for (const s of [-1, 1]) {
    const leg = new THREE.Mesh(slab(0.12, 0.42, 0.36), wood);
    leg.position.set(s * (len / 2 - 0.22), 0, 0);
    g.add(leg);
  }
  return g;
}

function basket(r = 0.34, h = 0.30, colour = SCENE.thatch) {
  const g = new THREE.Mesh(loftTube([
    { y: 0, rx: r * 0.72, rz: r * 0.72 },
    { y: h * 0.7, rx: r, rz: r },
    { y: h, rx: r * 1.04, rz: r * 1.04 },
  ], 14, { domeBottom: 0.2, domeTop: 0 }), M(colour, { roughness: 1, side: THREE.DoubleSide }));
  g.castShadow = true; g.receiveShadow = true;
  return g;
}

// ---------------------------------------------------------------- naming props

// The objects a player can walk up to and name. Every one is tied to a real deck
// word by its `igbo` key, and the three translated ones sit on the same stall as
// the lesson ones on purpose: the flag only means something when you can see the
// two states side by side.
function namingProp(igbo) {
  const g = new THREE.Group();
  switch (igbo) {
    case 'Ekwentị': {                                   // phone
      const body = new THREE.Mesh(slab(0.08, 0.155, 0.014), M(0x23262b, { roughness: 0.45 }));
      body.rotation.x = -Math.PI / 2.05;
      body.position.y = 0.02;
      g.add(body);
      const screen = new THREE.Mesh(slab(0.066, 0.128, 0.004), M(0x4a5560, { roughness: 0.25 }));
      screen.rotation.x = -Math.PI / 2.05;
      screen.position.y = 0.032;
      g.add(screen);
      break;
    }
    case 'Ekwe': {                                      // slit gong
      const b = new THREE.Mesh(loftTube([
        { y: 0, rx: 0.10, rz: 0.19 },
        { y: 0.13, rx: 0.13, rz: 0.24 },
        { y: 0.26, rx: 0.11, rz: 0.21 },
      ], 14, { domeBottom: 0.4, domeTop: 0.4 }), M(SCENE.timberDark, { roughness: 0.85 }));
      g.add(b);
      const slit = new THREE.Mesh(slab(0.035, 0.02, 0.28), M(0x140f0b, { roughness: 1 }));
      slit.position.y = 0.30;
      g.add(slit);
      const beater = new THREE.Mesh(limbCapsule(0.017, 0.30, 6), M(SCENE.timber));
      beater.position.set(0.20, 0.02, 0);
      beater.rotation.z = 1.35;
      g.add(beater);
      break;
    }
    case 'Akwa': {                                      // eggs
      const bowl = basket(0.20, 0.10, SCENE.wallClay);
      g.add(bowl);
      const rng = seeded('eggs');
      for (let i = 0; i < 7; i++) {
        const e = new THREE.Mesh(ellipsoid(0.031, 0.040, 0.031, 10, 8), M(0xefe3cd, { roughness: 0.7 }));
        const a = rng() * TAU, r = rng() * 0.10;
        e.position.set(Math.cos(a) * r, 0.115, Math.sin(a) * r);
        e.rotation.set(rng(), rng(), rng());
        g.add(e);
      }
      break;
    }
    case 'Osikapa': {                                   // rice
      g.add(basket(0.30, 0.26, SCENE.thatch));
      const heap = new THREE.Mesh(ellipsoid(0.28, 0.09, 0.28, 14, 8), M(0xefe9da, { roughness: 1 }));
      heap.position.y = 0.27;
      g.add(heap);
      break;
    }
    case 'Akwụkwọ nrị': {                               // vegetables
      g.add(basket(0.30, 0.22, SCENE.thatchDark));
      const rng = seeded('veg');
      for (let i = 0; i < 12; i++) {
        const leaf = new THREE.Mesh(ellipsoid(0.10, 0.022, 0.055, 8, 6), M(i % 3 ? 0x3f7a34 : 0x53923f, { roughness: 1 }));
        const a = rng() * TAU;
        leaf.position.set(Math.cos(a) * rng() * 0.16, 0.23 + rng() * 0.05, Math.sin(a) * rng() * 0.16);
        leaf.rotation.set((rng() - 0.5) * 0.6, rng() * TAU, (rng() - 0.5) * 0.6);
        g.add(leaf);
      }
      break;
    }
    case 'Mmiri': {                                     // water (translated)
      g.add(waterPot(0.9));
      break;
    }
    case 'Ji': {                                        // yam (translated)
      const rng = seeded('yam');
      for (let i = 0; i < 4; i++) {
        const y = new THREE.Mesh(ellipsoid(0.055, 0.20, 0.055, 8, 8), M(0x8a6b46, { roughness: 1 }));
        y.position.set((i - 1.5) * 0.10, 0.06, (rng() - 0.5) * 0.10);
        y.rotation.set(Math.PI / 2.1, rng() * 0.5, (rng() - 0.5) * 0.3);
        y.castShadow = true;
        g.add(y);
      }
      break;
    }
    case 'Anụ': {                                       // meat (translated)
      const board = new THREE.Mesh(slab(0.42, 0.05, 0.30), M(SCENE.timber));
      g.add(board);
      const rng = seeded('meat');
      for (let i = 0; i < 3; i++) {
        const c = new THREE.Mesh(ellipsoid(0.075, 0.035, 0.055, 8, 6), M(0x8f3f34, { roughness: 0.8 }));
        c.position.set((i - 1) * 0.12, 0.08, (rng() - 0.5) * 0.08);
        g.add(c);
      }
      break;
    }
    case 'Azụ': {                                       // fish (translated)
      const tray = new THREE.Mesh(slab(0.46, 0.06, 0.32), M(SCENE.timber));
      g.add(tray);
      for (let i = 0; i < 3; i++) {
        const f = new THREE.Mesh(ellipsoid(0.135, 0.040, 0.052, 10, 6), M(0x9aa6ab, { roughness: 0.55 }));
        f.position.set(0, 0.085, (i - 1) * 0.095);
        f.rotation.y = (i % 2 ? 0.10 : -0.10);
        g.add(f);
        const tail = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.075, 4), M(0x8b979c, { roughness: 0.55 }));
        tail.position.set(-0.16, 0.085, (i - 1) * 0.095);
        tail.rotation.z = Math.PI / 2;
        g.add(tail);
      }
      break;
    }
    default: {
      const box = new THREE.Mesh(slab(0.24, 0.24, 0.24), M(SCENE.wallClay));
      g.add(box);
    }
  }
  g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return g;
}

// ---------------------------------------------------------------- zones

function buildFamilyCompound(zone, rng) {
  const g = new THREE.Group();
  g.position.set(zone.centre.x, 0, zone.centre.z);

  const huts = [
    { a: 0.5, r: 11.5, radius: 3.1, colour: SCENE.wallOchre },
    { a: 2.1, r: 11.0, radius: 2.7, colour: SCENE.wallClay },
    { a: 3.9, r: 11.8, radius: 2.9, colour: SCENE.wallOchre },
    { a: 5.3, r: 10.4, radius: 2.4, colour: SCENE.wallLime },
  ];
  for (const h of huts) {
    const hut = hutRound({ radius: h.radius, wall: 2.35, roof: 2.1, colour: h.colour, door: h.a + Math.PI });
    hut.position.set(Math.cos(h.a) * h.r, 0, Math.sin(h.a) * h.r);
    g.add(hut);
  }

  // A low compound wall, opened toward the market so the entrance reads. The
  // segment COUNT is derived from the circumference so the sections abut. At a
  // typed 26 they sat 3.5 m apart around a 92 m ring and read as a row of loose
  // slabs standing in a field rather than as a wall.
  const wallM = M(SCENE.wallClay, { roughness: 0.98 });
  const wallR = 14.6;
  const segW = 1.9;
  const count = Math.round((TAU * wallR) / segW);
  // The gateway is AIMED at the market rather than placed by a typed angle. The
  // typed version put it on the far side, so the player spawned outside a
  // continuous wall and had to walk right round the compound to get in.
  const m = ZONE_BY_ID.market.centre;
  const gateA = Math.atan2(m.z - zone.centre.z, m.x - zone.centre.x);
  for (let i = 0; i < count; i++) {
    const a = (i / count) * TAU;
    let off = a - gateA;
    while (off > Math.PI) off -= TAU;
    while (off < -Math.PI) off += TAU;
    if (Math.abs(off) < 0.55) continue;             // gateway
    const seg = new THREE.Mesh(slab(segW * 1.04, 0.95 + rng() * 0.12, 0.34), wallM);
    seg.position.set(Math.cos(a) * wallR, 0, Math.sin(a) * wallR);
    seg.rotation.y = -a + Math.PI / 2;
    seg.castShadow = true; seg.receiveShadow = true;
    g.add(seg);
  }

  // A cooking fire with a pot over it, the centre of a compound.
  const hearth = new THREE.Group();
  hearth.position.set(1.5, 0, -2.2);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * TAU;
    const st = new THREE.Mesh(ellipsoid(0.19, 0.16, 0.19, 8, 6), M(0x57534d, { roughness: 1 }));
    st.position.set(Math.cos(a) * 0.34, 0.12, Math.sin(a) * 0.34);
    st.castShadow = true;
    hearth.add(st);
  }
  const pot = new THREE.Mesh(loftTube([
    { y: 0, rx: 0.20, rz: 0.20 },
    { y: 0.18, rx: 0.32, rz: 0.32 },
    { y: 0.34, rx: 0.28, rz: 0.28 },
  ], 14, { domeBottom: 0.4, domeTop: 0 }), M(0x2f2a26, { roughness: 0.7, metalness: 0.15 }));
  pot.position.y = 0.26;
  pot.castShadow = true;
  hearth.add(pot);
  g.add(hearth);

  for (const p of [[-2.6, 1.9], [-3.4, 0.4], [3.2, 1.4]]) {
    const s = stool();
    s.position.set(p[0], 0, p[1]);
    s.rotation.y = rng() * TAU;
    g.add(s);
  }
  const pots = waterPot(1.15);
  pots.position.set(-5.6, 0, -3.4);
  g.add(pots);
  const t = tree(rng);
  t.position.set(5.4, 0, 5.2);
  g.add(t);
  return g;
}

function buildMarket(zone, rng, interactables) {
  const g = new THREE.Group();
  g.position.set(zone.centre.x, 0, zone.centre.z);

  const stalls = [
    { x: -7.5, z: 4.0, ry: 0.15, colour: SCENE.cloth[0] },
    { x: -7.0, z: -3.4, ry: -0.25, colour: SCENE.cloth[1] },
    { x: 7.2, z: 3.2, ry: 0.35, colour: SCENE.cloth[2] },
    { x: 7.8, z: -4.2, ry: -0.10, colour: SCENE.cloth[3] },
    { x: 0.4, z: 8.6, ry: 3.05, colour: SCENE.cloth[4] },
  ];
  const stallAt = [];
  for (const s of stalls) {
    const m = marketStall(s.colour);
    m.position.set(s.x, 0, s.z);
    m.rotation.y = s.ry;
    g.add(m);
    stallAt.push(m);
  }

  // Naming props laid out on the stall tables. Lesson-sourced and
  // translated-unverified are DELIBERATELY MIXED across the same two stalls, so
  // the difference in how the game presents them is visible at a glance rather
  // than segregated into a corner.
  const layout = [
    { igbo: 'Osikapa', stall: 0, dx: -0.7 },
    { igbo: 'Ji', stall: 0, dx: 0.7 },
    { igbo: 'Akwụkwọ nrị', stall: 1, dx: -0.7 },
    { igbo: 'Mmiri', stall: 1, dx: 0.75 },
    { igbo: 'Akwa', stall: 2, dx: -0.7 },
    { igbo: 'Anụ', stall: 2, dx: 0.7 },
    { igbo: 'Ekwe', stall: 3, dx: -0.7 },
    { igbo: 'Azụ', stall: 3, dx: 0.72 },
    { igbo: 'Ekwentị', stall: 4, dx: 0.0 },
  ];
  for (const item of layout) {
    const host = stallAt[item.stall];
    const p = namingProp(item.igbo);
    p.position.set(item.dx, 0.96, 0);
    host.add(p);
    // World position is READ off the transform chain, never typed. A typed
    // position rots the moment a stall moves, which is the placement failure
    // that keeps recurring in the studio log.
    const world = new THREE.Vector3();
    p.getWorldPosition(world);
    interactables.push({ kind: 'name', igbo: item.igbo, object: p, position: world, zone: zone.id });
  }

  for (const p of [[-2.4, -6.6], [2.8, -7.2], [-4.2, 7.4]]) {
    const b = basket(0.3 + rng() * 0.12, 0.28, rng() > 0.5 ? SCENE.thatch : SCENE.thatchDark);
    b.position.set(p[0], 0, p[1]);
    g.add(b);
  }
  const t = tree(rng);
  t.position.set(-11.5, 0, 9.5);
  g.add(t);
  return g;
}

function buildSchool(zone, rng) {
  const g = new THREE.Group();
  g.position.set(zone.centre.x, 0, zone.centre.z);
  const b = blockHouse({ w: 11, d: 6, h: 3.0, roof: 1.5, colour: SCENE.wallLime, roofColour: SCENE.roofTin, veranda: true, windows: 4 });
  b.position.set(0, 0, -3.5);
  g.add(b);
  for (const x of [-3.2, 0, 3.2]) {
    const bn = bench(2.0);
    bn.position.set(x, 0, 3.4);
    g.add(bn);
  }
  // A flag pole. Reads "school" from across the village and costs two meshes.
  const pole = new THREE.Mesh(limbCapsule(0.055, 5.4, 8), M(0xd6d2c8, { roughness: 0.6 }));
  pole.position.set(-6.6, 0, 3.0);
  pole.castShadow = true;
  g.add(pole);
  const flag = new THREE.Mesh(slab(1.1, 0.7, 0.02), M(SCENE.cloth[3], { roughness: 0.9, side: THREE.DoubleSide }));
  flag.position.set(-6.05, 4.6, 3.0);
  g.add(flag);
  const t = tree(rng);
  t.position.set(6.8, 0, 4.4);
  g.add(t);
  return g;
}

function buildUniversity(zone, rng) {
  const g = new THREE.Group();
  g.position.set(zone.centre.x, 0, zone.centre.z);
  // Two storeys and a broader footprint. The only structural difference between
  // this and the school, which is the right amount of difference for a village.
  const lower = blockHouse({ w: 14, d: 7.5, h: 3.2, roof: 0.6, colour: SCENE.wallLime, roofColour: SCENE.wallLime, veranda: false, windows: 5 });
  lower.position.set(0, 0, -3.0);
  g.add(lower);
  const upper = blockHouse({ w: 13, d: 7.0, h: 3.0, roof: 1.7, colour: SCENE.wallOchre, roofColour: SCENE.roofTin, veranda: false, windows: 5 });
  upper.position.set(0, 3.5, -3.0);
  g.add(upper);

  const steps = new THREE.Group();
  for (let i = 0; i < 3; i++) {
    const s = new THREE.Mesh(slab(4.2 - i * 0.4, 0.20, 0.6), M(SCENE.wallLime, { roughness: 0.95 }));
    s.position.set(0, i * 0.20, 1.4 + i * 0.6);
    s.receiveShadow = true;
    steps.add(s);
  }
  g.add(steps);

  const sign = new THREE.Mesh(slab(3.0, 1.0, 0.12), M(SCENE.wallBlue, { roughness: 0.7 }));
  sign.position.set(5.8, 1.1, 3.8);
  sign.rotation.y = -0.35;
  sign.castShadow = true;
  g.add(sign);
  for (const s of [-1, 1]) {
    const post = new THREE.Mesh(limbCapsule(0.06, 1.1, 6), M(SCENE.timber));
    post.position.set(5.8 + s * 1.2 * Math.cos(0.35), 0, 3.8 + s * 1.2 * Math.sin(0.35));
    g.add(post);
  }
  for (const p of [[-5.0, 4.2], [4.0, 6.0]]) {
    const bn = bench(2.4);
    bn.position.set(p[0], 0, p[1]);
    bn.rotation.y = rng() * 0.6;
    g.add(bn);
  }
  const t = tree(rng);
  t.position.set(-8.0, 0, 5.6);
  g.add(t);
  return g;
}

function buildWorkplace(zone, rng) {
  const g = new THREE.Group();
  g.position.set(zone.centre.x, 0, zone.centre.z);
  const shed = blockHouse({ w: 10, d: 6.5, h: 3.4, roof: 1.3, colour: SCENE.wallOchre, roofColour: SCENE.roofTinRust, veranda: true, windows: 3 });
  shed.position.set(0, 0, -3.0);
  g.add(shed);

  const wood = M(SCENE.timber, { roughness: 0.95 });
  const benchTop = new THREE.Mesh(slab(3.2, 0.14, 0.9), wood);
  benchTop.position.set(3.6, 0.88, 2.6);
  benchTop.castShadow = true; benchTop.receiveShadow = true;
  g.add(benchTop);
  for (const s of [-1, 1]) {
    const leg = new THREE.Mesh(slab(0.16, 0.88, 0.8), wood);
    leg.position.set(3.6 + s * 1.4, 0, 2.6);
    g.add(leg);
  }
  for (let i = 0; i < 5; i++) {
    const c = new THREE.Mesh(slab(0.85, 0.7, 0.85), M(i % 2 ? SCENE.timber : SCENE.timberDark, { roughness: 0.95 }));
    c.position.set(-4.2 + (i % 2) * 0.95, Math.floor(i / 2) * 0.7, 2.2 + Math.floor(i / 2) * 0.15);
    c.rotation.y = (rng() - 0.5) * 0.3;
    c.castShadow = true; c.receiveShadow = true;
    g.add(c);
  }
  const t = tree(rng);
  t.position.set(7.4, 0, 5.0);
  g.add(t);
  return g;
}

// ---------------------------------------------------------------- assembly

export function buildVillage(scene) {
  const rng = seeded('village');
  const root = new THREE.Group();
  root.name = 'village';
  const interactables = [];

  root.add(buildGround());

  const builders = {
    family_compound: buildFamilyCompound,
    market: (z, r) => buildMarket(z, r, interactables),
    school: buildSchool,
    university: buildUniversity,
    workplace: buildWorkplace,
  };
  const zoneGroups = {};
  for (const z of ZONES) {
    const g = builders[z.id](z, rng);
    g.name = 'zone:' + z.id;
    zoneGroups[z.id] = g;
    root.add(g);
  }

  // Scattered trees between the zones, and a tree line just past the playable
  // bounds so the world has an edge that reads as forest rather than as a cliff.
  const scatter = new THREE.Group();
  for (let i = 0; i < 34; i++) {
    const x = WORLD.min.x + rng() * (WORLD.max.x - WORLD.min.x);
    const z = WORLD.min.z + rng() * (WORLD.max.z - WORLD.min.z);
    let clear = true;
    for (const zn of ZONES) if (Math.hypot(x - zn.centre.x, z - zn.centre.z) < zn.radius + 4) clear = false;
    for (const p of pathNetwork()) if (distToSegment(x, z, p.a, p.b) < 4) clear = false;
    if (!clear) continue;
    const t = tree(rng);
    t.position.set(x, 0, z);
    t.rotation.y = rng() * TAU;
    scatter.add(t);
  }
  const cx = (WORLD.min.x + WORLD.max.x) / 2, cz = (WORLD.min.z + WORLD.max.z) / 2;
  const rx = (WORLD.max.x - WORLD.min.x) / 2 + 7, rz = (WORLD.max.z - WORLD.min.z) / 2 + 7;
  for (let i = 0; i < 108; i++) {
    const a = (i / 108) * TAU + rng() * 0.05;
    const t = tree(rng);
    t.position.set(cx + Math.cos(a) * (rx + rng() * 9), 0, cz + Math.sin(a) * (rz + rng() * 9));
    t.rotation.y = rng() * TAU;
    scatter.add(t);
  }
  root.add(scatter);

  scene.add(root);

  // One traversal collects every footprint that was declared at build time.
  // World position and yaw are READ off the matrix chain, so a stall that moves
  // takes its collision with it.
  const blockers = [];
  const p = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  root.updateWorldMatrix(true, true);
  root.traverse((o) => {
    const b = o.userData && o.userData.block;
    if (!b) return;
    o.getWorldPosition(p);
    o.getWorldQuaternion(q);
    e.setFromQuaternion(q, 'YXZ');
    blockers.push(b.round
      ? { round: true, x: p.x, z: p.z, r: b.r }
      : { round: false, x: p.x, z: p.z, hw: b.hw, hd: b.hd, yaw: e.y });
  });

  return { root, zoneGroups, interactables, blockers };
}

// Lighting. Late afternoon, fixed. The village has no day cycle on purpose: a
// clock would invite sentences that put a time-of-day word into a frame, and
// whether `na` belongs before those words is still an open question in
// CONCEPT.md waiting on Nazzy. Nothing here generates such a sentence, and a
// static late afternoon is the honest way to keep it that way until it is
// answered - Ndewo, the general daytime greeting, covers the whole scene.
export function buildStage(scene, renderer) {
  const start = phaseForHour(new Date().getHours());

  scene.background = new THREE.Color(start.sky);
  // Far enough that a player standing in the market can still read the school
  // and the university across the village. At 60/190 the two far zones washed
  // out entirely, which turned a five-zone village into a three-zone one.
  scene.fog = new THREE.Fog(start.fog, 95, 320);

  // A face has to stay readable whichever way a villager happens to be standing,
  // and one sun means part of the roster is always backlit. The hemisphere does
  // that work, so it carries more here than a product scene would give it - and
  // more again at night, where it is most of the light there is.
  const hemi = new THREE.HemisphereLight(start.hemiSky, start.hemiGround, start.hemi);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(start.sun.colour, start.sun.intensity);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const s = 78;
  sun.shadow.camera.left = -s; sun.shadow.camera.right = s;
  sun.shadow.camera.top = s; sun.shadow.camera.bottom = -s;
  sun.shadow.camera.near = 1; sun.shadow.camera.far = 190;
  // Tight bias. A wide penumbra with no contact darkening is what made two
  // earlier studio builds read as floating even with geometry sat exactly on the
  // floor; a small normalBias plus a real contact shadow is the fix.
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 0.022;
  scene.add(sun);
  scene.add(sun.target);

  // A cool bounce from the opposite side so shadowed faces are not dead.
  const fill = new THREE.DirectionalLight(0x9fb8d6, start.fill);
  fill.position.set(40, 26, -44);
  scene.add(fill);

  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = start.exposure;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  // The sun's POSITION is derived from an azimuth and an altitude rather than
  // typed as an xyz per phase. Typed, the three daytime phases would each need
  // their own vector and the shadow direction would not track the light colour.
  const SUN_DIST = 96;
  const place = (az, alt) => sun.position.set(
    Math.sin(az) * Math.cos(alt) * SUN_DIST,
    Math.sin(alt) * SUN_DIST,
    Math.cos(az) * Math.cos(alt) * SUN_DIST,
  );
  place(start.sun.az, start.sun.alt);

  // Crossfade state. Everything eases on the house curve; nothing switches.
  const from = { ...start, sunAz: start.sun.az, sunAlt: start.sun.alt };
  let target = from;
  let t = 1;
  const skyC = new THREE.Color(start.sky);
  const fogC = new THREE.Color(start.fog);
  const sunC = new THREE.Color(start.sun.colour);
  const hsC = new THREE.Color(start.hemiSky);
  const hgC = new THREE.Color(start.hemiGround);
  const a = {
    sky: new THREE.Color(start.sky), fog: new THREE.Color(start.fog), sun: new THREE.Color(start.sun.colour),
    hs: new THREE.Color(start.hemiSky), hg: new THREE.Color(start.hemiGround),
  };
  let cur = start;

  const stage = {
    sun, hemi, fill,
    get phase() { return target; },
    // Called once per frame. dt in seconds.
    update(dt) {
      if (t >= 1) return;
      t = Math.min(1, t + (dt * 1000) / MOTION.revealMs);
      // The house easing curve, evaluated rather than approximated.
      const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      const mix = (x, y) => x + (y - x) * e;
      skyC.copy(a.sky).lerp(new THREE.Color(target.sky), e);
      fogC.copy(a.fog).lerp(new THREE.Color(target.fog), e);
      sunC.copy(a.sun).lerp(new THREE.Color(target.sun.colour), e);
      hsC.copy(a.hs).lerp(new THREE.Color(target.hemiSky), e);
      hgC.copy(a.hg).lerp(new THREE.Color(target.hemiGround), e);
      scene.background = skyC;
      scene.fog.color.copy(fogC);
      sun.color.copy(sunC);
      hemi.color.copy(hsC);
      hemi.groundColor.copy(hgC);
      sun.intensity = mix(cur.sun.intensity, target.sun.intensity);
      hemi.intensity = mix(cur.hemi, target.hemi);
      fill.intensity = mix(cur.fill, target.fill);
      renderer.toneMappingExposure = mix(cur.exposure, target.exposure);
      place(mix(cur.sun.az, target.sun.az), mix(cur.sun.alt, target.sun.alt));
      if (t >= 1) cur = target;
    },
    setPhase(phase) {
      if (!phase || phase === target) return;
      // Restart the fade from wherever it currently IS, not from the last
      // phase's book values. Pressing T twice quickly otherwise snaps back to
      // the previous look for a frame before starting the new fade.
      a.sky.copy(scene.background);
      a.fog.copy(scene.fog.color);
      a.sun.copy(sun.color);
      a.hs.copy(hemi.color);
      a.hg.copy(hemi.groundColor);
      cur = {
        sky: scene.background.getHex(), fog: scene.fog.color.getHex(),
        hemiSky: hemi.color.getHex(), hemiGround: hemi.groundColor.getHex(),
        hemi: hemi.intensity, fill: fill.intensity, exposure: renderer.toneMappingExposure,
        sun: {
          colour: sun.color.getHex(), intensity: sun.intensity,
          az: Math.atan2(sun.position.x, sun.position.z),
          alt: Math.asin(Math.max(-1, Math.min(1, sun.position.y / SUN_DIST))),
        },
      };
      target = phase;
      t = 0;
    },
  };
  return stage;
}
