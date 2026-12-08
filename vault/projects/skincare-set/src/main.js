// Scene, staging, framing, interaction, and the shot presets the capture
// harness drives.
//
// TWO STAGED STATES, WHICH IS THE WHOLE POINT OF THE BRIEF:
//   TABLE   the five products standing individually on a clean neutral surface
//   PACKED  the same five inside the bag, which is itself valid both zipped shut
//           and unzipped open
// Everything is built once and RESTAGED, never rebuilt, so the two states cannot
// drift apart and a product cannot be a different size in the bag than it is on
// the table. Scale consistency is the thing the brief asks for by name and this
// is the mechanism that guarantees it.

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import * as PARAMS from './params.js';
import { mm, QUALITY, PACKING, TABLE, BAG, PRODUCTS } from './params.js';
import { buildEnvironment } from './env.js';
import { buildMaterials } from './materials.js';
import { buildStage, buildContactShadow } from './stage.js';
import { BUILDERS } from './products.js';
import { buildBag } from './bag.js';
import { buildCartons } from './carton.js';
import { buildCarry } from './carry.js';
import { allClearances } from './assert.js';
import { countTriangles } from './shapes.js';

const qs = new URLSearchParams(location.search);
const SHOOT = qs.has('shoot');
const GATE = qs.has('gate');
const LOW = qs.get('q') === 'low';
const q = LOW ? QUALITY.LOW : QUALITY.HIGH;
const KEYS = ['cleanser', 'toner', 'serum', 'moisturizer', 'spf'];

const log = [];
const say = (s) => { log.push(s); console.log(s); };

