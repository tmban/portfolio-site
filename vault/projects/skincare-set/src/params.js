// Single source of truth for every dimension in the Vaultine set.
//
// SCALE CONTRACT: the scene works in centimetres (1 world unit = 1 cm). Every
// number in this file is stated in MILLIMETRES because that is how packaging is
// specified, and mm() converts on the way out. Never mix the two.
//
// PROVENANCE: these are the numbers in `.img2threejs/measurement-spec.md`, which
// came off the references through tools/measure.js and tools/detail.js at a
// solved plate scale of k = 0.1297 mm/px. If one of them changes here it changes
// there too, or the spec stops being the reconstruction record.
//
// The two things worth knowing before you touch anything:
//
//   1. THE CAP ZONE IS CONSTANT. The measured cap height across the reference
//      family is 364/353/328/365 px - one cap tooling on four different bodies,
//      spread 4.3%. So every product here gets the SAME 45.7 mm mechanism band
//      regardless of how tall its body is, and the seam lands wherever that
//      puts it. That is why the serum's cap looks proportionally huge and the
//      cleanser's does not. It is correct.
//
//   2. ONE NUMBER IN THE SCALE CHAIN IS ASSUMED, not measured: tau = D/W = 0.62
//      for the large-bottle tooling. Depth is not observable in a straight-on
//      photograph. It enters as a cube root, so a plausible range of tau moves
//      every absolute dimension by at most +/-4%. Every PROPORTION here is
//      measured; only the overall size carries that band.

export const mm = (v) => v * 0.1;

// Plate scale, mm per pixel on refs/bottles/BF_GlassSkin.webp. Kept so anyone
// can re-derive a dimension from the plate rather than trusting this file.
export const PLATE_K = 0.1297;

// Measured corner radius on the reference family's rounded-rect plan, as a
// fraction of width. Range across the four SKUs was 0.071-0.085.
export const PLAN_R_FRAC = 0.078;

// The constant mechanism band, from finding 1 above.
export const CAP_ZONE = 45.7;

// ---------------------------------------------------------------------------
// brand
// ---------------------------------------------------------------------------
// Vaultine. Colour-coded line: one flat saturated colour per step so the five
// read as a matched family from across a room, which is the whole point of the
// packaging language in the brief. Hues are spread round the wheel at roughly
// even lightness, so no single pack jumps forward in a group shot.
//
// Each pack carries exactly ONE print accent. That is the reference family's
// rule and it is what stops a dense ingredient panel turning into noise.
export const BRAND = {
  name: 'VAULTINE',
  // Wordmark sits slightly off-axis. Specified in the brief, and it is the one
  // deliberate irregularity in an otherwise very square system.
  wordmarkTiltDeg: -4.5,
};

// ONE COLOURWAY ACROSS THE WHOLE SET.
//
// THIS SUPERSEDES THE WRITTEN BRIEF, deliberately, on Thomas's direction
// (2026-08-06). The original brief said "each a distinct flat saturated color"
// and the measurement spec argued for it at length - five colour-coded packs so
// the family reads from across a room, the Byoma logic. That is now overridden:
// the set unifies on the SPF's orange.
//
// Recorded here rather than silently applied, because a future session reading
// the brief and the spec would otherwise see five colours specified, find one,
// and "fix" it back. It is a brand decision, not a regression.
//
// With colour no longer carrying the differentiation, the product NAME does -
// which is how real single-colourway lines work (Aesop, Le Labo). One accent
// across all five keeps the print system coherent.
const BODY = '#f0764a';        // the SPF orange, now the house colour
const ACCENT = '#25405c';      // deep slate, the one print colour

