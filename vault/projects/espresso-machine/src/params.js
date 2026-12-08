// Single source of truth for every dimension on this machine.
//
// SCALE CONTRACT: the scene works in centimetres (1 world unit = 1 cm). Every
// number in this file is stated in MILLIMETRES because that is how hardware is
// specified, and mm() converts on the way out. Never mix the two.
//
// Provenance: these are the numbers in `.img2threejs/object-sculpt-spec.json`,
// which were read off the admitted references at a measured 2.91 px/mm scale on
// the near-side elevation, not chosen by eye. If one of them changes here it
// changes there too, or the spec stops being the reconstruction record.
//
// Size sanity against real hardware, because wrong proportions break
// believability before lighting or materials matter (studio lesson, 2026-07-25):
//
//   Sage/Breville Barista Express   310 x 400 x 330 mm  (W x H incl. hopper x D)
//   Gaggia Classic Pro              230 x 380 x 240 mm
//   this machine                    310 x 400 x 330 mm
//
// Same family, not a reproduction. No wordmark, no logo, no printed legend
// anywhere - the branding rules in CLAUDE.md apply and the fascia centre, the
// drip tray front and the portafilter handle all stay blank.

export const mm = (v) => v * 0.1;

// ---------------------------------------------------------------------------
// the machine
// ---------------------------------------------------------------------------
// Frame: +x right, +y up, +z toward the front. y = 0 is the floor, and the feet
// are what touch it.
export const M = {
  W: 310, D: 330, H: 400,          // envelope including the hopper

  // --- side profile ---------------------------------------------------------
  // THE IDENTITY OF THIS OBJECT IS ITS SIDE PROFILE, and it is a stepped C, not
  // a box: a full-depth rear mass, a top deck that cantilevers forward as a
  // brow, and a deep recess scooped out of the front that the cup stands in.
  // Authored as one closed polyline swept along a chamfered plan, so the C is a
  // real outline. Building this as a box with a shallow notch is the single
  // biggest reconstruction risk on the object and it is what the blockout gate
  // exists to catch.
  //
  // [z, y] in mm, running clockwise seen from +x. Front is +z.
  profile: [
    [-165, 14],    // back, above the foot
    [-165, 300],   // back top, tank shoulder
    [-150, 326],   // deck back lip
    [  48, 330],   // deck front top
    [  76, 322],   // deck front roll
    [  98, 264],   // fascia lower front  (fascia leans BACK: bottom is more forward)
    [ 112, 246],   // brow front top
    [ 112, 210],   // brow front bottom
    [  88, 196],   // brow soffit lip, rolling under
    [  30, 190],   // soffit back
    [  26,  62],   // recess back wall - the front face of the body, set back
    [  40,  46],   // recess wall foot, BELOW the grille so the tray sits proud
    [ 152,  44],   // base top front
    [ 156,  14],   // base front, above the foot
  ],
  profileRound: 5.0,               // corner rounding applied to the profile

  // --- plan -----------------------------------------------------------------
  // Chamfered, not rounded. The 45 degree cut at the front corners is what makes
  // the fascia read as a faceted panel rather than a curved one, and it carries
  // up through the fascia as its chamfer returns.
  planChamfer: 34.0,
  planCornerR: 4.0,                // small break on the chamfer corners
  planRearR: 12.0,

  // --- base and feet --------------------------------------------------------
  plinthH: 60.0,
  footR: 11.0, footH: 5.0, footInset: 26.0,

  // --- top deck -------------------------------------------------------------
  deckY: 330.0, deckW: 292.0, deckD: 196.0, deckZ: -52.0,
  ribCount: 22, ribH: 2.6, ribW: 5.2,

  // --- fascia ---------------------------------------------------------------
  // DOUBLY CURVED. It tilts back about x AND bows forward at the centre across
  // its width, rolling off at both chamfer returns. A flat tilted plate with a
  // rim treatment is the known failure mode for this class of surface and it is
  // what the previous project closed disputed on, so the bow is a real measured
  // displacement here rather than a normal-map trick.
  fasciaTilt: 18 * Math.PI / 180,
  fasciaBow: 9.0,                  // centre stands this far forward of the chord
  fasciaRoll: 3.5,                 // extra roll-off at each chamfer return
  fasciaTopY: 322.0, fasciaBotY: 262.0,
  fasciaTopZ: 76.0, fasciaBotZ: 98.0,
  fasciaHalfW: 150.0,
  fasciaScallop: 11.0,             // lower edge dips this much at the centre
  fasciaScallopLift: 5.0,          // and lifts this much over each chamfer
  fasciaT: 7.0,

  // --- fascia furniture -----------------------------------------------------
  // NOTHING HERE CARRIES A TYPED-IN HEIGHT. Only the x offset is stated; the
  // y and z of every cap, lens and bezel comes from fasciaAt(x, v), the panel's
  // own surface. The first pass of the previous project typed heights into its
  // params file and the whole face landed 17 mm below the surface it was meant
  // to sit in, which rendered as a hole through the middle of the product.
  capX: [-120, -84, -48, 48, 84, 120],
  capR: 13.5, capH: 13.0, capKnurl: 44, capKnurlD: 0.32,
  dialIndex: 1,                    // capX[1] is the grind-amount dial, not a button
  gaugeR: 25.0, gaugeBezelT: 6.0, gaugeGlassInset: 2.2,
  lensX: [-72, -46, 42, 68], lensR: 2.6,
  lensDropV: 0.74,                 // how far down the panel the lens row sits (0 top, 1 bottom)
  capRowV: 0.40,
  selectorX: 128.0, selectorR: 20.0, selectorH: 16.0,

  // --- brow, cradle, group head --------------------------------------------
  browSoffitY: 196.0,
  cradleX: -54.0, cradleW: 76.0, cradleD: 62.0, cradleH: 62.0,
  // The group hangs from the SOFFIT, so its z has to sit between the soffit's
  // back (30) and its front lip (88). Putting it at the body's front face would
  // bury it in the recess wall.
  groupX: 38.0, groupZ: 58.0,
  groupR: 39.0, groupCollarR: 43.0, groupH: 54.0,
  // Underside of the collar: where the portafilter rim meets it. Derived, not
  // chosen - it has to leave the spout outlets clear above a cup standing on the
  // grille, and that chain is asserted at build time in portafilter.js.
  groupFaceY: 178.0,
  showerR: 27.0, showerHoles: 96, showerInset: 9.0,
  rampRise: 3.2,                   // the portafilter is drawn UP this far as it locks
  lockDeg: 33 * Math.PI / 180,     // ...over this much rotation

  // --- grinder tower and hopper --------------------------------------------
  towerX: -62.0, towerZ: -26.0,
  towerR: 48.0, towerH: 20.0,
  hopperR0: 34.0, hopperR1: 56.0, hopperH: 46.0,
  hopperWall: 2.4,
  lidR: 54.0, lidH: 11.0,
  beanCount: 260, beanR: 4.6,
  grindDialR: 15.0, grindDialT: 12.0, grindSteps: 16,

  // --- steam wand -----------------------------------------------------------
  wandX: 112.0, wandY: 214.0, wandZ: 46.0,
  knuckleR: 17.0,
  wandArm: [[0, -6, 0], [4, -46, 8], [2, -96, 16], [-2, -142, 14]],  // knuckle-local
  wandTubeR: 5.4, wandTipR: 3.6, wandTipL: 16.0,
  gripR: 15.0, gripT: 5.0, gripAt: 0.30,   // loop grip, fraction along the arm

  // --- water tank -----------------------------------------------------------
  tankX: 84.0, tankY: 190.0, tankZ: -84.0,
  tankW: 96.0, tankH: 200.0, tankD: 140.0, tankWall: 3.4,

  // --- drip tray ------------------------------------------------------------
  trayW: 268.0, trayD: 168.0, trayH: 30.0, trayZ: 74.0, trayY: 30.0,
  traySlots: 26, traySlotW: 6.4, traySlotL: 104.0,
  grilleT: 5.0,

  // --- cup and pour ---------------------------------------------------------
  // A real machine of this class states about 80 mm of cup clearance under the
  // group with the tray in. An 88 mm glass does not fit under it, which is the
  // kind of thing that passes every technical check and fails the "would a human
  // actually do this" pass. This is a 58 mm espresso glass and it clears.
  cupR0: 24.0, cupR1: 29.0, cupH: 52.0, cupWall: 2.2,
  cupX: 38.0, cupZ: 58.0,
  spoutX: 11.0, spoutSplay: 7 * Math.PI / 180,
  spoutR: 4.2, spoutDrop: 30.0,
  brewSeconds: 6.5,                // a real double takes ~25 s; compressed for a demo
  shotVolume: 0.66,                // fraction of the cup a double fills

  // --- portafilter ----------------------------------------------------------
  pfBowlR: 34.0, pfBowlH: 34.0, pfRimR: 39.0, pfRimT: 5.0,
  pfLugW: 26.0, pfLugH: 6.0, pfLugR: 45.0,
  pfBasketR: 29.5, pfBasketH: 26.0,
  pfHandleL: 128.0, pfHandleR0: 15.5, pfHandleR1: 12.0,
  pfFerruleL: 22.0, pfFerruleR: 17.0,
  pfHandleDrop: 6 * Math.PI / 180,   // the handle droops slightly from horizontal
  pfSeatDrop: 14.0,                  // how far below the group face it starts
  pfRestX: -54.0, pfRestY: 152.0, pfRestZ: 52.0,   // parked in the grinder cradle
};

