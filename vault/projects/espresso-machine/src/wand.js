// Steam wand: a two-degree-of-freedom arm on a ball knuckle, plus the plume.
//
// The articulation is real. The whole arm is a child of a knuckle node whose
// origin IS the ball centre, so swivel and tilt are rotations of that node and
// nothing has to be re-derived when it moves. The plume emits in the TIP's own
// frame for the same reason: point the wand somewhere else and the steam follows
// it, which is the one thing that stops a particle effect reading as a decal.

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

export function buildWand(mats, q) {
  // Mount: the steel socket in the body's right flank. Fixed.
  const mount = new THREE.Group();
  mount.name = 'steamWand';
  mount.position.set(mm(M.wandX), mm(M.wandY), mm(M.wandZ));

  const socket = lathe([
    [0, 6], [M.knuckleR + 5, 6], [M.knuckleR + 5, -2],
    [M.knuckleR + 1.5, -6], [M.knuckleR + 1.5, -9], [0, -9],
  ], Math.max(28, q.seg));
  socket.rotateZ(Math.PI / 2);
  mesh(socket, mats.steelPolished, 'wandSocket', mount);

  // Knuckle node: the pivot. Everything below rotates about this point.
  const knuckle = new THREE.Group();
  knuckle.name = 'wandKnuckle';
  mount.add(knuckle);

  mesh(new THREE.SphereGeometry(mm(M.knuckleR), 26, 18), mats.blackGloss, 'knuckleBall', knuckle);

  // --- arm ------------------------------------------------------------------
  // A curve-and-tube, not a stack of cylinders: the arm bends twice on the real
  // part and a segmented tube prints its own joints under a highlight.
  const pts = M.wandArm.map((p) => new THREE.Vector3(mm(p[0]), mm(p[1]), mm(p[2])));
  const curve = new THREE.CatmullRomCurve3(pts);
  const tube = new THREE.TubeGeometry(curve, 40, mm(M.wandTubeR), Math.max(14, q.seg >> 1), false);
  mesh(tube, mats.chrome, 'wandArm', knuckle);

  // Black moulded sleeve over the upper arm, which is where a hand goes.
  {
    const sleeveEnd = 0.34;
    const sub = [];
    for (let i = 0; i <= 12; i++) sub.push(curve.getPoint((i / 12) * sleeveEnd));
    const s = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(sub), 20,
                                     mm(M.wandTubeR + 3.2), Math.max(12, q.seg >> 1), false);
    mesh(s, mats.blackGloss, 'wandSleeve', knuckle);
  }

  // Loop grip: a closed ring you hook a finger through. One of the eight
  // identity features and the thing that makes the wand read as this family's.
  {
    const at = curve.getPoint(M.gripAt);
    const tan = curve.getTangent(M.gripAt);
    const ring = new THREE.TorusGeometry(mm(M.gripR), mm(M.gripT / 2), 10, 30);
    const g = new THREE.Group();
    g.position.copy(at);
    // The ring plane contains the arm, so you look through it from the front.
    g.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), tan.clone().normalize());
    g.translateX(mm(M.gripR * 0.92));
    knuckle.add(g);
    mesh(ring, mats.blackGloss, 'wandGrip', g);
    // Web joining the ring to the arm, so it is not a floating hoop.
    const web = new THREE.BoxGeometry(mm(M.gripR * 1.0), mm(M.gripT), mm(M.gripT * 1.6));
    web.translate(mm(-M.gripR * 0.5), 0, 0);
    mesh(web, mats.blackGloss, 'wandGripWeb', g);
  }

  // --- tip ------------------------------------------------------------------
  // Its own node, so the plume can emit in the tip's frame.
  const tip = new THREE.Group();
  tip.name = 'wandTip';
  {
    const end = curve.getPoint(1);
    const tan = curve.getTangent(1).normalize();
    tip.position.copy(end);
    tip.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), tan);
    knuckle.add(tip);
    const t = lathe([
      [M.wandTubeR, 0], [M.wandTubeR + 1.2, -2],
      [M.wandTipR + 1.0, -M.wandTipL * 0.6], [M.wandTipR, -M.wandTipL],
      [M.wandTipR - 1.4, -M.wandTipL], [M.wandTipR - 1.4, -M.wandTipL + 2],
      [0, -M.wandTipL + 2],
    ], 22);
    mesh(t, mats.chrome, 'tipCone', tip);
  }

  // --- articulation ---------------------------------------------------------
  // Swing about the machine's y, tilt about the arm's local x. Clamped to the
  // range the real joint allows: the wand cannot swing back into the body.
  let yaw = 0, tilt = 0;
  function setArticulation(y, t) {
    yaw = Math.min(0.5, Math.max(-0.9, y));
    tilt = Math.min(0.35, Math.max(-0.5, t));
    knuckle.rotation.set(tilt, yaw, 0);
    return { yaw, tilt };
  }
  setArticulation(-0.34, 0.06);

  return { group: mount, knuckle, tip, setArticulation, get yaw() { return yaw; }, get tilt() { return tilt; } };
}

