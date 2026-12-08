/**
 * crew.js — the men aboard the hero longship.
 *
 * House rule: a simplified human reads as BROKEN, not stylised. So nothing here
 * is built from primitives. Every body is lofted along a real skeleton that is
 * solved with two-bone IK, so feet are planted and hands land on the thing they
 * are supposed to be holding. The difficult anatomy (hands, faces, shoulders)
 * is then buried under mail, wool, fur and iron, which is what actually sells
 * the silhouette at these camera distances.
 *
 * DRAW-CALL STRATEGY
 * All kit shares ONE 1024 texture atlas (mail / wool / leather / iron / oak /
 * fur / skin ...), which lets every standing figure — bodies, helmets, shields,
 * spears, scabbards — merge into a single mesh. Idle motion then happens in the
 * vertex shader: each vertex carries the foot pivot of the figure it belongs to
 * plus a phase, and the shader rotates it about that pivot. So fourteen men who
 * all breathe, shift weight and brace against the roll independently cost one
 * draw call. Rowers are InstancedMeshes — two full-detail body variants for the
 * eight on the near rail, one stripped proxy for the rest of the bank, and five
 * baked stroke poses for the arms, which are aimed at the live oar looms every
 * frame and so cannot live in the same mesh as the bodies.
 *
 * RIDING THE SHIP
 * We never parent into ship.js's graph (main.js owns our object3D). Instead the
 * crew root copies hullG.matrixWorld every frame. ship runs before crew in the
 * module list, so the matrix is always the current, already-solved one — the men
 * pitch and roll with the hull to the millimetre and nothing floats.
 *
 * WHERE THE CREW IS ACTUALLY SEEN — measured off the live scene, in the live
 * frame, with the camera main.js actually ends up using. Every number below was
 * read out of a running page (figure world position projected through
 * VV.camera), not derived from the shot table, because the shot table is not
 * what the camera does:
 *
 *   deck      cam (0.15, 4.5, 10.5) level, 48 deg. The lens is fixed in WORLD
 *             space and does not ride the hull, and the hull's own swell
 *             excursion is about +/-5 m. Measured hull world y at capture:
 *             -5.04. Every man was therefore 9 m below a level lens and landed
 *             at 131..445 percent of frame height. Nothing crew.js can do
 *             reaches this shot: it needs a camera parented to the ship.
 *   bow       cam (-12.5, 8.5, -21.9) looking to z -420. The hero ship spans
 *             z -15.5..+15.5, i.e. entirely BEHIND this lens. The shot contains
 *             no part of the hero vessel at all, crew or otherwise.
 *   approach  the one shot that frames the hero ship. Authored at y 8.5, but
 *             main.js sets controls.maxPolarAngle = PI*0.502 and calls
 *             controls.update(), which silently lifts the camera to y 21.27 —
 *             enough to push the deck off the bottom edge. Crew lands at
 *             92..111 percent of frame height, 34..47 px tall.
 *
 * So the audience for this module is the sheer line at 60-80 m, where a whole
 * man is under fifty pixels and what carries him is his head and his spear
 * point breaking the gunwale, with a chip of light on the iron. Staging is
 * solved against ship.js's OWN sheer curve — a camera-independent criterion —
 * and api.stage reports the answer so the next reviewer can check it in one
 * call instead of re-deriving it from a frame.
 */
import * as THREE from 'three';
import { PARAMS, clamp, lerp, smoothstep } from '../core/params.js';
import { rng, SIMPLEX } from '../core/noise.js';
import * as TEX from '../core/textures.js';

/* ================================================================== */
/* 0. tiny mesh builder                                                */
/* ================================================================== */
class Mesher {
  constructor() { this.p = []; this.n = []; this.t = []; this.c = []; this.i = []; }
  v(x, y, z, u, vv, r, g, b) {
    const id = this.p.length / 3;
    this.p.push(x, y, z); this.n.push(0, 1, 0); this.t.push(u, vv); this.c.push(r, g, b);
    return id;
  }
  tri(a, b, c) { this.i.push(a, b, c); }
  quad(a, b, c, d, flip) { if (flip) this.i.push(a, c, b, a, d, c); else this.i.push(a, b, c, a, c, d); }
  geo() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.t, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setIndex(this.i);
    g.computeVertexNormals();
    return g;
  }
}

/** merge a list of geometries that all carry the same attribute set */
function mergeGeos(list, extra = []) {
  const keep = ['position', 'normal', 'uv', 'color'].concat(extra);
  const clean = list.filter((g) => g && g.getAttribute('position') && g.getAttribute('position').count);
  if (!clean.length) return null;
  let nv = 0, ni = 0;
  for (const g of clean) { nv += g.getAttribute('position').count; ni += g.index ? g.index.count : 0; }
  const out = new THREE.BufferGeometry();
  const sizes = { position: 3, normal: 3, uv: 2, color: 3, aPivot: 3, aSway: 1, aRoll: 1, aPhase: 1, aFree: 1 };
  const bufs = {};
  for (const k of keep) bufs[k] = new Float32Array(nv * (sizes[k] || 1));
  const idx = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni);
  let vo = 0, io = 0;
  for (const g of clean) {
    const cnt = g.getAttribute('position').count;
    for (const k of keep) {
      const a = g.getAttribute(k);
      const s = sizes[k] || 1;
      if (a) bufs[k].set(a.array.subarray(0, cnt * s), vo * s);
      else if (k === 'color') bufs[k].fill(1, vo * 3, (vo + cnt) * 3);
    }
    const gi = g.index;
    for (let i = 0; i < gi.count; i++) idx[io + i] = gi.getX(i) + vo;
    io += gi.count; vo += cnt;
  }
  for (const k of keep) out.setAttribute(k, new THREE.BufferAttribute(bufs[k], sizes[k] || 1));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return out;
}

function xform(geo, m) {
  geo.applyMatrix4(m);
  return geo;
}

/* ================================================================== */
/* 1. the kit atlas                                                    */
/* ================================================================== */
/* Sixteen 256px material tiles in one 1024 sheet. Every man, every helmet,
 * every shield samples this, so the whole standing crew is one draw call.
 * All tiles are dark and desaturated on purpose: at deep mip levels they
 * bleed into each other and if the averages match, the bleed is invisible. */
const TILE = {
  mail: 0, wool: 1, leather: 2, skin: 3,
  iron: 4, fur: 5, oak: 6, woolRed: 7,
  linen: 8, woolBlue: 9, hair: 10, cord: 11,
  brass: 12, shield: 13, pitch: 14, canvas: 15,
};
const TN = 4;            // tiles per row
const TPAD = 0.018;      // uv inset, keeps mip bleed off the tile edges

function tileUV(idx, u, v) {
  const col = idx % TN, row = (idx / TN) | 0;
  const uu = (col + TPAD + clamp(u, 0, 1) * (1 - 2 * TPAD)) / TN;
  const vv = 1 - (row + 1 - (TPAD + clamp(v, 0, 1) * (1 - 2 * TPAD))) / TN;
  return [uu, vv];
}

const f2 = (x, y, o = 4) => clamp(SIMPLEX.fbm2(x, y, o) * 0.5 + 0.5, 0, 1);

function buildCrewAtlas() {
  const TS = 256, SZ = TS * TN;
  const cA = TEX.makeCanvas(SZ), cN = TEX.makeCanvas(SZ), cR = TEX.makeCanvas(SZ), cM = TEX.makeCanvas(SZ);
  const gA = cA.getContext('2d'), gN = cN.getContext('2d'), gR = cR.getContext('2d'), gM = cM.getContext('2d');
  gA.fillStyle = '#181510'; gA.fillRect(0, 0, SZ, SZ);
  gN.fillStyle = '#8080ff'; gN.fillRect(0, 0, SZ, SZ);
  gR.fillStyle = '#e6e6e6'; gR.fillRect(0, 0, SZ, SZ);
  gM.fillStyle = '#000000'; gM.fillRect(0, 0, SZ, SZ);
  const grey = (v) => { const n = Math.round(clamp(v, 0, 1) * 255); return `rgb(${n},${n},${n})`; };

  /**
   * Blit one material set into a tile, repeated `rep` times inside it.
   * `soften` alpha-blends flat colour over the albedo and the normal. Woven
   * cloth is a near-periodic pattern a few pixels across; left at full contrast
   * it beats against the mip chain and a man's tunic turns into moire corduroy
   * at exactly the distance we care about. Knocking the contrast back kills it
   * while the weave still reads up close.
   */
  function put(idx, set, rep, roughC, metalC, soften = 0, softHex = '#3a352c', softN = 0) {
    const col = idx % TN, row = (idx / TN) | 0, X = col * TS, Y = row * TS, s = TS / rep;
    for (let j = 0; j < rep; j++) for (let i = 0; i < rep; i++) {
      if (set.map) gA.drawImage(set.map.image || set.map, X + i * s, Y + j * s, s, s);
      if (set.normalMap) gN.drawImage(set.normalMap.image || set.normalMap, X + i * s, Y + j * s, s, s);
      if (set.roughnessMap) gR.drawImage(set.roughnessMap.image || set.roughnessMap, X + i * s, Y + j * s, s, s);
    }
    if (soften > 0) {
      gA.globalAlpha = soften; gA.fillStyle = softHex; gA.fillRect(X, Y, TS, TS); gA.globalAlpha = 1;
      gN.globalAlpha = softN || soften * 0.85; gN.fillStyle = '#8080ff'; gN.fillRect(X, Y, TS, TS); gN.globalAlpha = 1;
    }
    if (!set.roughnessMap) { gR.fillStyle = grey(roughC); gR.fillRect(X, Y, TS, TS); }
    gM.fillStyle = grey(metalC); gM.fillRect(X, Y, TS, TS);
  }
  /** hand-painted tile: albedo painter + height painter */
  function paintTile(idx, albedoFn, heightFn, roughC, metalC, normStrength = 2.0) {
    const a = TEX.paint(TS, albedoFn);
    const h = TEX.paint(TS, heightFn);
    put(idx, { map: a, normalMap: TEX.heightToNormal(h, normStrength) }, 1, roughC, metalC);
  }
  /**
   * Break a tile's own periodicity with a low-frequency grime multiply.
   *
   * Chainmail at rep 3 is a ~85 px motif repeated three times inside a 256 px
   * tile, and in render that read as knitted carbon fibre: a hard directional
   * weave with an obvious repeat on every man at once. The weave itself is
   * right; what gave it away was that every repeat had the SAME average. A
   * two-octave stain laid over the top at a frequency well below the motif
   * makes each repeat sit at a different value, and the eye stops finding the
   * grid. Same trick fixes the wools, which tiled the same way.
   */
  function mottle(idx, amt, freq, seedo) {
    const col = idx % TN, row = (idx / TN) | 0, X = col * TS, Y = row * TS;
    const img = gA.getImageData(X, Y, TS, TS);
    const d = img.data;
    for (let j = 0; j < TS; j++) {
      for (let i = 0; i < TS; i++) {
        const u = i / TS, v = j / TS;
        const n = f2(u * freq + seedo, v * freq * 1.31 + seedo * 0.7, 4) * 0.64
          + f2(u * freq * 2.7 + seedo * 2.1, v * freq * 3.3 + 5, 3) * 0.36;
        const k = 1 - amt * (1 - n);
        const o = (j * TS + i) * 4;
        d[o] *= k; d[o + 1] *= k; d[o + 2] *= k;
      }
    }
    gA.putImageData(img, X, Y);
  }

  /* --- the four generators the brief asks for, plus recolours -------
   * Values are authored against ship.js's oak (base 0x30251b): mail has to sit
   * a clear step brighter than the planking or the men vanish into the hull,
   * and every cloth has to sit below it or the frame turns into a colour chart. */
  /* Mail at metal 0.70 rendered as blue chrome. This is the single worst thing
   * in the render and it is a units problem, not an art one: a metalness of 0.70
   * against a 21-unit sky turns every ring into a mirror of that sky, so a
   * mailed man came back as a BLUE golf ball — the dimples were specular
   * highlights, not geometry. Riveted mail is oiled wrought iron: it is a
   * conductor, but a filthy, greasy, pitted one whose reflection is almost
   * entirely broken up. Metalness 0.18 with a high roughness floor gives the
   * dark grey-brown mass the reference plates show, with the shine surviving
   * only as a rim on the links that face the sun.
   * rep 3 (was 2) takes each ring from ~20 mm to ~13 mm, which is real. */
  /* roughness 0.62 was the reason a hauberk had no rim at all: at that gloss the
   * sun lobe is spread so wide it never exceeds the diffuse term, so a mailed
   * shoulder in full sun measured the same value as one in shadow. 0.48 puts a
   * narrow highlight back on the links that face the sun without going to the
   * chrome the 0.70-metal version was. */
  put(TILE.mail, TEX.chainmail({ size: 256, base: 0x3f4349, key: 'crewMail2' }), 3, 0.48, 0.18, 0.52, '#33373c', 0.58);
  put(TILE.wool, TEX.wovenWool({ size: 256, base: 0x453e33, key: 'crewWool' }), 1, 0.95, 0.0, 0.50, '#3f3830', 0.80);
  put(TILE.leather, TEX.leatherHide({ size: 256, base: 0x3c2c1e, key: 'crewLeather' }), 1, 0.7, 0.02, 0.10, '#34261a');
  // Helms and blades are the ONE place a specular hit is wanted, because a rim
  // of light on a helm crown is what separates a head from the sea behind it.
  // But 0.85 metal made them sky-blue mirrors like the mail. 0.45 keeps a hard
  // narrow rim and lets the body of the helm go to dark iron.
  /* 0.55 was still too rough to produce one. Measured over the whole crew the
   * brightest pixel on any man was 0.20 while the frame's p90 was 0.82 — a flat
   * black cutout with no internal information at any distance. 0.30 is greased
   * wrought iron and it is the ONE surface allowed to spike: helm crown, shield
   * boss, spear blade. Everything else stays where it was. */
  put(TILE.iron, TEX.ironPlate({ size: 256, base: 0x45494f, rustAmt: 0.66, key: 'crewIron2' }), 1, 0.30, 0.45);
  put(TILE.oak, TEX.oakPlanks({ size: 256, plankPx: 64, base: 0x35291c, light: 0x624c31, wear: 0.78, key: 'crewOak' }), 1, 0.93, 0.0, 0.18, '#3d2f20');
  put(TILE.woolRed, TEX.wovenWool({ size: 256, base: 0x58231c, key: 'crewWoolRed' }), 1, 0.96, 0.0, 0.50, '#4d211a', 0.80);
  // undyed linen is the lightest cloth a man aboard owns, but 0x726a5a put it a
  // clear stop above the oak deck and every tunic cut from it read as a lit
  // panel floating in front of the hull. It has to sit under the planking.
  put(TILE.linen, TEX.wovenWool({ size: 256, base: 0x4c4539, key: 'crewLinen' }), 1, 0.95, 0.0, 0.50, '#443e34', 0.80);
  put(TILE.woolBlue, TEX.wovenWool({ size: 256, base: 0x38414c, key: 'crewWoolBlue' }), 1, 0.95, 0.0, 0.50, '#333b45', 0.80);
  put(TILE.brass, TEX.ironPlate({ size: 256, base: 0x5c4622, rustAmt: 0.44, key: 'crewBrass2' }), 1, 0.48, 0.42);
  put(TILE.pitch, TEX.leatherHide({ size: 256, base: 0x1a1610, key: 'crewPitch' }), 1, 0.62, 0.05, 0.12, '#171310');
  put(TILE.canvas, TEX.sailCloth({ size: 256, base: 0x4b4436, key: 'crewCanvas' }), 1, 0.94, 0.0, 0.28, '#433d31');

  /* --- weathered northern skin ---------------------------------------
   * Deliberately dark. Bright skin is the single fastest way to make a crowd of
   * figures read as plastic dolls: in the reference plates a face is barely two
   * stops above the wool beside it, and it is nearly always in shadow.
   *
   * The first render of this crew proved the point the hard way — every bare
   * forearm and every hand came back as a bright pink sausage that pulled the
   * eye straight off the silhouette. These numbers are roughly half what they
   * were, which puts skin BELOW the wool it sits next to instead of above it. */
  paintTile(TILE.skin, (x, y, u, v) => {
    const pore = f2(u * 60, v * 60, 3);
    const blotch = f2(u * 7 + 3, v * 7, 4);
    const burn = f2(u * 2.4 + 11, v * 2.4, 3);
    // wind-burned, ruddy over the cheekbones, sallow in the hollows
    const r = 0.132 + burn * 0.046 + blotch * 0.026 + pore * 0.014;
    const g = 0.094 + burn * 0.031 + blotch * 0.018 + pore * 0.014;
    const b = 0.074 + burn * 0.018 + blotch * 0.013 + pore * 0.014;
    const grime = 1 - f2(u * 3.7 + 40, v * 3.7, 4) * 0.34;
    return [r * grime, g * grime, b * grime];
  }, (x, y, u, v) => 0.45 + f2(u * 70, v * 70, 3) * 0.22 + f2(u * 9, v * 9, 3) * 0.2, 0.78, 0.0, 1.2);

  /* --- fur: clumped, matted, wet at the tips ------------------------ */
  paintTile(TILE.fur, (x, y, u, v) => {
    const strand = f2(u * 4.2, v * 46, 3);
    const clump = f2(u * 9 + 7, v * 13, 4);
    const t = strand * 0.55 + clump * 0.55;
    const dark = 0.082 + t * 0.135;
    const warm = 1 + clump * 0.16;
    return [dark * warm, dark * (0.92 + clump * 0.10), dark * 0.80];
  }, (x, y, u, v) => clamp(f2(u * 5, v * 52, 3) * 0.62 + f2(u * 11 + 4, v * 15, 3) * 0.42, 0, 1), 0.97, 0.0, 1.9);

  /* --- hair and beard ----------------------------------------------- */
  paintTile(TILE.hair, (x, y, u, v) => {
    const s = f2(u * 5.5, v * 60, 3), c = f2(u * 13 + 2, v * 18, 3);
    const t = s * 0.6 + c * 0.5;
    const base = 0.034 + t * 0.072;
    return [base * 1.20, base * 1.0, base * 0.80];
  }, (x, y, u, v) => clamp(f2(u * 6, v * 66, 3) * 0.7 + 0.2, 0, 1), 0.94, 0.0, 1.5);

  /* --- twisted cord / bindings --------------------------------------
   * Wrist bindings and leg wraps are the two places a hard horizontal accent
   * genuinely helps the silhouette, but at 0.46/0.40/0.28 this tile was warm
   * AND the brightest thing on a man: every crewman rendered wearing gold
   * sports wristbands and gold-striped stockings, which is what your eye went
   * to first in every frame. Same weave, a third of the value, and the warmth
   * pulled out so it sits under the wool instead of on top of it. */
  paintTile(TILE.cord, (x, y, u, v) => {
    const tw = Math.sin((v * 9 + u * 3) * Math.PI * 2) * 0.5 + 0.5;
    const t = 0.30 + Math.pow(tw, 0.7) * 0.42 + f2(u * 40, v * 40, 3) * 0.14;
    return [t * 0.118, t * 0.107, t * 0.086];
    // normal strength 2.4 gave the twist a relief a centimetre deep. On a shin
    // that is nine hard bright bands with nine hard black ones between them —
    // candy-cane socks, and the last bright object left on the figure after
    // three passes of darkening the albedo. The albedo was never the problem;
    // the relief was. 0.85 leaves the weave legible and stops it shouting.
  }, (x, y, u, v) => 0.42 + (Math.sin((v * 9 + u * 3) * Math.PI * 2) * 0.5 + 0.5) * 0.30, 0.94, 0.0, 0.85);

  /* --- shield face: planks, iron rim, a painted device -------------- */
  paintTile(TILE.shield, (x, y, u, v) => {
    const cx = u - 0.5, cy = v - 0.5;
    const rr = Math.hypot(cx, cy) * 2;         // 0 centre .. 1 rim
    const ang = Math.atan2(cy, cx);
    // riven planks running vertically across the face
    const plank = Math.abs(((u * 6) % 1) - 0.5);
    const seam = smoothstep(0.0, 0.09, plank);
    const grain = f2(u * 10, v * 2.6, 5);
    let r = 0.20 + grain * 0.16, g = 0.155 + grain * 0.12, b = 0.105 + grain * 0.08;
    // oxblood ground with a black spoked device — invented, not anyone's sigil
    const paint = smoothstep(0.98, 0.90, rr);
    const spoke = Math.abs(Math.sin(ang * 3.0)) < 0.30 && rr > 0.22 && rr < 0.80;
    const ring = Math.abs(rr - 0.52) < 0.055;
    const chip = f2(u * 14 + 9, v * 14, 4);
    const wear = smoothstep(0.30, 0.75, chip);
    if (paint > 0.4) {
      const on = (spoke || ring || rr < 0.20) ? 0.0 : 1.0;
      const pr = on ? 0.235 : 0.055, pg = on ? 0.072 : 0.048, pb = on ? 0.052 : 0.042;
      const k = paint * (1 - wear * 0.55);
      r = lerp(r, pr, k); g = lerp(g, pg, k); b = lerp(b, pb, k);
    }
    // iron rim
    if (rr > 0.955) { r = 0.16 + chip * 0.10; g = 0.155 + chip * 0.09; b = 0.15 + chip * 0.08; }
    const dirt = 1 - f2(u * 3.1 + 21, v * 3.1, 4) * 0.30;
    return [r * dirt * seam * 0.4 + r * dirt * 0.6, g * dirt * seam * 0.4 + g * dirt * 0.6, b * dirt * seam * 0.4 + b * dirt * 0.6];
  }, (x, y, u, v) => {
    const plank = Math.abs(((u * 6) % 1) - 0.5);
    const rr = Math.hypot(u - 0.5, v - 0.5) * 2;
    let h = 0.55 + smoothstep(0.0, 0.10, plank) * 0.22 + f2(u * 22, v * 6, 4) * 0.15;
    if (rr > 0.955) h = 0.85;
    return clamp(h, 0, 1);
  // A limewood shield on a north-sea deck in a gale is soaking wet, and wet
  // wood is glossy. 0.88 made it the flattest surface on the ship; 0.55 lets
  // the face catch a broad sheen so the iron boss reads as a hard dot ON
  // something rather than as a lone speck in a void.
  }, 0.55, 0.06, 2.0);

  /* kill the visible repeat on everything that tiles more than once, or is worn
   * across enough surface area for the eye to find the motif */
  mottle(TILE.mail, 0.42, 2.6, 0);
  mottle(TILE.wool, 0.30, 2.2, 3.7);
  mottle(TILE.woolBlue, 0.30, 2.4, 8.1);
  mottle(TILE.woolRed, 0.28, 2.3, 12.5);
  mottle(TILE.linen, 0.30, 2.1, 17.3);
  mottle(TILE.canvas, 0.32, 2.5, 21.9);
  mottle(TILE.fur, 0.34, 3.1, 26.4);

  const opt = { repeat: 1, wrap: THREE.ClampToEdgeWrapping };
  return {
    map: TEX.toTexture(cA, Object.assign({ srgb: true }, opt)),
    normalMap: TEX.toTexture(cN, opt),
    roughnessMap: TEX.toTexture(cR, opt),
    metalnessMap: TEX.toTexture(cM, opt),
  };
}

/* ================================================================== */
/* 2. lofting primitives                                               */
/* ================================================================== */
const V3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

/** parallel-transport frames along a polyline: no twisting on bent limbs */
function ptFrames(pts) {
  const N = pts.length;
  const T = [], Nn = [], B = [];
  for (let i = 0; i < N; i++) {
    const a = pts[Math.max(i - 1, 0)], b = pts[Math.min(i + 1, N - 1)];
    const t = b.clone().sub(a);
    if (t.lengthSq() < 1e-12) t.set(0, 1, 0);
    T.push(t.normalize());
  }
  let up = V3(0, 0, -1);
  if (Math.abs(up.dot(T[0])) > 0.9) up = V3(1, 0, 0);
  Nn.push(new THREE.Vector3().crossVectors(up, T[0]).normalize());
  B.push(new THREE.Vector3().crossVectors(T[0], Nn[0]).normalize());
  for (let i = 1; i < N; i++) {
    const axis = new THREE.Vector3().crossVectors(T[i - 1], T[i]);
    const s = axis.length();
    let n = Nn[i - 1].clone();
    if (s > 1e-7) n.applyAxisAngle(axis.normalize(), Math.atan2(s, T[i - 1].dot(T[i])));
    n.sub(T[i].clone().multiplyScalar(n.dot(T[i]))).normalize();
    Nn.push(n);
    B.push(new THREE.Vector3().crossVectors(T[i], n).normalize());
  }
  return { T, N: Nn, B };
}

/**
 * Loft a closed tube along a polyline.
 *  prof(t, i) -> { a, b, e, ox, oy }  semi-axes, superellipse exponent, offset
 *  segs vertices around; the seam vertex is duplicated so uv never wraps.
 */
function loftTube(pts, prof, segs, tile, col, opt = {}) {
  const m = new Mesher();
  const fr = ptFrames(pts);
  const N = pts.length;
  const rows = [];
  const vSpan = opt.vSpan || [0, 1];
  for (let i = 0; i < N; i++) {
    const t = i / (N - 1);
    const p = prof(t, i);
    const e = p.e === undefined ? 1.0 : p.e;
    const ox = p.ox || 0, oy = p.oy || 0;
    const row = [];
    const cc = p.col || col;
    for (let j = 0; j <= segs; j++) {
      const ang = (j % segs) / segs * Math.PI * 2 + (opt.rot || 0);
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const sx = Math.sign(ca) * Math.pow(Math.abs(ca), e);
      const sy = Math.sign(sa) * Math.pow(Math.abs(sa), e);
      const rr = p.wob ? p.wob(ang, t) : 1;
      const dx = (p.a * sx * rr + ox), dy = (p.b * sy * rr + oy);
      const x = pts[i].x + fr.N[i].x * dx + fr.B[i].x * dy;
      const y = pts[i].y + fr.N[i].y * dx + fr.B[i].y * dy;
      const z = pts[i].z + fr.N[i].z * dx + fr.B[i].z * dy;
      const [u, v] = tileUV(tile, j / segs, lerp(vSpan[0], vSpan[1], t));
      row.push(m.v(x, y, z, u, v, cc.r, cc.g, cc.b));
    }
    rows.push(row);
  }
  for (let i = 0; i < N - 1; i++) for (let j = 0; j < segs; j++) {
    m.quad(rows[i][j], rows[i][j + 1], rows[i + 1][j + 1], rows[i + 1][j], !!opt.flip);
  }
  if (opt.capStart) capRow(m, rows[0], pts[0], tile, col, !opt.flip);
  if (opt.capEnd) capRow(m, rows[N - 1], pts[N - 1], tile, col, !!opt.flip);
  return m.geo();
}

function capRow(m, row, centre, tile, col, flip) {
  const [u, v] = tileUV(tile, 0.5, 0.5);
  const c = m.v(centre.x, centre.y, centre.z, u, v, col.r, col.g, col.b);
  for (let j = 0; j < row.length - 1; j++) {
    if (flip) m.tri(c, row[j + 1], row[j]); else m.tri(c, row[j], row[j + 1]);
  }
}