// ---------------------------------------------------------------------------
// renderer
// ---------------------------------------------------------------------------
const canvas = document.getElementById('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, SHOOT ? 1 : 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.06;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(23, 1, 1, 900);

// A long lens is why product photography reads expensive, so the fit below
// DOLLIES rather than widening the field of view. 23 degrees is roughly a 100 mm
// full-frame equivalent.
const BASE_FOV = 23;

// ---------------------------------------------------------------------------
// build
// ---------------------------------------------------------------------------
const env = buildEnvironment(renderer);
scene.environment = env;
const M = buildMaterials(env, q);
const stage = buildStage(M, q);
scene.add(stage.group);

const products = {};
const world = new THREE.Group();
scene.add(world);

// pickId tags the DRAGGABLE ROOT of each thing on the table. The pick used to
// identify a hit by taking the last name off its ancestor chain, which works
// only as long as the hierarchy is exactly two deep and every root is a direct
// child of `world`. That is a property of today's scene graph, not a fact about
// the object, so the identity is now carried explicitly by the object itself.
for (const k of KEYS) {
  const built = BUILDERS[k](M, q);
  products[k] = built;
  built.group.userData.pickId = k;
  world.add(built.group);
}
const bag = buildBag(M, q);
bag.group.userData.pickId = 'bag';
world.add(bag.group);

// The retail cartons. Table staging only - a carton is bigger than its contents
// and opaque, so boxing the set would both fit the case worse and hide the
// products in the open-case frame. See src/carton.js.
const cartons = buildCartons(M, q);
world.add(cartons.group);
// VISIBLE BY DEFAULT. They were built, then switched off, then only switched
// back on by shot presets carrying `cartons: true` - so `npm run dev`, which
// applies no preset, never showed them and they read as "not built at all".
// They are a stated requirement, so the default is ON and individual shots opt
// OUT instead.
cartons.group.visible = true;
for (const [k, c] of Object.entries(cartons.cartons)) c.group.userData.pickId = `carton.${k}`;

// Drag and carry. Built after the products and the bag because it MEASURES them:
// each product's box in each pose comes off the built geometry, so every
// placement decision downstream is arithmetic on real numbers.
const carry = buildCarry({ world, products, bag, KEYS });

// The contact term, one set per product plus the bag. Rebuilt whenever the
// staging changes, because a painted contact shadow that stays where the object
// used to be is worse than none at all.
let contact = null;

// ---------------------------------------------------------------------------
// staging
// ---------------------------------------------------------------------------
// Interior frame of the bag: x from the left wall, y up from the interior floor,
// z from the back wall. PACKING is written in that frame, so the conversion
// lives here and nowhere else.
//
// It returns WORLD UNITS, not millimetres. PACKING is written in mm like every
// other dimension in the project, and the scene works in cm, so the conversion
// belongs here - once, at the boundary. Returning mm and letting the caller mix
// them with an already-converted `mm(height/2)` put the five products up to
// 1016 mm away from a 285 mm bag, and the only symptom was a camera fit that
// framed a 1508 mm bounding box and rendered a flat brown field.
const interiorToWorld = (x, y, z) => new THREE.Vector3(
  mm(-BAG.inner.L / 2 + x),
  mm(BAG.wall + y),
  mm(-BAG.inner.D / 2 + z)
);

let stagingMode = 'table';

function stageTable() {
  stagingMode = 'table';
  carry.cancel();
  carry.setAll(false);
  // Row order is the routine order, which is the only ordering a viewer will
  // read as deliberate: cleanse, tone, treat, moisturise, protect.
  const widths = TABLE.order.map((k) => products[k].api.footprint.r * 2);
  const total = widths.reduce((a, b) => a + b, 0) + TABLE.gap * (widths.length - 1);
  let x = -total / 2;
  const feet = [];
  TABLE.order.forEach((k, i) => {
    const p = products[k];
    const w = widths[i];
    p.group.position.set(mm(x + w / 2), 0, 0);
    p.group.rotation.set(0, 0, 0);
    p.group.visible = true;
    feet.push({
      x: x + w / 2, z: 0,
      r: p.api.footprint.r * 1.06,
      rz: (p.api.footprint.rz || p.api.footprint.r) * 1.06,
    });
    x += w + TABLE.gap;
  });
  // The carton row sits behind the products, each box directly behind the
  // product it holds, so the pair reads as boxed-and-unboxed rather than as two
  // unrelated rows.
  TABLE.order.forEach((k) => {
    const c = cartons.cartons[k];
    if (!c) return;
    c.group.position.set(products[k].group.position.x, 0, mm(TABLE.cartonBack));
    c.group.rotation.set(0, THREE.MathUtils.degToRad(k === 'serum' ? 7 : -5), 0);
  });

  for (const k of KEYS) if (products[k].api.setPacked) products[k].api.setPacked(false);

  bag.group.position.set(0, 0, mm(TABLE.bagBack));
  bag.group.rotation.set(0, THREE.MathUtils.degToRad(-16), 0);
  feet.push({ x: 0, z: TABLE.bagBack, L: bag.api.outer.L, D: bag.api.outer.D, rot: bag.group.rotation.y });
  rebuildContact(feet);
}

function stagePacked() {
  stagingMode = 'packed';
  carry.cancel();
  carry.setAll(true);
  for (const k of KEYS) if (products[k].api.setPacked) products[k].api.setPacked(true);
  bag.group.position.set(0, 0, 0);
  bag.group.rotation.set(0, 0, 0);
  for (const k of KEYS) {
    const P = PACKING[k];
    const p = products[k];
    p.group.visible = true;
    if (P.pose === 'lying') {
      // Rz(-90) then Rx(-90). Height runs along world +x, width along +z, and
      // the product's FRONT FACE ends up pointing UP.
      //
      // Rx(+90) is the other way round and lays each bottle face-DOWN, which is
      // wrong twice: the cleanser's pump beak projects from its front face, so
      // it drove 9 mm through the bag's floor, and the packed-open shot - one of
      // the two hero frames the brief asks for - showed five blank backs.
      // Someone packing a bag lays the labels up.
      p.group.rotation.set(-Math.PI / 2, THREE.MathUtils.degToRad(P.yaw || 0), -Math.PI / 2);
      const c = interiorToWorld(P.x, P.y, P.z);
      // The product's origin is its base centre and after the rotation it spans
      // +x from there, so back it off by half its height to land the CENTRE on
      // the packing coordinate.
      p.group.position.set(c.x - mm(p.api.height / 2), c.y, c.z);
    } else {
      p.group.rotation.set(0, THREE.MathUtils.degToRad(P.yaw || 0), 0);
      const c = interiorToWorld(P.x, P.y, P.z);
      p.group.position.set(c.x, c.y, c.z);
    }
  }
  rebuildContact([{ x: 0, z: 0, L: bag.api.outer.L, D: bag.api.outer.D }]);
}

function rebuildContact(feet) {
  if (contact) { scene.remove(contact); contact.traverse((o) => { if (o.isMesh) o.geometry.dispose(); }); }
  contact = buildContactShadow(M, feet);
  scene.add(contact);
}

// After a carry, the staging is whatever the case ACTUALLY holds - which is
// usually neither of the two named states, because the whole point of the
// feature is that a person can pack it one bottle at a time. The staging label
// is derived from the contents rather than left on whichever preset was last
// applied, and the contact term is rebuilt from where things really are.
function syncStaging() {
  const n = carry.carried.size;
  stagingMode = n === 0 ? 'table' : n === KEYS.length ? 'packed' : 'mixed';
  rebuildContact(carry.feet());
}

const hintEl = () => document.getElementById('hint');
const HINT_IDLE = 'Drag to orbit &nbsp;·&nbsp; scroll to zoom &nbsp;·&nbsp; click a product to work it &nbsp;·&nbsp; drag it to move it &nbsp;·&nbsp; C for clean view';

// The one piece of interaction feedback that has to exist: a refused drop looks
// exactly like a drop that just landed somewhere odd, so it has to say so.
function setHint(carrying, result) {
  const el = hintEl();
  if (!el) return;
  if (carrying) { el.innerHTML = 'Drop it over the open case to pack it, or on the table to take it out'; return; }
  if (result && result.refused) { el.innerHTML = 'No room left in the case for that one'; return; }
  if (result && result.into) { el.innerHTML = `Packed the ${result.id}`; setTimeout(() => { if (hintEl()) hintEl().innerHTML = HINT_IDLE; }, 2200); return; }
  el.innerHTML = HINT_IDLE;
}

// ---------------------------------------------------------------------------
// mechanism state
// ---------------------------------------------------------------------------
const state = {
  pump: 0, spray: 0, lift: 0, squeeze: 0, lid: 0, cap: 0, tubeSqueeze: 0, bagOpen: 0,
};
const tween = {};

function setTarget(name, v, dur = 0.9) {
  tween[name] = { from: state[name], to: THREE.MathUtils.clamp(v, 0, 1), t: 0, dur };
}

function applyState() {
  products.cleanser.api.setPump(state.pump);
  products.toner.api.setSpray(state.spray);
  products.serum.api.setLift(state.lift);
  products.serum.api.setSqueeze(state.squeeze);
  products.moisturizer.api.setLid(state.lid);
  products.spf.api.setCap(state.cap);
  products.spf.api.setSqueeze(state.tubeSqueeze);
  bag.api.setOpen(state.bagOpen);
}

// GATE ALL MECHANISMS AGAINST THE STAGING. A dropper lifted 34 mm inside a
// zipped bag is geometry passing through leather. The guard lives at the state
// change, not at each input, because there are four ways to reach every one of
// these (click, key, panel, shot preset) and only one of them would have been
// remembered.
//
// The guard used to ask "is the staging packed?", which stopped being the right
// question once products can be carried in and out one at a time: with four in
// the case and one on the table, the staging is neither. It now asks the only
// question that was ever meant: IS THIS PARTICULAR PRODUCT IN THE BAG.
const MECH_OWNER = {
  pump: 'cleanser', spray: 'toner', lift: 'serum', squeeze: 'serum',
  lid: 'moisturizer', cap: 'spf', tubeSqueeze: 'spf',
};

function requestMech(name, v, dur) {
  const owner = MECH_OWNER[name];
  if (v > 0 && owner && carry.isCarried(owner)) {
    // Inside the bag, only the bag opens. Everything else stays shut.
    return false;
  }
  setTarget(name, v, dur);
  return true;
}

// ---------------------------------------------------------------------------
// framing
// ---------------------------------------------------------------------------
// A preset authored for one aspect silently crops in every other. Fixed by
// projecting the subject's bounding-box corners onto the camera basis and
// DOLLYING BACK, never by widening the FOV, which would throw away the long lens
// (studio lesson, 2026-08-03).
function fitTo(objs, opts = {}) {
  const { pad = 1.10, aspect = camera.aspect, skip = false } = opts;
  if (skip) return;
  const box = new THREE.Box3();
  for (const o of objs) box.expandByObject(o);
  if (box.isEmpty()) return;

  const centre = box.getCenter(new THREE.Vector3());
  const fwd = new THREE.Vector3().subVectors(centre, camera.position).normalize();
  const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize();
  const up = new THREE.Vector3().crossVectors(right, fwd).normalize();

  const vFov = THREE.MathUtils.degToRad(camera.fov);
  const tanV = Math.tan(vFov / 2), tanH = tanV * aspect;

  let need = 0;
  const c = new THREE.Vector3();
  for (let i = 0; i < 8; i++) {
    c.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z);
    c.sub(centre);
    const dx = Math.abs(c.dot(right)), dy = Math.abs(c.dot(up)), dz = c.dot(fwd);
    need = Math.max(need, dx / tanH + dz, dy / tanV + dz);
  }
  const dist = need * pad;
  // Refuse to write a camera we cannot compute. `need` goes non-finite if the
  // aspect is (a zero-height viewport), and a single NaN here is permanent:
  // the orbit is the camera's only state and the frame loop rebuilds the
  // position from it every frame. Better a wrong framing than a dead scene.
  if (!Number.isFinite(dist) || dist <= 1e-6) return;
  camera.position.copy(centre).addScaledVector(fwd, -dist);
  camera.lookAt(centre);
  orbit.target.copy(centre);
  orbit.radius = dist;
  const off = new THREE.Vector3().subVectors(camera.position, centre);
  orbit.theta = Math.atan2(off.x, off.z);
  orbit.phi = Math.acos(THREE.MathUtils.clamp(off.y / dist, -1, 1));
}