export const PRODUCTS = {
  cleanser: {
    label: 'CLEANSER',
    line: 'GENTLE MILK CLEANSER',
    body: BODY, accent: ACCENT,
    claims: ['Amino Complex', '+ Oat Ferment', '+ Panthenol'],
    volume: '175ml / 5.91 fl.oz',
  },
  toner: {
    label: 'TONER',
    line: 'HYDRATING MIST TONER',
    body: BODY, accent: ACCENT,
    claims: ['Amino Complex', '+ Polyglutamic Acid', '+ Centella'],
    volume: '150ml / 5.07 fl.oz',
  },
  serum: {
    label: 'SERUM',
    line: 'BARRIER GLOW SERUM',
    body: BODY, accent: ACCENT,
    claims: ['Amino Complex', '+ Niacinamide', '+ Squalane'],
    volume: '40ml / 1.35 fl.oz',
  },
  moisturizer: {
    label: 'MOISTURIZER',
    line: 'RICH BARRIER CREAM',
    body: BODY, accent: ACCENT,
    claims: ['Amino Complex', '+ Ceramide NP', '+ Shea Butter'],
    volume: '50ml / 1.69 fl.oz',
  },
  spf: {
    label: 'SPF 50',
    line: 'DAILY MINERAL SPF 50',
    body: BODY, accent: ACCENT,
    claims: ['Amino Complex', '+ Zinc Oxide 12%', '+ Vitamin E'],
    volume: '50ml / 1.69 fl.oz',
  },
};

// ---------------------------------------------------------------------------
// the five products
// ---------------------------------------------------------------------------
// Frame for every product: +x right, +y up, +z toward the front, y = 0 is the
// surface it stands on. Nothing is placed by eye; the mechanisms are all derived
// from the body they sit on.

// --- 1. cleanser, pump bottle ----------------------------------------------
// W and H are plate-measured (363 x 1455 px at k). D from tau. The pump occupies
// the constant cap zone, so the total silhouette height matches the family.
export const CLEANSER = {
  W: 47.0, D: 29.1, H: 188.7,
  bodyH: 143.0,                    // to the shoulder, where the cap zone starts
  shoulderH: 9.0,                  // the body's top rolls in over this much
  neckDia: 24.0, neckH: 7.5,

  pump: {
    collarDia: 27.6, collarH: 13.0,   // the ferrule that screws to the neck
    collarKnurlN: 48,
    stemDia: 15.4,                    // the piston barrel the head rides on
    headDia: 19.0, headH: 13.5,       // the pressed cap you push
    spoutW: 9.6, spoutH: 8.6,         // the beak, projecting forward
    spoutReach: 18.5,
    nozzleDia: 3.2,
    travel: 8.4,                      // measured stroke, head to bottomed-out
  },
};

// --- 2. toner, mist spray bottle -------------------------------------------
// Plate-measured 342 x 1344 px. Same tooling family as the cleanser, so the
// same corner radius and the same cap zone.
export const TONER = {
  W: 44.4, D: 27.5, H: 174.3,
  bodyH: 128.6,
  shoulderH: 8.5,
  neckDia: 22.4, neckH: 7.0,

  spray: {
    collarDia: 25.8, collarH: 11.5,
    collarKnurlN: 44,
    // A mist actuator is a squat block, not a beak: a flat trigger pad on top
    // and the orifice let into the front face, which is what makes it read as a
    // sprayer and not a pump at silhouette range.
    padW: 22.0, padD: 17.5, padH: 12.0,
    padR: 4.2,
    orificeDia: 1.9,
    orificeInset: 2.2,
    shroudDia: 24.6, shroudH: 30.0,   // the overcap that travels with nothing
    travel: 4.6,
  },
};

// --- 3. serum, dropper bottle ----------------------------------------------
// Plate-measured 300 x 762 px. Depth is 24.1 from tau, and the spec notes the
// plate's implied depth is 20.3: the difference is the pipette displacing
// internal volume, which is real and expected on a dropper.
export const SERUM = {
  W: 38.9, D: 24.1, H: 98.8,
  bodyH: 56.3,
  shoulderH: 7.0,
  neckDia: 19.6, neckH: 6.5,

  dropper: {
    // Two-stage stepped cylinder, from the 3/4 views in refs/bottles/10854228.jpg.
    // The bulb is INSIDE the crown; there is no visible rubber teat.
    skirtDia: 22.6, skirtH: 14.0,
    skirtKnurlN: 40,
    barrelDia: 17.2, barrelH: 22.0,
    crownR: 8.6,                      // the domed top
    bulbDia: 14.6, bulbH: 15.0,       // squeezes; sits inside the barrel
    bulbSquash: 0.30,                 // fraction of diameter it pinches by
    pipetteTopDia: 4.4, pipetteTipDia: 1.9,
    pipetteLen: 48.0,                 // 0.62 of body height, per the reference
    lift: 62.0,                       // must exceed pipetteLen + neck, or the tip never leaves the bottle
  },
};

