import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

import { M, QUALITY, mm } from './params.js';
import { buildTextures } from './textures.js';
import { buildMaterials } from './materials.js';
import { buildEnvironment } from './env.js';
import { buildStage, buildContactShadow } from './stage.js';
import { buildMachine } from './machine.js';
import { buildPortafilter, buildCup } from './portafilter.js';
import { buildWand, buildSteam } from './wand.js';
import { buildPour } from './pour.js';

const $ = (id) => document.getElementById(id);
const app = $('app');
const url = new URLSearchParams(location.search);
const DUR = 0.9;
const EASE_VV = (t) => 1 - Math.pow(1 - t, 3);      // house curve

// ---------------------------------------------------------------------------
// renderer
// ---------------------------------------------------------------------------
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.92;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
app.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x08080a);

const camera = new THREE.PerspectiveCamera(28, 16 / 9, 0.2, 900);
camera.position.set(46, 34, 76);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.055;
controls.enablePan = false;
controls.minPolarAngle = 0.10;
controls.maxPolarAngle = Math.PI * 0.495;     // never under the sweep
controls.minDistance = 14;
controls.maxDistance = 150;
controls.target.set(0, 19, 4);

// ---------------------------------------------------------------------------
// build
// ---------------------------------------------------------------------------
const tex = buildTextures();
const mats = buildMaterials(tex);
scene.environment = buildEnvironment(renderer);

const subject = new THREE.Group();      // turntable: idle spins this, not the camera
scene.add(subject);

// Declared above build() because build() runs at module load and writes them.
let lockT = 0, lockTarget = 0, lockTween = null;
let steamOn = false;
let outState = { hopper: 0, tank: 0, tray: 0 };
let outTarget = { hopper: 0, tank: 0, tray: 0 };

let built = null;
function build(qName) {
  if (built) {
    subject.remove(built.root);
    built.root.traverse((o) => { if (o.isMesh) o.geometry.dispose(); });
    scene.remove(built.stage.group);
  }
  const q = QUALITY[qName];
  const root = new THREE.Group();

  const machine = buildMachine(mats, q);
  const pf = buildPortafilter(mats, q);
  const cup = buildCup(mats, q);
  const wand = buildWand(mats, q);
  const steam = buildSteam(mats, q, wand.tip);
  const pour = buildPour(mats, q);

  // The cup stands ON the grille, and it is a CHILD of the tray so that drawing
  // the tray takes the cup with it. A cup left standing in mid-air over an open
  // tray is exactly the class of thing the would-a-human-do-this pass is for.
  cup.group.position.set(mm(M.cupX - 0), mm(machine.grilleTopY), mm(M.cupZ - M.trayZ));
  machine.nodes.dripTray.add(cup.group);

  machine.group.add(wand.group);
  root.add(machine.group, pf.group, pour.group, steam.mesh);

  // SIT IT ON THE FLOOR BY MEASUREMENT, never by a typed height. Place at zero,
  // take the world bounding box, subtract min.y. The previous project typed a
  // height derived from half a dimension and both products hovered.
  root.updateMatrixWorld(true);
  const b0 = new THREE.Box3().setFromObject(machine.group);
  machine.group.position.y -= b0.min.y;
  root.updateMatrixWorld(true);

  // ...and then PAINT the contact, because geometric contact is not perceptual
  // contact. This is the open complaint carried from Vault 40 #08: both products
  // were verified at min.y = 0 and the client still saw them floating.
  const bb = new THREE.Box3().setFromObject(machine.group);
  const fp = {
    x: (bb.min.x + bb.max.x) / 2 / 0.1,
    z: (bb.min.z + bb.max.z) / 2 / 0.1,
    r: Math.max(bb.max.x - bb.min.x, bb.max.z - bb.min.z) / 2 / 0.1 * 0.86,
    squash: (bb.max.z - bb.min.z) / (bb.max.x - bb.min.x),
  };
  const contact = buildContactShadow(mats, machine.feet, fp);
  contact.position.y = machine.group.position.y;
  root.add(contact);

  const stage = buildStage(mats, q);
  scene.add(stage.group);
  subject.add(root);
  root.updateMatrixWorld(true);

  built = { root, stage, machine, pf, cup, wand, steam, pour, contact, q, qName };
  applyLock(lockT, true);
  report();
  return built;
}