// ---------------------------------------------------------------------------
// shots
// ---------------------------------------------------------------------------
// Two hero shots per product minimum - in-bag and on-table - plus the bag itself
// closed and open, which is what the brief asks for by name.
const az = (deg) => THREE.MathUtils.degToRad(deg);

const SHOTS = {};
for (const k of KEYS) {
  // On the table, alone. The rest of the row is hidden so the hero is actually
  // a hero rather than one of five.
  SHOTS[`${k}_table`] = {
    stage: 'table', solo: k, cartons: false,
    theta: az(28), phi: az(74), pad: 1.16,
    mech: { cleanser: { pump: 0 }, toner: {}, serum: {}, moisturizer: {}, spf: {} }[k] || {},
  };
  // Working: each product showing its mechanism doing the thing it exists to do.
  SHOTS[`${k}_action`] = {
    stage: 'table', solo: k, cartons: false,
    theta: az(22), phi: az(78), pad: 1.22,
    mech: {
      cleanser: { pump: 1 }, toner: { spray: 1 }, serum: { lift: 1, squeeze: 0.15 },
      moisturizer: { lid: 1 }, spf: { cap: 1, tubeSqueeze: 0.7 },
    }[k],
  };
  // In the bag, open, framed on this product.
  SHOTS[`${k}_bag`] = {
    stage: 'packed', focus: k,
    theta: az(16), phi: az(30), pad: 1.30,
    mech: { bagOpen: 1 },
  };
}
SHOTS.family = { stage: 'table', cartons: false, theta: az(12), phi: az(80), pad: 1.10, mech: {} };
// The retail half of the study: every product in front of its own carton.
SHOTS.retail = { stage: 'table', cartons: true, theta: az(14), phi: az(78), pad: 1.08, mech: {} };
SHOTS.retail_hero = { stage: 'table', cartons: true, theta: az(26), phi: az(72), pad: 1.06, mech: {} };
SHOTS.family_hero = { stage: 'table', cartons: false, theta: az(26), phi: az(72), pad: 1.08, mech: {} };
SHOTS.bag_closed = { stage: 'packed', theta: az(34), phi: az(72), pad: 1.16, mech: { bagOpen: 0 } };
SHOTS.bag_open = { stage: 'packed', theta: az(26), phi: az(44), pad: 1.14, mech: { bagOpen: 1 } };
SHOTS.bag_packed = { stage: 'packed', theta: az(14), phi: az(25), pad: 1.06, mech: { bagOpen: 1 } };
// Near plan view: the frame that proves all five are in there and that they fit.
SHOTS.bag_plan = { stage: 'packed', theta: az(0), phi: az(9), pad: 1.04, mech: { bagOpen: 1 } };
// Half packed: three in the case, two still out. This is the state the two named
// stagings cannot express, and the whole point of the carry - so it gets a frame
// rather than living only in an assertion.
SHOTS.packing = {
  stage: 'table', cartons: false, theta: az(20), phi: az(40), pad: 1.12,
  mech: { bagOpen: 1 }, packIn: ['cleanser', 'toner', 'spf'],
};
SHOTS.packing_plan = {
  stage: 'table', cartons: false, theta: az(4), phi: az(14), pad: 1.06,
  mech: { bagOpen: 1 }, packIn: ['cleanser', 'toner', 'spf'],
};
SHOTS.zipmacro = { stage: 'packed', theta: az(38), phi: az(66), pad: 0.34, mech: { bagOpen: 0.34 }, focusOn: 'slider' };

