// Procedural textures. No image files anywhere in this project.
//
// THE WORDMARK IS HAND-AUTHORED VECTOR, NOT A FONT. It is the identity carrier -
// the brief calls it "the main visual identity carrier, not a small logo" - and a
// font stack is not deterministic: whichever machine renders the silhouette gate
// has to draw the same glyphs the build was tuned against. Eight letters as
// round-capped stroke paths costs less than arguing with font fallback, and it
// gives exactly the chunky rounded geometric weight the reference language wants.
//
// The small dense type IS canvas fillText, deliberately. It is set dressing that
// the brief says "doesn't need to be legible at distance", it never gates
// anything, and hand-authoring an ingredients list as vectors would be silly.
//
// ---------------------------------------------------------------------------
// MIRRORING - read this before touching the layout
// ---------------------------------------------------------------------------
// sweepMorph gives u = perimeter arc length, and planRoundedRect walks that arc
// anticlockwise seen from +y. A camera at +z sees +x on screen-RIGHT, so along
// the front face u increases while the surface moves LEFTWARD across the screen.
// Sampled straight, every label comes out mirrored.
//
// The studio rule is to fix that by flipping the source raster rather than by
// fighting the geometry. So the canvas is flipped ONCE on the way out, and that
// flip has a consequence that is easy to miss and cost a render here: after it,
// a texel sampled at u shows whatever was DRAWN at (1 - u). So every face must
// be drawn at (1 - itsArcFraction), which is what `mirrorX` below does.
//
// The trap: flipping the canvas AND negating repeat.x is TWO flips, which lands
// back at mirrored with the content in the right place - so the wordmark sits
// exactly where it should and reads backwards, which looks like a layout bug and
// is not. Exactly one reversal is needed. Verified by rendering, never by
// reading: this is invisible in the source.

import * as THREE from 'three';

// ---------------------------------------------------------------------------
// the Vaultine alphabet
// ---------------------------------------------------------------------------
// REDRAWN 2026-08-06. The first cut was a heavy geometric MONOLINE with fully
// rounded terminals, drawn as stroked centrelines with round caps and joins.
// That is precisely the reference brand's signature, and Thomas was right that
// it had stopped being a style reference and become a lookalike.
//
// So this is a different construction, not a tweak of the old one:
//
//   FILLED OUTLINES, not strokes. Every glyph is a closed polygon (plus a hole
//   where it has a counter), which is what makes the rest of the list possible
//   at all - a stroked path can only ever produce uniform width and whatever cap
//   shape the renderer offers.
//
//   FLAT-CUT TERMINALS with a chamfer. Every stroke ends square, and the outer
//   corners are cut at 45 rather than rounded. That single change is most of the
//   distance from the reference.
//
//   STROKE MODULATION. Stems are 0.30 of cap height, horizontal bars 0.21. A
//   monoline has no such contrast; this reads as drawn rather than as extruded.
//
//   SQUARED COUNTERS. The A's aperture and the U's bowl are flat-bottomed
//   trapezoids, not circles.
//
//   CHAMFERED JOINS on the diagonals, so V, A and N terminate on angled cuts
//   that echo a cut vault edge - which is where the name comes from and is the
//   one intentionally ownable move in the set.
//
// Declared in normalised INK space: x and y both 0..1 across the glyph's full
// inked extent, y down. `w` is that extent's width as a fraction of cap height.
// `c` is the contour list; the first is the outer boundary, any others are holes
// and are filled with the even-odd rule.
//
// Still chunky, still reads at a distance, still takes an off-axis tilt - the
// brief's three requirements for the mark - and it engraves cleanly because a
// filled outline has a real edge for a normal map to catch.
const GLYPHS = {
  V: { w: 1.00, c: [[[0, 0], [0.30, 0], [0.50, 0.56], [0.70, 0], [1.00, 0],
    [0.62, 1.00], [0.38, 1.00]]] },
  A: {
    w: 1.00,
    c: [
      [[0.38, 0], [0.62, 0], [1.00, 1.00], [0.71, 1.00], [0.645, 0.79],
        [0.355, 0.79], [0.29, 1.00], [0, 1.00]],
      [[0.435, 0.32], [0.565, 0.32], [0.615, 0.60], [0.385, 0.60]],
    ],
  },
  U: {
    w: 1.00,
    c: [[[0, 0], [0.30, 0], [0.30, 0.70], [0.37, 0.79], [0.63, 0.79],
      [0.70, 0.70], [0.70, 0], [1.00, 0], [1.00, 0.80], [0.83, 1.00],
      [0.17, 1.00], [0, 0.80]]],
  },
  L: { w: 0.90, c: [[[0, 0], [0.30, 0], [0.30, 0.79], [1.00, 0.79], [1.00, 1.00], [0, 1.00]]] },
  T: {
    w: 1.00,
    c: [[[0, 0], [1.00, 0], [1.00, 0.21], [0.65, 0.21], [0.65, 1.00],
      [0.35, 1.00], [0.35, 0.21], [0, 0.21]]],
  },
  I: { w: 0.30, c: [[[0, 0], [1.00, 0], [1.00, 1.00], [0, 1.00]]] },
  N: {
    w: 1.00,
    c: [[[0, 0], [0.29, 0], [0.71, 0.60], [0.71, 0], [1.00, 0], [1.00, 1.00],
      [0.71, 1.00], [0.29, 0.40], [0.29, 1.00], [0, 1.00]]],
  },
  E: {
    w: 0.92,
    c: [[[0, 0], [1.00, 0], [1.00, 0.21], [0.33, 0.21], [0.33, 0.39],
      [0.86, 0.39], [0.86, 0.60], [0.33, 0.60], [0.33, 0.79], [1.00, 0.79],
      [1.00, 1.00], [0, 1.00]]],
  },
};