// ---------------------------------------------------------------------------
// the "would a human do this" pass, done in numbers
// ---------------------------------------------------------------------------
// Every claim this build makes about a shape or a mechanism is printed with its
// margin. "The checks pass" is not a defence and is never offered as one - these
// exist so that a defect has a number next to it, not so that a green line can
// stand in for looking at a render.
function report() {
  const { machine, pf, q } = built;
  const f = machine.fit;
  const n = (v, d = 1) => (typeof v === 'number' ? v.toFixed(d) : String(v));

  const bb = new THREE.Box3().setFromObject(machine.group);
  const size = bb.getSize(new THREE.Vector3());
  console.log(
    `[envelope] ${(size.x / 0.1).toFixed(0)} x ${(size.y / 0.1).toFixed(0)} x ${(size.z / 0.1).toFixed(0)} mm`
    + `  against a 310 x 400 x 330 target`
    + `  |  lowest point y = ${(bb.min.y / 0.1).toFixed(2)} mm, so it is ON the floor by measurement`
    + `  |  a painted contact term is layered on top, because geometric contact is not perceptual contact`);

  console.log(
    `[profile] the side elevation is a stepped C, not a box:`
    + ` the front recess is ${n(f.recessDepth, 0)} mm deep and ${n(f.recessHeight, 0)} mm tall,`
    + ` with the brow overhanging it by ${n(f.browOverhang, 0)} mm`
    + `  |  swept as ${f.bodyRows} rows of a ${f.bodyPlanPts}-point chamfered plan,`
    + ` so the recess is part of ONE surface rather than a notch cut in a box`);

  console.log(
    `[fascia] DOUBLY CURVED, measured not asserted: it deviates ${n(f.fasciaDeviation, 2)} mm`
    + ` from its own best-fit plane`
    + `  |  curvature across x ${n(f.curveAcrossX, 2)} mm, down v ${n(f.curveDownV, 2)} mm`
    + ` - both non-zero is what "doubly curved" means, and a panel that only bows one way`
    + ` is developable and still reads as a plate`
    + `  |  lower edge scalloped ${n(M.fasciaScallop, 0)} mm at the centre`);

  console.log(
    `[controls] ${M.capX.length} caps + a central gauge, ALL placed from the panel surface`
    + ` (fascia.at / fascia.normalAt), none from a typed height`
    + `  |  cap knurl is ${M.capKnurl} teeth parameterised by ANGLE, not by width`
    + `  |  ${M.lensX.length} indicator lenses  |  shower screen ${f.showerHoles} holes`);

  const p = pf.fit;
  console.log(
    `[portafilter] the lock is a MECHANISM: insert along +y to the seat at t=${p.phase},`
    + ` then rotate ${n(p.lockDeg, 0)} deg while the collar ramps draw it UP ${n(p.rampRise, 1)} mm`
    + `  |  lugs ${n(p.lugSpanDeg, 0)} deg each at r${n(p.lugR, 0)} mm`
    + `  |  rotation cannot begin before the rim arrives, which is what makes it a lock`
    + ` rather than a snap`);
  console.log(
    `[fit] cup rim at y ${n(p.cupRim, 0)} mm on a grille at ${n(p.grilleTop, 0)};`
    + ` spout outlets sit at ${n(p.spoutOutletY, 0)} when locked`
    + `  ->  ${n(p.cupClearance, 1)} mm of clearance, and ${n(p.trayClearance, 1)} mm`
    + ` between the spout boss and the grille`
    + `  |  a cup that does not fit under the group is a would-a-human-do-this failure,`
    + ` not a rendering one`);

  console.log(
    `[repetition] ${f.ribCount} deck ribs at ${n(f.ribPitch, 1)} mm pitch,`
    + ` ${f.traySlots} grille apertures, ${f.beans} beans in the hopper`
    + `  |  rib LENGTHS are read off the deck outline, so the stack follows its corner radius`);

  for (const w of [...machine.warn, ...pf.warn]) console.warn(w);

  let tris = 0, meshes = 0;
  built.root.traverse((o) => {
    if (!o.isMesh) return;
    meshes++;
    const g = o.geometry;
    const c = o.isInstancedMesh ? o.count : 1;
    tris += c * (g.index ? g.index.count : g.getAttribute('position').count) / 3;
  });
  console.log(`[budget] ${Math.round(tris).toLocaleString()} triangles across ${meshes} meshes at ${built.qName.toUpperCase()}`);
  $('stSize').textContent = [size.x, size.y, size.z].map((v) => (v / 0.1).toFixed(0)).join('x') + ' mm';
  $('stTri').textContent = Math.round(tris).toLocaleString();
  void q;
}