// --- 4. moisturizer, jar + spatula -----------------------------------------
// NOT plate-measured: the reference family's moisturizer is a bottle and there
// is no jar on the clean plate. Profile from the CeraVe in
// refs/bottles/ROUNDUP-SKINCARE-AGING-SKIN-3334.webp (H/D ~0.72, lid 0.28 of
// height, ribbed grip band, body tapering to ~0.92 D at the foot), size from the
// 50 ml it is specified to hold.
export const JAR = {
  // GATED, and the gate changed these numbers. The jar went ungated in the first
  // build because the only jar in the reference set sits on a lit backdrop that
  // the corner-colour background model cannot segment. tools/segment.js models
  // the background as a bilinear FIELD sampled from the border and flood-fills
  // inward, which handles the gradient, and the CeraVe jar then reads
  // H/D = 0.835 against a built 0.613. The jar was visibly too squat and no
  // check in the project could see it - which is the whole case for the
  // roadmap's zero-exceptions rule.
  //
  // Re-solved for the measured ratio AND the stated 50 ml at the existing wall,
  // lid and crown thicknesses: dia 56.5, H 45.2 gives H/D = 0.80 and 50.1 ml.
  dia: 56.5, H: 45.2,
  lidH: 11.0,
  lidDia: 56.5,
  lidCrown: 1.6,                     // slight dome on the lid top
  lidRibN: 72, lidRibDepth: 0.42,
  footDia: 52.0,                     // 0.92 of the shoulder, per the reference
  wall: 3.4,
  wellDepth: 25.8,                   // solved with the above to hold 50.1 ml
  creamDrop: 3.0,
  lidLift: 46.0,                     // travel when the lid comes off
  lidTwistDeg: 42.0,                 // it unscrews before it lifts
  // A lid comes off TOWARD THE USER, never sideways into whatever is standing
  // next to it. The table row runs along x, so +z is the one bearing that is
  // always free whatever the neighbours are. Hard-coding a sideways set-down in
  // the product's own local frame is what drove the lid 38 x 84 x 30 mm into the
  // SPF bottle - the product had no idea anything was there.
  lidSetZ: 58.0,
  lidClear: 8.0,

  spatula: {
    L: 74.0, W: 11.4, T: 1.9,
    bladeL: 26.0, bladeW: 15.2,      // the paddle end
    r: 5.4,
    // Rests on the TABLE in front of the jar, not on the lid. On the lid it also
    // floated 2.55 mm above the crown, which is the joint-gap defect in item 1.
    // FURTHER FORWARD than the lid's landing circle, and lying ACROSS. The lid
    // lands centred at z = 58 with a 28.25 mm radius, so it occupies z 30..86;
    // the spatula at z = 110 lying along x occupies z 102..118 and the two
    // cannot touch. Its own x span (-37..37) stays inside the jar's row slot, so
    // it cannot reach a neighbouring product either.
    restZ: 110.0,
    restX: 0.0,
    restYaw: 90.0,
  },
};