// Space between adjacent ink boxes, as a fraction of cap height. Filled letters
// need less air than stroked centrelines did.
const TRACK = 0.105;
// Corner chamfer, as a fraction of cap height. Applied to every outer corner of
// every contour, which is what gives the flat-cut terminals their bevel.
const CHAMFER = 0.052;

export function wordmarkWidth(text, cap) {
  let w = 0;
  for (let i = 0; i < text.length; i++) {
    const g = GLYPHS[text[i]];
    if (!g) { w += cap * 0.42; continue; }
    w += g.w * cap;
    if (i < text.length - 1) w += TRACK * cap;
  }
  return w;
}

// Draws `text` with its LEFT edge at x and its CAP TOP at y. Returns the advance.
export function drawWordmark(g2, text, x, y, cap, colour) {
  // Vault copy: the brand name is left off the packs. Sizes still use wordmarkWidth, so the layout holds.
  if (text === 'VAULTINE') return;
  g2.save();
  g2.fillStyle = colour;
  let cx = x;
  for (let i = 0; i < text.length; i++) {
    const gl = GLYPHS[text[i]];
    if (!gl) { cx += cap * 0.42; continue; }
    const sx = (u) => cx + u * gl.w * cap;
    const sy = (v) => y + v * cap;
    const ch = CHAMFER * cap;
    // One path made of every contour, filled even-odd, so counters knock out.
    g2.beginPath();
    for (const contour of gl.c) {
      const n = contour.length;
      const P = contour.map(([px2, py2]) => [sx(px2), sy(py2)]);
      for (let k = 0; k < n; k++) {
        const a = P[(k - 1 + n) % n], b = P[k], c = P[(k + 1) % n];
        const inLen = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const outLen = Math.hypot(c[0] - b[0], c[1] - b[1]) || 1;
        const d = Math.min(ch, inLen * 0.5, outLen * 0.5);
        const p1 = [b[0] - ((b[0] - a[0]) / inLen) * d, b[1] - ((b[1] - a[1]) / inLen) * d];
        const p2 = [b[0] + ((c[0] - b[0]) / outLen) * d, b[1] + ((c[1] - b[1]) / outLen) * d];
        if (k === 0) g2.moveTo(p1[0], p1[1]); else g2.lineTo(p1[0], p1[1]);
        g2.lineTo(p2[0], p2[1]);
      }
      g2.closePath();
    }
    g2.fill('evenodd');
    cx += gl.w * cap + (i < text.length - 1 ? TRACK * cap : 0);
  }
  g2.restore();
  return cx - x;
}