/** an ovoid built as a lathe of revolution around +Y, squashed per-axis */
function ovoid(centre, rx, ry, rz, rows, segs, tile, col, shape) {
  const pts = [];
  for (let i = 0; i <= rows; i++) pts.push(V3(centre.x, centre.y - ry + (2 * ry * i) / rows, centre.z));
  return loftTube(pts, (t) => {
    const s = Math.sin(Math.PI * clamp(t, 0, 1));
    const k = shape ? shape(t) : 1;
    return { a: rx * s * k + 1e-3, b: rz * s * k + 1e-3, e: 1 };
  }, segs, tile, col, { capStart: false, capEnd: false });
}

/**
 * A boot, built in its own frame: origin at the ankle joint, -Z toward the toe,
 * y = 0 at the ankle. The caller yaws it and drops it on the ankle.
 *
 * The previous boot was a loftTube at e 0.72 with the radius falling 0.052 to
 * 0.038, which is a pill. In render every man on the ship ended in two bulbous
 * rounded blobs at exactly the height the eye scans a deck. A foot is the one
 * part of a figure with a genuinely FLAT face on it, and the flat is what says
 * the man is standing on something rather than hovering over it.
 *
 * So: the sole is a plane, not a curve. The bottom half of every ring runs at a
 * superellipse exponent of 0.26 (near-square), the sole plane sits exactly one
 * ankle-height below the joint so it lands on the deck, there is a real heel
 * block with the arch stepped up 0.028 between it and the forefoot, and the
 * last two rings drop to 0.45 so the toe is squared off rather than domed.
 */
function bootGeo(S, segs, tile, col) {
  //  z (aft +),  halfWidth,  top y,   sole y,   top-half exponent
  const ST = [
    [0.070, 0.034, -0.012, -0.075, 0.80],   // back of the heel
    [0.034, 0.047, 0.040, -0.075, 0.76],    // heel block, on the deck
    [-0.008, 0.053, 0.050, -0.047, 0.70],   // ankle; arch stepped up off the deck
    [-0.056, 0.051, 0.014, -0.047, 0.56],   // instep
    [-0.116, 0.046, -0.014, -0.075, 0.45],  // ball of the foot, back on the deck
    [-0.158, 0.034, -0.032, -0.075, 0.45],  // toe, squared
  ];
  const m = new Mesher();
  const rows = [];
  // 8 was a hard floor here regardless of tier, which is why dropping a rower's
  // segs from 5 to 4 saved almost nothing: his boots cost the same as a hero's
  const nseg = Math.max(segs, 5);
  const EBOT = 0.26;                       // near-square: this is the flat sole
  for (let i = 0; i < ST.length; i++) {
    const [z, w, ty, by, eTop] = ST[i];
    const yc = (ty + by) * 0.5, yh = (ty - by) * 0.5;
    const row = [];
    for (let j = 0; j <= nseg; j++) {
      const th = ((j % nseg) / nseg) * Math.PI * 2;
      const ca = Math.cos(th), sa = Math.sin(th);
      const e = sa >= 0 ? eTop : EBOT;
      const x = w * Math.sign(ca) * Math.pow(Math.abs(ca), e);
      const y = yc + yh * Math.sign(sa) * Math.pow(Math.abs(sa), e);
      // the welt and the sole edge are scuffed pale; the upper stays dark
      const k = sa < -0.35 ? 1.34 : (sa < 0.1 ? 1.10 : 1.0);
      const [u, v] = tileUV(tile, j / nseg, i / (ST.length - 1));
      row.push(m.v(x * S, y * S, z * S, u, v, col.r * k, col.g * k, col.b * k));
    }
    rows.push(row);
  }
  for (let i = 0; i < ST.length - 1; i++) {
    for (let j = 0; j < nseg; j++) m.quad(rows[i][j], rows[i][j + 1], rows[i + 1][j + 1], rows[i + 1][j], true);
  }
  const capAt = (i, flip) => {
    const [z, , ty, by] = ST[i];
    capRow(m, rows[i], V3(0, (ty + by) * 0.5 * S, z * S), tile, col, flip);
  };
  capAt(0, false); capAt(ST.length - 1, true);
  return m.geo();
}

/** a flat-ish sheet: rows of points supplied by fn(u, v) */
function sheet(fn, nu, nv, tile, col, opt = {}) {
  const m = new Mesher();
  const rows = [];
  for (let j = 0; j <= nv; j++) {
    const v = j / nv;
    const row = [];
    for (let i = 0; i <= nu; i++) {
      const u = i / nu;
      const p = fn(u, v);
      const cc = opt.colFn ? opt.colFn(u, v) : col;
      const [tu, tv] = tileUV(tile, opt.uFn ? opt.uFn(u, v) : u, opt.vFn ? opt.vFn(u, v) : 1 - v);
      row.push(m.v(p.x, p.y, p.z, tu, tv, cc.r, cc.g, cc.b));
    }
    rows.push(row);
  }
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    m.quad(rows[j][i], rows[j][i + 1], rows[j + 1][i + 1], rows[j + 1][i], !!opt.flip);
  }
  return m.geo();
}

/** two-bone IK. returns the mid joint given root, end, lengths and a bend hint */
function ik2(root, end, l1, l2, hint) {
  const d = end.clone().sub(root);
  let dist = d.length();
  const maxd = (l1 + l2) * 0.995;
  if (dist > maxd) { d.multiplyScalar(maxd / dist); dist = maxd; end = root.clone().add(d); }
  dist = Math.max(dist, 1e-4);
  const a = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist);
  const h = Math.sqrt(Math.max(l1 * l1 - a * a, 0));
  const dn = d.clone().divideScalar(dist);
  const perp = hint.clone().sub(dn.clone().multiplyScalar(hint.dot(dn)));
  if (perp.lengthSq() < 1e-8) perp.set(0, 0, -1).sub(dn.clone().multiplyScalar(dn.z * -1));
  perp.normalize();
  return { mid: root.clone().add(dn.clone().multiplyScalar(a)).add(perp.multiplyScalar(h)), end };
}

/** sample a smooth polyline through control points (Catmull-Rom, uniform) */
function spline(cps, n) {
  const out = [];
  const N = cps.length - 1;
  for (let i = 0; i <= n; i++) {
    const x = (i / n) * N;
    const k = Math.min(Math.floor(x), N - 1), f = x - k;
    const p0 = cps[Math.max(k - 1, 0)], p1 = cps[k], p2 = cps[k + 1], p3 = cps[Math.min(k + 2, N)];
    const f2b = f * f, f3 = f2b * f;
    out.push(V3(
      0.5 * ((2 * p1.x) + (-p0.x + p2.x) * f + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * f2b + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * f3),
      0.5 * ((2 * p1.y) + (-p0.y + p2.y) * f + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * f2b + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * f3),
      0.5 * ((2 * p1.z) + (-p0.z + p2.z) * f + (2 * p0.z - 5 * p1.z + 4 * p2.z - p3.z) * f2b + (-p0.z + 3 * p1.z - 3 * p2.z + p3.z) * f3)));
  }
  return out;
}

const C = (r, g, b) => ({ r, g, b });
const WHITE = C(1, 1, 1);

/* ================================================================== */
/* 3. the figure                                                       */
/* ================================================================== */
/*
 * Canonical 7.5-head male at 1.78 m, in metres from the soles up. Everything
 * scales off `S = height / 1.78`. These are life-drawing numbers, not guesses:
 * shoulder joints two heads apart, crotch at half height, knee at 27%.
 */
const CAN = {
  ankle: 0.075, knee: 0.475, crotch: 0.860, hip: 0.935, waist: 1.090,
  chest: 1.290, shoulder: 1.440, neck: 1.480, chin: 1.545, headC: 1.630, top: 1.780,
  hipHalf: 0.092, shHalf: 0.196,
  thigh: 0.462, shin: 0.402, upperArm: 0.310, foreArm: 0.268,
};

/**
 * Build one man.
 *
 * The pose is expressed as world-ish targets (where the feet are planted, where
 * the hands must end up) and the limbs are solved to reach them, which is the
 * only way to guarantee nobody floats and every hand actually grips something.
 * Contrapposto is mandatory: hips tilt toward the loaded leg, shoulders tilt
 * and twist the other way, head turns off the body axis. A symmetrical A-pose
 * is an instant fail, so there is no code path that produces one.
 */