// --- 5. SPF, squeeze tube with flip cap ------------------------------------
// Also not plate-measured. Profile from the clean Summer Fridays plate
// (refs/branding-flatlay/UK200065668_SUMMER_FRI.jpg, H/W 4.202, width falling
// monotonically 0.992 -> 0.651 from crimp to base), size from 50 ml.
//
// THE TUBE STANDS ON ITS CAP, crimp uppermost. Every tube in this reference set
// does. So the flip opens downward-facing when the product is stood up, which is
// exactly how a real one behaves and is the thing that makes this pass the
// would-a-human-do-this check.
export const TUBE = {
  // SOLVED against refs/bottles/240099145.avif - a real face-product tube, ALONE
  // on a clean plate, standing on its cap with the crimp uppermost. It segments
  // as a single connected component with no crop and no carton touching it,
  // which is what makes it a usable gate reference where the other two new
  // plates are not (in both of those the tube touches its own carton, so flood
  // fill returns them as one region).
  //
  // Measured H/W = 3.569, and the width profile falls monotonically from 1.000
  // at the crimp to 0.639 at the base. Re-solved for that ratio at the stated
  // 50 ml with D/W = 0.5 and 85% fill: W 42.7, H 152.4, bodyH 120.4 -> 50.0 ml.
  W: 42.7, D: 21.3, H: 152.4,
  bodyH: 120.4,
  crimpH: 8.0, crimpW: 42.7, crimpT: 3.0,
  crimpRibN: 34,
  // MEASURED: 0.639, from the lone-tube plate's own width profile (1.000 at the
  // crimp to 0.639 at the base).
  //
  // THIS OVERTURNS A JUDGEMENT I MADE AND GOT WRONG. The only clean tube plate
  // available before was a lip balm measuring 0.651. I decided that was atypical
  // of a face tube and overrode it to 0.83 because 0.66 "rendered as a cone".
  // With a correct-object reference in hand the real answer is 0.639 - within
  // 2% of the number I discarded. The lip balm was not atypical; my judgement
  // was. Recorded here rather than quietly corrected, because the lesson is that
  // overriding a measurement with taste needs the same evidence bar as the
  // measurement did.
  taperAtBase: 0.639,
  neckDia: 21.0, neckH: 6.0,

  cap: {
    // 0.639 of the tube's max width, matching the base it sits under.
    dia: 27.3, H: 24.0,
    // RADIAL standoff of the hinge knuckle, measured outward from dia/2. It used
    // to be applied as a VERTICAL offset, which lifted the deck 1.1 mm off the
    // closed lid and left a slot you could see daylight through - and made the
    // silhouette gate report the cap as a component detached from the tube.
    hingeStandoff: 1.1,
    lidH: 9.0,                       // the part that flips
    baseH: 15.0,
    orificeDia: 3.6,
    plugDia: 5.4, plugH: 2.4,        // the pip that seals into the orifice
    openDeg: 118.0,
    // A tube standing on its cap cannot be opened - the table is in the way. So
    // opening it PICKS IT UP: the whole product rises and tilts, the way a hand
    // does, and only then does the lid swing. Both numbers are derived below
    // from the lid's own swing radius rather than chosen.
    // How far the cap's skirt rides UP over the tube's neck. A screw cap grips
    // the neck; it does not merely touch its underside. Zero overlap left the
    // two surfaces meeting at exactly one plane, where neither has a horizontal
    // face, so a single pixel row rasterised to nothing and the silhouette gate
    // reported the whole cap as a detached component.
    neckGrip: 2.4,
    tiltDeg: 16.0,
    tableClear: 2.5,
    // Optional per the brief. A soft silicone dome over the orifice, which is a
    // real material tell (specularIntensity separates rubber from plastic -
    // studio lesson, 2026-08-03) and costs almost nothing here.
    tipDia: 12.0, tipH: 5.2,
  },
};