// ---------------------------------------------------------------------------
// unrolling a rounded-rect bottle
// ---------------------------------------------------------------------------
// planRoundedRect walks: +x face (back to front), front-right corner, +z face
// (right to left), front-left corner, -x face, back-left corner, -z face,
// back-right corner. This returns where each of those lands as a fraction of the
// perimeter, so the label lays out on the geometry's own parameterisation instead
// of on a guess. If the plan builder ever changes, this is the one place to fix.
export function unrollLayout(W, D, r) {
  const sx = W / 2 - r, sz = D / 2 - r;
  const arc = r * Math.PI / 2;
  const runs = [
    ['rightBack', 2 * sz],   // +x face
    ['cornerFR', arc],
    ['front', 2 * sx],       // +z face  <- the hero face
    ['cornerFL', arc],
    ['left', 2 * sz],        // -x face
    ['cornerBL', arc],
    ['back', 2 * sx],        // -z face  <- the INCI panel
    ['cornerBR', arc],
  ];
  const perim = runs.reduce((a, b) => a + b[1], 0);
  const at = {};
  let s = 0;
  for (const [name, len] of runs) {
    at[name] = [s / perim, (s + len) / perim];
    s += len;
  }
  return { perim, at };
}

const px = (frac, W) => frac * W;

// ---------------------------------------------------------------------------
// the wrapped pack label
// ---------------------------------------------------------------------------
// One texture covers the whole bottle: body colour, front wordmark, front claim
// stack, and the dense INCI panel on the back. That is how a real pack is
// printed and it means the front and back cannot drift apart.
export function wrapLabel(product, geom, opts = {}) {
  const { W = 1280 } = opts;
  const lay = unrollLayout(geom.W, geom.D, geom.r);
  // Keep the pixel aspect equal to the physical aspect or the type stretches.
  const H = Math.round(W * (geom.profileLen / lay.perim));
  // A canvas sized NaN silently becomes 0x0 and the only symptom is drawImage
  // throwing four calls later with nothing about which pack it was. Name the
  // offender here instead: an assertion that says WHAT is wrong is worth ten
  // that say something is.
  if (!Number.isFinite(H) || H < 8) {
    throw new Error(`wrapLabel(${product.label}): bad canvas height ${H}. `
      + `profileLen=${geom.profileLen} perim=${lay.perim.toFixed(2)} `
      + `W=${geom.W} D=${geom.D} r=${geom.r}`);
  }
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');

  const mmToPxX = W / lay.perim;
  const mmToPxY = H / geom.profileLen;
  // v = 0 is the BOTTOM of the profile (the loft accumulates arc length upward),
  // and canvas y runs down, so everything below converts through this.
  const yAt = (mmFromBottom) => H - mmFromBottom * mmToPxY;

  g.fillStyle = product.body;
  g.fillRect(0, 0, W, H);

  const accent = product.accent;
  // The canvas is flipped on the way out, so a face at arc fraction f must be
  // DRAWN at (1 - f). See the mirroring note at the top of this file.
  const mirrorX = (a, b) => (1 - (a + b) / 2) * W;
  const fx = mirrorX(lay.at.front[0], lay.at.front[1]);     // front face centre
  const bx = mirrorX(lay.at.back[0], lay.at.back[1]);       // back face centre
  const frontW = (lay.at.front[1] - lay.at.front[0]) * W;
  const bodyMm = geom.bodyH;

  // --- front face -----------------------------------------------------------
  g.save();
  g.translate(fx, 0);

  // The cap height is DERIVED from how much of the pack the mark should span,
  // not typed in. VAULTINE is eight letters where the reference language's marks
  // are five, so a cap height copied straight off the plate runs a 219 mm
  // wordmark down a 143 mm bottle and the pack reads "AULTI". Set the span, let
  // the cap follow, and it stays right on every SKU including the short one.
  const unit = wordmarkWidth('VAULTINE', 1);             // length at cap = 1
  const vertical = geom.wordmarkVertical;
  // Vertical marks are limited by the BODY HEIGHT, horizontal ones by the width
  // of the front face.
  const runMm = vertical ? bodyMm : geom.W;
  const capMm = (geom.wordmarkSpan * runMm) / unit;
  // How much of the body's HEIGHT the mark eats. A vertical mark occupies its
  // whole length; a horizontal one occupies only its cap height, and treating
  // those the same throws away half a short bottle's front panel.
  const markHalfFrac = vertical
    ? geom.wordmarkSpan / 2
    : (capMm / 2) / bodyMm;
  {
    const cap = capMm * (vertical ? mmToPxY : mmToPxX);
    const wmW = wordmarkWidth('VAULTINE', cap);
    g.save();
    g.translate(0, yAt(bodyMm * geom.wordmarkAt));
    g.rotate((vertical ? -Math.PI / 2 : 0) + (geom.tilt * Math.PI) / 180);
    drawWordmark(g, 'VAULTINE', -wmW / 2, -cap / 2, cap, accent);
    g.restore();
  }

  // Claim stack, lower third. Product name in caps, then the actives with the
  // leading "+" the reference language uses, then a hairline, then the tagline,
  // then the volume at the foot. Six short runs, which is exactly the ink-band
  // pattern tools/detail.js measured on all four reference SKUs.
  //
  // The type is SIZED TO FIT the band between the wordmark's bottom edge and the
  // volume line, not set in absolute millimetres. Absolute sizes are fine on a
  // 143 mm cleanser and overflow the foot of a 56 mm serum, which printed the
  // last three lines on top of each other. Same rule as the wordmark's own cap
  // height: state the space, derive the size.
  const nameLines = product.line.split(' ').reduce((acc, w2) => {
    if (!acc.length || (acc[acc.length - 1] + ' ' + w2).length > 15) acc.push(w2);
    else acc[acc.length - 1] += ' ' + w2;
    return acc;
  }, []);
  // The block in units of `claimSize`: name lines at 1.30x, the actives, the
  // rule, the two tagline lines, and the gaps between the groups.
  const NAME_RATIO = 1.30;
  // The leading NAME_RATIO is the baseline offset below - it is part of the
  // block's height and leaving it out of the budget pushes the last two lines
  // off the foot of the panel.
  const units = NAME_RATIO
    + nameLines.length * NAME_RATIO * 1.18
    + 0.5 + product.claims.length * 1.32
    + 0.5 + 1.5 + 1.22 + 0.6;
  const bandTop = bodyMm * (geom.wordmarkAt - markHalfFrac) - bodyMm * 0.035;
  const bandBot = bodyMm * 0.105;
  const claimSize = Math.min(2.7 * mmToPxY, ((bandTop - bandBot) * mmToPxY) / units);
  const nameSize = claimSize * NAME_RATIO;

  g.textAlign = 'center';
  g.fillStyle = accent;
  // fillText positions by BASELINE, so a line drawn at bandTop actually sits a
  // full cap height ABOVE it and runs into the wordmark. Start one line down.
  let cy = yAt(bandTop) + nameSize;
  g.font = `600 ${nameSize}px Inter, "Segoe UI", Arial, sans-serif`;
  for (const part of nameLines) {
    g.fillText(part, 0, cy);
    cy += nameSize * 1.18;
  }
  cy += claimSize * 0.5;
  g.font = `400 ${claimSize}px Inter, "Segoe UI", Arial, sans-serif`;
  for (const cl of product.claims) { g.fillText(cl, 0, cy); cy += claimSize * 1.32; }

  cy += claimSize * 0.5;
  g.globalAlpha = 0.55;
  g.fillRect(-frontW * 0.30, cy, frontW * 0.60, Math.max(1, 0.28 * mmToPxY));
  g.globalAlpha = 1;
  cy += claimSize * 1.5;
  g.font = `700 ${claimSize}px Inter, "Segoe UI", Arial, sans-serif`;
  g.fillText('BOOSTED BARRIER.', 0, cy); cy += claimSize * 1.22;
  g.fillText('BETTER SKIN.', 0, cy);

  g.font = `400 ${claimSize * 0.88}px Inter, "Segoe UI", Arial, sans-serif`;
  g.fillText(product.volume, 0, yAt(bodyMm * 0.048));
  g.restore();

  // --- back face: the INCI panel -------------------------------------------
  // Deliberately dense. The reference has a rotated "YOUR INCI DECODED" label and
  // a vertical rule down the left edge of a long dotted-leader list, and that
  // texture of information is the thing that makes a pack look real at macro
  // range even when nobody reads a word of it.
  g.save();
  g.translate(bx, 0);
  const backW = (lay.at.back[1] - lay.at.back[0]) * W;
  const pad = backW * 0.10;

  // icon row
  const icoR = backW * 0.085;
  const icoY = yAt(bodyMm * 0.88);
  const icons = ['FRAGRANCE FREE', 'DERM APPROVED', 'VEGAN FRIENDLY'];
  g.strokeStyle = accent; g.fillStyle = accent;
  icons.forEach((name, i) => {
    const ix = (i - 1) * icoR * 2.55;
    g.save();
    g.lineWidth = Math.max(1, icoR * 0.075);
    g.beginPath(); g.arc(ix, icoY, icoR * 0.66, 0, Math.PI * 2); g.stroke();
    // a simple pictogram: a leaf, a tick, a drop - three strokes each, no more
    g.lineWidth = Math.max(1, icoR * 0.10);
    g.beginPath();
    if (i === 0) { g.arc(ix, icoY, icoR * 0.30, 0, Math.PI * 2); g.moveTo(ix - icoR * 0.3, icoY); g.lineTo(ix + icoR * 0.3, icoY); }
    else if (i === 1) { g.moveTo(ix - icoR * 0.28, icoY); g.lineTo(ix - icoR * 0.05, icoY + icoR * 0.24); g.lineTo(ix + icoR * 0.30, icoY - icoR * 0.24); }
    else { g.moveTo(ix, icoY - icoR * 0.32); g.quadraticCurveTo(ix + icoR * 0.33, icoY + icoR * 0.10, ix, icoY + icoR * 0.30); g.quadraticCurveTo(ix - icoR * 0.33, icoY + icoR * 0.10, ix, icoY - icoR * 0.32); }
    g.stroke();
    // legend curved round the ring, small
    g.font = `500 ${icoR * 0.20}px Inter, "Segoe UI", Arial, sans-serif`;
    g.textAlign = 'center';
    const chars = name.split('');
    const spread = Math.PI * 1.12;
    chars.forEach((ch, k) => {
      const a = -Math.PI / 2 - spread / 2 + (spread * k) / Math.max(1, chars.length - 1);
      g.save();
      g.translate(ix + Math.cos(a) * icoR * 0.86, icoY + Math.sin(a) * icoR * 0.86);
      g.rotate(a + Math.PI / 2);
      g.fillText(ch, 0, 0);
      g.restore();
    });
    g.restore();
  });

  // the rotated spine label and its rule
  const listTop = yAt(bodyMm * 0.80);
  const listBot = yAt(bodyMm * 0.10);
  g.strokeStyle = accent;
  g.lineWidth = Math.max(1, backW * 0.006);
  g.beginPath();
  g.moveTo(-backW / 2 + pad * 0.62, listTop);
  g.lineTo(-backW / 2 + pad * 0.62, listBot);
  g.stroke();
  g.save();
  g.translate(-backW / 2 + pad * 0.30, (listTop + listBot) / 2);
  g.rotate(-Math.PI / 2);
  g.fillStyle = accent;
  g.textAlign = 'center';
  g.font = `700 ${backW * 0.042}px Inter, "Segoe UI", Arial, sans-serif`;
  g.fillText('YOUR INCI DECODED', 0, 0);
  g.restore();

  // heading + the list itself
  const listX = -backW / 2 + pad * 0.92;
  const listW = backW / 2 + backW * 0.40 - listX;
  g.textAlign = 'left';
  g.font = `700 ${backW * 0.040}px Inter, "Segoe UI", Arial, sans-serif`;
  g.fillText('INGREDIENTS / INGREDIENTES', listX, listTop + backW * 0.05);
  const rowH = (listBot - (listTop + backW * 0.10)) / INCI.length;
  const fs = Math.min(rowH * 0.80, backW * 0.030);
  g.font = `400 ${fs}px Inter, "Segoe UI", Arial, sans-serif`;
  INCI.forEach(([nm, fn], i) => {
    const ry = listTop + backW * 0.10 + rowH * (i + 0.85);
    g.fillText(nm, listX, ry);
    const nw = g.measureText(nm).width;
    const fw = g.measureText(fn).width;
    g.fillText(fn, listX + listW - fw, ry);
    // dot leaders, the detail that makes the panel read as a real INCI list
    g.save();
    g.globalAlpha = 0.7;
    const d0 = listX + nw + fs * 0.4, d1 = listX + listW - fw - fs * 0.4;
    for (let dx = d0; dx < d1; dx += fs * 0.42) g.fillRect(dx, ry - fs * 0.10, Math.max(1, fs * 0.09), Math.max(1, fs * 0.09));
    g.restore();
  });
  g.restore();

  // --- the global flip, see the note at the top of this file ----------------
  const flipped = document.createElement('canvas');
  flipped.width = W; flipped.height = H;
  const fg = flipped.getContext('2d');
  fg.translate(W, 0);
  fg.scale(-1, 1);
  fg.drawImage(c, 0, 0);

  const tex = new THREE.CanvasTexture(flipped);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  // loft() writes u = arcLength*0.1 and v = profileArcLength*0.1, in cm. Bring
  // both back to 0..1 over the real perimeter and the real profile.
  tex.repeat.set(1 / (lay.perim * 0.1), 1 / (geom.profileLen * 0.1));
  // repeat.x stays POSITIVE. The single reversal is the canvas flip above, and
  // the layout already compensates for it through mirrorX.
  return tex;
}