build(url.get('q') || 'high');

// ---------------------------------------------------------------------------
// post
// ---------------------------------------------------------------------------
// Passes render to their own targets, not into the scene graph, so they stay
// linear HDR and OutputPass does tone mapping + encoding once at the end.
const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
const composer = new EffectComposer(renderer, rt);
composer.addPass(new RenderPass(scene, camera));
// Threshold is a LEVEL, not a selector. The indicator lenses drive to ~7 linear
// so they out-run a steel shell under a 46000-intensity key rather than being
// selected for; the strength stays low so the machine itself never blooms.
const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.12, 0.6, 2.0);
composer.addPass(bloom);
composer.addPass(new OutputPass());
let usePost = QUALITY[url.get('q') || 'high'].post;

// ---------------------------------------------------------------------------
// views
// ---------------------------------------------------------------------------
const SHOTS = [
  { k: 'HERO',   pos: [46, 34, 76],  tgt: [0, 19, 4],  fit: true },
  { k: 'POUR',   pos: [30, 21, 62],  tgt: [5, 12, 10], tight: true },
  { k: 'FASCIA', pos: [6, 40, 44],   tgt: [0, 29, 8],  tight: true },
  { k: 'GROUP',  pos: [24, 20, 48],  tgt: [4.2, 16.5, 6],  tight: true },
  { k: 'STEAM',  pos: [40, 22, 54],  tgt: [10, 14, 5], tight: true },
  // Not in the panel. Flat elevations exist so the SILHOUETTE can be checked
  // against the reference, and on this object the side elevation IS the identity.
  { k: 'SIDE',   pos: [96, 20, 2],   tgt: [0, 20, 2],  fit: true },
  { k: 'FRONT',  pos: [0, 20, 96],   tgt: [0, 20, 0],  fit: true },
  { k: 'REAR',   pos: [0, 22, -96],  tgt: [0, 22, 0],  fit: true },
  { k: 'TOP',    pos: [0, 96, 1],    tgt: [0, 20, -3], fit: true },
  // The two places the previous project's defects were hardest to catch from a
  // distance, so both get a deliberate macro.
  { k: 'CLUSTER', pos: [-9.5, 36.5, 30], tgt: [-8.4, 29.2, 11.5], tight: true },
  { k: 'GAUGE',   pos: [1.5, 33.5, 28],  tgt: [0.2, 29.0, 11.0],  tight: true },
  { k: 'PF',      pos: [22, 18, 46],     tgt: [3.4, 15.0, 6.5],   tight: true },
  { k: 'POURMACRO', pos: [17, 16.5, 38], tgt: [4.2, 11.6, 7.0],   tight: true },
  { k: 'HOPPER',  pos: [-19, 47, 47],    tgt: [-6.2, 36.5, -2.6], tight: true },
  { k: 'TANK',    pos: [42, 30, -28],    tgt: [9.6, 21, -10.8],   tight: true },
  { k: 'TRAY',    pos: [8, 13, 44],      tgt: [0, 6, 14],         tight: true },
  { k: 'UNDER',   pos: [10, -2.5, 34],   tgt: [0, 1.4, -3],       tight: true },
  { k: 'CONTACT', pos: [16, 5.5, 40],    tgt: [0, 2.0, 10],       tight: true },
  // Camera-matched to refs/machine-front-flat-with-accessories.png so the
  // deterministic silhouette gate compares shape rather than composition.
  { k: 'REFMATCH', pos: [71.66, 56.73, 114.68], tgt: [0, 20.5, 0], tight: true, fov: 20 },
];
const PANEL_SHOTS = 5;
const shotRow = $('shotRow');
SHOTS.slice(0, PANEL_SHOTS).forEach((s, i) => {
  const b = document.createElement('button');
  b.className = 'tg' + (i === 0 ? ' on' : '');
  b.textContent = s.k;
  b.onclick = () => goShot(i);
  shotRow.appendChild(b);
});