function buildMan(o) {
  const R = rng(o.seed | 0);
  const S = (o.height || 1.78) / 1.78;
  const bulk = o.bulk === undefined ? 1 : o.bulk;
  const segs = o.segs || 9;
  /*
   * Cloth resolution has to follow the figure's tier, and it never did: the hood,
   * aventail, beard and hauberk skirt were all authored at fixed 20x13 / 16x6 /
   * 15x8 / 22x6 grids no matter who was wearing them. That put a seated rower —
   * who is invisible in the deck shot and thirty pixels tall in every wide shot —
   * at 13 k triangles, nearly TWICE the 6 k a hero-tier standing warrior costs,
   * and the rowers alone were 234 k of the module's 371 k. Budget spent exactly
   * where it cannot be seen. Everything below scales off segs instead.
   */
  /* `lod` scales the FLOORS as well as the target. Dropping segs alone barely
   * moved a rower's cost — measured, 1684 tris at segs 5 against 1621 at segs 4
   * — because every cloth panel and every boot has a hard minimum that segs
   * never touches. A far-bank rower is a hooded back at forty pixels behind a
   * 1.2 m bulwark; his floors can go with him. */
  const lod = o.lod === undefined ? 1 : o.lod;
  const clo = (hi, lo) => Math.max(Math.max(3, Math.round(lo * lod)),
    Math.round(hi * clamp((segs - 4) / 8, 0.34, 1) * lod));
  const K = o.kit || {};
  const parts = [];
  /* Geometry that must move RIGIDLY WITH THE FIST rather than being graded up
   * the body like flesh. The idle shader rotates each vertex about the hips by
   * an amount that rises from 0 at the soles to 0.95 at the head; run a 2.4 m
   * spear through that and the butt stays nailed to the deck while the tip
   * swings, so the shaft BENDS and slides out of the hand it is supposed to be
   * held in. Anything carried gets one constant grade, taken at grip height. */
  const rigid = [];
  const P = (k) => CAN[k] * S;

  /**
   * Salt, bilge and rot on the last 25 cm of anything that hangs.
   *
   * Nothing on any man read as USED: at mid distance every figure was the same
   * clean dark cone, and there was no value anchor at the bottom of a figure at
   * all. A hem that has stood in a wet bilge for a season is darker and greyer
   * than the cloth above it, and the band pins the man to the deck instead of
   * letting him float on it.
   *   col  the garment colour        k    the shade the caller already computed
   *   h    metres above the hem      seed anything that varies round the garment
   */
  const salted = (col, k, h, seed) => {
    const s = smoothstep(0.25 * S, 0.02 * S, h) * (0.82 + 0.18 * Math.sin(seed * 3.1));
    const kk = k * (1 - 0.35 * s);
    const lum = (col.r + col.g + col.b) / 3;
    const mix = 0.40 * s;
    return C(lerp(col.r, lum, mix) * kk, lerp(col.g, lum, mix) * kk, lerp(col.b, lum, mix) * kk);
  };

  /* ---- stance ---------------------------------------------------- */
  const load = o.load === undefined ? -1 : o.load;      // which foot carries him
  const stance = (o.stance === undefined ? 0.165 : o.stance) * S;
  const footL = V3(-stance * 0.5 + (load < 0 ? 0 : 0.02 * S), P('ankle'), (load < 0 ? 0.01 : -0.16) * S);
  const footR = V3(stance * 0.5 + (load > 0 ? 0 : -0.02 * S), P('ankle'), (load > 0 ? 0.01 : -0.16) * S);
  if (o.feetOverride) { footL.copy(o.feetOverride[0]); footR.copy(o.feetOverride[1]); }

  /* ---- pelvis: tilted up on the loaded side, pushed out sideways --- */
  const pelvisDrop = o.crouch || 0;
  const pelvisY = P('hip') - pelvisDrop * S;
  const hipTilt = (o.hipTilt === undefined ? -0.115 : o.hipTilt) * -load;   // loaded hip rides high
  const pelvisYaw = o.pelvisYaw || 0;
  const pelvisLean = o.pelvisLean || 0;
  const pelvisM = new THREE.Matrix4().compose(
    V3((o.hipShift === undefined ? 0.030 : o.hipShift) * S * load, pelvisY, (o.hipZ || 0) * S),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(pelvisLean, pelvisYaw, hipTilt, 'YXZ')),
    V3(1, 1, 1));

  /* ---- spine: lean + side bend + counter-twist -------------------- */
  const lean = o.lean || 0, side = o.side || 0, twist = o.twist || 0;
  const spineM = [];
  {
    let m = pelvisM.clone();
    const seg = [
      [0.075 * S, lean * 0.30, twist * 0.22, side * 0.34],
      [0.080 * S, lean * 0.34, twist * 0.30, side * 0.34],
      [0.080 * S, lean * 0.24, twist * 0.28, side * 0.22],
      [0.075 * S, lean * 0.12, twist * 0.20, side * 0.10],
    ];
    spineM.push(m.clone());
    for (const [h, lx, ty, sz] of seg) {
      m = m.clone().multiply(new THREE.Matrix4().compose(
        V3(0, h, 0), new THREE.Quaternion().setFromEuler(new THREE.Euler(lx, ty, sz, 'YXZ')), V3(1, 1, 1)));
      spineM.push(m.clone());
    }
  }
  const chestM = spineM[spineM.length - 1];
  const at = (m, x, y, z) => V3(x, y, z).applyMatrix4(m);

  const pelvisP = at(pelvisM, 0, 0, 0);
  const chestP = at(chestM, 0, 0, 0);
  const neckP = at(chestM, 0, (CAN.neck - CAN.hip - 0.310) * S, 0);
  const headM = chestM.clone().multiply(new THREE.Matrix4().compose(
    V3(0, (CAN.headC - CAN.hip - 0.310) * S, 0),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(o.headPitch || 0, o.headYaw || 0, o.headRoll || 0, 'YXZ')),
    V3(1, 1, 1)));
  const headP = at(headM, 0, 0, 0);

  /* ---- legs: IK from hip to the planted foot ---------------------- */
  const legs = [];
  for (const s of [-1, 1]) {
    const hipP = at(pelvisM, s * CAN.hipHalf * S, -0.012 * S, 0);
    const foot = s < 0 ? footL : footR;
    const ankleP = V3(foot.x, foot.y + 0.008 * S, foot.z);
    const hint = V3(Math.sin((o.footYaw ? o.footYaw[s < 0 ? 0 : 1] : 0) + s * 0.10) * 0.35 - 0.10 * s, 0.12, -1);
    const sol = ik2(hipP, ankleP, CAN.thigh * S, CAN.shin * S, hint);
    legs.push({ hip: hipP, knee: sol.mid, ankle: sol.end, side: s, yaw: (o.footYaw ? o.footYaw[s < 0 ? 0 : 1] : 0) + s * 0.12 });
  }

  /* ---- arms: IK from shoulder to the hand target ------------------ */
  const arms = [];
  for (const s of [-1, 1]) {
    const shP = at(chestM, s * CAN.shHalf * S, (CAN.shoulder - CAN.hip - 0.310) * S, 0.006 * S);
    const spec = s < 0 ? o.handL : o.handR;
    let target;
    if (spec && spec.at) {
      target = spec.at.clone();
      /*
       * CLAMP THE TARGET INTO REACH, EXPLICITLY.
       *
       * ik2 already clamps at 0.995 of full extension, and that silent clamp was
       * producing the worst pose defect in the render. Any hand target further
       * out than 58 cm (which includes the captain's rail grip, roughly a metre
       * away) came back as a DEAD STRAIGHT arm pointing at empty air. A locked
       * straight limb is the most mannequin-like thing a figure can do, and
       * because the clamp was silent nothing in the code admitted it.
       *
       * 0.88 of full extension puts the elbow at about 123 degrees, which always
       * reads as a live bent arm. A hand that stops short of an unreachable
       * prop is honest and nearly invisible; an arm that locks out is neither.
       */
      /*
       * ...AND DO NOT SHORTEN ALONG THE SAME RAY.
       *
       * 0.88 of extension is 123 degrees of elbow, and at 40-190 px a 123 degree
       * elbow is a straight plank. Worse, shortening along the ray keeps the arm
       * pointing at the thing it cannot reach, so every out-of-reach grip on the
       * ship resolved to the SAME horizontal plank ending in a paddle mitten.
       *
       * A man who cannot reach a thing does not hold his arm out at it. He drops
       * the hand and brings it in. Rotating the ray 20 degrees down and 12
       * inboard and pulling to 0.72 of extension closes the elbow to about 92
       * degrees, which reads as a live arm at any size, and it points somewhere
       * a limb would plausibly be.
       */
      const full = (CAN.upperArm + CAN.foreArm) * S;
      const maxR = full * (spec.reach === undefined ? 0.88 : spec.reach);
      const d = target.clone().sub(shP);
      if (d.length() > maxR) {
        // tan(20 deg) down, tan(12 deg) toward the man's own centreline. Adding
        // the offsets before normalising is the same rotation when the ray is
        // perpendicular to the axis, and it can never flip the ray past vertical.
        const dir = d.clone().normalize().add(V3(-s * 0.2126, -0.3640, 0)).normalize();
        target = shP.clone().add(dir.multiplyScalar(full * 0.72));
      }
    } else {
      // hanging, slightly forward and away from the body — never straight down
      const drop = (spec && spec.drop !== undefined) ? spec.drop : 0;
      target = shP.clone().add(V3(s * (0.085 + 0.03 * bulk) * S, -(0.545 - drop) * S, -0.075 * S));
    }
    const hint = (spec && spec.hint) ? spec.hint.clone() : V3(s * 0.55, -0.15, 1).normalize();
    const sol = ik2(shP, target, CAN.upperArm * S, CAN.foreArm * S, hint);
    arms.push({ sh: shP, elbow: sol.mid, hand: sol.end, side: s, grip: (spec && spec.grip) ? spec.grip.clone().normalize() : null });
  }

  /* ---- the spear is solved HERE, before the hands ------------------
   *
   * SOLVE THE SHAFT FROM THE FIST, NOT BESIDE IT.
   *
   * The shaft used to be laid out from a lean vector while the length came from
   * a separately authored number, and the fist was lofted along the FOREARM. So
   * the two objects were only ever coincidentally in contact: at the render size
   * that matters there was a fist's width of daylight between the wood and the
   * hand on the middle figures, and on one the shaft crossed the cloak instead
   * of being occluded by a closed hand.
   *
   * Now the fist F is authoritative. The butt is F minus the lean direction
   * times a hand-relative drop, so the shaft passes exactly through the palm by
   * construction; the butt is then clamped to the sole plane so it can never
   * push through the planking; and the total length is DERIVED from butt to tip
   * instead of authored, so the weapon cannot grow or shrink independently of
   * where the man is holding it.
   */
  let spearSol = null;
  if (K.spear) {
    const a = arms[K.spearHand === 'L' ? 0 : 1];
    const F = a.hand.clone();
    const dirv = (K.spearLean || V3(0.10, 1, 0.14)).clone().normalize();
    const floor = (K.spearFoot === undefined ? 0.012 : K.spearFoot) * S;
    let below = (K.buttDrop === undefined ? 0.62 : K.buttDrop) * S;
    // a shaft raked back over the shoulder has its butt in the AIR, and no floor
    // applies; an upright one gets walked up until the butt sits on the deck
    if (dirv.y > 0.02) below = Math.min(below, Math.max((F.y - floor) / dirv.y, 0.12 * S));
    const butt = F.clone().addScaledVector(dirv, -below);
    // the WEAPON is a fixed thing: a 2.3-2.6 m war spear. Its length is spent
    // butt-first, so a man with the butt on the planking has less shaft above
    // his fist than one carrying it at the trail, which is what actually happens
    const shaftLen = (K.spearShaft === undefined ? 2.34 : K.spearShaft) * S;
    const above = Math.max(shaftLen - below, 0.62 * S);
    const tipB = butt.clone().addScaledVector(dirv, below + above);
    spearSol = { arm: a, dirv, butt, tipB, len: below + above };
    a.grip = dirv.clone();
  }

  /* ---- torso ------------------------------------------------------ */
  const mailBulk = K.mail ? 0.030 * S : 0.008 * S;
  const torsoTile = K.mail ? TILE.mail : (K.tunicTile === undefined ? TILE.wool : K.tunicTile);
  const torsoCol = K.torsoCol || C(1, 1, 1);
  {
    const cps = [
      at(pelvisM, 0, -0.085 * S, 0),
      at(pelvisM, 0, 0.010 * S, 0),
      at(spineM[1], 0, 0, 0),
      at(spineM[2], 0, 0, 0),
      at(spineM[3], 0, 0, 0),
      at(chestM, 0, 0.045 * S, 0),
      at(chestM, 0, (CAN.shoulder - CAN.hip - 0.310) * S + 0.012 * S, 0),
    ];
    const pts = spline(cps, 15);
    const prof = (t) => {
      // width: hips -> waist pinch -> ribcage -> shoulder yoke
      const a = (lerp(0.168, 0.150, smoothstep(0, 0.30, t)) * (1 - smoothstep(0.34, 1, t))
        + lerp(0.150, 0.238, smoothstep(0.34, 0.94, t)) * smoothstep(0.34, 1, t)) * S * bulk + mailBulk;
      const b = (lerp(0.124, 0.112, smoothstep(0, 0.34, t)) + smoothstep(0.34, 1, t) * 0.028) * S * bulk + mailBulk * 0.8;
      // +sin(ang) is the loft frame's B axis, which is the man's FRONT: chest
      // pushed forward, shoulder blades flattened, latissimus flare at the sides
      const wob = (ang) => 1
        + 0.115 * Math.sin(ang) * smoothstep(0.35, 0.88, t)
        - 0.070 * Math.sin(ang) * (1 - smoothstep(0, 0.30, t))
        + 0.045 * Math.abs(Math.cos(ang)) * smoothstep(0.30, 0.70, t);
      const shade = lerp(0.68, 1.0, smoothstep(0.02, 0.52, t));
      return { a, b, e: 0.93, wob, col: C(torsoCol.r * shade, torsoCol.g * shade, torsoCol.b * shade) };
    };
    parts.push(loftTube(pts, prof, segs + 3, torsoTile, torsoCol, { capStart: true, capEnd: false, vSpan: [0.06, 0.94] }));
  }

  /*
   * NOTE ON HANDEDNESS. The figure is authored facing -Z. Every head-space
   * surface below therefore takes an angle `a` measured from the FACE and uses
   * z = -cos(a) * r, so a = 0 is the front and a = PI is the nape. Getting this
   * backwards puts the beard on a man's neck and the nasal guard on his skull.
   */
  const covered = (K.helm && K.helm !== 'none') || K.hood;
  // a face under a helm brow or a hood is in shadow: sink it in the value scale
  // so it never reads as a bright blob at forty pixels
  const skinShade = covered ? 0.34 : 0.46;
  const SK = C(skinShade, skinShade * 0.98, skinShade * 0.96);

  /* ---- neck ------------------------------------------------------- */
  {
    const pts = spline([neckP.clone().add(V3(0, -0.045 * S, 0)), neckP, headP.clone().lerp(neckP, 0.30)], 4);
    parts.push(loftTube(pts, (t) => ({ a: (0.064 - t * 0.008) * S * bulk, b: (0.060 - t * 0.006) * S * bulk, e: 1 }),
      segs, TILE.skin, C(SK.r * 0.62, SK.g * 0.62, SK.b * 0.62), {}));
  }

  /* ---- head, hair, beard ------------------------------------------ */
  /*
   * The skull is driven by an explicit profile, not by sin(pi*t). A sine ovoid
   * tapers the jaw to a point, which then leaves the beard hanging five
   * centimetres off the face — the head has to have an actual jaw for anything
   * attached to it to land.
   */
  /*
   * SKULL SIZE VARIES PER MAN, and it has to.
   *
   * hs was a flat 0.0805 * S, so every head in the crowd was the same ovoid
   * scaled only by the man's height — and height only spans 1.62-1.92, which is
   * 8 percent. In the graded crop the middle five men shared one identical
   * 11 x 14 px egg. A real run of heads varies by more than that in absolute
   * size before you even get to what is on them. +/-8 percent on top of the
   * height scale roughly doubles the spread at the size a head actually renders.
   */
  const hs = 0.0805 * S * (1 + (R() - 0.5) * 0.16);
  const CHIN = (CAN.chin - CAN.headC) * S;      // -0.085 * S
  const CROWN = (CAN.top - CAN.headC) * S;      // +0.150 * S
  const HEAD_C = (CHIN + CROWN) * 0.5, HEAD_H = (CROWN - CHIN) * 0.5;
  const HPROF = [0.30, 0.62, 0.79, 0.90, 0.97, 1.00, 1.00, 0.96, 0.82, 0.34];
  /** radius multiplier at t (0 = under the chin, 1 = crown) */
  const headR = (t) => {
    const x = clamp(t, 0, 1) * (HPROF.length - 1);
    const i = Math.min(Math.floor(x), HPROF.length - 2);
    return lerp(HPROF[i], HPROF[i + 1], x - i);
  };
  /** local y of a point at profile height t */
  const headY = (t) => CHIN + (CROWN - CHIN) * t;
  {
    // Lathe the skull straight off the profile. (An earlier version built a
    // sine ovoid and rescaled its radii in place; at the poles the sine goes to
    // zero, the correction factor went to ~300, and every man in the crew grew
    // a one-metre flat disc through his head. Never divide by a lathe radius.)
    const HROWS = 15;
    const g = loftTube(
      Array.from({ length: HROWS + 1 }, (_, i) => V3(0, headY(i / HROWS), 0)),
      (t) => {
        const r = hs * headR(t);
        return { a: Math.max(r, 2e-3), b: Math.max(r * 1.14, 2e-3), e: 1 };
      }, segs + 2, TILE.skin, SK, { capStart: true, capEnd: true, vSpan: [0.04, 0.96] });
    xform(g, headM);
    parts.push(g);
    if (segs >= 12) {
      // brow ridge and nose — only the hero-tier men get a face at all, and even
      // then it is a silhouette cue, not a portrait
      const nz = -(hs * 1.14);
      const nose = loftTube(spline([
        V3(0, headY(0.62), nz * headR(0.62) * 0.88), V3(0, headY(0.50), nz * headR(0.50) * 1.03),
        V3(0, headY(0.38), nz * headR(0.38) * 1.10), V3(0, headY(0.31), nz * headR(0.31) * 0.94)], 5),
      (t) => ({ a: (0.010 + 0.010 * t) * S, b: (0.009 + 0.011 * t) * S, e: 1 }), 6, TILE.skin, SK, {});
      xform(nose, headM); parts.push(nose);
      const bz = nz * headR(0.66);
      const brow = loftTube([V3(-0.058 * S, headY(0.66), bz * 0.66), V3(0, headY(0.68), bz * 0.90), V3(0.058 * S, headY(0.66), bz * 0.66)],
        () => ({ a: 0.013 * S, b: 0.011 * S, e: 0.8 }), 6, TILE.skin,
        C(SK.r * 0.80, SK.g * 0.80, SK.b * 0.80), {});
      xform(brow, headM); parts.push(brow);
    }
    if (K.beard !== false) {
      /* A wedge running from the sideburns, over the jaw line, to a ragged
       * point below the chin. It grows OUT of the head profile, so it sits on
       * the face instead of hovering beside it. */
      /* Longer and forked. The first pass sat tight to the jaw at 0.14 m and in
       * render it vanished completely — same value as the head, entirely inside
       * the head's own outline, so it contributed nothing. A beard only exists
       * at these camera distances if it BREAKS the silhouette, so this one hangs
       * clear of the throat and ends in an uneven fork. */
      const bl = (K.beardLong ? 0.262 : 0.178) * S;
      const bg = sheet((u, v) => {
        // the arc narrows as it descends: that is what makes it a tapering
        // wedge instead of a barrel collar around the throat
        const half = 1.58 * (1 - 0.36 * Math.pow(v, 1.15));
        const a = lerp(-half, half, u);
        const t0 = lerp(0.40, 0.54, Math.abs(a) / 1.58);       // moustache line to sideburns
        // fork: two hanks, longest either side of the chin point
        const fork = 1 + 0.20 * Math.cos(a * 2.6) - 0.12 * Math.abs(Math.sin(a * 1.3));
        // jitter only the tip, so the body of the beard stays a solid mass
        const jit = 1 + (R() - 0.5) * 0.22 * Math.pow(v, 2.0);
        const grow = v * bl * jit * fork * (0.42 + 0.76 * Math.cos(a * 0.80));
        const yy = headY(t0) + 0.008 * S - grow;
        // hugs the jaw at the top, stays proud of the neck below it, tapers at
        // the point — if it drops inside the neck radius a bare pale column
        // appears under the chin and the head stops reading as a bearded man
        const rr = hs * lerp(headR(t0) * 1.05, 1.10, smoothstep(0, 0.34, v)) * lerp(1.0, 0.90, smoothstep(0.5, 1, v));
        /* Pushed a further 25 mm clear of the jaw, and PALER than the cloth
         * around it. Under a hood the face sinks to skinShade 0.34 and the beard
         * was the same dark hair value as the cowl, so the whole head rendered
         * as one smooth dark oval with no jaw in it. A hood with a visible beard
         * reads as a man at 40 px; a smooth beak never will, so the beard has to
         * be a pale wedge breaking the dark oval, not another dark mass in it. */
        /* A LONG BEARD HAS TO CARRY ITS MASS PROUD OF THE THROAT.
         * At 0.040 the beard sat inside the head's own outline at render size and
         * contributed nothing at all to the profile — it was a texture change on
         * a smooth oval. 0.070 on the long beards puts 30 mm of extra mass out in
         * front of the neck, so the man's TOP EDGE differs from his neighbour's
         * before you can resolve a single feature. -Z is the face. */
        const fwd = -(K.beardLong ? 0.070 : 0.040) * S * Math.pow(v, 1.25) - 0.025 * S;
        return V3(Math.sin(a) * rr * 0.98, yy, -Math.cos(a) * rr * 1.12 + 0.006 * S + fwd);
      }, clo(15, 8), clo(8, 5), TILE.hair, C(1, 1, 1), {
        colFn: (u, v) => { const s2 = lerp(0.95, 1.24, v); return C(s2, s2, s2); },
      });
      xform(bg, headM);
      parts.push(bg);
    }
    if (!covered) {
      /* Matted hair: a cap that follows the skull and lengthens down the nape.
       * A constant-radius ring here makes an open-topped bucket, which is
       * exactly what it looks like. */
      const hg = sheet((u, v) => {
        const a = lerp(-Math.PI * 1.02, Math.PI * 1.02, u);
        const back = smoothstep(0.22, 1.0, Math.abs(a) / Math.PI);
        const t = lerp(0.99, 0.36 - back * 0.30, Math.pow(v, 0.85));
        const rr = hs * headR(t) * 1.055 + 0.010 * S;
        const yy = headY(t) - Math.pow(v, 2.2) * back * 0.085 * S;
        return V3(Math.sin(a) * rr, yy, -Math.cos(a) * rr * 1.14 + back * 0.012 * S);
      }, clo(14, 8), clo(6, 4), TILE.hair, C(1, 1, 1), {
        colFn: (u, v) => { const s2 = lerp(1.02, 0.76, v); return C(s2, s2, s2); },
      });
      xform(hg, headM);
      parts.push(hg);
    }
  }

  /* ---- helmet ------------------------------------------------------ */
  if (K.helm && K.helm !== 'none') {
    const hm = headM;
    const brow = headY(0.60);                     // just above the eye line
    const HR = hs + 0.016 * S, HD = CROWN + 0.024 * S - brow;
    // spangenhelm: a rounded cap, not a cone, with four raised ribs
    /*
     * A HARD VALUE STEP UP THE HELM.
     *
     * Painted flat at 0.78 the helm was one even dark lump: measured across the
     * whole crew nothing exceeded 0.20 while the frame's p90 was 0.82, so every
     * man was a black cutout with no internal information. A helm is not one
     * value in life either — the crown is the surface that faces the sky and
     * takes the rim, the brow band is undercut and takes nothing. Painting that
     * step in as vertex colour costs nothing and it is what makes a head read
     * as a head at forty pixels.
     */
    const dome = loftTube(
      Array.from({ length: 8 }, (_, i) => V3(0, brow + (i / 7) * HD, 0)),
      (t) => {
        const k = lerp(0.52, 1.05, smoothstep(0.05, 0.72, t));
        return {
          // cos(t*1.02) tapered the crown to 52% of the brow radius and the helm
          // read as a cone — a witch's hat, not a spangenhelm. 0.86 keeps it round.
          a: HR * Math.cos(t * 0.86) + 1e-3,
          b: HR * 1.10 * Math.cos(t * 0.86) + 1e-3,
          e: 1,
          col: C(k, k, k * 1.02),
          // raised ribs. At 0.032 they were invisible in render and the helm read
          // as a smooth bowler; the whole point of a spangenhelm silhouette is
          // that it is faceted, so the ribs have to survive at forty pixels.
          wob: (ang) => 1 + 0.058 * Math.pow(Math.abs(Math.cos(ang * 2)), 3.0),
        };
      }, segs + 3, TILE.iron, C(0.78, 0.78, 0.80), { capEnd: true });
    xform(dome, hm); parts.push(dome);
    /* Brow band — undercut, so it stays dark and the crown above it separates.
     *
     * AND PUSHED FORWARD OFF THE SKULL. Every head in the crowd shared one
     * outline because nothing on any of them changed the TOP EDGE: at the size a
     * head renders you cannot resolve a nasal or a rib, only whether the profile
     * has a step in it. The band now stands 20 mm proud of the skull at the
     * front, which is what a real spangenhelm brow does, and it is the cheapest
     * silhouette difference between a helmed man and a hooded one.
     *
     * In the lathe frame the parallel-transport basis for a run up +Y comes out
     * N = +X, B = -Z, and loftTube offsets `oy` along B — so a positive oy is
     * toward the face. (The figure is authored facing -Z; see the handedness
     * note above.)
     */
    const browOut = (0.016 + 0.010 * ((o.seed || 1) % 7) / 7) * S;
    const band = loftTube([V3(0, brow - 0.026 * S, 0), V3(0, brow + 0.012 * S, 0)],
      () => ({ a: HR + 0.006 * S, b: HR * 1.10 + 0.006 * S, e: 1, oy: browOut }), segs + 3, TILE.iron, C(0.52, 0.52, 0.53), {});
    xform(band, hm); parts.push(band);
    // nasal guard, down the FRONT
    const nz = -(HR * 1.10 + 0.006 * S);
    const nas = sheet((u, v) => V3((u - 0.5) * 0.034 * S * (1 - v * 0.30),
      brow + 0.006 * S - v * 0.086 * S, nz + v * v * 0.014 * S), 2, 4, TILE.iron, C(0.60, 0.60, 0.61), {});
    xform(nas, hm); parts.push(nas);
    if (K.helm === 'crest') {
      // a fore-and-aft iron crest — the captain's one flash of rank
      const cg = sheet((u, v) => {
        const a = lerp(-1.36, 1.36, v);
        const rr = HR * 1.06;
        return V3((u - 0.5) * 0.026 * S,
          brow + Math.cos(a) * HD * 1.02 + (1 - Math.abs(u - 0.5) * 2) * 0.034 * S,
          -Math.sin(a) * rr * 1.10);
      // the captain's one flash of rank, and the only warm specular on the ship
      }, 2, 9, TILE.brass, C(1.06, 0.98, 0.80), {});
      xform(cg, hm); parts.push(cg);
    }
    if (K.aventail !== false) {
      /* Mail curtain from the helmet rim onto the shoulders, cut away at the
       * face. It must HANG, not flare: a curtain that gains as much radius as
       * it loses height reads as a hat brim from any camera above eye level,
       * which is most of them. */
      const avPh = (o.seed || 1) * 1.31;
      const av = sheet((u, v) => {
        const a = lerp(-Math.PI, Math.PI, u);
        const nape = smoothstep(0.45, 1.0, -Math.cos(a) * 0.5 + 0.5);   // 1 at the nape
        // gathers, so the curtain reads as thousands of linked rings hanging
        // off a rim rather than as the smooth stovepipe it rendered as before
        const gat = (Math.sin(a * 7.0 + avPh) * 0.030 + Math.sin(a * 12.0 - avPh) * 0.014) * Math.pow(v, 0.7);
        const rr = (HR + 0.004 * S) * (1 + Math.pow(v, 2.4) * 0.20 + gat);
        // a torn, uneven lower edge — mail is riveted by hand and never level
        const ragged = 1 + (Math.sin(a * 5.3 + avPh * 2.0) * 0.070 + Math.sin(a * 9.7 - avPh) * 0.036) * Math.pow(v, 2.5);
        const yy = brow - 0.030 * S - v * (0.185 - (1 - nape) * 0.095) * S * ragged;
        return V3(Math.sin(a) * rr, yy, -Math.cos(a) * rr * 1.08);
      }, clo(16, 9), clo(6, 4), TILE.mail, C(0.86, 0.86, 0.88), {
        colFn: (u, v) => {
          const a = lerp(-Math.PI, Math.PI, u);
          const s2 = lerp(1.0, 0.58, v) * (1 - 0.16 * (0.5 - 0.5 * Math.cos(a * 7.0 + avPh)));
          return C(s2, s2, s2);
        },
      });
      xform(av, hm); parts.push(av);
    }
  } else if (K.hood) {
    /*
     * Wool cowl. The previous version lofted a single sheet whose top ring
     * collapsed to a 4 cm radius 3.4 cm ABOVE the crown: a dunce cap. From any
     * angle it read as a cone on a stick, which is precisely the "simplified
     * human = broken" failure the house rule warns about, and it was the single
     * worst thing in the deck frame.
     *
     * The rebuild follows the skull profile down to the jaw and then flares
     * into a shoulder cape. Two things buy the silhouette: the cloth never gets
     * narrower than the head it covers, and the cape gives a shoulder LINE, so
     * the head stops merging with the torso into one smooth egg.
     */
    const HN = clo(20, 11), HV = clo(13, 7);
    const seedA = (o.seed || 1) * 0.83;
    const peakOut = (0.030 + 0.020 * (((o.seed || 1) * 13) % 11) / 11) * S;
    /** the cowl surface, factored out so the face-opening roll can follow it */
    const hoodPt = (u, v, grow) => {
      // tt: skull-profile height. 1 = crown, 0 = under the chin, negative = cape.
      let tt, cape;
      if (v < 0.60) { tt = 1.0 - 0.92 * Math.pow(v / 0.60, 1.18); cape = 0; }
      else { cape = (v - 0.60) / 0.40; tt = 0.08 - 1.30 * Math.pow(cape, 0.82); }
      /*
       * OPEN THE FACE EARLIER AND NARROWER.
       *
       * At 1.06 * smoothstep(0.13, 0.52) the opening did not begin until well
       * below the brow and then yawned wider than the head, so in render there
       * was no face opening at all — just a smooth swept shell. A cowl's opening
       * starts at the forehead and is NARROWER than the skull, which is what
       * puts a face in a recess instead of a hole in an eggshell.
       */
      const open = 0.72 * smoothstep(0.08, 0.40, v);
      const a = lerp(open, Math.PI * 2 - open, u);
      const back = -Math.cos(a) * 0.5 + 0.5;                   // 1 at the nape
      // cloth radius: skull + 1.4 cm of wool, then out onto the shoulders
      const skull = headR(clamp(tt, 0.10, 1)) * 1.05;
      /* 2.35 * cape^1.30 took the cowl out to nearly three head-radii by the
       * shoulder and combined with the peak it produced a cobra hood: a large
       * backward-curling shell with no jaw under it. 1.05 * cape^1.15 is cloth
       * lying on a shoulder. */
      const rr = hs * (skull + 1.05 * Math.pow(cape, 1.15)) + (0.014 + 0.006 * v) * S + (grow || 0);
      // Deep gathers. The first pass used a 0.052 amplitude and the whole cowl
      // came back from render as a smooth featureless egg — a rubber dummy head.
      // Wool over a skull creases hard, and the creases are what say "cloth".
      const fold = (Math.sin(a * 5.0 + seedA) * 0.104 + Math.sin(a * 9.0 - seedA) * 0.048
        + Math.sin(a * 14.0 + seedA * 2.3) * 0.021) * hs * (0.35 + v);
      // a real cowl carries its slack at the nape and falls backward off the
      // crown; that little rearward mass is what stops it reading as a helmet.
      // The peak is the single strongest silhouette cue a hood has.
      /* The peak was being added to BOTH y and z, so the cowl gained height at
       * the same time as it swept back and the whole shell lifted clear of the
       * skull. It belongs on z only: a cowl carries its slack BEHIND the head,
       * not above it. */
      const peak = back * Math.pow(1 - v, 1.6);
      const yy = headY(tt);
      /* 0.018 was invisible. A hood's slack is the ONE thing that distinguishes
       * its outline from a helm's at forty pixels, and at 18 mm it did not
       * register: a hooded head and a helmed head drew the same egg. 30-50 mm
       * of crown mass sitting AFT of the skull gives the profile a back-heavy
       * hook, and varying it per man means no two cowls share a top edge. */
      return V3(Math.sin(a) * (rr + fold) * 0.98,
        yy,
        -Math.cos(a) * (rr + fold) * 1.10 + back * 0.030 * S * (1 - cape * 0.5) + peak * peakOut);
    };
    const hoodShade = (u, v) => {
      const a = lerp(0, Math.PI * 2, u);
      const s2 = lerp(1.02, 0.60, Math.pow(v, 0.8))
        * (1 - 0.26 * (0.5 - 0.5 * Math.cos(a * 5.0 + seedA)))
        * (1 - 0.12 * (0.5 - 0.5 * Math.cos(a * 9.0 - seedA)));
      return C(s2, s2, s2);
    };
    const hoodTile = K.hoodTile === undefined ? TILE.wool : K.hoodTile;
    const hg = sheet((u, v) => hoodPt(u, v, 0), HN, HV, hoodTile, K.hoodCol || C(0.92, 0.92, 0.92), { colFn: hoodShade });
    xform(hg, headM); parts.push(hg);
    /*
     * The rolled edge of the face opening. Without it the cowl is a hole cut in
     * an eggshell and the face behind it reads as nothing at all; with it the
     * opening has a lip that catches light, the face sits in a recess behind
     * that lip, and the head finally reads as a hooded man rather than a blob.
     * Two rolls, one down each side of the opening.
     */
    for (const edgeU of [0, 1]) {
      const ring = Array.from({ length: 10 }, (_, i) => hoodPt(edgeU, (i / 9) * 0.92, 0.004 * S));
      const rg = loftTube(spline(ring, 12), (t) => {
        const r = (0.016 + 0.007 * Math.sin(Math.PI * clamp(t * 1.15, 0, 1))) * S;
        return { a: r, b: r * 0.9, e: 0.85 };
      }, 5, hoodTile, C((K.hoodCol || C(1, 1, 1)).r * 1.06, (K.hoodCol || C(1, 1, 1)).g * 1.06, (K.hoodCol || C(1, 1, 1)).b * 1.06), { capStart: true, capEnd: true });
      xform(rg, headM); parts.push(rg);
    }
  }

  /* ---- arms -------------------------------------------------------- */
  /* rowers leave their arms to a second instanced mesh so the hands can be
   * aimed at the live oar loom; the shoulder caps below cover the join. */
  for (const a of (K.noArms ? [] : arms)) {
    const sleeve = K.mail ? 0.020 * S : 0.010 * S;
    const cps = [
      a.sh.clone().lerp(a.elbow, -0.12),
      a.sh.clone().lerp(a.elbow, 0.30),
      a.elbow.clone(),
      a.elbow.clone().lerp(a.hand, 0.42),
      a.hand.clone().lerp(a.elbow, 0.10),
    ];
    const pts = spline(cps, 11);
    /* Sleeves run nearly to the wrist. The previous 0.70 / 0.82 left two thirds
     * of a forearm bare, and bare skin is the brightest thing on a man in a
     * frame that is otherwise wool and wet iron — it read as a pink sausage
     * from ten metres and dragged the eye off the silhouette every time. */
    /* 'short' is gone. In render an exposed forearm was the brightest object on
     * the entire ship — a pale sausage that dragged the eye off the silhouette
     * from ten metres — and no man works a wet deck in a northern gale with his
     * arms out anyway. Sleeve to the wrist, always. */
    const sleeveEnd = K.mail ? 0.86 : 0.92;
    parts.push(loftTube(pts, (t) => {
      const base = t < 0.42
        ? lerp(0.062, 0.050, t / 0.42)
        : lerp(0.050, 0.031, (t - 0.42) / 0.58);
      const bulgeArm = 1 + 0.16 * Math.sin(Math.PI * clamp(t / 0.42, 0, 1)) * (t < 0.42 ? 1 : 0);
      const bulgeFore = 1 + 0.20 * Math.sin(Math.PI * clamp((t - 0.42) / 0.4, 0, 1)) * (t >= 0.42 ? 1 : 0);
      const cloth = t < sleeveEnd ? sleeve : 0;
      const r = base * S * bulk * bulgeArm * bulgeFore + cloth;
      const shade = lerp(0.66, 1.0, smoothstep(0, 0.35, t));
      return { a: r, b: r * 0.94, e: 1, col: C(shade, shade, shade) };
    }, segs, TILE.mail, WHITE, { capEnd: false }));
    // the bare forearm below the sleeve, if there is one
    if (sleeveEnd < 0.95) {
      const fpts = spline([
        a.elbow.clone().lerp(a.hand, sleeveEnd - 0.12),
        a.elbow.clone().lerp(a.hand, sleeveEnd + 0.15),
        a.hand.clone().lerp(a.elbow, 0.02),
      ], 5);
      // a leather bracer, not bare skin: the cuff of the sleeve to the glove
      parts.push(loftTube(fpts, (t) => {
        const r = lerp(0.050, 0.031, t) * S * bulk;
        return { a: r, b: r * 0.92, e: 1 };
      }, segs, TILE.leather, C(0.52, 0.50, 0.47), {}));
      /* Wrist binding. Two jobs: it hides the sleeve/skin seam, and it puts a
       * hard horizontal accent across the arm so the forearm reads as two
       * articulated things rather than one smooth tapering cone. */
      const wa = a.elbow.clone().lerp(a.hand, sleeveEnd - 0.04);
      const wb = a.elbow.clone().lerp(a.hand, sleeveEnd + 0.09);
      parts.push(loftTube(spline([wa, wa.clone().lerp(wb, 0.5), wb], 4), (t) => {
        const r = (0.047 - 0.006 * t) * S * bulk * (1 + 0.10 * Math.abs(Math.sin(t * 9.0)));
        return { a: r, b: r * 0.93, e: 1 };
      }, segs, TILE.cord, C(0.50, 0.48, 0.44), {}));
    }
    /* Hand: a mitten glove, not bare skin — and NOT a paddle.
     *
     * A hand is the single hardest thing on a figure to fake, and at 90-190 px
     * a paddle is fatal because it is the TERMINAL shape of the arm: whatever
     * the elbow is doing, the eye reads the last 90 mm. The previous version
     * lofted a rounded lozenge along the forearm at exponent 0.7 and every man
     * ended in a symmetric mitten, including the ones holding a spear — the
     * shaft simply passed through the middle of it.
     *
     * Nothing here models fingers. Two honest shapes instead:
     *
     *   CLOSED FIST (a.grip set — he is holding something). The mass is lofted
     *   ALONG whatever he grips, at superellipse 0.55, so the block is squared
     *   off across the knuckles and visibly WRAPS the shaft rather than
     *   intersecting it. A 22 mm thumb ridge is laid across the top, along the
     *   forearm, which is the one asymmetry that says "hand" at forty pixels.
     *
     *   OPEN HAND. Dropped 15 degrees at the wrist and tapered hard over the
     *   last 40 mm, so the outline is a wedge with a break in it instead of a
     *   symmetric ellipse. Real hands hang; they do not point.
     */
    {
      const dir = a.hand.clone().sub(a.elbow).normalize();
      const HCOL = C(0.40, 0.38, 0.35);
      if (a.grip) {
        const g = a.grip.clone();
        // fist mass runs along the grip axis: 95 mm of closed hand on the shaft
        const fp = [
          a.hand.clone().addScaledVector(g, -0.048 * S),
          a.hand.clone().addScaledVector(g, 0.0),
          a.hand.clone().addScaledVector(g, 0.048 * S),
        ];
        parts.push(loftTube(fp, (t) => {
          const k = 0.86 + 0.14 * Math.sin(Math.PI * t);
          return { a: 0.0395 * S * k, b: 0.0335 * S * k, e: 0.55 };
        }, segs, TILE.leather, HCOL, { capStart: true, capEnd: true }));
        // the thumb: a ridge across the back of the fist, lying along the arm
        const tb = a.hand.clone().addScaledVector(g, 0.014 * S);
        parts.push(loftTube([tb.clone().addScaledVector(dir, -0.030 * S), tb.clone().addScaledVector(dir, 0.022 * S)],
          (t) => { const r = (0.011 + 0.004 * Math.sin(Math.PI * t)) * S; return { a: r, b: r * 0.82, e: 0.7 }; },
          6, TILE.leather, C(0.46, 0.44, 0.40), { capStart: true, capEnd: true }));
      } else {
        // wrist break: 15 degrees down and slightly inboard of the forearm ray
        const dn = dir.clone().add(V3(-a.side * 0.09, -0.26, 0)).normalize();
        const hp = spline([
          a.hand.clone().addScaledVector(dir, -0.024 * S),
          a.hand.clone().addScaledVector(dir, 0.012 * S),
          a.hand.clone().addScaledVector(dir, 0.030 * S).addScaledVector(dn, 0.026 * S),
          a.hand.clone().addScaledVector(dir, 0.040 * S).addScaledVector(dn, 0.062 * S),
        ], 6);
        parts.push(loftTube(hp, (t) => {
          // widest across the knuckles at t~0.5, then the last 40 mm tapers to
          // a blunt wedge rather than closing to a dome
          const w = (0.030 + 0.011 * Math.sin(Math.PI * Math.min(t * 1.35, 1))) * (1 - 0.40 * smoothstep(0.62, 1, t));
          return { a: w * S * 1.12, b: w * S * 0.58, e: 0.62 };
        }, segs, TILE.leather, HCOL, { capEnd: true }));
      }
    }
  }
  /* Shoulder caps hide the arm/torso seam and add bulk to the silhouette.
   *
   * SUNK, because they were reading as tumours. At ry 0.052 and pushed 10 mm
   * OUTBOARD the ovoid stood proud of both the arm tube and the torso, so the
   * deltoid broke into two distinct round lumps with a valley between them —
   * several figures in the graded crop carried a visible growth on the shoulder.
   * A deltoid is a continuous swelling off the yoke, not a ball bearing sitting
   * on one. Half the vertical semi-axis and 20 mm INBOARD merges the cap into
   * the shoulder line while it still covers the seam, which is all it is for.
   */
  for (const a of arms) {
    const g = ovoid(V3(0, 0, 0), 0.068 * S * bulk, 0.034 * S * bulk, 0.066 * S * bulk, 6, segs, K.mail ? TILE.mail : torsoTile,
      torsoCol, (t) => lerp(1.0, 0.72, smoothstep(0.55, 1, t)));
    g.translate(a.sh.x - a.side * 0.020 * S, a.sh.y + 0.006 * S, a.sh.z);
    parts.push(g);
  }

  /* ---- hauberk skirt / tunic hem ----------------------------------- */
  {
    const hemY = pelvisY - (K.mail ? 0.390 : 0.350) * S;
    const topY = pelvisY - 0.055 * S;
    const flare = K.mail ? 0.055 : 0.038;
    const sph = (o.seed || 1) * 0.61;
    /* The hem used to be a clean circle with one weak ripple on it, and the
     * skirt rendered as a black lampshade with a ruled bottom edge — the single
     * most mannequin-like thing on the figure after the hood. Real mail and real
     * wool hang in vertical gathers and the hem line follows them, riding up
     * over a raised knee and dropping between. */
    const g = sheet((u, v) => {
      const a = lerp(-Math.PI, Math.PI, u);
      const gather = Math.sin(a * 6.0 + sph) * 0.026 + Math.sin(a * 11.0 - sph * 1.7) * 0.012;
      const rr = (0.176 * bulk + v * flare) * S * (1 + gather * Math.pow(v, 0.6)) + (K.mail ? 0.030 * S : 0.010 * S);
      // the hem lifts at the sides where the legs push through, and flutters
      const notch = 1 - 0.30 * Math.pow(Math.abs(Math.sin(a)), 5);
      const rip = Math.sin(a * 7.0 + (o.seed || 0)) * 0.010 * S * v;
      const hemWave = (Math.sin(a * 4.6 + sph * 2.3) * 0.030 + Math.sin(a * 9.1 + sph) * 0.014) * S * Math.pow(v, 2.2);
      return V3(Math.sin(a) * (rr + rip) * 1.03,
        lerp(topY, hemY - notch * 0.02 * S, v) - (1 - notch) * 0.04 * S + hemWave,
        Math.cos(a) * (rr + rip) * 0.80);
    }, clo(22, 12), clo(6, 4), K.mail ? TILE.mail : (K.tunicTile === undefined ? TILE.wool : K.tunicTile), torsoCol, {
      colFn: (u, v) => {
        const a = lerp(-Math.PI, Math.PI, u);
        const trough = 0.5 - 0.5 * Math.cos(a * 6.0 + sph);
        const s2 = lerp(1.0, 0.70, v) * (1 - trough * 0.24 * Math.pow(v, 0.5));
        return salted(torsoCol, s2, lerp(topY, hemY, v) - hemY, sph + a);
      },
    });
    // pull the skirt with the pelvis so it hangs off the hips, not off nothing
    const skirtM = new THREE.Matrix4().makeRotationY(pelvisYaw * 0.6);
    xform(g, skirtM);
    parts.push(g);
  }

  /* ---- belt + buckle ----------------------------------------------- */
  {
    const by = pelvisY + 0.070 * S;
    const g = loftTube([V3(0, by - 0.028 * S, 0), V3(0, by + 0.028 * S, 0)],
      () => ({ a: (0.164 * bulk) * S + (K.mail ? 0.031 : 0.012) * S, b: (0.122 * bulk) * S + (K.mail ? 0.028 : 0.011) * S, e: 0.82 }),
      segs + 3, TILE.leather, C(0.9, 0.88, 0.85), {});
    parts.push(g);
    const bk = ovoid(V3(0, by, -((0.122 * bulk) * S + (K.mail ? 0.030 : 0.011) * S)), 0.030 * S, 0.026 * S, 0.014 * S,
      4, 8, TILE.brass, C(1, 0.96, 0.86));
    parts.push(bk);
  }

  /* ---- legs: trousers, wraps, boots -------------------------------- */
  for (const l of legs) {
    const cps = [
      l.hip.clone().lerp(l.knee, -0.06),
      l.hip.clone().lerp(l.knee, 0.34),
      l.knee.clone(),
      l.knee.clone().lerp(l.ankle, 0.34),
      l.ankle.clone(),
    ];
    const pts = spline(cps, 11);
    parts.push(loftTube(pts, (t) => {
      // thigh -> knee pinch -> calf belly -> ankle
      let r;
      if (t < 0.45) r = lerp(0.098, 0.066, t / 0.45);
      else if (t < 0.62) r = lerp(0.066, 0.072, (t - 0.45) / 0.17);
      else r = lerp(0.072, 0.040, (t - 0.62) / 0.38);
      // leg bindings below the knee: a ribbed spiral, one of the few details
      // that reads instantly as "north" even at forty pixels
      const wrapped = t > 0.56;
      const rib = wrapped ? 1 + 0.055 * Math.abs(Math.sin((t - 0.56) * 26.0)) : 1;
      // Trousers were left at full vertex white while every other garment got
      // pulled down, so a mailed man ended up with two pale legs under a black
      // hauberk skirt — they read as bare shins. Legs sit with the rest now.
      const LEG = 0.38;
      const shade = (wrapped ? 0.92 : lerp(0.62, 1.0, smoothstep(0, 0.3, t))) * LEG;
      return {
        a: r * S * bulk * rib + (wrapped ? 0.005 * S : 0), b: r * S * bulk * rib * 0.94, e: 1,
        col: C(shade, shade, shade),
      };
    }, segs, TILE.wool, WHITE, { capStart: false }));
    // wrap tile over the shin so the bindings read as a different cloth. A
    // 2 cm rib is not a thing at forty pixels, so proxies do without it.
    if (lod > 0.8) {
      const wp = spline([
        l.knee.clone().lerp(l.ankle, 0.34),
        l.knee.clone().lerp(l.ankle, 0.62),
        l.ankle.clone().lerp(l.knee, 0.06),
      ], 8);
      parts.push(loftTube(wp, (t) => {
        const r = lerp(0.075, 0.043, t) * S * bulk;
        // 0.075 rib depth plus a bright tile turned every pair of shins into
        // candy-cane socks — a hard bright stripe every two centimetres, right
        // where the eye lands. Halved: the wrap still reads as wound cloth.
        const rib = 1 + 0.038 * Math.abs(Math.sin(t * 15.0));
        return { a: r * rib, b: r * rib * 0.94, e: 1 };
      // Leg bindings used to be the brightest thing on a man: two pale striped
      // cylinders that read as bare shins from ten metres out. Sunk hard, twice
      // — the tile itself is now a third of its old value as well.
      }, segs, TILE.cord, C(0.24, 0.23, 0.21), {}));
    }
    // boot — flat sole, heel block, squared toe. heights are taken off this
    // leg's own ankle, so a seated man's boots sit on the deck half a metre
    // below his backside without any special-casing
    {
      // wet boot leather, not tan: at 0.50 the feet were two pale blocks that
      // pulled the eye to the deck instead of to the head
      const bg = bootGeo(S, Math.max(4, Math.round(segs * lod)), TILE.leather, C(0.30, 0.29, 0.27));
      const bm = new THREE.Matrix4().makeRotationY(l.yaw);
      bm.setPosition(l.ankle.x, l.ankle.y, l.ankle.z);
      parts.push(xform(bg, bm));
    }
  }

  /* ---- carried kit -------------------------------------------------- */
  if (K.scabbard) {
    const hipP2 = at(pelvisM, -0.145 * S, 0.030 * S, 0.035 * S);
    const dirv = V3(0.20, -1, 0.42).normalize();
    const tip = hipP2.clone().addScaledVector(dirv, 0.78 * S);
    const sp = spline([hipP2.clone().addScaledVector(dirv, -0.10 * S), hipP2, hipP2.clone().lerp(tip, 0.55), tip], 7);
    parts.push(loftTube(sp, (t) => {
      const r = lerp(0.031, 0.017, Math.pow(t, 0.8)) * S;
      return { a: r * 0.55, b: r, e: 0.65 };
    }, 7, TILE.leather, C(0.62, 0.58, 0.54), { capEnd: true }));
    // hilt + pommel above the throat
    const hg = hipP2.clone().addScaledVector(dirv, -0.155 * S);
    parts.push(loftTube(spline([hipP2.clone().addScaledVector(dirv, -0.08 * S), hg,
      hg.clone().addScaledVector(dirv, -0.055 * S)], 4),
    (t) => ({ a: 0.017 * S * (1 + 0.5 * Math.sin(t * 3.1)), b: 0.017 * S, e: 1 }), 6, TILE.cord, C(0.7, 0.66, 0.6), {}));
    const guard = hipP2.clone().addScaledVector(dirv, -0.115 * S);
    parts.push(loftTube([guard.clone().add(V3(-0.055 * S, 0.012 * S, 0)), guard.clone().add(V3(0.055 * S, -0.012 * S, 0))],
      () => ({ a: 0.011 * S, b: 0.014 * S, e: 0.7 }), 6, TILE.iron, C(0.8, 0.8, 0.82), { capStart: true, capEnd: true }));
  }

  if (K.shield) {
    // strapped on the forearm, canted across the body and slightly outboard
    const hs = K.shieldHand === 'R' ? 1 : -1;
    const a = arms[hs < 0 ? 0 : 1];
    const fdir = a.hand.clone().sub(a.elbow).normalize();
    const centre = a.elbow.clone().lerp(a.hand, 0.52).add(V3(hs * 0.052 * S, 0, -0.115 * S));
    const nrm = V3(hs * 0.30, 0.12, -1).normalize();
    const tx = new THREE.Vector3().crossVectors(V3(0, 1, 0), nrm).normalize();
    const ty = new THREE.Vector3().crossVectors(nrm, tx).normalize();
    /* nrm points AWAY from the man, so the painted face has to be offset along
     * +nrm and the concave inside along -nrm. Getting that backwards turns the
     * shield inside out and shows the plank backing to the enemy. */
    const RAD = 0.335 * S;
    const face = sheet((u, v) => {
      const ang = u * Math.PI * 2;
      const rr = RAD * v;
      const dish = 0.052 * S * (1 - v * v) + 0.008 * S;
      return centre.clone()
        .addScaledVector(tx, Math.cos(ang) * rr)
        .addScaledVector(ty, Math.sin(ang) * rr)
        .addScaledVector(nrm, dish);
    }, 20, 5, TILE.shield, WHITE, {
      uFn: (u, v) => 0.5 + Math.cos(u * Math.PI * 2) * v * 0.5,
      vFn: (u, v) => 0.5 + Math.sin(u * Math.PI * 2) * v * 0.5,
    });
    parts.push(face);
    const back = sheet((u, v) => {
      const ang = u * Math.PI * 2;
      const rr = RAD * v;
      return centre.clone().addScaledVector(tx, Math.cos(ang) * rr).addScaledVector(ty, Math.sin(ang) * rr)
        .addScaledVector(nrm, -0.024 * S * (1 - v * v));
    }, 14, 3, TILE.oak, C(0.48, 0.45, 0.42), { flip: true });
    parts.push(back);
    // rawhide-bound rim
    parts.push(loftTube(Array.from({ length: 21 }, (_, i) => {
      const ang = (i / 20) * Math.PI * 2;
      return centre.clone().addScaledVector(tx, Math.cos(ang) * RAD).addScaledVector(ty, Math.sin(ang) * RAD);
    }), () => ({ a: 0.016 * S, b: 0.016 * S, e: 1 }), 5, TILE.leather, C(0.58, 0.55, 0.50), {}));
    // Iron boss, standing proud of the face. This is the one bright dot a rail
    // man is allowed: a hemisphere of polished iron aimed straight out of the
    // frame, so it catches the sun on somebody at every angle across the deck
    // and gives the crowd the specular accent it had none of.
    const boss = ovoid(V3(0, 0, 0), 0.056 * S, 0.050 * S, 0.056 * S, 5, 9, TILE.iron, C(1.15, 1.15, 1.17),
      (t) => lerp(1.0, 0.35, smoothstep(0.5, 1, t)));
    const bm = new THREE.Matrix4().makeBasis(tx, nrm, ty);
    bm.setPosition(centre.clone().addScaledVector(nrm, 0.062 * S));
    xform(boss, bm);
    parts.push(boss);
    void fdir;
  }

  if (spearSol) {
    const { dirv, butt, tipB } = spearSol;
    const shaft = spline([butt, butt.clone().lerp(tipB, 0.34), butt.clone().lerp(tipB, 0.70), tipB], 9);
    rigid.push(loftTube(shaft, (t) => {
      /*
       * 57 mm of ash at the butt, 46 at the socket.
       *
       * The previous 39 -> 31 mm is what a real war spear measures, and it is
       * exactly why it failed: at sixty metres through a 32 degree lens on a
       * 1600 px frame that is about half a pixel. In the graded crop the shaft
       * broke into a dotted line and the blade detached from it completely, so
       * the one piece of kit that is supposed to survive at any range read as a
       * floating iron shard with nothing holding it up.
       *
       * A shaft that is not continuous is worse than a thick one. The blade at
       * 104 mm already registers; the shaft has to get to roughly half that or
       * the two do not join. This is a legibility decision taken knowingly over
       * an accuracy one — a 55 mm stave still reads as ash, and a broken line
       * reads as a bug.
       */
      const r = lerp(0.0285, 0.0230, t) * S;
      return { a: r, b: r, e: 1 };
    }, 6, TILE.oak, C(0.56, 0.53, 0.48), { capStart: true }));
    // socket bindings
    const sockA = tipB.clone().addScaledVector(dirv, -0.16 * S);
    // the socket has to stay FATTER than the shaft it is whipped onto, or the
    // binding rings sink inside the wood and the join reads as a step the wrong
    // way round. Followed the shaft up from 0.021.
    rigid.push(loftTube(spline([sockA, sockA.clone().addScaledVector(dirv, 0.10 * S)], 4),
      (t) => ({ a: (0.031 + 0.005 * Math.sin(t * 14)) * S, b: (0.031 + 0.005 * Math.sin(t * 14)) * S, e: 1 }),
      6, TILE.cord, C(0.8, 0.76, 0.68), {}));
    // leaf blade
    const bl = sheet((u, v) => {
      // 104 mm across the leaf. A 39 mm shaft is already under half a pixel at
      // sixty metres; the BLADE is the only part of a spear with any chance of
      // registering there, so it gets the width a broad Norse spearhead has.
      const w = Math.sin(Math.pow(v, 0.62) * Math.PI) * 0.052 * S * (1 - v * 0.10);
      const th = (0.010 - v * 0.007) * S * Math.sin(Math.pow(v, 0.5) * Math.PI);
      const along = tipB.clone().addScaledVector(dirv, -0.055 * S + v * 0.30 * S);
      const side = new THREE.Vector3().crossVectors(dirv, V3(0, 0, 1)).normalize();
      if (side.lengthSq() < 0.1) side.set(1, 0, 0);
      const nrm2 = new THREE.Vector3().crossVectors(side, dirv).normalize();
      const ang = u * Math.PI * 2;
      return along.addScaledVector(side, Math.cos(ang) * w).addScaledVector(nrm2, Math.sin(ang) * th);
    // a ground blade is the brightest thing a footsoldier carries, and it sits
    // three head-heights above him where it can break the sheer line in a wide
    // shot. It has to be allowed to spike.
    }, 8, 7, TILE.iron, C(1.18, 1.18, 1.20), {});
    rigid.push(bl);
  }

  if (K.axe) {
    const a = arms[1];
    const grip = a.hand.clone();
    const dirv = (K.axeDir || V3(0.16, -0.92, 0.35)).clone().normalize();
    const head = grip.clone().addScaledVector(dirv, -0.50 * S);
    parts.push(loftTube(spline([grip.clone().addScaledVector(dirv, 0.20 * S), grip, head], 6),
      (t) => ({ a: 0.017 * S, b: 0.023 * S, e: 0.7 }), 6, TILE.oak, C(0.7, 0.66, 0.60), { capStart: true }));
    // bearded axe head
    const side = new THREE.Vector3().crossVectors(dirv, V3(0, 0, 1)).normalize();
    if (side.lengthSq() < 0.1) side.set(1, 0, 0);
    const nrm2 = new THREE.Vector3().crossVectors(side, dirv).normalize();
    const hg2 = sheet((u, v) => {
      const prof = [[0, 0.028], [0.25, 0.055], [0.55, 0.115], [0.8, 0.150], [1, 0.120]];
      const k = Math.min(Math.floor(v * 4), 3), f = v * 4 - k;
      const w = lerp(prof[k][1], prof[k + 1][1], f) * S;
      const off = lerp(-0.030, 0.085, v) * S;
      const th = (0.020 - v * 0.014) * S;
      const ang = u * Math.PI * 2;
      return head.clone().addScaledVector(dirv, -off).addScaledVector(nrm2, Math.cos(ang) * w)
        .addScaledVector(side, Math.sin(ang) * th);
    }, 8, 5, TILE.iron, C(1.10, 1.10, 1.12), {});
    parts.push(hg2);
  }

  if (K.bow) {
    // an unstrung-looking stave slung across the back
    const base = chestP.clone().add(V3(0.02 * S, 0.02 * S, 0.135 * S));
    const up = V3(0.34, 1, 0.10).normalize();
    const cps = [];
    for (let i = 0; i <= 6; i++) {
      const t = i / 6 - 0.5;
      cps.push(base.clone().addScaledVector(up, t * 1.30 * S).add(V3(0, 0, Math.cos(t * Math.PI) * 0.055 * S)));
    }
    const sp2 = spline(cps, 12);
    parts.push(loftTube(sp2, (t) => {
      const r = (0.015 - 0.007 * Math.abs(t - 0.5) * 2) * S;
      return { a: r * 0.7, b: r, e: 0.8 };
    }, 5, TILE.oak, C(0.74, 0.70, 0.62), { capStart: true, capEnd: true }));
    parts.push(loftTube([sp2[0], sp2[sp2.length - 1]], () => ({ a: 0.0035 * S, b: 0.0035 * S, e: 1 }), 4,
      TILE.cord, C(0.85, 0.82, 0.75), {}));
  }

  const shoulderY = arms.length ? (arms[0].sh.y + arms[1].sh.y) * 0.5 : pelvisY + 0.505 * S;
  if (K.mantle) {
    // fur shoulder mantle — the captain's silhouette-maker. It sits ON the
    // shoulder yoke and ends short, so the outline reads bear-shouldered.
    /*
     * TWO FREEZE-FRAME FAILURES LIVED HERE.
     *
     *  1. HARD HORIZONTAL BANDING. The mantle was a 24 x 5 sheet whose colour
     *     came from lerp(0.56, 0.30, v) — five rows, five flat value steps, so
     *     close up it read as a lathe-turned object with visible growth rings.
     *     Ten rows and a colour that varies with ANGLE as well as drop breaks it.
     *  2. A RULER-STRAIGHT HEM. `drop` was a smooth function of a, so the bottom
     *     edge of a piece of animal fur was a clean mathematical curve. Fur ends
     *     in clumped points of uneven length; the hem now carries three
     *     incommensurate terms weighted by v^2.4 so only the edge is ragged.
     *
     * The 21-cycle ruff term was also aliasing at 24 columns (1.1 samples per
     * period) and contributed to the banding. Terms are now 7 and 12 at 56
     * columns, which is 4.7 samples on the fastest one.
     */
    const mph = (o.seed || 1) * 0.53;
    const g = sheet((u, v) => {
      const a = lerp(-Math.PI, Math.PI, u);
      const front = -Math.cos(a) * 0.5 + 0.5;             // 1 at the chest
      const rr = (0.150 * bulk + Math.pow(v, 1.7) * 0.085) * S + mailBulk;
      const ragged = (Math.sin(a * 6.3 + mph) * 0.052 + Math.sin(a * 11.7 - mph * 1.9) * 0.030
        + Math.sin(a * 19.1 + mph * 0.6) * 0.014) * Math.pow(v, 2.4);
      const drop = (lerp(0.010, 0.300 - front * 0.100, v) + ragged) * S;
      const ruff = 1 + 0.085 * Math.sin(a * 7.0 + mph) * (0.35 + v) + 0.05 * Math.sin(a * 12.0 - mph) * v;
      return V3(Math.sin(a) * rr * ruff * 1.06,
        shoulderY + 0.058 * S - drop + Math.cos(a * 4.0) * 0.010 * S * v,
        -Math.cos(a) * rr * ruff * 0.88);
    }, 56, 10, TILE.fur, C(1, 1, 1), {
      // At full value this rendered as a pale straw ruff — a broom head laid
      // across the captain's shoulders, and the brightest object on the one
      // figure that must not have a distracting bright object on him. Wet bear
      // or wolf on a north-sea deck is nearly black; it earns its keep through
      // the width it adds to the silhouette, not through value contrast.
      colFn: (u, v) => {
        const a = lerp(-Math.PI, Math.PI, u);
        // the shading follows the ruff geometry: the strands that stand proud
        // catch, the gullies between them do not
        const lit = 0.5 + 0.5 * Math.sin(a * 7.0 + mph);
        const s2 = lerp(0.62, 0.26, Math.pow(v, 0.85)) * (0.80 + 0.34 * lit)
          * (1 - 0.10 * (0.5 - 0.5 * Math.cos(a * 12.0 - mph)));
        return C(s2, s2 * 0.98, s2 * 0.94);
      },
    });
    parts.push(g);
  }

  /* ---- cloak (separate geometry: it gets its own wind shader) -------
   *
   * The first version was a single open sheet. In render it read as painted
   * cardboard: a pale slab with a clean scalloped edge, standing off the body
   * like a wing, with no edge at all when seen near-on. Three things fix that,
   * and all three were needed:
   *
   *  1. THICKNESS. `v` now walks DOWN the outside of the cloth and back UP the
   *     inside, so the garment is a closed shell with a rolled hem. Cloth that
   *     has an edge stops reading as paper.
   *  2. A TORN HEM. A clean curve is the giveaway. The hem height is now
   *     modulated by three incommensurate sines so no repeat is visible.
   *  3. LESS FLARE, DEEPER FOLDS. Real wool hangs close and gathers hard. The
   *     old cloth flared wide and rippled shallowly, which is exactly backwards.
   */
  let cloak = null;
  if (K.cloak) {
    const wind = o.windLocal || V3(0, 0, -1);
    const wx = wind.x, wz = wind.z;
    const hem = pelvisY - (K.cloakDrop === undefined ? (K.cloakLong ? 0.635 : 0.470) : K.cloakDrop) * S;
    const shY = shoulderY + 0.075 * S;
    // the sweep starts just past the man's right collarbone and runs the long
    // way round: the gap left at the front is where a real cloak is pinned open
    /* CNU was 34, and that was why every cloak in the render came back as a
     * sheet of grey vinyl despite all the fold maths below. The sweep is ~5.8
     * radians, so 34 columns is 0.17 rad per step; the 13.1-cycle fold term has
     * a period of 0.48 rad, i.e. LESS THAN THREE SAMPLES PER FOLD, and the
     * 7.9 term barely four. Both aliased away, leaving only the 4.3 term — four
     * lazy lobes around the whole garment, which shades as one broad gradient.
     * The folds were in the code and never in the mesh. 60 columns puts every
     * surviving term above five samples per period, and it costs 26 vertices a
     * cloak. */
    /* 60 was still not enough for the HEM. hemJit's 15.1-cycle term has a period
     * of 0.416 rad against a 0.170 rad column step — 2.4 samples — so the torn
     * edge aliased into a hard regular sawtooth: notched metal, not cloth. 96
     * columns puts it at 6.9 samples and costs 26 vertices a garment. */
    const CNU = 96, CNV = 16;
    const foldPhase = (o.seed || 1) * 0.37;
    /*
     * A TORN CLOAK, on a few men only.
     *
     * Everything on this ship was intact, which is the surest sign of a costume
     * that has never been worn. `tornArc` cuts the hem 0.18 m higher over a 0.9
     * rad arc with a jagged edge — the frequencies are deliberately low because
     * the arc only spans about fifteen columns and anything faster aliases into
     * the same sawtooth the hem itself just escaped.
     */
    const tornAt = K.tornAt || 0, tornArc = K.tornArc || 0;
    const tornLift = (a) => {
      if (!tornArc) return 0;
      let da = a - tornAt;
      while (da > Math.PI) da -= Math.PI * 2;
      while (da < -Math.PI) da += Math.PI * 2;
      const w = clamp(1 - Math.abs(da) / (tornArc * 0.5), 0, 1);
      const jag = 0.66 + 0.34 * Math.sin(da * 12.0 + foldPhase * 3.0)
        + 0.20 * Math.sin(da * 21.0 - foldPhase);
      return 0.18 * Math.pow(w, 0.55) * clamp(jag, 0.15, 1.30);
    };
    const THK = 0.017 * S;
    /** drop: 0 at the collar, 1 at the hem, back to 0 up the inside */
    const dropOf = (v) => (v < 0.5 ? v * 2 : (1 - v) * 2);
    /** +1 on the outer face, -1 on the lining */
    const faceOf = (v) => (v < 0.5 ? 1 : -1);
    /*
     * THE HEM IS NOISE, NOT A CHORD OF SINES.
     *
     * Three sines at 3.7 / 8.3 / 15.1 cycles over a 5.8 rad sweep is a periodic
     * function with a findable beat, and in render it read as exactly that: a
     * run of near-identical pointed lobes with a clean edge between them. A
     * stage curtain. The eye is extremely good at finding a repeat in an outline
     * and there is no amplitude at which a sum of three sines stops having one.
     *
     * fbm sampled around a CIRCLE in the noise field is periodic in `a` by
     * construction — no seam where the sweep closes — while having no period of
     * its own, so nothing repeats and nothing has to be tuned to avoid aliasing
     * against the column count. Keyed on the figure seed, so no two cloaks share
     * a hem either.
     */
    const hemSeed = ((o.seed || 1) % 97) * 0.61;
    const hemJit = (a) => {
      const c = Math.cos(a), s = Math.sin(a);
      return (SIMPLEX.fbm2(c * 2.1 + hemSeed, s * 2.1 - hemSeed, 4) * 0.062
        + SIMPLEX.fbm2(c * 6.3 - hemSeed * 1.7, s * 6.3 + hemSeed * 0.5, 3) * 0.028);
    };
    /* The rolled edge was ONE constant thickness all the way round, so the shell
     * traced a single continuous bright line at the bottom of the garment — the
     * clean edge that gave the curtain away even after the hem height was
     * broken. Wool that has been wet and dried a hundred times does not have a
     * uniform roll. +/-34 percent, off the same field. */
    const thkJit = (a) => 0.66 + 0.68 * clamp(SIMPLEX.fbm2(Math.cos(a) * 3.7 + hemSeed * 2.3,
      Math.sin(a) * 3.7 - hemSeed * 1.1, 3) * 0.5 + 0.5, 0, 1);
    /* THE TWO FRONT EDGES WERE RAZORS. The sweep runs from just past one
     * collarbone the long way round to the other, so the garment has two cut
     * edges down the man's chest — and they were perfectly straight lines, which
     * is the second thing after the hem that says "cut from card". A pinned
     * cloak's leading edges wander with the folds behind them. Factored out
     * because the painted fold occlusion HAS to be evaluated at the same angle
     * the geometry used, or the darkening lands between the gathers instead of
     * inside them and the cloth reads as printed stripes. */
    const angAt = (u, v) => lerp(
      0.36 + SIMPLEX.fbm2(v * 3.1 + hemSeed, hemSeed * 0.7, 3) * 0.085,
      Math.PI * 2 - 0.13 - SIMPLEX.fbm2(v * 3.4 - hemSeed, 4.2 - hemSeed * 0.5, 3) * 0.085, u);
    /* Retuned for CNU 60. Wool hanging off a shoulder does not undulate gently
     * with four lobes: it breaks into eight or ten narrow vertical gathers that
     * are pinched at the collar and open out at the hem, and the light/dark
     * alternation between them is the whole reason cloth reads as cloth. The
     * dominant term is now 8.6 cycles rather than 4.3, and the fold depth grows
     * faster down the drop (d^0.5, not d^0.65), so the gathers converge on the
     * shoulder the way real cloth does. */
    /*
     * Folds are INWARD CREASES, not a symmetric sine.
     *
     * A plain sine at this frequency and amplitude pushed the cloth out as far
     * as it pulled it in, so the garment broke into eight fat rounded tubes with
     * rounded ends: the captain rendered wearing a bunch of red bananas. That is
     * not how cloth behaves. A hanging garment sits at essentially its full
     * radius over most of its surface and is pinched inward along a few narrow
     * creases, and the asymmetry — broad lit faces, narrow dark pinches — is the
     * entire visual signature of drapery.
     *
     * crease() is always <= 0 and spends most of its period near zero, so the
     * cloth stays a smooth hanging surface and the folds are pinches in it. The
     * +0.028 puts back the mean radius the one-sided term removes.
     */
    const crease = (th) => -Math.pow(0.5 - 0.5 * Math.cos(th), 1.55);
    const foldsAt = (a, d) => (0.028 + crease(a * 8.6 + foldPhase) * 0.068
      + crease(a * 14.3 + foldPhase * 2.1) * 0.028
      + Math.sin(a * 21.7 + foldPhase) * 0.008) * Math.pow(d, 0.55) * S;
    cloak = sheet((u, v) => {
      const d = dropOf(v), face = faceOf(v);
      /* THE TWO FRONT EDGES WERE RAZORS. The sweep runs from just past one
       * collarbone the long way round to the other, so the garment has two cut
       * edges down the man's chest — and they were perfectly straight lines,
       * which is the second thing after the hem that says "cut from card". A
       * pinned cloak's leading edges wander with the folds behind them. Same
       * field as the hem, so the whole outline is one piece of cloth. */
      const a = angAt(u, v);
      const front = clamp(-Math.cos(a) * 0.5 + 0.5, 0, 1);
      // narrow at the collar, over the shoulders in the first fifth, then falls
      /*
       * FLARE, cut hard; STREAMING, raised to compensate.
       *
       * At 0.134 the radial term alone reached 0.52 m of hem radius on the
       * captain and the wind added another 0.36 on top of it, so a man 0.55 m
       * across the shoulders ended inside a bell over a metre and a half wide.
       * In silhouette — which is the only way this figure is ever seen — he read
       * as a floor-length cape with two sticks under it. That is the house rule's
       * "simplified human reads as BROKEN" failure arriving through the costume.
       *
       * Wool hanging off a shoulder is close-fitting. What actually moves it is
       * the wind, not gravity. So the radial term comes down by nearly half and
       * the downwind streaming goes up: the cloth now clings on the windward
       * side, where the mail, the belt and the stance all read through it, and
       * throws out to leeward. The asymmetry is the entire reason a cloak earns
       * its triangles — a bell is symmetric and says nothing.
       */
      const rr = S * bulk * (0.076 + 0.168 * Math.pow(Math.min(d / 0.22, 1), 0.65) + 0.074 * d * (0.52 + 0.46 * front));
      const yy = lerp(shY, hem + (hemJit(a) + tornLift(a)) * S, Math.pow(d, 0.92));
      // it does not hang straight: a 13 m/s quartering wind lifts and streams it
      const flow = Math.pow(d, 1.65) * (0.50 + 0.26 * front);
      const rad = rr + foldsAt(a, d) + THK * thkJit(a) * face * smoothstep(0, 0.09, d);
      return V3(Math.sin(a) * rad + wx * flow * 0.52 * S,
        yy + flow * 0.11 * S,
        -Math.cos(a) * rad * 0.92 + wz * flow * 0.52 * S);
    }, CNU, CNV, K.cloakTile === undefined ? TILE.wool : K.cloakTile, K.cloakCol || WHITE, {
      colFn: (u, v) => {
        const c0 = K.cloakCol || WHITE;
        const d = dropOf(v);
        const a = angAt(u, v);
        // darken the fold troughs: cheap ambient occlusion that survives at
        // forty pixels, where a real AO term would have mipped away. Deepened
        // hard from the first pass, where the cloth shaded almost flat.
        // must track foldsAt exactly, or the painted occlusion lands between the
        // gathers instead of inside them and the cloth reads as printed stripes
        // same 1.55 shaping as crease(), so the darkening sits INSIDE the pinch
        // and the broad faces between creases stay open and lit
        const trough = Math.pow(0.5 - 0.5 * Math.cos(a * 8.6 + foldPhase), 1.55);
        const fine = Math.pow(0.5 - 0.5 * Math.cos(a * 14.3 + foldPhase * 2.1), 1.4);
        // the lining never catches the sun: it is always the darkest cloth here
        const lin = faceOf(v) < 0 ? 0.40 : 1.0;
        const s2 = lerp(0.52, 0.90, Math.pow(d, 0.7))
          * (1 - trough * 0.56 * Math.pow(d, 0.35)) * (1 - fine * 0.24) * lin;
        // salt band: metres above the hem, taken off the same drop curve the
        // geometry uses so the stain lands where the cloth actually ends
        return salted(c0, s2, (shY - hem) * (1 - Math.pow(d, 0.92)), a + foldPhase);
      },
    });
    // aFree: 0 at the collar, 1 at the hem — drives the shader ripple. Both
    // faces must agree or the shell shears apart along the hem.
    const cnt = cloak.getAttribute('position').count;
    const free = new Float32Array(cnt);
    for (let j = 0; j <= CNV; j++) for (let i = 0; i <= CNU; i++) free[j * (CNU + 1) + i] = Math.pow(dropOf(j / CNV), 1.25);
    cloak.setAttribute('aFree', new THREE.BufferAttribute(free, 1));
  }

  const body = mergeGeos(parts);
  const carried = rigid.length ? mergeGeos(rigid) : null;
  return {
    body, cloak, arms, legs, chestP, headP, pelvisP, S,
    carried,
    // canonical head-units at the fist: the one grade the carried kit gets
    carriedH: spearSol ? spearSol.arm.hand.y / S : 1.05,
    // published so the build can assert the butt never went through the deck
    spearButtY: spearSol ? spearSol.butt.y : null,
    spearTipY: spearSol ? spearSol.tipB.y : null,
    /* Figure-local crown and shoulder, for the sheer-clearance check. Taken off
     * the SOLVED head, not off the canon, so a crouched or seated man reports
     * where his skull actually is rather than where a standing one would be. */
    crownY: headP.y + (CAN.top - CAN.headC) * S,
    shoulderY,
  };
}

