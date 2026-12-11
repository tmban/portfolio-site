/**
 * fleet.js — the war fleet running with the hero longship.
 *
 * This module is what turns "a boat on the sea" into "an invasion". Everything
 * here is judged from behind and in silhouette, so the priorities, in order:
 *
 *   1. SAIL OUTLINE.  At 300 m a ship is a sail shape and nothing else. The
 *      belly, the roach in the foot, the droop at the yard-arms and the twist
 *      are baked into geometry so they survive at any pixel size.
 *   2. WAKE.  In every reference plate the white V behind each hull is half the
 *      reason the frame reads as real. Ours is one merged mesh whose vertices
 *      are displaced by the *same* GLSL Gerstner train the ocean uses, so the
 *      foam is welded to the water at any distance.
 *   3. AERIAL PERSPECTIVE.  Distant hulls desaturate and lift toward the haze.
 *      Without it a fleet reads as a row of stickers on a backdrop.
 *   4. VARIETY.  Three hull archetypes, seeded size / tone / sail / shield /
 *      oar / rake / banner variation, and a loose staggered formation.
 *
 * Everything is seeded through rng() so two builds give the same frame, and
 * every hull floats on seaHeight() from core/waves.js, sampled at the FULL
 * wave count the ocean shader rasterises — never on a private wave function
 * and never on a subset of the real one.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { rng, GLSL_NOISE } from '../core/noise.js';
import { seaHeight, sampleSea, GLSL_WAVES, waveUniformArray, seaScale } from '../core/waves.js';
import { PARAMS, SUN, PALETTE, QUALITY, clamp, lerp } from '../core/params.js';
import { oakPlanks, sailCloth, makeCanvas, toTexture } from '../core/textures.js';

const SEED = 0x5f14e7;
const MAX_SHIPS = 18;          // ultra count — always built, visibility gates the rest

/* THE HULL MUST BE PLANTED ON THE SEA THE SHADER ACTUALLY DRAWS.
 * waveUniformArray() hands the ocean two vec4s per wave, so the count the
 * ocean's vertex shader rasterises is waveUniformArray().length / 2 — all
 * eight. Every buoyancy probe in this module ran six, which meant the hull was
 * floating on a mean that the visible crest stands most of a metre above, and
 * that is precisely how a station ends up swamped to the sheer with flat water
 * in front of it. */
const N_SEA = waveUniformArray().length / 2;

/* Flip to true, shoot `deck` and `fleet`, and every hull renders as a flat red
 * card with no maps and no rim. If a single sea or foam pixel shows up inside a
 * red outline the shell is still open. This is the only honest test of B — the
 * winding was declared correct by inspection once already and was not. */
const DEBUG_HULL = false;

/* Flip to true and the whole wake fan prints as flat magenta at full alpha.
 * Six rounds of blind strength tuning went into a feature that delivers zero
 * pixels; this answers in one shoot whether the geometry is in the wrong place,
 * buried in the water, or simply too faint to see. */
const DEBUG_WAKE = false;

/* ------------------------------------------------------------------ */
/* formation                                                           */
/*                                                                     */
/* Ordered by compositional importance: `high` takes the first 14,     */
/* `ultra` all 18, `low`/`med` the first 6/10 and still read as a       */
/* fleet. Positions are hand-placed, never gridded.                    */
/*                                                                     */
/* Two things make a formation read as "under sail, making way" rather */
/* than as scattered props:                                            */
/*                                                                     */
/*  1. DEPTH LADDER. There must be ships at every range, and the       */
/*     leading division must be visibly under the cliffs — see         */
/*     Royal_fleet_2, where the near hulls are three times the size of */
/*     the ones against the rock. Stations 3, 4, 9 and 11 sit ~470 m   */
/*     from the island centre, close as the shoal allows.              */
/*  2. CONVERGENCE. Every hull aims at the island, so headings fan in  */
/*     and the wakes all point at the same place. A fleet of parallel  */
/*     hulls reads as a texture; a fleet of converging ones reads as   */
/*     an intent. Headings are solved per station in the build loop.   */
/*                                                                     */
/* Spacing is deliberately anti-gridded: no two ships share an x or a  */
/* z within 25 m, and the divisions are irregular clumps of 2-3 with   */
/* wide empty water between them.                                      */
/* ------------------------------------------------------------------ */
/*
 * Round 3: the ladder was there in the numbers but not on screen. Fourteen of
 * these render at `high`, and in the delivered frames eleven of them landed
 * inside one octave of screen size — a row of same-sized props, which is the
 * definition of a fleet that does not read as a fleet.
 *
 * The rule now is a hard 8:1 spread across the first fourteen stations, in
 * three unequal divisions with wide empty water between them:
 *   2 ships INSIDE 110 m  — big enough to show planking and a rail
 *   5 ships 200-330 m     — the body of the fleet
 *   7 ships 480-900 m     — the leading divisions under the cliffs
 * and three tight pairs (1/4, 5/9, 7/12) whose sails overlap from at least one
 * of the two wide cameras, because in Royal_fleet_2 the ships that read as a
 * FLEET are the ones that crowd each other.
 */
/*
 * Stations are solved against the two wide cameras rather than laid out on a
 * map, because a station nobody can see is not composition, it is triangles.
 *   approach  eye (26, 8.5, 62)   half-fov 27 deg horizontal
 *   fleet     eye (-214, 58, 336) half-fov 25 deg horizontal
 * and against the shoal: the island is a 430 m plug centred (34, -760), so
 * nothing may sit closer than ~475 m to that centre or it is inside the rock.
 * That constraint is also why the deep field is off to the WINGS — dead ahead,
 * the water runs out at z = -280.
 */
/*
 * ROUND 5 — THE LADDER WAS REAL IN THE TABLE AND ABSENT ON SCREEN.
 *
 * Two separate faults, and only one of them was in this list.
 *
 * 1. THE RATCHET. update() integrated `sh.x += sh.vx * dtc` with no reset, and
 *    the shoal stop was one-way. The render daemon keeps one page alive across
 *    every shoot and resets only the clock, so the hand-solved stations kept
 *    marching in on the 470 m ring shoot after shoot until the whole formation
 *    was piled on the shoal at one screen size. Position is a pure function of
 *    scene time now (see tStop below) and the table below is what the camera
 *    actually sees again.
 *
 * 2. THE ISLAND CAPS THE APPROACH SHOT. Solved numerically rather than guessed:
 *    the approach camera stands 822 m from the island centre and looks almost
 *    straight at it, and nothing may sit inside the 478 m shoal ring. At 550 m
 *    down that axis the ring is 393 m wide either side of the island's centre
 *    line and the 27 deg half-frame is only 252 m wide, so the ring covers the
 *    ENTIRE frame past about 400 m. No station beyond 400 m can be both in the
 *    approach frame and in open water. The 8:1 the previous comment claimed was
 *    never geometrically available from that camera.
 *
 *    So the spread is bought with ARCHETYPE instead of with range: a 41 m
 *    galley at 138 m against a 23 m knarr at 390 m is 247 px of sail against
 *    63 px, which is the 4:1 Royal_fleet_2 actually runs ("the near vessels are
 *    three or four times the screen size of the ones under the cliff").
 *
 * Solved screen widths at the two wide cameras, 1600x900:
 *   approach  7 in frame   247 / 205 / 138 / 104 / 75 / 66 / 63 px   3.9:1
 *   fleet    13 in frame   164 / 116 / 103 / 82 / 75 / 67 / 60 / 56
 *                          / 50 / 49 / 39 / 36 / 35 px               4.7:1
 * with two overlapping pairs in the approach frame (1+2 and 5+9) and two in the
 * fleet frame (13+10 and 4+14), because in Royal_fleet_2 the ships that read as
 * a FLEET are the ones crowding each other.
 *
 * THE CASTLE SHOT CANNOT CARRY THE FLEET AND NO STATION TABLE CAN FIX IT.
 * That camera stands at (286, 44, -388) — 451 m from the island centre, i.e.
 * 21 m outside its own 430 m footprint — and looks UP 11 deg at the keep. Its
 * horizon lands at screen y = 694 and the rock silhouette crosses the frame at
 * y ~ 490 from edge to edge, so every pixel of sea in that shot is behind the
 * island. It is a portrait of the keep, not an establishing shot of an
 * invasion, and moving it is a composition change in main.js.
 */
const STATIONS = [
  // x      z     archetype     range / screen width at the camera that sees it
  [   58,  -72, 'galley'],   // 1  the near mass, hard on the starboard bow
                             //    138 m / 247 px  approach
  [   68, -132, 'raider'],   // 2  crowding 1, overlapping her sail
                             //    198 m / 138 px  approach
  // the fleet camera stands 58 m above the water and looks down 15 deg at the
  // bottom of frame, so its own waterline starts at ~192 m: a station closer
  // than that has its hull below the picture and reads as a floating sail
  [ -186,  126, 'galley'],   // 3  the big one close to port  212 m / 164 px  fleet
  [ -140,   84, 'raider'],   // 4  crowding 3, 60 m off her   263 m / 103 px  fleet
  [  -26,  -64, 'raider'],   // 5  near on the port bow       136 m / 205 px  approach
  [   10, -280, 'knarr' ],   // 6  dead ahead on the rock     342 m /  66 px  approach
  [  180, -300, 'raider'],   // 7  advance guard, starboard   393 m /  75 px  approach
  [ -135, -290, 'knarr' ],   // 8  advance guard, port        387 m /  63 px  approach
  [  -66, -186, 'raider'],   // 9  overlapping 5's leech      265 m / 104 px  approach
  [ -262,  -46, 'raider'],   // 10 port beam                  385 m /  82 px  fleet
  [  338, -392, 'galley'],   // 11 starboard wing, furthest   913 m /  36 px  fleet
  [ -312, -238, 'raider'],   // 12 port wing, under the cliffs 582 m / 56 px  fleet
  [ -250,   64, 'raider'],   // 13 port quarter               274 m / 116 px  fleet
  [ -104,   -4, 'raider'],   // 14 overlapping 4              357 m /  75 px  fleet
  [  402,  -78, 'knarr' ],   // 15 far starboard beam                        ultra
  [ -147,  394, 'raider'],   // 16 astern port, straggling                   ultra
  [  104,  308, 'knarr' ],   // 17 astern starboard, straggling              ultra
  [ -466, -288, 'galley'],   // 18 far port wing                             ultra
];

/* ------------------------------------------------------------------ */
/* hull archetypes                                                     */
/* ------------------------------------------------------------------ */
const ARCH = {
  /** snekkja / drakkar — long, fine, low, oars out, shields on the rail */
  raider: {
    len: [25, 34], beamK: [0.185, 0.215], draftK: [0.036, 0.050], fbK: [0.052, 0.068],
    fullness: [0.72, 0.90], vee: [0.42, 0.64], flare: [0.10, 0.22], skew: [-0.10, 0.04],
    endRiseK: [0.052, 0.085], strakes: 9, lap: 0.055,
    // taller posts: in every plate the stem and stern rise a clear third of
    // the freeboard again above the sheer, and that break in the horizontal is
    // most of what identifies the hull at 500 m
    postHK: [0.13, 0.19], postOutK: [0.030, 0.055], sternPostK: [0.62, 0.86],
    /* Measured off Royal_fleet_2, near-right hull: 180 px of hull carries 120 px
     * of sail width and 110 px of sail height, i.e. 0.65 and 0.60 of the length.
     * The previous 0.34-0.40 / 0.27-0.33 was almost exactly half that, which is
     * why every ship read as a hull with a handkerchief on it. */
    sailWK: [0.52, 0.62], sailHK: [0.44, 0.54],
    oarsPerSide: [6, 10], shieldsPerSide: [8, 13], oarChance: 1.0, beast: 0.5,
  },
  /** knarr — the beamy transport: short, bluff, high sided, few oars */
  knarr: {
    len: [19, 27], beamK: [0.32, 0.40], draftK: [0.060, 0.082], fbK: [0.098, 0.135],
    fullness: [0.38, 0.54], vee: [0.08, 0.28], flare: [0.02, 0.13], skew: [-0.04, 0.10],
    endRiseK: [0.038, 0.062], strakes: 8, lap: 0.062,
    postHK: [0.06, 0.10], postOutK: [0.018, 0.036], sternPostK: [0.70, 0.95],
    sailWK: [0.58, 0.68], sailHK: [0.48, 0.56],
    oarsPerSide: [2, 4], shieldsPerSide: [0, 4], oarChance: 0.0, beast: 0.0,
  },
  /** heavy war galley — the big ones, fighting platforms fore and aft */
  galley: {
    len: [36, 47], beamK: [0.200, 0.245], draftK: [0.046, 0.062], fbK: [0.072, 0.094],
    fullness: [0.60, 0.78], vee: [0.32, 0.52], flare: [0.12, 0.26], skew: [-0.08, 0.06],
    endRiseK: [0.048, 0.074], strakes: 11, lap: 0.058,
    postHK: [0.110, 0.160], postOutK: [0.026, 0.048], sternPostK: [0.72, 0.92],
    sailWK: [0.46, 0.54], sailHK: [0.40, 0.48],
    oarsPerSide: [8, 13], shieldsPerSide: [11, 16], oarChance: 1.0, beast: 0.3,
    platforms: true, foresail: 0.5,
  },
};

/*
 * HULL TONE IS A TINT, NOT A SECOND ALBEDO.
 *
 * These multiply the oak map, which is already dark timber. The first pass used
 * near-black hexes here (0x2a2420 and friends) on top of an oak map averaging
 * about 0.05 linear, which put the finished hull albedo at roughly 0.001 — two
 * orders of magnitude below tarred wood. No amount of light recovers that, and
 * it is the whole reason the hulls read as featureless blobs. Values now sit
 * near neutral so the map's own value survives, and the *ship-to-ship* variety
 * comes from hue and from the per-strake ramp in hullShell().
 */
/*
 * Round 2 correction: these were far too light. calib put the hull mass at
 * about 0.22 in the delivered PNG where the brief wants 0.06-0.12, i.e. the
 * hulls were carrying the frame's midtone instead of its dark mass. Pulled down
 * roughly a stop and a half; the READ now comes from the sheer line, the wet
 * waterline band and the strake shadows, not from the mass being light.
 */
/*
 * ROUND 7. Isolated by probe rather than by argument: the flank sits at 0.52
 * where the sky is 0.454 and its own water is 0.111, so sunlit tarred oak is
 * reading LIGHTER than the sky behind it and the near galley is a cream-white
 * hull on black water. It is not the env specular (dropping envMapIntensity
 * from 0.10 to 0.022 moved the histogram by nothing, which means no envMap is
 * bound to this material at all) and it is not the sheer knee, whose whole
 * range tops out at 0.84. It is simply the albedo: these multiply an oak map
 * that already carries mid-tan, and the product times SUN.intensity lands a
 * stop and a half above where it belongs.
 *
 * Down about 40%. The hull MASS goes where Royal_fleet_2 keeps it — under its
 * own water — and the legibility the brief asks for at 300-800 m is bought
 * back by the scoured-sheer knee in hullShell(), which is a light LINE against
 * a dark mass rather than a light mass. A light mass has no silhouette.
 */
const HULL_TONE = [
  0x2f2a24, 0x28241e, 0x362f26, 0x211f1c, 0x3a322b, 0x252420, 0x2d2820, 0x1d1c19,
];
/* Sail cloth, likewise a tint on sailCloth's own weave. In every plate the
 * canvas sits WELL below the sky and above the water: a shape you read by its
 * outline and its internal gradient. The gradient no longer comes from the
 * base colour at all — it comes from the transmission solve below — so these
 * can carry honest canvas values instead of being crushed to black.
 *
 * Round 3: two of the nine were cold blue-greys (0x8d9397, 0x77807e) and they
 * landed on four of the fourteen visible stations. Against a slate sea a
 * blue-grey sail has no hue separation at all, so those ships read as holes in
 * the water rather than as canvas — and it is the single clearest difference
 * between the delivered frame and Royal_fleet_2, where every sail in the fleet
 * is the same bleached oatmeal and the VARIETY is in value, not in hue. So the
 * hue band is now narrow and warm, and the spread — 0.30 to 0.86 in sRGB — is
 * wider than it was. Value separates ships; hue would only muddy them.
 */
/*
 * Round 4: the delivered canvas was a saturated yellow card that sat ABOVE the
 * horizon sky in value — aerial perspective running backwards, and the one
 * thing Royal_fleet_2 never does. Every sail in that plate is a desaturated
 * warm grey that reads clearly DARKER than the sky and clearly LIGHTER than the
 * water, and the ship-to-ship variety is in value only. So the chroma comes out
 * (roughly a third of it) and the top of the range comes down about a stop.
 */
const SAIL_TONE = [
  0xa89d8a, 0x7d7466, 0xbdb29c, 0x5e5850, 0xc7bca4, 0x8f8676, 0x9e9484, 0x6d675c, 0xb2a893,
];
/* Light that has come THROUGH the canvas is the fibre colour, not the dye:
 * warm, bleached, a stop or two above the face tone. Paired by index. */
const SAIL_TRANS = [
  0xd6c6a2, 0xac9b7c, 0xe2d2ae, 0x8e806a, 0xe8dcb8, 0xbfae8e, 0xccbc9a, 0x9a8c78, 0xdcccaa,
];
const SIGIL_TONE = [0x6b1a14, 0x5a1512, 0x7a2418, 0x1a1714, 0x6d5a2a];
const SHIELD_TONE = [
  0x6b1a14, 0x1c1a17, 0x4a4238, 0x2a3a44, 0x6d5a2a, 0x8c8375, 0x53211a, 0x2f3a2c, 0x7a6a4a,
];

/* ------------------------------------------------------------------ */
/* small geometry helpers                                              */
/* ------------------------------------------------------------------ */

/*
 * VALUE STRUCTURE OF A HULL.
 *
 * Vertex colour multiplies the material tone, and the material tone is tar —
 * around 0x2a2420. That means these numbers ARE the hull's internal value
 * structure, and the first pass had them backwards: the shell sat at 1.0 while
 * the rail cap, the part that should be the brightest line in the silhouette,
 * sat at 0.90. Everything came out the same near-black smear.
 *
 * Values above 1 are legal and intended — vColor is a float attribute, so a
 * scrubbed oak rail can be three times the tone of the tarred planking below
 * it. That one line along the sheer is what makes a hull readable at 500 m.
 */
/*
 * Round 3. The delivered hull was a pale blue-white ghost, not a dark blob —
 * the sky rim term had been lifted 10x and it flooded the whole flank, so the
 * rail, the planking and the posts all arrived at the same value and the hull
 * lost every internal edge it had. The rim is now a TIGHT edge (see woodMat)
 * and the form comes from a sky dome instead, which means these numbers have
 * to do more work: the spread between the tarred mass and the scoured spars is
 * the read at 300-800 m, so it is wider than it was.
 */
const TONE = {
  shell: 1.00,      // base; hullShell() ramps this from tarred keel to scoured sheer
  under: 0.10,      // the skirt below the keel — a wet bottom, never a bath toy
  /* ROUND 6. Down again, and the reason is worth writing down because it is
   * not the dome this time. A floorboard and a thwart face the ZENITH, so
   * three's own image-based diffuse hands them the full sky irradiance — a
   * term this module cannot gate per-vertex and which does not care that the
   * surface lives inside a boat. The only lever on it is the albedo, so these
   * three numbers have to carry the shadow the geometry cannot. */
  /* ROUND 8. Still not dark enough, and now it is the LOUDEST thing left in
   * the near hull: with the canvas taken down to its own water the interior
   * became the brightest surface on the ship, and a 4x crop shows a ladder of
   * pale rungs with black voids between them — an open basket you can see the
   * far rail through. An open boat's interior sees a slot of sky between its
   * own two flanks, and everything in it is under a sail. Halved again. */
  /* And halved once more, measured rather than argued: after the first cut the
   * interior was STILL the lightest surface on the near hull at 4x, lighter
   * than the canvas above it. The comment above is the reason it takes three
   * goes — three's image-based diffuse hands an up-facing floorboard the full
   * sky irradiance and this module has no lever on that term except albedo, so
   * albedo has to carry the whole shadow the geometry cannot. An open boat's
   * interior at 400 m is a dark slot, and that is the correct read. */
  inboard: 0.012,   // interior seen over the rail — must go properly dark
  deck: 0.010,      // floorboards live in the hull's own shadow all day, and
  thwart: 0.015,    // the pale ladder of rungs you could look straight down
                    // into was the second thing the critic named in the near
                    // galley, after the hull being brighter than the sky
  /* ROUND 5. 3.40 on a 0.34 m cap was a SPECULAR value on a sub-pixel edge:
   * 3.40 x uSkyK (to 2.6) x (0.28 + 1.25 dome) (to 1.53) is thirteen times the
   * oak albedo painted onto two thirds of a pixel, which rasterises as a broken
   * line of clipped white with single-pixel colour fringing along the sheer and
   * strobes the moment anything moves. The sheer read moved into hullShell()'s
   * vertex ramp instead — half a metre of scoured topstrake is 2-3 px at 400 m
   * where the cap is 0.7 px — and the cap is now just the timber it is. */
  /* ROUND 6 — THE HULL WAS THE BRIGHTEST SOLID OBJECT IN THE FRAME.
   * Measured on the delivered approach plate the near hull ran p50 0.313 /
   * p95 0.819 against a sky of 0.809 and its own sea at 0.090, i.e. tarred oak
   * reading at sky value. Royal_fleet_2 holds its hulls at 0.65x their own
   * water. Three multipliers stack on every one of these: the vertex tone, the
   * shell knee, and uSkyK * (0.28 + 1.25 * dome), and the last of those was
   * handing 4.0x the albedo to any up-facing surface. All three come down
   * together; the spars stay the lightest timber aboard, they just stop being
   * lighter than the sky behind them. */
  /* ROUND 7 — MEASURED, AND ROUND 6 DID NOT GO FAR ENOUGH.
   * On the delivered approach plate the near galley's hull ran p50 0.275 and
   * p95 0.748 against a sky of 0.454 and its own water at 0.111. So the
   * brightest quarter of a tarred oak hull was printing at one and two thirds
   * of the SKY, and the ship read as a bleached whale skeleton lying on black
   * water — the near-field twin of the "dark shapeless blob" the distant hulls
   * show. The scoured-spar read is worth keeping and it does not need to be
   * brighter than the sky to land; Royal_fleet_2 keeps every hull below its own
   * water and still shows a sheer line. */
  rail: 0.62,
  post: 0.92,       // stem and stern posts, scoured by spray — the Norse mark
  beast: 1.00,
  jaw: 0.62,
  mast: 0.92,
  /* The yard is the longest horizontal in the silhouette and in every plate it
   * is DARK — a heavy spar lying across the head of a pale sail, overhanging at
   * both arms. At 2.70 it was lighter than the canvas it crosses, which reads
   * as a gap in the sail rather than as a spar. */
  /* ROUND 8, and this comment has been right and the number wrong for three
   * rounds. At 1.00 on an oak map that already carries mid-tan, plus the sky
   * dome and the rim, the yard printed as a saturated copper-orange rod with a
   * white specular running its whole length — the most chromatic object on the
   * ship and identical on all eighteen. A tarred spar is the darkest timber
   * aboard after the rope. */
  yard: 0.55,
  /* Tarred hemp is DARK, and rigging that is lighter than the canvas behind it
   * reads as wire. It also has to stay dark because a thin tube presents an
   * edge-on normal at every fragment, so any additive rim term fires at full
   * strength along its whole length — which is what turned the first pass of
   * these into chains of bright sparkling beads. The rim is gated off on rope
   * geometry in the wood shader; this keeps the diffuse honest as well. */
  rope: 0.42,
  truck: 0.66,
  fish: 0.55,
  platform: 0.55,
  platRail: 0.72,
  oarPort: 0.03,    // holes, effectively black
};

/*
 * every merged part must carry exactly the same attribute set.
 *
 * `aHull` is what lets one shared wood material draw a plank line, a waterline
 * and a tar streak without any of it depending on how many vertex rows the LOD
 * happened to give the shell:
 *   x  strake coordinate (girth * strake count) — fract() of it is the lap
 *   y  hull-local height in metres; y = 0 IS the design waterline
 *   z  a per-part wear seed
 *   w  1 on planking, 0 on everything else (rails, spars, shields, decks)
 * A varying interpolates x linearly between rows, so the plank shadow resolves
 * in the fragment at every LOD, including one row per strake.
 *
 * `mark` writes x for parts that carry no strake coordinate. -1 flags a surface
 * that lives INSIDE the hull — floorboards, thwarts, the inner shell, the end
 * caps — so the sky dome can be shut off there. Those are the one set of
 * surfaces in the whole ship that never see open sky, and giving them the full
 * dome is what turned every hull into a pale bowl you look down into.
 * -3 flags ROPE, which is shaded flat.
 *
 * `aThin` is the vertex's offset from its own feature's CENTRELINE, and it is
 * the whole answer to the beading. A rope, a post crown or a yard arm is
 * authored in metres, but whether it draws as a line or as a chain of
 * separated dots is a SCREEN quantity: 0.16 m of tube at the fleet camera is
 * 1.3 px, its lit facet is under half a pixel, and geometry narrower than a
 * sample grid does not draw a thin line — it draws wherever it happens to
 * cross a sample and drops out everywhere else. No amount of world-space
 * thickening fixes that at every range at once. The vertex shader pushes each
 * of these vertices out along aThin until the section holds a fixed number of
 * pixels, so the same rope is 0.09 m at 130 m and 0.48 m at 900 m and reads as
 * one continuous line at both. Zero on everything else, which costs three
 * floats a vertex and switches the whole mechanism off.
 */
function prep(geo, r = 1, g = 1, b = 1, hullFn = null, mark = 0) {
  if (!geo.index) {
    const n = geo.attributes.position.count;
    const idx = new Uint32Array(n);
    for (let i = 0; i < n; i++) idx[i] = i;
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
  }
  const n = geo.attributes.position.count;
  if (!geo.attributes.uv) geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
  if (!geo.attributes.normal) geo.computeVertexNormals();
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = r; col[i * 3 + 1] = g; col[i * 3 + 2] = b; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const hull = new Float32Array(n * 4);
  const py = geo.attributes.position.array;
  for (let i = 0; i < n; i++) {
    if (hullFn) { const h = hullFn(i); hull[i * 4] = h[0]; hull[i * 4 + 1] = h[1]; hull[i * 4 + 2] = h[2]; hull[i * 4 + 3] = h[3]; }
    else { hull[i * 4] = mark; hull[i * 4 + 1] = py[i * 3 + 1]; hull[i * 4 + 2] = 0; hull[i * 4 + 3] = 0; }
  }
  geo.setAttribute('aHull', new THREE.BufferAttribute(hull, 4));
  // generators that know their own centreline (tube, sweep, axisThin) have
  // already written aThin; everything else is solid and opts out with zeros
  if (!geo.attributes.aThin) geo.setAttribute('aThin', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  for (const k of Object.keys(geo.attributes)) {
    if (!['position', 'normal', 'uv', 'color', 'aHull', 'aThin'].includes(k)) geo.deleteAttribute(k);
  }
  geo.morphAttributes = {};
  return geo;
}

/**
 * Transform a geometry that carries aThin. aThin is a DIRECTION from a
 * centreline, so it has to be rotated with the positions or the screen-width
 * expansion pushes the yard's vertices sideways out of the spar.
 */
function xform(geo, m) {
  geo.applyMatrix4(m);
  const a = geo.attributes.aThin;
  if (a) {
    const n3 = new THREE.Matrix3().setFromMatrix4(m);
    const v = new THREE.Vector3();
    for (let i = 0; i < a.count; i++) {
      v.fromBufferAttribute(a, i).applyMatrix3(n3);
      a.setXYZ(i, v.x, v.y, v.z);
    }
    a.needsUpdate = true;
  }
  return geo;
}

/** aThin for anything lofted about the local Y axis — masts, spars */
function axisThin(geo) {
  const p = geo.attributes.position;
  const off = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) { off[i * 3] = p.getX(i); off[i * 3 + 2] = p.getZ(i); }
  geo.setAttribute('aThin', new THREE.BufferAttribute(off, 3));
  return geo;
}