// Push a camera position back along its own view axis until the subject fits.
// Shots are authored for 16:9; a 1:1 crop loses a third of the horizontal field
// and 9:16 loses two thirds. Solving it by DISTANCE rather than by widening the
// FOV keeps the long lens, which is the whole reason a product shot reads
// expensive.
//
// The previous project's version only ran when the aspect was NARROWER than the
// reference, so at 16:9 itself nothing checked that the subject still fitted and
// several frames were badly composed. This one runs at every aspect.
const FIT_MARGIN = 1.12;
function fitPosition(pos, tgt) {
  if (!built) return pos.clone();
  const bx = new THREE.Box3().setFromObject(built.machine.group);
  subject.updateMatrixWorld(true);
  const dir = new THREE.Vector3().subVectors(pos, tgt);
  const dist = dir.length();
  dir.normalize();
  const right = new THREE.Vector3().crossVectors(camera.up, dir).normalize();
  const up = new THREE.Vector3().crossVectors(dir, right).normalize();
  const tanV = Math.tan(camera.fov * Math.PI / 360);
  const tanH = tanV * camera.aspect;
  const p = new THREE.Vector3();
  let need = 0;
  for (const x of [bx.min.x, bx.max.x]) {
    for (const y of [bx.min.y, bx.max.y]) {
      for (const z of [bx.min.z, bx.max.z]) {
        p.set(x, y, z).sub(tgt);
        const zz = p.dot(dir);
        need = Math.max(need,
          zz + Math.abs(p.dot(right)) * FIT_MARGIN / tanH,
          zz + Math.abs(p.dot(up)) * FIT_MARGIN / tanV);
      }
    }
  }
  need = Math.min(need, controls.maxDistance);
  return need > dist ? dir.multiplyScalar(need).add(tgt) : pos.clone();
}

let camTween = null;
function goShot(i) {
  const s = SHOTS[i];
  const tgt = new THREE.Vector3(...s.tgt);
  if (s.fov) { camera.fov = s.fov; camera.updateProjectionMatrix(); }
  const to = s.tight ? new THREE.Vector3(...s.pos) : fitPosition(new THREE.Vector3(...s.pos), tgt);
  camTween = { t: 0, fromP: camera.position.clone(), toP: to,
               fromT: controls.target.clone(), toT: tgt };
  idleHold = 4;
  [...shotRow.children].forEach((b, j) => b.classList.toggle('on', j === i));
}

// ---------------------------------------------------------------------------
// interaction
// ---------------------------------------------------------------------------
function applyLock(v, snap) {
  lockTarget = Math.min(1, Math.max(0, v));
  if (snap) { lockT = lockTarget; lockTween = null; built.pf.setLock(lockT); }
  else lockTween = { t: 0, from: lockT, to: lockTarget };
  $('vLock').textContent = lockTarget < 0.05 ? 'OUT' : lockTarget < 0.6 ? 'SEATED' : 'LOCKED';
}

// Brewing requires the portafilter LOCKED. Firing a shot through a group with no
// portafilter in it is exactly the kind of thing that passes every technical
// check and fails the would-a-human-do-this pass, so the guard lives at the
// state-change function rather than at each input - there are four ways to ask
// for a shot and only one of them would have been remembered.
function requestBrew() {
  if (lockTarget < 0.95) {
    applyLock(1, false);
    pendingBrew = true;
    return false;
  }
  built.pour.start();
  return true;
}
let pendingBrew = false;

