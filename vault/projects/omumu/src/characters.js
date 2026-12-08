// One rig, eight villagers, one player.
//
// Nothing here models a character. Every difference between Mama Ngozi and
// Kelechi is READ OUT OF npc-roster.json - ageBand, gender, occupation, family
// status and zone - and turned into height, build, posture, hair, garment and a
// carried object. That is the requirement in CONCEPT.md ("all 8 NPCs are built
// from it, varied by the roster data ... not by hand-designing each character
// from scratch"), and it is also what makes the roster the single source of
// truth: change a profile and the figure changes with it.
//
// The variation is deliberately load-bearing on SILHOUETTE, not on colour.
// Colour is invisible in a contact shadow and at 20 m; a head tie, a stoop, a
// satchel and a hem line are not.

import * as THREE from '../vendor/three.module.js';
import { buildHumanoid, L } from './humanoid.js';
import { limbCapsule, ellipsoid, slab, cone, seeded } from './geo.js';
import { SKIN, HAIR, SCENE } from './palette.js';

// Height by age band, before per-person jitter. An elder loses a little height,
// a student has not finished growing. Both are real and both are silhouette.
const BAND_HEIGHT = { child: 1.28, student: 1.68, adult: 1.75, elder: 1.68 };

const CLOTH = SCENE.cloth;

function garmentFor(npc, rng) {
  const pick = (arr) => arr[Math.floor(rng() * arr.length)];
  const colour = pick(CLOTH);
  let accent = pick(CLOTH.filter((c) => c !== colour));

  // Occupation dresses the figure. School is the strongest single cue in the
  // roster because a uniform is a uniform.
  if (npc.occupation === 'school') {
    return { kind: 'shirt', colour: 0xdfe6ea, accent: 0x3a4a6b, lower: 'shorts', sleeve: 'short' };
  }
  if (npc.occupation === 'university') {
    return { kind: 'shirt', colour, accent, lower: npc.gender === 'f' ? 'wrapper' : 'trousers', sleeve: 'short', hem: L.knee * 0.62 };
  }
  if (npc.ageBand === 'elder') {
    return npc.gender === 'm'
      ? { kind: 'robe', colour, accent: colour, lower: 'trousers', sleeve: 'long' }
      : { kind: 'shirt', colour, accent, lower: 'wrapper', sleeve: 'long', hem: L.knee * 0.42 };
  }
  if (npc.occupation === 'work') {
    return npc.gender === 'f'
      ? { kind: 'shirt', colour, accent, lower: 'wrapper', sleeve: 'short', hem: L.knee * 0.52 }
      : { kind: 'shirt', colour, accent: 0x3d4148, lower: 'trousers', sleeve: 'long' };
  }
  return npc.gender === 'f'
    ? { kind: 'shirt', colour, accent, lower: 'wrapper', sleeve: 'short', hem: L.knee * 0.58 }
    : { kind: 'shirt', colour, accent: 0x4a4038, lower: 'trousers', sleeve: 'short' };
}

function hairFor(npc, rng) {
  const elder = npc.ageBand === 'elder';
  const colour = elder ? (rng() > 0.5 ? HAIR.grey : HAIR.greyDark) : (rng() > 0.5 ? HAIR.dark : HAIR.mid);
  if (npc.gender === 'm') return { hairStyle: 'crop', hairColour: colour };
  if (elder) return { hairStyle: 'tie', hairColour: colour, tieColour: CLOTH[Math.floor(rng() * CLOTH.length)] };
  if (npc.ageBand === 'student') return { hairStyle: rng() > 0.5 ? 'braids' : 'bun', hairColour: colour };
  return { hairStyle: rng() > 0.45 ? 'tie' : 'braids', hairColour: colour, tieColour: CLOTH[Math.floor(rng() * CLOTH.length)] };
}

