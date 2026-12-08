// The base humanoid. One rig, built once, varied per villager.
//
// PROPORTIONS ARE THE WHOLE POINT AND THEY ARE DERIVED, NOT TYPED.
// CONCEPT.md rejects chibi and rejects blocky, and names Oceanhorn: normal
// head-to-body ratio, clean simplified geometry, stylised materials. So every
// landmark below is a fraction of standing height taken from ordinary human
// anthropometry, and nothing carries a hand-picked number:
//
//   head height   0.135 H   -> a 1.74 m figure is 7.4 heads, which is adult normal
//   shoulder      0.818 H
//   hip           0.530 H
//   knee          0.285 H
//   ankle         0.043 H
//   fingertip     0.440 H   (arms hang to mid-thigh, which is what makes a
//                            figure read as an adult rather than a doll)
//   shoulder half 0.115 H
//
// Change `height` and the whole figure rescales correctly, which is how the
// child and elder variants work without a second model.
//
// A NOTE ON THE HOUSE RULE. `_studio/vivid-vault-lessons.md` says human figures
// default to imported or generated, never hand-modelled from primitives, after
// the Kilbride bartender. That rule was written for PHOTOREAL scenes, where a
// simplified human reads as broken rather than stylised. This scene is
// deliberately stylised, and the brief for this project directs a procedural rig
// explicitly. The mitigation for the failure mode the rule protects against is
// in here rather than in a mesh file: real proportions, a lofted torso with an
// actual waist rather than a scaled capsule, and eyes - the three things whose
// absence is what made the bartender read as a mannequin.

import * as THREE from '../vendor/three.module.js';
import { loftTube, limbCapsule, ellipsoid, cone, slab, outwardFraction } from './geo.js';
import { SKIN, HAIR } from './palette.js';

// Landmarks as fractions of standing height.
export const L = {
  head: 0.135,
  shoulder: 0.818,
  chest: 0.720,
  waist: 0.620,
  hip: 0.530,
  knee: 0.285,
  ankle: 0.043,
  fingertip: 0.440,
  shoulderHalf: 0.115,  // acromion, half of a 0.23 H biacromial breadth
  armHalf: 0.101,       // the glenohumeral JOINT, which is inboard of the acromion
  neckHalf: 0.035,
  hipHalf: 0.055,
  chestHalf: 0.098,
  waistHalf: 0.082,
  depth: 0.62,          // torso depth as a fraction of its own width
  // Arm segments, as fractions of shoulder-to-fingertip. Real ratios: upper arm
  // 0.186 H, forearm 0.146 H, hand 0.108 H, which normalise to these. The first
  // pass gave the hand 0.135 and it rendered as a 4 cm stub.
  upperArm: 0.42,
  foreArm: 0.33,
  hand: 0.25,
};

function mat(colour, opts = {}) {
  return new THREE.MeshStandardMaterial({
    color: colour,
    roughness: opts.roughness ?? 0.86,
    metalness: 0,
    ...opts,
  });
}

// The torso is LOFTED, not a scaled capsule. A capsule has no waist, and a
// figure with no waist reads as a mannequin whatever else is right about it.
function buildTorso(H, build, skinMat) {
  const w = (f) => H * f * build.width;
  // The top TWO rows are what make this a person rather than a bell. A torso
  // that ends at shoulder width and then domes over has no trapezius and no
  // neck: the dome climbs to within 2 cm of the chin and the head appears to sit
  // straight on the collarbones. The acromion shelf plus a narrow neck-base row
  // gives the slope from shoulder to neck that the eye actually reads.
  const rows = [
    { y: H * L.hip * 0.94, rx: w(L.hipHalf * 1.42) * build.hip, rz: w(L.hipHalf * 1.42) * L.depth * 1.15 },
    { y: H * L.hip * 1.06, rx: w(L.hipHalf * 1.50) * build.hip, rz: w(L.hipHalf * 1.50) * L.depth * 1.15 },
    { y: H * L.waist, rx: w(L.waistHalf) * build.waist, rz: w(L.waistHalf) * L.depth * 1.05 },
    { y: H * L.chest, rx: w(L.chestHalf) * build.chest, rz: w(L.chestHalf) * L.depth },
    // The acromion row sits AT the shoulder landmark, and the arm joint hangs
    // just below it. Put the row lower than the joint and the deltoids stand up
    // above the shoulder line as two loose balls, which is what made the first
    // pass read as an action figure with pauldrons.
    { y: H * L.shoulder * 0.995, rx: w(L.shoulderHalf * 0.95) * build.shoulder, rz: w(L.shoulderHalf * 0.88) * L.depth * 0.94 },
    { y: H * L.shoulder * 1.010, rx: w(L.shoulderHalf * 0.72) * build.shoulder, rz: w(L.shoulderHalf * 0.66) * L.depth * 0.94 },
    { y: H * L.shoulder * 1.024, rx: w(L.neckHalf * 1.30), rz: w(L.neckHalf * 1.26) },
  ];
  const g = loftTube(rows, 20, { domeBottom: 0.5, domeTop: 0.10 });
  // Winding self-check. Cheap, and a backwards torso reads as a missing body.
  const f = outwardFraction(g);
  if (f < 0.5) { console.warn('[humanoid] torso wound inside out, flipping'); g.index.array.reverse(); }
  const m = new THREE.Mesh(g, skinMat);
  m.castShadow = true; m.receiveShadow = true;
  m.name = 'torso';
  return m;
}