$('bSeat').onclick = () => applyLock(built.pf.PHASE, false);
$('bLock').onclick = () => applyLock(1, false);
$('bOut').onclick = () => { built.pour.reset(); built.cup.setFill(0); applyLock(0, false); };
$('bBrew').onclick = () => requestBrew();
$('bStop').onclick = () => built.pour.stop();
$('bSteam').onclick = (e) => {
  steamOn = !steamOn;
  built.steam.set(steamOn);
  e.target.classList.toggle('on', steamOn);
};
$('sYaw').oninput = (e) => {
  const a = built.wand.setArticulation(parseFloat(e.target.value), built.wand.tilt);
  $('vYaw').textContent = Math.round(a.yaw * 180 / Math.PI) + '°';
};
$('sTilt').oninput = (e) => {
  const a = built.wand.setArticulation(built.wand.yaw, parseFloat(e.target.value));
  $('vTilt').textContent = Math.round(a.tilt * 180 / Math.PI) + '°';
};
$('sGrind').oninput = (e) => {
  const v = parseInt(e.target.value, 10);
  $('vGrind').textContent = v;
  const n = built.machine.nodes.grindDial;
  if (n) n.children[0].rotation.y = (v / M.grindSteps) * Math.PI * 1.6;
};
for (const [id, key] of [['bHopper', 'hopper'], ['bTank', 'tank'], ['bTray', 'tray']]) {
  $(id).onclick = (e) => {
    outTarget[key] = outTarget[key] > 0.5 ? 0 : 1;
    e.target.classList.toggle('on', outTarget[key] > 0.5);
  };
}
$('sExposure').oninput = (e) => {
  renderer.toneMappingExposure = parseFloat(e.target.value);
  $('vExposure').textContent = parseFloat(e.target.value).toFixed(2);
};
document.querySelectorAll('[data-r]').forEach((b) => b.onclick = () => {
  app.className = b.dataset.r;
  document.querySelectorAll('[data-r]').forEach((o) => o.classList.toggle('on', o === b));
  resize(true);
  idleHold = 4;
});
document.querySelectorAll('[data-q]').forEach((b) => b.onclick = () => {
  document.querySelectorAll('[data-q]').forEach((o) => o.classList.toggle('on', o === b));
  build(b.dataset.q);
  usePost = QUALITY[b.dataset.q].post && document.querySelector('[data-t="bloom"]').classList.contains('on');
});
// One place owns clean mode, so the panel button, the escape chip and the key
// can never disagree about whether it is on.
const cleanBtn = document.querySelector('[data-t="clean"]');
function setClean(on) {
  document.body.classList.toggle('clean', on);
  cleanBtn.classList.toggle('on', on);
}
$('restore').onclick = () => setClean(false);
document.querySelectorAll('[data-t]').forEach((b) => b.onclick = () => {
  const on = !b.classList.contains('on');
  if (b.dataset.t === 'clean') { setClean(on); return; }
  b.classList.toggle('on', on);
  if (b.dataset.t === 'bloom') usePost = on && QUALITY[built.qName].post;
});

addEventListener('keydown', (e) => {
  const n = parseInt(e.key, 10);
  if (n >= 1 && n <= PANEL_SHOTS) goShot(n - 1);
  if (e.key.toLowerCase() === 'c') setClean(!document.body.classList.contains('clean'));
  if (e.key.toLowerCase() === 'b') requestBrew();
  if (e.key === 'Escape') setClean(false);
});

// Click the portafilter to advance its engagement, the cup to pull a shot.
// Drag must not count as a click, so measure it.
const ray = new THREE.Raycaster();
let downAt = null;
renderer.domElement.addEventListener('pointerdown', (e) => { downAt = [e.clientX, e.clientY]; });
renderer.domElement.addEventListener('pointerup', (e) => {
  if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return;
  const r = renderer.domElement.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2(
    ((e.clientX - r.left) / r.width) * 2 - 1,
    -((e.clientY - r.top) / r.height) * 2 + 1), camera);
  const hits = ray.intersectObject(built.root, true);
  if (!hits.length) return;
  for (let o = hits[0].object; o; o = o.parent) {
    if (o === built.pf.group) {
      applyLock(lockTarget < 0.3 ? built.pf.PHASE : lockTarget < 0.9 ? 1 : 0, false);
      return;
    }
    if (o === built.cup.group) { requestBrew(); return; }
    if (o === built.wand.group) {
      steamOn = !steamOn;
      built.steam.set(steamOn);
      document.getElementById('bSteam').classList.toggle('on', steamOn);
      return;
    }
  }
});

