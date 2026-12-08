// Pass 1 (blockout) entry point: renders the img2threejs GENERATED factory as-is.
//
// This exists so the blockout gate is reviewed against what the tool actually
// produced, not against a hand-build wearing its name. `src/generated/` is the
// generator's output with only two mechanical changes applied by tools/detype.js
// (TypeScript annotations stripped, import specifiers pointed at the importmap).
//
// Served at ?blockout=1. The studio build in machine.js supersedes it from the
// structural pass onward; this stays as the record of the tool's own output.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  createEspressoMachineModel,
  createEspressoMachineLookDevLights,
  createEspressoMachineEnvironment,
  configureEspressoMachineRenderer,
  frameEspressoMachineCamera,
} from './generated/createEspressoMachineModel.js';

export function runBlockout(app) {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  configureEspressoMachineRenderer(renderer);
  renderer.shadowMap.enabled = true;
  app.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x08080a);
  try { scene.environment = createEspressoMachineEnvironment(renderer); } catch (e) {
    console.warn('[blockout] generated environment failed, falling back to none: ' + e.message);
  }

  const model = createEspressoMachineModel({ castShadow: true, receiveShadow: true });
  scene.add(model);
  // createEspressoMachineLookDevLights returns a GROUP, not an array. Reading the
  // export back is what settled that; assuming it was iterable is what rendered
  // the first blockout as a black frame with the model correctly built inside it.
  try {
    scene.add(createEspressoMachineLookDevLights('reference'));
  } catch (e) {
    console.warn('[blockout] generated lights failed: ' + e.message);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x333333, 2.0));
  }

  // Frame whatever the generator produced, at whatever scale it produced it.
  // Assuming a scale here would hide exactly the proportion error this pass exists
  // to catch.
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const mid = box.getCenter(new THREE.Vector3());
  const camera = new THREE.PerspectiveCamera(30, 16 / 9, 0.01, 4000);
  const reach = Math.max(size.x, size.y, size.z) || 1;
  camera.position.set(mid.x + reach * 1.1, mid.y + reach * 0.55, mid.z + reach * 1.6);
  try { frameEspressoMachineCamera(camera, model); } catch (e) {
    console.warn('[blockout] generated camera framing unavailable: ' + e.message);
  }

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(mid);
  controls.enableDamping = true;

  const grid = new THREE.GridHelper(reach * 3, 24, 0x333333, 0x1c1c1c);
  grid.position.y = box.min.y;
  scene.add(grid);

  let tris = 0, meshes = 0;
  model.traverse((o) => {
    if (!o.isMesh) return;
    meshes++;
    const g = o.geometry;
    tris += (g.index ? g.index.count : g.getAttribute('position').count) / 3;
  });
  console.log(`[blockout] generated factory: ${meshes} meshes, ${Math.round(tris).toLocaleString()} triangles`);
  console.log(`[blockout] envelope ${size.x.toFixed(3)} x ${size.y.toFixed(3)} x ${size.z.toFixed(3)}`
    + ` (generator units), floor at y=${box.min.y.toFixed(3)}`);
  const names = [];
  model.traverse((o) => { if (o.name && o !== model) names.push(o.name); });
  console.log('[blockout] nodes: ' + names.slice(0, 40).join(', '));

  function resize() {
    const w = app.clientWidth, h = app.clientHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
  }
  addEventListener('resize', resize);
  resize();

  (function frame() {
    requestAnimationFrame(frame);
    controls.update();
    renderer.render(scene, camera);
  })();

  // Per-mesh size and world position. The first two blockout renders came back
  // black with 13 meshes and 2,636 triangles reported as present, which is the
  // shape of a scale problem rather than a lighting one - and the only way to
  // tell those apart is to print the numbers.
  window.VV = {
    blockout: true,
    info: () => ({ tris, meshes }),
    envelope: () => size.toArray(),
    floorY: () => box.min.y,
    probe: () => {
      const rows = [];
      model.traverse((o) => {
        if (!o.isMesh) return;
        o.geometry.computeBoundingBox();
        const sz = o.geometry.boundingBox.getSize(new THREE.Vector3());
        o.updateWorldMatrix(true, false);
        const ws = sz.clone().multiply(o.getWorldScale(new THREE.Vector3()));
        const wp = o.getWorldPosition(new THREE.Vector3());
        rows.push({
          name: o.name || (o.parent && o.parent.name) || '?',
          localSize: sz.toArray().map((v) => +v.toFixed(2)),
          worldSize: ws.toArray().map((v) => +v.toFixed(2)),
          worldPos: wp.toArray().map((v) => +v.toFixed(1)),
        });
      });
      return rows;
    },
  };
  document.getElementById('stTri').textContent = Math.round(tris).toLocaleString();
  document.getElementById('stSize').textContent =
    size.toArray().map((v) => v.toFixed(2)).join(' x ');
  setTimeout(() => document.getElementById('loader').classList.add('done'), 200);
}