// A simplified head with a jaw, not a sphere. Eyes are two dark lenses set into
// sockets; there is no mouth, which is the stylised register the references use.
function buildHead(H, skinMat, spec) {
  const g = new THREE.Group();
  g.name = 'headMesh';
  // The head is built at a nominal size, then MEASURED and normalised to exactly
  // hh chin-to-crown, centred on its own origin. Authoring it to land on the
  // number directly does not work: the skull is a loft with asymmetric domes at
  // both ends, so its real extent is ~20% more than the row coordinates suggest.
  // Typed, that made every figure 6% too tall and dropped the head count from
  // 7.4 to 6.5 - which is the drift toward the chibi read CONCEPT.md rejects.
  const hh = H * L.head;
  const core = new THREE.Group();
  const rx = hh * 0.40, ry = hh * 0.50, rz = hh * 0.44;

  const skull = new THREE.Mesh(loftTube([
    { y: -ry * 1.00, rx: rx * 0.52, rz: rz * 0.62 },   // chin
    { y: -ry * 0.62, rx: rx * 0.80, rz: rz * 0.88 },   // jaw
    { y: -ry * 0.18, rx: rx * 0.99, rz: rz * 1.00 },   // cheek
    { y: ry * 0.30, rx: rx * 1.00, rz: rz * 0.98 },    // brow
    { y: ry * 0.74, rx: rx * 0.86, rz: rz * 0.84 },    // crown
  ], 20, { domeBottom: 0.35, domeTop: 0.75 }), skinMat);
  skull.castShadow = true;
  core.add(skull);

  // Nose. Small, but its absence is one of the things that reads as "unfinished"
  // rather than "stylised".
  const nose = new THREE.Mesh(ellipsoid(rx * 0.15, ry * 0.15, rz * 0.20, 10, 8), skinMat);
  nose.position.set(0, -ry * 0.10, rz * 0.92);
  core.add(nose);

  const eyeMat = mat(0x1a1410, { roughness: 0.35 });
  const whiteMat = mat(0xe8e2d6, { roughness: 0.5 });
  for (const s of [-1, 1]) {
    // Set INTO the face, not stuck onto it. The first pass had the sclera
    // standing 10% of the head's depth proud of the cheek, which reads as googly
    // rather than as stylised.
    const socket = new THREE.Mesh(ellipsoid(rx * 0.21, ry * 0.125, rz * 0.065, 12, 8), whiteMat);
    socket.position.set(s * rx * 0.40, ry * 0.045, rz * 0.795);
    socket.rotation.y = s * -0.24;
    core.add(socket);
    const iris = new THREE.Mesh(ellipsoid(rx * 0.100, ry * 0.100, rz * 0.050, 10, 8), eyeMat);
    iris.position.set(s * rx * 0.40, ry * 0.040, rz * 0.828);
    iris.rotation.y = s * -0.24;
    core.add(iris);
    const brow = new THREE.Mesh(slab(rx * 0.46, ry * 0.050, rz * 0.09), mat(spec.hairColour, { roughness: 0.9 }));
    brow.position.set(s * rx * 0.40, ry * 0.170, rz * 0.79);
    brow.rotation.set(0.12, s * -0.24, s * 0.10);
    core.add(brow);
  }

  const ear = ellipsoid(rx * 0.09, ry * 0.17, rz * 0.13, 8, 6);
  for (const s of [-1, 1]) {
    const e = new THREE.Mesh(ear, skinMat);
    e.position.set(s * rx * 0.96, -ry * 0.05, -rz * 0.02);
    core.add(e);
  }

  // Measure the bare skull BEFORE hair goes on: a bun or a head tie legitimately
  // adds height, and normalising against them would shrink the face to pay for
  // the hat.
  const b = new THREE.Box3().setFromObject(core);
  const scale = hh / Math.max(1e-6, b.max.y - b.min.y);
  const centre = (b.max.y + b.min.y) / 2;

  addHair(core, rx, ry, rz, spec);
  core.scale.setScalar(scale);
  core.position.y = -centre * scale;
  g.add(core);
  // Reported so callers can place the head by its crown rather than guessing.
  g.userData.headHeight = hh;
  return g;
}

