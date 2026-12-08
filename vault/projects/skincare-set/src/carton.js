// The retail cartons.
//
// WHY THESE ARE NOT IN THE BAG
// ---------------------------------------------------------------------------
// A carton is bigger than the thing inside it, so boxing the set makes it fit a
// case WORSE, not better - and a carton is opaque, so the packed-open frame the
// brief asks for by name would show five boxes instead of five products. Nobody
// packs boxed skincare into a washbag either; you unbox it and pack the bottle.
// So the cartons stage on the TABLE, as the retail half of a packaging study,
// and the bag is packed with bare product exactly as it would be in life.
//
// They earn their place anyway: a carton is where a beauty brand's identity
// actually lives at shelf, it is the natural home for the dense ingredient panel
// and the claim stack, and a boxed-and-unboxed pair is the standard hero frame
// for a launch. It also proves the colour system holds on a second substrate.
//
// A folding carton is board, not plastic: sharp folds with a fine crease radius,
// a matte uncoated face, and a slight sheen along the folds where the fibre is
// compressed. That material difference from the satin bottles is the point.

import * as THREE from 'three';
import * as GEO from './geo.js';
import * as S from './shapes.js';
import * as TEX from './textures.js';
import { clearance } from './assert.js';
import { mm, PRODUCTS, BRAND, CARTONS } from './params.js';

const add = (parent, geo, mat, name) => {
  const m = new THREE.Mesh(geo, mat);
  m.castShadow = true; m.receiveShadow = true;
  if (name) m.name = name;
  parent.add(m);
  return m;
};

// One carton, sized from the product it holds plus the clearance a real folding
// carton needs. Derived, never typed: change a bottle and its box follows.
export function buildCarton(key, product, M, q) {
  const C = CARTONS;
  const W = product.W + C.clearance * 2;
  const D = product.D + C.clearance * 2;
  const H = product.H + C.headroom;

  // A carton that does not fit its product is a box for something else. Cheap to
  // assert and impossible to eyeball once the two are never rendered together.
  clearance(`carton.${key}: holds its product across the width`, W - product.W, C.clearance * 2 - 1e-9);
  clearance(`carton.${key}: holds its product across the depth`, D - product.D, C.clearance * 2 - 1e-9);
  clearance(`carton.${key}: headroom over its product`, H - product.H, C.headroom - 1e-9);

  const group = new THREE.Group();
  group.name = `carton.${key}`;

  const seg = Math.max(48, Math.floor(q.planSeg / 2));
  // A crease radius, not a corner radius. Folded board holds a tight arris; a
  // generously rounded box reads as moulded plastic, which is the one thing a
  // carton must not look like.
  const plan = GEO.planRoundedRect(W / 2, D / 2, C.creaseR, seg);

  const rows = [];
  // The bottom and top folds each get their own tiny radius so the ends read as
  // folded flaps rather than as a cut solid.
  const NF = 3;
  for (let i = 0; i <= NF; i++) {
    const a = (i / NF) * (Math.PI / 2);
    rows.push({ y: C.creaseR * (1 - Math.cos(a)), t: 0, off: C.creaseR * (1 - Math.sin(a)) });
  }
  const NS = 10;
  for (let i = 1; i <= NS; i++) {
    rows.push({ y: C.creaseR + (H - 2 * C.creaseR) * (i / NS), t: 0, off: 0 });
  }
  for (let i = 1; i <= NF; i++) {
    const a = (i / NF) * (Math.PI / 2);
    rows.push({ y: H - C.creaseR + C.creaseR * Math.sin(a), t: 0, off: C.creaseR * (1 - Math.cos(a)) });
  }

  const geo = S.sweepMorph(plan, plan, rows, { capStart: 'down', capEnd: 'up' });

  // The same wrapped-label builder the bottles use, so the wordmark, the claim
  // stack and the INCI panel are laid out by ONE piece of code on both
  // substrates. That is what stops the carton drifting into a different brand.
  const tex = TEX.wrapLabel(PRODUCTS[key], {
    W, D, r: C.creaseR,
    bodyH: H,
    profileLen: geo.userData.profileLen,
    tilt: BRAND.wordmarkTiltDeg,
    // Horizontal like every other surface in the system.
    wordmarkVertical: false,
    wordmarkSpan: 0.82,
    wordmarkAt: 0.78,
  }, { W: 1024 });

  const mat = M.board.clone();
  mat.map = tex;
  mat.color = new THREE.Color(0xffffff);
  add(group, geo, mat, `carton.${key}.box`);

  return { group, size: { W, D, H } };
}

export function buildCartons(M, q) {
  const group = new THREE.Group();
  group.name = 'cartons';
  const made = {};
  for (const [key, p] of Object.entries(CARTONS.holds)) {
    const c = buildCarton(key, p, M, q);
    made[key] = c;
    group.add(c.group);
  }
  return { group, cartons: made };
}