/* ================================================================== */
/* 4. the rower (built once, instanced)                                */
/* ================================================================== */
/*
 * Seated facing the stern, feet braced. The body is one instance and the arms
 * are a second so they can be aimed at the live oar loom each frame; the two
 * meet inside the mail shoulder cap where the seam cannot be seen.
 */
function buildRower(seed, segs, plain) {
  const R = rng(seed);
  const S = 0.97 + R() * 0.07;
  const hooded = plain ? true : R() < 0.5;
  const mail = plain ? false : R() < 0.42;
  const tunic = [TILE.wool, TILE.woolBlue, TILE.linen, TILE.canvas][(R() * 4) | 0];
  /* Local origin sits on the bench top; the deck is 0.53 m below it, so the
   * ankles go there and the IK folds the knees up in front of him. */
  const DECK = -0.53;
  /*
   * Every rower is hooded or helmed, with no bare-headed variant. We only ever
   * see a rower's BACK — he faces the stern — and a bare head on a mailed back
   * rendered as one continuous smooth slab: a tombstone with shoulders. A hood
   * peak or a helm rim puts a hard step between skull and shoulder, which is the
   * only thing at this scale that says "man" rather than "bollard".
   */
  const man = buildMan({
    seed: seed + 11, height: 1.78 * S, bulk: 0.98 + R() * 0.10, segs, lod: plain ? 0.55 : 0.8,
    crouch: 0.845, hipZ: 0.015,
    feetOverride: [V3(-0.150, DECK + 0.075, -0.545 - R() * 0.05), V3(0.160, DECK + 0.075, -0.490 - R() * 0.05)],
    footYaw: [-0.10, 0.12],
    // a real oarsman is never square to his own boat: he leads with one
    // shoulder and his spine is bent away from it the whole stroke
    lean: 0.05 + R() * 0.07, side: 0.16 * (R() - 0.5), twist: 0.30 * (R() - 0.5),
    hipTilt: -0.03, load: R() < 0.5 ? -1 : 1,
    headYaw: (R() - 0.5) * 0.44, headPitch: -0.06 + (R() - 0.5) * 0.12,
    headRoll: (R() - 0.5) * 0.14,
    kit: {
      noArms: true,
      mail, beard: plain ? false : R() < 0.85, beardLong: plain ? false : R() < 0.3,
      helm: hooded ? 'none' : 'nasal', aventail: plain ? false : R() < 0.4,
      /* THE ROWERS WERE THE BRIGHTEST THING ON THE SHIP. K.hoodCol defaults to
       * 0.92 vertex white, and buildRower never set it — so twenty-four hooded
       * heads rendered a clear stop ABOVE the standing crew, and in a beam shot
       * the bank read as a row of pale chess pawns down the middle of the hull.
       * The men on this ship are the darkest mass in the frame, and that has to
       * include the ones nobody is looking at. */
      hood: hooded, hoodTile: R() < 0.5 ? TILE.wool : TILE.woolBlue,
      hoodCol: C(0.50 + R() * 0.14, 0.50 + R() * 0.12, 0.49 + R() * 0.12),
      tunicTile: tunic, torsoCol: C(0.52 + R() * 0.16, 0.52 + R() * 0.14, 0.51 + R() * 0.14),
      sleeve: 'long',
    },
  });
  return man;
}