// ---------------------------------------------------------------------------
// brand tokens
// ---------------------------------------------------------------------------
// The exterior is deliberately unbranded. The studio's cube mark is a modelled
// relief on the UNDERSIDE pan, which is the one region no reference constrains
// and the only place a diegetic mark can sit without touching the product.
export const COL = {
  primary: 0xc8ccbf,

  // Sampled off the admitted references via extract_pbr_evidence.py, with baked
  // highlights discounted. Brushed panels swing 150-205 in value with a strong
  // grazing gradient; the base albedo carries the middle of that, not the top.
  steelBrushed: 0x8a8d91,
  steelPolished: 0xb2b5b9,
  chrome: 0xe9ebee,
  blackGloss: 0x111214,
  greyMatte: 0x3a3b3e,
  smoke: 0x1b1c1f,
  dial: 0xe8e6e0,
  dialRed: 0xc0392b,
  bean: 0x2a1508,
  espresso: 0x2a1206,
  crema: 0xa8642b,
  glass: 0xedf1f4,
  cavity: 0x08090a,
  backdrop: 0x2b2c30,
};

export const QUALITY = {
  low:  { seg: 24, plan: 120, rings: 16, shadow: 1024, beans: 90,  steam: 40,  post: false },
  med:  { seg: 36, plan: 184, rings: 24, shadow: 1536, beans: 170, steam: 80,  post: true },
  high: { seg: 56, plan: 268, rings: 34, shadow: 2048, beans: 260, steam: 190, post: true },
};