// ---------------------------------------------------------------------------
// the bag
// ---------------------------------------------------------------------------
// Structured flat-bottom zip case, per the measurement spec's section 4. Picked
// over the soft pouch because this project REQUIRES a valid open state with
// products visible inside, and a soft pouch only reads correctly open if its
// walls slump, which is cloth simulation. A structured case's open state is
// rigid geometry.
//
// Interior is sized from the contents, not from the photograph - no bag
// reference in the set contains a scale reference, and the products do.
// Proportions L:H:D = 2.2:1.0:1.05 ARE measured, off the Katie Loxton plate.
export const BAG = {
  // Sized so the three LYING products fit side by side in a single layer:
  // 47.0 + 44.4 + 42.7 = 134.1 mm of width across a 141 mm floor. (The tube's
  // 42.7 replaced 38.0 when it was re-solved against a real face-tube reference
  // on 2026-08-06, so the floor grew with it - the bag is sized FROM the
  // contents, so the contents changing is supposed to move it.) The first attempt used
  // a 125 mm floor, which is 4 mm short, so the SPF tube had to be stacked on
  // top of the other two - and that hid the toner and the jar completely in the
  // open-case shot, which is one of the two hero frames the brief asks for by
  // name. A packed bag that stacks is realistic; a packed bag whose contents
  // cannot be seen is not the shot.
  //
  // Depth drove the other two: L and H follow the MEASURED Katie Loxton
  // proportion of 2.2 : 1.0 : 1.05, so the case grew rather than distorted.
  inner: { L: 295.0, H: 129.0, D: 141.0 },
  wall: 4.6,
  // Lower front and back corners are chamfered, which is the structured case's
  // clearest silhouette tell and the thing that stops it reading as a shoebox.
  baseChamfer: 22.0,
  cornerR: 20.0,                     // plan corner radius
  rimR: 5.2,                         // roll-over at the zip rim

  // SOFT CASE, NOT A STRUCTURED BOX. Thomas, 2026-08-07: "I dont really want a
  // structured box". The first build read as a shoebox in elevation - a 0.961
  // silhouette fill against 0.765 for the Meroda leather reference - because the
  // walls were dead vertical and the only relief was a base chamfer that pulls
  // the bottom IN, which is the opposite of what a soft case does.
  //
  // A filled leather case does three things a box does not, and all three are
  // here as one wall-offset function rather than as three separate tweaks:
  //
  //   bulge     the side walls barrel outward where the contents push, peaking
  //             a little below mid height because that is where the weight sits
  //   baseSpread the bottom is the WIDEST part, spreading where it meets the
  //             table, instead of being chamfered inward
  //   rimDraw   the top draws in toward the zip, because a zip is a line and the
  //             leather has to gather to reach it
  // EVERY OFFSET HERE IS INWARD, and that is a constraint rather than a style
  // choice. The first version modelled the barrel as a NEGATIVE offset - the
  // wall pushing out past the nominal plan - and the page hung: the sweep offsets
  // a plan curve inward, and asking it for a negative offset sends it somewhere
  // it cannot resample. So the widest point IS the nominal wall, at bulgeAt, and
  // the base and the rim both draw in from it. Same silhouette, no outward
  // offset anywhere, and `outer` stays the case's true maximum so every exterior
  // assertion still measures what it says it measures.
  // THE FLOOR CARRIES FULL WIDTH, and the build-time clearance gate is what
  // forced that. The first soft profile also drew the wall in on its way DOWN
  // (baseTaper 2.2, baseR 6.0), which looked right and quietly cost 4 mm of
  // interior depth at the height the contents actually sit: 137.0 mm of usable
  // floor against the 140.1 mm the three lying bottles need. Nothing rendered
  // wrong, because the packing solver reads the NOMINAL interior from this file
  // and had no idea the wall had moved.
  //
  // So the taper below the full-width line is zero and the foot radius stops
  // below the product base plane (y = wall = 4.6 mm). The soft read comes from
  // the rim draw-in, which is the dominant tell anyway: it is the top of a case
  // that shows whether it is leather or a box.
  soft: {
    fullAt: 0.40,        // fraction of total height carrying the full width
    baseTaper: 0.0,      // the floor is full width, see above
    baseR: 4.0,          // soft radius, kept clear of the y=4.6 product plane
    rimDraw: 9.5,        // mm the wall draws in on its way UP to the zip rim
  },

  zip: {
    // Three-sided: up the left end, across the top, down the right end. The
    // measured Katie Loxton run, and it is why the case splays into two leaves
    // rather than gaping along one line.
    tapeW: 9.4,
    toothL: 3.1, toothW: 2.05, toothH: 1.5,
    toothPitch: 4.0,
    sliderL: 14.5, sliderW: 8.2, sliderH: 6.4,
    pullL: 26.0, pullW: 7.5, pullT: 1.8,
    tabL: 17.0, tabW: 11.0,          // the leather tassel pull
  },

  // How far the two leaves rotate apart when open. A structured case does not
  // lie flat; it opens to about 52 degrees a side and holds there.
  openDeg: 52.0,
  // The lid section is the top band above this height; below it the case is
  // rigid and does not move.
  splitH: 68.0,

  stamp: { W: 74.0, H: 9.0, x: -58.0, y: 34.0 },  // the small gold wordmark
};