// What the villager is holding or wearing. Occupation first, then age.
function accessoryFor(npc, joints, H, rng) {
  const wood = new THREE.MeshStandardMaterial({ color: SCENE.timber, roughness: 0.9 });
  const cloth = new THREE.MeshStandardMaterial({ color: CLOTH[Math.floor(rng() * CLOTH.length)], roughness: 0.9 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x33383f, roughness: 0.85 });
  const paper = new THREE.MeshStandardMaterial({ color: 0xe6e0d2, roughness: 0.95 });
  const made = [];

  if (npc.occupation === 'school') {
    // Satchel across the back, on a strap over one shoulder.
    const bag = new THREE.Mesh(slab(H * 0.17, H * 0.15, H * 0.055), dark);
    bag.position.set(0, H * (L.chest - L.hip) - H * 0.10, -H * 0.075);
    bag.castShadow = true;
    joints.spine.add(bag); made.push(bag);
    // A strap runs diagonally from one shoulder to the opposite hip and wraps
    // the body, so it is two slabs riding the torso's own front and back rather
    // than a half-torus. The torus version was a 15 cm ring that read as a bar
    // painted straight across the chest.
    for (const [z, len] of [[1, 0.30], [-1, 0.30]]) {
      const strap = new THREE.Mesh(slab(H * 0.035, H * len, H * 0.012), dark);
      strap.position.set(0, H * (L.waist - L.hip) * 0.55, z * H * 0.062);
      strap.rotation.set(0, 0, z * 0.40);
      strap.castShadow = true;
      joints.spine.add(strap); made.push(strap);
    }
  } else if (npc.occupation === 'university') {
    const bag = new THREE.Mesh(slab(H * 0.15, H * 0.12, H * 0.05), cloth);
    bag.position.set(H * 0.10, H * (L.waist - L.hip) - H * 0.06, -H * 0.02);
    bag.rotation.z = 0.12;
    bag.castShadow = true;
    joints.spine.add(bag); made.push(bag);
    const book = new THREE.Mesh(slab(H * 0.10, H * 0.022, H * 0.14), paper);
    book.rotation.set(-0.16, 0.12, 0);
    joints.carry.add(book); made.push(book);
    made.carry = true;
  } else if (npc.occupation === 'work' && npc.zone === 'market') {
    // A shallow basin, carried in front the way a seller actually holds one.
    const basin = new THREE.Mesh(cone(H * 0.105, H * 0.135, H * 0.055, 14, false), cloth);
    basin.material.side = THREE.DoubleSide;
    basin.castShadow = true;
    joints.carry.add(basin); made.push(basin);
    const heap = new THREE.Mesh(ellipsoid(H * 0.085, H * 0.030, H * 0.085, 12, 8), new THREE.MeshStandardMaterial({ color: 0xb8442e, roughness: 0.9 }));
    heap.position.y = H * 0.050;
    basin.add(heap); made.push(heap);
    made.carry = true;
  } else if (npc.occupation === 'work') {
    const board = new THREE.Mesh(slab(H * 0.095, H * 0.125, H * 0.012), paper);
    board.rotation.set(-0.55, 0.10, 0);
    joints.carry.add(board); made.push(board);
    made.carry = true;
  }

  if (npc.ageBand === 'elder' && npc.gender === 'm') {
    // A walking stick, LENGTHENED TO THE GROUND rather than given a typed
    // length. The wrist's own world height is measured and the tilt is divided
    // out, so the tip lands on y = 0 whatever the figure's height or arm length.
    // Typed, it went 6 cm through the floor - and a stick that does not reach
    // the ground is worse than no stick, because it reads as a prop the
    // character is holding up for no reason.
    const tilt = 0.16;
    const wristY = new THREE.Vector3();
    joints.wristR.getWorldPosition(wristY);
    const span = Math.max(H * 0.30, wristY.y / Math.cos(tilt));
    const stick = new THREE.Mesh(limbCapsule(H * 0.010, span, 8, -1), wood);
    stick.rotation.z = -tilt;
    stick.castShadow = true;
    joints.wristR.add(stick); made.push(stick);
    const grip = new THREE.Mesh(ellipsoid(H * 0.017, H * 0.015, H * 0.017, 8, 6), wood);
    joints.wristR.add(grip); made.push(grip);
  } else if (npc.ageBand === 'elder' && npc.gender === 'f') {
    // A cloth over the shoulder. Reads elder from any angle and costs one mesh.
    const shawl = new THREE.Mesh(slab(H * 0.13, H * 0.26, H * 0.012), cloth);
    shawl.position.set(-H * 0.085, H * (L.chest - L.hip) - H * 0.13, -H * 0.045);
    shawl.rotation.set(0.10, 0, 0.16);
    shawl.castShadow = true;
    joints.spine.add(shawl); made.push(shawl);
  }

  return made;
}

