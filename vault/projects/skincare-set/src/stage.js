// Studio stage: seamless cove, the practicals, and the contact term.
//
// The brief is explicit that the set must be shot on a clean minimal neutral
// surface, not a busy flatlay, because the colour-coded family read IS the
// point. So there is no prop, no texture on the sweep, no gradient gel. One warm
// off-white cove and a rig that separates five saturated packs from it.
//
// Everything here is in world units (cm). The largest subject is the bag at
// 285 x 128 x 135 mm, and the tallest is the cleanser at 189 mm, so the cove and
// the light distances are scaled to roughly a 300 mm working envelope.

import * as THREE from 'three';
import { mm } from './params.js';

export function buildStage(mats, q) {
  const group = new THREE.Group();

  // --- infinity cove --------------------------------------------------------
  // Lathed, not a flat sweep: a sweep is a finite sheet and orbiting round the
  // side of one puts its edge in frame against dead black. A cove of revolution
  // has no edge from any azimuth.
  //
  // Subdivided along its whole length. A floor built as one ring of very long
  // triangles interpolates the light across them and prints its own tessellation
  // as faint diagonals - invisible up close, obvious as soon as a 9:16 crop
  // pulls the camera back (studio lesson, 2026-08-03).
  const FLOOR = 105, R = 34;
  const prof = [new THREE.Vector2(0.01, 0)];
  for (let i = 1; i <= 26; i++) prof.push(new THREE.Vector2(FLOOR * Math.pow(i / 26, 1.6), 0));
  for (let i = 1; i <= 28; i++) {
    const a = (i / 28) * (Math.PI / 2);
    prof.push(new THREE.Vector2(FLOOR + R * Math.sin(a), R * (1 - Math.cos(a))));
  }
  for (let i = 1; i <= 10; i++) prof.push(new THREE.Vector2(FLOOR + R, R + (200 - R) * (i / 10)));

  const cove = new THREE.Mesh(new THREE.LatheGeometry(prof, 80), mats.backdrop);
  cove.receiveShadow = true;
  cove.name = 'cove';
  group.add(cove);

  // --- lights ---------------------------------------------------------------
  // Key, high and camera-left, wide penumbra. Five bottles standing in a row all
  // cast onto each other, so the key is placed high enough that the shadows fall
  // BEHIND the row rather than across the neighbouring pack's face.
  const key = new THREE.SpotLight(0xfff6ee, 9200, 0, 0.36, 0.95, 2);
  key.position.set(-52, 96, 62);
  key.target.position.set(0, 8, -4);
  key.castShadow = true;
  key.shadow.mapSize.set(q.shadow, q.shadow);
  key.shadow.camera.near = 24;
  key.shadow.camera.far = 230;
  key.shadow.bias = -0.00016;
  key.shadow.normalBias = 0.34;
  key.shadow.radius = 2.0;
  group.add(key, key.target);

  // Rim from behind-right. Weaker than the metal rig's: on satin plastic a hard
  // rim reads as a white outline rather than as an edge.
  const rim = new THREE.SpotLight(0xd8e4ff, 4200, 0, 0.70, 0.62, 2);
  rim.position.set(64, 46, -72);
  rim.target.position.set(0, 10, 0);
  group.add(rim, rim.target);

  // Low kick from behind-left. Catches the base roll of each bottle, which is
  // what stops the bottom 10 mm going to solid colour with no form in it.
  const kick = new THREE.SpotLight(0xffeeda, 2600, 0, 0.82, 0.7, 2);
  kick.position.set(-56, 13, -52);
  kick.target.position.set(0, 6, 0);
  group.add(kick, kick.target);

  // Background wash. Lights the sweep, not the product, so the subject has
  // something to sit against. Aimed past and above the row.
  const wash = new THREE.SpotLight(0xf0ece4, 11000, 0, 0.82, 1.0, 2);
  wash.position.set(4, 68, 24);
  wash.target.position.set(0, 28, -66);
  group.add(wash, wash.target);

  // Floor pool, so the cast shadows have a lit surface to fall on.
  const floor = new THREE.SpotLight(0xe6e2da, 3000, 0, 0.58, 1.0, 2);
  floor.position.set(-10, 54, 46);
  floor.target.position.set(0, 0, -4);
  group.add(floor, floor.target);

  // Interior fill for the open bag. A structured case's cavity is a deep box
  // that the key cannot reach past its own rim, and the packed-in shot is one of
  // the two hero shots the brief asks for, so this is not optional. Weak, wide,
  // aimed down into the case from high and in front.
  const cavity = new THREE.SpotLight(0xf2ece2, 2200, 0, 0.60, 1.0, 2);
  cavity.position.set(2, 46, 34);
  cavity.target.position.set(0, 2, -2);
  group.add(cavity, cavity.target);

  return { group, key, rim, kick, wash, floor, cavity };
}