// Flat elevations. The silhouette is the first tell, so these exist ONLY to
// check the outline against the measured proportions.
for (const k of KEYS) {
  SHOTS[`${k}_front`] = { stage: 'table', solo: k, cartons: false, theta: az(0), phi: az(90), pad: 1.06, mech: {} };
  // The gate elevation defaults to the front elevation, but the jar needs its
  // own: its spatula is a SEPARATE object resting on the table in front of it,
  // so a "moisturizer" silhouette is two blobs and the mask normalises to a box
  // drawn round both. The gate measures the jar.
  SHOTS[`${k}_gate`] = { ...SHOTS[`${k}_front`] };
  SHOTS[`${k}_side`] = { stage: 'table', solo: k, cartons: false, theta: az(90), phi: az(90), pad: 1.06, mech: {} };
}
SHOTS.moisturizer_gate.hideNamed = ['moisturizer.spatula'];
// One boxed-and-unboxed pair per product, which is the frame a launch actually
// uses.
for (const k of KEYS) {
  SHOTS[`${k}_boxed`] = { stage: 'table', cartons: true, solo: k, theta: az(22), phi: az(76), pad: 1.18, mech: {} };
}
// The bag's own gate elevation. Products HIDDEN, not merely inside: in gate mode
// every mesh renders flat white, and a bottle poking a millimetre past the shell
// would weld itself to the bag's silhouette and quietly change the shape being
// measured. The connectivity guard only catches a SEPARATE blob, not a merged one.
SHOTS.bag_gate = {
  stage: 'packed', hideProducts: true, cartons: false,
  theta: az(0), phi: az(90), pad: 1.06, mech: { bagOpen: 0 },
};
SHOTS.bag_front = { stage: 'packed', theta: az(0), phi: az(90), pad: 1.06, mech: { bagOpen: 0 } };
SHOTS.bag_side = { stage: 'packed', theta: az(90), phi: az(90), pad: 1.06, mech: { bagOpen: 0 } };

let soloKey = null;