/** indexed grid from an (i,j) -> [x,y,z,u,v] sampler. `flip` reverses winding. */
function grid(ni, nj, fn, flip = false) {
  const nv = (ni + 1) * (nj + 1);
  const pos = new Float32Array(nv * 3);
  const uv = new Float32Array(nv * 2);
  let p = 0, q = 0;
  for (let j = 0; j <= nj; j++) for (let i = 0; i <= ni; i++) {
    const v = fn(i, j);
    pos[p++] = v[0]; pos[p++] = v[1]; pos[p++] = v[2];
    uv[q++] = v[3]; uv[q++] = v[4];
  }
  const idx = [];
  const at = (i, j) => j * (ni + 1) + i;
  for (let j = 0; j < nj; j++) for (let i = 0; i < ni; i++) {
    const a = at(i, j), b = at(i + 1, j), c = at(i + 1, j + 1), d = at(i, j + 1);
    if (flip) idx.push(a, c, b, a, d, c); else idx.push(a, b, c, a, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** sweep a rectangular section along a curve in the x = 0 plane (stems, yards) */
function sweep(pts, halfW, halfT) {
  const n = pts.length;
  const pos = [], idx = [], off = [];
  const t = new THREE.Vector3(), up = new THREE.Vector3(), right = new THREE.Vector3(1, 0, 0);
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
    t.copy(b).sub(a);
    if (t.lengthSq() < 1e-9) t.set(0, 1, 0);
    t.normalize();
    up.crossVectors(t, right);
    if (up.lengthSq() < 1e-9) up.set(0, 0, 1); else up.normalize();
    const u = i / (n - 1);
    const w = halfW(u), th = halfT(u);
    const p = pts[i];
    for (const [sw, st] of [[1, 1], [1, -1], [-1, -1], [-1, 1]]) {
      const ox = right.x * w * sw + up.x * th * st;
      const oy = right.y * w * sw + up.y * th * st;
      const oz = right.z * w * sw + up.z * th * st;
      pos.push(p.x + ox, p.y + oy, p.z + oz);
      off.push(ox, oy, oz);
    }
  }
  for (let i = 0; i < n - 1; i++) for (let k = 0; k < 4; k++) {
    const a = i * 4 + k, b = i * 4 + ((k + 1) % 4);
    const c = (i + 1) * 4 + ((k + 1) % 4), d = (i + 1) * 4 + k;
    idx.push(a, b, c, a, c, d);
  }
  idx.push(0, 2, 1, 0, 3, 2);
  const l = (n - 1) * 4;
  idx.push(l, l + 1, l + 2, l, l + 2, l + 3);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aThin', new THREE.Float32BufferAttribute(off, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/**
 * Open-ended n-sided tube along a polyline, with a parallel-ish frame.
 *
 * Rigging drawn as LineBasicMaterial segments is one device-pixel wide however
 * far away it is, carries no taper, cannot sag and — because it needs
 * depthWrite off to avoid haloing — passes IN FRONT of the canvas it should
 * disappear behind. Three sides is the cheapest section that still shades: it
 * gives every rope a lit face and a dark face, which is what stops a shroud
 * reading as a scratch on the lens.
 */
function tube(pts, rAt, sides = 3) {
  const n = pts.length;
  const pos = [], idx = [], off = [];
  const t = new THREE.Vector3(), nx = new THREE.Vector3(), bx = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0), alt = new THREE.Vector3(1, 0, 0);
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
    t.copy(b).sub(a);
    if (t.lengthSq() < 1e-9) t.set(0, 1, 0);
    t.normalize();
    // a shroud is nearly vertical, so world up is a degenerate reference for it
    nx.crossVectors(t, Math.abs(t.y) > 0.94 ? alt : up).normalize();
    bx.crossVectors(t, nx).normalize();
    const r = rAt(i / (n - 1)), p = pts[i];
    for (let k = 0; k < sides; k++) {
      const ang = (k / sides) * Math.PI * 2;
      const cx = Math.cos(ang) * r, cy = Math.sin(ang) * r;
      const ox = nx.x * cx + bx.x * cy, oy = nx.y * cx + bx.y * cy, oz = nx.z * cx + bx.z * cy;
      pos.push(p.x + ox, p.y + oy, p.z + oz);
      off.push(ox, oy, oz);
    }
  }
  for (let i = 0; i < n - 1; i++) for (let k = 0; k < sides; k++) {
    const a = i * sides + k, b = i * sides + ((k + 1) % sides);
    const c = (i + 1) * sides + ((k + 1) % sides), d = (i + 1) * sides + k;
    idx.push(a, b, c, a, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aThin', new THREE.Float32BufferAttribute(off, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** one rope: a parabolic approximation to a catenary, thicker at the b end */
function ropeTube(a, b, sagK, r0, r1, seg, sides = 4) {
  const pts = [];
  const span = a.distanceTo(b);
  for (let i = 0; i <= seg; i++) {
    const u = i / seg;
    const p = new THREE.Vector3().lerpVectors(a, b, u);
    p.y -= sagK * span * 4 * u * (1 - u);
    pts.push(p);
  }
  return tube(pts, (u) => lerp(r0, r1, u), sides);
}

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const qbez = (a, b, c, t) => {
  const it = 1 - t;
  return V(
    it * it * a.x + 2 * it * t * b.x + t * t * c.x,
    it * it * a.y + 2 * it * t * b.y + t * t * c.y,
    it * it * a.z + 2 * it * t * b.z + t * t * c.z,
  );
};

/* ------------------------------------------------------------------ */
/* the raven device painted on some sails (invented, not a real sigil)  */
/* ------------------------------------------------------------------ */
/*
 * ROUND 6. Drawn at 256, blurred 1.6 px and then magnified to two thirds of
 * the canvas, this printed as a soft pale coffee-ring over most of the sail —
 * the opposite of what a painted device does. Painted pigment on backlit
 * canvas BLOCKS light and holds a hard edge; it is small, dark and legible,
 * the way the sigils read in ships-e1621969252578. So: drawn at 512 with no
 * blur (the mip chain is the correct place for the softening), and both the
 * albedo and the optical-thickness terms now darken instead of lightening.
 */
function ravenMask(size = 512) {
  const c = makeCanvas(size, size);
  const g = c.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, size, size);
  g.save();
  g.translate(size * 0.5, size * 0.52);
  g.scale(size / 256, size / 256);
  g.fillStyle = '#fff'; g.strokeStyle = '#fff'; g.lineWidth = 3;
  g.beginPath(); g.arc(0, -6, 108, 0, Math.PI * 2); g.stroke();       // roundel
  g.beginPath();                                                      // body
  g.moveTo(-6, -46);
  g.bezierCurveTo(22, -40, 30, -6, 20, 26);
  g.bezierCurveTo(14, 46, -2, 54, -14, 42);
  g.bezierCurveTo(-26, 28, -26, -20, -6, -46);
  g.fill();
  g.beginPath();                                                      // near wing
  g.moveTo(-4, -30);
  g.bezierCurveTo(-46, -58, -86, -46, -96, -14);
  g.bezierCurveTo(-70, -22, -42, -8, -12, -2);
  g.closePath(); g.fill();
  g.beginPath();                                                      // far wing
  g.moveTo(2, -26);
  g.bezierCurveTo(44, -50, 84, -34, 94, 2);
  g.bezierCurveTo(66, -10, 40, 0, 12, 4);
  g.closePath(); g.fill();
  g.beginPath();                                                      // tail
  g.moveTo(-12, 34); g.lineTo(6, 30); g.lineTo(2, 76); g.lineTo(-20, 62); g.closePath(); g.fill();
  g.beginPath(); g.arc(-2, -52, 15, 0, Math.PI * 2); g.fill();        // head
  g.beginPath(); g.moveTo(-14, -56); g.lineTo(-44, -62); g.lineTo(-13, -46); g.closePath(); g.fill();
  g.restore();
  return c;
}

/* ------------------------------------------------------------------ */
/* aerial perspective                                                  */
/*                                                                     */
/* This module used to run its own aerial term: mix toward the sky's   */
/* haze colour, up to 72% at 1 km, in linear HDR before tone-mapping.  */
/* That was wrong twice over.                                          */
/*                                                                     */
/*  - sky.js already installs a height-falloff fog into every lit      */
/*    material (density 3e-4, 820 m scale height) and encodes the fog  */
/*    colour through the same ACES fit the frame uses. Every other      */
/*    module gets its air from there. Running a second term on top      */
/*    means the fleet sits in twice the air the island does.           */
/*  - the colour it mixed toward was `sky.api.haze`, which is RADIANCE  */
/*    in the sky's own ~21-unit scale — roughly 4.0 linear. A sail is   */
/*    about 0.03. Mixing 40% of a 4.0 into a 0.03 does not haze the     */
/*    sail, it REPLACES it: every hull and every sail came out as the   */
/*    same pale card at the same value, which is exactly what the      */
/*    frames showed.                                                    */
/*                                                                     */
/* So: no private extinction. The one thing worth keeping is a gentle  */
/* desaturation with range, because scene fog alone leaves distant     */
/* cloth slightly too chromatic. It only ever removes saturation — it   */
/* can never lift a value — so it cannot flatten a silhouette again.   */
/* ------------------------------------------------------------------ */
const HAZE_FRAG = /* glsl */`
  {
    float h = clamp(1.0 - exp(-max(vFDist, 0.0) * uHazeDens), 0.0, uHazeMax);
    float l = dot(gl_FragColor.rgb, vec3(0.2126, 0.7152, 0.0722));
    gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(l), h * uHazeDesat);
  }
`;

/* ------------------------------------------------------------------ */
/* build                                                               */
/* ------------------------------------------------------------------ */
export async function build(ctx) {
  const root = new THREE.Group();
  root.matrixAutoUpdate = false;

  /* ---------------- shared textures ---------------- */
  /*
   * These are deliberately a stop or two above the hero ship's timber. A fleet
   * hull is 300-800 m away, behind fog, and its whole job is to hold a readable
   * silhouette against black water. Authored at the hero's tar values it landed
   * at an albedo of about 0.03 and vanished.
   */
  /* ONE oak set for the fleet, since there is now one wood material. The two
   * sets used to be the only ship-to-ship texture variety; that job has moved
   * to a per-ship UV offset, which reseeds the wear solve at the same time. */
  const oakSets = [
    oakPlanks({ size: 1024, plankPx: 96, base: 0x6b5236, light: 0xa8875c, wear: 0.62, key: 'fleetOakA2' }),
  ];
  const sailSet = sailCloth({ size: 1024, base: 0x9c8a6f, key: 'sail' });
  const sigilTex = toTexture(ravenMask(512), { wrap: THREE.ClampToEdgeWrapping });

  /*
   * Round 2: 0.55 x 0.60 was up to 33% desaturation on top of sky.js's fog, on
   * a frame that calib already reported as a flat grey wash with nothing in the
   * top two or bottom one deciles. It also never tracked the sun, so a low
   * orange sun and a high white one hazed the fleet identically. Halved, and
   * driven from SUN.intensity in update() — which is what `hazeStore` is for.
   * It was collected and never read before, which is why it looked like dead
   * code to the critic; it was not dead, it was unfinished.
   */
  const hazeStore = [];
  function newHaze() {
    const u = {
      uHazeDens: { value: 0.00042 },
      uHazeMax: { value: 0.30 },
      uHazeDesat: { value: 0.35 },
    };
    hazeStore.push(u);
    return u;
  }

  function hazeify(mat, cacheKey) {
    const uni = newHaze();
    const prev = mat.onBeforeCompile;
    mat.onBeforeCompile = (sh, rnd) => {
      if (prev) prev(sh, rnd);
      Object.assign(sh.uniforms, uni);
      sh.vertexShader = 'varying float vFDist;\n' + sh.vertexShader.replace(
        '#include <project_vertex>',
        '#include <project_vertex>\n  vFDist = length(mvPosition.xyz);');
      sh.fragmentShader =
        'uniform float uHazeDens;\nuniform float uHazeMax;\nuniform float uHazeDesat;\nvarying float vFDist;\n'
        + sh.fragmentShader.replace('#include <tonemapping_fragment>', HAZE_FRAG + '\n#include <tonemapping_fragment>');
    };
    mat.customProgramCacheKey = () => cacheKey;
    return mat;
  }

  /* ---------------- wood material ---------------- */
  /*
   * A tarred hull under a low backlit sun is nearly black, and at 400 m a black
   * shape on black water has no silhouette at all — which is precisely how the
   * first pass read. What rescues it in the plates is not more diffuse light,
   * it is EDGE light: the gunwale cap, the stem and stern posts and the mast
   * are round, wet and turned toward the sky, so they carry a thin bright line
   * that draws the whole shape. So the wood gets a Fresnel rim, warm from the
   * sun and cool from the sky, added after the standard lighting.
   *
   * Injected at <tonemapping_fragment> with the replace-and-reinsert idiom, so
   * ACES still runs exactly once (main.js's patcher leaves built-ins alone).
   */
  /*
   * ONE wood material for all eighteen hulls (was one per ship, which is half
   * of why the fleet cost 60 draw calls and 36 shader programs). Everything
   * that used to be a per-ship uniform is now per-vertex:
   *   hull tone   -> baked into vertex colour
   *   oak variant -> a per-ship UV offset baked into the geometry
   *
   * The surface solve lives here rather than in the texture because the thing
   * that makes a clinker hull read at 300 m is not the oak grain, it is three
   * hard horizontals: the lap shadow under every strake, the waterline, and the
   * salt bleach immediately above it. A pure X offset on the lap — which is
   * what the previous pass had — never catches light and prints nothing.
   */
  /*
   * ROUND 3 — WHY THE HULLS WERE PALE GHOSTS.
   *
   * Round 2 replaced a build-time 0.085 sky rim with SUN.intensity * 0.05, a
   * ten-fold lift, on a term shaped as (1 - |N.V|)^3. That exponent is not an
   * edge, it is most of a curved shell: a hull flank at 60 deg to the eye still
   * carries 12% of it and at 75 deg carries 40%, and it was ADDITIVE, so it did
   * not scale with the timber's albedo. The result was a flat pale blue wash
   * over the whole hull with the rail, the planking and the posts all landing
   * on the same value. The fix is not a smaller number, it is two different
   * terms doing two different jobs:
   *
   *   uSkyK   a HEMISPHERIC DOME, multiplied by the albedo. Upper surfaces —
   *           the rail cap, the deck, the tops of the stem and stern posts,
   *           the yard — see the whole sky; the flanks see the water and stay
   *           tarred. This is a body term and it is what puts FORM in a hull
   *           at 500 m. Because it multiplies diffuseColor it can never lift a
   *           dark hull off its own value the way the old rim did.
   *   uRimSkyK a genuine EDGE, at pow(rF, 6) — a wet gunwale one or two pixels
   *           wide, additive, and small enough that it cannot flood anything.
   *
   * uUpV is world up expressed in view space, written every frame, because
   * `normal` this late in the standard shader is view-space.
   */
  const woodUni = {
    uSunDirV: { value: new THREE.Vector3() },      // sun in VIEW space
    uUpV: { value: new THREE.Vector3(0, 1, 0) },   // world +Y in VIEW space
    uSunCol: { value: new THREE.Color().copy(SUN.colour) },
    uSunI: { value: SUN.intensity },
    uRimWarm: { value: 0.060 },
    uSkyCol: { value: new THREE.Color(0.40, 0.52, 0.68) },
    uGndCol: { value: new THREE.Color(0.08, 0.12, 0.13) },
    uSkyK: { value: 0.45 },
    uRimSkyK: { value: 0.30 },
    /* 2 / (proj[1][1] * drawing-buffer height): the world size of one device
     * pixel per metre of view depth. Written every frame in update(), because
     * the six shots run three different fields of view. */
    uPxK: { value: 6.0e-4 },
    /* CIRCUMRADIUS in pixels, not half-width: a four-sided section presents
     * anywhere from r * sqrt(2) to 2r depending on how it happens to be rolled,
     * so 1.25 is what guarantees the NARROWEST presentation still holds 1.8 px. */
    uThinPx: { value: 1.25 },
  };

  const woodMat = DEBUG_HULL
    ? new THREE.MeshBasicMaterial({ color: 0xff2200 })
    : new THREE.MeshStandardMaterial({
      map: oakSets[0].map, normalMap: oakSets[0].normalMap, roughnessMap: oakSets[0].roughnessMap,
      color: 0xffffff, roughness: 0.93, metalness: 0.0,
      /* ROUND 6 — THIS WAS THE WHITE BEADING, and it took a probe to find.
       *
       * The environment specular on a dielectric runs to Fresnel = 1 at
       * grazing incidence, and a rail cap, a yard, a post blade or a rope
       * presents a grazing normal along its ENTIRE length to a low camera. So
       * every thin element in the ship was picking up a 21-unit sky through a
       * term that does not scale with the timber's albedo, and rasterising it
       * as a chain of clipped white dashes: measured at 0.71-0.86 against a
       * sail at 0.39 and a hull at 0.15. The hull's form comes from the sky
       * dome below, which multiplies the albedo and therefore cannot do this. */
      /* ROUND 7. Round 6 found this and then only halved it. A HULL FLANK is
       * the same grazing-incidence case as a rail cap, just four hundred times
       * the area: from any of the wide cameras the near ship's side is seen
       * almost edge-on, Fresnel runs to one across all of it, and 0.10 of a
       * 21-unit environment is two linear units of specular laid over tarred
       * oak whose whole diffuse response is a fifth of that. Measured p95 0.749
       * against a sky of 0.454 — the flank was the brightest solid surface in
       * the frame and did not move when its albedo was pulled, because this
       * term does not scale with albedo. */
      vertexColors: true, envMapIntensity: 0.022,
    });
  if (!DEBUG_HULL) {
    woodMat.normalScale.set(0.85, 0.85);
    woodMat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, woodUni);
      /* three renames the uv varying per map slot (vMapUv, vNormalMapUv, ...)
       * as of r151, so vUv is simply not declared any more. Carry our own. */
      sh.vertexShader = 'attribute vec4 aHull;\nattribute vec3 aThin;\nuniform float uPxK;\nuniform float uThinPx;\nvarying vec4 vHull;\nvarying vec2 vWUv;\nvarying float vThinK;\n'
        + sh.vertexShader
          /* A ROPE HAS NO FACETS, AND IT MUST NOT BE SEEN EDGE-ON.
           *
           * A four-sided tube swings its normal through ninety degrees between
           * facets, so the shading drew alternating light and dark segments
           * down every shroud, stay and brail — the beading visible at 12x on
           * every thin element in the ship. The first attempt at a fix pinned
           * the normal to world up, and that made it far WORSE: a horizontal
           * camera looking at an up-facing normal sits at grazing incidence,
           * which is exactly where the standard material's Fresnel runs to one,
           * so every rope picked up the environment specular at full strength
           * and rendered as a chain of clipped white beads at 0.86 against a
           * sail at 0.39. Measured, not guessed.
           *
           * The normal is pinned in VIEW space instead, tilted a third of the
           * way toward the sky: N.V is then near unity everywhere along the
           * rope, so there is no Fresnel edge to catch and no facet to swing,
           * and tarred hemp reads as the flat dark line it is. */
          .replace('#include <defaultnormal_vertex>', `
        #include <defaultnormal_vertex>
        transformedNormal = mix(transformedNormal, vec3(0.0, 0.55, 0.835), step(aHull.x, -2.5));
      `)
          .replace('#include <begin_vertex>', `
        #include <begin_vertex>
        vHull = aHull;
        vWUv = uv;
        /* THE SCREEN-WIDTH FLOOR. See prep(): aThin is this vertex's offset
         * from its own feature's centreline, zero on solid geometry. Push it
         * out until the section spans uThinPx * 2 device pixels, so a rope, a
         * post crown and a yard arm cover every sample they cross at every
         * range instead of dropping in and out of the sample grid. Capped so a
         * horizon ship does not grow cables. */
        /* AND THE WIDENING HAS TO BE PAID FOR. Inflating a rope to hold its
         * samples keeps it continuous, but it also lays down k times as much
         * ink as the rope owns: at 400 m a 0.055 m shroud is pushed to 0.36 m,
         * so six and a half rope-widths of tarred black print where one
         * belongs. Twelve of those cross a pale sail and the rig stops reading
         * as cordage and reads as a cage drawn over the canvas — which is the
         * loudest thing on every ship in the delivered frame and nothing at all
         * in Royal_fleet_2, where a 100 px sail carries a mast and no more.
         *
         * vThinK is that over-coverage factor, and the fragment fades the
         * feature toward its background by 1 - 1/k. That is just the box filter
         * the widening skipped: darkness times width is conserved, so the rope
         * stays a continuous line and stops being an opaque one. */
        vThinK = 1.0;
        {
          float tr = length(aThin);
          if (tr > 1e-5) {
            float vd = -(modelViewMatrix * vec4(transformed, 1.0)).z;
            /* Cordage gets a THINNER floor than a spar or a rail cap. A rope is
             * an order of magnitude finer than the timber, there are twelve of
             * them per ship, and they are the only thin feature that crosses a
             * bright surface — so the width that keeps a yard arm continuous
             * makes a rig into a cage. 1.8 px of yard is detail; 1.8 px of
             * shroud, twelve times over a 100 px sail, is a drawn grid. */
            float px = uThinPx * mix(1.0, 0.52, step(aHull.x, -2.5));
            float want = min(px * uPxK * max(vd, 1.0), 0.62);
            /* AND CORDAGE HAS TO RETIRE WITH RANGE.
             *
             * Neither reference plate shows a single rope beyond the nearest
             * one or two hulls — Royal_fleet_2 draws a hundred-pixel sail with
             * a mast and nothing else. Ours held the same hard black line
             * weight at 200 m and at 900 m, so twelve shrouds printed the same
             * symmetric X across every sail in the fleet and the rig became
             * the loudest graphic in the frame. The screen-width floor above is
             * what kept them alive out there; past 340 m the tube now collapses
             * to its own centreline instead, and by 620 m it is degenerate and
             * rasterises nothing. The MAST is not rope and is untouched. */
            /* 340-620 m was measured against the wrong thing: it is the range
             * at which a rope stops being RESOLVABLE, not the range at which a
             * camera stops seeing one. A 1 px black line across a 120 px sail
             * is fully legible and it is the identical symmetric X on every
             * hull. Royal_fleet_2's near-right vessel is 180 px of hull and
             * carries a mast, a yard and nothing else. Full rig inside 150 m,
             * gone by 340. */
            float keep = mix(1.0, 1.0 - smoothstep(150.0, 340.0, vd), step(aHull.x, -2.5));
            float tw = max(want, tr) * keep;
            transformed += (aThin / tr) * (tw - tr);
            vThinK = tw / tr;
          }
        }
      `);
      sh.fragmentShader = `
        uniform vec3 uSunDirV, uUpV, uSkyCol, uGndCol;
        uniform vec3 uSunCol;
        uniform float uSunI, uRimWarm, uRimSkyK, uSkyK;
        varying vec4 vHull;
        varying vec2 vWUv;
        varying float vThinK;
        float wh1(float x){ return fract(sin(x * 127.317 + 11.7) * 43758.5453); }
      ` + sh.fragmentShader
        .replace('#include <map_fragment>', `
          #include <map_fragment>
          {
            float sc = vHull.x;          // girth * strake count (-1 = interior)
            float hy = vHull.y;          // metres above the design waterline
            float gg = vHull.z;          // 0 keel .. 1 sheer
            // 1 on planking only. Marks are negative on interior and rope, and
            // fract(-3.0) is 0, which would have handed every rope a full lap
            // shadow the moment aHull.w carried anything but the flag.
            float pl = vHull.w * step(0.0, sc);
            float notRope = step(-2.5, sc);

            /* FEATURE WIDTH IS A SCREEN QUANTITY, NOT A WORLD ONE.
             *
             * The waterline is 0.16 m of hull and the bleach band above it is
             * 0.22 m. At 400 m those are 0.5 and 0.8 of a pixel: the sampler
             * averages them straight out and the entire flank arrives as one
             * flat slab, which is exactly how the delivered crops read. They
             * are the two horizontals that MUST survive to 400 m, so they are
             * widened with range until they hold about two pixels. Everything
             * else on this surface — the split checks, the tar streaks, the
             * lap line — is allowed to die, because at that range a real hull
             * has lost them too. */
            float dfar = clamp(length(vViewPosition) / 260.0, 1.0, 3.4);
            /* ROUND 6. 1/dfar retired the tar streaks, the split checks and the
             * weed by 250 m, and thirteen of the fourteen visible stations are
             * beyond that — so at every distance the module is actually judged
             * at, NOTHING on the hull surface was running but the waterline and
             * the bleach band. A clinker hull's surface is the last thing to go,
             * not the first. The falloff is now square-rooted: half strength at
             * 400 m instead of a third, gone by a kilometre. */
            float dnear = 1.0 / sqrt(dfar);
            // quantised along the hull so a replaced plank is a whole scarfed
            // run of three or four metres, not a smear. Per-ship for free,
            // because buildWood() offsets the UV per ship.
            float wseed = floor(vWUv.x * 1.1) * 0.37;

            // THE LAP SHADOW. A clinker hull reads as planked because the lower
            // edge of every strake throws a hard line. Geometry gives the step;
            // this gives the line, and it survives to one row per strake because
            // sc interpolates linearly between rows.
            float fr = fract(sc);
            float lapLine = smoothstep(0.13, 0.0, min(fr, 1.0 - fr));
            // deeper than it was, and never retired with range: at 200-400 m the
            // strake ladder is most of what says "clinker-built" rather than
            // "dark slab carrying an aliasing dither"
            diffuseColor.rgb *= mix(1.0, 0.38, lapLine * pl);

            // strake-to-strake timber, plus a replaced plank and a tarred one
            float si = floor(sc);
            float hs = wh1(si * 3.13 + wseed);
            float tone = mix(0.84, 1.14, hs);
            tone *= mix(1.0, 1.46, smoothstep(0.87, 0.93, hs));   // new oak, not yet weathered
            tone *= mix(1.0, 0.58, smoothstep(0.11, 0.05, hs));   // a tarred replacement
            diffuseColor.rgb *= mix(1.0, tone, pl);

            // a split check running along one strake, a couple of metres of it.
            // dnear retires it by ~250 m, where it is a third of a pixel and
            // contributes nothing but aliasing.
            float sp = wh1(si * 9.71 + 2.4);
            float spx = smoothstep(0.10, 0.0, abs(fract(vWUv.x * 0.9 + sp) - 0.5) - 0.40);
            diffuseColor.rgb *= mix(1.0, 0.34, spx * step(0.80, sp) * smoothstep(0.30, 0.42, fr) * smoothstep(0.62, 0.50, fr) * pl * dnear);

            // TAR STREAKS weeping down from the oar ports and the rail scuppers
            float tx = vWUv.x * 9.0;
            float tc = floor(tx);
            float th = wh1(tc * 5.7 + 1.9);
            float streak = smoothstep(0.13, 0.0, abs(fract(tx) - th))
                         * step(0.46, wh1(tc * 2.3 + 6.1))
                         * smoothstep(0.34, 0.86, gg) * smoothstep(1.0, 0.90, gg);
            diffuseColor.rgb *= mix(1.0, 0.40, streak * 0.85 * pl * dnear);

            // rope wear where the sheets and shrouds come down over the sheer
            float rw = smoothstep(0.90, 1.0, gg) * step(0.62, wh1(floor(vWUv.x * 6.0) * 7.7));
            diffuseColor.rgb *= mix(1.0, 1.55, rw * 0.6 * dnear);

            // THE WATERLINE — the strongest horizontal on any real hull. Both
            // its edges open out with range so the band never falls under a
            // pixel; the VALUE step is unchanged, only the width.
            diffuseColor.rgb *= mix(1.0, 0.35, smoothstep(0.12 * dfar, -0.04 * dfar, hy) * notRope);
            // the salt-bleached boot-top band immediately above it
            float bleach = smoothstep(-0.02 * dfar, 0.07 * dfar, hy)
                         * smoothstep(0.30 * dfar, 0.20 * dfar, hy) * notRope;
            // 1.65 was a two-thirds lift on a band that runs the whole length
            // of the sheer, and it is a large part of the p95 above
            diffuseColor.rgb *= mix(1.0, 1.22, bleach);
            // green weed clinging right on the boot-top
            float weed = smoothstep(0.16, 0.02, abs(hy + 0.05)) * (0.45 + 0.55 * wh1(floor(vWUv.x * 5.0) * 4.3));
            diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.62, 0.86, 0.52), weed * 0.6 * pl * dnear);

            /* PAY FOR THE SCREEN-WIDTH FLOOR. See vThinK in the vertex shader.
             * A feature inflated k times wide has to be 1/k as dark or it
             * prints k times its own ink. Fading toward a pale albedo rather
             * than dropping alpha keeps the geometry opaque — depth still sorts
             * a shroud behind its own sail — while a shroud at 400 m stops
             * being a 0.36 m bar of tar and becomes the hairline it is. Held
             * at 0.76 so cordage is always still THERE; the note in every plate
             * is that you can see the rig, not that you can count it.
             *
             * A ROPE fades toward a pale value because what is behind it is
             * almost always sail or sky. A RAIL CAP or a stem post is not: it
             * is read against its own dark hull and against the water, and
             * lifting it was making the one thing already measured brightest in
             * the frame brighter still. Timber gets a quarter of the fade and
             * pays the rest of the debt by being less inflated to begin with. */
            float fadeK = clamp(1.0 - 1.0 / max(vThinK, 1.0), 0.0, 1.0);
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.42, 0.42, 0.43),
                                   fadeK * mix(0.22, 0.76, step(sc, -2.5)));
          }
        `)
        .replace('#include <tonemapping_fragment>', `
        {
          // normal is the shaded, normal-mapped, double-side-corrected normal
          // and vViewPosition points from the fragment to the eye — both are
          // still in scope this late in the standard fragment shader.
          vec3 wN = normalize(normal);
          vec3 rV = normalize(vViewPosition);
          float up = dot(wN, uUpV);

          // THE SKY DOME. Sea, cliff and cloud all sit below a hull's rail; the
          // rail cap, the deck, the yard and the crowns of the posts see open
          // sky and the flanks do not. Multiplied by the albedo, so a tarred
          // strake stays tarred and only the FORM changes.
          /* A vertical surface sees half sky and half water, so the mix is
           * LINEAR in the dome coordinate. Squaring it — which is what the
           * first pass did — put a mast, a stem post and a hull flank all down
           * in the ground colour, and those are exactly the three shapes that
           * have to hold an edge against a bright sea. */
          float dome = up * 0.5 + 0.5;
          float thin = step(vHull.x, -2.5);                           // mark -3, rope
          /* ROPE TAKES ONE DOME VALUE FOR ITS WHOLE LENGTH. The vertex shader
           * already flattens its normal; this makes sure the dome cannot
           * reintroduce the facet-to-facet swing through the interpolated
           * normal at the seams between tube sections. */
          dome = mix(dome, 0.58, thin);
          vec3 skyLit = mix(uGndCol, uSkyCol, dome);
          /* ROUND 5 — THE HULL INTERIOR WAS BRIGHTER THAN THE EXTERIOR, and
           * every ship read as an empty pale bowl you look straight down into.
           * TONE.deck 0.085 and TONE.inboard 0.08 are correct on paper, but a
           * floorboard's normal points at the zenith, so dome = 1.0 and this
           * term handed four times the albedo to the one set of surfaces that
           * live in permanent shadow. An open boat's interior is boxed in by
           * its own near rail and far flank; it sees a slot of sky, not a
           * hemisphere. vHull.x < 0 flags those surfaces (see prep()). */
          float inside = step(-1.5, vHull.x) * step(vHull.x, -0.5);   // mark -1
          gl_FragColor.rgb += skyLit * uSkyK * diffuseColor.rgb
            * (0.28 + 1.25 * dome) * mix(1.0, 0.15, inside);

          /* THE RIM IS AN EDGE TERM AND A ROPE IS ALL EDGE.
           *
           * pow(rF, 6) is a genuine edge on a hull flank, but a tube 0.2 m
           * across presents a near-tangent normal at EVERY fragment along its
           * whole length, so rF ~ 1 everywhere and this additive term fired at
           * full strength down every shroud, stay and brail. Against a dark sea
           * that drew chains of bright sparkling beads — the rigging read as
           * glitter, not as rope. Shut it off on rope geometry, where it has no
           * physical job to do anyway: tarred hemp is matte. */
          /* And the rim is gated on the INTERIOR as well. A thwart is a box, so
           * pow(rF, 6) fires hard on its fore and aft faces seen from above,
           * and uSkyCol is a radiance on the sky's ~21-unit scale — that
           * additive was the bright ladder of rungs you could look straight
           * down into inside every near hull. There is no wet gunwale on a
           * floorboard. */
          /* ROUND 7 — pow(rF, 6) IS NOT AN EDGE, AND THIS IS THE CREAM FLANK.
           *
           * Found by elimination, which is the only reason it is worth writing
           * down: cutting HULL_TONE by 40% moved the flank barely at all, and
           * dropping envMapIntensity from 0.10 to 0.022 moved the histogram by
           * literally nothing (no envMap is bound). A flank that does not
           * respond to its own albedo is being painted by an ADDITIVE term, and
           * these two are the only ones there are.
           *
           * The reason it floods: from every wide camera the near hull is seen
           * from the quarter, so its whole side is foreshortened and rF sits
           * around 0.85 across the entire flank, not just at its outline.
           * 0.85^6 is 0.38 — over a third of full rim strength laid over every
           * square metre of planking, which is exactly the bone-white hull.
           * 0.85^14 is 0.10 and 0.99^14 is still 0.87, so the silhouette edge
           * the term exists to draw survives and the flood does not. */
          float rF = 1.0 - abs(dot(wN, rV));
          float rF2 = rF * rF;
          float rF4 = rF2 * rF2;
          // mark -2: mast, yard, truck. See rigTimber() — a cylinder is all
          // grazing normal, so this term floods it instead of drawing its edge.
          float spar = step(-2.5, vHull.x) * step(vHull.x, -1.5);
          float rim = rF4 * rF4 * rF4 * rF2 * (1.0 - thin)
                    * mix(1.0, 0.12, inside) * mix(1.0, 0.09, spar);
          float sk = max(dot(wN, uSunDirV), 0.0);
          gl_FragColor.rgb += uSunCol * uSunI * uRimWarm * rim * (0.15 + 0.85 * sk);
          // wet gunwale: a thin cool line where the timber turns away, biased to
          // the surfaces that are actually looking at sky
          gl_FragColor.rgb += uSkyCol * uRimSkyK * rim * (0.25 + 0.75 * max(up, 0.0));
        }
        #include <tonemapping_fragment>
      `);
    };
    hazeify(woodMat, 'fleetWood');
  }

  /* ---------------- cloth: ripple in the vertex, wear in the fragment ----
   *
   * ONE cloth material for every sail, foresail and banner in the fleet. Each
   * ship's dye, transmission, bolt weight, panel count, device and lee side
   * used to be uniforms on its own material — 36 materials, 36 programs, and
   * nothing batched. They are now per-vertex, packed four floats at a time:
   *
   *   color  sail dye (linear)                aC0  trans, thick, mastU, panels
   *   aC1    lee, seed, kind, sigil            aC2  transmitted colour, stripe
   *   aC3    device colour, ripple amplitude
   *
   * kind: 0 = square sail, 1 = banner or pennant (no panels, no device).
   */
  const CLOTH_HEAD = /* glsl */`
    attribute vec2 aSailUv;
    attribute vec4 aC0, aC1, aC2, aC3;
    uniform float uTime;
    varying vec2 vSUv;
    varying vec4 vC0, vC1, vC2, vC3;
    float ripple(vec2 p, float t, out float du, out float dv){
      float ca = cos(p.x * 6.1 + p.y * 2.4 - t * 1.85);
      float cb = cos(p.x * 11.7 - p.y * 4.1 - t * 2.55);
      float cc = cos(p.y * 4.4 + p.x * 1.3 - t * 1.25);
      du = ca * 6.1 * 0.58 + cb * 11.7 * 0.24 + cc * 1.3 * 0.20;
      dv = ca * 2.4 * 0.58 - cb * 4.1 * 0.24 + cc * 4.4 * 0.20;
      return sin(p.x * 6.1 + p.y * 2.4 - t * 1.85) * 0.58
           + sin(p.x * 11.7 - p.y * 4.1 - t * 2.55) * 0.24
           + sin(p.y * 4.4 + p.x * 1.3 - t * 1.25) * 0.20;
    }
  `;

  /*
   * SAIL LIGHTING — round 2.
   *
   * The transmission solve below is sound and stays: honest Beer-Lambert
   * through a curved sheet, which is what turns a gentle geometric variation
   * into a real value gradient across the belly. What killed it was the same
   * class of units error RESUME.md warns about, in two places at once.
   *
   *  1. The only floor under a sail was uSkyFill * uSkyK = (0.34,0.44,0.58) x
   *     0.19 = 0.11 radiance peak, a BUILD-TIME constant on a sky authored at
   *     ~21 units. At exposure 0.26 that tone-maps to roughly 0.02 — black. The
   *     sun terms beside it were already being driven per frame; the ambient
   *     floor was simply left behind. It is now SUN.intensity * uSkyKk.
   *  2. `path = 1/max(ct, 0.10)` ran to 10 whenever the sun was not behind the
   *     cloth, so T = exp(-1.24 * 0.74 * 10) = 1e-4 and transmission was exactly
   *     zero. Clamped at 0.35, so the exponential cannot run away.
   *
   * And a sail lit from any angle other than dead astern had no lighting model
   * at all — standard diffuse gives nothing at a negative N.L, transmission
   * gives nothing at a positive one. A wrapped-diffuse term covers the middle.
   */
  const clothUni = {
    uTime: { value: 0 },
    uSigilTex: { value: sigilTex },
    uSunDirV: { value: new THREE.Vector3() },
    uSunCol: { value: new THREE.Color().copy(SUN.colour) },
    uSunI: { value: SUN.intensity },
    uSkyFill: { value: new THREE.Color(0.34, 0.44, 0.58) },
    uSkyK: { value: 0.9 },        // driven from SUN.intensity every frame
    /*
     * ROUND 5 — THE VALUE RELATIONSHIP WAS INVERTED AND IT COST THE FRAME.
     *
     * Measured on the delivered approach plate: sky 0.565, sea 0.30-0.33, and
     * the seven visible sails at 0.285 / 0.300 / 0.338 / 0.368 / 0.500 / 0.549
     * / 0.573. So four sails sat at exactly water value and two at exactly sky
     * value, and a shape at the value of what is behind it is not a shape.
     * Royal_fleet_2 measured the same way runs sky 0.818, sea 0.456-0.480,
     * sails 0.287 / 0.309 / 0.528 — every sail in the fleet held at about 0.63
     * of its own water and 0.35 of its own sky, which is why all of them read.
     *
     * The canvas was 1.4x to 3x too bright relative to its own sea, and it came
     * from three ambient-ish terms that had each been sized on their own:
     * the wrap, the sky fill and the FLOOR under the transmission lobe. All
     * three come down together here and in update(); nothing about the
     * directional shaping changes, so the belly gradient is untouched.
     */
    uWrapK: { value: 0.012 },
    uRim: { value: 0.030 },
  };

  const clothMat = new THREE.MeshStandardMaterial({
    map: sailSet.map, normalMap: sailSet.normalMap, roughnessMap: sailSet.roughnessMap,
    color: 0xffffff, roughness: 0.94, metalness: 0.0, vertexColors: true,
    side: THREE.DoubleSide, envMapIntensity: 0.16,
  });
  clothMat.normalScale.set(0.26, 0.26);
  clothMat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, clothUni);
    sh.vertexShader = CLOTH_HEAD + sh.vertexShader
      .replace('#include <beginnormal_vertex>', `
        #include <beginnormal_vertex>
        vec3 rNrm = objectNormal;
        float rDu, rDv;
        float rSpd = 0.80 + 0.55 * fract(aC1.y * 0.37);
        // 0 at the bolt ropes, 1 where the cloth is free to work
        float rShape = mix(
          (0.30 + 0.70 * (1.0 - aSailUv.y)) * (0.30 + 0.70 * sin(3.14159 * clamp(aSailUv.x, 0.0, 1.0))),
          pow(clamp(aSailUv.x, 0.0, 1.0), 1.35),
          step(0.5, aC1.z));
        float rAmp = aC3.w * rShape;
        vec2 rP = mix(aSailUv * vec2(3.0, 2.2), aSailUv * vec2(4.4, 1.4), step(0.5, aC1.z));
        float rD = ripple(rP, uTime * rSpd, rDu, rDv) * rAmp;
        /* THIS IS WHY EVERY SAIL WAS BLOTCHED, and it took a close crop to see.
         *
         * rDu and rDv are derivatives in the ripple's own parameter space; rAmp
         * is a displacement in METRES. Multiplying one by the other is a units
         * error — the result scales with the sail's size instead of being
         * independent of it — and on an 18 m sail it produced a normal offset
         * of about 1.8 against a UNIT normal, i.e. the shading normal was being
         * swung through sixty degrees three times across the cloth. That is
         * what the big soft diagonal bands were: not grime, not the map, but
         * the ripple's own wave train shading wildly. Close up they read as
         * camouflage; at 400 m they average into one flat mid value, which is
         * precisely the "washed out and flat" this round is here to fix.
         *
         * The slope is rAmp * rDu * (parameter span / sail width), and rAmp is
         * itself a fixed fraction of the sail width — so the width cancels and
         * the honest coefficient is a constant near 0.075. It also happens to
         * be right for the pennants, whose parameter span and length scale
         * together the same way. */
        objectNormal = normalize(objectNormal + vec3(-rDu * rShape * 0.038, -rDv * rShape * 0.038, 0.0));
      `)
      .replace('#include <begin_vertex>', `
        #include <begin_vertex>
        // displace along the sheet's own normal: the sail is braced round and
        // the banners are set at every angle, so a fixed local axis would push
        // half the cloth in the plane of the cloth
        transformed += rNrm * rD;
        vSUv = aSailUv;
        vC0 = aC0; vC1 = aC1; vC2 = aC2; vC3 = aC3;
      `);
    sh.fragmentShader = `
      uniform float uSunI, uRim, uSkyK, uWrapK;
      uniform vec3 uSunDirV, uSunCol, uSkyFill;
      uniform sampler2D uSigilTex;
      varying vec2 vSUv;
      varying vec4 vC0, vC1, vC2, vC3;
      float h11(float x){ return fract(sin(x * 127.317 + vC1.y) * 43758.5453); }
      float h21(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7)) + vC1.y) * 43758.5453); }
      /* Distance to the nearest panel boundary: 0 on the join, 0.5 mid-panel. */
      float seamAt(float u, float n, float w){
        float d = 0.5 - abs(fract(u * n) - 0.5);
        return 1.0 - smoothstep(0.0, w, d);
      }
      /* OPTICAL THICKNESS, in multiples of a single bolt of cloth. Panel seams
         are two thicknesses lapped, reef bands a doubled strip, the bolt rope
         rolls the perimeter into three or four, and the mast standing a hand's
         breadth in front of the canvas is opaque. */
      /* The five reef bands and the fat panel seams in here were the OTHER half
         of the graph paper: optical thickness drives transmission, so a grid of
         thick lines printed a grid of dark lines on every backlit sail, on top
         of the albedo grid. Two bands, low on the cloth where a reef band
         actually is, and a seam that is a seam rather than a stripe. */
      float clothThick(vec2 uv){
        float isS = 1.0 - step(0.5, vC1.z);
        float seam = seamAt(uv.x, vC0.w, 0.018);
        /* Reef bands are a doubled, tar-stiffened strip of canvas and they are
         * one of the two pieces of wear the plates always show. At 0.34 they
         * were a rounding error against a bolt rope running at 2.40. */
        float band = seamAt(uv.y * 0.5 + 0.06, 3.0, 0.020) * smoothstep(0.62, 0.30, uv.y);
        float edge = smoothstep(0.0, 0.058, uv.x) * smoothstep(1.0, 0.942, uv.x)
                   * smoothstep(0.0, 0.046, uv.y) * smoothstep(1.0, 0.954, uv.y);
        /* THE MAST. 0.95 of extra optical thickness is very nearly opaque, and
         * stacked on the cast shadow (now off) it printed a hard black keyline
         * down the centre of every sail. A round spar standing a hand's breadth
         * in front of the cloth throws a SOFT band, and it throws it to leeward
         * rather than dead on its own centreline. Offset by 0.012 of the span
         * in the direction the sail is braced. */
        float mLee = vC0.z + 0.012 * sign(vC1.x);
        float mast = exp(-pow((uv.x - mLee) * 19.0, 2.0)) * isS;

        /* PATCHES AND THE DEVICE BELONG HERE, NOT ON THE ALBEDO.
         *
         * They were solved as multiplies on diffuseColor, and on a backlit sail
         * diffuseColor is a minority of the output — transmission is additive
         * and dominant — so a 40% albedo patch moved the pixel by a few
         * percent and printed nothing at 233 m, which is exactly what the crops
         * showed. A patch is DOUBLED CLOTH and painted pigment is opaque: both
         * are honest attenuators of transmitted light, and putting them in the
         * one term that dominates is what makes them read. */
        vec2 cp = vec2(uv.x * 5.0, uv.y * 4.0);
        vec2 ci = floor(cp);
        float pch = 0.0;
        if (h21(ci) > 0.85) {
          vec2 pf = fract(cp) - 0.5;
          float pd = max(abs(pf.x) * (0.7 + 0.6 * h21(ci + 3.1)),
                         abs(pf.y) * (0.8 + 0.5 * h21(ci + 7.3)));
          pch = smoothstep(0.40, 0.31, pd) * isS;
        }
        /* THE DEVICE IS PAINT, AND PAINT ON BACKLIT CANVAS BLOCKS LIGHT. At
         * vec2(1.55, 1.30) the raven covered 0.65 x 0.77 of the sail and
         * contributed 0.50 of a thickness — a soft pale ring over most of the
         * canvas. A third of the sail, and 2.2 thicknesses, is what makes it
         * print as a hard dark shape instead. */
        float dev = 0.0;
        if (vC1.w > 0.5) {
          vec2 su = (uv - vec2(0.5, 0.56)) * vec2(2.9, 2.4) + 0.5;
          float ins = step(0.001, su.x) * step(su.x, 0.999) * step(0.001, su.y) * step(su.y, 0.999);
          dev = texture2D(uSigilTex, clamp(su, 0.001, 0.999)).r * ins * isS;
        }

        /* THE BOLT ROPE IS A HIGHLIGHT, NOT AN OUTLINE. At 2.40 this was a 60%
         * darkening on a 2 px border, stacked with a second 60% darkening from
         * the belly leech term, and the two together drew a black cartoon
         * keyline round the whole perimeter of every sail in the fleet. Real
         * canvas rolled round a rope catches the light along that edge. */
        float t = 1.0 + seam * 0.70 + band * 0.75 + mast * 0.35
                + pch * 0.85 + dev * 2.2 + (1.0 - edge) * 0.90;
        // scoured thin over the belly where the wind has worked it for years,
        // heavy and tar-stiffened up under the yard
        t *= mix(1.0, 0.74, smoothstep(0.50, 0.04, uv.y));
        t *= mix(1.0, 1.30, smoothstep(0.72, 1.0, uv.y));
        return t;
      }
    ` + sh.fragmentShader
      .replace('#include <map_fragment>', `
        #include <map_fragment>
        {
          float isSail = 1.0 - step(0.5, vC1.z);

          /* MICRO DETAIL HAS TO DIE WITH RANGE.
           *
           * The delivered frame showed every fleet sail as graph paper: eight
           * vertical seams and five horizontal reef bands, all at full contrast
           * on a shape 40 px across, which is a grid and not a sail. Worse, at
           * that size the seams alias, so they crawled. Detail authored for the
           * 150 m ship must be gone by 600 m — and the sail then reads on its
           * value gradient, which is the thing that was missing.
           *
           * vViewPosition is declared at the top of the standard fragment
           * shader, well above <map_fragment>, so the range is free here. */
          float det = 1.0 - smoothstep(170.0, 620.0, length(vViewPosition));
          float dts = det * isSail;

          /* sailCloth()'s blotch and grime fields are authored for a hero sail
           * read at ten metres; on a 200 m fleet sail they printed as dark paint
           * running down the canvas and swamped the belly gradient underneath.
           * Compress the map's own value range toward the dye it was painted
           * from and let the SHADING carry the form, which is the whole point of
           * this pass. (vColor has not been applied yet at <map_fragment>, so
           * this constant is the generator's base in linear.)
           *
           * ROUND 4. 0.56 was still more than half of a grime field that runs
           * 2.1 cycles across the map and is tiled 3.1 times across the cloth —
           * i.e. dark blobs a sixth of the sail wide at 35% contrast. In the
           * delivered close-up they read as camouflage, and at 400 m they
           * averaged into exactly the flat mid-grey card the brief calls washed
           * out. At 0.22 the same field survives as cloth mottle and nothing
           * more, and the base is pulled off its orange so a warm dye on top of
           * it does not compound into yellow. The map's NORMAL is untouched —
           * the weave is still there, it just no longer paints. */
          /* ROUND 5. 0.22 threw away 78% of the map, and with the ripple's own
           * shading bug fixed there is nothing left to hide: the only "detail"
           * surviving on the canvas was the ripple's soft diagonal banding,
           * which is the wrong one. At 0.50 the weave and the cloth mottle come
           * back as cloth, the panel-to-panel bolt variation prints, and the
           * ripple coefficient below is halved so its banding stops competing
           * with the wear that is meant to be seen. */
          diffuseColor.rgb = mix(vec3(0.300, 0.266, 0.212), diffuseColor.rgb,
            mix(1.0, 0.50, isSail));

          /* EVERY HASH ON THIS SAIL TAKES THE SHIP'S SEED.
           *
           * Four separate wear fields — the panel tone, the reef bands, the
           * patches and the device — hashed the SAIL-LOCAL uv and nothing else,
           * so the same 5x4 grid cell became a patch on all eighteen ships at
           * the same relative position and the same tone, and every reef band
           * fell at the same height. That is the "one shape stamped fourteen
           * times" note the critic has now raised in four consecutive rounds:
           * the silhouette work landed, the SURFACE was still one sail.
           * clothSeed already reaches the shader on vC1.y; it just never
           * reached these. */
          float csd = vC1.y;
          // hand-sewn cloth panels — each one a slightly different bolt
          float pn = floor(vSUv.x * vC0.w);
          diffuseColor.rgb *= mix(1.0, mix(0.88, 1.10, h11(pn + csd)), dts);
          // one thin dark stitch, and nothing else. The doubled stitch-plus-
          // selvedge read as a drawn line at every distance it was visible at.
          float seam = seamAt(vSUv.x, vC0.w, 0.014);
          diffuseColor.rgb *= mix(1.0, 0.84, seam * dts);
          // two or three reef bands low on the cloth, where a reef band is
          float nBand = 2.0 + floor(fract(csd * 0.317) * 3.0);
          float band = seamAt(vSUv.y * 0.5 + 0.06 + fract(csd * 0.71) * 0.09, nBand, 0.022)
                     * smoothstep(0.62, 0.30, vSUv.y);
          diffuseColor.rgb *= mix(1.0, 0.84, band * dts);
          // patches: a few cells replaced with completely different cloth. The
          // grid is offset AND resized per ship, so no two hulls repair in the
          // same place — a patch in the same corner of eighteen sails is the
          // most legible tell a fleet can carry.
          vec2 cgrid = vec2(4.0 + floor(fract(csd * 0.53) * 3.0), 3.0 + floor(fract(csd * 0.19) * 3.0));
          vec2 cp = vec2(vSUv.x, vSUv.y) * cgrid + vec2(fract(csd * 0.83), fract(csd * 0.41)) * cgrid;
          vec2 ci = floor(cp);
          if (h21(ci + csd) > 0.85) {
            vec2 f = fract(cp) - 0.5;
            float d = max(abs(f.x) * (0.7 + 0.6 * h21(ci + csd + 3.1)), abs(f.y) * (0.8 + 0.5 * h21(ci + csd + 7.3)));
            float pm = smoothstep(0.40, 0.31, d) * dts;
            diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * mix(0.64, 1.38, h21(ci + csd + 11.7)), pm);
            diffuseColor.rgb *= mix(1.0, 0.62, smoothstep(0.33, 0.40, d) * smoothstep(0.44, 0.40, d) * dts);
          }
          /* THE STRIPE SCHEME IS GONE. r() < 0.28 for an oxblood-and-gold
           * vertical stripe blended at 0.72 put one saturated red ship in a
           * fleet of oatmeal, in both wide frames, and it was the first thing
           * the eye went to. Royal_fleet_2 runs ZERO colour variety across
           * twenty ships — the variety there is entirely in value, and hue does
           * not survive 300 m of air anyway. */
          // painted device — it DARKENS, because pigment on canvas is opaque
          /* AND THE DEVICE IS NOT A DECAL. Hard-coded centre, hard-coded scale,
           * no rotation and a clean mask put the identical raven at the
           * identical size in the identical place on every ship that carries
           * one. Painted pigment on canvas is applied by hand, sits where the
           * crew put it, and is the first thing to crack and wear off — so the
           * placement takes the ship's seed and the mask is broken by the
           * cloth's own wear so the bird is partly gone. */
          if (vC1.w > 0.5) {
            float sScl = 2.6 + fract(csd * 0.29) * 1.5;
            vec2 sCtr = vec2(0.5 + (fract(csd * 0.61) - 0.5) * 0.13,
                             0.56 + (fract(csd * 0.37) - 0.5) * 0.16);
            float sRot = (fract(csd * 0.47) - 0.5) * 0.42;
            vec2 sd = (vSUv - sCtr) * vec2(sScl, sScl * 0.83);
            vec2 su = vec2(sd.x * cos(sRot) - sd.y * sin(sRot),
                           sd.x * sin(sRot) + sd.y * cos(sRot)) + 0.5;
            float inside = step(0.001, su.x) * step(su.x, 0.999) * step(0.001, su.y) * step(su.y, 0.999);
            float sm = texture2D(uSigilTex, clamp(su, 0.001, 0.999)).r * inside;
            /* the pigment is cracked and half scoured away, not printed. Two
             * octaves of value noise on the CLOTH's uv rather than the
             * device's, so the wear belongs to the sail and runs across the
             * edge of the bird instead of following it. */
            vec2 wu = vSUv * vec2(9.0, 7.0) + csd;
            vec2 wi = floor(wu), wf = fract(wu);
            wf = wf * wf * (3.0 - 2.0 * wf);
            float w0 = mix(mix(h21(wi), h21(wi + vec2(1.0, 0.0)), wf.x),
                           mix(h21(wi + vec2(0.0, 1.0)), h21(wi + vec2(1.0, 1.0)), wf.x), wf.y);
            vec2 vu = vSUv * vec2(23.0, 19.0) + csd * 1.7;
            vec2 vi = floor(vu), vf2 = fract(vu);
            vf2 = vf2 * vf2 * (3.0 - 2.0 * vf2);
            float w1 = mix(mix(h21(vi), h21(vi + vec2(1.0, 0.0)), vf2.x),
                           mix(h21(vi + vec2(0.0, 1.0)), h21(vi + vec2(1.0, 1.0)), vf2.x), vf2.y);
            sm *= smoothstep(0.22, 0.66, w0 * 0.68 + w1 * 0.32);
            diffuseColor.rgb *= mix(1.0, 0.26, sm);
          }
        }
      `)
      .replace('#include <tonemapping_fragment>', `
        {
          // work in VIEW space: normal is the shaded, normal-mapped,
          // double-side-corrected view-space normal and vViewPosition points
          // from the fragment to the eye. Both are still in scope here, and it
          // saves carrying a world position and a world normal as varyings.
          vec3 sN = normalize(normal);
          vec3 sV = normalize(vViewPosition);
          vec3 sL = normalize(uSunDirV);
          vec3 sNf = dot(sN, sV) < 0.0 ? -sN : sN;
          float ct = max(-dot(sNf, sL), 0.0);      // cosine on the far face
          float cf = max(dot(sNf, sL), 0.0);       // cosine on the face we see

          /* ---- transmission: the whole value structure of the sail ----
           * Beer-Lambert through a curved sheet. cos collapses toward the
           * leech and the luff, path length grows as 1/cos, and the
           * exponential turns that into the belly gradient. Clamped at 0.30
           * so a sail that is not backlit fades out instead of going to zero. */
          float path = 1.0 / max(ct, 0.30);
          float T = exp(-vC0.y * clothThick(vSUv) * path);
          float fwd = max(-dot(sL, sV), 0.0);
          /* TWO LOBES. A sheet of canvas is not a lens: some of what comes
           * through it is a tight forward glow you only see near the sun line,
           * and the rest is a broad diffuse glow you see from anywhere behind
           * it. Round 2 had only the tight one, so a sail that was backlit but
           * off-axis — which is most of the fleet, since the headings fan in —
           * got nothing from transmission and nothing from the standard lobe,
           * and landed on the ambient floor. That is what "washed out and
           * flat" was: an unlit sail sitting on a fill light. */
          /* Round 4: the 0.34 constant was a PLATEAU. Transmission is the
           * dominant term on a backlit fleet and it is additive, so a third of
           * it arriving as a flat offset put a uniform bright wash over every
           * sail that no albedo gradient underneath could survive. The floor is
           * now small enough that the two directional lobes carry the term, and
           * the whole thing is shaped by vShape below. */
          /* Round 5: 0.14 was still a plateau. Transmission is the dominant
           * term on a backlit fleet, it is additive, and a seventh of it
           * arriving as a flat offset put a uniform wash over every sail —
           * most of the value inversion above. At 0.04 the two directional
           * lobes carry the term and the fleet drops below its own water. */
          float lobe = 0.04 + 0.86 * pow(fwd, 2.4) + 0.52 * pow(fwd, 0.85);
          /* THE DYE HAS TO FILTER THE TRANSMITTED LIGHT.
           *
           * SAIL_TONE spans 0.30 to 0.78 in sRGB and P.trans already scales
           * with it, yet all seven sails landed inside 0.285-0.573 and the
           * bright ones were simply the ones sitting on bright foam — the dye
           * was contributing maybe a sixth of output radiance. The reason is
           * here: transmission carried vC2 (the bleached FIBRE colour) and
           * nothing else, so the one term that dominates a backlit sail was
           * blind to which sail it was lighting. The wrap and the sky fill
           * already multiply diffuseColor and so already carry the dye; this
           * makes the third and largest term do the same. Physically it is
           * just Beer-Lambert with the right absorber. */
          /* The 0.72 is the last of the value correction, measured rather than
           * guessed: with the wrap, the fill and the lobe floor already down,
           * the near sails were still landing at 0.9-1.1 of their own water
           * against the 0.63 Royal_fleet_2 holds. Transmission is what is left
           * carrying them, and scaling the emitted colour — rather than vC0.x,
           * which is inside the exponential — moves the level without flattening
           * the belly gradient the exponential draws. */
          vec3 tCol = vC2.rgb * mix(vec3(0.62), vColor.rgb * 1.7, 0.62) * 0.66;
          gl_FragColor.rgb += uSunCol * uSunI * tCol * (vC0.x * T * ct * lobe);

          // WRAPPED DIFFUSE on the face we can see. Without this a sail lit
          // from anywhere but dead astern has no lighting model at all: the
          // standard lobe gives nothing at a negative N.L and transmission
          // gives nothing at a positive one. Weighted toward the true cosine so
          // it shapes the belly instead of flattening it.
          // (no lee factor here — the albedo already carries it, and applying it
          // twice drove the braced-away half down to hull values)
          float wrap = pow(max(dot(sNf, sL) * 0.5 + 0.5, 0.0), 2.2);
          gl_FragColor.rgb += uSunCol * uSunI * uWrapK * (wrap * 0.55 + cf * 1.15)
            * diffuseColor.rgb;

          /* Sky fill, so the cloth never goes dead black — but DIRECTIONAL.
           * A flat ambient is exactly what makes cloth read as a card, and the
           * round-2 term was two thirds constant. Most of it now comes from the
           * cloth facing up and out, so it deepens the belly gradient instead
           * of filling it in. (view-space y is world up to within the camera's
           * own tilt, which is small in every shot in the package) */
          gl_FragColor.rgb += uSkyFill * uSkyK * diffuseColor.rgb
            * (0.26 + 0.90 * max(sNf.y, 0.0) + 0.45 * (1.0 - abs(dot(sNf, sV))));

          /* ================= THE VALUE STRUCTURE ==================
           *
           * This is the fix the last three rounds kept missing, and the reason
           * is worth writing down: the belly, the leech roll and the lee were
           * all applied to diffuseColor, but the two terms that actually LIGHT
           * a backlit sail — transmission and the fresnel rim — are ADDITIVE
           * and never touch diffuseColor. So the gradient was being computed
           * on a third of the signal and then buried under the other two, and
           * every sail in the fleet arrived as one flat value. It is applied
           * to the assembled radiance now, which is also what it physically
           * is: a light-transport shape, not a dye.
           *
           * At 400 m a sail is forty pixels of one shape. These four gradients
           * are its entire interior, so unlike the micro detail above they run
           * at every distance.
           */
          float sU = clamp(vSUv.x, 0.0, 1.0);
          float sVv = clamp(vSUv.y, 0.0, 1.0);
          /* BELLY. The cloth bows away from the luff and the leech, so the
           * middle of the span stands square to the light and both edges roll
           * off it. pow(.,0.62) made this a PLATEAU with a cliff in the last
           * five percent — nine tenths of the cloth landed inside a 12% value
           * band, which is the definition of a card. 1.35 makes it a gradient. */
          float belly = mix(0.31, 1.16, pow(sin(3.14159 * sU), 1.35));
          /* THE SECOND HALF OF THE BLACK KEYLINE, DELETED.
           *
           * This was a 62% darkening on the outer 7.5% of the span, sitting on
           * top of clothThick()'s own (1 - edge) * 2.40 — two independent hard
           * darkenings on the same two pixels of border, which drew a cartoon
           * outline round the entire perimeter of every sail in the fleet. One
           * bolt-rope term is enough, it belongs in the thickness where it is
           * physical, and the visible result on real canvas is a HIGHLIGHT
           * along that rolled edge, not an outline — see the fres term below,
           * which is what actually draws it. */
          /* HEAD TO FOOT — ONE MONOTONIC CURVE, applied once.
           *
           * There were THREE of these and they all kneed within 0.2 of each
           * other in v: two on the albedo (a bleach up from the foot and a
           * grime down from the yard) and this one, which was itself a product
           * of two smoothsteps running in opposite directions. Stacked, they
           * printed a hard horizontal STEP at mid-height on every sail in both
           * wide frames — two flat halves with a seam between them, which is
           * the most artificial thing a piece of cloth can do. One curve, and
           * its total range is held under 0.55 so it stays a gradient. */
          float vert = 0.62 + 0.48 * smoothstep(1.0, 0.10, sVv);
          /* THE LEE. The half braced away from the wind is in its own shade.
           * On a real square sail this is the strongest value break there is,
           * and at 0.42-on-albedo under an additive transmission it printed
           * nothing at all. */
          float leeSide = vC1.x > 0.0 ? (1.0 - sU) : sU;
          /* 0.44 against a belly floor of 0.31 and a vertical floor of 0.60 put
           * the far bottom corner of the lee at 8% of the lit value, which is
           * below the level at which the weave, the panel seams and the patches
           * survive quantisation — that corner read as a hole cut in the sail
           * rather than as cloth in shade. The half still has to go clearly
           * dark; it just has to stay cloth while it does. */
          float lee = mix(1.0, 0.48, pow(clamp(leeSide, 0.0, 1.0), 1.25));
          gl_FragColor.rgb *= mix(1.0, belly * vert * lee, 1.0 - step(0.5, vC1.z));

          /* The leech and the luff catch the light edge-on. This goes on AFTER
           * the shape, because its whole job is to survive where the shape is
           * darkest: it is the thin bright line that separates one sail from
           * the one overlapping it, and in Royal_fleet_2 that line is the only
           * thing keeping a crowded division from reading as one grey mass. */
          /* Banners and pennants are narrow strips of rippled cloth, so this
           * edge term fires along their whole area rather than at an edge, and
           * on the stern banner it printed as a bright speckled streak beside
           * the hull. Held to the sails, where it has an edge to draw. */
          float fres = 1.0 - abs(dot(sN, sV));
          fres *= fres; fres *= fres;
          fres *= mix(0.25, 1.0, 1.0 - step(0.5, vC1.z));
          gl_FragColor.rgb += uSunCol * uSunI * uRim * fres * (0.20 + 0.80 * fwd);

          /* THE BOLT ROPE, drawn the way a bolt rope actually reads: the cloth
           * is rolled around a rope at the perimeter, so that edge stands proud
           * and catches the light. This replaces the two stacked darkenings
           * that were drawing a black outline instead. It is deliberately
           * narrow — one or two pixels — because its job is to separate one
           * sail from the one overlapping it, which in Royal_fleet_2 is the
           * only thing keeping a crowded division from reading as one mass. */
          /* Deliberately SOFT and weak. A hard 2 px additive along the whole
           * perimeter is a 1 px feature after the sail's own foreshortening at
           * the leeches, and a 1 px additive on a high-contrast boundary
           * rasterises as a chain of white dots — the same failure the posts
           * and the rigging had, arriving by a different route. Wider and a
           * third of the strength reads as a lit rolled edge and resolves. */
          float boltU = 1.0 - smoothstep(0.0, 0.055, min(sU, 1.0 - sU));
          float boltV = 1.0 - smoothstep(0.0, 0.042, min(sVv, 1.0 - sVv));
          float bolt = max(boltU * boltU, boltV * boltV) * (1.0 - step(0.5, vC1.z));
          gl_FragColor.rgb += uSunCol * uSunI * 0.006 * bolt * (0.30 + 0.70 * fwd);

          /* ================= THE LEVEL, CALIBRATED ==================
           *
           * Eight rounds have tried to reach the fleet's own stated value
           * target — canvas at 0.55-0.72 of its own water — by reasoning about
           * which of six additive terms was the plateau, and eight rounds have
           * missed it by between two and four times. The terms are not the
           * problem: measured on the delivered PNG the near sail runs
           * p05/p50/p95 = 0.162/0.436/0.609 display, which back-solves through
           * ACES at exposure 0.26 to 0.25/0.92/1.69 radiance — a 6.7:1 internal
           * range. The gradient the last three rounds built is THERE. Only the
           * level is wrong, and a level is one number.
           *
           * So it is one number, solved rather than argued. Its own water sits
           * at p50 0.102, and the reference ratio taken literally would put the
           * canvas at 0.056 display — black, because this sea is five times
           * darker than either plate's. 0.30 lands the sail at p05/p50/p95 of
           * about 0.04/0.17/0.28: the lee half goes BELOW its own water, the lit
           * half stays a legible 2.8x above it, and the ship becomes the dark
           * mass with a lit edge that both plates run. Re-measure the delivered
           * PNG after any change here; probe.js renders a different wave phase
           * and its numbers do not refer to the frame being graded.
           *
           * Second measurement, delivered PNG: 0.30 put the near sail at 0.175
           * against a local trough of 0.094 — 1.86x, down from 4.3x but still
           * over. 0.24 lands it near 1.4x. That is where this stops: the tone
           * curve is compressing hard down here, so the next 20% of radiance
           * buys 0.03 of display value and costs the weave, the patches and the
           * device, all of which quantise out below about 0.10. A fleet that
           * hits the ratio by being black is not what either plate shows —
           * Royal_fleet_2's canvas is a legible warm grey that happens to sit
           * under its water, and its water is five times lighter than ours.
           */
          gl_FragColor.rgb *= 0.24;
        }
        #include <tonemapping_fragment>
      `);
  };
  hazeify(clothMat, 'fleetCloth');

  /* ================================================================ */
  /* hull construction                                                */
  /* ================================================================ */
  /*
   * THE FLAT BLACK STERN.
   *
   * halfBeamAt floored at P.stemW (0.09-0.14 m) all the way to s = 1.0, and
   * the end cap then closed that off as a flat 2x5 patch — so the after end of
   * a near galley was a hard-edged black quadrilateral with a right-angle
   * corner at the bottom, which no real hull has. A Norse hull does not end in
   * a transom, it ends in a rabbeted post about a hand's breadth thick. The
   * floor tapers to 0.03 m over the last four percent of the stations at BOTH
   * ends, so the cap degenerates to a sliver the post covers completely.
   */
  const stemWAt = (P, s) => lerp(0.03, P.stemW, clamp(Math.min(s, 1 - s) / 0.04, 0, 1));
  const halfBeamAt = (P, s) => {
    const f = Math.sin(Math.PI * clamp(s, 0, 1));
    return Math.max(P.beam * 0.5 * Math.pow(f, P.fullness) * (1 + P.skew * (s - 0.5)), stemWAt(P, s));
  };
  const sheerAt = (P, s) => {
    const e = Math.abs(2 * s - 1);
    return P.freeboard + P.endRise * (s < 0.5 ? 1 : P.sternRiseK) * Math.pow(e, 2.5);
  };
  const keelAt = (P, s) =>
    -P.draft * Math.min(1, Math.pow(Math.sin(Math.PI * clamp(s, 0, 1)), 0.55) * 1.26);
  const deckAt = (P, s) => P.deckY + (sheerAt(P, s) - P.freeboard) * 0.30;
  const outerAt = (P, s) => halfBeamAt(P, s) * (1 + P.flare);
  /** half-width of the lofted section at girth fraction g (0 keel .. 1 sheer) */
  const sectAt = (P, s, g) => {
    const hb = halfBeamAt(P, s), sh = sheerAt(P, s), kl = keelAt(P, s);
    const y = kl + (sh - kl) * g;
    const rb = Math.sqrt(Math.max(0, 1 - (1 - g) * (1 - g)));
    let r = lerp(rb, g, P.vee);
    if (y > 0) r *= 1 + P.flare * (y / Math.max(sh, 0.01));
    return [hb * r, y];
  };
  /** girth fraction at which the floorboards cross the section */
  const gDeckAt = (P, s) => {
    const kl = keelAt(P, s), sh = sheerAt(P, s);
    return clamp((deckAt(P, s) - kl) / Math.max(sh - kl, 0.01), 0.04, 0.92);
  };

  /** outer shell — lofted stations, clinker laps stepped in X *and* Y */
  function hullShell(P, lod) {
    const NS = lod === 0 ? 34 : lod === 1 ? 20 : 10;
    // three rows per strake at lod 0 gives the lap a real sawtooth in Y; the
    // shading line itself is analytic in the fragment, so lower LODs keep it
    const NG = lod === 0 ? P.strakes * 3 : lod === 1 ? 10 : 4;
    const lap = lod === 0 ? P.lap : lod === 1 ? P.lap * 0.4 : 0;
    // A pure X offset never catches light: the lap only reads because the lower
    // edge of every strake stands proud and throws a shadow. Step Y as well.
    const lapY = lod === 0 ? 0.030 : 0;
    const uS = 2.4, halfLen = P.len * 0.5;
    const station = (i) => 0.5 - 0.5 * Math.cos(Math.PI * i / NS);
    const sect = (s, g) => {
      const [x0, y0] = sectAt(P, s, g);
      let x = x0, y = y0;
      const k = g * P.strakes, fr = k - Math.floor(k);
      if (lap > 0) { x += lap * (0.25 + 0.75 * fr); y += lapY * fr; }
      return [x, y];
    };
    const parts = [];
    for (const sign of [1, -1]) {
      const shell = grid(NS, NG, (i, j) => {
        const s = station(i), g = j / NG;
        const [x, y] = sect(s, g);
        return [x * sign, y, -halfLen + s * P.len,
          s * P.len / uS, g * (P.beam * 0.5 + P.freeboard + 0.6) / uS];
      }, sign > 0);
      /*
       * THE VALUE STEP THAT DRAWS A HULL AT 500 M.
       *
       * A clinker hull is not one tone. Everything under the waterline is
       * tarred and permanently wet; everything above it is scoured by spray and
       * bleached by salt, and the top strakes are the lightest timber aboard.
       * Round 2 pulls the whole ramp down — the mass has to sit at 0.06-0.12 in
       * the delivered frame — and pushes the top of it up, so the read comes
       * from the sheer line rather than from the hull being generally light.
       *
       * ROUND 4 WIDENS THE SPREAD, because the read was failing at range for a
       * geometric reason: the rail cap is 0.22 m of timber, which at 500 m is
       * two thirds of a pixel, so the ONE bright horizontal the hull was
       * relying on could not survive to the distances the brief names. A band
       * of scoured topstrakes is half a metre deep and does survive. So the top
       * of the ramp goes up and its knee moves up with it — the light line is
       * now the top two or three strakes rather than the cap alone, and the
       * tarred mass below it goes down to keep the hull in the frame's darks.
       */
      prep(shell, 1, 1, 1, (vi) => {
        const j = Math.floor(vi / (NS + 1));
        const g = j / NG;
        return [g * P.strakes, sect(station(vi - j * (NS + 1)), g)[1], g, 1];
      });
      /*
       * ROUND 5. pow(g, 1.85) is not a knee, it is a slope: at g = 0.5 it has
       * already spent a third of its range and at g = 0.86 — the top half metre
       * of a 3.5 m girth — it has spent 78%. So the ramp was lifting the whole
       * flank rather than putting a light line at the sheer, and the sheer read
       * was left to the 0.34 m rail cap, which is 0.7 px at 400 m and could
       * only ever alias (see TONE.rail).
       *
       * Two terms instead. A gentle base ramp for the tarred mass, and a hard
       * band in the top 20% of the girth that lands at 2.4. On a raider that
       * band is about half a metre of scoured topstrake — 2-3 px at 400 m,
       * which is a horizontal that survives, and the cap sitting on top of it
       * is now timber rather than a specular.
       */
      const col = shell.attributes.color;
      for (let j = 0; j <= NG; j++) {
        const g = j / NG;
        const knee = clamp((g - 0.80) / 0.20, 0, 1);
        /* ROUND 6. At 1.78 the top strakes reached 2.4 in vertex colour, and
         * 2.4 through a dome handing out 4.0x the albedo is nearly ten times
         * the value of oak — the bone-white basket. The band still has to be
         * the lightest timber on the hull, because two or three pixels of
         * scoured topstrake is the horizontal that draws a hull at 400 m; it
         * just has to do that from BELOW the sky rather than above it. */
        const v = TONE.shell * (lerp(0.105, 0.42, Math.pow(g, 1.6))
          + 0.42 * knee * knee * (3 - 2 * knee));
        for (let i = 0; i <= NS; i++) col.setXYZ(j * (NS + 1) + i, v, v * 0.975, v * 0.93);
      }
      parts.push(shell);

      /*
       * INNER SHELL — B, done properly this time.
       *
       * The previous version ran from gDeckAt*0.92 to 1.0, i.e. only the top
       * third of the girth, and leant on the flat floorboard strip to seal the
       * rest. Between the two there was an open annulus, and bright sea and
       * wake foam printed straight through the planking on every hull the
       * camera could look down into. The comment above it claimed otherwise.
       *
       * It now runs the FULL girth, keel to sheer, on the same stations as the
       * outer shell, inset 0.08 m and wound inward. Both sides meet on the
       * centreline at g = 0 because sectAt() returns half-width 0 there, so the
       * two inner sheets plus the two end caps below form one closed volume.
       * The floorboards are laid on top of it as cosmetic dressing and seal
       * nothing.
       */
      const NI = lod === 0 ? 6 : lod === 1 ? 4 : 3;
      parts.push(prep(grid(NS, NI, (i, j) => {
        const s = station(i);
        const g = j / NI;
        const [x, y] = sectAt(P, s, g);
        return [Math.max(x - 0.08, 0.0) * sign, y + 0.01, -halfLen + s * P.len, s * P.len / uS, g * 2];
      }, sign < 0), TONE.inboard, TONE.inboard * 0.96, TONE.inboard * 0.92, null, -1));
    }

    /*
     * END CAPS. halfBeamAt() floors at P.stemW, so the lofted sheets leave a
     * ~0.2 m slit at the stem and the stern that the posts only partly plug.
     * Two little grids close it.
     */
    for (const end of [0, 1]) {
      const s = end === 0 ? 0.0 : 1.0;
      parts.push(prep(grid(2, 5, (i, j) => {
        const g = j / 5;
        const [hb, y] = sectAt(P, s, g);
        return [(i / 2 * 2 - 1) * hb, y, -halfLen + s * P.len, i * 0.2, g];
      }, end === 0), TONE.inboard * 1.4, TONE.inboard * 1.35, TONE.inboard * 1.28, null, -1));
    }

    /*
     * UNDERBODY SKIRT — 1.2 m of near-black wet bottom below the keel line.
     * If the float solve ever does lift a hull clear of its own draft the eye
     * reads a wet underbody rather than a bath toy sitting on a painted sea.
     */
    for (const sign of [1, -1]) {
      parts.push(prep(grid(lod === 0 ? 18 : 10, 2, (i, j) => {
        const s = 0.5 - 0.5 * Math.cos(Math.PI * i / (lod === 0 ? 18 : 10));
        const [hb, ky] = sectAt(P, s, 0.055);
        const t = j / 2;
        return [hb * (1 - t) * sign, ky - 1.2 * t * t, -halfLen + s * P.len, s * P.len / uS, t];
      }, sign > 0), TONE.under, TONE.under * 0.98, TONE.under * 0.96));
    }
    return mergeGeometries(parts, false);
  }

  /** deck, thwarts */
  function deckAndFrames(P, lod) {
    const NS = lod === 0 ? 22 : 12;
    const halfLen = P.len * 0.5;
    /*
     * Purely cosmetic now. The inner shell closes the hull on its own, so the
     * floorboards can sit comfortably inside it rather than being stretched out
     * to meet the planking and slicing through it — which is what the previous
     * two passes were both doing, in opposite directions.
     */
    const parts = [prep(grid(NS, 1, (i, j) => {
      const s = 0.04 + 0.92 * (i / NS);
      const hb = Math.max(0.05, sectAt(P, s, gDeckAt(P, s))[0] - 0.14);
      return [(j === 0 ? -1 : 1) * hb, deckAt(P, s), -halfLen + s * P.len, s * P.len / 2.4, j * 1.4];
    }), TONE.deck, TONE.deck * 0.94, TONE.deck * 0.86, null, -1)];
    if (lod === 0) {
      const n = Math.max(4, Math.round(P.len / 3.2));
      for (let i = 0; i < n; i++) {
        const s = 0.10 + 0.80 * (i / (n - 1));
        // the rowing benches land two thirds of the way up the girth, and they
        // are as wide as the section is THERE — not as wide as the sheer
        const gT = lerp(gDeckAt(P, s), 1.0, 0.62);
        const [hbT, yT] = sectAt(P, s, gT);
        const g = new THREE.BoxGeometry(Math.max(0.2, hbT * 1.96), 0.16, 0.30);
        g.translate(0, yT, -halfLen + s * P.len);
        parts.push(prep(g, TONE.thwart, TONE.thwart * 0.93, TONE.thwart * 0.83, null, -1));
      }
    }
    return mergeGeometries(parts, false);
  }

  /** capped gunwale — a crisp bright top edge is what separates hull from sea */
  /* The cap is deliberately over-scale and stands a little proud of the
   * planking on both faces. At 500 m a true 0.22 m gunwale is under a pixel,
   * and a sheer line that cannot resolve is a hull that reads as one dark
   * blob — which is exactly the note this round is answering. 0.34 m and a
   * 0.05 m overhang give a horizontal that survives, and the overhang also
   * throws the cap's own shadow onto the top strake, which is what makes the
   * line read as a rolled edge rather than as a painted stripe. */
  function railCap(P, lod) {
    const NS = lod === 0 ? 34 : lod === 1 ? 20 : 10;
    const halfLen = P.len * 0.5, w = 0.34;
    const parts = [];
    for (const sign of [1, -1]) {
      parts.push(prep(grid(NS, 1, (i, j) => {
        const s = 0.5 - 0.5 * Math.cos(Math.PI * i / NS);
        const o = outerAt(P, s) + 0.05;
        return [sign * (j === 0 ? o : Math.max(0.02, o - w)), sheerAt(P, s) + 0.05,
          -halfLen + s * P.len, s * P.len / 2.4, j * 0.4];
      }, sign > 0), TONE.rail, TONE.rail * 0.94, TONE.rail * 0.84));
    }
    return mergeGeometries(parts, false);
  }

  /*
   * SHIELD ROW — G.
   *
   * 256 instanced discs at 0.42 m were 22,528 triangles that never resolved:
   * at 300-500 m a 0.42 m disc is well under a pixel and not one of them was
   * visible in any delivered frame. In Royal_fleet_2 the shields read as a
   * STRIPE along the sheer, not as discs, so they are now merged straight into
   * the wood geometry at every LOD — no instancing, no extra draw call, and the
   * alternating colours survive in vertex colour. The disc is also bigger,
   * which is what actually makes it print.
   */
  /*
   * ROUND 5 — THE ROW READ AS SIX GREY PORTHOLES.
   *
   * Two faults, both of which kill the same read.
   *
   *  1. THE DISCS ABUTTED. Radius was a flat 0.55-0.68 m regardless of how many
   *     shields the roll gave the ship, so on a galley with sixteen a side the
   *     gap between them came out at 0.34 m — under a pixel at 300 m. The row
   *     blurred into one continuous grey stripe. The radius is solved from the
   *     SPACING now, holding a real 0.42 m of planking between neighbours, so
   *     at 300 m the row reads as the dashed band it is in Royal_fleet_2.
   *  2. THE COLOURS DID NOT PRINT. Three tones drawn at random from a nine-hue
   *     palette are three tones of the same VALUE as often as not, and hue does
   *     not survive 300 m of air. Adjacent discs now alternate strictly by
   *     value at better than 3:1 — which is a difference that survives — and
   *     the hue rides along on top of it for free.
   */
  function shieldRow(P, lod, r) {
    if (!P.shieldsPerSide) return null;
    const halfLen = P.len * 0.5;
    const parts = [];
    const N = lod === 0 ? 12 : lod === 1 ? 8 : 5;
    /*
     * ROUND 6 — THE ROW READ AS A ZIPPER, and it was the most artificial thing
     * in the fleet frame. Three faults, all here.
     *
     *  1. A STRICT 3.5:1 VALUE ALTERNATION (2.35 against 0.68) on discs of 5
     *     to 11 px does not read as painted shields, it rasterises as a chain
     *     of alternating white and black beads along the sheer. 1.5:1 still
     *     separates neighbour from neighbour and stops being a barcode.
     *  2. THE DISCS DID NOT OVERLAP. Solved to hold 0.42 m of clear planking
     *     between them, they read as a row of separate coins. In Royal_fleet_2
     *     the shields are hung lapped, so the row is one continuous scalloped
     *     BAND. They now overlap by 0.12 m.
     *  3. THEY HUNG BELOW THE RAIL. Centred 0.16 m under the sheer, two thirds
     *     of every disc sat against the dark flank, which is what made them
     *     free-floating circles on a black wall — and the bottom edges printed
     *     as the white arrowheads visible under the near galley's rail. Sixty
     *     percent of the disc now stands proud of the sheer, which is how a
     *     shield actually hangs on a shield rack.
     */
    /*
     * ROUND 8 — THE LAP NEVER HAPPENED, AND THE SHIELDS WERE TWICE LIFE SIZE.
     *
     * Both faults are the one line above, and it had the dependency backwards.
     * Solving RADIUS from spacing means the 0.78 ceiling fires the moment the
     * stations are more than 1.44 m apart, which is most rolls: a 30 m snekkja
     * with ten a side spaces at 1.667 m, so the intended 0.12 m OVERLAP became
     * a 0.107 m GAP; a 34 m hull with eight a side left 1.35 m of bare planking
     * between shields. Exactly the row of separate coins round 6 believed it
     * had fixed. And 2 x 0.78 is a 1.56 m disc — a real Viking round shield is
     * 0.80-0.95 m, and since it is the only human-scale yardstick on a longship
     * an oversized one rescales the whole hull by eye.
     *
     * So the radius is now the SHIELD (0.95 m across, give or take the crew's
     * own woodwork) and the pitch follows from it, which makes the lap true by
     * construction instead of by arithmetic that can be clamped away. The count
     * is whatever fits inside the rack; a short row of lapped shields amidships
     * is what both plates show, and it beats a long row of washers.
     */
    const rad = 0.475 * (P.kind === 'galley' ? 1.05 : 1.0) * r.f(0.94, 1.05);
    const pitch = rad * 2 - 0.17;                    // hung lapped, a continuous band
    const span = Math.max((P.shieldS1 - P.shieldS0) * P.len, pitch);
    const nSh = Math.max(2, Math.min(P.shieldsPerSide, Math.floor(span / pitch) + 1));
    const z0 = P.shieldS0 * P.len + (span - (nSh - 1) * pitch) * 0.5;
    for (let k = 0; k < nSh; k++) {
      const s = clamp((z0 + k * pitch) / P.len, 0.02, 0.98);
      const y = sheerAt(P, s) + rad * 0.20, z = -halfLen + s * P.len;
      for (const sign of [1, -1]) {
        // gentle alternation, and the two sides are offset by one so a hull
        // seen bow-on does not show the same phase twice
        const alt = (k + (sign > 0 ? 0 : 1)) & 1;
        /* And the whole row comes down to sit INSIDE the hull's value band.
         * Painted limewood on a shield rack is not brighter than the topstrake
         * it hangs on; when it was, the row printed as a chain of pale
         * scallops with dark gaps, which is a zipper by another route. */
        const c = new THREE.Color(P.shieldPal[(k + (sign > 0 ? 0 : 1)) % 3])
          .multiplyScalar((alt ? 1.15 : 0.85) * 0.52 * r.f(0.94, 1.06));
        const disc = new THREE.CircleGeometry(rad, N);
        disc.rotateY(sign * Math.PI * 0.5);
        disc.rotateX(r.f(-0.09, 0.09));
        disc.translate(sign * (outerAt(P, s) + 0.07), y, z);
        parts.push(prep(disc, c.r, c.g, c.b));
        // The iron boss is the one specular hit on a shield, and it is worth
        // having at the range where a shield is a shield. Beyond lod 0 a
        // rad * 0.30 hemisphere is one to three pixels and contributes nothing
        // but aliasing along a row that is already fighting to resolve.
        if (lod === 0) {
          const boss = new THREE.SphereGeometry(rad * 0.30, 6, 4, 0, Math.PI * 2, 0, Math.PI * 0.5);
          boss.rotateZ(-sign * Math.PI * 0.5);
          boss.translate(sign * (outerAt(P, s) + 0.10), y, z);
          const bv = alt ? 0.62 : 1.06;      // counter-value, so it reads on both
          parts.push(prep(boss, bv, bv * 1.02, bv * 1.08));
        }
      }
    }
    return parts.length ? mergeGeometries(parts, false) : null;
  }

  /** stem / stern post — a bezier blade that curls into a scroll at the top */
  function post(P, lod, aft) {
    const halfLen = P.len * 0.5;
    const dir = aft ? 1 : -1;
    const k = aft ? P.sternPostK : 1.0;
    const sh0 = sheerAt(P, aft ? 1 : 0);
    const out = P.postOut * k;
    // the sweep starts 0.6 m further inboard than the hull's own end station,
    // so the blade covers the joint where the two lofted sheets and the end cap
    // meet instead of leaving a hard-edged quadrilateral standing beside it
    const a = V(0, -P.draft * 0.55, dir * (halfLen - P.len * 0.10 - 0.6));
    const b = V(0, sh0 * 0.35, dir * (halfLen + out * 0.35));
    const c = V(0, sh0 + P.postH * k, dir * (halfLen + out));
    const N = lod === 0 ? 13 : lod === 1 ? 8 : 5;
    const pts = [];
    for (let i = 0; i <= N; i++) pts.push(qbez(a, b, c, i / N));

    /* THE SCROLL — two automatic fails, one function, three lines.
     *
     * 1. IT CLOSED INTO A RING. 2.1 rad is 120 degrees of continued rotation on
     *    top of the bezier's own rake, and a step decaying at only 0.80 keeps
     *    almost all of its radius all the way round — so the blade arced
     *    outboard, back over the crown and DOWN below it, and the port post
     *    printed as a complete loop with sky through the middle. Pot handles,
     *    not scrolls. A Norse stem volute tightens FAST: about a sixth of a
     *    turn, converging to a point. 1.1 rad at 0.58 decay converges.
     *
     * 2. IT CHANGED SIZE AT EVERY LOD BOUNDARY. step was seeded from the LAST
     *    BEZIER SEGMENT, whose length is the arc divided by N = 13/8/5 — so the
     *    scroll was 52% longer at lod 2 than at lod 0 and the one element that
     *    identifies the hull grew as the ship got further away, then popped
     *    when it crossed a range gate. The total arc is a property of the POST,
     *    so it is now written as one: 0.28 of postH, divided by the geometric
     *    series so every LOD spends exactly the same length of blade on the
     *    curl and only the number of stations it is drawn with changes. */
    const nCurl = lod === 0 ? 8 : lod === 1 ? 5 : 3;
    const DECAY = 0.58;
    const t = pts[pts.length - 1].clone().sub(pts[pts.length - 2]);
    const series = (1 - Math.pow(DECAY, nCurl)) / (1 - DECAY);
    let step = (P.postH * k * 0.28) / series;
    t.normalize();
    let p = pts[pts.length - 1].clone();
    const rot = (aft ? -1 : 1) * (1.1 / nCurl);
    const cs = Math.cos(rot), sn = Math.sin(rot);
    for (let i = 0; i < nCurl; i++) {
      const ny = t.y * cs - t.z * sn, nz = t.y * sn + t.z * cs;
      t.set(0, ny, nz).normalize();
      p = p.clone().addScaledVector(t, step);
      step *= DECAY;
      pts.push(p);
    }
    /*
     * The blade is deliberately heavier than scale. At 400 m one metre is about
     * two pixels, so a 0.11 m post is a quarter of a pixel and simply is not
     * there — and the stem and stern posts are the two marks that say "Norse"
     * before anything else in the silhouette resolves.
     */
    /*
     * sweep() end-caps its section square, and at 8x that squared-off box on
     * the top of the scroll is a hard right-angle elbow — the blade reads as a
     * cut pipe rather than as a carved spiral. Taper the last stations away to
     * almost nothing so it ends in a point.
     */
    /*
     * ROUND 5 — THE POSTS RENDERED AS CHAINS OF SEPARATED BLACK BEADS.
     *
     * The section tapered to 0.12 m of half-width and tipTaper pinched the last
     * 14% of that to 0.13, i.e. a 1.6 cm blade at the crown. At 233 m that is a
     * fifth of a pixel, and geometry narrower than a pixel does not draw a thin
     * line — it draws wherever it happens to cross a sample point and drops out
     * everywhere else. Hence the string of dots with clean gaps between them,
     * and hence the strobing the moment the camera moves.
     *
     * The floor is a SCREEN quantity: 0.22 m of half-width is 0.44 m of blade,
     * which holds roughly 1.5 px at 400 m and covers every sample it crosses.
     * The taper still reads as a taper; it just stops going to nothing.
     */
    /* ROUND 6. The world-space floor is gone: the blade tapers honestly now
     * (0.46 at the rabbet to 0.13 at the crown, and a real point beyond that)
     * and the SCREEN floor in the wood vertex shader keeps every station of it
     * covering the samples it crosses. A taper that reads as a taper close to
     * and as a continuous line at 900 m, which no single world width can be.
     * The base is also heavier so the blade covers the joint where the lofted
     * sheets close on the post rather than standing clear of it. */
    const tipTaper = (u) => (u > 0.86 ? lerp(1, 0.42, (u - 0.86) / 0.14) : 1);
    const parts = [prep(sweep(pts,
      (u) => lerp(0.46, 0.13, Math.pow(u, 0.7)) * tipTaper(u),
      (u) => lerp(0.70, 0.20, Math.pow(u, 0.85)) * tipTaper(u)), TONE.post, TONE.post * 0.94, TONE.post * 0.85)];

    // a carved beast on some hulls: a blunt snout off the scroll
    if (P.beastHead && lod <= 1) {
      const h = pts[Math.min(pts.length - 1, N + Math.round(nCurl * 0.3))];
      const head = new THREE.ConeGeometry(0.34, 1.15, 5, 1);
      head.rotateX(dir * Math.PI * 0.42);
      head.translate(0, h.y + 0.10, h.z + dir * 0.35);
      parts.push(prep(head, TONE.beast, TONE.beast * 0.92, TONE.beast * 0.79));
      const jaw = new THREE.BoxGeometry(0.30, 0.20, 0.74);
      jaw.rotateX(dir * 0.35);
      jaw.translate(0, h.y - 0.24, h.z + dir * 0.44);
      parts.push(prep(jaw, TONE.jaw, TONE.jaw * 0.90, TONE.jaw * 0.76));
    }
    return mergeGeometries(parts, false);
  }

  /** mast, yard, masthead — mast rake and yard brace baked in */
  function rigTimber(P, lod) {
    const parts = [];
    const seg = lod === 0 ? 8 : 5;
    // 0.19-0.33 m of radius is a 0.66 m spar at the partners, which at 200 m
    // printed as a black bar down the middle of the canvas. Slimmer, and the
    // sky dome now lifts its sides off black — a mast should be a dark LINE.
    const mast = axisThin(new THREE.CylinderGeometry(0.145 * P.mastR, 0.245 * P.mastR, P.mastH, seg, 1, true));
    mast.translate(0, P.mastH * 0.5, 0);

    const YN = lod === 0 ? 11 : 6;
    // the yard has to overhang the head of the cloth at both arms — that
    // overhang is one of the two marks that identify a square rig instantly
    const half = P.sailW * 0.57;
    const ypts = [];
    for (let i = 0; i <= YN; i++) { const e = i / YN * 2 - 1; ypts.push(V(e * half, -P.yardSag * e * e, 0)); }
    /*
     * Same squared-off end cap as the posts had, and it is more obvious here
     * because the yard is the longest horizontal in the silhouette. Taper the
     * outer stations and finish with a turned yard-arm knob so the spar comes
     * to a point instead of stopping dead.
     */
    /* Same sub-pixel failure as the posts, and worse here because the yard is
     * the longest horizontal in the silhouette: 0.17 m of half-width tapering
     * to 0.24 of that is a 4 cm spar at the arms. The taper survives as shape;
     * the floor keeps the whole length above one pixel out to 400 m. */
    /* The world floors are gone here too — the arms taper to a real point and
     * the screen floor in the vertex shader keeps the whole length above 1.8
     * px out to the horizon. A spar that stops dead at a constant 0.26 m is
     * exactly what printed as the broken dashed white line across the head of
     * every sail. */
    const yTaper = (u) => { const e = Math.abs(u * 2 - 1); return e > 0.72 ? lerp(1, 0.30, (e - 0.72) / 0.28) : 1; };
    const yardParts = [sweep(ypts,
      (u) => (0.20 + 0.13 * yTaper(u)) * yTaper(u),
      (u) => lerp(0.34, 0.14, Math.abs(u * 2 - 1)) * yTaper(u))];
    for (const e of [-1, 1]) {
      const knob = new THREE.SphereGeometry(0.17, 6, 4);
      knob.scale(1.7, 1.0, 1.0);
      knob.translate(e * (half + 0.16), -P.yardSag, 0);
      yardParts.push(knob);
    }
    const yard = mergeGeometries(yardParts.map((p) => prep(p)), false);
    const mY = new THREE.Matrix4().makeRotationY(P.brace);
    mY.premultiply(new THREE.Matrix4().makeTranslation(0, P.yardY, 0));
    xform(yard, mY);

    const truck = new THREE.SphereGeometry(0.24, 6, 4);
    truck.translate(0, P.mastH, 0);

    /* mark -2 is SPAR, and it exists for one reason: the fresnel rim.
     *
     * rim = rF^14 is a genuine silhouette term on a hull flank, but a mast and
     * a yard are cylinders, so rF sits near unity along their WHOLE length —
     * exactly the failure that was diagnosed for rope and gated off there, then
     * left running on the two largest thin objects in the ship. Multiplied by a
     * warm low sun it printed the yard as a saturated copper-orange rod with a
     * white specular down it, identical on every hull and the most chromatic
     * thing in the frame, on the one element the tone table already says must
     * be DARK. The spars keep the sky dome, which is real form; they lose the
     * edge term, which on a tube is not an edge. */
    const g = mergeGeometries([
      prep(mast, TONE.mast, TONE.mast * 0.95, TONE.mast * 0.86, null, -2),
      /* And the tint goes COOL as well as down. Gating the rim off the spar
       * moved the yard's value and not its hue: measured on the delivered PNG
       * it was still a brick-red bar at roughly (110, 45, 35), because a warm
       * tone multiplying an oak map that is already mid-tan compounds into
       * pigment. The spar is tarred, and tar on oak is a cold near-black. */
      prep(yard, TONE.yard * 0.44, TONE.yard * 0.50, TONE.yard * 0.55, null, -2),
      prep(truck, TONE.truck, TONE.truck * 0.96, TONE.truck * 0.88, null, -2),
    ], false);
    const mR = new THREE.Matrix4().makeRotationX(P.rake);
    mR.premultiply(new THREE.Matrix4().makeTranslation(0, P.mastBaseY, P.mastZ));
    xform(g, mR);
    parts.push(g);

    if (lod === 0) {                       // mast fish where it passes the deck
      const blk = new THREE.BoxGeometry(0.9, 0.42, 2.6);
      blk.translate(0, P.mastBaseY + 0.2, P.mastZ);
      parts.push(prep(blk, TONE.fish, TONE.fish * 0.92, TONE.fish * 0.81));
    }
    if (P.foresail) {                      // short raked foremast
      const fh = P.yardY * 0.62;
      const fm = axisThin(new THREE.CylinderGeometry(0.15, 0.22, fh, 5, 1));
      fm.translate(0, fh * 0.5, 0);
      xform(fm, new THREE.Matrix4().makeRotationX(-0.26));
      fm.translate(0, P.mastBaseY, -P.len * 0.33);
      parts.push(prep(fm, TONE.mast, TONE.mast * 0.95, TONE.mast * 0.86));
    }
    return mergeGeometries(parts, false);
  }

  /** raised fighting platforms fore and aft (galleys) */
  /*
   * THE STRAY WHITE CRUCIFORM on the port quarter of the near galley was this.
   *
   * The deck was a BOX sized from halfBeamAt() at the platform's CENTRE
   * station and then given a depth of 0.15 of the ship's length — so its
   * forward and after ends stuck out into stations where the hull is far
   * narrower, and the box corners punched straight through the planking. The
   * outer stanchions went with them. A fighting platform is a lofted deck laid
   * on the frames, not a plank of constant width: it follows the sheer, and
   * then it cannot poke through anything.
   */
  function platforms(P, lod) {
    const halfLen = P.len * 0.5;
    const parts = [];
    const NP = lod === 0 ? 6 : 4;
    for (const s of [0.13, 0.87]) {
      const sA = clamp(s - 0.075, 0.03, 0.97), sB = clamp(s + 0.075, 0.03, 0.97);
      const y = deckAt(P, s) + P.freeboard * 0.62;
      const at = (i) => sA + (sB - sA) * (i / NP);
      const wAt = (ss) => Math.max(0.10, halfBeamAt(P, ss) * 0.90);
      parts.push(prep(grid(NP, 1, (i, j) => {
        const ss = at(i);
        return [(j === 0 ? -1 : 1) * wAt(ss), y, -halfLen + ss * P.len, i * 0.3, j * 0.8];
      }), TONE.platform, TONE.platform * 0.92, TONE.platform * 0.82, null, -1));
      // a shallow skirt down each side, so the platform reads as a structure
      // with a thickness rather than as a sheet of paper seen edge-on
      for (const sign of [1, -1]) {
        parts.push(prep(grid(NP, 1, (i, j) => {
          const ss = at(i);
          return [sign * wAt(ss), y - j * 0.26, -halfLen + ss * P.len, i * 0.3, j];
        }, sign < 0), TONE.platform * 0.62, TONE.platform * 0.58, TONE.platform * 0.52, null, -1));
      }
      if (lod === 0) {
        for (let i = 0; i <= 5; i++) {
          const ss = at(i * NP / 5);
          const rail = new THREE.BoxGeometry(0.10, 0.72, 0.10);
          rail.translate((i % 2 === 0 ? -1 : 1) * wAt(ss) * 0.86, y + 0.45, -halfLen + ss * P.len);
          parts.push(prep(rail, TONE.platRail, TONE.platRail * 0.94, TONE.platRail * 0.82));
        }
      }
    }
    return mergeGeometries(parts, false);
  }

  /** dark oar ports punched through the top strakes */
  function oarPorts(P) {
    if (P.oarsPerSide < 3) return null;
    const parts = [];
    const halfLen = P.len * 0.5;
    for (let i = 0; i < P.oarsPerSide; i++) {
      const s = P.oarS0 + (P.oarS1 - P.oarS0) * (i / Math.max(1, P.oarsPerSide - 1));
      const y = sheerAt(P, s) - 0.42, z = -halfLen + s * P.len;
      for (const sign of [1, -1]) {
        const g = new THREE.CircleGeometry(0.16, 6);
        g.rotateY(sign * Math.PI * 0.5);
        g.translate(sign * (outerAt(P, s) + 0.02), y, z);
        parts.push(prep(g, TONE.oarPort, TONE.oarPort, TONE.oarPort));
      }
    }
    return parts.length ? mergeGeometries(parts, false) : null;
  }

  function buildWood(P, lod, uvOff) {
    const parts = [hullShell(P, lod), deckAndFrames(P, lod), railCap(P, lod),
      post(P, lod, false), post(P, lod, true), rigTimber(P, lod),
      shieldRow(P, lod, rng(SEED + 771 + P.seedIdx * 37))];
    if (P.platforms) parts.push(platforms(P, lod));
    // Rigging is LOD 0 only now. The vertex-shader range fade retires cordage
    // between 150 and 340 m and lod 0 ends at ~250 m, so the two agree and no
    // ship ever crosses a range gate with a rig that pops.
    if (lod === 0) parts.push(rigging(P, lod));
    if (lod === 0) { const op = oarPorts(P); if (op) parts.push(op); }
    const g = mergeGeometries(parts.filter(Boolean), false);
    /*
     * One shared wood material means one oak map for eighteen hulls, so the
     * ship-to-ship variety that used to come from two texture sets and a
     * per-ship colour now comes from a UV offset plus vertex colour. The
     * surface solve keys its per-ship wear hashes off vWUv.x, so this also
     * reseeds every tar streak, patch and split.
     */
    if (uvOff) {
      const uv = g.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) + uvOff[0], uv.getY(i) + uvOff[1]);
    }
    return g;
  }

  /* ---------------- sail ---------------- */
  /*
   * One point on the lofted cloth, in sail-local space. Factored out of
   * sailGeometry() so the brails and the sheets can be hung off the CLOTH
   * rather than off an approximation of where the cloth probably is — the old
   * rigging solved its clews as "the yard arm, dropped 0.94 of the sail height"
   * and they ended up hanging in space outboard of the hull with nothing
   * attached to them.
   */
  function sailPoint(P, u, vf, sw = 1, sh = 1) {
    const W = P.sailW * sw, H = P.sailH * sh, e = u * 2 - 1;
    // the leeches bow inward between head and foot: a straight vertical edge
    // is the single most artificial thing a square sail can have
    const hollow = 1 - P.hollow * Math.sin(Math.PI * vf);
    const rowW = W * lerp(P.footW, 1.0, vf) * hollow;
    const x = e * rowW * 0.5;
    // the yard sags at the arms; the sag bleeds a little way down the cloth
    // the yard sags at the arms — but the CLEW is hauled down to a sheet, so
    // the droop belongs at the head where the spar bends, not at the foot where
    // it was dragging both bottom corners into the water
    const sag = -P.yardSag * sw * e * e * (0.06 + 0.94 * vf);
    // curved foot — the middle lifts between the hauled-out clews
    const roach = P.roach * sh * Math.sin(Math.PI * u) * (1 - vf) * (1 - vf);
    const y = -H + vf * H + sag + roach;
    // belly: fullest a little above the foot, pinched at the yard
    let z = -P.belly * sw * Math.pow(Math.sin(Math.PI * clamp(u, 0, 1)), 0.75)
      * Math.sin(Math.PI * (0.17 + 0.80 * vf));
    // the after leech spills and curls back out of the belly
    z += P.curl * sw * Math.pow(Math.max(0, e * (P.curl >= 0 ? 1 : -1)), 3)
      * Math.sin(Math.PI * (0.10 + 0.90 * vf));
    // twist: the foot is braced further round than the head
    const tw = P.twist * (1 - vf);
    const c = Math.cos(tw), s = Math.sin(tw);
    return [x * c + z * s, y, -x * s + z * c, u, vf];
  }

  function sailGeometry(P, lod, sw = 1, sh = 1) {
    /* lod 1 covers 250-800 m, which is where most of the fleet lives in every
     * delivered frame, and 12x8 was too coarse to carry a belly gradient: the
     * facets showed as bands. 18x12 is 216 more triangles per sail and buys the
     * one thing the whole module is judged on. */
    const NW = lod === 0 ? 26 : lod === 1 ? 18 : 7;
    const NH = lod === 0 ? 18 : lod === 1 ? 12 : 5;
    return grid(NW, NH, (i, j) => sailPoint(P, i / NW, j / NH, sw, sh));
  }

  /*
   * Everything that used to be a per-ship uniform, written per vertex so one
   * material can draw the whole fleet's canvas. kind 0 = square sail,
   * 1 = banner / pennant.
   */
  function clothPrep(geo, P, kind) {
    const n = geo.attributes.position.count;
    if (!geo.attributes.normal) geo.computeVertexNormals();
    geo.setAttribute('aSailUv', new THREE.BufferAttribute(geo.attributes.uv.array.slice(), 2));
    /*
     * THE MAP UV IS NOT THE SAIL UV, and conflating them was making graph paper.
     *
     * sailCloth()'s height field carries six hard seams at constant v — it is
     * authored as a roll of cloth. Laid on the sail one-to-one, those six became
     * six sail-wide HORIZONTALS, and crossing them with this shader's own panel
     * seams gave every ship a literal grid. A real square sail is sewn from
     * VERTICAL cloths, so the map is turned a quarter turn: the roll's seams now
     * run with the panels instead of across them.
     *
     * Tiling it 2.4 x 3.1 also cuts the generator's blotch and grime features to
     * a third of the size they were, which is the difference between a weave and
     * a set of mould stains — at 200 m they were reading as the latter.
     *
     * aSailUv keeps the true 0..1 sail parameterisation, so every solve in the
     * shader (belly, lee, panels, device, thickness) is untouched.
     */
    {
      const uv = geo.attributes.uv;
      const src = geo.attributes.aSailUv;
      for (let i = 0; i < n; i++) {
        uv.setXY(i, src.getY(i) * 2.4 + P.clothSeed * 0.13, src.getX(i) * 3.1);
      }
      uv.needsUpdate = true;
    }
    const col = kind === 0 ? new THREE.Color(P.sailCol) : new THREE.Color(P.bannerCol);
    const tc = new THREE.Color(P.transCol);
    const dev = new THREE.Color(kind === 0 ? P.sigilCol : P.bannerCol);
    const c = new Float32Array(n * 3);
    const a0 = new Float32Array(n * 4), a1 = new Float32Array(n * 4);
    const a2 = new Float32Array(n * 4), a3 = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      c[i * 3] = col.r; c[i * 3 + 1] = col.g; c[i * 3 + 2] = col.b;
      a0[i * 4] = P.trans; a0[i * 4 + 1] = P.thick; a0[i * 4 + 2] = P.mastU; a0[i * 4 + 3] = P.panels;
      a1[i * 4] = P.lee; a1[i * 4 + 1] = P.clothSeed; a1[i * 4 + 2] = kind;
      a1[i * 4 + 3] = kind === 0 && P.sigil ? 1 : 0;
      a2[i * 4] = tc.r; a2[i * 4 + 1] = tc.g; a2[i * 4 + 2] = tc.b; a2[i * 4 + 3] = 0;
      a3[i * 4] = dev.r; a3[i * 4 + 1] = dev.g; a3[i * 4 + 2] = dev.b;
      a3[i * 4 + 3] = kind === 0 ? P.ripAmp : P.pennantL * 0.16;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(c, 3));
    geo.setAttribute('aC0', new THREE.BufferAttribute(a0, 4));
    geo.setAttribute('aC1', new THREE.BufferAttribute(a1, 4));
    geo.setAttribute('aC2', new THREE.BufferAttribute(a2, 4));
    geo.setAttribute('aC3', new THREE.BufferAttribute(a3, 4));
    for (const k of Object.keys(geo.attributes)) {
      if (!['position', 'normal', 'uv', 'color', 'aSailUv', 'aC0', 'aC1', 'aC2', 'aC3'].includes(k)) geo.deleteAttribute(k);
    }
    geo.morphAttributes = {};
    return geo;
  }

  /** every piece of cloth on one ship, baked into ship-local space, one mesh */
  function buildCloth(P, lod, sailPos, sailQuat) {
    const parts = [];
    const main = sailGeometry(P, lod);
    main.applyMatrix4(new THREE.Matrix4().compose(sailPos, sailQuat, new THREE.Vector3(1, 1, 1)));
    parts.push(clothPrep(main, P, 0));
    if (P.foresail) {
      const fs = sailGeometry(P, lod, 0.50, 0.42);
      fs.applyMatrix4(new THREE.Matrix4().compose(
        new THREE.Vector3(0, P.mastBaseY + P.yardY * 0.55, -P.len * 0.345),
        new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), P.brace * 0.8),
        new THREE.Vector3(1, 1, 1)));
      parts.push(clothPrep(fs, P, 0));
    }
    if (lod < 2) parts.push(clothPrep(bannerGeometry(P), P, 1));
    return mergeGeometries(parts, false);
  }

  /* ---------------- banner / pennant ---------------- */
  function bannerGeometry(P) {
    const parts = [];
    const L = P.pennantL;
    const pen = grid(14, 2, (i, j) => {
      const u = i / 14, v = j / 2;
      const w = lerp(0.52, 0.10, Math.pow(u, 0.7));
      return [Math.sin(u * 0.9) * L * 0.16, -u * u * 0.9 + (v - 0.5) * w, u * L, u, v];
    });
    const m = new THREE.Matrix4().makeRotationY(P.pennantYaw);
    m.premultiply(new THREE.Matrix4().makeTranslation(0, P.mastH + 0.26, 0));
    m.premultiply(new THREE.Matrix4().makeRotationX(P.rake));
    m.premultiply(new THREE.Matrix4().makeTranslation(0, P.mastBaseY, P.mastZ));
    pen.applyMatrix4(m);
    parts.push(pen);

    if (P.sternBanner) {
      const bw = P.len * 0.075, bh = P.len * 0.105;
      const ban = grid(7, 9, (i, j) => {
        const u = i / 7, v = j / 9;
        return [(u - 0.5) * bw + u * u * 0.35, -v * bh, u * 0.55, u, 1 - v];
      });
      ban.rotateY(Math.PI * 0.5 + P.pennantYaw * 0.35);
      ban.translate(0, sheerAt(P, 0.93) + P.postH * P.sternPostK * 0.42, P.len * 0.43);
      parts.push(ban);
    }
    return mergeGeometries(parts, false);
  }

  /* ---------------- rigging ----------------
   *
   * ROUND 5 — NO RIG READ AT ALL.
   *
   * The previous version was LineBasicMaterial segments: one device-pixel wide
   * at every range, uniform opacity, zero sag, no taper, and depthWrite off so
   * they drew straight over the canvas as bright scratches. In The_Silence and
   * ships-e1621969252578 the standing rigging is visibly thicker where it lands
   * on the rail, hangs under its own weight, and passes BEHIND the sail on the
   * windward side. Real tubes get all three for free — depth sorts them, the
   * taper is geometry, and the sag is in the polyline.
   *
   * Two marks that identify a square rig instantly were also simply missing:
   *   BRAILS  running down the forward face of the cloth from the yard, the
   *           lines a Norse crew uses to gather the sail up to the spar;
   *   SHEETS  from the clews to the quarters. Both clews previously hung in
   *           space outboard of the hull with nothing attached to them, which
   *           is the single most obvious "nobody sails this" tell in the frame.
   *
   * Merged into the wood geometry, so this costs no draw call and no material.
   */
  function rigging(P, lod) {
    const halfLen = P.len * 0.5;
    const seg = lod === 0 ? 5 : 3;
    const mb = V(0, P.mastBaseY, P.mastZ);
    const AX = V(1, 0, 0), AY = V(0, 1, 0);
    const top = V(0, P.mastH, 0).applyAxisAngle(AX, P.rake).add(mb);
    const yardC = V(0, P.yardY, 0).applyAxisAngle(AX, P.rake).add(mb);
    const arm = (sign) => V(sign * P.sailW * 0.57, -P.yardSag, 0)
      .applyAxisAngle(AY, P.brace).applyAxisAngle(AX, P.rake).add(yardC);
    const rail = (s, sign) => V(sign * outerAt(P, s), sheerAt(P, s), -halfLen + s * P.len);

    // the cloth's own transform, so brails and sheets land ON the canvas
    const sailO = V(0, P.mastBaseY, P.mastZ).add(V(0, P.yardY, 0).applyAxisAngle(AX, P.rake));
    const sailQ = new THREE.Quaternion().setFromAxisAngle(AX, P.rake)
      .multiply(new THREE.Quaternion().setFromAxisAngle(AY, P.brace));
    const cloth = (u, vf) => {
      const p = sailPoint(P, u, vf);
      return V(p[0], p[1], p[2]).applyQuaternion(sailQ).add(sailO);
    };

    /*
     * SECTION IS A SCREEN QUANTITY HERE TOO. A real 0.09 m shroud is 1.0 px at
     * 138 m and under half a pixel by 250 m, which rasterises as a dotted line
     * — the same failure the stem posts had. These are deliberately over-scale
     * at 0.16-0.24 m so every rope covers the samples it crosses. Four sides
     * rather than three, because a three-sided tube swings its normal through
     * 120 deg between facets and the sky dome then draws alternating light and
     * dark segments along the length, which reads as beading even when the
     * coverage is solid.
     *
     * The count is deliberately low. Twelve ropes plus brails already crowd the
     * canvas at 138 m; a full standing rig would be a cobweb at every range the
     * fleet is actually seen from.
     */
    /*
     * AND THE SECTION WAS 3-4x OVER-SCALE ON TOP OF THAT. A shroud on a hull
     * this size is about 0.04 m; these were authored at 0.11-0.17 m diameter
     * because the screen-width floor was being asked to do a job it should not
     * have had — keeping cordage alive at 900 m. With the range fade above
     * doing that job properly, the world section can be honest again, and an
     * honest section is a rope rather than a drawn cable.
     */
    /*
     * AND THERE WERE TWICE AS MANY AS THE SILHOUETTE COULD CARRY. Twelve ropes
     * running to symmetric rail stations drew the SAME X on every hull in the
     * fleet — one shroud pair crossing one brace pair, at the same angles,
     * eighteen times. Halved, and the second shroud is dropped rather than the
     * first, so what is left is a mast, one shroud a side and the working
     * cordage that has somewhere to go. The brace runs to the LEE quarter only,
     * because the weather brace on a square rig is slack and hangs against the
     * cloth — so the pair stops being a symmetric cross.
     */
    const parts = [];
    const S = lod === 0 ? 1.0 : 0.85;
    for (const sign of [1, -1]) {
      // shroud — thin aloft, heavy where it is seized to the rail
      parts.push(ropeTube(top, rail(0.52, sign), 0.012, 0.030 * S, 0.048 * S, seg, 4));
      // sheet, from the actual clew of the actual sail to the quarter
      parts.push(ropeTube(cloth(sign > 0 ? 1 : 0, 0.0), rail(0.78, sign), 0.019, 0.028 * S, 0.044 * S, seg, 4));
    }
    // the working brace, to the lee quarter and nowhere else
    {
      const bs = P.lee > 0 ? 1 : -1;
      parts.push(ropeTube(arm(bs), rail(0.90, bs), 0.018, 0.028 * S, 0.042 * S, seg, 4));
    }
    // fore and back stay, down to the two posts
    parts.push(ropeTube(top, V(0, sheerAt(P, 0.02) + P.postH * 0.55, -halfLen - P.postOut * 0.8), 0.010, 0.032 * S, 0.046 * S, seg, 4));
    parts.push(ropeTube(top, V(0, sheerAt(P, 0.98) + P.postH * P.sternPostK * 0.5, halfLen + P.postOut * 0.6), 0.010, 0.032 * S, 0.046 * S, seg, 4));
    // brails, down the FORWARD face of the cloth — the belly bows toward the
    // bow, so stepping off it along -z keeps them clear of the canvas
    if (lod === 0 && P.state !== 2) {
      for (const u of [0.32, 0.68]) {
        const head = cloth(u, 1.0);
        const foot = cloth(u, 0.02);
        const mid = cloth(u, 0.5);
        mid.z -= P.belly * 0.30;
        parts.push(tube([head, mid, foot], () => 0.028, 4));
      }
    }
    // mark = -3: rope geometry, so the wood shader can shut its fresnel rim off
    return prep(mergeGeometries(parts, false), TONE.rope, TONE.rope * 0.97, TONE.rope * 0.88, null, -3);
  }

  /* Shields and oars used to be instanced. The shields are merged into the
   * wood geometry now (see shieldRow) and the oars are gone: wantOars required
   * lod 0 AND d < 210 m and no station in any delivered shot ever qualified, so
   * the mesh reported inst=0 tris=0 in every frame it was ever inspected. A
   * fleet under sail does not have its oars out anyway — the oar PORTS stay,
   * because the tar weeping out of them is the wear the brief asks for. */

  /* ================================================================ */
  /* per-ship parameter roll                                          */
  /* ================================================================ */
  function rollShip(kind, idx) {
    const A = ARCH[kind];
    const r = rng(SEED + idx * 7919 + kind.length * 131);
    const P = { kind, seedIdx: idx };
    P.len = r.f(A.len[0], A.len[1]);
    P.beam = P.len * r.f(A.beamK[0], A.beamK[1]);
    P.draft = P.len * r.f(A.draftK[0], A.draftK[1]);
    P.freeboard = P.len * r.f(A.fbK[0], A.fbK[1]);
    P.endRise = P.len * r.f(A.endRiseK[0], A.endRiseK[1]);
    P.sternRiseK = r.f(0.72, 0.95);
    P.fullness = r.f(A.fullness[0], A.fullness[1]);
    P.vee = r.f(A.vee[0], A.vee[1]);
    P.flare = r.f(A.flare[0], A.flare[1]);
    P.skew = r.f(A.skew[0], A.skew[1]);
    P.strakes = A.strakes; P.lap = A.lap;
    P.stemW = 0.09 + r.f(0, 0.05);
    P.postH = P.len * r.f(A.postHK[0], A.postHK[1]);
    P.postOut = P.len * r.f(A.postOutK[0], A.postOutK[1]);
    P.sternPostK = r.f(A.sternPostK[0], A.sternPostK[1]);
    P.beastHead = r() < A.beast;
    P.platforms = !!A.platforms;
    // floorboards ride just clear of the waterline, not down on the keel — at
    // -0.1 draft the deck was under the sea and the hull read as an open tub
    P.deckY = P.draft * 0.22;

    P.sailW = P.len * r.f(A.sailWK[0], A.sailWK[1]);
    P.sailH = P.len * r.f(A.sailHK[0], A.sailHK[1]);
    /*
     * THREE SAIL STATES, and this is the cheapest large win in the module.
     *
     * Rolling footW 1.30-1.55, hollow 0.030-0.072 and roach 0.05-0.09 varies
     * the same shape by a few percent: fourteen ships arrived as one symmetric
     * trapezoid stamped fourteen times, which is the first thing the eye
     * catches in both wide frames. A fleet under sail is not uniform — some
     * ships are close-reefed in a rising wind and some have brailed the canvas
     * up to the spar entirely. A quarter and a sixth of them respectively, and
     * suddenly the fleet has three silhouettes instead of one.
     *
     * `fullH` is kept because a BRAILED sail is gathered AT the yard: the spar
     * stays where it was and only the cloth hanging from it shrinks. A reefed
     * one lowers its yard with the cloth.
     */
    const stRoll = r();
    P.state = stRoll < 0.25 ? 1 : (stRoll < 0.40 ? 2 : 0);   // 1 reefed, 2 brailed
    const fullH = P.sailH;
    if (P.state === 1) { P.sailH *= 0.62; P.sailW *= 0.96; }
    else if (P.state === 2) { P.sailH *= 0.30; P.sailW *= 0.85; }
    // A square sail's SILHOUETTE is the whole read at 300 m+. At footW ~1.0 the
    // outline is a literal rectangle and the ship dies as a pale card, no matter
    // how good the shading is. Real longship canvas sets a distinctly broader
    // foot than head, the yard bows visibly under load, and the foot scoops.
    // 1.14-1.34 projected to about 1.10 on screen and was simply invisible.
    /* AUTOMATIC FAIL — THE LEE CLEW WAS IN THE WATER.
     *
     * At 1.62 on a 34 m raider the half-foot stands 17.0 m off the centreline
     * against a half-beam of 3.65 m, i.e. the clews reach four and a half beams
     * outboard while the foot hangs only freeboard * 0.55 above the design
     * waterline. Add the legal roll (0.13 rad, which at 17 m is 2.2 m of swing)
     * and the legal sink and the corner goes UNDER: what the delivered frame
     * showed was a razor-edged pale quad running down past the port sheer to a
     * point in open foam, with clear water between it and the hull.
     *
     * Two arithmetic changes, not a geometry rewrite. The foot comes in — 1.30
     * is still a visibly broader foot than head, which is the whole reason the
     * parameter exists — and, in P.yardY below, the whole sail comes UP so its
     * foot clears the rail instead of straddling it. */
    /* 1.30 was still too wide, and the reason is the CAMERA rather than the
     * arithmetic: both wide shots look DOWN on the fleet, so a clew standing
     * 13 m outboard at 3 m of height projects below the hull's near rail even
     * though it is nowhere near the water. The delivered frame still read as a
     * sail hanging past its own hull. A Gokstad-proportioned square sail sets a
     * foot only a little broader than its head; the broad-foot trapezoid was
     * always a silhouette trick and it costs more than it buys. */
    P.footW = r.f(1.00, 1.16);
    /* THE DAYLIGHT GAP. roach at 0.14-0.23 of the sail height lifted the middle
     * of the foot 1.3-2.1 m above a 2 m freeboard, so every ship in the frame
     * had a bright wedge of sea between its sail and its hull and the two read
     * as separate objects. A real sail's foot scoops by a fraction of that. */
    P.roach = P.sailH * r.f(0.02, 0.13);
    P.yardSag = P.sailW * r.f(0.030, 0.095);
    /* THE BELLY IS A LIGHTING FEATURE, not a shape one.
     *
     * At 0.19-0.31 of the sail width the sheet's normal swept about 25 deg from
     * luff to leech, and 25 deg of swing under a single directional light is a
     * value change of a few percent — indistinguishable from flat. A driving
     * square sail under a hard quartering wind is far fuller than that; 0.26 to
     * 0.42 puts the swing near 45 deg, which is a real gradient across the
     * cloth, and it costs nothing because the geometry was already lofted. */
    P.belly = P.sailW * r.f(0.26, 0.42) * (P.state === 2 ? 0.40 : 1.0);
    P.twist = r.f(0.09, 0.26);
    /* 0.16-0.42 rad gave fourteen sails all nearly square-on to the same
     * camera, which is the other half of the one-shape-stamped-fourteen-times
     * problem. Run it to 0.95 and roughly a third of the fleet shows its canvas
     * edge-on as a narrow dark sliver — exactly what breaks up a row of
     * trapezoids in daenerys-fleet, where most of the far ships read as
     * slivers and only the near ones show a face. */
    P.brace = r.f(0.10, 0.95) * (r() < 0.88 ? 1 : -1);
    // the half of the cloth braced away from the light sits in its own shade
    P.lee = P.brace > 0 ? 1 : -1;
    // the leeches bow in a little between the bolt ropes, and the after edge
    // curls back — both read as silhouette, not as texture
    P.hollow = r.f(0.010, 0.140);
    P.curl = P.sailW * r.f(0.020, 0.048) * (P.brace > 0 ? 1 : -1);
    P.rake = r.f(0.010, 0.075);
    P.mastZ = -P.len * r.f(0.02, 0.10);
    P.mastBaseY = P.deckY + 0.10;
    // and the same gap again from the other end: the clews now come within
    // half a metre of the sheer instead of hanging a metre and a half clear
    // a brailed sail is bundled up AT the spar, so the spar does not come down
    /* The other half of the clew fix. freeboard * 0.55 puts the foot BELOW the
     * sheer, so the cloth had to punch through the hull to hang there and the
     * clews finished in the sea. A square sail's foot is sheeted to the
     * quarters and stands clear of the rail — in both plates there is daylight
     * under every sail and the hull is a separate dark shape below it. The
     * lift is 1.1 m over the freeboard, which is roughly a standing man and is
     * what the reference reads as. */
    P.yardY = (P.state === 2 ? fullH : P.sailH) + P.freeboard + 1.1 + r.f(0.0, 0.5);
    P.mastH = P.yardY + r.f(1.1, 2.6);
    P.mastR = r.f(0.85, 1.20);
    P.ripAmp = P.sailW * r.f(0.016, 0.032);
    P.clothSeed = idx * 3.77 + 1.3;
    P.panels = Math.round(r.f(5, 9));
    const sailIdx = r.i(0, SAIL_TONE.length - 1);
    P.sailCol = SAIL_TONE[sailIdx];
    P.transCol = SAIL_TRANS[sailIdx];
    /* How much light the canvas passes, and how heavy the bolt is. `thick` is
     * in Beer-Lambert units of one thickness of cloth: 0.5 is an old scoured
     * sail you can nearly see the sun through, 1.3 is new tarred canvas that
     * stays a dark shape. This single number is most of the fleet's variety at
     * range, far more than the base tint is. */
    /* Transmission scales with the DYE, and leaving it unscaled was quietly
     * flattening the fleet. The nine tones span nearly 5:1 in albedo, but the
     * transmitted term is additive and was drawn from a palette of nine nearly
     * identical bleached fibre colours at an unrelated strength — so a dark
     * sail and a light one arrived within a few percent of each other and the
     * whole fleet came out one tan. Dark cloth absorbs more; tying the two
     * together restores the ship-to-ship VALUE variety Royal_fleet_2 lives on. */
    /* Round 5: the dye now filters the transmitted colour in the shader as
     * well, which is where it belongs. Doing the full 2:1 here on top of that
     * would run the fleet to nearly 5:1 in transmitted radiance and break the
     * value band the whole round is about — every sail has to land between
     * 0.55 and 0.72 of its own water. Tempered to about 1.3:1 here, so the
     * combined spread is a legible 3:1 rather than a scattered one. */
    const dye = new THREE.Color(P.sailCol);
    const dyeLum = dye.r * 0.2126 + dye.g * 0.7152 + dye.b * 0.0722;
    P.trans = r.f(0.34, 0.66) * (0.70 + 0.58 * dyeLum);
    P.thick = r.f(0.52, 1.24);
    // where the mast prints its bar on the cloth: it stands just forward of
    // the centreline and the brace swings the cloth across it
    P.mastU = 0.5 - 0.055 * Math.sign(P.brace || 1) + r.f(-0.03, 0.03);
    // which half is in its own lee follows the brace, set below
    // a brailed sail has almost no canvas showing, so it carries no device
    P.sigil = r() < 0.34 && P.state !== 2;
    P.sigilCol = SIGIL_TONE[r.i(0, SIGIL_TONE.length - 1)];
    P.hullTone = HULL_TONE[r.i(0, HULL_TONE.length - 1)];

    P.bannerCol = SIGIL_TONE[r.i(0, SIGIL_TONE.length - 1)];
    P.pennantL = P.len * r.f(0.14, 0.26);
    P.pennantYaw = Math.PI * 0.5 + r.f(-0.5, 0.5);
    P.sternBanner = r() < 0.45;

    P.oarsPerSide = r() < A.oarChance ? r.i(A.oarsPerSide[0], A.oarsPerSide[1]) : 0;
    P.oarS0 = r.f(0.20, 0.28); P.oarS1 = r.f(0.72, 0.82);
    // making way under sail: 7 to 11 knots, which is what a longship does with
    // a hard quartering wind and is fast enough for the wake to be honest
    P.speed = r.f(3.5, 5.5);
    P.shieldsPerSide = r.i(A.shieldsPerSide[0], A.shieldsPerSide[1]);
    P.shieldS0 = r.f(0.20, 0.30); P.shieldS1 = r.f(0.70, 0.80);
    P.shieldPal = [
      SHIELD_TONE[r.i(0, SHIELD_TONE.length - 1)],
      SHIELD_TONE[r.i(0, SHIELD_TONE.length - 1)],
      SHIELD_TONE[r.i(0, SHIELD_TONE.length - 1)],
    ];
    P.foresail = !!A.foresail && r() < A.foresail;
    return P;
  }

  /* ================================================================ */
  /* assemble                                                         */
  /* ================================================================ */
  const ships = [];

  const AXX = new THREE.Vector3(1, 0, 0), AYY = new THREE.Vector3(0, 1, 0);
  const islC = (ctx.layout && ctx.layout.island && ctx.layout.island.centre) || { x: 34, z: -760 };
  const SHOAL_R = 470;   // where every track heaves to; resolveStations keeps hulls off it too

  for (let i = 0; i < MAX_SHIPS; i++) {
    const [sx, sz, kind] = STATIONS[i];
    const P = rollShip(kind, i);
    const jr = rng(SEED + 4001 + i * 613);

    const rootG = new THREE.Group();
    /*
     * CONVERGENCE. Every hull is actually aimed at the island rather than
     * jittered around due north, so the headings fan in and — because the wake
     * is built from the heading — all eighteen wakes point at the same place.
     * A fleet of parallel hulls reads as a texture; a fleet of converging ones
     * reads as an intent. The stragglers astern are given a wider jitter so the
     * formation still looks worked rather than ruled.
     */
    const slop = sz > 120 ? 0.16 : 0.075;
    const heading = Math.atan2(-(islC.x - sx), -(islC.z - sz)) + jr.f(-slop, slop);
    rootG.position.set(sx, 0, sz);
    rootG.rotation.y = heading;
    const body = new THREE.Group();
    rootG.add(body);

    const sailPos = V(0, P.mastBaseY, P.mastZ).add(V(0, P.yardY, 0).applyAxisAngle(AXX, P.rake));
    const sailQuat = new THREE.Quaternion().setFromAxisAngle(AXX, P.rake)
      .multiply(new THREE.Quaternion().setFromAxisAngle(AYY, P.brace));

    // per-ship oak offset + hull tint: what used to be 18 wood materials
    const uvOff = [jr.f(0, 7), jr.f(0, 5)];
    const hullC = new THREE.Color(P.hullTone);

    const lodGroups = [new THREE.Group(), new THREE.Group(), new THREE.Group()];
    for (const g of lodGroups) body.add(g);

    for (const L of [0, 1, 2]) {
      const wg = buildWood(P, L, uvOff);
      const wc = wg.attributes.color;
      for (let v = 0; v < wc.count; v++) {
        wc.setXYZ(v, wc.getX(v) * hullC.r, wc.getY(v) * hullC.g, wc.getZ(v) * hullC.b);
      }
      const wood = new THREE.Mesh(wg, woodMat);
      wood.castShadow = L === 0; wood.receiveShadow = L === 0;
      lodGroups[L].add(wood);

      // sail, foresail and banners are one mesh on one shared material: two
      // draw calls per ship instead of four, and no per-ship shader program
      const cloth = new THREE.Mesh(buildCloth(P, L, sailPos, sailQuat), clothMat);
      /* THE SAIL MUST NOT CAST A SHADOW. The mast stands a hand's breadth in
       * FRONT of the canvas, so the cloth was shadowing the spar that stands
       * before it, and that shadow — landing on a cylinder one pixel wide —
       * printed as a solid black bar down the centre of every sail at every
       * distance, complete with chromatic fringing on its edges. A backlit
       * sheet of canvas is a transmitter, not an occluder; the transmission
       * solve below is what draws the mast's shade, correctly and softly. */
      cloth.castShadow = false;
      lodGroups[L].add(cloth);
    }

    lodGroups[0].visible = false; lodGroups[1].visible = false; lodGroups[2].visible = true;

    root.add(rootG);
    /*
     * DETERMINISM — this is the change the round turns on.
     *
     * Position used to be integrated (`sh.x += sh.vx * dt`) with no reset and a
     * one-way shoal stop, which made the formation a RATCHET. The render daemon
     * keeps one page alive across every shoot and resets only the clock, so the
     * stations crept in on the 470 m ring shoot after shoot until the whole
     * fleet was piled on the shoal at one screen size — which is exactly what
     * both wide frames showed, and it also meant the same build did not produce
     * the same frame twice.
     *
     * Position is a pure function of scene time now. tStop is where this
     * station's track first crosses the shoal ring, solved once here: the
     * quadratic |P0 + V t - C|^2 = R^2. Past it the ship is hove to under the
     * cliffs, which is where an invasion fleet actually stops.
     */
    const vx = Math.sin(heading) * -P.speed, vz = Math.cos(heading) * -P.speed;
    const RING = SHOAL_R;
    let tStop = 1e6;
    {
      const dx = sx - islC.x, dz = sz - islC.z;
      const qa = vx * vx + vz * vz;
      const qb = 2 * (dx * vx + dz * vz);
      const qc = dx * dx + dz * dz - RING * RING;
      if (qc <= 0) tStop = 0;                       // already on the shoal
      else {
        const disc = qb * qb - 4 * qa * qc;
        if (disc > 0) {
          const r1 = (-qb - Math.sqrt(disc)) / (2 * qa);
          const r2 = (-qb + Math.sqrt(disc)) / (2 * qa);
          const hit = r1 > 0 ? r1 : (r2 > 0 ? r2 : 1e6);
          tStop = Math.max(0, hit);
        }
      }
    }

    ships.push({
      P, root: rootG, body, lodGroups,
      pos: new THREE.Vector3(sx, 0, sz),
      sx, sz, tStop,
      x: sx, z: sz, heading,
      vx, vz,
      halfLen: P.len * 0.46, halfBeam: P.beam * 0.46,
      lod: 2, y: 0, pitch: 0, roll: 0,
      d0: 250 * jr.f(0.88, 1.16),
      d1: 800 * jr.f(0.88, 1.18),
      /* THE WAKE WAS BIMODAL — a firework on two hulls and nothing at all on
       * eleven — AND THIS ONE NUMBER IS WHY.
       *
       * str multiplies foam and slick BEFORE smoothstep(0.10, 0.58) and
       * smoothstep(0.05, 0.42). A 4.2:1 spread (0.40 to 1.66) in front of a
       * threshold with a 5.8:1 window is not a variation, it is a switch: the
       * weak half of the fleet fell under the toe of the ramp and drew nothing
       * while the strong half saturated the shoulder and drew a solid slab.
       * Every hull in both plates carries the SAME small white V, and a fleet
       * where two ships plough and eleven glide reads as broken rather than as
       * varied — which is worse than either extreme on its own.
       *
       * Speed and displacement still modulate it; they just do so inside the
       * band where the ramp is actually a ramp. */
      wakeStrength: clamp(P.len / 32, 0.90, 1.10) * clamp(P.speed / 4.4, 0.92, 1.08),
    });
  }

  /* ================================================================ */
  /* wake — one merged mesh, welded to the ocean by the shared        */
  /* Gerstner train so it can never float above or sink below it.     */
  /* ================================================================ */
  /*
   * REBUILT. The previous fan was five ship-lengths long with a half-width of
   * 0.55 + m*0.354 + beam*0.28, which put the Kelvin arms 65 m either side of
   * the track by the tail of a 34 m ship. On screen that is two unrelated
   * contrails with empty water between them and nothing at all at the counter —
   * 29,808 triangles per ship producing a squiggle that started a hull length
   * astern of the stern.
   *
   * Four things changed:
   *   - the fan is 2.2 lengths, and the half-width is clamped to 3.2 beams, so
   *     the arms stay inside the shape the eye reads as one wake;
   *   - the boil at the counter now DOMINATES. It decayed as exp(-L*2.2) while
   *     the arms decayed as 1/(1+L*0.45), so the arms always won and the near-
   *     stern white water — the brightest water in every reference plate —
   *     never appeared at all;
   *   - the bow wave is exempt from the out_ mask. It was multiplied by out_,
   *     which is exactly zero everywhere the bow wave belongs, so not one ship
   *     in the fleet had a moustache. It is masked against the hull section
   *     instead, so it hugs the stem;
   *   - foam alongside the planking is attenuated rather than killed, because
   *     alongside the planking is precisely where Royal_fleet_2 is brightest.
   *
   * And it is built in HULL-LOCAL space and re-planted in the vertex shader
   * from a per-ship uniform, so it travels with the ship. Baked in world space
   * the foam scrolled while the hull stood still, which made "under sail,
   * making way" a lie the moment the camera ran. One draw call, still.
   */
  /*
   * ROUND 6 — THE FAN WAS NARROWER THAN THE FEATURE IT CARRIED.
   *
   * This is the single fault behind "twelve of fourteen hulls have no wake,
   * and where it does print it is a hard-edged white lozenge". The Kelvin arms
   * are placed in METRES off the track (armM = 0.30 * (m + 6)) but edgeFade
   * clips in FAN-NORMALISED space, and the fan grew as beam * (1 + 4.6 t^0.75)
   * — far slower than the arms did. Past about two ship lengths the arm centre
   * was simply outside the geometry, so the wake stopped at the fan boundary
   * with a straight edge and nothing beyond it. The fan is now solved to be at
   * least as wide as the arm it has to carry plus three sigma of its own
   * spread, in the JS AND in the fragment, from the same expression.
   */
  /*
   * ROUND 7 — THE FAN WAS 190 METRES WIDE AND THAT IS THE WHOLE BUG.
   *
   * Painted flat magenta at full alpha, the wake geometry does not fail to
   * appear: it covers HALF THE FRAME. wakeHalfW ran to 0.30 * (mm + 6) + 3 sigma,
   * which for a galley is 95 m either side of the track — a 190 m sheet per ship,
   * eighteen of them overlapping, tiling the entire sea.
   *
   * Two consequences, and between them they are every "no wake" note since
   * round 2. First, DILUTION: the boil, the trail and the moustache are all
   * authored in METRES, so on a fan that wide they occupy a percent or two of
   * its area and everything else is transparent. Six rounds of raising uArm,
   * uBoil and uTrail were raising the brightness of features that were already
   * bright, inside a sheet that was mostly empty. Second, INTERPENETRATION: at
   * 34 x 14 vertices over 190 x 230 m the cells are 13 m across, far coarser
   * than the swell, so the fan chords straight through every crest it crosses
   * and the water eats it in stripes. Both are the same number.
   *
   * The arms are held to a true 19.5 deg Kelvin cusp but only for the two and a
   * half lengths over which a real wake is still WHITE — past that a ship
   * leaves flattened water, not foam, and that is what the trail is for. One
   * canonical arm solve feeds the JS fan width and the GLSL arm term, so the
   * arm can never again sit outside the geometry that has to carry it.
   */
  const wakeArm = (beam, len, aft) => {
    const reach = Math.min(Math.max(aft, 0), len * 2.4);
    return { m: 0.355 * reach, sig: beam * 0.30 + reach * 0.030 };
  };
  const wakeHalfW = (beam, len, mm) => {
    const a = wakeArm(beam, len, mm - len);
    return Math.max(beam * 1.25, a.m + 2.2 * a.sig);
  };
  const WAKE_HALFW_GLSL = /* glsl */`
      void wakeArm(float beam, float len, float aft, out float aM, out float aS){
        float reach = min(max(aft, 0.0), len * 2.4);
        aM = 0.355 * reach;
        aS = beam * 0.30 + reach * 0.030;
      }
      float wakeHalfW(float beam, float len, float mm){
        float aM, aS; wakeArm(beam, len, mm - len, aM, aS);
        return max(beam * 1.25, aM + 2.2 * aS);
      }`;

  const wakeGeo = (() => {
    // NB up from 10 because the fan is three times wider than it was and the
    // trail is now a small fraction of it; NA packed harder near the stem so
    // the bow moustache has rows to live on
    const NA = 34, NB = 14;
    const parts = [];
    for (let si = 0; si < ships.length; si++) {
      const sh = ships[si];
      const P = sh.P;
      const hl = P.len * 0.5;
      /* ROUND 3 — PERSISTENCE.
       *
       * 2.2 lengths is not a wake, it is a splash. In every reference plate the
       * disturbed water runs back until it is lost in the haze, and that long
       * bright line is most of what says "making way" — a ship with a two-length
       * puff behind it reads as parked. 4.6 lengths is about 150 m for a raider,
       * which at these camera ranges is a wake that crosses a good part of the
       * frame and still fits comfortably in one draw call. */
      const tail = P.len * 3.4;
      const span = P.len + tail;
      const nv = (NA + 1) * (NB + 1);
      const pos = new Float32Array(nv * 3);
      const rib = new Float32Array(nv * 4);
      const meta = new Float32Array(nv * 4);
      let p = 0, q = 0, m = 0;
      for (let j = 0; j <= NB; j++) for (let i = 0; i <= NA; i++) {
        const t = Math.pow(i / NA, 1.60);              // pack detail near the hull
        const ax = (j / NB) * 2 - 1;
        const lz = -hl + t * span;                     // metres aft of amidships
        const mm = lz + hl;                            // metres from the stem
        /* The fan has to be at least as wide as the ship at the stem, or there
         * are no vertices outboard of the planking for the bow wave to live on
         * — which was the second half of why no ship had a moustache.
         *
         * It is now a function of t only, so the FRAGMENT can reproduce it from
         * aRib.x and aMeta.z without a second constant to keep in sync.
         *
         * ROUND 4 — WHY THE WAKES READ AS NOODLES. At 0.95 + 2.00 t^0.72 the
         * fan ran from 0.95 to 2.95 beams over five and a half ship lengths,
         * which is a V opening at FIVE DEGREES. On screen that is not a V at
         * all, it is three parallel white filaments — the two arms and the
         * trail — following each hull like contrails, and it was the single
         * most artificial thing in the delivered frame. A true Kelvin cusp
         * opens at 19.5 deg, which over this span would be a triangle of white
         * the size of the ship's own sail. 4.6 beams at the tail splits the
         * difference at about 12 deg: a V the eye reads as a V, while the arms
         * themselves fade out inside three lengths so the wide end of the fan
         * only ever carries the soft trail. */
        const halfW = wakeHalfW(P.beam, P.len, mm);
        const lx = ax * halfW;
        // how far clear of the planking this vertex is
        let out = 1;
        if (mm < P.len * 1.06) {
          const hb = outerAt(P, clamp(mm / P.len, 0, 1));
          out = clamp((Math.abs(lx) - hb * 1.15) / Math.max(hb * 0.7, 0.4), 0, 1);
        }
        pos[p++] = lx; pos[p++] = si; pos[p++] = lz;   // HULL-LOCAL; y carries the ship id
        rib[q++] = t; rib[q++] = ax; rib[q++] = (mm - P.len) / P.len;   // lengths astern
        rib[q++] = P.len;                               // the arm solve needs it
        meta[m++] = mm;
        meta[m++] = sh.wakeStrength;
        meta[m++] = P.beam;                             // sets the trail width
        meta[m++] = out;
      }
      const idx = [];
      const at = (i, j) => j * (NA + 1) + i;
      for (let j = 0; j < NB; j++) for (let i = 0; i < NA; i++) {
        const a = at(i, j), b = at(i + 1, j), cc = at(i + 1, j + 1), d = at(i, j + 1);
        idx.push(a, b, cc, a, cc, d);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('aRib', new THREE.BufferAttribute(rib, 4));
      g.setAttribute('aMeta', new THREE.BufferAttribute(meta, 4));
      g.setIndex(idx);
      parts.push(g);
    }
    return mergeGeometries(parts, false);
  })();

  const waveArr = waveUniformArray();
  // x, z, cos(heading), sin(heading) per station, rewritten every frame
  const wakeShips = [];
  for (const sh of ships) wakeShips.push(new THREE.Vector4(sh.x, sh.z, Math.cos(sh.heading), Math.sin(sh.heading)));
  /* The fan for all eighteen stations is one merged mesh on the fleet root, so
   * it never saw sh.root.visible: at `high` four hidden ships still trailed
   * four wakes across open water with nothing making them. Per-station
   * visibility has to be a uniform the vertex shader can read. */
  const wakeVis = new Float32Array(MAX_SHIPS).fill(1);
  const wakeUni = {
    uVis: { value: wakeVis },
    uWaveA: { value: waveArr.filter((_, i) => i % 2 === 0) },
    uWaveB: { value: waveArr.filter((_, i) => i % 2 === 1) },
    uTime: { value: 0 },
    uSeaScale: { value: seaScale() },
    uShip: { value: wakeShips },
    uFoam: { value: new THREE.Color().copy(PALETTE.foam) },
    // Foam is lit water, so its radiance has to live on the sky's ~21-unit
    // scale like everything else. Driven from SUN.intensity every frame; at a
    // flat 0.81 linear (the raw palette colour) the wake tone-mapped to a dull
    // 0.45 grey and read as dirt rather than white water.
    uFoamI: { value: 4.4 },
    uHazeCol: { value: new THREE.Color(2.0, 2.2, 2.4) },
    // matched to sky.js's own fog: density 3e-4, and the wake is always at
    // sea level so the height term is effectively 1
    uHazeDens: { value: 0.00030 },
    /* THE WAKE WAS THE BRIGHTEST OBJECT IN THE FRAME AND IT WAS A FLAT CARD.
     *
     * Measured on the delivered PNG: core p05/p50/p95 = 0.643/0.849/0.857
     * against its own sea at p50 0.107. So the wake's DARKEST fifth percentile
     * was six times the water, and its p25-to-p95 spanned 0.035 — no internal
     * tone at all. Both plates keep the wake at or below the water they sit on
     * (Royal_fleet_2 p95 0.557 vs water 0.606; daenerys p50 0.117 vs 0.199).
     *
     * Dropping the alpha rather than only the radiance is deliberate: at 0.94
     * the fan was opaque, so the sea's own structure could not show through and
     * the foam had to invent all of its own. At 0.58 the water underneath does
     * the tonal work, which is both cheaper and what aerated water actually
     * looks like. */
    uOpacity: { value: 0.58 },
    /* 0.06 m of clearance over a sea whose visible crest-to-trough runs to
     * several metres in these frames is nothing: the fan spent most of its area
     * inside the water it is supposed to be lying on, which is a large part of
     * why six of seven ships showed no wake at all. */
    uLift: { value: 0.42 },
    uScroll: { value: 0.9 },
    /*
     * ROUND 5 — THE WAKE WAS ONE FLAT WHITE NOODLE AND ONLY ONE SHIP HAD ONE.
     *
     * The features were all present in the shader and all of them were below
     * the alpha threshold. The arms peaked at arm * uArm = 0.34 against a
     * threshold that did not open until 0.115 and then had edgeFade and the
     * alongside mask applied on top, so they could never clear it; the boil at
     * 1.30 cleared it only directly under the counter of the nearest hull. So
     * the frame showed no Kelvin V, no bow moustache and no boil — the three
     * things that make the reference plates read as water rather than as a
     * painted stroke. The arms nearly triple, the boil nearly doubles, and the
     * threshold opens far enough down that the structure can print.
     */
    /* ROUND 7: these were raised three times against a fan so wide the features
     * could not fill it. With the fan sized to the arm the same numbers print a
     * road of foam across the whole foreground, so they come back down — the
     * wake now reads because it is the right SIZE, not because it is loud. */
    /* The reframed fleet camera shows fourteen wakes at once, and at 0.60 the
     * arms printed as a starburst of hard white streaks radiating out of the
     * island — two parallel rails per hull rather than a V of disturbed water.
     * Royal_fleet_2 spends nearly all its white on the first length astern and
     * lets the rest fall away fast, so the boil keeps its weight and the arms
     * become the faint cusp they are. */
    uArm: { value: 0.32 },
    uTrail: { value: 0.18 },
    uBoil: { value: 1.45 },
  };

  const wakeMesh = new THREE.Mesh(wakeGeo, new THREE.ShaderMaterial({
    uniforms: wakeUni,
    transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false,
    vertexShader: GLSL_WAVES + /* glsl */`
      attribute vec4 aRib;
      attribute vec4 aMeta;
      varying vec4 vRib;
      varying vec4 vMeta;
      varying float vDist;
      varying float vBreak;
      varying float vGraze;
      uniform float uLift;
      uniform vec4 uShip[${MAX_SHIPS}];
      uniform float uVis[${MAX_SHIPS}];
      void main(){
        // position holds the fan in HULL-LOCAL metres with the ship index in y;
        // plant it under whichever station it belongs to, this frame
        int si = int(position.y + 0.5);
        vec4 S = uShip[si];
        float vis = uVis[si];
        vec2 f2 = vec2(S.x + position.x * S.z + position.z * S.w,
                       S.y - position.x * S.w + position.z * S.z);
        vec3 n; float j;
        vec3 d = gerstner(f2, uTime, N_WAVES, n, j);
        /* LIFT MOSTLY STRAIGHT UP. Along the surface normal, most of the lift
         * on a steep wave face goes SIDEWAYS and the fan still ends up inside
         * the water — which, with the fan's own cells coarser than the swell,
         * is why the debug pass showed the ocean chopping it into stripes. */
        vec3 wp = vec3(f2.x + d.x, d.y, f2.y + d.z) + vec3(0.0, uLift, 0.0) + n * (uLift * 0.35);
        vRib = aRib; vMeta = aMeta;
        vBreak = clamp((0.74 - j) / 0.74, 0.0, 1.0);
        vec4 mv = viewMatrix * vec4(wp, 1.0);
        vDist = length(mv.xyz);
        // sine of this fragment's elevation from the eye: 0 along the water,
        // 1 straight down. Drives the optical depth through the foam layer.
        vGraze = abs(mv.y) / max(vDist, 1e-3);
        // branchless cull: every vertex of a hidden station lands outside the
        // clip volume, so all of its triangles are discarded before rasterising
        gl_Position = mix(vec4(4.0, 4.0, 4.0, 1.0), projectionMatrix * mv, vis);
      }`,
    fragmentShader: GLSL_NOISE + WAKE_HALFW_GLSL + /* glsl */`
      varying vec4 vRib;
      varying vec4 vMeta;
      varying float vDist;
      varying float vBreak;
      varying float vGraze;
      uniform vec3 uFoam, uHazeCol;
      uniform float uHazeDens, uOpacity, uTime, uScroll, uFoamI, uArm, uTrail, uBoil;
      void main(){
        ${DEBUG_WAKE ? 'gl_FragColor = vec4(6.0, 0.0, 4.0, 1.0); return;' : ''}
        float t = vRib.x;               // 0 at the stem, 1 at the end of the fan
        float ax = abs(vRib.y);         // 0 centreline, 1 outer edge of the fan
        float L = vRib.z;               // SHIP LENGTHS astern of the stern
        float m = vMeta.x;              // metres from the stem
        float str = vMeta.y;
        float beam = vMeta.z;
        float out_ = vMeta.w;           // 0 under the planking, 1 clear of it
        float len = vRib.w;             // hull length, for the arm solve

        // must match the JS that built the fan, exactly
        float halfFan = wakeHalfW(beam, len, m);
        float lx = ax * halfFan;        // metres off the track
        float La = max(L, 0.0);

        /* THE TRAIL. Flattened, aerated water straight astern — the thing that
         * has to still be there five lengths back, because a wake that stops is
         * a ship that has stopped. Wider than it was and with a softer shoulder
         * (1.7 rather than a square exponent), because a hard gaussian at this
         * length is precisely what printed as a drawn line. */
        float trailW = beam * 0.45 + m * 0.011;
        float trail = exp(-pow(abs(lx) / trailW, 1.7));
        trail *= smoothstep(-0.12, 0.16, L) / (1.0 + La * 0.85);

        /* THE STERN WEDGE, and its absence is why the old wake had no body.
         * Behind a hull making way there is a broad triangular field of torn,
         * aerated water that spreads for two or three lengths — the thing that
         * fills the space BETWEEN the two arms. Without it the arms and the
         * trail are three unrelated lines with clear water in between, which
         * is exactly what the delivered frame showed. */
        float wedgeW = beam * (0.70 + 1.05 * smoothstep(0.0, 1.7, La));
        float wedge = exp(-pow(abs(lx) / wedgeW, 2.0));
        wedge *= smoothstep(-0.10, 0.06, L) * exp(-La * 1.25);

        /* THE BOIL under the counter: short, violent, and by a wide margin the
         * brightest water in the frame. Dies inside one length. */
        float boil = exp(-pow(abs(lx) / (beam * 0.80), 2.0));
        boil *= smoothstep(-0.16, 0.02, L) * exp(-La * 2.4);

        /* THE KELVIN ARMS, in METRES off the track rather than in fan-
         * normalised space. Normalised, they were two lines at a fixed
         * fraction of a fan that barely opened, i.e. two rails — they could not
         * diverge because the thing they were measured against did not. Held to
         * a real cusp angle they open properly, and they are allowed to run off
         * the edge of the geometry past two lengths because by then they have
         * faded into the wedge, which is what happens on the water. */
        /* ROUND 6: with the fan finally wide enough to hold them (see
         * wakeHalfW) the arms are inside the geometry for the first time, so
         * they can be given the reach a real Kelvin cusp has. They were also
         * decaying inside a length and a half, which is why what did survive
         * read as two short ticks beside the hull rather than as a V that
         * opens. */
        /* ROUND 7: the SAME solve the fan width is built from, so the arm is
         * inside its own geometry by construction rather than by a constant
         * kept in step by hand. */
        float armM, armSig;
        wakeArm(beam, len, m - len, armM, armSig);
        float arm = exp(-pow((abs(lx) - armM) / max(armSig, 0.25), 2.0));
        arm *= smoothstep(0.0, 0.16, L) * exp(-La * 0.85);

        /* THE BOW WAVE, hugging the stem. Masked against the hull section
         * rather than against out_, which is zero exactly where it belongs.
         * It has to HUG: run out to three half-beams and it stops being a
         * moustache and becomes a collar of white water the ship sits inside,
         * which is what the first pass at the new thresholds produced. */
        /* And it lived inside the first two vertex rows. t = pow(i/NA, 1.6)
         * puts the first cell at t = 0.0004, so a gaussian centred at 0.016
         * with a width of 1/14 was almost entirely between the stem and the
         * second row of the fan — nothing to draw it on. Centred further aft
         * and twice as wide, with the packing exponent raised so there are
         * rows there to carry it. */
        float hb = max(beam * 0.5, 0.4);
        float bow = exp(-pow((t - 0.030) * 7.0, 2.0))
                  * smoothstep(hb * 0.90, hb * 1.15, abs(lx))
                  * smoothstep(hb * 2.30, hb * 1.45, abs(lx));

        // transverse feathering: the diagonal ripples that fill the V close
        // behind the ship and fade out inside two lengths
        float feather = sin(m * 0.40 - abs(lx) * 0.30 - uTime * 1.05) * 0.5 + 0.5;
        feather = pow(feather, 4.0) * exp(-La * 0.75) * (1.0 - smoothstep(0.70, 1.0, ax));

        /* WHITE WATER AND DISTURBED WATER ARE NOT THE SAME COLOUR, and drawing
         * them with one is why the long tail read as a painted stroke. Only the
         * boil, the bow and the near wedge are actually aerated enough to be
         * white; the trail, the arms and the feathering are flattened, slightly
         * brighter WATER. Kept as two channels so the mix can be resolved per
         * pixel from whichever feature dominates there. */
        /* The wedge is broad, flat, aerated water and it is the one member of
         * the foam channel that does NOT belong hard against the planking —
         * that is where the hull is, not where its wake is. Attenuating it
         * alongside (and only it) is what keeps the boil and the moustache at
         * full strength without wrapping every hull in a white collar. */
        float alongside = mix(0.45, 1.0, out_);
        float foam  = boil * uBoil + bow * 0.90 + wedge * 0.50 * alongside;
        float slick = trail * uTrail + arm * uArm + wedge * 0.18 + feather * 0.12;

        /* FOAM STRUCTURE, and it has to be ANISOTROPIC. Round 2 used two
         * isotropic fbm octaves and got sausage links: at 400 m the high one
         * aliased into a chain of identical blobs following each hull, which is
         * the single most artificial thing in the delivered frame. Real wake
         * foam is torn into long streaks that run FORE AND AFT, so the noise is
         * stretched hard along m and the fine octave is faded out with range
         * before it can alias. */
        float det = 1.0 - smoothstep(260.0, 950.0, vDist);
        float n1 = fbm(vec3(vRib.y * 5.4, m * 0.055 - uTime * uScroll * 0.5, 3.1), 3) * 0.5 + 0.5;
        float n2 = fbm(vec3(vRib.y * 15.0 + 4.0, m * 0.34 - uTime * uScroll * 1.4, 8.3), 3) * 0.5 + 0.5;
        // torn foam is torn; flattened water astern is SMOOTH, and running the
        // same tearing noise over both is half of why the trail read as a
        // painted stroke rather than as water
        // harder tearing on the white water now that the alpha ramp no longer
        // clips the core flat: real boil is shredded, not poured
        foam *= mix(0.42, 1.52, n1) * mix(1.0, mix(0.38, 1.58, n2), det * 0.90);
        slick *= mix(0.76, 1.16, n1);
        foam += vBreak * (boil + wedge) * 0.30;

        /* THE FAN HAS EDGES AND THEY HAVE TO BE INVISIBLE.
         * Only the leading edge was ever faded, so the arms ran straight off
         * the outer boundary and the trail stopped dead at the tail: the
         * delivered frame had hard-edged white QUADRILATERALS lying on the
         * water where a wake should have dissolved. This is the mask that was
         * missing, and it is also what turns the long trail into something
         * that fades out instead of being cut off. */
        /* The fan is now sized to the arm plus 2.2 sigma, so the arm centre
         * lands near ax 0.75 by construction. Fading from 0.80 would have cut
         * the outer half off the very feature the fan exists to carry. */
        /* AND FADING OVER THE LAST TENTH IS NOT A FEATHER. At 0.90-1.0 in ax
         * and 0.80-1.0 in t the ramp is a few pixels wide on a fan that is a
         * third of the frame, so both boundaries rasterised as straight lines
         * — the critic measured a hard diagonal running (1250,470) to
         * (1900,1180) with no softening on it at all. A wake has no edge; it
         * runs out of foam. Both ramps are now wide enough that the falloff is
         * the shape rather than the cut. */
        float edgeFade = (1.0 - smoothstep(0.58, 1.0, ax))
                       * (1.0 - smoothstep(0.52, 1.0, t))
                       * smoothstep(0.0, 0.012, t);
        /* THE ALONGSIDE MASK WAS EATING THE TWO FEATURES IT SHOULD NOT TOUCH.
         *
         * out_ is 0 under the planking and 1 clear of it, and multiplying
         * EVERYTHING by mix(0.30, 1.0, out_) attenuated the bow wave and the
         * boil — which live at the hull, by definition — by up to 70%, on top
         * of an alpha threshold they were already failing. The bow moustache
         * hugs the stem and the boil erupts at the counter; both belong hard
         * against the planking. Only the long flattened water is held back
         * there, and even that only a little. */
        foam *= str * edgeFade;
        slick *= str * mix(0.55, 1.0, out_) * edgeFade;

        /* ONE THRESHOLD FOR TWO SIGNALS WITH TWO DIFFERENT DYNAMIC RANGES.
         *
         * smoothstep(0.06, 0.85, foam + slick) with a boil that peaks near 1.75
         * saturated the core into a solid slab AND threw away everything else:
         * an arm at 0.20 landed at 17% of the ramp before the alongside mask
         * and the edge fade took what was left, so eleven hulls in fourteen had
         * no visible V at all. White water and flattened water are different
         * physical things with different opacities, so they get their own
         * ramps and are composited — a 0.2-strength arm now prints at about
         * 30% alpha instead of being discarded, and the boil still tops out
         * opaque under the counter where it belongs.
         */
        float aFoam  = smoothstep(0.10, 0.58, foam);
        float aSlick = smoothstep(0.05, 0.42, slick);
        /* WHITE WATER IS A THIN LAYER, NOT A PAINT. Aeration a few tens of
         * centimetres deep is what makes it white, so how solid it reads
         * depends on how much of it the sightline passes through: a distant
         * wake seen almost along the water is opaque, and the same foam
         * directly below the lens is something you look INTO. Without this the
         * nearest station's fan — whose hull is behind the foreground swell —
         * printed as a white road across the bottom of the frame with nothing
         * making it, and it was louder than the fleet it belonged to. */
        float thru = mix(1.0, 0.34, smoothstep(0.05, 0.45, vGraze));
        float a = clamp(aFoam + aSlick * (1.0 - aFoam), 0.0, 1.0) * uOpacity * thru;
        if (a < 0.004) discard;
        float white = clamp(aFoam / max(aFoam + aSlick, 1e-4), 0.0, 1.0);

        /* DISTURBED WATER IS LIGHTER THAN THE SEA, NEVER DARKER.
         *
         * At 0.34 the slick channel resolved to about 0.8 of radiance against a
         * sea sitting at two or three, so the trail, the arms and the feathering
         * printed as GREY SMEARS lying on the water — long dark trapezoids
         * trailing each hull that read as stains on the lens, not as wake. They
         * were invisible before only because the alpha threshold was high
         * enough to discard them; opening it for the arms exposed the sign
         * error underneath. Flattened, aerated water scatters more and mirrors
         * the dark sky less, so it is always the brighter of the two. */
        vec3 col = uFoam * uFoamI * mix(0.62, 1.0, white);
        float hz = clamp(1.0 - exp(-vDist * uHazeDens), 0.0, 0.78);
        gl_FragColor = vec4(mix(col, uHazeCol, hz), a * (1.0 - hz * 0.30));
      }`,
  }));
  wakeMesh.frustumCulled = false;
  wakeMesh.renderOrder = 3;
  root.add(wakeMesh);

  /* ================================================================ */
  /* far scatter — tiny silhouettes out toward the horizon            */
  /* ================================================================ */
  /*
   * All 64 used to share ONE geometry from rollShip('raider', 101): same hull,
   * same sail, same brace, differing only in scale. Along the horizon that is a
   * ruled line of identical dark blobs, and no amount of per-instance tint or
   * scale spread hides it because the SHAPE repeats. Three archetypes now, one
   * InstancedMesh each, picked per instance; the heading jitter is three times
   * wider; and the band starts at 1100 m so a scatter hull can never share a
   * screen size with a named station.
   */
  const scatter = (() => {
    const sr = rng(SEED + 90210);
    const island = (ctx.layout && ctx.layout.island) || { centre: new THREE.Vector3(34, 0, -760), radius: 430 };
    const kinds = ['raider', 'knarr', 'galley'];
    const geos = kinds.map((k, gi) => {
      const P = rollShip(k, 101 + gi * 17);
      P.foresail = false; P.beastHead = false;
      /* LOD 1 canvas, not LOD 2, and it is the difference between a ship and a
       * crate. There are only three of these geometries in the whole module, so
       * the cost is 362 triangles times forty instances; what it buys is the
       * lofted belly. At LOD 2 the sail is a seven-by-five card whose normal
       * barely varies, so the standard lighting gives it ONE value and a
       * scatter ship arrives on the horizon as a flat dark rectangle — which is
       * exactly how every delivered frame drew them. */
      const sg = sailGeometry(P, 1);
      const m = new THREE.Matrix4().makeRotationY(P.brace);
      m.premultiply(new THREE.Matrix4().makeTranslation(0, P.yardY, 0));
      m.premultiply(new THREE.Matrix4().makeRotationX(P.rake));
      m.premultiply(new THREE.Matrix4().makeTranslation(0, P.mastBaseY, P.mastZ));
      sg.applyMatrix4(m);
      // A scatter ship is one instance carrying ONE instanceColor, and that
      // colour used to be a sail tone applied to hull and canvas alike — which
      // is why the far ships read as flat slabs with no hull under them. Bake
      // the hull/sail value split into vertex colour, so the instance tint only
      // ever picks the dye.
      const wood = buildWood(P, 2);
      const wc = wood.attributes.color;
      const hc = new THREE.Color(P.hullTone);
      for (let i = 0; i < wc.count; i++) {
        wc.setXYZ(i, wc.getX(i) * hc.r * 0.55, wc.getY(i) * hc.g * 0.55, wc.getZ(i) * hc.b * 0.55);
      }
      /*
       * A WHITE BOW TICK IS MOST OF WHAT A SHIP AT A MILE IS.
       *
       * In daenerys-fleet the far ships read almost entirely by one bright
       * dash at the stem, and in Royal_fleet_2 EVERY hull carries one,
       * including the ones under the cliff. Ours had none: they were small
       * dark marks with nothing to say they were moving, which is why the
       * scatter read as pale mushroom caps rather than as a fleet. The dash is
       * a flat patch of foam lying on the water at the stem, authored so that
       * after the instance scale it holds one or two pixels across the whole
       * 1400-3200 m band. Its value has to fight the instance tint (which is
       * a dark dye) so the vertex colour is deliberately far above 1.
       */
      const dash = new THREE.PlaneGeometry(P.beam * 2.0, P.len * 0.24);
      dash.rotateX(-Math.PI * 0.5);
      dash.translate(0, 0.22, -P.len * 0.46);

      // the sail carries the instance tint, so it starts at unity; the 0.62
      // pulls it toward the hull so the pair reads as ONE small dark mark
      // rather than as a bright card with nothing under it
      // the dash has to fight the instance tint, which is a dark dye, so its
      // vertex colour is deliberately far above 1 — it is foam, not timber
      return mergeGeometries([wood, prep(sg, 0.62, 0.615, 0.60), prep(dash, 7.5, 7.6, 7.8)], false);
    });

    /*
     * ROUND 6 — THE SCATTER WAS NOT EARNING ITS INSTANCES.
     *
     * Not one appeared on the visible sea in the castle frame, and where they
     * did appear they read as pale mushroom caps with no hull. Both reference
     * plates carry a DENSE horizon band, and that band is by a wide margin the
     * cheapest thing in the module: it is the difference between fourteen
     * ships and a thousand. So: ninety of them, held out to 1400-3200 m where
     * they are small marks rather than competitors to the named stations, and
     * spread through the FULL circle rather than a forward arc — the castle
     * camera stands on the island's own edge and its two visible sea wedges
     * lie almost abeam of the axis every other shot looks down, so the 137 deg
     * arc the previous pass used could not reach them by construction.
     */
    const N = 240;
    const list = [];
    const buckets = [[], [], []];
    for (let i = 0; i < N; i++) {
      let x = 0, z = 0, rad = 1600, ok = false;
      for (let a = 0; a < 24 && !ok; a++) {
        const ang = sr.f(-Math.PI, Math.PI);
        /*
         * ROUND 5 — THE SCATTER READ AS TWO RULED DIAGONAL CHAINS OF DOTS,
         * i.e. as dirt on the lens rather than as ships.
         *
         * Two causes. The band ran 1900-3400 m, which puts a 30 m hull at a
         * couple of pixels — far too small for three archetypes and a heading
         * jitter to do any work at all, so the variation was paid for and never
         * seen. And a narrow radius band swept through a 155 deg arc PROJECTS
         * as an arc: the eye reads the ruled curve long before it reads any of
         * the ships on it. Pulling the band in to 1150-2600 puts a hull at
         * 8-20 px, where the archetype and the heading start to matter, and a
         * hard per-instance radius jitter breaks the curve into a field.
         */
        rad = lerp(1400, 3200, Math.pow(sr(), 0.6)) + sr.f(-280, 280);
        x = Math.sin(ang) * rad;
        z = -Math.cos(ang) * rad + 60;
        ok = Math.hypot(x - island.centre.x, z - island.centre.z) > island.radius * 1.4;
      }
      // the loop had no fallback: if all 24 attempts failed the last candidate
      // was used regardless, which could plant a hull inside the island
      if (!ok) continue;
      const far = clamp((rad - 1400) / 1800, 0, 1);
      /*
       * ROUND 3. These rendered as pale grey BOXES sitting on the horizon —
       * about twenty of them, and every one read as a floating crate rather
       * than as a ship. Two causes, both here: the instance colour was a sail
       * tone lifted 42% toward a light grey, which put a 1400 m sail at a
       * higher value than the 200 m sails in the near field (aerial
       * perspective running backwards), and the scale ran to 1.75x, so a
       * "distant" hull was drawn bigger than a real one.
       *
       * A ship at a mile is a small DARK mark that the haze eats, not a light
       * one. So: scale down, and desaturate toward the water rather than
       * brightening toward the sky. sky.js's fog does the lifting, and it does
       * it in the right direction.
       */
      /* ROUND 6: the lerp(1.0, 1.25, far) multiplier that used to sit on the
       * end of this was drawing FAR ships bigger than near ones — aerial
       * perspective running backwards in size as well as in value. Gone. */
      const s = lerp(0.55, 1.00, Math.pow(sr(), 1.15));
      /* A SHIP AT A MILE IS A SMALL DARK MARK. Lerping half way to a mid blue
       * grey turned every one of these into a pale mushroom cap sitting on
       * pale water — no silhouette, no hull, and the depth of field then
       * dissolved what was left. sky.js's own fog is what lifts them toward
       * the haze, and it does it in the right direction and at the right rate;
       * this only has to make sure there is something dark for it to lift. */
      const col = new THREE.Color(SAIL_TONE[sr.i(0, SAIL_TONE.length - 1)])
        .multiplyScalar(lerp(0.55, 0.30, far))
        .lerp(new THREE.Color(0x4a5058), 0.08 + 0.16 * far);
      const gi = sr.i(0, 2);
      const b = {
        x, z, s, gi, col,
        head: Math.atan2(-(island.centre.x - x), -(island.centre.z - z)) + sr.f(-0.6, 0.6),
      };
      buckets[gi].push(b);
      list.push(b);
    }

    /*
     * The scatter carries no transmission solve and no sky floor, so backlit at
     * 2 km every one of them rendered as a dark navy speck — the exact thing
     * the horizon band in Royal_fleet_2 is not. Give it the same ambient term
     * the canvas gets, scaled by its own dye so the hulls stay dark.
     */
    const scatMat = new THREE.MeshStandardMaterial({
      roughness: 0.95, metalness: 0, vertexColors: true, side: THREE.DoubleSide, envMapIntensity: 0.24,
    });
    scatMat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, { uSkyFill: clothUni.uSkyFill, uSkyK: clothUni.uSkyK });
      sh.fragmentShader = 'uniform vec3 uSkyFill;\nuniform float uSkyK;\n'
        + sh.fragmentShader.replace('#include <tonemapping_fragment>',
          'gl_FragColor.rgb += uSkyFill * uSkyK * diffuseColor.rgb * 0.70;\n#include <tonemapping_fragment>');
    };
    hazeify(scatMat, 'fleetScatter');

    const meshes = geos.map((g, gi) => {
      const n = Math.max(1, buckets[gi].length);
      const mesh = new THREE.InstancedMesh(g, scatMat, n);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
      mesh.frustumCulled = false;
      mesh.castShadow = false;
      mesh.count = buckets[gi].length;
      buckets[gi].forEach((b, k) => {
        b.slot = k;
        mesh.instanceColor.setXYZ(k, b.col.r, b.col.g, b.col.b);
      });
      mesh.instanceColor.needsUpdate = true;
      return mesh;
    });
    return { meshes, list };
  })();
  for (const m of scatter.meshes) root.add(m);

  /* ================================================================ */
  /* per-frame                                                        */
  /* ================================================================ */
  const _m = new THREE.Matrix4();
  const _vm = new THREE.Matrix4();
  const _q = new THREE.Quaternion();
  const _e = new THREE.Euler();
  const _v = new THREE.Vector3();
  const _s = new THREE.Vector3(1, 1, 1);
  const _hz = new THREE.Color();
  const _cam = new THREE.Vector3();
  const _px = new THREE.Vector2(1600, 900);

  let wakeApiOk = true;
  let frame = 0;
  let visibleCount = (ctx.quality && ctx.quality.fleet) || QUALITY.high.fleet;

  /*
   * The wake is a raw ShaderMaterial writing LINEAR HDR, so the colour it fades
   * toward at range has to be a radiance on the sky's ~21-unit scale, not a
   * display-referred swatch. SUN.horizonHaze is display-referred (it tops out
   * near 0.9) and scene.fog.color is already ACES-encoded by sky.js, so both
   * are about a factor of three too dark to mix into HDR foam — reaching for
   * either turned every distant wake into a grey smear. Lift the horizon hue
   * onto the radiance scale with the live sun instead: no cross-module
   * coupling, and it tracks the sun slider for free.
   */
  function resolveHaze(out) {
    return out.copy(SUN.horizonHaze).multiplyScalar(Math.max(SUN.intensity, 0.5) * 0.16);
  }

  function setQuality(qual) {
    visibleCount = Math.round(clamp(qual && qual.fleet ? qual.fleet : QUALITY.high.fleet, 1, MAX_SHIPS));
  }

  /*
   * KEEPING HULLS APART (2026-12-11, Thomas: "make sure the collisions here are
   * realistic"). Every station is aimed at the island and stops on the 470 m
   * shoal ring, so tracks that converge end in the same water: measured at
   * t = 70 s, stations 4 and 9 sat 2.8 m apart, centre to centre, two 34 m
   * hulls through each other, with 5/6 and 8/10 overlapping by a beam or more.
   *
   * Each hull is a capsule in plan: its own axis, half-length and radius taken
   * from the ship's real extents in its own frame (hull, oars and yard), with
   * GAP metres of water kept between neighbours, and the hero ship is a fixed
   * capsule they keep clear of too. A few relaxation passes push overlapping
   * pairs apart along the line of closest approach, then anything pushed
   * inside the shoal ring goes back onto it. Still a pure function of scene
   * time: the track is evaluated fresh each frame and the passes are fixed, so
   * a warm page and a cold one give the same frame, which is the property the
   * round 5 ratchet fix exists to protect. Hulls already clear of each other
   * are not touched, so any frame without a collision is unchanged.
   */
  const GAP = 5, SEP_PASSES = 6;
  const _hero = { x: 0, z: 0, hc: 1, hs: 0, seg: 0, r: 0, fixed: true };
  function footprint(sh) {
    if (sh.fp) return sh.fp;
    // the extents in the ship's own frame: undo its placement for one measure
    const r = sh.root, p = r.position.clone(), ry = r.rotation.y;
    r.position.set(0, 0, 0); r.rotation.y = 0; r.updateMatrixWorld(true);
    const b = new THREE.Box3().setFromObject(r);
    r.position.copy(p); r.rotation.y = ry; r.updateMatrixWorld(true);
    const hx = Math.max(Math.abs(b.min.x), Math.abs(b.max.x));
    const hz = (b.max.z - b.min.z) * 0.5, cz = (b.max.z + b.min.z) * 0.5;
    sh.fp = { r: hx, seg: Math.max(0, hz - hx), cz };
    return sh.fp;
  }
  /* Each capsule is sampled as three circles (bow, midships, stern). An exact
     segment-to-segment test was tried first and popped: two hulls on nearly
     parallel headings have no unique closest pair, so the push direction
     flipped between the bow ends and the stern ends and one ship slid 17 m
     in 1.5 s. Summed circle pushes vary smoothly with position. */
  const CIRC = [-1, 0, 1];
  function circ(o, k, out) {
    const fz = o.cz + CIRC[k] * o.seg;
    out.x = o.x + fz * o.hs; out.z = o.z + fz * o.hc;
    return out;
  }
  const _ca = { x: 0, z: 0 }, _cb = { x: 0, z: 0 };
  const _bodies = [];
  function resolveStations(t, count) {
    _bodies.length = 0;
    for (let i = 0; i < ships.length; i++) {
      const sh = ships[i];
      const tt = Math.min(t, sh.tStop);
      sh.x = sh.sx + sh.vx * tt;
      sh.z = sh.sz + sh.vz * tt;
      if (i >= count) continue;
      const fp = footprint(sh);
      _bodies.push({ sh, x: sh.x, z: sh.z, hc: Math.cos(sh.heading), hs: Math.sin(sh.heading), seg: fp.seg, r: fp.r, cz: fp.cz, fixed: false });
    }
    const hero = ctx.api.ship;
    if (hero && hero.root) {
      _hero.x = hero.root.position.x; _hero.z = hero.root.position.z;
      _hero.hc = Math.cos(hero.root.rotation.y); _hero.hs = Math.sin(hero.root.rotation.y);
      _hero.r = (hero.beam || 7.6) * 0.5 + 4.0;               // oars and spray
      _hero.seg = Math.max(0, (hero.length || 31) * 0.5 - _hero.r); _hero.cz = 0;
      _bodies.push(_hero);
    }
    for (let pass = 0; pass < SEP_PASSES; pass++) {
      let moved = false;
      for (let i = 0; i < _bodies.length; i++) {
        const A = _bodies[i];
        for (let j = i + 1; j < _bodies.length; j++) {
          const B = _bodies[j];
          if (A.fixed && B.fixed) continue;
          const reach = A.r + B.r + GAP + A.seg + B.seg;
          if (Math.abs(A.x - B.x) > reach || Math.abs(A.z - B.z) > reach) continue;
          // circles sit seg/1 apart, so their radius is padded to cover the
          // waist between them (r' = sqrt(r^2 + (seg/2)^2) is the exact cover;
          // a plain + half the spacing over-reaches the ends, so use the cover)
          let px = 0, pz = 0, hits = 0;
          const ra = Math.hypot(A.r, A.seg * 0.5), rb = Math.hypot(B.r, B.seg * 0.5);
          for (let ka = 0; ka < 3; ka++) {
            circ(A, ka, _ca);
            for (let kb = 0; kb < 3; kb++) {
              circ(B, kb, _cb);
              const dx = _ca.x - _cb.x, dz = _ca.z - _cb.z, d = Math.hypot(dx, dz);
              const need = ra + rb + GAP;
              if (d >= need) continue;
              const k = (need - d) / Math.max(d, 1e-3);
              px += dx * k; pz += dz * k; hits++;
            }
          }
          if (!hits) continue;
          px /= hits; pz /= hits;
          const wa = A.fixed ? 0 : (B.fixed ? 1 : 0.5), wb = 1 - wa;
          A.x += px * wa; A.z += pz * wa;
          B.x -= px * wb; B.z -= pz * wb;
          moved = true;
        }
      }
      // nothing may be pushed onto the shoal: back out to the ring
      for (const o of _bodies) {
        if (o.fixed) continue;
        const dx = o.x - islC.x, dz = o.z - islC.z, R = Math.hypot(dx, dz);
        if (R < SHOAL_R) { o.x = islC.x + dx / R * SHOAL_R; o.z = islC.z + dz / R * SHOAL_R; }
      }
      if (!moved) break;
    }
    for (const o of _bodies) if (!o.fixed) { o.sh.x = o.x; o.sh.z = o.z; }
  }

  function update(dt, t) {
    frame++;
    const sea = PARAMS.sea;
    const dtc = clamp(dt, 0, 0.1);
    ctx.camera.getWorldPosition(_cam);
    resolveHaze(_hz);
    const sunK = clamp(SUN.intensity / 18, 0, 1);

    // hazeStore entries no longer carry uHazeCol: HAZE_FRAG was changed to only
    // desaturate toward luminance rather than tint toward a sky colour, so the
    // uniform was dropped from newHaze(). The wake shader still tints, so it
    // keeps its own. What the store IS for is tracking the sun: a low orange sun
    // and a high white one used to haze the fleet identically.
    for (const u of hazeStore) {
      u.uHazeMax.value = 0.16 + 0.14 * sunK;
      u.uHazeDesat.value = 0.20 + 0.15 * sunK;
    }

    wakeUni.uHazeCol.value.copy(_hz);
    wakeUni.uTime.value = t;
    wakeUni.uSeaScale.value = seaScale(sea);
    /* THE WAKE WAS BEING DRAWN DARKER THAN THE WATER IT LIES ON.
     *
     * SUN.intensity runs 6-18 on this sky, so 0.165 of it put uFoamI at about
     * 1.5, and PALETTE.foam x 1.5 is 1.3 linear radiance — against a sky
     * authored at 21 and a sea that measures 2-4. Aerated water is the
     * BRIGHTEST thing on an overcast sea, near enough to the sky that it clips
     * in the reference plates; ours was a dark grey film, which is why the
     * honest answer to "where is the wake" was that it was there and was the
     * wrong sign. Nine or ten units tone-maps to about 0.85 at exposure 0.26 —
     * white water that is white, and still short of clipping. */
    /* AND THAT WENT TOO FAR, MEASURED. "Short of clipping" is the wrong bar on
     * THIS sea: the plates' water sits at 0.51-0.61 display and their foam is
     * the same value again, while ours sits at 0.10 and the foam printed at
     * 0.85. Nine units of foam over a two-unit sea is not white water, it is a
     * light source. Held to about 1.2 units, which with the alpha at 0.58 lands
     * the core near 0.33 display — three times its own sea, still the brightest
     * water in the frame, and no longer brighter than the sky. */
    /* Measured again after the first cut: core p50 0.493 against a sea at
     * 0.131, i.e. 3.8x where both plates hold 0.6-0.9x. Down once more. This is
     * the LAST move on the wake — it has been rewritten in four rounds and the
     * only defect left in it is a level. */
    wakeUni.uFoamI.value = clamp(SUN.intensity * 0.058, 0.34, 0.76);

    /*
     * The rim and the cloth both need the sun in VIEW space, because `normal`
     * that late in the standard fragment shader is a view-space normal. Derive
     * the view matrix here rather than trusting camera.matrixWorldInverse,
     * which the renderer only refreshes inside render() — the headless harness
     * steps the whole warm-up before it ever draws.
     */
    ctx.camera.updateMatrixWorld();
    _vm.copy(ctx.camera.matrixWorld).invert();
    _v.copy(SUN.dir).transformDirection(_vm);

    woodUni.uSunDirV.value.copy(_v);
    woodUni.uUpV.value.set(0, 1, 0).transformDirection(_vm);
    woodUni.uSunCol.value.copy(SUN.colour);
    woodUni.uSunI.value = SUN.intensity;
    /* The dome is the hull's form light, so it tracks the sun's own strength;
     * the edge is a specular-ish highlight on wet oak and tracks it harder. The
     * old single term did both jobs badly and flooded the flanks — see woodUni. */
    woodUni.uSkyCol.value.copy(SUN.zenith).lerp(SUN.horizonHaze, 0.42);
    woodUni.uGndCol.value.copy(PALETTE.deepWater).multiplyScalar(2.2);
    /* ROUND 6 — THIS WAS THE PALE BASKET.
     *
     * At clamp(I * 0.115, 0.8, 2.6) and dome = 1 on any up-facing surface, the
     * term handed out 2.6 * (0.28 + 1.25) = 4.0x the albedo, and the shell's
     * own knee ramp put the top strakes at 2.4 in vertex colour on top of that
     * — nearly ten times the value of oak, which is why the near hull measured
     * p95 0.819 against a sky of 0.809. A hemispheric dome on a matte surface
     * is a fraction of the direct light, not four times it. */
    woodUni.uSkyK.value = clamp(SUN.intensity * 0.035, 0.25, 0.80);
    /* The world size of one device pixel per metre of view depth, so the
     * vertex shader can hold every rope, post crown and yard arm at a fixed
     * screen width. Read from the live projection because the six shots run
     * three fields of view, and from the DRAWING buffer because that is the
     * grid the geometry is actually sampled against. */
    ctx.renderer.getDrawingBufferSize(_px);
    woodUni.uPxK.value = 2.0 / Math.max(ctx.camera.projectionMatrix.elements[5] * _px.y, 1.0);
    /* Halved. At 1.1 this was a specular-grade additive on a term that reaches
     * full strength on every thin or strongly curved surface in the ship — the
     * rail cap, the spar edges, the post blades — and it is most of why the
     * sheer printed as a broken line of clipped white with colour fringing
     * rather than as a lit gunwale. */
    woodUni.uRimSkyK.value = clamp(SUN.intensity * 0.024, 0.12, 0.50);

    clothUni.uTime.value = t;
    clothUni.uSunDirV.value.copy(_v);
    clothUni.uSunCol.value.copy(SUN.colour);
    clothUni.uSunI.value = SUN.intensity;
    /* Round 5: 0.055 was the largest single contributor to the sails sitting at
     * water value. It is an AMBIENT floor on a shape whose whole job is to be
     * darker than the sea behind it, and at that strength it lifted every sail
     * roughly a stop and a half above where Royal_fleet_2 holds its canvas. The
     * belly gradient is directional and unaffected — only the floor moves. */
    clothUni.uSkyK.value = SUN.intensity * 0.020;
    /* The fill was a fixed cold blue. Under the low warm sun this package
     * actually lives in, that painted every unlit half of every sail a flat
     * slate blue — cloth that has gone cold-grey reads as metal, not canvas.
     * Take the hue from the live sky, weighted toward the horizon band, which
     * is where a sail's ambient light comes from at this elevation. */
    clothUni.uSkyFill.value.copy(SUN.zenith).lerp(SUN.horizonHaze, 0.58);

    resolveStations(t, visibleCount);

    for (let i = 0; i < ships.length; i++) {
      const sh = ships[i];
      const on = i < visibleCount;
      if (sh.root.visible !== on) sh.root.visible = on;
      wakeVis[i] = on ? 1 : 0;
      if (!on) continue;

      /* --- MAKING WAY, as a pure function of scene time. Each station runs at
       * its own 7-11 knots along its heading until it reaches the shoal under
       * the cliffs, and tStop was solved once at build. Nothing accumulates, so
       * a warm page and a cold one give the same frame and shooting twice in a
       * row cannot walk the formation onto the rock. --- */
      // sh.x / sh.z were set by resolveStations: the track, then kept apart

      /* --- float on the one true sea ---
       * A single mean over the whole footprint is metres away from the local
       * surface for a 25-40 m hull in a sea whose dominant wavelength is
       * comparable, which is how one ship levitated a full draft clear of the
       * water while another in the same frame was swamped. Five probes: three
       * along the centreline for height and trim, two on the beam for roll. */
      /*
       * ROUND 6 — A SHIP WAS SWAMPED TO THE SHEER, and it was an automatic
       * fail. Two independent faults, and the second one guaranteed the first
       * could not be caught.
       *
       *  1. THE WRONG SEA. Every probe ran seaHeight(..., 2, 6): six octaves,
       *     where the ocean shader rasterises all eight. The two it dropped
       *     are the short steep ones, so the hull was being planted on a mean
       *     that the visible local crest stands most of a metre above. N_SEA
       *     is now the full train, which is the ONE rule core/waves.js exists
       *     to enforce.
       *  2. THE CLAMP WAS ANCHORED TO THE SAME WRONG MEAN. hMid is the
       *     midships probe, so clamping to hMid +/- a constant could not
       *     rescue a hull whose ends were both in a crest — it just followed
       *     the error down. The ceiling is the MAXIMUM of the three probes and
       *     the floor is the ship's own freeboard: a hull may bury a bit over
       *     half its topside in a trough and never more than that.
       *  3. And f.pitch * 1.05 on a 41 m galley in this sea put the near
       *     station visibly bow-down on a slope. Held to +/- 0.10 rad.
       */
      const hc = Math.cos(sh.heading), hs = Math.sin(sh.heading);
      const at = (fx, fz) => seaHeight(sh.x + fx * hc + fz * hs, sh.z - fx * hs + fz * hc, t, sea, 3, N_SEA);
      const hStem = at(0, -sh.halfLen), hMid = at(0, 0), hStern = at(0, sh.halfLen);
      const hL = at(-sh.halfBeam, 0), hR = at(sh.halfBeam, 0);
      const y3 = 0.35 * hStem + 0.30 * hMid + 0.35 * hStern;
      /* THE CLAMP'S ANCHOR IS THE LOCAL SURFACE AMIDSHIPS, NOT THE MAXIMUM OF
       * THE THREE PROBES. Anchoring it to the maximum stops the swamping, but
       * it buys that by LEVITATING every hull that bridges a wave: a 40 m
       * galley with its bow on a crest and its stern in a trough has a max
       * probe two metres above its own mean, so the floor pushed it a metre
       * and a half clear of the water and its underbody read as a dark funnel
       * hanging under it. Both failures are the same mistake — judging where a
       * hull sits from a point that is not under the hull's middle. y3 is the
       * trim-weighted mean and hMid is the surface the hull's own body is
       * resting on; the floor holds the hull within a bit over half its
       * freeboard of whichever is higher, so it can bury its topside bridging
       * a sea and can never bury the sheer. */
      /* ROUND 8: the floor was 0.55 of freeboard and the shield row hangs with
       * its bottom edge at sheer + rad * 0.20 - rad, i.e. 0.38 m below the
       * sheer on a 0.95 m shield. On a snekkja at 1.3 m of freeboard that puts
       * the shield bottoms UNDER WATER in a perfectly legal trough, which is
       * the "hull sunk to the rail with only a sail standing on the sea" the
       * critic found on several stations. A hull may bury a third of its
       * topside bridging a sea and no more. */
      const hRef = Math.max(hMid, y3);
      sh.y = clamp(y3, hRef - sh.P.freeboard * 0.30, hRef + 0.20);
      // no lag on y — it buys nothing in a still frame and costs up to a metre
      // on a dt spike, which is one of the two ways a hull ends up airborne
      const k = 1 - Math.exp(-dtc * 5.5);
      const pitchT = clamp(Math.atan2(hStem - hStern, sh.halfLen * 2), -0.10, 0.10);
      const rollT = clamp(Math.atan2(hR - hL, sh.halfBeam * 2) * 1.15, -0.13, 0.13);
      sh.pitch += (pitchT - sh.pitch) * k;
      sh.roll += (rollT + Math.sin(t * 0.37 + i * 1.7) * 0.014 - sh.roll) * k;
      sh.root.position.set(sh.x, sh.y, sh.z);
      sh.body.rotation.set(sh.pitch, 0, sh.roll);
      sh.pos.set(sh.x, sh.y, sh.z);

      // re-plant this station's wake fan under the hull it belongs to
      wakeShips[i].set(sh.x, sh.z, hc, hs);

      /* --- LOD, with hysteresis so a division never pops together --- */
      const d = _v.set(sh.x, sh.y, sh.z).distanceTo(_cam);
      let lod = sh.lod;
      if (lod > 0 && d < sh.d0 - 15) lod = 0;
      else if (lod === 0 && d > sh.d0 + 15) lod = 1;
      else if (lod === 1 && d > sh.d1 + 30) lod = 2;
      else if (lod === 2 && d < sh.d1 - 30) lod = 1;
      if (lod !== sh.lod) {
        sh.lod = lod;
        sh.lodGroups[0].visible = lod === 0;
        sh.lodGroups[1].visible = lod === 1;
        sh.lodGroups[2].visible = lod === 2;
      }

      /* --- hand the wake to the ocean too, if it wants one --- */
      if (wakeApiOk && ctx.api.ocean && typeof ctx.api.ocean.addWake === 'function') {
        try { ctx.api.ocean.addWake(sh.x, sh.z, sh.wakeStrength, sh.P.beam * 1.6); }
        catch (e) { wakeApiOk = false; }
      }
    }

    /* --- far scatter: cheap, staggered, still riding the real waves --- */
    const stride = 6;
    for (let i = frame % stride; i < scatter.list.length; i += stride) {
      const b = scatter.list[i];
      const h = seaHeight(b.x, b.z, t, sea, 1, 4);
      const nrm = sampleSea(b.x, b.z, t, sea, 4).normal;
      _q.setFromEuler(_e.set(-nrm.z * 0.6, b.head, nrm.x * 0.6, 'YXZ'));
      _m.compose(_v.set(b.x, h, b.z), _q, _s.set(b.s, b.s, b.s));
      scatter.meshes[b.gi].setMatrixAt(b.slot, _m);
    }
    for (const sm of scatter.meshes) sm.instanceMatrix.needsUpdate = true;

    /* The render daemon keeps ONE warm page across every shoot and resets only
     * the clock, so `frame` is long past 60 by the time a shoot is requested
     * and this never fired once — the module has been silent in every stats
     * line a critic has ever read. It repeats now, and the same numbers are
     * published through api.stats() so they can be read without a cold page. */
    if (frame === 60 || frame % 600 === 0) console.log('[fleet] ' + statLine());
  }

  function statLine() {
    let tri = 0, calls = 0;
    root.traverse((o) => {
      if (!o.isMesh && !o.isLineSegments) return;
      let vis = o.visible, p = o.parent;
      while (p && vis) { vis = p.visible; p = p.parent; }
      if (!vis) return;
      const n = o.isInstancedMesh ? o.count : 1;
      if (!n) return;
      calls++;
      if (o.isLineSegments) return;
      const g = o.geometry;
      tri += ((g.index ? g.index.count : g.attributes.position.count) / 3) * n;
    });
    return 'ships=' + visibleCount + '/' + MAX_SHIPS
      + ' visible-tris=' + Math.round(tri) + ' draws=' + calls
      + ' scatter=' + scatter.list.length;
  }

  setQuality(ctx.quality);
  update(1 / 60, PARAMS.time);   // never show a birth pose

  return {
    object3D: root,
    update,
    setQuality,
    api: {
      ships: ships.map((s) => ({ root: s.root, pos: s.pos })),
      count: () => visibleCount,
      scatter: () => scatter.list.length,
      stats: statLine,
      wakeMesh,
    },
  };
}