// Hair carries most of the read on age and gender at village distance, which is
// why it varies more than anything else here.
function addHair(g, rx, ry, rz, spec) {
  const hm = mat(spec.hairColour, { roughness: 0.95 });
  const style = spec.hairStyle;

  if (style === 'crop' || style === 'crop-grey') {
    const cap = new THREE.Mesh(loftTube([
      { y: -ry * 0.12, rx: rx * 1.01, rz: rz * 0.99 },
      { y: ry * 0.30, rx: rx * 1.03, rz: rz * 1.00 },
      { y: ry * 0.62, rx: rx * 1.00, rz: rz * 0.97 },
      { y: ry * 0.84, rx: rx * 0.82, rz: rz * 0.80 },
    ], 18, { domeBottom: 0, domeTop: 0.9 }), hm);
    cap.position.z = -rz * 0.04;
    cap.castShadow = true;
    g.add(cap);
  } else if (style === 'bun') {
    // The lowest row sits well down the skull so the hairline crosses the head
    // at a steep angle. Cut level with the brow it grazed the skull almost
    // tangentially and the intersection printed as a row of triangular teeth.
    const cap = new THREE.Mesh(loftTube([
      { y: -ry * 0.16, rx: rx * 1.02, rz: rz * 1.00 },
      { y: ry * 0.30, rx: rx * 1.05, rz: rz * 1.02 },
      { y: ry * 0.66, rx: rx * 1.02, rz: rz * 0.99 },
      { y: ry * 0.86, rx: rx * 0.84, rz: rz * 0.82 },
    ], 18, { domeBottom: 0, domeTop: 0.9 }), hm);
    cap.position.z = -rz * 0.05;
    g.add(cap);
    const bun = new THREE.Mesh(ellipsoid(rx * 0.46, ry * 0.40, rz * 0.42, 12, 10), hm);
    bun.position.set(0, ry * 0.60, -rz * 1.02);
    bun.castShadow = true;
    g.add(bun);
  } else if (style === 'braids') {
    const cap = new THREE.Mesh(loftTube([
      { y: -ry * 0.16, rx: rx * 1.02, rz: rz * 1.00 },
      { y: ry * 0.32, rx: rx * 1.05, rz: rz * 1.02 },
      { y: ry * 0.68, rx: rx * 1.02, rz: rz * 0.99 },
      { y: ry * 0.88, rx: rx * 0.84, rz: rz * 0.82 },
    ], 18, { domeBottom: 0, domeTop: 0.9 }), hm);
    cap.position.z = -rz * 0.05;
    g.add(cap);
    // A few thick braids falling to the nape. Not strands - at this scale
    // individual hair reads as noise, and a small number of heavy forms reads
    // as the real thing.
    for (let i = 0; i < 5; i++) {
      const t = (i / 4 - 0.5) * 1.6;
      const b = new THREE.Mesh(limbCapsule(rx * 0.15, ry * 0.62, 8, -1), hm);
      b.position.set(Math.sin(t) * rx * 0.82, ry * 0.42, -rz * 0.62 - Math.cos(t) * rz * 0.24);
      b.rotation.set(0.42, 0, -Math.sin(t) * 0.30);
      g.add(b);
    }
  } else if (style === 'tie') {
    // A head tie wrapped over the hair. One of the strongest silhouette cues in
    // the whole roster and it costs two meshes.
    const cap = new THREE.Mesh(loftTube([
      { y: ry * 0.14, rx: rx * 1.02, rz: rz * 1.00 },
      { y: ry * 0.60, rx: rx * 1.00, rz: rz * 0.98 },
    ], 16, { domeBottom: 0, domeTop: 0.8 }), hm);
    g.add(cap);
    const clothM = mat(spec.tieColour ?? 0xd8a13a, { roughness: 0.8 });
    const wrap = new THREE.Mesh(loftTube([
      { y: ry * 0.16, rx: rx * 1.12, rz: rz * 1.10 },
      { y: ry * 0.62, rx: rx * 1.22, rz: rz * 1.18 },
      { y: ry * 1.02, rx: rx * 0.96, rz: rz * 0.94 },
    ], 18, { domeBottom: 0, domeTop: 0.5 }), clothM);
    wrap.castShadow = true;
    g.add(wrap);
    const knot = new THREE.Mesh(ellipsoid(rx * 0.34, ry * 0.30, rz * 0.30, 10, 8), clothM);
    knot.position.set(rx * 0.55, ry * 0.95, -rz * 0.35);
    g.add(knot);
  }
}