function applyShot(name) {
  const s = SHOTS[name];
  if (!s) return false;
  if (s.stage === 'table') stageTable(); else stagePacked();

  // A shot may pack some of the set into the case, which is the half-and-half
  // state neither staging can express. It goes through the SAME placement the
  // pointer uses, so what the frame shows is what a person would actually get.
  if (s.packIn) {
    for (const k of s.packIn) {
      const P = PACKING[k];
      carry.placeInBag(k, bag.group.localToWorld(interiorToWorld(P.x, P.y, P.z)));
    }
    syncStaging();
  }

  soloKey = s.solo || null;
  for (const k of KEYS) products[k].group.visible = !soloKey || k === soloKey;
  if (s.hideProducts) for (const k of KEYS) products[k].group.visible = false;
  // Named parts a shot switches off. The jar's gate elevation needs this: the
  // spatula rests on the table 52 mm in front of the jar, so a gate frame of the
  // "moisturizer" is two separate white blobs, and the mask normalises to the
  // bounding box round BOTH. The connectivity guard caught it, which is the only
  // reason it is not silently in the score.
  world.traverse((o) => { if (o.userData.hiddenByShot) { o.visible = true; o.userData.hiddenByShot = false; } });
  if (s.hideNamed) {
    world.traverse((o) => {
      if (!o.name || !s.hideNamed.includes(o.name) || !o.visible) return;
      o.visible = false;
      o.userData.hiddenByShot = true;
    });
  }
  // NOTE: do NOT reset product rotations here. stageTable() and stagePacked()
  // both set them explicitly, and this used to clear them AFTER the staging had
  // run - which stood the three lying products upright and lifted them clean out
  // of the closed bag. It was a leftover from the `lay` pose that no longer
  // exists. tools/check.js never saw it because it calls stagePacked() directly
  // rather than going through applyShot, so the assertions were testing the
  // staging function and not the path the shots actually take.
  // Cartons show unless the shot opts out. A soloed product, a packed-bag frame
  // and the flat gate elevations all want the product alone.
  const wantCartons = s.cartons !== false && s.stage !== 'packed' && !s.gateOnly;
  bag.group.visible = !soloKey && !s.cartons;
  cartons.group.visible = wantCartons;
  for (const k of KEYS) {
    const c = cartons.cartons[k];
    if (c) c.group.visible = wantCartons && (!soloKey || k === soloKey);
  }
  if (contact) contact.visible = !soloKey;
  // A soloed product still needs its own contact term or it floats.
  if (soloKey) {
    const p = products[soloKey];
    rebuildContact([{
      x: p.group.position.x / 0.1, z: p.group.position.z / 0.1,
      r: p.api.footprint.r * 1.06, rz: (p.api.footprint.rz || p.api.footprint.r) * 1.06,
    }]);
    contact.visible = true;
  }

  for (const key of Object.keys(state)) state[key] = 0;
  Object.assign(state, s.mech || {});
  for (const key of Object.keys(tween)) delete tween[key];
  applyState();

  orbit.theta = s.theta; orbit.phi = s.phi;
  updateCameraFromOrbit();

  const targets = [];
  if (s.focusOn === 'slider') targets.push(bag.api.slider);
  else if (s.focus) targets.push(products[s.focus].group);
  else if (soloKey) targets.push(products[soloKey].group);
  else {
    for (const k of KEYS) if (products[k].group.visible) targets.push(products[k].group);
    if (bag.group.visible) targets.push(bag.group);
  }
  if (cartons.group.visible) {
    for (const k of KEYS) {
      const c = cartons.cartons[k];
      if (c && c.group.visible && (!soloKey || k === soloKey)) targets.push(c.group);
    }
  }
  fitTo(targets, { pad: s.pad });
  return true;
}

// ---------------------------------------------------------------------------
// orbit
// ---------------------------------------------------------------------------
const orbit = { theta: az(26), phi: az(72), radius: 90, target: new THREE.Vector3(0, mm(80), 0) };

function updateCameraFromOrbit() {
  // Last line of defence. The orbit IS the camera's state, so one non-finite
  // value in it kills the scene permanently; reset to a sane default rather
  // than propagating it into every subsequent frame.
  if (!Number.isFinite(orbit.radius) || !Number.isFinite(orbit.theta) || !Number.isFinite(orbit.phi)) {
    orbit.radius = 90; orbit.theta = az(26); orbit.phi = az(72);
    if (!orbit.target.toArray().every(Number.isFinite)) orbit.target.set(0, mm(80), 0);
  }
  const p = THREE.MathUtils.clamp(orbit.phi, 0.08, Math.PI - 0.08);
  camera.position.set(
    orbit.target.x + orbit.radius * Math.sin(p) * Math.sin(orbit.theta),
    orbit.target.y + orbit.radius * Math.cos(p),
    orbit.target.z + orbit.radius * Math.sin(p) * Math.cos(orbit.theta)
  );
  camera.lookAt(orbit.target);
}

// A press on an object is AMBIGUOUS until it moves: the same gesture starts
// both "work this mechanism" and "pick this up". So a press only records intent;
// the sixth pixel of movement decides which it was. Committing on pointerdown
// instead makes every click nudge the thing it was meant to actuate.
const DRAG_SLOP = 6;

// The plane a carried thing slides on. Horizontal, at the height the object was
// grabbed at, so the object tracks the cursor without diving toward the camera.
const carryPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const planeHit = new THREE.Vector3();

function pointerRay(e) {
  const r = canvas.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2(
    ((e.clientX - r.left) / r.width) * 2 - 1,
    -((e.clientY - r.top) / r.height) * 2 + 1
  ), camera);
  return ray;
}

// Where the cursor lands on the carry plane. Returns null when the ray is
// parallel to it or points at the sky, which is what happens at a grazing camera
// angle - and without the null the object teleports to the horizon.
function planePoint(e) {
  const r = pointerRay(e);
  if (!r.ray.intersectPlane(carryPlane, planeHit)) return null;
  if (!planeHit.toArray().every(Number.isFinite)) return null;
  return planeHit;
}

let drag = null;

canvas.addEventListener('pointerdown', (e) => {
  const hit = pickAt(...ndcOf(e));
  drag = {
    x: e.clientX, y: e.clientY, moved: 0,
    id: hit && DRAGGABLE.has(hit.pickId) ? hit.pickId : null,
    // The point on the SURFACE that was actually grabbed. This is what the
    // carry plane is pinned to, and it has to be: pinning the plane to the
    // object's base instead means the cursor and the object agree only for an
    // object of zero height, and everything else leaps by the parallax between
    // the two the moment the drag starts. A bottle grabbed near its cap jumped
    // 125 mm across the table.
    grabPoint: hit ? hit.point.clone() : null,
    carrying: false,
  };
  // Capture keeps a carry alive when the cursor leaves the canvas mid-drag.
  // It throws on a pointerId the element never saw, which is every synthetic
  // event, so a failure here must not take the gesture down with it.
  try { canvas.setPointerCapture(e.pointerId); } catch { /* not a real pointer */ }
});

