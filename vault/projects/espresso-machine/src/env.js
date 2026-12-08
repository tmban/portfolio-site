// A procedural product-photography studio, prefiltered into an env map.
//
// This is the single biggest realism lever in the scene and it costs one small
// offscreen render. Metal only reads as metal when it has something with
// STRUCTURE to reflect: bright rectangles with dark gaps between them, which is
// exactly what a real softbox rig gives you. A flat gradient environment makes
// a machined heatsink look like grey paint.
//
// PMREM captures from the origin, so only the ANGULAR size of each panel
// matters - the same rig serves a 160 mm controller and a 384 mm console
// without rescaling. Fully procedural: no .hdr file, no image.

import * as THREE from 'three';

const lit = (r, g, b) => new THREE.MeshBasicMaterial({
  color: new THREE.Color().setRGB(r, g, b),
  side: THREE.DoubleSide,
});

function panel(scene, w, h, mat, pos, look) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
  m.position.set(pos[0], pos[1], pos[2]);
  m.lookAt(look[0], look[1], look[2]);
  scene.add(m);
  return m;
}

export function buildEnvironment(renderer) {
  const s = new THREE.Scene();

  // Room shell, near black. Everything the product reflects has to be placed
  // deliberately; ambient grey mush is what makes CG product shots look flat.
  //
  // A note on scaling this rig: it was raised roughly 15% for the white-shell
  // pass, and that is about all the headroom there is. The stage spotlights in
  // stage.js are the dominant source on the product, so pushing the env harder
  // washes the SWEEP out long before it does anything useful to the shell. If
  // the product needs more sheen, the material is the lever, not this file.
  const room = new THREE.Mesh(
    new THREE.BoxGeometry(46, 30, 46),
    new THREE.MeshBasicMaterial({
      color: new THREE.Color().setRGB(0.021, 0.022, 0.025), side: THREE.BackSide })
  );
  s.add(room);

  // Key: one big soft source high and camera-left, broad enough to wrap a
  // 384 mm slab rather than punch a hot spot into it.
  panel(s, 22, 15, lit(1.9, 1.88, 1.84), [-13, 13, 11], [0, 0, 0]);

  // Overhead strip. The long streak that runs down a panel crown and tells the
  // eye the top is curved rather than flat.
  panel(s, 32, 4.6, lit(1.25, 1.27, 1.32), [1.5, 15.5, 1.0], [1.5, 0, 1.0]);

  // A tall bright slab close in on the key side. The rig was built to give METAL
  // something structured to reflect and it does that well, but a matte white
  // shell needs a source with a strong angular FALLOFF across it or it renders
  // as one flat field with no gradient to read curvature from. Narrow and near,
  // so its contribution drops off across the width of a panel.
  panel(s, 5.0, 20, lit(1.5, 1.48, 1.44), [-9.5, 7, 7.5], [0, 4, 0]);

  // Second overhead strip, offset. Two separated streaks are what make a large
  // flat surface read as reflective instead of as painted.
  panel(s, 26, 2.6, lit(1.0, 1.02, 1.08), [-4, 15, -6], [-4, 0, -6]);

  // Cool fill, camera-right, weak. Stops the shadow side going dead.
  panel(s, 18, 13, lit(0.30, 0.34, 0.44), [15, 5, 9], [0, 0, 0]);

  // Two hard rim strips behind. These separate a charcoal product from a
  // charcoal background and give machined metal its long highlights.
  panel(s, 1.8, 18, lit(4.6, 4.6, 4.85), [-11, 6, -13], [0, 3, 0]);
  panel(s, 2.5, 16, lit(3.6, 3.65, 3.9), [12.5, 5, -12], [0, 3, 0]);

  // Low bounce off the sweep, warm, very dim.
  panel(s, 28, 10, lit(0.16, 0.14, 0.12), [0, -6.5, 8], [0, 2, 0]);

  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const rt = pmrem.fromScene(s, 0.015, 0.1, 120);
  pmrem.dispose();
  room.geometry.dispose();
  s.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); } });

  return rt.texture;
}