// Everything the animation loop needs to move one figure.
export class Actor {
  constructor({ id, name, profile, spec, rig, home, face }) {
    this.id = id;
    this.name = name;
    this.profile = profile;
    this.spec = spec;
    this.root = rig.root;
    this.joints = rig.joints;
    this.height = rig.height;
    this.home = home;
    this.mode = 'idle';
    this.t = Math.random() * 10;      // desynchronises idles across the roster
    this.phase = 0;
    this.speed = 0;
    this.facing = face || 0;
    this.targetFacing = this.facing;
    this.lookAt = null;
    this.lookWeight = 0;
    this.gesture = 0;
    this.hipBase = this.joints.hips.position.y;
    this.restStoop = rig.root.userData.restStoop || 0;
    if (home) this.root.position.set(home.x, 0, home.z);
    this.root.rotation.y = this.facing;
  }

  setMode(m) { this.mode = m; }

  // dt in seconds. `speed` is metres per second along the ground; the walk cycle
  // is driven by distance travelled, not by wall clock, so a figure never slides.
  update(dt, speed = 0) {
    this.t += dt;
    this.speed = speed;
    const J = this.joints;
    const walking = speed > 0.05;

    // Facing eases rather than snaps. Weighty, per the house motion rule.
    let d = this.targetFacing - this.facing;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    this.facing += d * Math.min(1, dt * 7);
    this.root.rotation.y = this.facing;

    const breath = Math.sin(this.t * 1.25);
    const sway = Math.sin(this.t * 0.55);

    if (walking) {
      // Stride length scales with leg length, so a child takes more steps per
      // metre than an adult without any per-character tuning.
      const stride = this.height * 0.78;
      this.phase += (speed / stride) * Math.PI * 2 * dt;
      const p = this.phase;
      const amp = Math.min(1, speed / 4.4);

      // POSITIVE rotation.x swings a limb backward (see humanoid.js), so a
      // forward swing is negative.
      J.thighL.rotation.x = -Math.sin(p) * 0.62 * amp;
      J.thighR.rotation.x = -Math.sin(p + Math.PI) * 0.62 * amp;
      J.kneeL.rotation.x = Math.max(0, Math.sin(p - 0.7)) * 0.95 * amp;
      J.kneeR.rotation.x = Math.max(0, Math.sin(p + Math.PI - 0.7)) * 0.95 * amp;
      J.ankleL.rotation.x = -Math.sin(p + 0.4) * 0.22 * amp;
      J.ankleR.rotation.x = -Math.sin(p + Math.PI + 0.4) * 0.22 * amp;

      // Arms counter-swing the legs. This is the single strongest "that is a
      // person walking" cue and it is one sign flip away from looking wrong.
      J.shoulderL.rotation.x = -Math.sin(p + Math.PI) * 0.48 * amp;
      J.shoulderR.rotation.x = -Math.sin(p) * 0.48 * amp;
      J.shoulderL.rotation.z = -0.05;
      J.shoulderR.rotation.z = 0.05;
      J.elbowL.rotation.x = -0.20 - Math.max(0, Math.sin(p + Math.PI)) * 0.42 * amp;
      J.elbowR.rotation.x = -0.20 - Math.max(0, Math.sin(p)) * 0.42 * amp;

      // The pelvis DROPS when the legs are apart and rises at mid-stance, not
      // the other way round. Inverted, it lifts the figure at exactly the phase
      // where a leg is furthest forward, so both feet leave the ground at once
      // and a frozen frame shows a character hovering.
      J.hips.position.y = this.hipBase - Math.abs(Math.sin(p)) * this.height * 0.015 * amp;
      J.hips.rotation.y = Math.sin(p) * 0.11 * amp;
      J.hips.rotation.z = Math.sin(p) * 0.045 * amp;
      J.spine.rotation.y = -Math.sin(p) * 0.16 * amp;
      J.spine.rotation.x = this.restStoop + 0.055 * amp + breath * 0.008;
      J.neck.rotation.x = -this.restStoop * 0.55 - 0.03 * amp;
    } else {
      // Idle. Slow, with mass, and it never stops moving entirely - a figure
      // frozen dead still reads as a prop.
      const ease = Math.min(1, dt * 5);
      const to = (j, prop, v) => { j[prop] += (v - j[prop]) * ease; };

      to(J.thighL.rotation, 'x', sway * 0.020);
      to(J.thighR.rotation, 'x', -sway * 0.020);
      to(J.kneeL.rotation, 'x', 0.035);
      to(J.kneeR.rotation, 'x', 0.035);
      to(J.ankleL.rotation, 'x', 0);
      to(J.ankleR.rotation, 'x', 0);

      const elderStick = this.profile.ageBand === 'elder' && this.profile.gender === 'm';
      // A carried object is held by the anchor, but the ARM has to agree with it
      // or the villager is levitating a basin. Left arm forward and folded.
      if (this.carrying) {
        to(J.shoulderL.rotation, 'x', -0.34);
        to(J.shoulderL.rotation, 'z', -0.10);
        to(J.elbowL.rotation, 'x', -1.28);
      } else {
        to(J.shoulderL.rotation, 'x', breath * 0.030 + this.gesture * 0.10);
        to(J.elbowL.rotation, 'x', -0.16 - this.gesture * 0.55);
        to(J.shoulderL.rotation, 'z', -0.045 - Math.abs(sway) * 0.015);
      }
      to(J.shoulderR.rotation, 'x', elderStick ? 0.16 : -breath * 0.030);
      // A small splay only. At 0.10 the arms stood clear of the ribs with
      // daylight either side, which reads as a doll rather than as a person
      // standing still.
      to(J.shoulderR.rotation, 'z', elderStick ? 0.03 : 0.045 + Math.abs(sway) * 0.015);
      to(J.elbowR.rotation, 'x', elderStick ? -0.42 : -0.16);

      to(J.hips.position, 'y', this.hipBase + breath * this.height * 0.0022);
      to(J.hips.rotation, 'y', sway * 0.035);
      to(J.hips.rotation, 'z', sway * 0.020);
      to(J.spine.rotation, 'y', -sway * 0.045);
      to(J.spine.rotation, 'x', this.restStoop + breath * 0.014);
      to(J.neck.rotation, 'x', -this.restStoop * 0.55);
      this.phase = 0;
    }

    // Talking adds a nod and a hand that moves. Layered on top of whichever base
    // pose is running, so an NPC can be talked to mid-idle without a transition.
    if (this.mode === 'talk') {
      this.gesture += (0.5 + 0.5 * Math.sin(this.t * 2.1) - this.gesture) * Math.min(1, dt * 3);
      J.head.rotation.x = Math.sin(this.t * 2.6) * 0.055;
    } else {
      this.gesture += (0 - this.gesture) * Math.min(1, dt * 3);
      J.head.rotation.x += (-this.restStoop * 0.35 - J.head.rotation.x) * Math.min(1, dt * 4);
    }

    // Head turn toward whoever is being looked at. Yaw only, clamped, so nobody
    // twists their neck past the shoulder.
    if (this.lookAt) {
      const dx = this.lookAt.x - this.root.position.x;
      const dz = this.lookAt.z - this.root.position.z;
      let a = Math.atan2(dx, dz) - this.facing;
      while (a > Math.PI) a -= Math.PI * 2;
      while (a < -Math.PI) a += Math.PI * 2;
      const clamped = Math.max(-0.85, Math.min(0.85, a));
      this.lookWeight += (1 - this.lookWeight) * Math.min(1, dt * 4);
      J.head.rotation.y += (clamped * this.lookWeight - J.head.rotation.y) * Math.min(1, dt * 5);
    } else {
      this.lookWeight += (0 - this.lookWeight) * Math.min(1, dt * 3);
      J.head.rotation.y += (Math.sin(this.t * 0.31) * 0.10 - J.head.rotation.y) * Math.min(1, dt * 2);
    }
  }