// A short list, but a real one - every entry is a genuine INCI name with its
// genuine function, because a panel of invented words reads wrong even at a size
// nobody can focus on.
const INCI = [
  ['Aqua', 'Solvent'], ['Glycerin', 'Humectant'], ['Niacinamide', 'Skin-Conditioning'],
  ['Squalane', 'Emollient'], ['Cetearyl Alcohol', 'Emulsifier'], ['Caprylic Triglyceride', 'Emollient'],
  ['Panthenol', 'Skin-Conditioning'], ['Ceramide NP', 'Skin-Conditioning'], ['Cholesterol', 'Emollient'],
  ['Sodium Hyaluronate', 'Humectant'], ['Butylene Glycol', 'Solvent'], ['Allantoin', 'Soothing'],
  ['Tocopheryl Acetate', 'Antioxidant'], ['Xanthan Gum', 'Viscosity Control'], ['Citric Acid', 'pH Adjuster'],
  ['Sodium Benzoate', 'Preservative'], ['Potassium Sorbate', 'Preservative'], ['Phenoxyethanol', 'Preservative'],
];

// ---------------------------------------------------------------------------
// small marks
// ---------------------------------------------------------------------------
// The jar lid and the bag both carry the wordmark, and they must be the SAME
// wordmark as the bottles or the family stops being a family. Same glyph table,
// so that is true by construction rather than by care.
export function stampTexture(colour, bg, opts = {}) {
  const { W = 1024, tilt = 0, alpha = false, cap = 0.44 } = opts;
  const H = Math.round(W * 0.26);
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  if (!alpha) { g.fillStyle = bg; g.fillRect(0, 0, W, H); }
  const capPx = H * cap;
  const wmW = wordmarkWidth('VAULTINE', capPx);
  g.save();
  g.translate(W / 2, H / 2);
  g.rotate((tilt * Math.PI) / 180);
  drawWordmark(g, 'VAULTINE', -wmW / 2, -capPx / 2, capPx, colour);
  g.restore();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

// The wordmark as a HEIGHT field, for the bag's debossed stamp and the jar lid's
// embossed one. White = proud, black = flush. Linear, never sRGB.
export function stampHeight(opts = {}) {
  const { W = 1024, tilt = 0, invert = false } = opts;
  const H = Math.round(W * 0.26);
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = invert ? '#ffffff' : '#000000';
  g.fillRect(0, 0, W, H);
  const capPx = H * 0.44;
  const wmW = wordmarkWidth('VAULTINE', capPx);
  g.save();
  g.translate(W / 2, H / 2);
  g.rotate((tilt * Math.PI) / 180);
  drawWordmark(g, 'VAULTINE', -wmW / 2, -capPx / 2, capPx, invert ? '#000000' : '#ffffff');
  g.restore();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.NoColorSpace;
  tex.anisotropy = 4;
  return tex;
}

// A sampler over the wordmark's coverage, for DEBOSSING it into real geometry.
//
// Returns f(u, v) -> 0..1, u and v both 0..1 across the stamp's own box. The
// mark is rasterised once into a small offscreen canvas and read back, so the
// deboss and the printed mark are generated from the SAME glyph outlines and
// cannot drift apart.
export function stampCoverage(opts = {}) {
  const { W = 512, tilt = 0, feather = 1.6 } = opts;
  const H = Math.round(W * 0.26);
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
  const capPx = H * 0.44;
  const wmW = wordmarkWidth('VAULTINE', capPx);
  g.save();
  g.translate(W / 2, H / 2);
  g.rotate((tilt * Math.PI) / 180);
  drawWordmark(g, 'VAULTINE', -wmW / 2, -capPx / 2, capPx, '#fff');
  g.restore();
  // A short blur softens the cut edge, which is what a real press does to
  // leather - it compresses the fibre either side of the die rather than
  // producing a knife edge.
  g.filter = `blur(${feather}px)`;
  g.drawImage(c, 0, 0);
  g.filter = 'none';
  const d = g.getImageData(0, 0, W, H).data;
  return (u, v) => {
    if (u < 0 || u > 1 || v < 0 || v > 1) return 0;
    const x = Math.min(W - 1, Math.max(0, Math.round(u * (W - 1))));
    const y = Math.min(H - 1, Math.max(0, Math.round(v * (H - 1))));
    return d[(y * W + x) * 4] / 255;
  };
}

// A soft round sprite for the mist. Square points read as confetti; a radial
// falloff with no hard edge is what makes overlapping particles merge into a
// cloud instead of stacking as visible dots.
export function mistSprite(N = 64) {
  const c = document.createElement('canvas');
  c.width = N; c.height = N;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(N / 2, N / 2, 0, N / 2, N / 2, N / 2);
  grd.addColorStop(0.0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.45, 'rgba(255,255,255,0.42)');
  grd.addColorStop(1.0, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, N, N);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// ---------------------------------------------------------------------------
// materials support
// ---------------------------------------------------------------------------
function noiseCanvas(N, fn) {
  const c = document.createElement('canvas');
  c.width = N; c.height = N;
  const g = c.getContext('2d');
  const img = g.createImageData(N, N);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const [r, gg, b] = fn(x / N, y / N, x, y);
      const o = (y * N + x) * 4;
      img.data[o] = r; img.data[o + 1] = gg; img.data[o + 2] = b; img.data[o + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

// Deterministic value noise. Math.random would make the silhouette gate
// non-reproducible between runs, which defeats the point of having a gate.
function hash2(x, y) {
  let h = x * 374761393 + y * 668265263;
  h = (h ^ (h >> 13)) * 1274126177;
  return ((h ^ (h >> 16)) >>> 0) / 4294967295;
}
function vnoise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi), b = hash2(xi + 1, yi), c2 = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
  return (a * (1 - u) + b * u) * (1 - v) + (c2 * (1 - u) + d * u) * v;
}
function fbm(x, y, oct = 4) {
  let s = 0, a = 0.5, f = 1;
  for (let i = 0; i < oct; i++) { s += a * vnoise(x * f, y * f); f *= 2.07; a *= 0.5; }
  return s;
}

// Pebbled leather. The grain is a cell pattern, not fbm: real pebbled leather is
// a field of rounded bumps with dark creases between them, and fbm gives you
// crumpled paper instead.
export function leatherNormal(N = 1024, scale = 46) {
  const hAt = (u, v) => {
    const gx = u * scale, gy = v * scale;
    const xi = Math.floor(gx), yi = Math.floor(gy);
    let best = 1e9, second = 1e9;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const cx = xi + dx, cy = yi + dy;
        const px2 = cx + hash2(cx, cy) * 0.86 + 0.07;
        const py2 = cy + hash2(cx + 91, cy + 47) * 0.86 + 0.07;
        const d = Math.hypot(gx - px2, gy - py2);
        if (d < best) { second = best; best = d; } else if (d < second) second = d;
      }
    }
    // Distance to the cell EDGE, so each pebble crowns and the creases sink.
    const edge = Math.min(1, (second - best) * 1.35);
    const crown = Math.pow(edge, 0.62);
    return crown * 0.82 + fbm(u * 220, v * 220, 3) * 0.18;
  };
  const e = 1 / N;
  const c = noiseCanvas(N, (u, v) => {
    const h0 = hAt(u, v);
    const hx = hAt(u + e, v), hy = hAt(u, v + e);
    const STR = 2.6;
    const nx = (h0 - hx) * STR * N * e, ny = (h0 - hy) * STR * N * e;
    const L = Math.hypot(nx, ny, 1);
    return [((nx / L) * 0.5 + 0.5) * 255, ((-ny / L) * 0.5 + 0.5) * 255, ((1 / L) * 0.5 + 0.5) * 255];
  });
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.NoColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
}

