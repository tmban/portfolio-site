// Built-in PBR only. No custom GLSL anywhere in this project: a ShaderMaterial
// writing gl_FragColor skips ACES entirely and everything it touches stops
// matching the rest of the frame (studio lesson, #12).
//
// The material read this project has to get right is SATIN INJECTION-MOULDED
// PLASTIC, and the specific trap is that it sits between two things that are
// easy to hit and wrong:
//
//   too glossy  -> reads as PET, like a drinks bottle. Wrong category entirely.
//   too rough   -> reads as chalk or as rubber.
//
// The lever is specularIntensity, not roughness. Roughness controls how BLURRED
// a reflection is; specularIntensity controls how MUCH of one there is, and a
// too-bright reflection reads as hard however blurred it is (studio lesson,
// 2026-08-03, from an earbud tip that read as metal at roughness 0.68).

import * as THREE from 'three';
import * as TEX from './textures.js';

export function buildMaterials(env, q) {
  const packR = TEX.packRough();
  const leatherN = TEX.leatherNormal(q.shadow >= 2048 ? 1024 : 512);
  const leatherR = TEX.leatherRough();
  const goldR = TEX.goldRough();
  const linerN = TEX.linerNormal();

  const M = {};

  // The pack shell. One instance per product, because each carries its own
  // wrapped label; this is the shared recipe they are all cloned from.
  M.packBase = new THREE.MeshPhysicalMaterial({
    roughness: 0.44,
    roughnessMap: packR,
    metalness: 0.0,
    // Satin, not gloss. The whole family reads flat and matte in the reference
    // and this is the number that decides it.
    specularIntensity: 0.46,
    clearcoat: 0.0,
    envMapIntensity: 0.72,
    envMap: env,
  });

  // Caps, pumps, actuators. Very slightly glossier than the bottle bodies, which
  // is true of real packaging: the closure is a different resin and a different
  // tool finish from the bottle, and that small difference is a real tell.
  M.closureBase = new THREE.MeshPhysicalMaterial({
    roughness: 0.36,
    roughnessMap: packR,
    metalness: 0.0,
    specularIntensity: 0.58,
    envMapIntensity: 0.80,
    envMap: env,
  });

  // The dropper's pipette. Real glass, so real transmission - and it is a thin
  // rod, which is the one shape where transmission is cheap and reads well.
  M.glass = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    roughness: 0.06,
    metalness: 0.0,
    transmission: 0.94,
    thickness: 2.2,
    ior: 1.46,
    envMapIntensity: 1.0,
    envMap: env,
  });

  // The serum inside the pipette, and the cream in the jar. OPAQUE, deliberately:
  // an object with transmission > 0 is excluded from the buffer other
  // transmissive objects refract, so a transmissive liquid inside transmissive
  // glass is invisible to that glass (studio lesson, #12).
  M.fluid = new THREE.MeshPhysicalMaterial({
    roughness: 0.22, metalness: 0.0, specularIntensity: 0.9,
    envMapIntensity: 0.9, envMap: env,
  });

  // Cream in the jar. Thick, matte, slightly waxy.
  M.cream = new THREE.MeshPhysicalMaterial({
    color: 0xfbf6ef, roughness: 0.62, metalness: 0.0,
    specularIntensity: 0.38, sheen: 0.5, sheenRoughness: 0.8,
    sheenColor: new THREE.Color(0xfff6ea),
    envMapIntensity: 0.55, envMap: env,
  });

  // Silicone applicator tip on the SPF. Moulded rubber has NO coating, so no
  // clearcoat, low specularIntensity, low env, and a broad sheen supplies the
  // soft grazing-angle glow. This is the exact recipe the earbud tip needed.
  M.silicone = new THREE.MeshPhysicalMaterial({
    roughness: 0.72, metalness: 0.0,
    specularIntensity: 0.30,
    clearcoat: 0.0,
    sheen: 0.9, sheenRoughness: 0.85,
    envMapIntensity: 0.40, envMap: env,
  });

  // The spatula. A slightly pearlised white plastic, glossier than the packs.
  M.spatula = new THREE.MeshPhysicalMaterial({
    color: 0xf3f1ec, roughness: 0.26, metalness: 0.0,
    specularIntensity: 0.72, clearcoat: 0.25, clearcoatRoughness: 0.3,
    envMapIntensity: 0.9, envMap: env,
  });

  // --- the bag --------------------------------------------------------------
  // MATTE leather-look, explicitly not patent. That means low env, real grain,
  // and a sheen term rather than a specular highlight - a matte leather catches
  // light along its grain, it does not mirror a softbox.
  M.leather = new THREE.MeshPhysicalMaterial({
    // BLACK, not brown. Every bag reference in the set is black leather; the
    // build had drifted to a warm dark brown (0x38322c) while chasing form
    // legibility on a dark material.
    //
    // 0x16161a rather than pure black: real black leather is a very dark neutral
    // with a faint cool cast, and a 0x000000 base colour cannot show form at all
    // because there is nothing for the diffuse term to modulate - it would rely
    // entirely on the sheen and read as a hole.
    color: 0x16161a,
    roughness: 0.76,
    roughnessMap: leatherR,
    normalMap: leatherN,
    normalScale: new THREE.Vector2(0.42, 0.42),
    metalness: 0.0,
    specularIntensity: 0.34,
    sheen: 0.95, sheenRoughness: 0.80,
    // The sheen carries ALL of the form on a near-black hide, so it is warmer
    // and stronger than the base colour would suggest - that grazing-angle lift
    // is what stops black leather reading as a silhouette with no surface.
    sheenColor: new THREE.Color(0x6d6459),
    envMapIntensity: 0.62,
    envMap: env,
  });
  // TEXTURE REPEAT IS DERIVED, NOT GUESSED. sweepMorph writes uv in CENTIMETRES
  // of real arc length, so a repeat of 1 means one tile per cm and the bag's
  // 812 mm perimeter carries 81 tiles. At repeat 9 that was 730 tiles - each
  // pebble about 24 microns - and the grain resolved to flat grey mush, which
  // reads as "the leather material is wrong" rather than as a mapping error.
  //
  // tile(T) puts one texture tile every T millimetres.
  const tile = (T) => 10 / T;
  const GRAIN_MM = 50;     // 46 pebbles across a tile -> ~1.1 mm per pebble
  M.leather.normalMap.repeat.set(tile(GRAIN_MM), tile(GRAIN_MM));
  M.leather.roughnessMap.repeat.set(tile(240), tile(240));

  // Same hide, used on the pull tab and the zip end-stops, so the bag's parts
  // agree. Cloned rather than shared so the tab can carry a different repeat.
  M.leatherSmall = M.leather.clone();
  M.leatherSmall.normalMap = leatherN.clone();
  M.leatherSmall.normalMap.needsUpdate = true;
  M.leatherSmall.normalMap.wrapS = M.leatherSmall.normalMap.wrapT = THREE.RepeatWrapping;
  M.leatherSmall.normalMap.repeat.set(tile(GRAIN_MM), tile(GRAIN_MM));

  // Gold zip hardware. Real metal, so the base colour only tints the reflection
  // and the value comes almost entirely from the environment - which is exactly
  // why env.js is built out of bright rectangles with dark gaps rather than a
  // gradient. Anisotropy is what makes it read as drawn wire rather than paint.
  M.gold = new THREE.MeshPhysicalMaterial({
    color: 0xd9ac59,
    roughness: 0.28,
    roughnessMap: goldR,
    metalness: 1.0,
    anisotropy: 0.55,
    anisotropyRotation: Math.PI / 2,
    envMapIntensity: 1.25,
    envMap: env,
  });
  M.gold.roughnessMap.repeat.set(tile(60), tile(6));

  // The zip tape. A tight woven polyester, darker than the leather so the gold
  // teeth have something to sit against.
  M.tape = new THREE.MeshPhysicalMaterial({
    color: 0x17150f, roughness: 0.88, metalness: 0.0,
    specularIntensity: 0.25,
    sheen: 0.4, sheenRoughness: 0.9,
    envMapIntensity: 0.3, envMap: env,
  });

  // Pale lining. The open bag is a cavity and without a bright interior it
  // renders as a black hole with products floating in it.
  M.liner = new THREE.MeshPhysicalMaterial({
    color: 0xb6ad9f, roughness: 0.86, metalness: 0.0,
    normalMap: linerN,
    normalScale: new THREE.Vector2(0.4, 0.4),
    specularIntensity: 0.3,
    sheen: 0.6, sheenRoughness: 0.85,
    envMapIntensity: 0.38,
    side: THREE.DoubleSide,
    envMap: env,
  });
  M.liner.normalMap.repeat.set(tile(70), tile(70));

  // Folding-carton board. Uncoated, so matte and almost specular-free - the one
  // material in the scene with LESS shine than the satin packs, which is what
  // makes a boxed-and-unboxed pair read as two different substrates rather than
  // as the same plastic in two shapes. Sheen supplies the fibre's soft
  // grazing-angle lift.
  M.board = new THREE.MeshPhysicalMaterial({
    roughness: 0.88,
    roughnessMap: packR,
    metalness: 0.0,
    specularIntensity: 0.20,
    clearcoat: 0.0,
    sheen: 0.45, sheenRoughness: 0.9,
    sheenColor: new THREE.Color(0xffffff),
    envMapIntensity: 0.55,
    envMap: env,
  });

  // --- stage ----------------------------------------------------------------
  // The brief is explicit: clean, minimal, neutral, must not compete with the
  // colour-coded family. So a warm off-white sweep, nothing else.
  // DoubleSide is LOAD-BEARING. The cove is a lathe of revolution and its faces
  // point outward, so the camera - which is inside it - sees back faces and a
  // FrontSide material renders the entire background as the page behind the
  // canvas. It reads exactly like "the lights are too dim" and it is not; every
  // surface-orientation bug looks like a lighting bug and the fix you reach for
  // first is always a light (studio lesson, 2026-08-03). Cost one render.
  M.backdrop = new THREE.MeshPhysicalMaterial({
    color: 0xdfdbd4, roughness: 0.96, metalness: 0.0,
    specularIntensity: 0.18, envMapIntensity: 0.34, envMap: env,
    side: THREE.DoubleSide,
  });

  M.contact = new THREE.MeshBasicMaterial({
    color: 0x000000, transparent: true, opacity: 0.4, depthWrite: false,
  });

  // Flat white, unlit, for the silhouette gate. Nothing about the lighting or
  // the materials may leak into a silhouette measurement or the gate stops
  // measuring shape.
  M.gate = new THREE.MeshBasicMaterial({ color: 0xffffff });

  M._maps = { packR, leatherN, leatherR, goldR, linerN };
  return M;
}

// Per-product pack material: the shared satin recipe plus this product's own
// wrapped label. Colour comes entirely from the map, because on a real pack the
// colour IS the print.
export function packMaterial(M, tex) {
  const m = M.packBase.clone();
  m.map = tex;
  m.color = new THREE.Color(0xffffff);
  m.roughnessMap = M._maps.packR;
  return m;
}

export function closureMaterial(M, hex) {
  const m = M.closureBase.clone();
  m.color = new THREE.Color(hex);
  m.roughnessMap = M._maps.packR;
  return m;
}