  faceTowards(x, z) {
    this.targetFacing = Math.atan2(x - this.root.position.x, z - this.root.position.z);
  }

  get position() { return this.root.position; }
}

export function buildVillager(npc, placement) {
  const rng = seeded('omumu:' + npc.id);
  const female = npc.gender === 'f';
  const base = BAND_HEIGHT[npc.ageBand] ?? BAND_HEIGHT.adult;
  const height = base * (female ? 0.945 : 1.0) * (0.975 + rng() * 0.05);

  const build = {
    width: (female ? 0.95 : 1.03) * (0.97 + rng() * 0.06),
    chest: female ? 0.97 : 1.06,
    waist: npc.ageBand === 'elder' ? 1.06 : (female ? 0.93 : 0.99),
    hip: female ? 1.15 : 0.97,
    // Shoulder-to-hip is one of the few ratios that reads as male or female at
    // village distance, so it is a separate factor from overall width rather
    // than being folded into it.
    shoulder: female ? 0.92 : 1.02,
  };

  const spec = {
    name: npc.name,
    height,
    build,
    skin: SKIN[Math.floor(rng() * SKIN.length)],
    // An elder stands with a forward lean through the spine. It is the single
    // clearest age cue at distance, ahead of grey hair.
    stoop: npc.ageBand === 'elder' ? 0.13 + rng() * 0.05 : (npc.ageBand === 'student' ? -0.02 : 0.01),
    garment: garmentFor(npc, rng),
    ...hairFor(npc, rng),
  };

  const rig = buildHumanoid(spec);
  rig.root.name = 'npc:' + npc.id;
  const made = accessoryFor(npc, rig.joints, height, rng);

  const actor = new Actor({
    id: npc.id, name: npc.name, profile: npc, spec, rig,
    home: placement, face: placement ? placement.face : 0,
  });
  actor.zone = npc.zone;
  actor.carrying = !!made.carry;
  return actor;
}

export function buildPlayer(profile) {
  const rng = seeded('omumu:player');
  const spec = {
    name: 'player',
    height: 1.74,
    build: { width: 0.98, chest: 0.99, waist: 0.93, hip: 1.12 },
    skin: SKIN[0],
    stoop: 0.005,
    // The player is deliberately the plainest figure in the village. Nothing on
    // them encodes a profile, because CONCEPT.md fixes the v1 player as
    // unmarried with no children and defers a real profile system to v2 - a
    // costume that implied otherwise would be a claim the game cannot back.
    garment: { kind: 'shirt', colour: 0xe8e2d4, accent: 0x8c5a33, lower: 'trousers', sleeve: 'short' },
    hairStyle: 'braids',
    hairColour: HAIR.dark,
  };
  const rig = buildHumanoid(spec);
  rig.root.name = 'player';
  const actor = new Actor({ id: 'player', name: 'You', profile, spec, rig, home: null, face: 0 });
  return actor;
}