canvas.addEventListener('pointermove', (e) => {
  if (!drag) {
    // Hover affordance. Nothing about the scene says "this moves" otherwise.
    const hit = pickAt(...ndcOf(e));
    canvas.style.cursor = hit && DRAGGABLE.has(hit.pickId) ? 'grab' : 'default';
    return;
  }
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  drag.moved += Math.abs(dx) + Math.abs(dy);
  drag.x = e.clientX; drag.y = e.clientY;

  if (drag.id && !drag.carrying && drag.moved >= DRAG_SLOP && drag.grabPoint) {
    carryPlane.set(new THREE.Vector3(0, 1, 0), -drag.grabPoint.y);
    const at = planePoint(e);
    if (at && carry.begin(drag.id, at)) {
      drag.carrying = true;
      canvas.style.cursor = 'grabbing';
      setHint(drag.id);
    }
  }

  if (drag.carrying) {
    const at = planePoint(e);
    if (at) carry.move(at);
    return;
  }

  orbit.theta -= dx * 0.007;
  orbit.phi -= dy * 0.007;
  orbit.phi = THREE.MathUtils.clamp(orbit.phi, 0.12, Math.PI * 0.62);
  updateCameraFromOrbit();
});

canvas.addEventListener('pointerup', (e) => {
  if (drag && drag.carrying) {
    const r = carry.end(state.bagOpen);
    // The staging is whatever the case actually holds now, not whichever button
    // was last pressed.
    syncStaging();
    setHint(null, r);
  } else if (drag && drag.moved < DRAG_SLOP) {
    pick(e);
  }
  canvas.style.cursor = 'default';
  drag = null;
});
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  orbit.radius = THREE.MathUtils.clamp(orbit.radius * (1 + Math.sign(e.deltaY) * 0.09), 8, 420);
  updateCameraFromOrbit();
}, { passive: false });

// ---------------------------------------------------------------------------
// picking
// ---------------------------------------------------------------------------
const ray = new THREE.Raycaster();

// Everything a person can pick up. The cartons are deliberately NOT in here:
// they are retail display, they never enter the case, and making them draggable
// would put an empty box in the packing solver.
const DRAGGABLE = new Set([...KEYS, 'bag']);