// ---------------------------------------------------------------------------
// the contact term
// ---------------------------------------------------------------------------
// GEOMETRIC CONTACT IS NOT PERCEPTUAL CONTACT. Sitting an object at y = 0 and
// asserting min.y = 0 is necessary and is not sufficient: with a soft key and a
// wide penumbra, an object exactly on the floor still reads as hovering. That is
// the open complaint #08 closed on and #12 inherited.
//
// So the contact is PAINTED as well as measured: a dense hard core barely wider
// than the footprint, plus a much wider faint pool. Two scales, because a real
// contact shadow is both.
//
// This set makes the problem worse than #12 had it, in two ways. Five separate
// objects each need their own, and the products stand on a PALE sweep where a
// missing contact shadow is far more obvious than it is on a dark one.
// SCALE THE PAINTED TERM TO THE FOOTPRINT, NOT BEYOND IT. The first version
// spread the widest pool to 2.3x the footprint, which on a 285 mm bag is a
// 612 mm disc: against a PALE sweep that stops being a shadow and becomes a grey
// stain with a visible edge. The cast shadow from the key is what does the soft
// falloff; the painted term exists only to put density in the last few
// millimetres where a soft key physically cannot.
export function buildContactShadow(mats, feet) {
  const g = new THREE.Group();
  g.name = 'contactShadow';

  // A rounded rectangle for a rectangular footprint, a disc for a round one.
  // An ellipse stretched over a 285 x 134 bag misses its corners and overshoots
  // its sides at the same time, and the overshoot is what reads as a halo.
  const patch = (f, k, opacity) => {
    let geo;
    if (f.L) {
      const s = new THREE.Shape();
      const hw = mm(f.L / 2) * k, hd = mm(f.D / 2) * k, r = Math.min(hw, hd) * 0.32;
      s.moveTo(-hw + r, -hd);
      s.lineTo(hw - r, -hd); s.quadraticCurveTo(hw, -hd, hw, -hd + r);
      s.lineTo(hw, hd - r); s.quadraticCurveTo(hw, hd, hw - r, hd);
      s.lineTo(-hw + r, hd); s.quadraticCurveTo(-hw, hd, -hw, hd - r);
      s.lineTo(-hw, -hd + r); s.quadraticCurveTo(-hw, -hd, -hw + r, -hd);
      geo = new THREE.ShapeGeometry(s, 8);
    } else {
      geo = new THREE.CircleGeometry(mm(f.r) * k, 44);
    }
    const m = new THREE.Mesh(geo, mats.contact.clone());
    m.material.opacity = opacity;
    m.rotation.x = -Math.PI / 2;
    m.rotation.z = f.rot || 0;
    if (!f.L) m.scale.set(1, 1, (f.rz || f.r) / f.r);
    m.position.set(mm(f.x), mm(0.02), mm(f.z));
    m.renderOrder = -1;
    g.add(m);
    return m;
  };

  for (const f of feet) {
    // A short falloff, all of it close in. Four rings rather than two, so the
    // gradient is smooth enough that no single ring shows its own edge.
    patch(f, 1.26, 0.07);
    patch(f, 1.13, 0.11);
    patch(f, 1.03, 0.20);
    patch(f, 0.93, 0.30);
  }
  return g;
}
