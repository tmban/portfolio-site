// A procedural product-photography studio, prefiltered into an env map.
//
// Carried over from #12 and RETUNED, because that rig was built for full-metal
// brushed steel and this set is matte plastic on a pale sweep. The lesson that
// forced the retune runs the other way here: a rig tuned for a dark plastic
// product blows a full-metal one to white, and a rig tuned for full metal
// leaves matte plastic muddy and kills the sweep.
//
// What changed and why:
//   - the room shell is lifted off near-black. Matte plastic has almost no
//     specular return, so nearly all of its value comes from broad ambient
//     light; a black room renders five saturated packs as five dark packs.
//   - the two hard rim strips are dropped to about a third. They existed to give
//     machined metal its long highlights. On satin plastic at specularIntensity
//     0.46 they only produce a hot white edge that reads as a render artifact.
//   - one large low-angle bounce is added. It is what fills the underside of a
//     bottle standing on a pale surface, and its absence is why procedural
//     product shots look like the object is on black glass.
//
// The gold zip hardware is the one full-metal thing in the scene, and it is the
// reason the bright rectangles with dark gaps between them stay: chrome only
// reads as chrome when it has something with STRUCTURE to reflect.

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

  // Room shell. Lifted well off black - see the note above.
  const room = new THREE.Mesh(
    new THREE.BoxGeometry(46, 30, 46),
    new THREE.MeshBasicMaterial({
      color: new THREE.Color().setRGB(0.115, 0.113, 0.108), side: THREE.BackSide,
    })
  );
  s.add(room);

  // Key: one big soft source high and camera-left, broad enough to wrap a
  // 190 mm bottle without punching a hot spot into its shoulder.
  panel(s, 24, 17, lit(2.05, 2.02, 1.96), [-13, 13, 11], [0, 0, 0]);

  // Overhead strip. The streak that runs down a cap crown and tells the eye the
  // top is domed rather than flat. On this set it is doing that job for five
  // different closures, so it is long.
  panel(s, 34, 5.4, lit(1.40, 1.41, 1.45), [1.5, 15.5, 1.0], [1.5, 0, 1.0]);

  // Tall narrow slab close in on the key side. Its angular falloff across the
  // width of a pack is what gives a flat saturated colour a gradient to read
  // curvature from - without it a rounded-rect bottle renders as a flat card.
  panel(s, 5.6, 21, lit(1.62, 1.60, 1.55), [-9.5, 7, 7.5], [0, 4, 0]);

  // Second overhead strip, offset. Two separated streaks are what make a large
  // flat surface read as reflective rather than as painted.
  panel(s, 26, 3.0, lit(1.12, 1.13, 1.18), [-4, 15, -6], [-4, 0, -6]);

  // Cool fill, camera-right. Stronger than the metal rig's, because the shadow
  // side of a matte pack has nothing else to lift it.
  panel(s, 20, 15, lit(0.52, 0.56, 0.66), [15, 5, 9], [0, 0, 0]);

  // Rim strips, at about a third of the metal rig's level. Still present - the
  // gold zip needs them - but no longer able to white-edge a plastic bottle.
  panel(s, 2.0, 18, lit(1.55, 1.55, 1.66), [-11, 6, -13], [0, 3, 0]);
  panel(s, 2.6, 16, lit(1.25, 1.27, 1.38), [12.5, 5, -12], [0, 3, 0]);

  // The low bounce off the sweep. Broad, warm, and the thing that stops a pale
  // set from looking like it is standing on black glass.
  panel(s, 34, 13, lit(0.60, 0.575, 0.535), [0, -6.0, 6], [0, 3, 0]);

  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const rt = pmrem.fromScene(s, 0.015, 0.1, 120);
  pmrem.dispose();
  room.geometry.dispose();
  s.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); } });

  return rt.texture;
}