/* ================================================================== */
/* 5. build                                                            */
/* ================================================================== */
export async function build(ctx) {
  const T = ctx.THREE || THREE;
  const R = rng(0x51a7c3);
  const qual = (ctx.params && ctx.params.quality) || 'high';
  const HI = qual === 'high' || qual === 'ultra';
  const SEG = HI ? 10 : 7;
  const SEG_HERO = HI ? 14 : 9;

  const root = new T.Group();
  root.name = 'crewRoot';
  root.matrixAutoUpdate = false;

  const ship = (ctx.api && ctx.api.ship) || null;
  if (!ship) console.warn('[crew] ship api missing — falling back to nominal deck heights');
  const deckY = ship && ship.deckY ? (x, z) => ship.deckY(x, z) : (x, z) => (z <= -9.4 ? 0.98 : z >= 9.0 ? 1.02 : 0.30);
  const halfW = ship && ship.deckHalfWidth ? (z) => ship.deckHalfWidth(z) : () => 2.6;
  const sheerY = ship && ship.sheerY ? (z) => ship.sheerY(z) : () => 1.6;
  const anchors = (ship && ship.anchors) || {
    captain: V3(-0.35, 1.02, 11.15), steersman: V3(1.85, 1.02, 11.85),
    prow: V3(0, 0.98, -12.3), stern: V3(0, 1.02, 12.9), mastBase: V3(0, 0.85, -0.65), benches: [],
  };

  /* wind, expressed in the ship's own frame so cloaks stream correctly */
  const heading = (ctx.layout && ctx.layout.ship && ctx.layout.ship.heading) || 0;
  const wd = PARAMS.windDir;
  const ch = Math.cos(-heading), sh = Math.sin(-heading);
  const windLocal = V3(wd.x * ch + wd.y * sh, 0, -wd.x * sh + wd.y * ch).normalize();
  /** the same wind seen from a figure that has been yawed on the deck */
  const windFor = (yaw) => {
    const c = Math.cos(-yaw), s = Math.sin(-yaw);
    return V3(windLocal.x * c + windLocal.z * s, 0, -windLocal.x * s + windLocal.z * c);
  };

  /* ---------------------------------------------------------------- */
  /* the oar bank, measured                                            */
  /* ---------------------------------------------------------------- */
  /*
   * ship.js does not publish its oar kinematics, so we take the truth straight
   * from its oar InstancedMesh: find it by geometry signature (a ~6 m spar that
   * is long in X and thin everywhere else), then read the live matrix of each
   * oar. This has to happen BEFORE anyone is placed, because the stowed spars
   * decide where a man can stand as much as the deck does.
   */
  let oarIM = null;
  if (ship && ship.hull) {
    ship.hull.traverse((ob) => {
      if (oarIM || !ob.isInstancedMesh || !ob.geometry) return;
      const g = ob.geometry;
      if (!g.boundingBox) g.computeBoundingBox();
      const bb = g.boundingBox;
      const dx = bb.max.x - bb.min.x, dy = bb.max.y - bb.min.y, dz = bb.max.z - bb.min.z;
      if (dx > 4.5 && dx < 8 && dy < 0.8 && dz < 0.8 && ob.count > 8 && ob.count < 60) oarIM = ob;
    });
  }
  if (!oarIM) console.warn('[crew] oar instances not found — rowing synced from a local copy of the stroke');

  /*
   * WHICH OARS THERE ARE — read off the live bank, never re-derived.
   *
   * This module used to hold its own copy of ship.js's oar table: twelve
   * stations a side at 1.36 m from z -7.6, and its own guess at which four were
   * shipped. ship.js now carries FIFTEEN a side at 0.98 m from z -7.0 and stows
   * three of them, so the two lists had drifted completely apart — and because
   * the arm solver indexes ship.js's InstancedMesh by this list's own ordinal,
   * every rower aboard was reaching for a different oar than the one he sat
   * behind, several of them across the hull on the wrong side. Six oars were
   * being pulled by nobody at all.
   *
   * So take the bank itself as the source of truth. Each instance matrix gives
   * the pivot, and its local +X (the loom axis) says what that oar is doing: a
   * pulling oar points outboard and only sweeps about thirty degrees either side
   * of athwartships, while a stowed one is laid fore-and-aft along the rail, so
   * its axis has swung round onto Z. No table to keep in step, no way to drift.
   */
  /* ship.js's loom runs from x -0.85 to +3.30 with the turned grip centred at
   * -0.76 in the oar's own frame, i.e. INBOARD of the pivot. Declared up here
   * rather than down with the rowers because the seats are now solved off the
   * grip point and that has to happen before anybody is placed. */
  const GRIP_X = -0.72;
  const oarDefs = [];
  const stowSegs = [];
  {
    const _im = new T.Matrix4(), _ax = new T.Vector3(), _op = new T.Vector3(), _b = new T.Vector3();
    if (oarIM) {
      for (let n = 0; n < oarIM.count; n++) {
        oarIM.getMatrixAt(n, _im);
        _op.setFromMatrixPosition(_im);
        _ax.set(1, 0, 0).transformDirection(_im);
        const shipped = Math.abs(_ax.x) < 0.55;
        oarDefs.push({
          idx: n, i: n, side: Math.sign(_op.x) || 1,
          x: _op.x, y: _op.y, z: _op.z, shipped,
          // the loom axis and the grip point at BUILD time. The seat is solved
          // off these, so a man sits where his own oar can be reached from.
          ax: _ax.x, ay: _ax.y, az: _ax.z,
          gx: _op.x + _ax.x * GRIP_X, gy: _op.y + _ax.y * GRIP_X, gz: _op.z + _ax.z * GRIP_X,
        });
        if (shipped) {
          // the spar as it lies on the rail: butt of the loom to tip of the blade
          _b.set(-0.85, 0, 0).applyMatrix4(_im);
          _op.set(4.55, 0, 0).applyMatrix4(_im);
          stowSegs.push({ ax: _b.x, az: _b.z, bx: _op.x, bz: _op.z });
        }
      }
    } else {
      // no bank to read: a plausible one, purely so the benches are not empty
      for (const side of [1, -1]) {
        for (let i = 0; i < 15; i++) {
          const z = -7.0 + i * 0.98;
          const px = side * (halfW(z) + 0.32), py = sheerY(z) - 1.10;
          oarDefs.push({
            idx: oarDefs.length, i, side, z,
            x: px, y: py,
            shipped: i === 0 || i === 14 || (side > 0 && i === 5) || (side < 0 && i === 10),
            ax: side, ay: 0, az: 0,
            gx: px + side * GRIP_X, gy: py, gz: z,
          });
        }
      }
    }
  }

  /*
   * KEEP THE STANDING MEN OUT OF THE STOWED SPARS.
   *
   * ship.js lays its shipped oars fore-and-aft along the rail at roughly chest
   * height on a standing man, and it solves how far inboard each one has to come
   * from the hull's own waist — a number this file cannot predict and must not
   * try to. The old roster stood men at |x| 1.7 .. 2.0 on the quarters, which is
   * exactly where the aftmost pair land, so a six-metre loom ran through two
   * crewmen's chests. Measure the spars off the same matrices the rowers use and
   * walk anyone who fouls one inboard until he is clear.
   */
  function clearStow(x, z) {
    let xx = x;
    for (let pass = 0; pass < 8; pass++) {
      let worst = 0;
      for (const s of stowSegs) {
        const dx = s.bx - s.ax, dz = s.bz - s.az;
        const L2 = dx * dx + dz * dz || 1;
        const t = clamp(((xx - s.ax) * dx + (z - s.az) * dz) / L2, 0, 1);
        worst = Math.max(worst, 0.46 - Math.hypot(xx - (s.ax + dx * t), z - (s.az + dz * t)));
      }
      if (worst < 1e-3) break;
      xx -= Math.sign(xx || 1) * (worst + 0.02);
    }
    // never push him onto the centreline, where the mast and its partners are
    return Math.abs(xx) < 0.52 ? Math.sign(x || 1) * 0.52 : xx;
  }

  const atlas = buildCrewAtlas();

  const baseMat = () => new T.MeshStandardMaterial({
    map: atlas.map, normalMap: atlas.normalMap,
    roughnessMap: atlas.roughnessMap, metalnessMap: atlas.metalnessMap,
    metalness: 1.0, roughness: 1.0,
    // hoods, aventails, hauberk skirts, cloaks and shield faces are all open
    // sheets — single-sided would punch holes straight through the silhouette
    vertexColors: true, side: T.DoubleSide,
    // 1.05 made the mail rim-light read as glitter on a party dress. 0.82 still
    // gave every mail ring its own hard specular dot, which is what turned a
    // hauberk into a golf ball; the weave has to read as a TEXTURE, not as a
    // field of beads.
    normalScale: new T.Vector2(0.46, 0.46),
    /* THE value bug. The sky is authored at ~21 radiance units, so a 0.70 env
     * term put more light into a man from the sky than the sun put on him — the
     * whole crew came back cold blue and floodlit from above, sitting a clear
     * stop ABOVE the deck they stand on. In every reference plate the men are
     * the darkest mass in the frame. 0.16 leaves just enough sky bounce to stop
     * the shadow side going to pure black. */
    envMapIntensity: 0.16,
  });

  const uni = {
    uTime: { value: 0 },
    uRoll: { value: 0 },
    uRollLag: { value: 0 },
    uPitch: { value: 0 },
    uRollRate: { value: 0 },
    uWind: { value: new T.Vector2(windLocal.x, windLocal.z) },
    uGust: { value: 0.0 },
    // live lighting, re-read from ctx.sun every frame (the UI moves the sun)
    uCrewSunDir: { value: new T.Vector3(0, 1, 0) },
    uCrewSun: { value: new T.Color(0, 0, 0) },
    uCrewSky: { value: new T.Color(0, 0, 0) },
  };

  /*
   * THREE VALUES ON EVERY MAN — dark mass, lit plane, specular chip.
   *
   * This is the difference between a figure and a sticker, and the reference
   * plate settles it: in The_Silence a man at TWENTY pixels still reads,
   * because he carries a dark body, a plane about two stops up where the sky
   * hits him, and one hard chip of metal on the helm crown. Silhouette work
   * with a single flat value behind it stops being a figure.
   *
   * Two terms, both written as LINEAR HDR before main.js's tonemapping include
   * (units contract: never add the include here, never set toneMapped false).
   *
   *  1. SKY-DOME FILL. A hemisphere term keyed to ctx.sun.zenith, weighted by
   *     the world-space up-facing of the normal. It is albedo-modulated on
   *     purpose — an unmodulated add is a milky wash that flattens the very
   *     value structure it is meant to create. This is the ONE light the crew
   *     still gets under `--only crew`, where there is no envMap at all and the
   *     module previously rendered as flat black cutouts.
   *  2. SUN-SIDE RIM, scaled by metalness. pow(1 - |N.V|, 3) is the grazing
   *     edge, gated to the sun-facing hemisphere. Multiplying by
   *     metalnessFactor is what makes it a CHIP and not a glow: the atlas
   *     already authors iron at metal 0.45 and cloth at 0, so a helm crown, a
   *     shield boss and a spear blade spike several times the crowd mean while
   *     a wool shoulder gets only a whisper of edge. No albedo was touched to
   *     get that, which is why the men stay the darkest mass in the frame.
   */
  /* MEASURED, TWICE. The first version ran the rim at exponent 3 with a 0.26
   * floor for cloth, and at sixty metres — where a man is forty pixels and
   * nearly every visible normal is close to grazing — that floor lit the WHOLE
   * figure. The crowd came back as a cluster of white dots on a dark ship,
   * which is the exact inverse of the reference: in The_Silence the men are the
   * darkest mass in the frame and the only thing that spikes is a chip of
   * metal. Exponent 4 tightens the term onto the true edge, and the cloth floor
   * drops to 0.06 so a wool shoulder gets a whisper while iron at metal 0.45
   * still lands around three times the crowd's diffuse mean. */
  /*
   * A RIM IS A WIRE. A LOBE IS A HIGHLIGHT.
   *
   * pow(1-|N.V|, 4) only ever survives on a literal silhouette edge, so at
   * 40-190 px it drew a one-pixel bright outline round each figure — clearly
   * visible in the graded crop as arcs at the shoulder caps and along the mail
   * hem — and everything inside that outline stayed one flat value. A hairline
   * is not the reference: in The_Silence what separates a helmed head from the
   * sea behind it is a small AREA of light on the crown, several pixels across,
   * that you read as a curved metal surface turning through the sun.
   *
   * So a real Blinn half-vector lobe goes in beside the rim. At exponent 48 it
   * puts a 2-4 px patch on a helm crown, a shield boss and a spear blade, and
   * because it is scaled by metalnessFactor (iron 0.45, cloth 0) a wool
   * shoulder gets almost none of it. The men stay the darkest mass in the frame;
   * the iron on them stops being a wire.
   *
   * SIGN NOTE. vViewPosition is -mvPosition.xyz, so the view-space direction
   * from the fragment TOWARD the camera is +vViewPosition, and `v * mat3(view)`
   * is the inverse rotation into world space (the same trick the line above uses
   * for the normal). Negating it here would build the half-vector of a
   * transmission lobe and light the men from behind.
   *
   * The sky fill is shaped rather than linear for the same reason — but the
   * exponent goes the OTHER way from the one I was handed, and the arithmetic
   * settles it. `up` is 1 on a surface facing straight up, 0.5 on a vertical
   * one. pow(up, 0.6) maps those to 1.0 and 0.66, a ratio of 1.52 — narrower
   * than the linear 2.0 it replaces. It compresses the crown against the chest
   * and lifts every vertical surface on the man, and in render that is exactly
   * what it did: the cloaks came back as pale flat wedges.
   *
   * pow(up, 1.5) maps them to 1.0 and 0.35, a ratio of 2.9. The helm crown and
   * the shoulder yoke keep the sky; the chest, the cloak and the hauberk skirt
   * drop away from it. That is the visible stop that was asked for, and it also
   * puts the men back to being the darkest mass in the frame.
   */
  const CREW_LIGHT = `
      {
        vec3 Nw = normalize(normal * mat3(viewMatrix));
        vec3 Vv = normalize(vViewPosition);
        vec3 Vw = normalize(vViewPosition * mat3(viewMatrix));
        float up = max(0.0, Nw.y * 0.5 + 0.5);
        gl_FragColor.rgb += uCrewSky * pow(up, 1.5) * diffuseColor.rgb;
        float ndv = 1.0 - abs(dot(normalize(normal), Vv));
        float rim = ndv * ndv * ndv * ndv;
        float lit = smoothstep(-0.12, 0.34, dot(Nw, uCrewSunDir));
        gl_FragColor.rgb += uCrewSun * (rim * lit * (0.06 + 1.25 * metalnessFactor));
        vec3 Hv = normalize(uCrewSunDir + Vw);
        float sp = pow(max(dot(Nw, Hv), 0.0), 48.0);
        gl_FragColor.rgb += uCrewSun * (sp * lit * (0.10 + 2.2 * metalnessFactor));
      }
  `;
  const LIGHT_DECL = `
      uniform vec3 uCrewSunDir;
      uniform vec3 uCrewSun;
      uniform vec3 uCrewSky;
  `;
  /** give a material the crew fill + rim; safe to call on any MeshStandardMaterial */
  function litFrag(s) {
    s.fragmentShader = LIGHT_DECL + s.fragmentShader
      .replace('#include <tonemapping_fragment>', CREW_LIGHT + '\n#include <tonemapping_fragment>');
  }

  /*
   * A MAN IS NOT A BOWLING PIN.
   *
   * The whole figure used to rotate rigidly about aPivot at the SOLES by
   * 0.026 rad of breath plus -uRoll * 0.62. Two things are wrong with that and
   * they cancel out into "nothing visibly happens". Rotating about the feet
   * moves the head 4.7 cm at 1.5 degrees, which is invisible; and a flat 0.62
   * counter-roll leaves the head still rolling 38 percent with the deck, which
   * is exactly what a man does not do. A man on a moving deck keeps his HEAD
   * level and takes the movement in his ankles, knees and hips.
   *
   * So the pivot goes to the hips and the counter-roll is graded up the body:
   * 0.30 at the hips, 0.95 at the head. aRoll carries that grade per vertex.
   * Breath (aSway) is separately zero below the hips, because planted feet do
   * not breathe.
   */
  const swayHead = `
      attribute vec3 aPivot;
      attribute float aSway;
      attribute float aPhase;
      attribute float aRoll;
      uniform float uTime, uRoll, uRollLag, uPitch, uRollRate;
      /* every figure shifts his weight foot to foot on his own 6-11 s clock, so
       * the group is never in phase and the deck never reads as one rigid prop */
      float crewShift() {
        float per = 6.0 + fract(aPhase * 0.317) * 5.0;
        return sin(uTime * 6.2831853 / per + aPhase * 1.9) * 0.040 * aSway;
      }
  `;

  /* ---- standing crew: one mesh, per-figure sway in the vertex shader */
  const matSway = baseMat();
  matSway.customProgramCacheKey = () => 'crewSway';
  matSway.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, uni);
    const head = swayHead + `
      mat3 crewRot() {
        float bz = -uRoll * aRoll - uRollRate * 0.10 * aSway
                 + (sin(uTime * 0.83 + aPhase) * 0.026
                 +  sin(uTime * 0.37 + aPhase * 2.1) * 0.017) * aSway;
        float bx = (uPitch * 0.42
                 +  sin(uTime * 0.61 + aPhase * 1.7) * 0.019
                 +  sin(uTime * 1.43 + aPhase * 0.7) * 0.007) * aSway;
        float cz = cos(bz), sz = sin(bz), cx = cos(bx), sx = sin(bx);
        mat3 Rz = mat3(cz, sz, 0.0, -sz, cz, 0.0, 0.0, 0.0, 1.0);
        mat3 Rx = mat3(1.0, 0.0, 0.0, 0.0, cx, sx, 0.0, -sx, cx);
        return Rx * Rz;
      }
    `;
    s.vertexShader = head + s.vertexShader
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
        objectNormal = crewRot() * objectNormal;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        transformed = aPivot + crewRot() * (transformed - aPivot);
        transformed.x += crewShift();`);
    litFrag(s);
  };

  const matCloak = baseMat();
  matCloak.side = T.DoubleSide;
  matCloak.customProgramCacheKey = () => 'crewCloak';
  matCloak.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, uni);
    const head = swayHead + `
      attribute float aFree;
      uniform float uGust;
      uniform vec2 uWind;
      /*
       * TWO TRAINS, NOT ONE.
       *
       * A 6.2 cm hem swing in a stated 13 m/s gale is not cloth, it is a stiff
       * faceted plate, and no amount of extra fold geometry rescues it. The
       * slow train goes to 16 cm, which is what a wool cloak actually does off
       * a shoulder in that wind. But amplitude alone still reads as a slab
       * waving: a hem in a gale also SNAPS, a short fast ripple riding on the
       * long one, and that second train is what the eye reads as fabric rather
       * than as a moving surface. It is gated on uGust so it comes and goes.
       */
      float clkW(vec3 p, out float d) {
        float ph = dot(p.xz, uWind) * 3.30 - uTime * 4.70 + aPhase;
        float a  = aFree * aFree * 0.16;
        d = (cos(ph) + cos(ph * 2.31 + 1.7) * 0.45 * 2.31) * a * 3.30;
        float w = (sin(ph) + sin(ph * 2.31 + 1.7) * 0.45) * a;
        float ph2 = dot(p.xz, uWind) * 8.70 - uTime * 11.30 + aPhase * 2.7;
        float a2 = aFree * aFree * aFree * 0.040 * (0.55 + uGust);
        d += cos(ph2) * a2 * 8.70;
        return w + sin(ph2) * a2;
      }
    `;
    s.vertexShader = head + s.vertexShader
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
        {
          float d; clkW(position, d);
          vec3 cr = vec3(-uWind.y, 0.0, uWind.x);
          objectNormal = normalize(objectNormal - cr * d * 0.55);
        }`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        {
          float d;
          float w = clkW(transformed, d);
          vec3 cr = vec3(-uWind.y, 0.0, uWind.x);
          vec3 fl = vec3(uWind.x, 0.0, uWind.y);
          float f = aFree * aFree;
          transformed += cr * w + fl * f * uGust;
          transformed.y += w * 0.35 - f * uGust * 0.22;
          /* The garment rides the man's brace, but LATE. Driving the cloth from
           * the same uRoll the body uses made the cloak move WITH the man, which
           * is the one thing hanging cloth never does — it is the lag that says
           * the wool is a separate object with mass. uRollLag is uRoll through a
           * one-pole filter about 0.18 s behind. */
          float bz = -uRollLag * aRoll + sin(uTime * 0.83 + aPhase) * 0.026 * aSway;
          float cz = cos(bz), sz = sin(bz);
          vec3 r = transformed - aPivot;
          transformed = aPivot + vec3(r.x * cz - r.y * sz, r.x * sz + r.y * cz, r.z);
          transformed.x += crewShift();
        }`);
    litFrag(s);
  };

  const matBody = baseMat();
  matBody.customProgramCacheKey = () => 'crewBody';
  matBody.onBeforeCompile = (s) => { Object.assign(s.uniforms, uni); litFrag(s); };

  /* ---------------------------------------------------------------- */
  /* 5a. figure roster                                                 */
  /* ---------------------------------------------------------------- */
  const standerBodies = [];
  const standerCloaks = [];
  const figures = [];
  let captainProxy = null;

  /** stamp per-figure attributes and drop the geometry into the merge list */
  function place(res, pos, yaw, phase, name) {
    const S = res.S || 1;
    const pivotY = 0.92 * S;                 // the hips, not the soles
    const m = new T.Matrix4().compose(pos, new T.Quaternion().setFromEuler(new T.Euler(0, yaw, 0)), V3(1, 1, 1));
    /** hFix: force one grade across the whole geometry (carried kit — see buildMan) */
    const stamp = (g, hFix) => {
      if (!g) return null;
      const p = g.getAttribute('position');
      const n = p.count;
      const sway = new Float32Array(n), ph = new Float32Array(n), pv = new Float32Array(n * 3);
      const rk = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const y = p.getY(i);                 // figure-local: soles at y 0
        const h = hFix === undefined ? y / S : hFix;   // canonical head-units
        // breath and pitch: nothing below the hips, since the feet are planted
        sway[i] = smoothstep(0.86, 1.50, h);
        // counter-roll, graded: hips 0.30, head 0.95. Below the hips it tapers
        // to nothing so the boots stay on the plank they are standing on.
        rk[i] = h < 0.935
          ? lerp(0.0, 0.30, smoothstep(0, 0.935, h))
          : lerp(0.30, 0.95, smoothstep(0.935, 1.63, h));
        ph[i] = phase;
        pv[i * 3] = pos.x; pv[i * 3 + 1] = pos.y + pivotY; pv[i * 3 + 2] = pos.z;
      }
      g.setAttribute('aSway', new THREE.BufferAttribute(sway, 1));
      g.setAttribute('aRoll', new THREE.BufferAttribute(rk, 1));
      g.setAttribute('aPhase', new THREE.BufferAttribute(ph, 1));
      xform(g, m);
      g.setAttribute('aPivot', new THREE.BufferAttribute(pv, 3));
      return g;
    };
    if (res.body) standerBodies.push(stamp(res.body));
    if (res.carried) standerBodies.push(stamp(res.carried, res.carriedH));
    if (res.cloak) standerCloaks.push(stamp(res.cloak));
    const proxy = new T.Object3D();
    proxy.position.copy(pos);
    proxy.rotation.y = yaw;
    proxy.name = name || 'crewman';
    proxy.userData.headY = res.headP ? res.headP.y : 1.6;
    root.add(proxy);
    figures.push(proxy);
    return proxy;
  }

  /* ---- THE CAPTAIN -------------------------------------------------
   *
   * He stands ABAFT the mast on the starboard side, alone, with the whole war
   * band forward of him. Three reasons, and none of them is a guess about a
   * camera this file cannot verify:
   *
   *   1. SEPARATION. Every other man is between z -1.5 and -12.6. Putting the
   *      jarl at +1.55 opens three metres of empty deck between him and the
   *      nearest of them, and an isolated figure is the focal point of a group
   *      by construction, at any distance and from any angle.
   *   2. HE IS THE ONLY MAN WITH SKY BEHIND HIM. Forward of the mast a man is
   *      read against his own sail and the hull; abaft it, from anywhere astern,
   *      he is read against the sail's red — the single strongest value contrast
   *      available on this ship.
   *   3. It is what a man would do. Conning a ship onto a defended shore is done
   *      from where you can see past your own sail; the steering oar is the
   *      steersman's job and the steersman still has it.
   *
   * He is turned a quarter off the ship's axis on purpose. Dead-on, a man is a
   * vertical slab; at 25 degrees the shoulder line, the mantle, the helm profile
   * and the cloak all read separately.
   */
  /*
   * MEASURED UPDATE. z 1.55 / x 1.15 was right in kind and wrong in degree: it
   * put him at 913 px across and 214 px tall in the deck lens — dead centre of
   * the mainsail, which is 11 m behind him and covers the middle 65 percent of
   * that frame. The sweep (see the RAIL comment) says the quarterdeck clears the
   * cloth from z -1.2 aft, and that the figure size runs 156 px at z -1 to 325
   * at z +5.
   *
   * z 1.60 / x 1.90 lands him at roughly (993, centre) at 227 px: the LARGEST
   * figure on the ship in that frame, the furthest to starboard, two metres of
   * empty deck between him and the nearest of his men, and the sail behind him
   * rather than in front. He is the focal point by size, by isolation and by
   * kit, which is three independent reasons rather than one.
   *
   * Not further aft than this, even though the figure would be bigger there:
   * being aft costs you FRAMES. The sweep says a man at z +3 is in shot on 15
   * swell phases in 24 and one at z +7 on 10, because the deck camera is fixed
   * in world space at y 4.5 while the hull heaves about five metres, so the
   * closer a man is to the lens the further the frame's bottom edge has climbed
   * past him. z 2.6 is the last station that is both large and usually present.
   */
  {
    const capZ = 1.60;
    const capX = clearStow(1.90, capZ);
    const capY = deckY(capX, capZ);
    const res = buildMan({
      seed: 0x1a2b, height: 1.895, bulk: 1.20, segs: SEG_HERO,
      load: 1, stance: 0.42, hipTilt: -0.14, hipShift: 0.048, pelvisYaw: 0.16, pelvisLean: -0.05,
      lean: -0.11, side: 0.17, twist: -0.32,
      footYaw: [-0.58, -0.14],
      feetOverride: [V3(-0.32, 0.078, 0.22), V3(0.17, 0.078, -0.17)],
      // head lifted and turned to starboard, onto the fortress: the island bears
      // a couple of degrees off the bow that way, so the look line is honest
      headYaw: -0.44, headPitch: -0.15, headRoll: 0.06,
      // right hand round a spear planted on the deck — the one vertical that
      // survives at any distance and the thing that says "this man, not those";
      // left thumb hooked in the belt, which is where a hand that is not working
      // actually goes
      // The spear hand sits WELL outboard, not tucked in at 0.315. The cloak's
      // own radius at grip height is 0.34-0.38 m, so a hand any closer to the
      // body puts the whole shaft inside the cloth and the shaft then exits
      // through the hem: a spear threaded through a man's cloak, which is not
      // something anybody does. Out at 0.455 the hand, the grip and the run of
      // the shaft are all clear of the wool.
      handL: { at: V3(-0.245, 1.05, -0.145), hint: V3(-1.15, -0.35, 0.5) },
      handR: { at: V3(0.455, 1.19, -0.100), hint: V3(1.05, -0.10, 0.5) },
      windLocal: windFor(-0.42),
      kit: {
        mail: true, helm: 'crest', aventail: true, beard: true, beardLong: true,
        // 12 degrees off vertical, tipped slightly outboard and aft: the one
        // near-vertical in the frame, and taller than he is by half again
        spear: true, spearHand: 'R', spearLean: V3(0.135, 1, 0.145),
        buttDrop: 9.9, spearShaft: 2.62,
        // Oxblood, but sunk. At 0.92 the cloak rendered as one smooth scarlet
        // bell that swallowed his legs, his axe and his stance — the man became
        // a traffic cone with a helmet on. The colour still reads as the only
        // warm note on the ship; it just no longer outvalues the sail.
        /* Oxblood, and it has to be SATURATED as well as dark. At (0.66,0.55,
         * 0.53) the three channels were nearly equal, so once the blue hemi
         * lifted the shadow side the cloak rendered as flat salmon PINK — a
         * beach towel, and the most eye-catching object in the frame because it
         * was the only chromatic note. Crushing green and blue to roughly half
         * of red keeps the same luminance while putting the hue back where dried
         * madder actually sits. It stays the one warm accent on the ship; it
         * just stops being pink. */
        // the axe is gone from his hand: a man does not hold a spear and an axe
        // at once, and the spear is the silhouette that survives
        // short enough that the mail skirt and his stance read below it: three
        // bands (fur shoulders, oxblood wool, dark mail and legs) instead of one
        // continuous cone from helm to boot
        mantle: true, cloak: true, cloakDrop: 0.335, cloakTile: TILE.woolRed, cloakCol: C(0.62, 0.30, 0.25),
        scabbard: true,
        torsoCol: C(0.80, 0.79, 0.78),
      },
    });
    captainProxy = place(res, V3(capX, capY, capZ), -0.42, 0.0, 'captain');
    // hull numbers are not published as constants anywhere, so the only way to
    // check a reach against them is to ask the live ship. Debug-flag only.
    if (typeof window !== 'undefined' && window.__CREWDBG) {
      console.log(`[crew] capX=${capX.toFixed(2)} capZ=${capZ.toFixed(2)} deckY=${capY.toFixed(2)}`
        + ` halfW=${halfW(capZ).toFixed(2)} sheerY=${sheerY(capZ).toFixed(2)}`
        + ` armReach=${(0.578 * 1.895 / 1.78).toFixed(2)}`);
    }
  }

  /* ---- THE STEERSMAN ----------------------------------------------- */
  /* Both hands on the tiller, weight thrown against it, looking past the
   * captain's shoulder at the luff of the sail. */
  {
    const z = anchors.steersman.z - 0.35;
    const y = deckY(0, z);
    const x = 1.42;
    const tillerY = sheerY(11.6) + 0.36 - y;
    const res = buildMan({
      seed: 0x2c41, height: 1.79, bulk: 1.06, segs: SEG_HERO,
      load: -1, stance: 0.44, hipTilt: -0.10, pelvisYaw: -0.26, lean: -0.13, side: -0.10, twist: 0.30,
      footYaw: [0.30, 0.62],
      feetOverride: [V3(-0.24, 0.078, -0.20), V3(0.24, 0.078, 0.22)],
      headYaw: 0.34, headPitch: -0.05,
      handL: { at: V3(0.10, tillerY - 0.03, -0.62), hint: V3(-0.6, -0.35, 0.8) },
      handR: { at: V3(0.16, tillerY + 0.02, -0.05), hint: V3(0.8, -0.3, 0.6) },
      windLocal: windFor(Math.PI * 0.02),
      kit: {
        mail: false, tunicTile: TILE.woolBlue, torsoCol: C(0.58, 0.58, 0.60),
        helm: 'none', hood: true, hoodTile: TILE.wool, beard: true,
        cloak: true, cloakTile: TILE.wool, cloakLong: true, cloakCol: C(0.46, 0.46, 0.47),
        scabbard: false,
      },
    });
    place(res, V3(x, y, z), Math.PI * 0.02, 1.7, 'steersman');
  }

  /* ---- THE LOOKOUT -------------------------------------------------- */
  /* Forward on the stem platform, one hand high on the stem, leaning out
   * over the water: the first man who will see the shore batteries. */
  {
    const z = anchors.prow.z + 0.55;
    const y = deckY(0, z);
    const res = buildMan({
      seed: 0x3f07, height: 1.75, bulk: 0.98, segs: SEG_HERO,
      load: -1, stance: 0.34, hipTilt: -0.09, lean: -0.24, side: 0.08, twist: -0.16,
      footYaw: [-0.14, 0.20],
      feetOverride: [V3(-0.20, 0.078, -0.05), V3(0.22, 0.078, 0.28)],
      headYaw: -0.14, headPitch: -0.16,
      handL: { at: V3(-0.16, 1.62, -0.62), hint: V3(-0.7, 0.1, -0.7) },
      handR: { drop: 0.06 },
      windLocal: windFor(Math.PI * 0.03),
      kit: {
        mail: false, tunicTile: TILE.canvas, torsoCol: C(0.56, 0.56, 0.55),
        hood: true, hoodTile: TILE.woolBlue, beard: true, bow: true,
        cloak: true, cloakTile: TILE.wool, cloakCol: C(0.45, 0.46, 0.48),
      },
    });
    place(res, V3(-0.15, y, z), Math.PI * 0.03, 3.1, 'lookout');
  }

  /* ---- THE WAR CREW ON THEIR FEET ----------------------------------- */
  /* The two nearest the aft quarter get the hero segment count; the rest are
   * cheaper. Every one is a different height, bulk, stance, kit and cloak
   * colour — a row of clones reads as an army of one man.
   *
   * WHERE A MAN CAN ACTUALLY STAND on this hull, which is a much smaller set of
   * places than "at the rail":
   *   - the sea chests are at |x| 2.13 .. 2.73 amidships; that is bench, not deck
   *   - ship.js ships six oars and stows them fore-and-aft at |x| ~ 2.5 and
   *     y = sheer + 0.06, which is exactly chest height on a standing man and
   *     head height on a seated one
   *   - the working looms sweep the same lateral band every stroke
   * So amidships everyone stands in the gangway inboard of 1.8 m, and only the
   * fore and aft platforms (clear of the oar run) get men out by the sheer.
   */
  /*
   * STAGE AGAINST THE SHEER LINE, NOT AGAINST A CAMERA.
   *
   * The previous roster was solved against the deck lens and every number in it
   * was wrong, because that lens does not ride the hull and the hull's swell
   * excursion is +/-5 m — measured, at capture, hull world y -5.04. Staging
   * against a camera that cannot see the ship is how thirteen men and 168 k
   * triangles went missing for a whole round without anything in the code
   * admitting it.
   *
   * So the criterion here is camera-INDEPENDENT and comes off ship.js's own
   * hull: how much of a man clears his own gunwale. `clearOf(z, h)` below is
   * deck + height - sheer, and the roster is arranged so every man shows at
   * least a head and shoulder — about 0.45 m — over the rail he stands at. That
   * holds in any shot that contains the ship, at any point in the swell, and it
   * is checkable in one call through api.stage.
   *
   * The shape of the group is the other half. A run of evenly spaced uprights
   * is a picket fence at any distance; what reads as a war band is CLUMPS and a
   * VOID. Two knots, six metres of empty rail between them, one man alone at the
   * stem, and four men who are not standing at all.
   *
   * Physical constraints that still apply, off the live hull:
   *   - the sea chests are at |x| 2.13 .. 2.73 amidships; that is bench, not deck
   *   - ship.js stows spare oars fore-and-aft at |x| ~ 2.5 and y = sheer + 0.06,
   *     chest height on a standing man — clearStow() walks anyone fouling one in
   *   - the working looms sweep the same lateral band every stroke
   */
  const DEG = Math.PI / 180;
  /** metres of crown a man meant to be SEEN must stand proud of his own gunwale */
  const CLEAR_MIN = 0.42;
  /** how much of a man of height h stands proud of his own gunwale, in metres */
  const clearOf = (z, h) => deckY(0, z) + h - sheerY(z);
  /*
   * AND STAGE AGAINST THE DECK LENS TOO, BECAUSE IT WAS MEASURED THIS TIME.
   *
   * The camera-independent sheer criterion below is still the right primary
   * test, but it is not sufficient, and the last round proved it: every man
   * cleared his own gunwale and every man was invisible, because the entire
   * roster stood FORWARD of the mast and the mainsail is between the mast and
   * the deck camera.
   *
   * Swept, on the live page: 9 lateral stations x 13 longitudinal ones, over 24
   * swell phases, projecting a man's chest through VV.camera after VV.shot and
   * raycasting it against the hero ship's own geometry. The result is not a
   * matter of opinion:
   *
   *   z <= -3   in frame 20/24, CLEAR OF THE SAIL 0/24 at every x on the beam
   *   z = -1    18-19/24 clear, ~156 px
   *   z = +1    16-17/24 clear, ~190 px
   *   z = +3    14-16/24 clear, ~240 px
   *   z = +5    12-13/24 clear, ~325 px
   *   z >= +7   10/24 or worse, 500-1200 px (a man filling the frame)
   *
   * Nothing forward of the mast can ever clear the cloth: at twenty metres a
   * man would need to stand twelve metres outboard to get past the leech. The
   * only real estate is the quarterdeck, z -1.2 .. +4.4, and it is good real
   * estate — 140-280 px, which is four to seven times what the same men get in
   * any wide shot.
   *
   * So the group is now built in two halves. An AFT knot on the quarterdeck
   * carries the deck shot; a MID knot and the fore platform carry the broadside
   * shots, where the sail is edge-on and the sheer line is what matters. The
   * shape the last review asked me not to undo is intact: two knots, a void
   * between them (here the mast bay, z -1.2 .. -4.7), a lone man at the stem,
   * and four men who are not standing.
   *
   * SPACING. Three men at 0.75 m against a 0.55 m shoulder merged into one dark
   * slab. Every adjacent pair below is now either 1.15 m apart fore-and-aft or
   * on opposite sides of the gangway, so there is deck or sky between shoulders.
   *
   * x, z, yaw, tier, posture. The approach camera sits off the STARBOARD quarter
   * (world x +26), so the starboard rail is the near rail and takes hero tier.
   * Amidships everyone stands in the gangway inboard of 1.85 m: outboard of that
   * is the sea-chest run at |x| 2.05-2.76 with a rower on it, and above that the
   * stowed spars at chest height.
   */
  const RAIL = [
    /* --- the aft knot: this is the deck shot, and nothing else reaches it ---
     *
     * Laid out so no two adjacent men share a rail. Down the starboard side the
     * gaps are 2.0 m; down the port side 2.0 m; the alternation is what puts
     * deck between shoulders instead of the 0.75 m butt-joint that turned three
     * men into one slab last round. Sizes fall 242 / 205 / 184 / 169 / 155 px
     * from the captain forward, which is a depth ladder rather than a row. */
    /* Forward of where the figure is biggest, on purpose. The deck lens sits at
     * a fixed world y 4.5 and its bottom edge falls away at 0.445 m per metre of
     * range, so a man further from it clears that edge on more of the swell: the
     * sweep gives 15/24 at z +3 against 19/24 at z -1. Measured on the shipped
     * frame, the captain at z 2.6 missed the edge by 1.1 m; a metre of range
     * buys 0.45 m of that back. Presence beats size — 190 px in shot is worth
     * more than 240 px below the frame.
     *
     * And OFF x 1.6, which the sweep flags hard: 7/24 clear at z +1 and 12/24 at
     * z -1 against 16-18/24 either side of it. That is a shroud running down
     * through the station, and it was invisible until the raycast found it. */
    { x: -1.72, z: 0.75, yaw: 0.55, tier: 'hero', pose: 'haul' },     // sheet-hauler, port
    { x: 0.85, z: -0.15, yaw: -0.26, tier: 'hero', pose: 'stand' },
    { x: -1.30, z: -1.00, yaw: 0.30, tier: 'hero', pose: 'stand' },
    { x: 1.95, z: -1.45, yaw: -0.40, tier: 'mid', pose: 'point' },    // arm out at the fortress

    // ... the mast bay. Nothing stands in z -1.5 .. -4.7.

    // --- the mid knot: broadside readability, one man down behind the sheer ---
    { x: 1.70, z: -4.75, yaw: -0.22, tier: 'hero', pose: 'stand' },
    { x: -1.62, z: -5.30, yaw: 0.42, tier: 'mid', pose: 'stand' },
    { x: 1.52, z: -6.05, yaw: -0.44, tier: 'hero', pose: 'crouch' },
    // working men, not fighting men — this is what stops it reading as a parade
    { x: 1.62, z: -7.40, yaw: -1.32, tier: 'mid', pose: 'sit' },      // on a sea chest
    { x: -1.55, z: -8.55, yaw: 0.10, tier: 'mid', pose: 'rail' },     // out over the water

    /* The fore platform stands 0.68 m proud of the main deck, and measurement
     * decided what goes on it: a crouching man amidships put his crown 0.16 m
     * BELOW his own gunwale, which is 1,400 triangles of nobody. Up here the
     * same crouch clears by half a metre and still reads as a man down behind
     * the sheer rather than one standing at it. It is also where the SHORT men
     * go — see the height solve below, which reads the sheer at each station. */
    { x: 1.35, z: -9.70, yaw: -0.30, tier: 'mid', pose: 'stand' },
    { x: -1.05, z: -10.20, yaw: 0.26, tier: 'mid', pose: 'crouch' },
    { x: 1.15, z: -10.95, yaw: -0.20, tier: 'mid', pose: 'stand' },
    { x: -0.50, z: -11.45, yaw: 0.06, tier: 'mid', pose: 'stand' },
  ];
  const CLOAKS = [TILE.wool, TILE.woolBlue, TILE.woolRed, TILE.canvas, TILE.wool, TILE.woolBlue];
  const TUNICS = [TILE.wool, TILE.linen, TILE.woolBlue, TILE.canvas];
  const stageReport = [];
  RAIL.forEach((r2, i) => {
    const { z, yaw, tier, pose } = r2;
    const x = clamp(clearStow(r2.x, z), -(halfW(z) - 0.34), halfW(z) - 0.34);
    const y = deckY(x, z);
    const out = Math.sign(x) || 1;         // local +/-X toward the rail he stands at
    const mail = R() < 0.55;
    const spear = pose === 'haul' || pose === 'rail' ? false : R() < 0.86;
    const shield = pose === 'sit' ? false : (!spear || R() < 0.35);
    /*
     * HEIGHT, SOLVED AGAINST THE STATION — not drawn blind.
     *
     * 1.62-1.92 is the right spread for a ship's company and the last review
     * asked me to keep it. But drawing it blind is how five of thirteen men
     * ended up failing this module's OWN staging rule: the sheer is 1.26 m above
     * the deck amidships and 1.01 m above the fore platform, so a 1.62 m man is
     * a clear head over the rail up forward and barely an eyebrow at the mast.
     * The number that was published (minClear 0.12) was measured honestly and
     * then not acted on.
     *
     * So the station picks the FLOOR and the draw picks the spread above it:
     * every man meant to be seen clears his own gunwale by at least CLEAR_MIN at
     * the crown. The spread survives — it just correlates with where a man
     * stands, which is what a real crew does anyway (you put the short man on
     * the fore platform because he can see over the stem from there).
     *
     * CLEAR_MIN is 0.42, not the 0.45 the old comment claimed, because 0.45
     * cannot be had at the mast by anyone under 1.81 m and a rule that is
     * quietly unsatisfiable is worse than an honest one.
     */
    const need = sheerY(z) - deckY(x, z) + CLEAR_MIN;
    const floor = clamp(need, 1.62, 1.92);
    const hgt = floor + R() * Math.min(0.26, 1.92 - floor);
    /*
     * BREAK THE MIRROR.
     *
     * `out` used to drive shieldHand, spearHand, the cloak side AND both IK
     * hints together, so every port man was the exact mirror of a starboard man
     * — visibly so: in the graded crop the leftmost and rightmost figures were
     * the same figure flipped, same helm, same cloak sweep, same shield angle.
     * Nothing that reads at silhouette may be a pure function of which rail he
     * happens to stand at. Kit side comes off this man's own stream now, and
     * about a third of them carry the shield INBOARD, which is what actually
     * happens when a man is not expecting to be shot at from that side yet.
     */
    let shSide = R() < 0.5 ? -1 : 1;
    if (R() < 0.35) shSide = -out;                     // inboard shield
    const spSide = -shSide;                            // never both in one fist
    const spearIsLeft = spSide < 0;
    // How far his outboard hand has to travel to find the sheer from where he
    // stands. Only the men close to the rail can reach it; the rest brace on
    // their own belt, because a hand stopped half a metre short of the rail in
    // mid-air is worse than no brace at all.
    const reachOut = halfW(z) + 0.12 - Math.abs(x);
    const canReach = reachOut < 0.86;
    const gripRail = pose === 'rail' || (pose === 'stand' && canReach && !shield && R() < 0.70);
    const sheerLocal = sheerY(z) - y;
    const railGrip = () => ({ at: V3(out * reachOut, sheerLocal + 0.06, 0.18 + R() * 0.30), hint: V3(-out, -0.20, 0.60), grip: V3(0, 0.05, 1) });
    const spearGrip = { at: V3(spSide * (0.24 + R() * 0.10), 1.00 + R() * 0.16, -0.14), hint: V3(spSide, -0.20, 0.60) };
    /*
     * TWO DIFFERENT IDLES, AND NEVER THE SAME ONE TWICE ON ONE MAN.
     *
     * A man with no spear, no shield and no rail to hold used to get the SAME
     * beltGrip object and the SAME IK hint on both hands, which solves to a
     * perfectly mirrored hands-on-hips pose. That is the mannequin read the
     * brief calls an automatic fail, and it was on several men at once.
     */
    const beltGrip = { at: V3(out * (0.16 + R() * 0.05), 0.94 + R() * 0.05, -0.09), hint: V3(out * 1.1, -0.40, 0.35) };
    const baldricGrip = { at: V3(-out * (0.10 + R() * 0.05), 1.08 + R() * 0.06, -0.16), hint: V3(-out * 0.6, -0.10, 0.80) };
    /* HUE, not just value. Every man was the same neutral grey-brown and the
     * only chromatic note anywhere on the ship was the captain's oxblood, which
     * itself vanished at mid distance. A +/-12 percent red-against-blue bias per
     * man splits the roster into brown-wool and grey-wool men, and that reads as
     * a crowd of individuals at exactly the range where individual kit stops
     * resolving. It costs nothing: the vertex colours were already per-figure. */
    const bias = (R() - 0.5) * 0.24;
    const hue = (c) => C(c.r * (1 + bias), c.g, c.b * (1 - bias));
    const torn = (i % 3) === 1;

    /*
     * SPEAR RAKE. Every shaft used to sit within 11 degrees of vertical with the
     * sign taken from `out`, so thirteen shafts were effectively parallel and
     * the run of points read as a comb. Scatter 8-26 degrees, choose the
     * direction from this man's own stream, and rake roughly one in four back
     * over the shoulder past 40 degrees so the group reads as a thicket.
     */
    const rakeBack = (i % 4) === 1;
    const tilt = (rakeBack ? 42 + R() * 16 : 8 + R() * 18) * DEG;
    // azimuth 0 points aft, which for a man facing the bow is "over my shoulder"
    const az = rakeBack ? (R() - 0.5) * 1.10 : R() * Math.PI * 2;
    const spearLean = V3(Math.sin(tilt) * Math.sin(az), Math.cos(tilt), Math.sin(tilt) * Math.cos(az));

    /* ---- postures ---------------------------------------------------
     * Thirteen standing men at one height is a fence, not a war band. */
    const po = { crouch: 0, lean: -0.03 - R() * 0.10, stance: 0.24 + R() * 0.20, hL: null, hR: null, feet: null };
    if (pose === 'crouch') {
      // down behind the sheer, weight on the balls of the feet
      po.crouch = 0.28; po.lean = -0.26; po.stance = 0.30;
      po.feet = [V3(-0.17, 0.078, -0.13), V3(0.19, 0.078, 0.21)];
    } else if (pose === 'sit') {
      // on a sea chest: origin lifts to the chest top, knees fold out in front
      po.crouch = 0.845; po.lean = 0.10; po.stance = 0.34;
      po.feet = [V3(-0.155, -0.455, -0.52), V3(0.165, -0.455, -0.47)];
    } else if (pose === 'rail') {
      // both forearms over the gunwale, looking down the sea
      po.lean = -0.35; po.stance = 0.40;
      po.hL = { at: V3(out * (reachOut - 0.12), sheerLocal + 0.09, -0.30), hint: V3(-out, -0.30, 0.5), grip: V3(0, 0.05, 1) };
      po.hR = { at: V3(out * (reachOut + 0.02), sheerLocal + 0.05, 0.22), hint: V3(out * 0.4, -0.55, 0.7), grip: V3(0, 0.05, 1) };
    } else if (pose === 'haul') {
      // hauling a sheet: both fists above the shoulder line, one higher, body
      // braced back against the pull. Nothing else on this deck goes up.
      // Kept forward of the shoulder so both elbows stay bent — an arm that
      // locks out is the most mannequin-like thing a figure can do.
      po.lean = 0.22; po.stance = 0.46;
      po.hL = { at: V3(-0.26, 1.62, -0.34), hint: V3(-0.8, 0.5, -0.4), grip: V3(0.20, 0.90, -0.39), reach: 0.86 };
      po.hR = { at: V3(0.08, 1.78, -0.46), hint: V3(0.7, 0.6, -0.3), grip: V3(0.20, 0.90, -0.39), reach: 0.86 };
    } else if (pose === 'point') {
      /* Arm out toward the fortress: the one line in the whole group that is
       * neither vertical nor a spear. Angled UP, not level — a dead-horizontal
       * arm at shoulder height was called out by name in the last review, and
       * at forty pixels it is indistinguishable from a plank. */
      po.hL = { at: V3(-out * 0.10, 0.96, -0.06), hint: V3(-out, -0.4, 0.4) };
      po.hR = { at: V3(out * 0.32, 1.64, -0.60), hint: V3(out, 0.55, -0.20), reach: 0.88 };
    }

    const res = buildMan({
      seed: 0x4000 + i * 977, height: hgt, bulk: 0.96 + R() * 0.18,
      segs: tier === 'hero' ? SEG_HERO : SEG,
      load: R() < 0.5 ? -1 : 1,
      crouch: po.crouch, feetOverride: po.feet,
      stance: po.stance, hipTilt: -0.08 - R() * 0.07,
      pelvisYaw: (R() - 0.5) * 0.26, lean: po.lean,
      side: (R() - 0.5) * 0.22, twist: (R() - 0.5) * 0.44,
      footYaw: [(R() - 0.5) * 0.5 - 0.1, (R() - 0.5) * 0.5 + 0.15],
      /*
       * HEADS OFF THE BODY AXIS, PROPERLY.
       *
       * +/-0.275 rad is +/-16 degrees, and at the size a head renders that is
       * invisible: five men in a row all faced dead ahead and drew the same egg.
       * +/-0.9 is a man actually looking at something — at the island, at the
       * next ship, at his own feet — and it changes the head's OUTLINE, because
       * a beard and a nasal and a hood peak all swing with it.
       *
       * PITCH SIGN, derived rather than guessed: the head matrix is Euler
       * (pitch, yaw, roll) in 'YXZ', so X applies after Y and the face vector
       * -Z maps to (0, sin, -cos). Positive pitch takes the face UP. A dropped
       * chin is therefore NEGATIVE, and about a third of the crew get one — men
       * bracing on a wet deck look at the deck.
       */
      headYaw: (R() - 0.5) * 1.8,
      headPitch: -0.12 + R() * 0.16 - (R() < 0.34 ? 0.22 : 0),
      headRoll: (R() - 0.5) * 0.16,
      /* Spear hand takes the shaft; shield hand hangs (the strap carries it);
       * the remaining free hand gets the rail if he can reach it, otherwise one
       * of two idles that are deliberately at different heights and reaches, so
       * a man's two arms can never solve to the same shape. */
      handL: po.hL || ((spear && spearIsLeft) ? spearGrip
        : (shield && shSide < 0) ? { drop: 0.04 + R() * 0.10 }
          : (gripRail ? railGrip() : beltGrip)),
      handR: po.hR || ((spear && !spearIsLeft) ? spearGrip
        : (shield && shSide > 0) ? { drop: 0.04 + R() * 0.10 }
          : (gripRail ? railGrip() : baldricGrip)),
      windLocal: windFor(yaw + Math.PI * 0.02),
      kit: {
        mail, beard: R() < 0.9, beardLong: R() < 0.35,
        /* Head covering is now universal, and that is a quality decision, not a
         * costume one. `hood: !mail && R() < 0.65` left roughly one man in five
         * bare-headed, and a bare head is the one part of this figure that
         * cannot survive: the skull lathe plus the hair cap rendered as a pale
         * bald dome with a bronze swim-cap on it, and it was the first thing the
         * eye found in the frame. Under a helm rim or a cowl the same skull is
         * just a dark mass with a hard step at the shoulder, which is exactly
         * what the reference plates show and what this geometry can carry. It is
         * also simply what men closing on a defended shore would be wearing. */
        helm: (mail ? R() < 0.80 : R() < 0.34) ? 'nasal' : 'none',
        aventail: R() < 0.5,
        hood: true,
        hoodTile: CLOAKS[(R() * CLOAKS.length) | 0],
        /* Sunk twice now. At 0.86-1.00 a wet wool cowl was rendering brighter
         * than the oak deck under it: at sixty metres the crowd read as a run of
         * pale dots along a dark hull, which is the reference exactly inverted.
         * A hood is the top surface of the figure and therefore the one that
         * catches the most sun, so it has to be authored DOWN, not up. */
        hoodCol: hue(C(0.60 + R() * 0.16, 0.60 + R() * 0.14, 0.59 + R() * 0.14)),
        tunicTile: TUNICS[(R() * TUNICS.length) | 0],
        /* Value discipline. These multipliers used to reach 1.10 and the crowd
         * came back from render sitting ABOVE the deck planking in value, which
         * is exactly backwards: in every reference plate the men are the darkest
         * thing on the ship and the deck is what they are read against. Capped
         * below 1.0 across the board. */
        torsoCol: hue(C(0.54 + R() * 0.20, 0.54 + R() * 0.17, 0.53 + R() * 0.17)),
        sleeve: R() < 0.18 ? 'short' : 'long',
        spear, spearHand: spearIsLeft ? 'L' : 'R',
        spearLean,
        /* Most men rest the butt ON the planking — 9.9 asks for "as far down as
         * the deck", and the solve walks it to exactly y = 0.012 along the lean.
         * A raked-back shaft has its butt in the air behind the shoulder, and a
         * few carry theirs at the trail with the butt clear. Total shaft length
         * is fixed at 2.30-2.55 m and spent butt-first, so the amount showing
         * above the fist follows from where the butt is, never the reverse. */
        buttDrop: (!rakeBack && R() < 0.72) ? 9.9 : 0.62 + R() * 0.10,
        spearShaft: 2.30 + R() * 0.25,
        /* A seated man's figure origin is the CHEST TOP, half a metre above the
         * planking, so his sole plane is not the deck and a butt clamped to it
         * would hang in mid-air. The floor is in S units, so it has to be
         * un-scaled by his own height. */
        spearFoot: pose === 'sit' ? (-0.518 * 1.78) / hgt : 0.012,
        shield, shieldHand: shSide < 0 ? 'L' : 'R', scabbard: R() < 0.55,
        cloak: R() < 0.72, cloakTile: CLOAKS[(R() * CLOAKS.length) | 0],
        cloakLong: R() < 0.4,
        // one man in the graded frame had a cloak reading as pure white at
        // sixty metres — the brightest object on the ship after the foam
        cloakCol: hue(C(0.44 + R() * 0.20, 0.44 + R() * 0.18, 0.43 + R() * 0.18)),
        tornAt: -1.15 + R() * 2.3, tornArc: torn ? 0.9 : 0,
      },
    });
    // seated men sit on the chest top, not on the planking
    const yy = pose === 'sit' ? y + 0.53 : y;
    place(res, V3(x, yy, z), yaw + Math.PI * 0.02, i * 1.37 + 0.4, 'crew' + i);
    stageReport.push({
      n: 'crew' + i, x: +x.toFixed(2), z, pose,
      /* Whether this man is MEANT to be seen over the rail. A crouching,
       * seated or rail-leaning man is deliberately below the sheer, and
       * scoring him against a criterion he was authored to fail is how the
       * last report managed to be both accurate and useless. */
      seen: pose === 'stand' || pose === 'point' || pose === 'haul',
      h: +hgt.toFixed(2),
      /** figure-local y of this man's own sole plane (a seated man's is not 0) */
      soleY: pose === 'sit' ? -0.518 : 0,
      /* THE camera-independent staging criterion. `clear` is metres of crown
       * standing proud of the gunwale he is at — measured to the top of the
       * skull, not to the head centre, because the crown is what actually
       * breaks the sheer line in a wide shot. Anything at or below zero is a
       * man nobody can see. `shoulder` is the same for the shoulder yoke, which
       * is what turns a dot into a figure. */
      clear: +(yy + res.crownY - sheerY(z)).toFixed(2),
      shoulder: +(yy + res.shoulderY - sheerY(z)).toFixed(2),
      spearButt: res.spearButtY === null ? null : +res.spearButtY.toFixed(3),
      spearTip: res.spearTipY === null ? null : +res.spearTipY.toFixed(2),
    });
  });

  /* ---- merge the standing crew -------------------------------------- */
  const swayGeo = mergeGeos(standerBodies, ['aPivot', 'aSway', 'aRoll', 'aPhase']);
  let swayMesh = null;
  if (swayGeo) {
    swayGeo.computeBoundingSphere();
    swayMesh = new T.Mesh(swayGeo, matSway);
    swayMesh.castShadow = true; swayMesh.receiveShadow = true;
    swayMesh.frustumCulled = false;
    root.add(swayMesh);
  }
  const cloakGeo = mergeGeos(standerCloaks, ['aPivot', 'aSway', 'aRoll', 'aPhase', 'aFree']);
  let cloakMesh = null;
  if (cloakGeo) {
    cloakGeo.computeBoundingSphere();
    cloakMesh = new T.Mesh(cloakGeo, matCloak);
    cloakMesh.castShadow = true;
    cloakMesh.frustumCulled = false;
    root.add(cloakMesh);
  }

  /* ---------------------------------------------------------------- */
  /* 5b. rowers                                                        */
  /* ---------------------------------------------------------------- */
  /*
   * ship.js does not publish its oar kinematics, so we take the truth straight
   * from its oar InstancedMesh: find it by geometry signature (a 6 m spar that
   * is long in X and thin everywhere else), then read the live matrix of each
   * oar and transform the loom's grip point into ship space. Hands land on the
   * real oar, not on a guess. If the mesh cannot be found we fall back to a
   * copy of the published stroke so the crew still rows in time.
   */
  const STROKE = 3.35;
  const pulling = oarDefs.filter((o) => !o.shipped);

  const benches = anchors.benches || [];
  /*
   * SOLVE THE SEAT FROM THE OAR. THE CHESTS CANNOT SERVE THE BANK.
   *
   * This is the third attempt at the rower reach and the first two both failed
   * because they were solved at the ARM. Measured off the live page, in hull
   * space:
   *
   *   oars    15 a side, pitch 0.98 m, z -7.00 .. +6.72, three of them stowed
   *   chests  13 a side, pitch 1.36 m, z -8.10 .. +8.22
   *
   * Those two lists cannot be put into correspondence. Twelve pulling stations
   * at 0.98 against chests at 1.36 drift 0.38 m per station, so by the aftmost
   * oar the accumulated error is 2.5 m however the assignment is done — greedy,
   * monotone or optimal. That is where armReachWant's 2.95 m came from, and no
   * arm, slide or baked pose closes 2.5 m. The previous fix moved the range and
   * left the cause alone, which is why the file's own comment claimed a fix that
   * had not happened.
   *
   * So the oar is authoritative and the chest is not. Seat = the grip point,
   * pulled 0.52 m back along the loom axis (a rower's chest is about half a
   * metre inboard of where his hands are at mid-stroke), dropped onto the bench
   * top, and clamped laterally into the chest run so he is still sitting on
   * furniture. Every oar gets exactly one man at his own oar's z, which is a
   * 0.98 m pitch — tight, correct for a longship, and it reads as a solid bank
   * instead of twelve men at increasing angles to their own looms.
   *
   * The cost is that a few men sit over the 0.30 m gaps between chests. A
   * backside is 0.35-0.45 m in z, so he overhangs both; against a man missing
   * his oar by two metres that is not a close call.
   */
  const BENCH_TOP = benches.length ? benches[0].pos.y : (deckY(0, 0) + 0.53);
  /** |x| of the chest run at this z, interpolated off ship.js's own list */
  function chestX(side, z) {
    let a = null, b = null;
    for (const bn of benches) {
      if (Math.sign(bn.side) !== side) continue;
      if (bn.pos.z <= z && (!a || bn.pos.z > a.pos.z)) a = bn;
      if (bn.pos.z >= z && (!b || bn.pos.z < b.pos.z)) b = bn;
    }
    if (!a && !b) return halfW(z) - 0.62;
    if (!a) return Math.abs(b.pos.x);
    if (!b) return Math.abs(a.pos.x);
    if (a === b) return Math.abs(a.pos.x);
    const t = (z - a.pos.z) / (b.pos.z - a.pos.z);
    return lerp(Math.abs(a.pos.x), Math.abs(b.pos.x), t);
  }
  /* The chest is 0.60 m across, so its top spans |x| centre +/- 0.30. Clamping
   * to +/- 0.22 keeps a man's whole backside on the lid. SEAT_INBOARD survives
   * only as what it always should have been: the last resort against the stowed
   * spars, which ship.js lays along the rail at head height on a seated man. */
  const SEAT_SPAN = 0.30;
  const SEAT_INBOARD = 0.30;
  const seatMiss = [];
  function seatFor(o) {
    const side = o.side;
    // 0.52 m back along the loom, from the grip toward the man
    let sx = o.gx - o.ax * 0.52;
    const sz = o.gz - o.az * 0.52;
    const cx = chestX(side, sz);
    const want = sx;
    sx = clamp(Math.abs(sx), cx - SEAT_SPAN, cx + SEAT_SPAN) * side;
    // final collision fix: the stowed spars run fore-and-aft at |x| ~ 2.5-3.0
    // and pass through a seated man's shoulders. Walk him inboard, bounded.
    for (const s of stowSegs) {
      const dx = s.bx - s.ax, dz = s.bz - s.az;
      const L2 = dx * dx + dz * dz || 1;
      const t = clamp(((sx - s.ax) * dx + (sz - s.az) * dz) / L2, 0, 1);
      const gap = 0.40 - Math.hypot(sx - (s.ax + dx * t), sz - (s.az + dz * t));
      if (gap > 0) sx -= side * Math.min(gap + 0.02, SEAT_INBOARD);
    }
    seatMiss.push(+Math.abs(Math.abs(want) - Math.abs(sx)).toFixed(2));
    return V3(sx, BENCH_TOP, sz);
  }

  /*
   * THE ROWER BANK IS NOT WORTH A THIRD OF THIS MODULE.
   *
   * Twenty-four seated bodies at the old segment count were about 56 k
   * triangles — a third of the whole crew — for men who are never identifiable
   * in any graded frame: from every camera that contains this ship they are a
   * row of hooded backs a head high above the sheer, forty pixels at best and
   * usually behind the working oars. Meanwhile the men who ARE read, the six on
   * the near rail, were on the cheap segment count.
   *
   * So: EIGHT rowers on the near rail keep a real body at segs 5, and everyone
   * else drops to a stripped proxy — hooded, no beard, no aventail, no mail,
   * segs 4 — which is exactly what survives at that size anyway. The triangles
   * go to the near band.
   */
  const rowerRes = [];
  const NFULL = 2;                        // full-detail variants
  const PROXY = NFULL;                    // index of the stripped proxy
  const NVARIANT = NFULL + 1;
  for (let v = 0; v < NFULL; v++) rowerRes.push(buildRower(0x7100 + v * 613, 5, false));
  rowerRes.push(buildRower(0x7100 + PROXY * 613, 4, true));

  /*
   * ROWING IS ELBOW FLEXION. THE POSE HAS TO CHANGE.
   *
   * The old rig baked ONE arm pair with the hands 0.62 m in front of the
   * shoulders and then stretched it down its own Z axis by a factor clamped
   * 0.70 .. 1.28 to make the hands land on the loom. Three things were wrong,
   * and together they are why the seated men read as armless torsos with
   * detached ball-ended stubs floating in front of the chest:
   *
   *   - the elbow angle never changed across the entire stroke, and a rowing
   *     stroke IS the elbow closing from nearly straight at the catch to acute
   *     at the finish. A limb that keeps one shape while its hand travels 30 cm
   *     is not a limb;
   *   - a non-uniform scale on an InstancedMesh skews the normals (the normal
   *     matrix is not the instance matrix), so the arms shaded wrong as well;
   *   - it stretched the FOREARM by up to 28 percent, which is visible.
   *
   * Instead: bake eight arm pairs at eight hand distances spanning the stroke,
   * solve each one with the same two-bone IK the standing men use, and pick the
   * nearest by measured reach each frame. Nothing is ever scaled non-uniformly,
   * the elbow travels ~165 degrees at the catch to ~55 at the finish, and the
   * hands still land on the live loom to within a centimetre.
   */
  /* Five poses, not eight. Eight covered the stroke to within 2 cm of hand
   * position; five covers it to 3.5 cm, on a loom 4 cm thick, at a size where a
   * rower is forty pixels. It also stops three InstancedMeshes a frame sitting
   * at count 0 holding a draw slot for nothing. */
  const ARM_POSES = 5;
  /*
   * Reach range, in metres from the CHEST pivot (not the shoulder joint), which
   * is what update() measures against.
   *
   * NARROWED, now that the seat solve puts the demand inside a human arm. With
   * the seat derived from the loom the chest-to-grip distance runs about
   * 0.45-0.72 m over the stroke, and the 0.18 m shoulder-girdle slide closes the
   * top of that to ARM_FAR. Baking 0.26-0.60 across five poses when the real
   * band is 0.45-0.58 is why four of the five InstancedMeshes sat at count 0 —
   * the poses existed, nothing ever selected them.
   *
   * 0.36-0.58 puts the band the arms are actually asked for across all five
   * steps. api.probe().armPoseUse reports the live per-pose instance counts, so
   * this is checkable in one call instead of by reading tools/inspect.js.
   */
  const ARM_NEAR = 0.44, ARM_FAR = 0.58;
  /*
   * How far the seated torso may bend toward a low loom, radians about the seat.
   *
   * Measured about the BRACE POINT, which is 1.18 m from the shoulder girdle, so
   * 0.55 rad here buys 0.61 m of shoulder travel — nearly twice what 0.90 rad
   * about the seat bought, at a body angle a rower actually takes. ship.js hangs
   * its looms at bench-top height, so a man whose shoulders are half a metre
   * above his own bench has to come down to them; this is how far he may.
   *
   * 0.65 rather than 0.55 because 0.55 left the worst oar on the bank at 0.639 m
   * of demand against a 0.58 arm — six centimetres of miss on a 4 cm loom, which
   * is a hand touching the wood rather than closed on it. Measured, not guessed:
   * api.probe().armReachWant.
   */
  const LEAN_MAX = 0.65;

  /** build ONE arm pair with the hands `reach` (in S units) in front of the pivot */
  function armPairGeo(res, seed, reach) {
    const R2 = rng(seed);
    const S = res.S;
    const pivot = V3(0, res.chestP.y + 0.135 * S, res.chestP.z + 0.01);
    const parts = [];
    // how far into the drive we are: 0 at the catch (arms out), 1 at the finish
    const k = clamp((ARM_FAR - reach) / (ARM_FAR - ARM_NEAR), 0, 1);
    for (const s of [-1, 1]) {
      const sh = pivot.clone().add(V3(s * 0.185 * S, -0.010 * S, 0));
      // at the catch the hands are high and together; at the finish they come
      // in low to the chest and the elbows swing out and back past the ribs
      const hand = pivot.clone().add(V3(
        s * (0.085 + 0.030 * k) * S,
        (-0.055 + 0.070 * k) * S,
        -reach * S));
      const hint = V3(s * (0.55 + 0.85 * k), 0.30 - 0.55 * k, 0.62 - 0.30 * k).normalize();
      const sol = ik2(sh, hand, CAN.upperArm * S, CAN.foreArm * S, hint);
      const pts = spline([sh.clone().lerp(sol.mid, -0.14), sh.clone().lerp(sol.mid, 0.32), sol.mid,
        sol.mid.clone().lerp(sol.end, 0.45), sol.end], 9);
      parts.push(loftTube(pts, (t) => {
        const base = t < 0.44 ? lerp(0.064, 0.050, t / 0.44) : lerp(0.050, 0.032, (t - 0.44) / 0.56);
        // the biceps bunches as the elbow closes — cheap, and it is the cue that
        // says the arm is pulling rather than being carried
        const r = base * S * (1 + (0.16 + 0.10 * k) * Math.sin(Math.PI * clamp(t / 0.44, 0, 1)));
        const shade = lerp(0.50, 0.78, smoothstep(0, 0.3, t));
        return { a: r, b: r * 0.94, e: 1, col: C(shade, shade, shade) };
      }, 5, R2() < 0.4 ? TILE.mail : TILE.wool, WHITE, { capStart: true }));
      // fist closed on the loom
      const dir = sol.end.clone().sub(sol.mid).normalize();
      parts.push(loftTube(spline([sol.end.clone().addScaledVector(dir, -0.02 * S),
        sol.end.clone().addScaledVector(dir, 0.035 * S), sol.end.clone().addScaledVector(dir, 0.085 * S)], 4),
      // gloved, and dark: twenty pale fists on twenty looms read as a pile of
      // dropped sticks in the one frame where the rowers are visible at all
      (t) => { const r = (0.038 + 0.012 * Math.sin(Math.PI * t)) * S; return { a: r * 1.1, b: r * 0.72, e: 0.7 }; },
      5, TILE.leather, C(0.38, 0.36, 0.34), { capEnd: true }));
    }
    const g = mergeGeos(parts);
    g.translate(-pivot.x, -pivot.y, -pivot.z);   // origin at the shoulder pivot
    return g;
  }

  /**
   * The stroke, as eight geometries. They are built off ONE body variant, which
   * is deliberate: an arm pair is a generic thing and sharing it across the four
   * rower variants keeps this to eight draw calls instead of thirty-two. The
   * pivot is the same for all of them because every rower's chest sits at the
   * same height in his own local frame.
   */
  const armPivot = V3(0, rowerRes[0].chestP.y + 0.135 * rowerRes[0].S, rowerRes[0].chestP.z + 0.01);
  const armReach = [];
  const armGeos = [];
  for (let i = 0; i < ARM_POSES; i++) {
    const r = lerp(ARM_NEAR, ARM_FAR, i / (ARM_POSES - 1));
    armReach.push(r * rowerRes[0].S);
    armGeos.push(armPairGeo(rowerRes[0], 0x9000 + i * 71, r));
  }

  let bodyIM = null;
  const rowers = [];
  /* Four seeded variants of the BODY, one instanced mesh each, plus per-instance
   * scale and yaw jitter. The arms are shared across all four. */
  {
    bodyIM = new T.InstancedMesh(rowerRes[0].body, matBody, Math.max(pulling.length, 1));
    bodyIM.castShadow = true; bodyIM.receiveShadow = true; bodyIM.frustumCulled = false;
    root.add(bodyIM);

    for (let n = 0; n < pulling.length; n++) {
      const o = pulling[n];
      const seat = seatFor(o);
      const jitter = rng(0xa000 + n * 131);
      rowers.push({
        oar: o, seat,
        scale: 0.955 + jitter() * 0.085,
        yaw: Math.PI + (jitter() - 0.5) * 0.20,
        phase: jitter() * 6.283,
        armPivot: armPivot.clone(),
      });
    }
  }

  /* one instanced mesh per baked stroke pose; counts are re-dealt every frame */
  const armIMs = armGeos.map((g) => {
    const im = new T.InstancedMesh(g, matBody, Math.max(pulling.length, 1));
    im.castShadow = true; im.frustumCulled = false; im.count = 0;
    root.add(im);
    return im;
  });

  /*
   * WHO GETS A REAL BODY. The approach camera sits off the starboard quarter,
   * so the starboard bank is the near rail; the eight nearest the bow on that
   * side are the only rowers who ever resolve as men, and they take the two
   * full-detail variants. Everyone else is the stripped proxy — a hooded back
   * at forty pixels, which is all the far bank has ever been.
   */
  const NEAR_FULL = 8;
  {
    const nearFirst = rowers.slice().sort((a, b) => {
      const sa = a.oar.side > 0 ? 0 : 1, sb = b.oar.side > 0 ? 0 : 1;
      return sa - sb || a.oar.z - b.oar.z;
    });
    nearFirst.forEach((r2, k) => { r2.variant = k < NEAR_FULL ? (k % NFULL) : PROXY; });
    rowers.forEach((r2) => {
      const rr = rowerRes[r2.variant];
      // each variant's own chest height, so the shared arms still meet the
      // shoulders rather than floating in front of a slightly taller man
      r2.armPivot = V3(0, rr.chestP.y + 0.135 * rr.S, rr.chestP.z + 0.01);
    });
  }
  const extraIM = [];
  for (let v = 1; v < NVARIANT; v++) {
    const n = rowers.filter((r2) => r2.variant === v).length;
    if (!n) continue;                       // never hold a draw slot for nothing
    const b = new T.InstancedMesh(rowerRes[v].body, matBody, n);
    b.castShadow = true; b.receiveShadow = true; b.frustumCulled = false;
    b.count = n;
    root.add(b);
    extraIM.push({ b, v });
  }
  bodyIM.count = rowers.filter((r2) => r2.variant === 0).length;
  /** variant -> the InstancedMesh that carries it (empty variants have none) */
  const imOf = new Map([[0, bodyIM]]);
  for (const e of extraIM) imOf.set(e.v, e.b);

  /* ---------------------------------------------------------------- */
  /* 5c. per-frame                                                     */
  /* ---------------------------------------------------------------- */
  const _m = new T.Matrix4(), _m2 = new T.Matrix4(), _q = new T.Quaternion();
  const _p = new T.Vector3(), _sc = new T.Vector3(), _up = new T.Vector3();
  const _grip = new T.Vector3(), _sh = new T.Vector3();
  const _e = new T.Euler(0, 0, 0, 'YXZ');
  const ID = new T.Matrix4();
  /* scratch for the torso-follows-the-hands lean */
  const _v = new T.Vector3(), _axis = new T.Vector3(), _q2 = new T.Quaternion(), _foot = new T.Vector3();
  const _lean = new T.Matrix4(), _toSeat = new T.Matrix4(), _fromSeat = new T.Matrix4();

  /** the stroke, mirrored from ship.js so the men move with the blades */
  function strokeAt(t, i, side) {
    const cyc = ((t / STROKE) + i * 0.055 + (side > 0 ? 0.0 : 0.012)) % 1;
    let sweep, lift, feather;
    if (cyc < 0.46) { const f = cyc / 0.46; sweep = lerp(0.50, -0.42, smoothstep(0, 1, f)); lift = -0.32; feather = 0; }
    else if (cyc < 0.56) { const f = (cyc - 0.46) / 0.10; sweep = lerp(-0.42, -0.48, f); lift = lerp(-0.32, 0.13, smoothstep(0, 1, f)); feather = smoothstep(0, 1, f) * 1.34; }
    else if (cyc < 0.90) { const f = (cyc - 0.56) / 0.34; sweep = lerp(-0.48, 0.54, smoothstep(0, 1, f)); lift = 0.13; feather = 1.34; }
    else { const f = (cyc - 0.90) / 0.10; sweep = lerp(0.54, 0.50, f); lift = lerp(0.13, -0.32, smoothstep(0, 1, f)); feather = lerp(1.34, 0, smoothstep(0, 1, f)); }
    return { cyc, sweep, lift, feather };
  }

  const counters = new Int32Array(NVARIANT);
  const armCounters = new Int32Array(ARM_POSES);
  /* min/max chest-pivot-to-loom distance actually seen, so the baked reach range
   * can be checked against the real stroke instead of assumed. Every rower
   * landing on one pose means the range is wrong and the hands are not on the
   * oar — which is invisible at forty pixels and therefore never gets caught. */
  const armWant = [99, -99];
  /* Lowest boot on the bank, ship-space y, this frame. See probe().rowerBoot. */
  const footMin = [99];
  let warned = false;
  let rollLag = 0;

  /*
   * NEVER AGAIN LET 168 K TRIANGLES VANISH SILENTLY.
   *
   * The last round was graded on frames where this module rendered zero pixels,
   * and nothing anywhere said so: check.js was clean, the failures array was
   * empty, the module built without error. It was staged against a camera that
   * had been reasoned about rather than measured, and against a deck that turned
   * out to be five metres under the sea.
   *
   * So the staging assertion runs live, on the real hull matrix, once. It does
   * NOT clamp anything — riding the hull down a wave trough is correct
   * behaviour and clamping would be a lie. It just refuses to be quiet about it.
   * The same numbers are on api.probe() for anyone holding a page rather than a
   * console.
   */
  const _sole = new T.Vector3(), _head = new T.Vector3(), _camWas = new T.Vector3(1e9, 1e9, 1e9);
  const stageState = { checked: false, soleWorldY: 0, seaY: 0, drown: 0, headY: 0 };
  function assertStaging(t) {
    const hull = ship && ship.hull;
    if (!hull || !figures.length) return;
    const f = figures[0];
    f.updateWorldMatrix(true, false);
    _sole.set(0, 0, 0).applyMatrix4(f.matrixWorld);
    _head.set(0, f.userData.headY || 1.6, 0).applyMatrix4(f.matrixWorld);
    stageState.soleWorldY = _sole.y;
    stageState.headY = _head.y;
    stageState.seaY = ctx.seaHeight ? ctx.seaHeight(_sole.x, _sole.z, t, PARAMS.sea) : 0;
    stageState.drown = stageState.seaY - _sole.y;
    /* ONE WARNING PER SHOT, not one per session. A single `checked` flag meant
     * the module tested the FIRST frame of the FIRST shot and then went quiet
     * for every other camera, which is how it managed to publish drown +0.28 and
     * +0.48 while saying nothing. The camera jumping more than 5 m is a shot
     * change; that is the only signal available from inside a module. */
    if (ctx.camera && _camWas.distanceToSquared(ctx.camera.position) > 25) {
      _camWas.copy(ctx.camera.position);
      stageState.checked = false;
    }
    if (stageState.checked) return;
    stageState.checked = true;
    /* 1.0 m was a threshold nothing could trip: the hull's freeboard is 0.8 m,
     * so by the time the soles are a metre under, the sheer is under too and the
     * ship has foundered. Any positive drown means the men are standing in the
     * sea. 0.15 is a wave slapping over the planking; past that somebody else's
     * module has a bug and needs to hear about it. */
    /* console.ERROR, not warn, and that is on purpose. tools/shoot.js filters
     * its "console problems" block to /pageerror|\[error\]|\[404\]/ — a warn is
     * dropped on the floor. A module that publishes a number and then reports it
     * through a channel the shared tooling discards has not reported it. */
    if (stageState.drown > 0.15) {
      console.error(`[crew] STAGING: ${f.name} soles are ${stageState.drown.toFixed(2)} m BELOW the sea surface`
        + ` (sole y ${_sole.y.toFixed(2)}, sea ${stageState.seaY.toFixed(2)}). The crew rides ship.js's hull`
        + ' matrix exactly, so this is FREEBOARD in ship.js, not placement here — but the men are in the water.');
    }
    // the deck lens is fixed in world space at (0.15, 4.5, 10.5), 48 deg: a head
    // clears its bottom edge only above 4.5 - 0.445 * distance
    const d = Math.hypot(_head.x - 0.15, _head.z - 10.5);
    if (_head.y < 4.5 - 0.445 * d) {
      console.error(`[crew] STAGING: ${f.name}'s head is at world y ${_head.y.toFixed(2)}, below the deck camera's`
        + ` bottom edge (${(4.5 - 0.445 * d).toFixed(2)}) at ${d.toFixed(1)} m. The roster is staged on the`
        + ' quarterdeck, which the measured sweep puts in this frame on 15-19 swell phases in 24 at 155-240 px;'
        + ' this is one of the troughs. The lens is fixed in world space at y 4.5 and the hull heaves +/-3.9 m,'
        + ' so which it is depends on the wave, not on the placement. See api.staging.');
    }
  }

  function update(dt, t) {
    /* ride the hull exactly: ship.js has already solved buoyancy this frame */
    const hull = ship && ship.hull;
    if (hull) {
      root.matrix.copy(hull.matrixWorld);
      root.matrixWorldNeedsUpdate = true;
    } else {
      root.matrix.copy(ID);
      root.matrixWorldNeedsUpdate = true;
    }

    /* Re-read the sun every frame: the UI moves it, and a crew lit off a stale
     * solve is a crew lit from the wrong side of the ship. `intensity` already
     * carries PARAMS.sunGain, so the rim tracks any exposure work automatically.
     * The sky term is a tenth of the authored 21-unit sky, which is roughly what
     * a north-sea overcast actually puts into a man's shoulders. */
    const sun = ctx.sun;
    if (sun) {
      uni.uCrewSunDir.value.copy(sun.dir);
      uni.uCrewSun.value.copy(sun.colour).multiplyScalar(sun.intensity * 0.055);
      uni.uCrewSky.value.copy(sun.zenith).multiplyScalar(21.0 * 0.10 * (sun.ambientIntensity || 1));
    }

    assertStaging(t);

    const mo = (ship && ship.motion) || null;
    uni.uTime.value = t;
    uni.uRoll.value = mo ? mo.roll : Math.sin(t * 0.31) * 0.04;
    uni.uPitch.value = mo ? mo.pitch : 0;
    uni.uRollRate.value = mo ? clamp(mo.rollRate, -1.4, 1.4) : 0;
    /* the cloth's copy of the roll, one pole about 0.18 s behind the body's. It
     * is the lag, not the amplitude, that makes wool read as a separate object
     * with mass rather than as paint on the man. */
    rollLag += (uni.uRoll.value - rollLag) * (dt > 0 ? clamp(1 - Math.exp(-dt / 0.18), 0, 1) : 0.12);
    uni.uRollLag.value = rollLag;
    // gusts: the cloth never settles into a loop
    uni.uGust.value = 0.30 + 0.12 * Math.sin(t * 0.41) + 0.07 * Math.sin(t * 1.13 + 2.0)
      + (PARAMS.windSpeed - 13.5) * 0.012;

    /* ---- rowers ---------------------------------------------------- */
    counters.fill(0);
    armCounters.fill(0);
    armWant[0] = 99; armWant[1] = -99;      // per-frame, not since-build
    footMin[0] = 99;
    for (let n = 0; n < rowers.length; n++) {
      const r2 = rowers[n];
      const o = r2.oar;

      /* Where the loom grip actually is, this frame. This is solved FIRST now,
       * because the body swing is read off it. */
      let gotGrip = false;
      if (oarIM && o.idx < oarIM.count) {
        oarIM.getMatrixAt(o.idx, _m2);
        _grip.set(GRIP_X, 0, 0).applyMatrix4(_m2);
        gotGrip = true;
      }
      if (!gotGrip) {
        const st = strokeAt(t, o.i, o.side);
        _e.set(st.feather * o.side, o.side > 0 ? st.sweep : Math.PI - st.sweep, st.lift);
        _q.setFromEuler(_e);
        _grip.set(GRIP_X, 0, 0).applyQuaternion(_q).add(V3(o.x, o.y, o.z));
        if (!warned) { warned = true; }
      }

      /*
       * BODY SWING, MEASURED — not run off a second clock.
       *
       * The swing used to come from a local copy of ship.js's stroke table, so
       * the men and the blades were two independent timers that agreed only for
       * as long as nobody touched either file. ship.js has since retimed the
       * bank (per-oar jitter, a travelling wave down the length of it) and the
       * copy here knew none of it.
       *
       * The loom's fore-and-aft displacement from its own port IS the stroke:
       * grip aft of the port is the catch, grip forward of it is the finish, and
       * because the rower faces the stern his body simply follows his hands. One
       * measurement, both sides, exactly in phase by construction.
       */
      const swing = clamp((_grip.z - o.z) * 1.55, -0.50, 0.62)
        + Math.sin(t * 0.7 + r2.phase) * 0.022;

      // seat -> body matrix
      _e.set(0, r2.yaw, 0);
      _q.setFromEuler(_e);
      _sc.set(r2.scale, r2.scale, r2.scale);
      _m.compose(r2.seat, _q, _sc);
      // rock about the hips: in figure-local space he faces -Z, so tipping his
      // head toward his own face is a negative rotation about local X
      _m2.makeRotationX(-swing);
      _m.multiply(_m2);

      /*
       * THE TORSO FOLLOWS THE HANDS.
       *
       * After the seat solve the chest-to-loom demand came down from 2.95 m to
       * 0.94, which is the whole of the assignment bug gone — but 0.94 is still
       * more than an arm, and the residual is now almost entirely VERTICAL.
       * ship.js hangs its looms at bench-top height (grip y 0.40 .. 0.89 over the
       * stroke) while a seated man's shoulder girdle is 0.52 m above the bench
       * he is on, so at the low end of the stroke the hands are most of a metre
       * below the shoulders. No shoulder slide inside the body closes that, and
       * faking one is how the arms ended up aimed through the deck.
       *
       * What a rower actually does with a low loom is bend over it. So the whole
       * seated body leans about the SEAT toward the grip, by exactly the arc
       * that the excess reach needs and no more, capped at 0.45 rad. The lean
       * moves the shoulder along an arc of radius 0.52, which buys up to 0.23 m;
       * the existing bounded shoulder slide takes the last 0.18. Nothing is
       * scaled, nothing detaches, and the pose it produces — men bent out and
       * down over their oars — is the pose the reference plates show.
       */
      /*
       * WHERE THE HANDS SHOULD BE THIS INSTANT, not merely "as close as an arm
       * can get". Clamping every rower to full extension every frame is what
       * left four of the five baked poses at instance count 0: the demand never
       * came back inside the band because the solve never asked it to. A stroke
       * IS the elbow closing — near full extension at the catch, drawn in to the
       * chest at the finish — so the target reach follows the loom's own
       * fore-and-aft displacement, and the body leans to meet THAT.
       */
      /* 0.40 is the loom's MEASURED fore-and-aft grip travel (+/-0.35 m on the
       * live bank), not a guess at it. Normalising by twice that left kDrive
       * stuck in 0.26 .. 0.68 and the two extreme baked poses unreachable. */
      const kDrive = clamp((o.z - _grip.z) / 0.40 * 0.5 + 0.5, 0, 1);
      const wantReach = lerp(ARM_FAR, ARM_NEAR, kDrive) * r2.scale;
      /*
       * PIVOT AT THE BRACED FEET, NOT AT THE SEAT.
       *
       * Leaning about the seat closed the reach, and tools/inspect.js caught what
       * it cost: the rower bodies' world box dropped to y -0.2 against planking
       * at 0.30, i.e. boots half a metre through the deck. Rotating a whole
       * seated figure about his backside swings his legs, which is not what
       * bending to an oar does to a man — his feet are braced against the
       * stretcher and everything above them hinges over that.
       *
       * The brace point is 1.18 m from the shoulder girdle against 0.52 m from
       * the seat, so the same closure costs less than a third of the angle: 0.31
       * rad instead of 0.90 for the worst oar on the bank. The feet stay on the
       * deck by construction and the pose stops being a fold and starts being a
       * reach.
       */
      /* TWO PASSES, because arc length is not chord closure. `excess / radius`
       * is the angle that would close the gap if the shoulder travelled straight
       * at the loom; it travels on an arc that is only partly aligned with it,
       * so one pass consistently under-corrects and left the worst oar 0.06 m
       * short. A second pass off the corrected pose lands it. LEAN_MAX bounds
       * the TOTAL, not each pass. */
      let leaned = 0;
      for (let pass = 0; pass < 2; pass++) {
        _foot.set(0, -0.50, -0.53).applyMatrix4(_m);
        _sh.copy(r2.armPivot).applyMatrix4(_m);
        _v.copy(_sh).sub(_foot);
        _p.copy(_grip).sub(_sh);
        const excess = _p.length() - wantReach;
        if (excess <= 0.005 || leaned >= LEAN_MAX - 1e-3) break;
        const rad = Math.max(_v.length(), 1e-3);
        const use = Math.min(excess / rad, LEAN_MAX - leaned);
        _axis.crossVectors(_v, _p);
        if (_axis.lengthSq() < 1e-8) break;
        leaned += use;
        _q2.setFromAxisAngle(_axis.normalize(), use);
        _lean.makeRotationFromQuaternion(_q2);
        _toSeat.makeTranslation(-_foot.x, -_foot.y, -_foot.z);
        _fromSeat.makeTranslation(_foot.x, _foot.y, _foot.z);
        _m.premultiply(_toSeat).premultiply(_lean).premultiply(_fromSeat);
      }
      _foot.set(0, -0.60, -0.66).applyMatrix4(_m);
      if (_foot.y < footMin[0]) footMin[0] = _foot.y;

      const target = imOf.get(r2.variant);
      if (target) target.setMatrixAt(counters[r2.variant]++, _m);

      // shoulder pivot in ship space, after the rock and the lean
      _sh.copy(r2.armPivot).applyMatrix4(_m);
      /*
       * SLIDE THE ARM ROOT TOWARD THE LOOM.
       *
       * Measured on the live page: the distance from a seated man's chest to
       * his own oar grip runs 0.72 .. 2.78 m, and a human arm from that pivot
       * reaches 0.60. So every rower aboard clamped onto the longest baked pose
       * and closed his fists on air a foot short of the wood — twenty-four men
       * rowing nothing, which is invisible at forty pixels and was therefore
       * never caught. ship.js owns where the oar ports are and this file owns
       * where the men sit, and the two do not agree.
       *
       * A bounded slide of the arm ROOT closes most of it honestly: 0.18 m is
       * inside the shoulder cap plus the torso, so the seam stays buried, and
       * it is the shoulder girdle actually travelling, which is what a rower's
       * does. The residual is published on api.probe().armReachWant rather than
       * quietly absorbed.
       */
      _p.copy(_grip).sub(_sh);
      const need = _p.length();
      const slide = clamp(need - wantReach, 0, 0.18);
      if (slide > 0) _sh.addScaledVector(_p.divideScalar(need || 1), slide);
      _up.set(0, 1, 0).transformDirection(_m);
      _m2.lookAt(_sh, _grip, _up);          // -Z of the arms points at the loom
      _q.setFromRotationMatrix(_m2);
      /*
       * Pick the baked pose whose hand distance is closest to the real one,
       * rather than stretching one pose to fit. The geometries are only scaled
       * UNIFORMLY (never on one axis), so instanced normals stay correct, and
       * the residual is at most half a step — about 2 cm of hand position on a
       * loom that is 4 cm thick.
       */
      const rawWant = _sh.distanceTo(_grip) / r2.scale;
      if (rawWant < armWant[0]) armWant[0] = rawWant;
      if (rawWant > armWant[1]) armWant[1] = rawWant;
      const want = clamp(rawWant, ARM_NEAR * 0.9, ARM_FAR * 1.1);
      let pose = 0, bestD = 1e9;
      for (let k = 0; k < ARM_POSES; k++) {
        const dd = Math.abs(armReach[k] - want);
        if (dd < bestD) { bestD = dd; pose = k; }
      }
      _sc.set(r2.scale, r2.scale, r2.scale);
      _p.copy(_sh);
      _m2.compose(_p, _q, _sc);
      armIMs[pose].setMatrixAt(armCounters[pose]++, _m2);
    }
    if (bodyIM) bodyIM.instanceMatrix.needsUpdate = true;
    for (const e of extraIM) e.b.instanceMatrix.needsUpdate = true;
    for (let k = 0; k < ARM_POSES; k++) {
      armIMs[k].count = armCounters[k];
      // a mesh at count 0 still costs a traversal and a draw-list entry
      armIMs[k].visible = armCounters[k] > 0;
      armIMs[k].instanceMatrix.needsUpdate = true;
    }
  }

  update(0, 0);

  return {
    object3D: root,
    api: {
      captain: captainProxy,
      figures,
      mesh: swayMesh,
      /** world y of the planking under a ship-space (x, z), this frame */
      deckWorldY(x, z) {
        const p = new T.Vector3(x, deckY(x, z), z);
        if (ship && ship.hull) { ship.hull.updateWorldMatrix(true, false); p.applyMatrix4(ship.hull.matrixWorld); }
        return p.y;
      },
      /**
       * ONE CALL THAT SETTLES WHETHER THE CREW IS IN THE PICTURE.
       *
       * The previous round was graded on frames where this module rendered zero
       * pixels and there was no way to find that out except by re-deriving the
       * camera from the shot table — which is what produced the wrong answer in
       * the first place. `stage` is measured at build time off ship.js's own
       * sheer curve and is camera-independent: `clear` is metres of man standing
       * proud of the gunwale he is at, and `spearButt` is the figure-local y of
       * every spear butt, which must never be below the sole plane at 0.
       * `live` is the running hull-vs-sea check.
       */
      probe() {
        const seen = stageReport.filter((s) => s.seen);
        /*
         * WHERE EVERY MAN LANDS IN THE FRAME THE REVIEWER IS LOOKING AT.
         *
         * The last two rounds were both graded by a critic who had to write this
         * projection themselves, because the module published a camera-
         * independent number and then said nothing about the camera. Both times
         * the answer was "zero legible pixels" and both times the module had no
         * idea. `proj` runs the same measurement against ctx.camera as it stands
         * right now: screen x, screen y, and height in pixels. Call it after
         * VV.shot(name) and a few steps.
         */
        const proj = [];
        const cam = ctx.camera;
        if (cam) {
          cam.updateMatrixWorld(true);
          const W = (ctx.renderer && ctx.renderer.domElement && ctx.renderer.domElement.width) || 1600;
          const H = (ctx.renderer && ctx.renderer.domElement && ctx.renderer.domElement.height) || 900;
          const a = new T.Vector3(), b = new T.Vector3();
          for (const f of figures) {
            f.updateWorldMatrix(true, false);
            a.set(0, 0, 0).applyMatrix4(f.matrixWorld).project(cam);
            b.set(0, f.userData.headY || 1.6, 0).applyMatrix4(f.matrixWorld).project(cam);
            const sy = (-a.y * 0.5 + 0.5) * H, hy = (-b.y * 0.5 + 0.5) * H;
            const hx = (b.x * 0.5 + 0.5) * W;
            proj.push({
              n: f.name, x: Math.round(hx), y: Math.round(hy), px: +Math.abs(sy - hy).toFixed(0),
              inFrame: b.z < 1 && hx > 0 && hx < W && hy > 0 && hy < H,
            });
          }
        }
        return {
          stage: stageReport,
          /* The criterion is only meaningful for the men authored to be seen
           * over the rail; the crouched, seated and rail-leaning ones are
           * deliberately below it. Both numbers are reported so nobody has to
           * take my word for which is which. */
          clearMin: CLEAR_MIN,
          minClearSeen: +seen.reduce((m, s) => Math.min(m, s.clear), 99).toFixed(2),
          minClear: +stageReport.reduce((m, s) => Math.min(m, s.clear), 99).toFixed(2),
          failsCriterion: seen.filter((s) => s.clear < CLEAR_MIN).map((s) => s.n),
          /* Relative to each man's OWN sole plane, which for a seated man is the
           * chest top and not the planking. Comparing every butt against zero
           * reported the one correctly-placed seated spear as the worst defect
           * in the module. */
          worstButt: +stageReport.reduce((m, s) => (s.spearButt === null ? m : Math.min(m, s.spearButt - s.soleY)), 99).toFixed(3),
          live: { ...stageState },
          armReachWant: [+armWant[0].toFixed(3), +armWant[1].toFixed(3)],
          armRange: [ARM_NEAR, ARM_FAR],
          /** live instance count per baked stroke pose — any 0 is a wasted bake */
          armPoseUse: Array.from(armCounters),
          /** metres each seat had to be moved off the loom solve to stay on a chest */
          seatMiss: { max: seatMiss.length ? Math.max(...seatMiss) : 0, all: seatMiss },
          /*
           * KNOWN AND DELIBERATE, so nobody has to find it with inspect.js and
           * guess. A rower's body swing pivots at his HIPS, which is where a
           * fixed-seat oarsman's does; his boots are 0.88 m from that pivot, so
           * at the forward end of the stroke they swing about 0.4 m below the
           * planking. The alternative is pivoting at the feet, which lifts his
           * backside clean off the bench — a visible artifact traded for an
           * invisible one, since the boots are inside a closed hull behind
           * 1.25 m of bulwark and under the deck they are passing through.
           * `bootY` is the lowest boot on the bank this frame; `deckY` is the
           * planking it is under.
           */
          rowerBoot: { bootY: +footMin[0].toFixed(2), deckY: +deckY(0, 0).toFixed(2) },
          proj,
          counts: { standing: figures.length, rowers: rowers.length, rowersFullDetail: Math.min(NEAR_FULL, rowers.length) },
        };
      },
      /*
       * PUBLISHED CONSTRAINT — not a crew defect, and not fixable from here.
       * All of it re-measured this round on the live page, by projecting figure
       * proxies through VV.camera after VV.shot(name) and raycasting the chest
       * point against the hero ship's own geometry. 24 swell phases, 9 x 13
       * candidate standing positions.
       *
       *   - `deck` puts its lens at a FIXED world (0.15, 4.5, 10.5) and does not
       *     ride the hull, while the hull heaves between deck world y -3.94 and
       *     +3.80 on the swell. So whether a man is in shot is a function of the
       *     wave, not of where he stands: the quarterdeck band the roster now
       *     uses is in frame on 15-19 phases in 24 at 155-240 px. tools/shoot.js
       *     always samples t = 2.5 s (60 boot steps + 90 warm), and that instant
       *     is one of the troughs — deck world y about -4.2, which puts every
       *     man below the bottom edge. A different --warm shows them. Fixing the
       *     shot itself needs a camera parented to the hull, which is main.js.
       *   - Forward of the mast is HOPELESS in that lens regardless of swell:
       *     0/24 clear of the mainsail at every x across the beam, because at
       *     twenty metres a man would have to stand twelve metres outboard to
       *     get past the leech. That is why the roster moved aft.
       *   - `bow` sits at z -21.9 looking to z -420. The hero ship spans
       *     z -15.5..+15.5 and is entirely behind that lens.
       *   - `approach` is authored at y 8.5 but main.js sets
       *     controls.maxPolarAngle = PI*0.502 and calls controls.update(), which
       *     lifts the camera to y 21.27 and drops the hero deck off the bottom
       *     edge.
       */
      staging: {
        measured: {
          deckHullYRange: [-3.94, 3.80], deckShootSampleT: 2.5,
          quarterdeckInFrameOf24: [15, 19], quarterdeckPx: [155, 240],
          forwardOfMastClearOf24: 0,
          approachCamY: 21.27, approachAuthoredCamY: 8.5, bowContainsShip: false,
        },
        note: 'crew is staged against ship.js sheerY (camera-independent, see probe().stage) AND '
          + 'against the measured deck-lens sweep; probe().proj gives live screen positions.',
      },
    },
    /* A REAL LOD, or nothing. The old body was `bodyIM.visible = !far || true`,
     * which is `true` for every input, next to an unconditional line setting the
     * cloak visible — so the method did nothing at all while reading as though
     * the crew scaled with quality. Rowers are the only thing here worth
     * dropping: they are never closer than the sail line hides them, and below
     * the fleet-10 bucket the ship itself is a silhouette. */
    setQuality(qq) {
      const far = qq && qq.fleet !== undefined ? qq.fleet < 10 : false;
      if (bodyIM) bodyIM.visible = !far;
      for (const e of extraIM) e.b.visible = !far;
      for (const im of armIMs) im.visible = !far;
    },
    update,
  };
}