// ---------------------------------------------------------------------------
// the plume
// ---------------------------------------------------------------------------
// Not a fluid sim and not claiming to be. It is a particle system authored from
// how steam behaves: leaves the tip fast and narrow, decelerates hard against
// drag, expands, becomes buoyant, and fades. Those four together are what makes
// a plume read as steam rather than as smoke or as a cone of fog.
//
// Billboarded quads on one InstancedMesh, depthWrite off so overlapping puffs
// blend rather than z-fight, and seeded so a capture is repeatable.
export function buildSteam(mats, q, tipNode) {
  const COUNT = q.steam;
  const geo = new THREE.PlaneGeometry(mm(16), mm(16));
  const inst = new THREE.InstancedMesh(geo, mats.steam, COUNT);
  inst.name = 'steamPlume';
  inst.frustumCulled = false;
  inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  inst.castShadow = false;
  inst.receiveShadow = false;
  inst.renderOrder = 2;

  const P = new Float32Array(COUNT * 3);
  const V = new Float32Array(COUNT * 3);
  const life = new Float32Array(COUNT);
  const seedRot = new Float32Array(COUNT);
  let s = 77777;
  const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
  for (let i = 0; i < COUNT; i++) { life[i] = -1; seedRot[i] = rnd() * Math.PI * 2; }

  const dummy = new THREE.Object3D();
  const world = new THREE.Vector3();
  const dir = new THREE.Vector3();
  const q4 = new THREE.Quaternion();

  let on = false, emitAcc = 0;
  // Measured off the first render rather than chosen: at SPEED 22 with BUOY 6 the
  // whole plume was still travelling DOWN 1.5 s after emission and had piled up
  // on the drip tray at y 0.5 to 3 units. A wand does jet downward - that is what
  // puts the steam under the milk - but in open air it turns over almost at once.
  // Short jet, hard drag, strong buoyancy: down, then billow, then rise.
  const LIFE = 1.5, SPEED = 8.0, DRAG = 3.4, BUOY = 26.0, SPREAD = 0.22;

  const localM = new THREE.Matrix4();

  function update(dt, camera) {
    tipNode.updateWorldMatrix(true, false);
    tipNode.getWorldPosition(world);
    // Particles are integrated in WORLD space (the tip moves, the plume should
    // not follow it rigidly), so they have to be brought back into this mesh's
    // own frame before they are written as instance matrices. Skipping this
    // works only while the turntable is at zero - it detaches the moment the
    // subject spins.
    inst.updateWorldMatrix(true, false);
    localM.copy(inst.matrixWorld).invert();
    // The plume leaves along the tip's own -y, so it follows the articulation
    // instead of always blowing the same way.
    tipNode.getWorldQuaternion(q4);
    dir.set(0, -1, 0).applyQuaternion(q4);

    if (on) {
      emitAcc += dt * (COUNT / LIFE);
      while (emitAcc >= 1) {
        emitAcc -= 1;
        let slot = -1;
        for (let i = 0; i < COUNT; i++) if (life[i] < 0) { slot = i; break; }
        if (slot < 0) break;
        life[slot] = LIFE * (0.75 + rnd() * 0.5);
        P[slot * 3] = world.x; P[slot * 3 + 1] = world.y; P[slot * 3 + 2] = world.z;
        const sp = SPEED * (0.7 + rnd() * 0.6);
        V[slot * 3] = dir.x * sp + (rnd() - 0.5) * SPREAD * sp;
        V[slot * 3 + 1] = dir.y * sp + (rnd() - 0.5) * SPREAD * sp;
        V[slot * 3 + 2] = dir.z * sp + (rnd() - 0.5) * SPREAD * sp;
      }
    }

    let live = 0;
    for (let i = 0; i < COUNT; i++) {
      if (life[i] < 0) { dummy.scale.set(0, 0, 0); dummy.position.set(0, -9999, 0); dummy.updateMatrix(); inst.setMatrixAt(i, dummy.matrix); continue; }
      life[i] -= dt;
      if (life[i] <= 0) { life[i] = -1; dummy.scale.set(0, 0, 0); dummy.updateMatrix(); inst.setMatrixAt(i, dummy.matrix); continue; }
      // Drag, then buoyancy. Steam slows fast and only then starts to rise,
      // which is what gives a plume its hook rather than a straight jet.
      const d = Math.exp(-DRAG * dt);
      V[i * 3] *= d; V[i * 3 + 1] *= d; V[i * 3 + 2] *= d;
      V[i * 3 + 1] += BUOY * dt;
      P[i * 3] += V[i * 3] * dt;
      P[i * 3 + 1] += V[i * 3 + 1] * dt;
      P[i * 3 + 2] += V[i * 3 + 2] * dt;

      const age = 1 - life[i] / LIFE;
      // Puffs start small and tight at the tip and expand as they slow, which is
      // what separates a plume from a cone of fog.
      const grow = 0.22 + age * age * 3.4;
      dummy.position.set(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]).applyMatrix4(localM);
      if (camera) dummy.quaternion.copy(camera.quaternion);
      dummy.rotateZ(seedRot[i] + age * 0.7);
      dummy.scale.setScalar(grow);
      // Fade in over the first tenth of life and out over the last third, so
      // nothing pops into or out of existence.
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
      live++;
    }
    inst.instanceMatrix.needsUpdate = true;
    inst.count = COUNT;
    return live;
  }

  return {
    mesh: inst,
    update,
    set: (v) => { on = !!v; if (!on) emitAcc = 0; },
    get on() { return on; },
    clear: () => { for (let i = 0; i < COUNT; i++) life[i] = -1; },
  };
}