// ---------------------------------------------------------------------------
// idle + loop
// ---------------------------------------------------------------------------
// A capture must be deterministic: with the turntable running, two shots of the
// same view come back at different angles and nothing can be compared.
const still = url.has('shoot');
const reduce = still || matchMedia('(prefers-reduced-motion: reduce)').matches;
let idleHold = 0, spin = 0, ptrX = 0, ptrY = 0, ptrXd = 0, ptrYd = 0, visible = true;
addEventListener('pointermove', (e) => {
  ptrX = (e.clientX / innerWidth) * 2 - 1;
  ptrY = (e.clientY / innerHeight) * 2 - 1;
});
controls.addEventListener('start', () => { idleHold = 4; });
controls.addEventListener('change', () => { idleHold = Math.max(idleHold, 2.5); });
document.addEventListener('visibilitychange', () => { visible = !document.hidden; });
new IntersectionObserver((es) => { visible = es[0].isIntersecting && !document.hidden; }).observe(app);

function resize(refit) {
  const w = app.clientWidth, h = app.clientHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
  composer.setSize(w, h);
  bloom.setSize(w, h);
  if (refit && built) {
    const to = fitPosition(camera.position, controls.target);
    if (to.distanceTo(camera.position) > 1e-3) {
      camTween = { t: 0, fromP: camera.position.clone(), toP: to,
                   fromT: controls.target.clone(), toT: controls.target.clone() };
    }
  }
}
addEventListener('resize', resize);

const OUT_AXIS = {
  hopper: (n, v) => { n.position.y = mm(M.towerH) + mm(120 * v); },
  tank:   (n, v) => { n.position.z = mm(M.tankZ) - mm(150 * v); },
  tray:   (n, v) => { n.position.z = mm(M.trayZ) + mm(160 * v); },
};

const tipWorld = [new THREE.Vector3(), new THREE.Vector3()];
let last = performance.now(), fpsAcc = 0, fpsN = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - last) / 1000); last = now;
  if (!visible) return;

  if (camTween) {
    camTween.t = Math.min(1, camTween.t + dt / DUR);
    const e = EASE_VV(camTween.t);
    camera.position.lerpVectors(camTween.fromP, camTween.toP, e);
    controls.target.lerpVectors(camTween.fromT, camTween.toT, e);
    if (camTween.t >= 1) camTween = null;
  }

  // Portafilter engagement.
  if (lockTween) {
    lockTween.t = Math.min(1, lockTween.t + dt / (DUR * 1.8));
    lockT = lockTween.from + (lockTween.to - lockTween.from) * EASE_VV(lockTween.t);
    built.pf.setLock(lockT);
    if (lockTween.t >= 1) {
      lockTween = null;
      if (pendingBrew && lockTarget > 0.95) { pendingBrew = false; built.pour.start(); }
    }
  }

  // Removable parts.
  for (const k of ['hopper', 'tank', 'tray']) {
    if (Math.abs(outState[k] - outTarget[k]) > 0.0005) {
      outState[k] += (outTarget[k] - outState[k]) * (1 - Math.exp(-dt * 6));
      const n = built.machine.nodes[
        k === 'hopper' ? 'beanHopper' : k === 'tank' ? 'waterTank' : 'dripTray'];
      if (n) OUT_AXIS[k](n, outState[k]);
    }
  }

  // The shot. Both spout tips are read in WORLD space off the live portafilter,
  // so the stream starts where the coffee actually leaves even mid-twist.
  built.pf.group.updateWorldMatrix(true, true);
  for (let i = 0; i < 2; i++) {
    tipWorld[i].copy(built.pf.spoutTips[i]);
    built.pf.group.localToWorld(tipWorld[i]);
  }
  built.cup.group.updateWorldMatrix(true, false);
  const cupBase = built.cup.group.getWorldPosition(new THREE.Vector3());
  const surfaceY = cupBase.y + mm(built.cup.surfaceY(built.pour.fill));
  const st = built.pour.update(dt, tipWorld, surfaceY);
  built.cup.setFill(st.fill);
  $('vBrew').textContent = st.t <= 0 ? 'IDLE'
    : st.t >= 1 ? 'DONE' : Math.round(st.t * 100) + '%';

  // The gauge reads the pull: pressure ramps through pre-infusion, holds at the
  // extraction plateau and falls away at the end. A needle parked at zero on a
  // machine that is visibly brewing is a would-a-human-do-this failure.
  if (built.machine.needle) {
    const target = st.t > 0 && st.t < 1
      ? 0.18 + 0.72 * Math.min(1, st.t / 0.22) - 0.28 * Math.max(0, (st.t - 0.74) / 0.26)
      : 0.03;
    const cur = built.machine.needle.userData.v ?? 0.03;
    const v = cur + (target - cur) * (1 - Math.exp(-dt * 4.5));
    built.machine.needle.userData.v = v;
    // The dial's scale sweeps 270 degrees from the bottom.
    built.machine.needle.rotation.y = -(v * Math.PI * 1.5) + Math.PI * 0.75;
  }

  // Indicator lenses. An emitter has to OUT-RUN the lit surfaces to glow: bloom
  // threshold is a level, not a selector, and any threshold low enough to catch
  // a 3-linear lens blooms a steel shell under a 46000 key first.
  built.machine.lenses.forEach((l, i) => {
    const lit = i < 2 ? (lockTarget > 0.6 ? 1 : 0.25) : (st.t > 0 && st.t < 1 ? 1 : 0.2);
    l.material.emissiveIntensity = lit * (6.4 + 0.8 * Math.sin(now * 0.0018 + i));
  });

  built.steam.update(dt, camera);

  idleHold = Math.max(0, idleHold - dt);
  const idleOn = !reduce && idleHold <= 0
    && document.querySelector('[data-t="idle"]').classList.contains('on');
  if (idleOn) spin += dt * 0.07;
  ptrXd += (ptrX - ptrXd) * (1 - Math.exp(-dt * 2.2));
  ptrYd += (ptrY - ptrYd) * (1 - Math.exp(-dt * 2.2));
  subject.rotation.y = spin + ptrXd * 0.12;
  subject.rotation.x = ptrYd * 0.012;

  controls.update();
  if (usePost) composer.render(); else renderer.render(scene, camera);

  fpsAcc += dt; fpsN++;
  if (fpsAcc > 0.5) {
    $('stFps').textContent = Math.round(fpsN / fpsAcc);
    $('stCalls').textContent = renderer.info.render.calls;
    fpsAcc = 0; fpsN = 0;
  }
}

