// All materials are three's own PBR materials. Nothing custom.
//
// A ShaderMaterial writing gl_FragColor skips ACES and output encoding entirely,
// so it clips to white while the PBR parts beside it tone-map normally: two
// rendering pipelines in one frame (studio lesson, 2026-07-31). Nothing in this
// scene needs custom GLSL, so nothing here is custom.
//
// The scalars below are the ones img2threejs extracted from the reference crops
// (.img2threejs/pbr/*, confidence 0.79 to 0.91), tuned only where a rendered
// frame disagreed with the reference. Where a value was moved, the reason is
// stated - "the extractor said so" is evidence, not a verdict.

import * as THREE from 'three';
import { COL } from './params.js';

const rep = (t, x, y) => { const c = t.clone(); c.repeat.set(x, y); c.needsUpdate = true; return c; };

export function buildMaterials(tex) {
  // --- metals ---------------------------------------------------------------
  // THE FINISH CONTRAST IS THE PRODUCT. Brushed body, polished caps, mirror
  // chrome and gloss black are four finishes at similar VALUE, and it is the
  // difference in how each one blurs a reflection that identifies this machine.
  // Render them all at one roughness and it reads as a grey block, which is the
  // exact failure the previous project logged on a two-finish product.

  // Brushed 304. anisotropy is the lever, not the normal map: the local corpus
  // hit for this material (core.pbr-anisotropy, score 9.77) is specifically that
  // a brushed surface stretches its specular ALONG the grain. A stretched normal
  // map alone gives you scratches; anisotropy gives you the elongated highlight
  // that makes the eye read "brushed" before it reads any individual scratch.
  const steelBrushed = new THREE.MeshPhysicalMaterial({
    color: COL.steelBrushed,
    metalness: 1.0, roughness: 0.48,
    anisotropy: 0.78, anisotropyRotation: 0,
    normalMap: rep(tex.brushNormal, 2, 26),
    normalScale: new THREE.Vector2(0.20, 0.20),
    roughnessMap: rep(tex.brushRough, 2, 26),
    envMapIntensity: 0.72,
  });

  // Same alloy, grain running the other way. The change of grain DIRECTION
  // between adjacent panels is a real process tell on a pressed-panel appliance
  // and costs one extra material to buy.
  const steelBrushedCross = steelBrushed.clone();
  steelBrushedCross.anisotropyRotation = Math.PI / 2;
  steelBrushedCross.normalMap = rep(tex.brushNormal, 26, 2);
  steelBrushedCross.roughnessMap = rep(tex.brushRough, 26, 2);

  // Turned and polished: caps, gauge bezel, group collar. Fine concentric
  // turning marks, so a light anisotropy but far smoother than the panels.
  const steelPolished = new THREE.MeshPhysicalMaterial({
    color: COL.steelPolished,
    metalness: 1.0, roughness: 0.19,
    anisotropy: 0.10,
    envMapIntensity: 1.05,
  });

  // Mirror chrome: portafilter, spouts, wand tube. Chrome only reads as chrome
  // when it has something with STRUCTURE to reflect, which is what env.js is for.
  const chrome = new THREE.MeshPhysicalMaterial({
    color: COL.chrome, metalness: 1.0, roughness: 0.055, envMapIntensity: 1.45,
  });

  // --- polymers -------------------------------------------------------------
  // Gloss ABS: brow soffit, cradle, wand knuckle and grip, portafilter handle.
  const blackGloss = new THREE.MeshPhysicalMaterial({
    color: COL.blackGloss, metalness: 0.0, roughness: 0.28,
    clearcoat: 0.80, clearcoatRoughness: 0.12,
    specularIntensity: 1.0,
    normalMap: rep(tex.shellNormal, 10, 10),
    normalScale: new THREE.Vector2(0.10, 0.10),
    envMapIntensity: 1.0,
  });

  // The soffit is a tool's B-side: textured, never polished. Without this the
  // underside of the brow reads as a second exterior surface.
  const blackMatte = new THREE.MeshPhysicalMaterial({
    color: 0x141517, metalness: 0.0, roughness: 0.52,
    normalMap: rep(tex.shellNormal, 16, 16),
    normalScale: new THREE.Vector2(0.28, 0.28),
    envMapIntensity: 0.62,
  });

  const greyMatte = new THREE.MeshPhysicalMaterial({
    color: COL.greyMatte, metalness: 0.0, roughness: 0.62,
    clearcoat: 0.10, clearcoatRoughness: 0.7,
    normalMap: rep(tex.shellNormal, 12, 12),
    normalScale: new THREE.Vector2(0.20, 0.20),
    envMapIntensity: 0.70,
  });

  // Moulded rubber feet. specularIntensity is the lever that separates rubber
  // from plastic: roughness controls how BLURRED a reflection is, specular
  // intensity controls how MUCH there is, and a too-bright reflection reads as
  // hard however blurred it is. No clearcoat - moulded rubber has no coating.
  const rubber = new THREE.MeshPhysicalMaterial({
    color: 0x1a1a1c, metalness: 0.0, roughness: 0.88,
    clearcoat: 0.0, specularIntensity: 0.28,
    sheen: 0.45, sheenColor: new THREE.Color(0x8a8078), sheenRoughness: 0.95,
    envMapIntensity: 0.35,
  });

  // Smoked polycarbonate: the hopper. Thin wall, so a low thickness.
  const smokedThin = new THREE.MeshPhysicalMaterial({
    color: 0x4a4e55, metalness: 0.0, roughness: 0.12,
    transmission: 0.62, ior: 1.585, thickness: 1.2,
    envMapIntensity: 1.10, side: THREE.DoubleSide,
  });

  // Same polymer, tank wall. ABSORPTION MUST MATCH GEOMETRY THICKNESS: the same
  // material cannot serve a 3 mm hopper wall and a 100 mm tank of water. Thin
  // stock barely absorbs and renders nearly clear; give the thick part its own
  // denser material (studio lesson, Kilbride 2026-07-25).
  const smokedThick = smokedThin.clone();
  smokedThick.thickness = 9.0;
  smokedThick.transmission = 0.60;
  smokedThick.color = new THREE.Color(0x24262a);

  // --- instruments ----------------------------------------------------------
  const dialFace = new THREE.MeshStandardMaterial({
    color: 0xffffff,              // the map carries the colour
    map: tex.gaugeDial,
    roughness: 0.68, metalness: 0.0, envMapIntensity: 0.40,
  });

  const dialGlass = new THREE.MeshPhysicalMaterial({
    color: 0xffffff, metalness: 0.0, roughness: 0.04,
    transmission: 0.94, ior: 1.5, thickness: 1.2,
    envMapIntensity: 1.2,
  });

  const needle = new THREE.MeshStandardMaterial({
    color: COL.dialRed, roughness: 0.42, metalness: 0.0, envMapIntensity: 0.5,
  });

  // Indicator lenses. The colour stays dark so the unlit state reads as a real
  // diffuser window rather than a painted dot; emissive carries the glow.
  const lensOff = () => new THREE.MeshStandardMaterial({
    color: 0x15171b, emissive: new THREE.Color(0xbfd4ff),
    emissiveIntensity: 0.0, roughness: 0.22, metalness: 0.0,
  });

  // --- consumables ----------------------------------------------------------
  const bean = new THREE.MeshPhysicalMaterial({
    color: COL.bean, metalness: 0.0, roughness: 0.46,
    sheen: 0.35, sheenColor: new THREE.Color(0x6b4326), sheenRoughness: 0.6,
    envMapIntensity: 0.5,
  });

  const grounds = new THREE.MeshStandardMaterial({
    color: 0x4a2c14, roughness: 0.94, metalness: 0.0,
    normalMap: rep(tex.groundsNormal, 3, 3),
    normalScale: new THREE.Vector2(0.9, 0.9),
    envMapIntensity: 0.35,
  });

  // Espresso in the cup. Thick stock, so it absorbs hard and reads near-black at
  // the base with the colour showing only at the meniscus.
  const espresso = new THREE.MeshPhysicalMaterial({
    color: 0x1c0c05, metalness: 0.0, roughness: 0.30,
    transmission: 0.0,
    envMapIntensity: 0.55,
  });

  // The STREAM is the same liquid at a tenth of the thickness. Giving it the
  // cup's absorption renders a 3 mm stream almost clear, which is the exact
  // mistake logged on the whiskey pour: a thin liquid needs its own denser
  // material or it disappears against the machine behind it.
  const stream = new THREE.MeshPhysicalMaterial({
    color: 0x2b1408, metalness: 0.0, roughness: 0.24,
    transmission: 0.0,
    envMapIntensity: 0.9,
  });

  // Crema is FAR lighter than the liquid under it, and that contrast is the
  // whole tell that the shot is real rather than a brown disc.
  const crema = new THREE.MeshPhysicalMaterial({
    color: COL.crema, metalness: 0.0, roughness: 0.62,
    sheen: 0.5, sheenColor: new THREE.Color(0xd8a066), sheenRoughness: 0.5,
    normalMap: rep(tex.cremaNormal, 1, 1),
    normalScale: new THREE.Vector2(0.35, 0.35),
    envMapIntensity: 0.55,
  });

  const glass = new THREE.MeshPhysicalMaterial({
    color: COL.glass, metalness: 0.0, roughness: 0.03,
    transmission: 0.95, ior: 1.52, thickness: 2.4,
    envMapIntensity: 1.2, side: THREE.DoubleSide,
  });

  // Steam. Not reference-derived and labelled as such in the spec: nothing in the
  // reference set is steaming, so this is authored from behaviour rather than
  // from pixels. depthWrite off so overlapping puffs blend instead of z-fighting.
  const steam = new THREE.MeshBasicMaterial({
    color: 0xf2f5f8, transparent: true, opacity: 0.62,
    alphaMap: tex.puff,
    depthWrite: false, blending: THREE.NormalBlending,
  });

  // --- misc -----------------------------------------------------------------
  const cavity = new THREE.MeshStandardMaterial({
    color: COL.cavity, roughness: 0.95, metalness: 0.0, envMapIntensity: 0.12,
  });

  // Seen from inside a bore. BackSide, so the near cap is culled and the eye
  // looks down a real barrel instead of at a solid plug. Do NOT mirror geometry
  // to get this: scale(1,1,-1) reflects about the origin and the barrel jumps to
  // the far side of the part.
  const bore = new THREE.MeshPhysicalMaterial({
    color: 0x8d9096, metalness: 1.0, roughness: 0.36,
    side: THREE.BackSide, envMapIntensity: 0.3,
  });

  const orange = new THREE.MeshPhysicalMaterial({
    color: COL.primary, roughness: 0.46, metalness: 0.0,
    clearcoat: 0.3, clearcoatRoughness: 0.4, envMapIntensity: 0.85,
  });

  // DoubleSide because the camera lives inside the cove and its winding is
  // whatever the lathe produced. There is nothing outside it to cost us.
  const backdrop = new THREE.MeshPhysicalMaterial({
    color: COL.backdrop, roughness: 0.58, metalness: 0.0,
    envMapIntensity: 0.5, side: THREE.DoubleSide,
  });

  // The contact term. A dark, tight, unlit disc laid on the floor right under
  // the feet. Geometric contact is NOT perceptual contact - the previous project
  // sat both products on the floor by measurement, verified min.y = 0, and the
  // client still read them as floating. A soft key with a wide penumbra simply
  // cannot make a hard contact edge, so the contact gets painted deliberately.
  const contact = new THREE.MeshBasicMaterial({
    color: 0x000000, transparent: true, opacity: 0.82,
    depthWrite: false, blending: THREE.NormalBlending,
  });

  return {
    steelBrushed, steelBrushedCross, steelPolished, chrome,
    blackGloss, blackMatte, greyMatte, rubber,
    smokedThin, smokedThick,
    dialFace, dialGlass, needle, lensOff,
    bean, grounds, espresso, stream, crema, glass, steam,
    cavity, bore, orange, backdrop, contact,
  };
}