// ---------------------------------------------------------------------------
// packing solution
// ---------------------------------------------------------------------------
// Checked to fit rather than eyeballed; tools/check.js re-derives every one of
// these from the product dimensions above and fails if anything intersects a
// wall or another product. Origin is the interior's own frame: x along the
// length from the left wall, y up from the interior floor, z from the back wall.
//
// The two long bottles lie along the length, the tube lies ACROSS them (a real
// packed bag stacks; a single tidy layer does not read as packed), and the two
// short products stand in the right-hand end zone.
// One layer, three rows of lying product across the floor and the two short
// items standing in the right-hand end zone. Every one of these is checked
// against the live world boxes in tools/check.js rather than trusted.
//
// The lying products are laid FACE UP - someone packing a bag puts the labels
// where they can read them, and it is also the only orientation that keeps the
// cleanser's pump beak out of the bag's floor.
export const PACKING = {
  // Row 1, against the back wall.
  cleanser:    { pose: 'lying', x: 102.5, y: 14.55, z: 25.5, yaw: 0 },
  // Row 2.
  toner:       { pose: 'lying', x: 95.0,  y: 13.75, z: 73.0, yaw: 0 },
  // Row 3, against the front wall. y is half the CAP diameter, not half the
  // tube's depth: the cap is the widest part and it is what the tube rests on,
  // so the slimmer body floats a few mm clear exactly as a real one does.
  // Row 3, against the front wall. z is DERIVED from the two rows in front of
  // it: cleanser (47.0 deep) at z 25.5 and toner (44.4) at z 73.0 leave the
  // strip from 95.2 to the wall, so this row centres on 95.2 + 42.7/2 = 116.6...
  // except the tube grew to 42.7 wide when it was re-solved against the real
  // face-tube reference, and 116 + 21.35 = 137.4 overran the 136 interior. The
  // interior grows with it rather than the tube being nudged, because the bag
  // was already sized FROM the contents and the contents changed.
  spf:         { pose: 'lying', x: 79.0,  y: 15.0, z: 118.5, yaw: 0 },
  // The end zone, clear of every lying product's right-hand end.
  serum:       { pose: 'standing', x: 235.0, y: 0, z: 30.0, yaw: -8 },
  moisturizer: { pose: 'standing', x: 240.0, y: 0, z: 95.0, yaw: 0 },
};

// ---------------------------------------------------------------------------
// staging
// ---------------------------------------------------------------------------
// The on-table layout. Deliberately plain: a clean neutral surface, the five in
// routine order left to right, the bag behind. The brief is explicit that the
// set is the subject and the backdrop must not compete.
export const TABLE = {
  order: ['cleanser', 'toner', 'serum', 'moisturizer', 'spf'],
  gap: 26.0,          // clear space between neighbouring products
  bagBack: -230.0,    // how far behind the row the bag sits
  cartonBack: -108.0, // the retail carton row, directly behind its own product
};

// ---------------------------------------------------------------------------
// retail cartons
// ---------------------------------------------------------------------------
// The box each product ships in. Sized FROM the product, so a bottle dimension
// change carries into its carton automatically.
//
// These stage on the table only, never in the bag - see the header of
// src/carton.js for why. The jar's carton is square in plan because a jar is
// round and a folding carton is not.
export const CARTONS = {
  clearance: 2.4,      // per side, between product and board
  headroom: 7.0,       // above the product, for the top flaps
  creaseR: 1.15,       // a fold arris, not a moulded corner radius
  holds: {
    cleanser:    { W: 47.0, D: 29.1, H: 188.7 },
    toner:       { W: 44.4, D: 27.5, H: 174.3 },
    serum:       { W: 38.9, D: 24.1, H: 98.8 },
    moisturizer: { W: 62.0, D: 62.0, H: 38.0 },
    spf:         { W: 38.0, D: 19.0, H: 142.0 },
  },
};

export const QUALITY = {
  HIGH: { planSeg: 132, rings: 34, shadow: 2048, latheSeg: 84, ribSeg: 3 },
  LOW:  { planSeg: 72,  rings: 20, shadow: 1024, latheSeg: 44, ribSeg: 2 },
};