// Small surface for tools/check.js and tools/probe.js. Reading the code back
// does not prove the twist runs or that the raycast hits; driving it does.
window.VV = {
  lock: () => lockT,
  lockTarget: () => lockTarget,
  setLock: (v, snap) => applyLock(v, snap),
  brew: () => requestBrew(),
  pour: () => ({ t: built.pour.t, fill: built.pour.fill, running: built.pour.running }),
  setBrew: (v) => built.pour.setProgress(v),
  steam: (v) => { steamOn = !!v; built.steam.set(steamOn); },
  steamOn: () => built.steam.on,
  wand: (y, t) => built.wand.setArticulation(y, t),
  wandState: () => ({ yaw: built.wand.yaw, tilt: built.wand.tilt }),
  out: (k, v) => { outTarget[k] = v; },
  fit: () => Object.assign({}, built.machine.fit, built.pf.fit),
  // Where a part is on screen, so a test can click it instead of guessing a
  // pixel. A test that clicks a hard-coded coordinate reads "nothing happened"
  // as a pass on some other assertion rather than as a failure.
  screenOf: (name) => {
    const n = name === 'pf' ? built.pf.group
      : name === 'cup' ? built.cup.group
      : name === 'wand' ? built.wand.group
      : built.machine.nodes[name];
    if (!n) return null;
    const c = new THREE.Box3().setFromObject(n).getCenter(new THREE.Vector3());
    c.project(camera);
    const r = renderer.domElement.getBoundingClientRect();
    return { x: r.left + (c.x * 0.5 + 0.5) * r.width,
             y: r.top + (-c.y * 0.5 + 0.5) * r.height };
  },
  // What is that? Every shell here is generated from a field and sits at the
  // origin, so a mesh's position tells you nothing and reading add() calls to
  // locate a feature does not work. Raycast it instead.
  pick: (ndcX, ndcY) => {
    const rc = new THREE.Raycaster();
    rc.setFromCamera(new THREE.Vector2(ndcX, ndcY), camera);
    return rc.intersectObjects(scene.children, true).slice(0, 4).map((h) => {
      const names = [];
      for (let o = h.object; o; o = o.parent) if (o.name) names.push(o.name);
      const p = built.machine.group.worldToLocal(h.point.clone());
      return { chain: names.join('<'), local: p.toArray().map((v) => +(v / 0.1).toFixed(1)) };
    });
  },
  partY: (name) => {
    const n = built.machine.nodes[name] || (name === 'pf' ? built.pf.group : null);
    if (!n) return null;
    const b = new THREE.Box3().setFromObject(n);
    return { low: b.min.y / 0.1, high: b.max.y / 0.1 };
  },
  // All three axes. partY alone was enough to "prove" the tank and the tray were
  // not moving, because both of them draw along Z and it only reads Y. A check
  // that fires on its own approximation is as bad as no check at all.
  partBox: (name) => {
    const n = built.machine.nodes[name] || (name === 'pf' ? built.pf.group : null);
    if (!n) return null;
    const b = new THREE.Box3().setFromObject(n);
    return { min: b.min.toArray().map((v) => v / 0.1), max: b.max.toArray().map((v) => v / 0.1) };
  },
  // Counted off the scene graph, not renderer.info: with a composer attached,
  // renderer.info.render describes whichever pass rendered last, which is a
  // fullscreen quad, and reports the whole product as one triangle.
  info: () => {
    let tris = 0, meshes = 0;
    scene.traverse((o) => {
      if (!o.isMesh) return;
      meshes++;
      const g = o.geometry;
      const c = o.isInstancedMesh ? o.count : 1;
      tris += c * (g.index ? g.index.count : g.getAttribute('position').count) / 3;
    });
    return { tris, meshes, textures: renderer.info.memory.textures };
  },
  root: () => built.root,
};