function buildLimb(parent, joints, name, { radius, length, colour, radial = 12 }) {
  const pivot = new THREE.Object3D();
  pivot.name = name;
  parent.add(pivot);
  joints[name] = pivot;
  // Limbs hang DOWN from their pivot and are built that way, so no mesh in the
  // rig is mirrored. Every joint shares one convention: local -y is down the
  // limb. A figure faces +z, and rotating (0,-1,0) about +x by a positive angle
  // sends the tip to -z, so POSITIVE rotation.x swings a limb BACKWARD. Signs in
  // anim.js follow from that one fact rather than from trial and error.
  const m = new THREE.Mesh(limbCapsule(radius, length, radial, -1), colour);
  m.castShadow = true;
  pivot.add(m);
  pivot.userData.mesh = m;
  return pivot;
}

// spec:
//   height, build {width,chest,waist,hip}, skin, hairStyle, hairColour,
//   garment {kind, colour, accent}, accessory, stoop
export function buildHumanoid(spec) {
  const H = spec.height;
  const build = { width: 1, chest: 1, waist: 1, hip: 1, shoulder: 1, ...(spec.build || {}) };
  const skinMat = mat(spec.skin, { roughness: 0.78 });
  const clothMat = mat(spec.garment.colour, { roughness: 0.9 });
  const accentMat = mat(spec.garment.accent ?? spec.garment.colour, { roughness: 0.9 });

  const root = new THREE.Group();
  root.name = spec.name || 'humanoid';
  const joints = {};

  // hips sit at the hip landmark; everything above hangs off it.
  const hips = new THREE.Object3D();
  hips.position.y = H * L.hip;
  hips.name = 'hips';
  root.add(hips); joints.hips = hips;

  const spine = new THREE.Object3D();
  spine.name = 'spine';
  hips.add(spine); joints.spine = spine;

  // The torso mesh is authored in root space (its rows carry absolute y), so it
  // is added under spine with the hip offset removed. That keeps one set of
  // landmark numbers for the whole figure instead of two.
  const torso = buildTorso(H, build, skinMat);
  torso.position.y = -H * L.hip;
  spine.add(torso);

  // Garment shell over the torso. A real second surface, not a material group -
  // a garment has its own hem and neckline and those are silhouette.
  if (spec.garment.kind !== 'bare') {
    const w = (f) => H * f * build.width;
    const robe = spec.garment.kind === 'robe';
    // A tunic hem sits at mid-thigh, not at the shin. Taken to the shin it was
    // a straight-sided sack from ankle to shoulder with no waist anywhere in it,
    // and a garment with no waist reads as a tent however good the body under it
    // is. The flare below the waist is what makes it hang like cloth.
    // A blouse worn with a wrapper stops just above the waist and the wrapper
    // covers the rest. Taken down to the hip it ran INSIDE the wrapper with only
    // 5 mm between the two surfaces, which rendered as a torn sawtooth hem all
    // the way round - two nearly-coincident surfaces, not a modelling choice.
    const tucked = spec.garment.lower === 'wrapper';
    const top = robe ? L.knee * 1.30
      : tucked ? L.waist * 1.06
        : (spec.garment.kind === 'wrapper' ? L.waist : L.hip * 0.92);
    const flare = robe ? 1.34 : 1.09;
    // The collar STOPS at the acromion and does not dome over. Domed, it closed
    // across the neck entirely, and a figure with no neck reads as broken long
    // before anyone can say why.
    const rows = tucked ? [
      { y: H * top, rx: w(L.waistHalf) * build.waist * 1.14, rz: w(L.waistHalf) * L.depth * 1.18 },
      { y: H * L.chest, rx: w(L.chestHalf) * build.chest * 1.07, rz: w(L.chestHalf) * L.depth * 1.09 },
      { y: H * L.shoulder * 0.998, rx: w(L.shoulderHalf * 0.99) * build.shoulder, rz: w(L.shoulderHalf * 0.90) * L.depth },
      { y: H * L.shoulder * 1.012, rx: w(L.shoulderHalf * 0.76) * build.shoulder, rz: w(L.shoulderHalf * 0.70) * L.depth },
      { y: H * L.shoulder * 1.028, rx: w(L.neckHalf * 1.48), rz: w(L.neckHalf * 1.42) },
    ] : [
      { y: H * top, rx: w(L.hipHalf * 1.52) * build.hip * flare, rz: w(L.hipHalf * 1.52) * L.depth * 1.24 * (robe ? 1.18 : 1) },
      { y: H * L.hip, rx: w(L.hipHalf * 1.52) * build.hip * 1.06, rz: w(L.hipHalf * 1.52) * L.depth * 1.20 },
      { y: H * L.waist, rx: w(L.waistHalf) * build.waist * 1.08, rz: w(L.waistHalf) * L.depth * 1.12 },
      { y: H * L.chest, rx: w(L.chestHalf) * build.chest * 1.07, rz: w(L.chestHalf) * L.depth * 1.09 },
      // Three rows for the shoulder slope. One row plus a dome gave a flat-topped
      // slab with the deltoids stuck on the corners like pauldrons.
      { y: H * L.shoulder * 0.998, rx: w(L.shoulderHalf * 0.99) * build.shoulder, rz: w(L.shoulderHalf * 0.90) * L.depth },
      { y: H * L.shoulder * 1.012, rx: w(L.shoulderHalf * 0.76) * build.shoulder, rz: w(L.shoulderHalf * 0.70) * L.depth },
      { y: H * L.shoulder * 1.028, rx: w(L.neckHalf * 1.48), rz: w(L.neckHalf * 1.42) },
    ];
    const shirt = new THREE.Mesh(loftTube(rows, 20, { domeBottom: 0.06, domeTop: 0 }), clothMat);
    shirt.material.side = THREE.DoubleSide;   // the open collar and hem are seen from inside
    shirt.position.y = -H * L.hip;
    shirt.castShadow = true; shirt.receiveShadow = true;
    shirt.name = 'garment';
    spine.add(shirt);

    // A sash at the waist. One mesh, and it is the difference between a tunic
    // and a sack: it is the only thing that tells the eye where the waist is
    // once cloth has covered the body's own.
    if ((robe || spec.garment.sash) && !tucked) {
      const sashY = H * L.waist * 1.01;
      const sash = new THREE.Mesh(loftTube([
        { y: sashY - H * 0.030, rx: w(L.waistHalf) * build.waist * 1.11, rz: w(L.waistHalf) * L.depth * 1.15 },
        { y: sashY + H * 0.030, rx: w(L.waistHalf) * build.waist * 1.13, rz: w(L.waistHalf) * L.depth * 1.17 },
      ], 20, { domeBottom: 0, domeTop: 0 }), accentMat);
      sash.position.y = -H * L.hip;
      sash.castShadow = true;
      sash.name = 'sash';
      spine.add(sash);
    }
  }

  // Neck and head.
  const neck = new THREE.Object3D();
  neck.position.y = H * (L.shoulder - L.hip) * 0.99;
  neck.name = 'neck';
  spine.add(neck); joints.neck = neck;
  const neckMesh = new THREE.Mesh(limbCapsule(H * L.neckHalf * 0.88, H * 0.078, 10), skinMat);
  neckMesh.castShadow = true;
  neck.add(neckMesh);

  const headJoint = new THREE.Object3D();
  headJoint.position.y = H * 0.062;
  headJoint.name = 'head';
  neck.add(headJoint); joints.head = headJoint;
  const headMesh = buildHead(H, skinMat, spec);
  // The head is placed so the CROWN lands at exactly H. Standing height is then
  // the spec number by construction rather than by luck, which is what makes
  // "7.4 heads" a fact about the figure instead of an intention.
  const headJointY = H * L.hip + neck.position.y + headJoint.position.y;
  headMesh.position.y = H - (H * L.head) / 2 - headJointY;
  headJoint.add(headMesh);

  // Arms. Lengths come off the fingertip landmark so the hand lands at mid-thigh.
  const armSpan = H * (L.shoulder - L.fingertip);
  const upperLen = armSpan * L.upperArm;
  const foreLen = armSpan * L.foreArm;
  const handLen = armSpan * L.hand;
  const armR = H * 0.0255 * build.width;
  const sleeveKind = spec.garment.sleeve ?? 'short';

  for (const [side, s] of [['L', -1], ['R', 1]]) {
    const shoulder = new THREE.Object3D();
    // The arm hangs from the GLENOHUMERAL joint, which is inboard of the
    // acromion. Hung from the acromion the arms stand off the ribs with a gap of
    // daylight either side, which is the tell that made the first pass read as
    // an action figure.
    shoulder.position.set(s * H * L.armHalf * build.width * build.shoulder, H * (L.shoulder - L.hip) * 0.93, 0);
    shoulder.name = 'shoulder' + side;
    spine.add(shoulder); joints[shoulder.name] = shoulder;

    // The deltoid, which is the widest point of a real shoulder - bideltoid
    // breadth runs a little past biacromial, so this is meant to stand proud of
    // the acromion shelf, not to sit inside it.
    const cap = new THREE.Mesh(ellipsoid(armR * 1.16, armR * 1.26, armR * 1.16, 12, 10),
      spec.garment.kind === 'bare' ? skinMat : clothMat);
    cap.position.y = armR * 0.06;
    shoulder.add(cap);

    const upper = buildLimb(shoulder, joints, 'upperArm' + side, { radius: armR, length: upperLen, colour: skinMat });
    if (sleeveKind !== 'none' && spec.garment.kind !== 'bare') {
      // The sleeve starts at the joint and runs past the cap, so the two read as
      // one form. At the same radius with a gap between them they read as a ball
      // and a tube.
      const sleeveLen = sleeveKind === 'long' ? upperLen * 0.99 : upperLen * 0.62;
      const sl = new THREE.Mesh(limbCapsule(armR * 1.16, sleeveLen, 12, -1), clothMat);
      sl.castShadow = true;
      upper.add(sl);
    }

    const elbow = new THREE.Object3D();
    elbow.position.y = -upperLen;
    elbow.name = 'elbow' + side;
    upper.add(elbow); joints[elbow.name] = elbow;
    buildLimb(elbow, joints, 'foreArm' + side, { radius: armR * 0.88, length: foreLen, colour: skinMat });

    const wrist = new THREE.Object3D();
    wrist.position.y = -foreLen;
    wrist.name = 'wrist' + side;
    joints['foreArm' + side].add(wrist); joints[wrist.name] = wrist;
    const hand = new THREE.Mesh(ellipsoid(armR * 1.05, handLen * 0.52, armR * 0.55, 10, 8), skinMat);
    hand.position.y = -handLen * 0.46;
    hand.castShadow = true;
    wrist.add(hand);
  }

  // Legs.
  const thighLen = H * (L.hip - L.knee);
  const shinLen = H * (L.knee - L.ankle);
  const legR = H * 0.0345 * build.width * build.hip;

  for (const [side, s] of [['L', -1], ['R', 1]]) {
    const thighJ = buildLimb(hips, joints, 'thigh' + side, { radius: legR, length: thighLen, colour: skinMat });
    thighJ.position.set(s * H * L.hipHalf * build.width * build.hip, 0, 0);

    const knee = new THREE.Object3D();
    knee.position.y = -thighLen;
    knee.name = 'knee' + side;
    thighJ.add(knee); joints[knee.name] = knee;
    buildLimb(knee, joints, 'shin' + side, { radius: legR * 0.80, length: shinLen, colour: skinMat });

    const ankle = new THREE.Object3D();
    ankle.position.y = -shinLen;
    ankle.name = 'ankle' + side;
    joints['shin' + side].add(ankle); joints[ankle.name] = ankle;
    // The sole is placed ON the ground by subtraction, not by a typed offset:
    // the ankle sits at H * L.ankle, so dropping the foot's own half-height from
    // that puts its underside at exactly y = 0. A figure hovering over its own
    // contact shadow is the first thing anyone notices, and it has cost the
    // studio two builds already.
    const footRy = H * 0.020;
    const foot = new THREE.Mesh(ellipsoid(legR * 0.86, footRy, H * 0.055, 10, 8), mat(0x4a3524, { roughness: 0.9 }));
    foot.position.set(0, footRy - H * L.ankle, H * 0.024);
    foot.castShadow = true;
    ankle.add(foot);
  }

  // Lower garments. Trousers ride the legs; a wrapper is one cone from the waist
  // and hides them, which is why the two are exclusive.
  if (spec.garment.lower === 'trousers') {
    for (const side of ['L', 'R']) {
      const t = new THREE.Mesh(limbCapsule(legR * 1.16, thighLen * 1.02, 12, -1), accentMat);
      t.castShadow = true;
      joints['thigh' + side].add(t);
      const sh = new THREE.Mesh(limbCapsule(legR * 0.96, shinLen * 0.94, 12, -1), accentMat);
      sh.castShadow = true;
      joints['knee' + side].add(sh);
    }
  } else if (spec.garment.lower === 'shorts') {
    for (const side of ['L', 'R']) {
      const t = new THREE.Mesh(limbCapsule(legR * 1.20, thighLen * 0.58, 12, -1), accentMat);
      t.castShadow = true;
      joints['thigh' + side].add(t);
    }
  } else if (spec.garment.lower === 'wrapper') {
    const hemY = spec.garment.hem ?? L.knee * 0.80;
    // The waistband is deliberately WIDER than the blouse hem it covers, and
    // sits above it, so the blouse is fully inside the wrapper. Two surfaces
    // 5 mm apart do not read as layered clothing, they read as torn cloth.
    const wrap = new THREE.Mesh(loftTube([
      { y: H * hemY, rx: H * L.hipHalf * build.width * 2.10, rz: H * L.hipHalf * build.width * 1.76 },
      { y: H * L.hip * 1.02, rx: H * L.hipHalf * build.width * build.hip * 1.66, rz: H * L.hipHalf * build.width * L.depth * 1.38 },
      { y: H * L.waist * 1.10, rx: H * L.waistHalf * build.width * build.waist * 1.24, rz: H * L.waistHalf * build.width * L.depth * 1.30 },
    ], 20, { domeBottom: 0, domeTop: 0 }), accentMat);
    wrap.position.y = -H * L.hip;
    wrap.castShadow = true; wrap.receiveShadow = true;
    wrap.material.side = THREE.DoubleSide;   // an open hem is visible from below
    spine.add(wrap);
  }

  // Anchor for anything carried in front - a basin, a clipboard, a book. It
  // hangs off the SPINE rather than off the wrist on purpose: attached to the
  // wrist, a tray inherits the elbow's angle and tips its contents onto the
  // floor the moment the arm poses. The arm is then posed to look like it is
  // holding what the anchor carries, which is the same trick a game rig uses.
  const carry = new THREE.Object3D();
  carry.name = 'carry';
  carry.position.set(-H * 0.055, H * (L.waist - L.hip) * 0.86, H * 0.155);
  spine.add(carry); joints.carry = carry;

  // A stoop is a real posture change through the spine and neck, not a rotation
  // of the whole figure - tipping the root would take the feet off the ground.
  if (spec.stoop) {
    spine.rotation.x = spec.stoop;
    neck.rotation.x = -spec.stoop * 0.55;
    headJoint.rotation.x = -spec.stoop * 0.35;
  }

  root.userData = { joints, height: H, spec, restStoop: spec.stoop || 0 };
  return { root, joints, height: H };
}

export function pickSkin(rng) { return SKIN[Math.floor(rng() * SKIN.length)]; }
export { HAIR, mat as bodyMaterial };