const ndcOf = (e) => {
  const r = canvas.getBoundingClientRect();
  return [((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1];
};

function pickAt(ndcX, ndcY) {
  ray.setFromCamera(new THREE.Vector2(ndcX, ndcY), camera);
  const hits = ray.intersectObject(world, true);
  for (const h of hits) {
    // Visibility is INHERITED, and testing only the mesh's own flag is not the
    // same question. The cartons are hidden by switching off their group, whose
    // child meshes are each still visible:true, so a hidden carton row silently
    // swallowed 115 of the 380 sampled rays and blocked clicks on the products
    // standing in front of it.
    let o = h.object, chain = [], shown = true, pickId = null;
    while (o && o !== world) {
      if (!o.visible) { shown = false; break; }
      if (o.name) chain.push(o.name);
      // Nearest tagged ancestor wins, so identity survives any reparenting or
      // any extra group somebody nests in later.
      if (pickId === null && o.userData.pickId) pickId = o.userData.pickId;
      o = o.parent;
    }
    if (!shown) continue;
    return { name: h.object.name || '(unnamed)', pickId, chain, point: h.point, distance: h.distance };
  }
  return null;
}

function pick(e) {
  const hit = pickAt(...ndcOf(e));
  if (!hit) return;
  const top = hit.pickId;
  if (top === 'bag') { requestMech('bagOpen', state.bagOpen > 0.5 ? 0 : 1, 1.5); return; }
  if (top === 'cleanser') { requestMech('pump', 1, 0.22); setTimeout(() => setTarget('pump', 0, 0.45), 240); }
  else if (top === 'toner') { requestMech('spray', 1, 0.20); setTimeout(() => setTarget('spray', 0, 0.5), 320); }
  else if (top === 'serum') {
    if (carry.isCarried('serum')) return;
    if (state.lift > 0.5) { setTarget('squeeze', state.squeeze > 0.4 ? 0 : 0.85, 0.5); }
    else requestMech('lift', 1, 0.9);
  } else if (top === 'moisturizer') requestMech('lid', state.lid > 0.5 ? 0 : 1, 1.1);
  else if (top === 'spf') requestMech('cap', state.cap > 0.5 ? 0 : 1, 0.7);
}

// ---------------------------------------------------------------------------
// gate mode
// ---------------------------------------------------------------------------
// Flat white subject on flat black, unlit, no post. Nothing about the lighting
// or the materials may leak into a silhouette measurement or the gate stops
// measuring shape and starts measuring taste.
const saved = new Map();
function setGate(on) {
  if (on) {
    scene.background = new THREE.Color(0x000000);
    stage.group.visible = false;
    if (contact) contact.visible = false;
    world.traverse((o) => {
      if (!o.isMesh) return;
      if (!saved.has(o)) saved.set(o, o.material);
      o.material = M.gate;
    });
  } else {
    scene.background = null;
    stage.group.visible = true;
    if (contact) contact.visible = true;
    for (const [o, m] of saved) o.material = m;
    saved.clear();
  }
}

// ---------------------------------------------------------------------------
// post
// ---------------------------------------------------------------------------
// Post renders to its own targets and OutputPass tone-maps once. Nothing here is
// custom, so ACES applies to everything in the frame.
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
composer.addPass(new OutputPass());

// A ZERO-SIZE VIEWPORT MUST NOT POISON THE CAMERA. If the page lays out at
// height 0 - a hidden tab, a collapsed pane, an iframe that has not been given a
// size yet - then `w / h` is Infinity, the projection matrix goes non-finite,
// and the camera fit below writes NaN into the orbit. The frame loop then
// recomputes the camera from that NaN forever and the scene is dead even after
// the viewport comes back. Found by loading the real page rather than the
// headless capture, which always has a viewport.
function resize() {
  const w = Math.max(1, innerWidth), h = Math.max(1, innerHeight);
  renderer.setSize(w, h, false);
  composer.setSize(w, h);
  camera.aspect = w / h;
  camera.fov = BASE_FOV;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();

// ---------------------------------------------------------------------------
// loop
// ---------------------------------------------------------------------------
let last = performance.now();
let idle = 0;

function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;

  let moving = false;
  for (const k of Object.keys(tween)) {
    const t = tween[k];
    t.t += dt / t.dur;
    if (t.t >= 1) { state[k] = t.to; delete tween[k]; }
    else {
      // Weighty-premium: 0.9s over cubic-bezier(0.22,1,0.36,1). Nothing bounces.
      const e = 1 - Math.pow(1 - t.t, 3);
      state[k] = t.from + (t.to - t.from) * e;
    }
    moving = true;
  }
  if (moving) applyState();

  // The idle turntable is disabled under ?shoot so captures are deterministic.
  if (!SHOOT && !GATE) {
    idle += dt;
    orbit.theta += Math.sin(idle * 0.18) * 0.00035;
    updateCameraFromOrbit();
  }

  composer.render();
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------------------
// boot
// ---------------------------------------------------------------------------
stageTable();
applyState();

const shotName = qs.get('shot');
if (shotName) applyShot(shotName);
else { orbit.theta = az(26); orbit.phi = az(72); updateCameraFromOrbit(); fitTo([world], { pad: 1.10 }); }

if (GATE) setGate(true);

// --- measured facts, printed on every build ------------------------------
// Printing the numbers is what turns "probably fine" into "here is the value and
// here is why". Every one of these is derived, not typed.
{
  const t = countTriangles(scene);
  say(`[build] ${t.tris.toLocaleString()} triangles across ${t.meshes} meshes, quality=${LOW ? 'LOW' : 'HIGH'}`);
  // Measured with the bag's own rotation cleared. In the table pose it sits at
  // -16 degrees, and an axis-aligned box round a rotated case reports 310 x 207
  // for a 284 x 134 object - a build fact that is a lie with a timestamp.
  const keepRot = bag.group.rotation.y;
  bag.group.rotation.y = 0; bag.group.updateWorldMatrix(true, true);
  const bb = new THREE.Box3().setFromObject(bag.group);
  bag.group.rotation.y = keepRot; bag.group.updateWorldMatrix(true, true);
  say(`[bag] exterior ${((bb.max.x - bb.min.x) * 10).toFixed(1)} x ${((bb.max.y - bb.min.y) * 10).toFixed(1)}`
    + ` x ${((bb.max.z - bb.min.z) * 10).toFixed(1)} mm`
    + `  interior ${BAG.inner.L} x ${BAG.inner.H} x ${BAG.inner.D} mm`);
  say(`[zip] run ${bag.api.zipLength.toFixed(1)} mm, ${bag.api.teeth} teeth`);
  for (const k of KEYS) {
    const b = new THREE.Box3().setFromObject(products[k].group);
    say(`[${k}] ${((b.max.x - b.min.x) * 10).toFixed(1)} x ${((b.max.y - b.min.y) * 10).toFixed(1)}`
      + ` x ${((b.max.z - b.min.z) * 10).toFixed(1)} mm, base at y=${(b.min.y * 10).toFixed(2)} mm`);
  }
  say(`[serum] pipette tip clears the bottle mouth at ${(products.serum.api.clearAt * 100).toFixed(0)}% of the lift`);
}

requestAnimationFrame(frame);

// ---------------------------------------------------------------------------
// the harness surface
// ---------------------------------------------------------------------------
// VV.pick names what a ray hits, with the point in world space. Every shell here
// is generated from a field and sits at its group's origin, so a mesh's position
// tells you nothing and reading add() calls to locate a feature does not work.
window.VV = {
  THREE, scene, camera, renderer, products, bag, cartons, state, SHOTS, KEYS, log,
  params: PARAMS,
  // The guarded state change, exposed so the assertions can prove the guard
  // exists rather than trusting that it does.
  request: requestMech,
  // Every named descendant's world bounding box in mm. When a group measures
  // bigger than it should, this says WHICH part - reading add() calls to work
  // that out does not work when every shell sits at its own group's origin.
  parts(rootName, minSize = 0) {
    const root = rootName === 'bag' ? bag.group
      : (products[rootName] ? products[rootName].group : scene.getObjectByName(rootName));
    const out = [];
    root.traverse((o) => {
      if (!o.name || o === root) return;
      const b = new THREE.Box3().setFromObject(o);
      if (b.isEmpty()) return;
      const s = [(b.max.x - b.min.x) * 10, (b.max.y - b.min.y) * 10, (b.max.z - b.min.z) * 10];
      if (Math.max(...s) < minSize) return;
      out.push(`${o.name.padEnd(24)} size ${s.map((v) => v.toFixed(1).padStart(7)).join(' ')}`
        + `   z ${(b.min.z * 10).toFixed(1).padStart(8)} .. ${(b.max.z * 10).toFixed(1).padStart(7)}`
        + `   x ${(b.min.x * 10).toFixed(1).padStart(8)} .. ${(b.max.x * 10).toFixed(1).padStart(7)}`);
    });
    return out.join('\n');
  },
  q, quality: LOW ? 'LOW' : 'HIGH',
  shot: applyShot,
  gate: setGate,
  pick: pickAt,
  set(name, v) {
    state[name] = THREE.MathUtils.clamp(v, 0, 1);
    applyState();
    // Box3.setFromObject calls updateWorldMatrix(false, false), so it trusts
    // whatever matrixWorld a parent already had. Without this, every
    // measurement taken straight after a state change reads the PREVIOUS pose,
    // and an assertion that cannot fail is worse than no assertion.
    scene.updateMatrixWorld(true);
  },
  stageTable, stagePacked,
  get mode() { return stagingMode; },

  // --- drag and carry, exposed so the suite drives the REAL code path -------
  // A test that calls placeInBag() directly proves the solver works and proves
  // nothing about the gesture. carryTo() runs the same begin/move/end the
  // pointer handlers run, so a bug between them is reachable by an assertion.
  carry,
  carried: () => [...carry.carried],
  carryTo(id, xmm, zmm, ymm) {
    const obj = id === 'bag' ? bag.group : products[id].group;
    const from = obj.position.clone();
    if (!carry.begin(id, from)) return null;
    carry.move(new THREE.Vector3(mm(xmm), from.y, mm(zmm)));
    if (ymm !== undefined) obj.position.y = mm(ymm);
    const r = carry.end(state.bagOpen);
    syncStaging();
    scene.updateMatrixWorld(true);
    return r;
  },
  poseOf: (k) => carry.poseFor(k),

  // Every clearance the BUILD solved and asserted. Exposed so the suite can
  // check that the list is populated: an assertion framework nobody calls looks
  // exactly like one that passes.
  clearances: allClearances,

  // Re-aim the camera at whatever the current shot is showing, and refit. The
  // bag's reference plate is a three-quarter view whose camera angle nobody
  // recorded, so the gate SOLVES that angle by sweeping rather than assuming it.
  // Exposed here so the sweep drives the real framing code and not a second
  // copy of it living in the tool.
  gateOrbit(thetaDeg, phiDeg, pad = 1.06) {
    orbit.theta = az(thetaDeg);
    orbit.phi = az(phiDeg);
    updateCameraFromOrbit();
    const objs = [];
    for (const k of KEYS) if (products[k].group.visible) objs.push(products[k].group);
    if (bag.group.visible) objs.push(bag.group);
    fitTo(objs, { pad });
    scene.updateMatrixWorld(true);
    return { theta: thetaDeg, phi: phiDeg, subjects: objs.length };
  },
  solo(k) {
    soloKey = k;
    for (const key of KEYS) products[key].group.visible = !k || key === k;
    bag.group.visible = !k;
  },
  // World-space bounding box of a named thing, in mm, for the assertions.
  bounds(name) {
    const o = name === 'bag' ? bag.group : products[name].group;
    scene.updateMatrixWorld(true);
    const b = new THREE.Box3().setFromObject(o);
    return {
      min: [b.min.x * 10, b.min.y * 10, b.min.z * 10],
      max: [b.max.x * 10, b.max.y * 10, b.max.z * 10],
      size: [(b.max.x - b.min.x) * 10, (b.max.y - b.min.y) * 10, (b.max.z - b.min.z) * 10],
    };
  },
  // Extent in the object's OWN frame, so a yawed product does not measure bigger
  // than the same product square-on. The packed serum sits at -8 degrees and
  // reported 29.3 x 41.9 against its true 24.1 x 38.9 for exactly that reason.
  localSize(name) {
    const o = name === 'bag' ? bag.group : products[name].group;
    scene.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(o.matrixWorld).invert();
    const b = new THREE.Box3();
    const v = new THREE.Vector3();
    o.traverse((m) => {
      if (!m.isMesh || !m.geometry || !m.visible) return;
      const pos = m.geometry.attributes.position;
      if (!pos) return;
      const toLocal = new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld);
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(toLocal);
        b.expandByPoint(v);
      }
    });
    return [(b.max.x - b.min.x) * 10, (b.max.y - b.min.y) * 10, (b.max.z - b.min.z) * 10];
  },
  // Extent of ONE named mesh in its own frame. The scale-consistency assertion
  // needs a subject that is the PRODUCT rather than the product plus whatever
  // loose accessory is sitting beside it - the jar's spatula legitimately moves
  // between stagings, and comparing the whole group made a real design decision
  // look like a scale regression.
  localSizeOf(meshName) {
    const m = scene.getObjectByName(meshName);
    if (!m || !m.geometry) return null;
    scene.updateMatrixWorld(true);
    m.geometry.computeBoundingBox();
    const b = m.geometry.boundingBox;
    const sc = new THREE.Vector3();
    m.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), sc);
    return [
      (b.max.x - b.min.x) * sc.x * 10,
      (b.max.y - b.min.y) * sc.y * 10,
      (b.max.z - b.min.z) * sc.z * 10,
    ];
  },
  tris() { return countTriangles(scene); },
  ready: true,
};