if (url.has('gate')) {
  scene.background = new THREE.Color(0xffffff);
  scene.environment = null;
  scene.remove(built.stage.group);
  built.contact.visible = false;
  usePost = false;
  renderer.shadowMap.enabled = false;
  const flat = new THREE.HemisphereLight(0x000000, 0x000000, 0);
  scene.add(flat);
  // Silhouette only: everything the camera can see becomes solid black, so the
  // mask is the outline and nothing else. Materials, lighting and finish are
  // reviewed by eye against the reference elsewhere - this measures shape.
  const black = new THREE.MeshBasicMaterial({ color: 0x000000 });
  built.root.traverse((o) => { if (o.isMesh && o.visible) o.material = black; });
}
if (url.get('shoot')) document.body.classList.add('shoot');
if (url.has('r')) {
  const r = url.get('r');
  app.className = r;
  document.querySelectorAll('[data-r]').forEach((o) => o.classList.toggle('on', o.dataset.r === r));
}
resize(false);

// Snap, do not animate: a capture must not depend on how long the page has been
// up, and the checks are asserted on the settled state.
if (url.has('lock')) applyLock(parseFloat(url.get('lock')), true);
if (url.has('yaw') || url.has('tilt')) {
  built.wand.setArticulation(parseFloat(url.get('yaw') || -0.34), parseFloat(url.get('tilt') || 0.06));
}
if (url.has('steam')) { steamOn = url.get('steam') !== '0'; built.steam.set(steamOn); }
for (const k of ['hopper', 'tank', 'tray']) {
  if (url.has(k)) { outTarget[k] = parseFloat(url.get(k)); outState[k] = outTarget[k]; }
}
if (url.has('brew')) {
  built.pour.setProgress(parseFloat(url.get('brew')));
  built.cup.setFill(built.pour.fill);
}
if (url.has('shot')) {
  const i = SHOTS.findIndex((s) => s.k === url.get('shot').toUpperCase().replace('_', ' '));
  if (i >= 0) {
    goShot(i);
    controls.target.copy(camTween.toT);
    camera.position.copy(camTween.toP);
    camTween = null;
  }
}

if (url.has('campos')) {
  const p = url.get('campos').split(',').map(Number);
  camera.position.set(p[0], p[1], p[2]);
  controls.target.set(0, 20.5, 0);
  if (url.has('camfov')) { camera.fov = parseFloat(url.get('camfov')); }
  camera.updateProjectionMatrix();
  camera.lookAt(controls.target);
  camTween = null;
}
// Let the steam plume reach a steady state before a still is taken, or every
// steam capture shows the first frame of an emitter rather than a plume.
if (still && steamOn) for (let i = 0; i < 90; i++) built.steam.update(1 / 60, camera);

requestAnimationFrame(frame);
setTimeout(() => $('loader').classList.add('done'), 260);
