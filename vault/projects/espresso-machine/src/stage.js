// Studio stage: seamless cove, the practical lights, and the contact term.
//
// The env map does the soft work. These lights exist for the two things an env
// map cannot give: a real cast shadow under the machine, and a hard rim that
// separates a steel product from a dark background.
//
// Everything here is in world units (cm). The subject is 310 x 400 x 330 mm, so
// 31 x 40 x 33 units, and both the cove and the light distances are scaled to it.

import * as THREE from 'three';
import { mm } from './params.js';

export function buildStage(mats, q) {
  const group = new THREE.Group();

  // --- infinity cove --------------------------------------------------------
  // Lathed rather than a flat sweep: a sweep is a finite sheet, and orbiting
  // round the side of one puts its edge in frame against dead black. A cove of
  // revolution has no edge from any azimuth.
  //
  // Subdivided along its whole length, not just round the radius. A floor built
  // as one ring of very long triangles interpolates the light across them and
  // prints its own tessellation as faint diagonals: invisible up close, obvious
  // the moment a narrow crop pulls the camera back.
  const FLOOR = 120, R = 40;
  const prof = [new THREE.Vector2(0.01, 0)];
  for (let i = 1; i <= 26; i++) prof.push(new THREE.Vector2(FLOOR * Math.pow(i / 26, 1.6), 0));
  for (let i = 1; i <= 28; i++) {
    const a = (i / 28) * (Math.PI / 2);
    prof.push(new THREE.Vector2(FLOOR + R * Math.sin(a), R * (1 - Math.cos(a))));
  }
  for (let i = 1; i <= 10; i++) {
    prof.push(new THREE.Vector2(FLOOR + R, R + (230 - R) * (i / 10)));
  }
  const cove = new THREE.Mesh(new THREE.LatheGeometry(prof, 80), mats.backdrop);
  cove.receiveShadow = true;
  group.add(cove);

  // --- lights ---------------------------------------------------------------
  // Key, high and camera-left. Wide penumbra so the cast shadow is soft at its
  // edge and dense underneath, the way a big source behaves.
  const key = new THREE.SpotLight(0xfff4ea, 11500, 0, 0.34, 0.95, 2);
  key.position.set(-68, 104, 72);
  key.target.position.set(0, 18, 4);
  key.castShadow = true;
  key.shadow.mapSize.set(q.shadow, q.shadow);
  key.shadow.camera.near = 30;
  // Far enough to cover the whole cove floor. Too short and the map ends
  // mid-floor, which prints a hard line as soon as the camera pulls back.
  key.shadow.camera.far = 260;
  key.shadow.bias = -0.00018;
  key.shadow.normalBias = 0.42;
  key.shadow.radius = 1.8;
  group.add(key, key.target);

  // Rim from behind-right, cool and hard. Without it a steel machine dissolves
  // into a dark sweep and the silhouette goes with it - and on this object the
  // silhouette IS the identity.
  const rim = new THREE.SpotLight(0xc9d8ff, 11000, 0, 0.68, 0.6, 2);
  rim.position.set(76, 52, -86);
  rim.target.position.set(0, 22, 0);
  group.add(rim, rim.target);

  // Second rim, low and camera-left-behind, catches the bottom edge and the
  // underside of the brow.
  const kick = new THREE.SpotLight(0xffe6d2, 4600, 0, 0.80, 0.7, 2);
  kick.position.set(-64, 16, -62);
  kick.target.position.set(0, 12, 0);
  group.add(kick, kick.target);

  // Background wash: lights the sweep, not the product, so the subject has
  // something to sit against. Aimed past and above it.
  const wash = new THREE.SpotLight(0x93a4c4, 15000, 0, 0.80, 1.0, 2);
  wash.position.set(6, 76, 28);
  wash.target.position.set(0, 34, -74);
  group.add(wash, wash.target);

  // Floor pool, so the machine has a surface under it and the cast shadow has
  // something to fall on. Without this it reads as floating in ink.
  const floor = new THREE.SpotLight(0xbfc6d6, 3800, 0, 0.56, 1.0, 2);
  floor.position.set(-12, 60, 52);
  floor.target.position.set(0, 0, -6);
  group.add(floor, floor.target);

  // Recess fill. The front scoop is a deep cavity that the key cannot reach, and
  // the cup, the group head and the portafilter all live in it. Without this the
  // most interactive part of the machine goes to solid black. Weak, wide, and
  // aimed up into the scoop from low and in front, which is where nothing else
  // in the rig comes from.
  const recess = new THREE.SpotLight(0xd6cec4, 2600, 0, 0.72, 1.0, 2);
  recess.position.set(4, 8, 76);
  recess.target.position.set(2, 20, 0);
  group.add(recess, recess.target);

  return { group, key, rim, kick, wash, floor, recess };
}

// ---------------------------------------------------------------------------
// the contact term
// ---------------------------------------------------------------------------
// GEOMETRIC CONTACT IS NOT PERCEPTUAL CONTACT. This is the open complaint the
// previous project closed on: both products were placed at zero, their world
// bounding boxes measured, min.y subtracted and verified, and the client still
// read them as hovering. With a soft key, a wide penumbra and no occlusion term
// at the touch point, an object that is exactly on the floor still looks like it
// is above it.
//
// So the contact gets PAINTED rather than lit: a small, hard, dark ellipse under
// each foot, plus one much wider and fainter pool under the whole footprint.
// Two scales, because a real contact shadow is both - a dense core within a few
// millimetres of the touch point and a soft ambient darkening beyond it.
//
// Laid at y = 0.02 mm above the floor with depthWrite off, so it never z-fights
// the cove and never occludes anything above it.
export function buildContactShadow(mats, feet, footprint) {
  const g = new THREE.Group();
  g.name = 'contactShadow';

  const disc = (r, opacity, cx, cz, squash = 1) => {
    const m = new THREE.Mesh(new THREE.CircleGeometry(mm(r), 40), mats.contact.clone());
    m.material.opacity = opacity;
    m.rotation.x = -Math.PI / 2;
    m.scale.set(1, 1, squash);
    m.position.set(mm(cx), mm(0.02), mm(cz));
    m.renderOrder = -1;
    g.add(m);
    return m;
  };

  // The wide ambient pool. Faint, and it is NOT what sells the contact - it is
  // what stops the hard cores looking like stickers.
  disc(footprint.r * 1.02, 0.30, footprint.x, footprint.z, footprint.squash);
  disc(footprint.r * 0.74, 0.24, footprint.x, footprint.z, footprint.squash);

  // The hard cores. These are the ones that do the work: dense, and barely wider
  // than the pad above them, so the eye reads a real touch rather than a hover.
  for (const f of feet) {
    disc(f.r * 1.55, 0.30, f.x, f.z);
    disc(f.r * 1.10, 0.55, f.x, f.z);
    disc(f.r * 0.86, 0.72, f.x, f.z);
  }
  return g;
}