// Roughness variation for the leather. A roughness map MULTIPLIES, so it must
// sit in a narrow band near 1 or patches of it turn into a different material
// every few centimetres (studio lesson, 2026-08-03).
export function leatherRough(N = 512) {
  const c = noiseCanvas(N, (u, v) => {
    const n = fbm(u * 26, v * 26, 4);
    const g = (0.90 + n * 0.10) * 255;
    return [g, g, g];
  });
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.NoColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

// The satin plastic of the packs. Very shallow - injection-moulded skincare
// packaging is smooth, and overdoing this is what makes procedural plastic read
// as rubber.
export function packRough(N = 512) {
  const c = noiseCanvas(N, (u, v) => {
    const n = fbm(u * 60, v * 60, 3);
    const g = (0.93 + n * 0.07) * 255;
    return [g, g, g];
  });
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.NoColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

// Brushed radial grain for the gold zip hardware. Anisotropy is what says
// "metal that was machined"; a normal map alone does not.
export function goldRough(N = 512) {
  const c = noiseCanvas(N, (u, v) => {
    const n = fbm(u * 340, v * 5, 3);
    const g = (0.72 + n * 0.24) * 255;
    return [g, g, g];
  });
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.NoColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

// The bag's lining: a fine woven twill, pale, so the open state has something
// with structure in it rather than a flat grey cavity.
export function linerNormal(N = 512) {
  const hAt = (u, v) => {
    const gx = u * 150, gy = v * 150;
    return (Math.sin(gx * Math.PI) * Math.sin(gy * Math.PI * 0.5) * 0.5 + 0.5) * 0.7
      + fbm(u * 90, v * 90, 2) * 0.3;
  };
  const e = 1 / N;
  const c = noiseCanvas(N, (u, v) => {
    const h0 = hAt(u, v), hx = hAt(u + e, v), hy = hAt(u, v + e);
    const nx = (h0 - hx) * 1.1, ny = (h0 - hy) * 1.1;
    const L = Math.hypot(nx, ny, 1);
    return [((nx / L) * 0.5 + 0.5) * 255, ((-ny / L) * 0.5 + 0.5) * 255, ((1 / L) * 0.5 + 0.5) * 255];
  });
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.NoColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}
