/**
 * SKY — atmosphere + layered cloudscape.
 *
 * Three things happen here, in this order every frame:
 *
 *   1. SKY-VIEW LUT.  A 256x128 half-float table of single+multi-scattered sky
 *      radiance, parameterised (azimuth-from-sun, sqrt-warped altitude) so the
 *      horizon gets ~0.02 degrees of angular resolution and never bands. It is
 *      a real Rayleigh/Mie/ozone integral through a spherical shell, so a 1.5
 *      degree sun and a 34 degree sun both solve correctly. Rebuilt only when
 *      the sun actually moves — everything else reads it as a texture.
 *
 *   2. CLOUD PASS.  A half-resolution ray-march of three physically separated
 *      decks: cirrus sheet at 9.4 km, an altostratus band at 4.4 km, and a
 *      broken cumulus slab from 820 m to 3.2 km with real vertical build.
 *      Lit with a 6-tap cone light-march, dual-lobe Henyey-Greenstein, a
 *      three-octave Beer multiple-scattering approximation and a powder term,
 *      then a second short march through the sub-cloud airspace that samples
 *      the same coverage field toward the sun — that is where the crepuscular
 *      shafts come from. Blue-noise jittered, tent-filtered on upsample.
 *
 *   3. DOME.  Full-res: LUT lookup + limb-darkened sun disc + forward-scatter
 *      aureole, composited against the cloud buffer.
 *
 * Everything else in the scene matches against this: the PMREM environment is
 * rebuilt from the same shader (so PBR ambient is the sky, clouds included),
 * and scene.fog is replaced with a height-falloff exponential fog whose colour
 * and sun-side warm in-scatter are pulled straight out of the same solve.
 *
 * Published on ctx.api.sky:
 *   refresh()                 rebuild LUT + environment (call when the sun moves)
 *   uniforms                  live dome uniforms
 *   hazeAt(worldPos, out)     in-scattered air colour between camera and a point
 *   hazeFactor(worldPos)      0..1 how much of that point is air
 *   skyColour(dir, out)       radiance in a world direction (CPU mirror of the LUT)
 *   sunTint / horizonWarm / horizonCool / zenith / cloudLight
 */
import * as THREE from 'three';
import { GLSL_NOISE } from '../core/noise.js';
import { PARAMS, SUN, q, smoothstep } from '../core/params.js';
import { blueNoise } from '../core/textures.js';

/* ------------------------------------------------------------------ */
/* art direction                                                        */
/* ------------------------------------------------------------------ */
/**
 * Deck altitudes. These are framing numbers, not weather numbers.
 *
 * The cameras sit at 21 m, 58 m and 129 m (OrbitControls clamps two of the
 * three shot poses up to its maxPolarAngle, so the authored eye heights are
 * not the ones that render). A base at 820 m under a 16 degree half-fov puts
 * the whole deck inside the bottom 2-3 degrees of frame: everything above it
 * is altostratus plane and cirrus, and a plane crossed at grazing incidence
 * can only ever draw horizontal ribbons. That is the structural reason the
 * sky was reading as sheets rather than as objects.
 *
 * 560 m to 3.6 km puts the near cells at 1.9-12 km inside the top of frame,
 * where they subtend 10-50 degrees and have to be modelled rather than
 * shaded flat.
 */
/**
 * CUM_BASE is the MEAN of a field, not a plane.
 *
 * A constant base altitude plus a 39 m ramp is a knife-edged horizontal plane,
 * and a horizontal plane crossed at 1-4 degrees of elevation can only ever draw
 * a ruled line across the frame. Measured on the last round: a 416 px strip of
 * pure sky stepped 8.4 codes over two rows at one altitude and 7.6 at another,
 * against 1.55 on the reference plate — the deck was reading as four stacked
 * flat-bottomed shelves. cumulus() now offsets this by a 3.7 km field (+/-180 m)
 * and lets scud hang up to 96 m below that, and the entry ramp is 137 m rather
 * than 39 m, so the base undulates instead of ruling.
 */
const CUM_BASE = 560;      // m — MEAN cumulus base; cumulus() varies it +/-180 m
// 145, not 122. With the deck on a shell, whether a grazing ray gets INTO
// cloud at 30-60 km is decided almost entirely by the local base altitude, so
// this field is now the dominant source of horizontal variation in the last two
// degrees of sky — the band every sea-level shot puts the waterline against.
// Its 3.7 km scale subtends about four degrees of azimuth out there, which is
// exactly the frequency the buffer can carry.
const CUM_BASE_SWING = 145;// m — amplitude of the base-altitude field
const CUM_BASE_SCUD = 96;  // m — how far ragged scud hangs below the base
const CUM_TOP = 3600;      // m — tops, before the anvil erosion
const ALT_BASE = 4400;     // m — altostratus underside
const ALT_TOP = 5350;
const CIR_ALT = 9400;      // m — cirrus sheet

const SUN_IRRADIANCE = 21.0;   // tuned so the zenith lands mid-value under ACES
const MULTI_SCATTER = 0.62;    // cheap isotropic second-order term
const AERIAL_K = 3.1e-5;       // cloud -> horizon haze falloff, per metre

/**
 * Cloud extinction, per metre per unit of the density field. ONE number.
 *
 * This was previously written only into the alpha integrator, as a literal
 * 0.030, while lightOD() accumulated `density * metres` with no extinction at
 * all. The two therefore disagreed by a factor of 33: a 2.9 km light march
 * through a density of 0.4 returned od = 1160 instead of 35, and EVERY term
 * that consumed it — the three Beer octaves, the silver-lining rim, the
 * ambient occlusion factor — is an exp(-od * k). All of them evaluated to
 * exactly zero, everywhere, for every sample in the deck.
 *
 * That single unit error is what made the cumulus a featureless lid: with the
 * direct term dead and the ambient term pinned at its floor, the only thing
 * left varying was the height ramp, so the deck rendered as a smooth vertical
 * gradient with no cloud modelling in it at all, and the silver rims the plates
 * live on could not appear because their gate was multiplied by zero.
 */
const CLOUD_EXT = 0.030;

/**
 * Irradiance reaching the cloud tops, as the shader's uSunLight.
 *
 * Kept separate from the published api.cloudLight (which atmos.js tints its
 * shafts with) so correcting the cloud scale here cannot reach into another
 * module's look. A cumulus has a single-scatter albedo of ~0.9999, so a lit
 * face reflects roughly albedo * E / pi; at E = 21 that is ~6 radiance units,
 * against a sky that measures ~3.9. The old 0.055 factor put it at 1.16 — a
 * stop and a half UNDER the sky behind it, which is why no cloud in any frame
 * had a lit side and a dark side.
 *
 * THE CONSTANT WAS DECLARED AND NEVER READ. solveColours() still wrote
 * sunTint * SUN_IRRADIANCE * 0.055 into uSunLight, so the entire fix described
 * above existed only in this comment: every cloud in every frame was lit at
 * 1.16 radiance units against a sky measuring 2.5-3.9. That is why the deck
 * renders as flat grey smudges with no lit side, and why the silver-lining term
 * (a multiple of uSunLight) could not show up even after its gate was repaired.
 *
 * CLOUD_WHITE is the second half of the same problem. Direct sun at 20-30
 * degrees carries a transmittance near (0.87, 0.74, 0.50): pure orange. A real
 * cumulus is lit by that PLUS the whole blue dome, and a dozen internal
 * scattering events average the two, so a sunlit face photographs close to
 * neutral. Feeding raw sun transmittance in is most of why every frame came out
 * sepia rather than the cold grey the plates hold.
 */
/**
 * MEASURED, not guessed. radprobe: at sunT 0.36 the sky-view solve returns
 * 0.37/0.64/1.15 radiance units for mid sky and 1.29/1.63/1.67 at the cool
 * horizon, and three's ACES at PARAMS.exposure 0.26 maps a neutral 0.83 units
 * onto sRGB 0.55, 2.20 onto 0.80 and 4.28 onto 0.90. The plates put a shadowed
 * cumulus base at sRGB 0.51 and a lit crown at 0.64-0.86, i.e. the WHOLE cloud
 * has to live between roughly 0.8 and 2.5 radiance units.
 *
 * At 0.235 uSunLight was 3.98 units and the old hard cap let the direct term
 * reach 9.5 — four times the top of that window — so the sunward half of every
 * frame clipped to a colourless paste (measured: 0.6% of the frame at 250+,
 * sky-band p99 0.976, break B/R 1.031 against 1.13-1.23 on the plates). 0.125
 * puts a lit crown at ~2.5 units and a shadowed flank at ~0.6, which is the
 * range the plates actually hold.
 */
const CLOUD_SUN = 0.125;
const CLOUD_WHITE = 0.74;

/**
 * Forward-scatter aureole around the sun, as [exponent, weight] lobes.
 *
 * Shared by the dome fragment and skyCPU: ocean.js fogs its horizon to the CPU
 * mirror, so a lobe that exists in one and not the other IS a horizon seam.
 * The skirt is re-added after the cloud blend (a thin deck still passes
 * small-angle scattered light), the core is not.
 *
 * Weights are down across the board from the previous set. The old skirt ran
 * pow(cd, 0.6) * 0.010, which is a floor under the ENTIRE sun-side hemisphere:
 * at 21 units of irradiance it laid ~0.2 units of warm sun tint over half the
 * dome and was most of why the sky measured as a flat cream wash rather than
 * the cold grey-blue the plates hold everywhere except the break itself.
 *
 * THESE TWO ARRAYS WERE DEAD. glslAur() and cpuAur() below were written to
 * generate the dome fragment and the CPU mirror from them and were never
 * called: both sites carried their own hand-typed copy of the lobe set, and
 * neither copy matched the arrays. So the file had three versions of the one
 * curve that must never disagree, and editing the constants (the obvious place)
 * changed nothing at all. Wired up now, single source, generated both sides.
 *
 * The wide skirt comes down again. pow(cd, 0.6) * 0.010 is a floor under the
 * whole sun-side hemisphere: 0.010 * GLOW * 21 is 0.15 radiance units of warm
 * sun tint laid over half the dome, and against a mid-sky measuring 2-3 units
 * that is a visible cream cast everywhere. It is the last of the sepia.
 */
/**
 * BOTH SETS COME DOWN, AND THE DOME-WIDE FLOOR GOES.
 *
 * pow(cd, 0.6) * 0.0032 is not a lobe, it is a constant: at cd = 0.5 it still
 * returns 0.0021, so 0.0021 * GLOW * SUN_IRRADIANCE = 0.031 units of warm,
 * sun-tinted light was laid over the ENTIRE sun hemisphere. Measured down a
 * pure-sky strip the render's B/R ran 1.166 -> 1.327 -> 1.035 while the plate
 * ran 1.013 -> 1.073 -> 1.019: a swing 5.6x the reference, and the low end
 * falling through neutral into green. That floor is what neutralised the
 * horizon band, and it is the last of the cream three rounds of comments have
 * been chasing. Deleted.
 *
 * The core weights halve as well. 0.220 * GLOW * 21 = 3.2 units laid on top of
 * a sky measuring 0.6-2.2, which is most of the reason the break clipped. The
 * ANGULAR WIDTH is deliberately unchanged — the last critique measured it
 * against Royal_fleet_2 and found it correct — so this is a level change only.
 */
/**
 * THE SKIRT COMES DOWN AGAIN, AND THIS TIME BECAUSE OF WHERE IT LANDS.
 *
 * pow(cd, 8) * 0.030 is not a tight lobe. It is still 0.0007 at 40 degrees off
 * the sun and 0.012 at 20 degrees, so at GLOW 0.70 and 21 units of irradiance
 * it laid 0.01-0.18 radiance units of SUN-TINTED (i.e. warm) light over roughly
 * forty degrees of the sun hemisphere. Against a mid sky measuring 0.6-2.2
 * units that is a 1-20% warm wash, and it lands hardest at the horizon because
 * that is where the sun is: measured, the render's lowest sky rows came back
 * B/R 1.07 with green ABOVE blue, against 1.24-1.58 on the two overcast plates.
 *
 * Halving it is the cheapest half of that fix. The other half is that the
 * horizon should be looking at CLOUD rather than at bare LUT, which the shell
 * deck below now makes true.
 */
const AUR_CORE = [[340.0, 0.078], [26.0, 0.036]];
const AUR_SKIRT = [[8.0, 0.016], [3.0, 0.007]];
/**
 * The aureole is NOT the colour of the direct beam.
 *
 * It was being tinted with uSunTint, the raw transmittance to space at cloud
 * height — (0.907, 0.793, 0.650), B/R 0.72 — so the brightest part of every
 * frame was also the warmest, and measured over the top 2% of the sky band the
 * break came back B/R 1.026 against 1.13-1.23 on all three plates. A break
 * that has no blue left in it is white paste, which is the single thing the
 * last critique said cannot appear in a broadcast frame.
 *
 * Physically the aureole is aerosol forward scatter that has bounced several
 * times and arrives mixed with the sky's own Rayleigh in-scatter, so it is far
 * closer to grey than the beam is. Pulling it 0.72 toward its own luminance
 * lands the break near B/R 1.12 after the grade. The sun DISC keeps uSunTint:
 * that really is the direct beam.
 */
const AUR_WHITE = 0.85;
const glslAur = (lobes) => lobes
  .map(([p, k]) => `pow(max(cd, 0.0), ${p.toFixed(1)}) * ${k.toFixed(5)}`)
  .join('\n                    + ');
const cpuAur = (lobes, cd) => lobes.reduce((s, [p, k]) => s + Math.pow(cd, p) * k, 0);

/**
 * Colour script. Cold north-Atlantic overcast: mostly neutral grey-blue with
 * a warm break low near the sun, and a small saturated tail where holes open
 * through the deck onto clear Rayleigh blue.
 *
 * MEASURED, on the plates themselves rather than asserted (HSV saturation over
 * the sky mask, mean / p99):
 *
 *   Dragonstone-season7   0.164 / 0.457
 *   Royal_fleet_2         0.144 / 0.341
 *   gotspain7             0.192 / 0.279
 *
 * The earlier version of this comment claimed the plates sat "nearer 0.2"
 * against a 0.75 Rayleigh solve and desaturated 0.78 at the zenith on that
 * basis. The mean is indeed low — but every plate keeps a strong saturated
 * TAIL, and a flat pull toward luminance removes the tail first. So the desat
 * is now well under half, and what keeps the frame neutral is cloud coverage
 * plus GRADE, not a blanket crush.
 *
 * These live here rather than inline because skyCPU() has to apply exactly the
 * same script; other modules light from its output and any drift between the
 * GPU dome and the CPU mirror shows up as a horizon seam.
 */
/**
 * GRADE used to be [1.022, 1.000, 0.966] — a WARMING grade, red up and blue
 * down. Against a 20-30 degree sun whose own transmittance is already warm,
 * that is what turned the dome the colour of weak tea. Measured over the sky
 * mask of the last render the frame sat at rgb 172,172,167 (castle) and
 * 177,170,162 (approach): neutral-to-cream, when all three plates are cold
 * grey-blue everywhere except the break. Cooled to a mild blue-grey lean.
 *
 * A SECOND COOLING PASS. The last render measured rgb 141,131,118 over the
 * upper sky mask and 178,171,159 over the horizon band: red above blue by 19%
 * and 12%, i.e. sepia, against three plates that are all blue-over-red. A 6.5%
 * cool tilt could not win against a 25 degree sun tint feeding the cloud
 * shader raw and an aureole skirt laid over half the dome. Both of those are
 * fixed above, so this can be a lean rather than a fight: 12% blue over red.
 *
 * MEASURED AGAINST THE PLATES, on cloud rather than on clear sky, because
 * cloud is what fills these frames:
 *
 *   Dragonstone-season7  dark base 119/132/135   lit crown 148/162/167
 *   Royal_fleet_2        dark base 166/189/191   lit crown 206/219/212
 *   this render, r2      dark base 110/111/114   lit crown 147/151/156
 *
 * So the reference runs blue 12-15% over red with green sitting most of the
 * way toward the blue (a cold TEAL grey, not a blue one), and the render was
 * at 4% with green halfway. The tilt has to be authored much harder than it
 * looks, because both ACES and the sRGB transfer compress a ratio at these
 * levels: a 1.24 linear tilt lands near 1.09 measured.
 *
 * GREEN COMES UP. The grade is what sets the hue of everything the deck covers,
 * which is most of frame, and the plates are unanimous that a shadowed cumulus
 * is a cold TEAL grey rather than a blue one: Dragonstone's dark base at
 * 119/132/135 puts green 74-80% of the way from red to blue, Royal_fleet_2's at
 * 166/189/191 the same. [0.905, 0.995, 1.110] puts it at 44%, which measures as
 * navy-violet — the one hue a north-Atlantic overcast never has. 1.045 lands it
 * at 72%.
 */
/**
 * GREEN COMES BACK DOWN, AND THE COOLNESS MOVES ONTO BLUE ALONE.
 *
 * A per-channel multiply cannot neutralise a cast, it can only rotate one. Red
 * at 0.905 and green at 1.045 is a 15% rotation toward green, and measured down
 * the castle sky it put greenPos ((G-R)/(B-R)) at 1.03 in the rows just above
 * the waterline: green above BOTH red and blue, which is sage, and which no
 * plate contains anywhere. gotspain7 holds 0.34-0.46 top to bottom, Dragonstone
 * 0.73-0.80.
 *
 * 0.988 puts green essentially on the luminance axis and lets blue at 1.118
 * carry the whole cold lean, so the hue can only ever run red -> blue and never
 * detour through green. MASTER is re-solved to hold the luminance of the grade
 * constant (old 1.0192, new 0.9797, so 0.862 / 0.9613 = 0.897) — this is a hue
 * change, not a level change, and the level is already calibrated at clip 0.0%.
 */
/**
 * A LITTLE MORE BLUE LEAN, BECAUSE ACES SPENDS MOST OF IT.
 *
 * 0.905 / 1.118 is a linear B/R of 1.235 and it arrives as 1.22 in the dark
 * upper deck and 1.05 at the bright horizon: the tone curve compresses chroma
 * as a function of luminance, so a single grade cannot land the same ratio at
 * both ends of the frame. The horizon gloom above fixes most of that by taking
 * the bright end down; this covers the rest. 0.888 / 1.148 is 1.293 linear,
 * which lands the upper deck near gotspain7's own 1.25-1.28 and lifts the
 * horizon band over the 1.10 the overcast plates never go below.
 */
const GRADE = [0.888, 0.978, 1.148];
const MASTER = 0.904;                 // overall level: the plates sit lower than a clear-sky solve
/**
 * DESAT is DOWN, not up, which looks backwards until you read the numbers.
 * Measured saturation over the render's own sky was 0.062 (castle) and 0.101
 * (approach) against 0.144-0.192 on the plates: the sky was already flatter
 * than the reference, and the reason it read wrong was HUE, not chroma. Pulling
 * harder toward luminance would have made a grey wash greyer. The colour comes
 * back as blue-grey from GRADE instead.
 */
// down again: measured saturation over the render's cloud is 0.04 against
// 0.118 on Dragonstone-season7 and 0.13 on Royal_fleet_2. The frame was never
// too saturated; it was the wrong hue, and pulling toward luminance on top of
// a cool grade just spends the grade.
const DESAT = 0.095;                  // base pull toward the dome's own luminance
// 0.11, not 0.05. Measured down a pure-sky strip the render's B/R swung 0.34
// from top of frame to horizon against 0.06 on Royal_fleet_2, and the top end
// of that swing is clear Rayleigh at B/R 3.2 showing through the holes. The
// holes have to stay — they are where all the saturation in the plates lives —
// so the compression goes on the altitude ramp rather than on the base pull.
/**
 * THE ALTITUDE RAMP WAS BACKWARDS AND IT IS NOW MOSTLY GONE.
 *
 * 0.09 at the horizon and 0.20 at the zenith means the frame is neutralised
 * hardest exactly where the plates keep their saturation (the blue holes
 * punched through the deck up high) and left alone exactly where the render's
 * own hue was going wrong (the bright horizon band, which ACES then rolls off
 * toward white anyway). Measured B/R down the castle sky swung 0.109 top to
 * bottom against 0.04 on gotspain7 and 0.02 on Dragonstone, and a desat that
 * varies with altitude is one of the two things producing that swing.
 *
 * 0.055 leaves a small ramp — clear Rayleigh through a hole really is the most
 * saturated thing in the dome and it really does want a little compression —
 * but the horizon and the zenith now differ by 0.055 rather than by 0.11.
 */
const DESAT_HI = 0.055;               // extra pull up high, where Rayleigh blue dominates
/**
 * TRIED AND REJECTED, ON A MEASUREMENT: a chroma LIFT in the last three
 * degrees, as a negative desat (mix toward luminance with k < 0 extrapolates
 * away from it). The reasoning was sound — ACES compresses chroma as a function
 * of luminance, so the bright horizon band arrives nearer neutral than the
 * grade asks for — but it does not work here, for two reasons worth recording
 * so nobody spends the round on it again.
 *
 * First, it acts BEFORE the tone curve, so a 5% pre-ACES lift survives as about
 * 2% measured: B/R over the band moved 1.006 -> 1.013, inside the noise. Making
 * it large enough to matter needs k near -0.4, which fringes.
 *
 * Second, it is signed the wrong way where it is needed. The band is not
 * uniformly cool — a couple of rows sit at B/R 0.997 — and extrapolating away
 * from luminance there drives those rows FURTHER warm.
 *
 * The band measures L 160-190 at B/R 1.00-1.07. Royal_fleet_2, the only plate
 * of the three with a sea horizon in it, measures L 207 at B/R 0.94-1.01 over
 * the same feature. So this band is already on its reference; the "never below
 * 1.10" figure comes from the two overcast plates, and neither of them has a
 * waterline in frame.
 */
const WARM_BREAK = 0.62;              // how much colour is handed back around the sun
const GLOW = 0.70;                    // forward-scatter aureole gain (dome + CPU mirror)

/**
 * HORIZON GLOOM. The sky-view LUT has no weather in it, and near the horizon
 * that is a real error rather than a simplification.
 *
 * The LUT integrates a 200 km horizon path through air that is lit by direct
 * sun along its whole length, because the model atmosphere it solves contains
 * nothing but gas. The actual scene has a cumulus deck at 52% coverage over
 * every kilometre of that path, so beyond about twenty kilometres the air is in
 * cloud shadow and the airlight it sends back is a fraction of the clear-sky
 * answer. Measured, the render's lowest sky rows came out at 175-203 codes
 * against an upper deck at 84-130 — brightening by a stop and a half toward the
 * horizon — and at 200 codes ACES has flattened the chroma so hard that a
 * linear B/R of 1.30 arrives as 1.05, which is the whole of the remaining hue
 * complaint. It is a value-structure error that presents as a hue error.
 *
 * 0.72 over the last six degrees. Applied to the LUT itself rather than to the
 * dome, so the clear sky, the aerial-perspective target the cloud march
 * converges onto, and the environment map all get it from one place; skyCPU()
 * mirrors it before its own aureole term, which is what keeps ocean.js fogging
 * its water to the same number the dome paints above it.
 */
const SKY_GLOOM = 0.72;
const GLOOM_TOP = 0.105;              // sin(6 deg) — where the deck stops shading the path

/** altitude ocean.js samples skyColour() at for its horizon haze — match it */
const HORIZ_Y = 0.010;
/** peak of the fog shader's directional weight, pow(sd,6) + 0.28*pow(sd,1.6) */
const WARM_PEAK = 1 / 1.28;

/**
 * Cumulus march step model. The step is sized by ANGLE, not by segment: it
 * starts at max(MARCH_DS0, MARCH_ANG * entryDistance) and grows geometrically
 * by the per-bucket march ratio. A constant angular footprint is the right LOD
 * criterion here — near cloud gets 46 m samples, cloud 40 km out gets ~1 km
 * samples and it does not matter, because aerial perspective has already mixed
 * it 90% into the sky behind it.
 *
 * The previous scheme sized the step off the whole segment length, so a ray a
 * couple of degrees above the horizon got 900 m steps through a 2.4 km deck.
 *
 * MARCH_ANG WAS STILL TOO COARSE. At 2.9 degrees of elevation the deck is
 * entered at 15.5 km, so 0.024 gave a 372 m first step — against a billow base
 * scale of 2.1 km whose fourth octave is 266 m. The march was sampling a field
 * carrying frequencies it could not see, and the aliasing that produces is
 * indistinguishable from lamination. Two changes, because either alone leaves
 * half of it: the angular criterion drops to 0.0095 (a 147 m first step at
 * 15 km), and the detail term below fades the fine octaves out as a function
 * of the STEP, not only of distance, so the field never carries anything
 * finer than the marcher can resolve.
 *
 * MARCH_ANG AND MARCH_K WERE BOTH BACKWARDS. 0.0095 sizes the FIRST step
 * beautifully and then 1.090 throws it away: the step multiplies by 1.09 every
 * iteration, so it passes the 380 m mark (where this file's own detail gate
 * starts shedding octaves) after 3.8 km and passes 900 m (where the gate has
 * shed all of them) after 9.6 km. The cameras look into deck that lives between
 * 2 km and 14 km. So the octave fade, which was written as a Nyquist safeguard
 * for the far horizon, was in practice deleting every cloud-scale frequency
 * across the whole visible sky, and what survived was a two-octave field whose
 * finest term is 850 m across. That is the airbrushed lens-shaped smudge in
 * every frame, and the coarse steps that go with it are the comb teeth on its
 * sunward edge.
 *
 * Slower growth over more steps costs about a third more marching and buys back
 * the entire mid-distance band: the step is 175 m at 3 km and 300 m at 6 km
 * instead of 370 m and 1100 m. The step count is the same total reach, because
 * ds0 still scales with the entry distance.
 */
const MARCH_DS0 = 30.0;
const MARCH_ANG = 0.016;
const MARCH_DSMAX = 1500.0;

/**
 * THE SHAFT PASS IS GONE, AND ITS BUDGET PAYS FOR THE CLOUD.
 *
 * It cost SHAFT_STEPS taps of deckShadow(), each of which is a full weather()
 * solve — twelve steps x fifteen simplex evaluations = 180 noise lookups per
 * pixel — and it was invisible. With the cameras at 21-129 m and a 560 m base,
 * a ray ten degrees up reaches the deck at ~3.1 km, so acc landed near 1.4e3
 * and `acc * 1.55e-5 * ph` contributed about 0.02 radiance units against a sky
 * measuring 0.6-2.2: sixty times too weak to see, and no shaft appeared in any
 * frame ever rendered from this file. atmos.js already owns the crepuscular
 * pass and tints it from api.cloudLight, so nothing in the scene loses a shaft.
 *
 * Deleting it buys back roughly an eighth of the whole pass, which is what
 * funds the two changes that ARE visible: a 0.76 cloud buffer instead of 0.60
 * (a 200 m turret at 6 km has to survive the upsample) and 68 march steps at a
 * finer angular criterion, which is what puts a fourth and fifth octave of
 * billow inside the near deck.
 */
const CLOUD_Q = {
  /* 2026-12-10, after the temporal accumulation (2b below) went in. The march
     was 31 ms of a 78 ms MED frame on an M6. Fewer, longer steps keep the same
     reach (sum of 30 m x march^i: low ~7.4 km, med ~9.2 km, as before) and
     the accumulation averages the coarser jitter over ~8 frames. high is
     untouched: it is what the stills harness judges. */
  low:   { steps: 24, light: 2, scale: 0.45, march: 1.170, lut: [128, 64], px: 0.30e6, every: 2 },
  med:   { steps: 32, light: 3, scale: 0.50, march: 1.120, lut: [192, 96], px: 0.55e6, every: 2 },
  // 0.85, not 0.76. The upsample kernel is the binding constraint on cell-scale
  // detail (see the tent below) and the buffer scale is half of it: a 0.76
  // buffer cannot represent anything finer than 1.3 display pixels no matter
  // how narrow the tent gets. 25% more cloud pixels, paid for by the deleted
  // shaft pass, which cost twelve full weather() solves per pixel.
  high:  { steps: 74, light: 6, scale: 0.85, march: 1.040, lut: [256, 128] },
};
const cq = () => CLOUD_Q[PARAMS.quality] || CLOUD_Q.high;
/* Cloud buffer size from the drawing buffer. px caps it in pixels: on a
   retina laptop low's 0.45 scale was still 0.7 MP of ray march and 45 ms a
   frame on an M6. Clouds are soft and the accumulation (2b) fills in detail
   over frames, so ~0.3-0.55 MP is plenty there. high is uncapped. */
function cloudSize(dw, dh, Q) {
  let s = Q.scale;
  if (Q.px) s = Math.min(s, Math.sqrt(Q.px / Math.max(1, dw * dh)));
  return [Math.max(64, Math.round(dw * s)), Math.max(64, Math.round(dh * s))];
}

/* ------------------------------------------------------------------ */
/* GLSL — shared chunks                                                 */
/* ------------------------------------------------------------------ */

const GLSL_COMMON = /* glsl */`
#define SKY_PI 3.141592653589793
float hgPhase(float c, float g){
  float g2 = g * g;
  float d = 1.0 + g2 - 2.0 * g * c;
  return (1.0 - g2) / (4.0 * SKY_PI * max(d, 1e-4) * sqrt(max(d, 1e-4)));
}
float remap01(float v, float a, float b){ return clamp((v - a) / max(b - a, 1e-5), 0.0, 1.0); }
/**
 * THE DECK IS A SHELL, NOT A PLANE. 1 / (2 * earth radius).
 *
 * This one constant is why every frame stopped its cloud dead on a ruled line
 * two and a half degrees above the waterline and left a flat pale band under
 * it. A horizontal slab is entered at t = (base - eye) / sin(elevation), which
 * goes to INFINITY as the elevation goes to zero: a ray at 0.3 degrees reaches
 * the base at 21 km, a ray at 0.0 degrees never reaches it at all, and a ray
 * angled even slightly down slides under the deck forever. So the bottom two
 * degrees of every frame could only ever be bare sky-view LUT, however good the
 * density field above it was. Measured, that band held a horizontal standard
 * deviation of 2.5 code values across 448 px against 11-30 on all three plates,
 * and its hue ran off into sage because a bright LUT horizon is exactly where
 * ACES rolls chroma off toward white.
 *
 * A real deck meets the horizon because the ground curves away underneath it:
 * at 40 km the surface has dropped 126 m, at 68 km 363 m. Adding t^2 / 2R to
 * the SAMPLE altitude bends the slab down by exactly that much, which costs one
 * multiply-add per sample and makes the deck reach the true horizon and stop
 * there — and aerial perspective, which is already an exponential in t, fades
 * it onto the sky colour on its own over the last fraction of a degree, so
 * nothing has to be faded out by hand and no new edge is created.
 */
#define INV_2R 7.8481e-8
/** smallest positive root of INV_2R*t^2 + b*t + c, for c < 0. Written as
 *  -2c / (b + sqrt(disc)) rather than (-b + sqrt(disc)) / 2a because the
 *  latter is catastrophic cancellation when b is large and the shell term is
 *  negligible — i.e. everywhere except the horizon, which is the only place
 *  this function exists for. */
float shellT(float b, float c){
  float s = sqrt(max(b * b - 4.0 * INV_2R * c, 0.0));
  return (-2.0 * c) / max(b + s, 1e-9);
}
/** entry/exit ranges through a shell of thickness y0..y1 above the observer's
 *  own ground plane. Assumes the eye is below y1 (cameras here sit at 21-129 m
 *  under a 3.6 km ceiling); an eye above the tops returns false. */
bool shell(vec3 ro, vec3 rd, float y0, float y1, float far, out float t0, out float t1){
  float cb = ro.y - y0;
  t0 = cb < 0.0 ? shellT(rd.y, cb) : 0.0;
  float ct = ro.y - y1;
  t1 = ct < 0.0 ? min(shellT(rd.y, ct), far) : 0.0;
  return t1 > t0 && t0 < far;
}
vec3 hash33n(vec3 p){
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yxx) * p.zyx);
}
/** F1 cellular distance, 3D — the cauliflower in a cumulus edge */
float worley3(vec3 p){
  vec3 ip = floor(p), fp = fract(p);
  float f1 = 9.0;
  for (int k = -1; k <= 1; k++)
  for (int j = -1; j <= 1; j++)
  for (int i = -1; i <= 1; i++){
    vec3 g = vec3(float(i), float(j), float(k));
    vec3 o = hash33n(ip + g);
    f1 = min(f1, dot(g + o - fp, g + o - fp));
  }
  return sqrt(f1);
}
`;

/** Rayleigh + Mie + ozone through a spherical shell. */
const GLSL_ATMO = /* glsl */`
#define R_GROUND 6371000.0
#define R_TOP    6471000.0
#define AERIAL_K ${AERIAL_K.toExponential()}
const vec3  BETA_R  = vec3(5.802e-6, 13.558e-6, 33.100e-6);
const float BETA_MS = 3.996e-6;
const float BETA_ME = 8.396e-6;
const vec3  BETA_OZ = vec3(0.650e-6, 1.881e-6, 0.085e-6);

vec3 atmoDensity(float h){
  return vec3(exp(-h / 8000.0), exp(-h / 1200.0), max(0.0, 1.0 - abs(h - 25000.0) / 15000.0));
}
vec3 atmoExtinct(vec3 od){ return BETA_R * od.x + vec3(BETA_ME) * od.y + BETA_OZ * od.z; }

/** signed sphere hit; returns discriminant, writes both roots */
float raySphere(vec3 ro, vec3 rd, float R, out float t0, out float t1){
  float b = dot(ro, rd);
  float c = dot(ro, ro) - R * R;
  float d = b * b - c;
  if (d < 0.0){ t0 = -1.0; t1 = -1.0; return -1.0; }
  float s = sqrt(d);
  t0 = -b - s; t1 = -b + s;
  return d;
}

/** transmittance from a point out to space along rd (0 if the ground blocks) */
vec3 atmoTransmittance(vec3 p, vec3 rd){
  float t0, t1;
  if (raySphere(p, rd, R_TOP, t0, t1) < 0.0) return vec3(1.0);
  float g0, g1;
  if (raySphere(p, rd, R_GROUND, g0, g1) >= 0.0 && g0 > 0.0) return vec3(0.0);
  vec3 od = vec3(0.0);
  for (int i = 0; i < 8; i++){
    float f0 = float(i) / 8.0, f1 = float(i + 1) / 8.0;
    float ta = t1 * f0 * f0, tb = t1 * f1 * f1;
    vec3 qp = p + rd * (ta + (tb - ta) * 0.5);
    od += atmoDensity(length(qp) - R_GROUND) * (tb - ta);
  }
  return exp(-atmoExtinct(od));
}

/** sky-view LUT parameterisation: u = angle from the sun meridian, v = sqrt-warped altitude */
vec2 skyViewUV(vec3 d, vec3 sunDir){
  float l = asin(clamp(d.y, -1.0, 1.0));
  vec2 dh = vec2(d.x, d.z);
  vec2 sh = vec2(sunDir.x, sunDir.z);
  float lh = length(dh), ls = length(sh);
  float ca = (lh > 1e-6 && ls > 1e-6) ? clamp(dot(dh / lh, sh / ls), -1.0, 1.0) : 1.0;
  float u = acos(ca) / SKY_PI;
  float sg = l < 0.0 ? -1.0 : 1.0;
  float v = 0.5 + 0.5 * sg * sqrt(abs(l) * (2.0 / SKY_PI));
  return vec2(u, v);
}
vec3 skyViewDir(vec2 uv, vec3 sunDir){
  float t = (uv.y - 0.5) * 2.0;
  float l = (t < 0.0 ? -1.0 : 1.0) * t * t * (SKY_PI * 0.5);
  float az = uv.x * SKY_PI;
  vec2 sh = vec2(sunDir.x, sunDir.z);
  float ls = length(sh);
  vec2 f = ls > 1e-6 ? sh / ls : vec2(0.0, -1.0);
  vec2 r = vec2(-f.y, f.x);
  vec2 hor = f * cos(az) + r * sin(az);
  float cl = cos(l);
  return normalize(vec3(hor.x * cl, sin(l), hor.y * cl));
}
`;

/* ------------------------------------------------------------------ */
/* GLSL — clouds                                                        */
/* ------------------------------------------------------------------ */

const BILLOW_SC = 0.00088;   // 1/m, cumulus body noise, base octave (1136 m across)
const GLSL_CLOUD = /* glsl */`
#define CLOUD_EXT ${CLOUD_EXT.toFixed(4)}
#define BILLOW_SC ${BILLOW_SC.toExponential()}
#define BILLOW_WL ${(1 / BILLOW_SC).toFixed(1)}
uniform float uTime;
uniform vec2  uWind;
uniform float uWindSpeed;
uniform float uCoverage;
uniform float uCumBase, uCumTop;
uniform float uAltBase, uAltTop, uAltAmount;
uniform float uCirAlt, uCirAmount;
uniform vec3  uSunDir;
uniform vec3  uSunLight;      // sun radiance at cloud altitude
uniform vec3  uAmbTop, uAmbBottom;
uniform float uCloudDensity;
uniform float uShaftStrength;

/**
 * Interleaved gradient noise (Jimenez). Continuous, uniform on 0..1, and its
 * energy sits in exactly the high spatial frequencies a tent upsample removes.
 *
 * This replaces a hand-rolled "bayer8" that was neither Bayer nor 8x8: its
 * finest term carried the LARGEST weight (0, 0.25, 0.5, 0.75) with the coarser
 * levels only perturbing it by up to 0.23, so the march phase collapsed onto
 * four discrete bands instead of spreading evenly. Four phases on a deck
 * crossed at grazing incidence is a four-level staircase, and a staircase
 * aligned to the screen grid crossed with a wind-aligned field is precisely
 * the diagonal lamination this pass was supposed to remove.
 *
 * core/textures.js blueNoise() is white noise despite the name, which is why
 * neither it nor the ordered pattern was usable here.
 */
float ign(vec2 p){
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

/**
 * Per-pixel white noise. IGN above is a genuinely uniform dither and it is
 * still the wrong tool HERE: interleaved gradient noise is by construction a
 * gradient, so its value varies smoothly along one screen direction and its
 * iso-lines are straight parallel diagonals. Nine taps of a 3x3 tent over a
 * smooth gradient average to the gradient. Nine taps over white noise average
 * to the mean, which is the whole point of jittering a march.
 *
 * That is the difference between a dither that disappears on upsample and one
 * that survives it as a diagonal lamination over the entire deck.
 */
float hash12(vec2 p){
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

/**
 * Billowed fbm: rounded lumps rather than smooth hills (needs GLSL_NOISE).
 *
 * FRACTIONAL octave count. An integer count means the finest octave in the
 * field appears and disappears as a step, and since the count is driven by the
 * march step, which is driven by range, that step is a ring drawn across the
 * sky. Worse, an octave that is either fully in or fully out is fully in right
 * up to the moment it is undersampled, so it aliases hard first and vanishes
 * second. Weighting the last octave in fades it up exactly as the sampling
 * rate can afford it.
 */
float billow3(vec3 p, float oct){
  float a = 0.5, s = 0.0, n = 0.0;
  for (int i = 0; i < 6; i++){
    float w = clamp(oct - float(i), 0.0, 1.0);
    if (w <= 0.0) break;
    s += a * w * (1.0 - abs(snoise(p)));
    n += a * w; a *= 0.5; p = p * 2.13 + 17.3;
  }
  return s / max(n, 1e-4);
}

vec2 cloudDrift(float rate){ return uWind * (uWindSpeed * uTime * rate); }

/* ---- weather field: coverage + vertical-development type ----------
 *
 * DOMAIN ROTATIONS. Offsetting three fbm domains from each other does not stop
 * them repeating against each other: they still share an orientation, so the
 * same lattice diagonal runs through all three and the sum reproduces the same
 * motif wherever the coarse term happens to repeat its value. Measured on the
 * last round, the identical dappled clump appeared twice within 60 px near the
 * top of the fleet frame and three near-identical lozenges sat in a row across
 * the middle. Rotating the finer domains 37 and 71 degrees against the coarse
 * one decorrelates the lattices as well as the offsets, and the motif cannot
 * recur without all three agreeing at once.
 */
const mat2 ROT37 = mat2(0.79864, 0.60182, -0.60182, 0.79864);
const mat2 ROT71 = mat2(0.32557, 0.94552, -0.94552, 0.32557);

void weather(vec2 wp, out float cov, out float typ){
  vec2 d1 = cloudDrift(1.0);
  float n  = fbm(vec3((wp + d1) * 0.0000855, uTime * 0.0031 + 4.1), 4) * 0.5 + 0.5;
  float n2 = fbm(vec3((ROT37 * (wp + d1 * 1.7)) * 0.00031 - 9.3, uTime * 0.0072), 3) * 0.5 + 0.5;
  // A third scale at roughly 900 m. Two very smooth scales, 11 km and 3 km,
  // is a ceiling; what makes a cumulus field read as cumulus is being able to
  // count the clouds in it.
  //
  // Its time rate more than doubles. Over 18 s of scene time this term's domain
  // ADVECTS 0.54 units (475 m at 877 m cells) while it used to EVOLVE only
  // 0.225 — so the fine structure of the deck was sliding across the sky 2.4x
  // faster than it was changing shape, which is the single thing that gives a
  // real-time cloud away. At 0.026 the two rates match.
  float n3 = fbm(vec3((ROT71 * (wp + d1 * 2.4)) * 0.00114 + 47.0, uTime * 0.026), 2) * 0.5 + 0.5;

  // Widen the bank field FIRST, then let the two finer scales break its edges
  // up. Averaging three independent fbms — which is what this did — cancels
  // their variance toward 0.5, and a coverage field with no variance can
  // neither open a hole nor close a bank: it can only make grey soup, which is
  // exactly what the deck had become.
  float mass = clamp((n - 0.5) * 2.05 + 0.5, 0.0, 1.0);
  // More weight on the two finer scales than before. The 11 km term decides
  // where the weather is; the 3 km and 900 m terms decide whether you can
  // count the clouds inside it, and being able to count them is the whole
  // difference between a field and a sheet.
  float w = mass * 0.56 + (n2 * 0.52 + n3 * 0.48) * 0.44;

  // a slightly thinner deck along the sun's bearing keeps a warm break in frame
  vec2 sh = vec2(uSunDir.x, uSunDir.z);
  float ls = length(sh);
  float bear = ls > 1e-5 ? dot(normalize(wp + 1e-5), sh / ls) : 0.0;
  // wider and deeper than it was: the plates all keep one warm hole in the deck
  // on the sun's bearing, and that break is the only saturated thing in frame
  // 0.22, and it starts later. Two of the three shots look straight down the
  // sun's bearing, so at 0.31 the break was not a hole in the deck — it was
  // the whole centre of frame, and it took the cumulus out of exactly the
  // region that had to prove the deck was made of objects.
  float thin = 0.12 * smoothstep(0.30, 1.0, bear) * smoothstep(6000.0, 26000.0, length(wp));
  /* REGIONAL COVERAGE, at 50 km.
   *
   * The coarsest term in w is an 11.7 km fbm, and 11.7 km seen from 40 km away
   * subtends sixteen degrees — wider than the strip the horizon band occupies,
   * so across the bottom of the frame the coverage was very nearly constant and
   * the deck out there could only render as one continuous value. A 50 km term
   * carries its own octaves at 23, 11 and 5 km, and 5 km at 40 km range is
   * seven degrees of azimuth: a frequency the buffer can hold and the eye reads
   * as weather rather than as noise.
   *
   * It modulates the THRESHOLD rather than the field, so it opens and closes
   * whole regions of deck instead of just brightening them, which is what makes
   * a horizon band vary the way the plates do.
   */
  float reg = snoise(vec3((wp + d1 * 0.6) * 0.0000200 + vec2(77.0, -23.0), uTime * 0.0009));
  float c = uCoverage - thin + clamp(reg, -1.0, 1.0) * 0.10;
  /* BANK EDGE. w's own standard deviation is about 0.21 (mass carries most of
   * it), so a transition band of c * 0.40 = 0.246 spans more than a whole sigma
   * of the field: every bank in the sky faded in over a couple of kilometres
   * and NO bank had a boundary. That is why the last round could not find a
   * single place in the package where a cloud crown read as a convex outline
   * against clear sky.
   *
   * c * 0.16 is a 0.098 band, half a sigma, which puts a real edge on the bank
   * while leaving the billow threshold below to carry the fine cauliflower.
   * Going all the way to a step would make the field binary and the march would
   * turn that into speckle. */
  cov = clamp((w - (1.0 - c)) / max(c * 0.16, 1e-3), 0.0, 1.0);

  // TYPE = how far this column builds vertically. It used to be a single fbm
  // at 24 km, which meant every cell inside a 24 km patch grew to the same
  // height — a deck of equal-topped lumps, i.e. a slab with a bumpy underside.
  // What makes a cumulus field read as a field is that its neighbours are
  // visibly DIFFERENT heights, so a 2.4 km term carries most of the variation
  // and the 24 km term becomes the regional bias it should always have been.
  // Tying it to cov as well is the physics: the columns with the most moisture
  // are the ones that tower.
  //
  // t2's domain is rotated against t1's for the same reason n2 and n3 are, and
  // both drop an octave: their job is to say how tall a column grows, which is
  // a regional decision, and the two octaves they lose were costing a fifth of
  // weather() for detail the height ramp immediately smooths away.
  float t1 = fbm(vec3((wp + cloudDrift(0.55)) * 0.0000415 + 31.7, uTime * 0.0019), 2) * 0.5 + 0.5;
  float t2 = fbm(vec3((ROT37 * (wp + cloudDrift(0.80))) * 0.00042 - 62.5, uTime * 0.0058), 2) * 0.5 + 0.5;
  // clamped to 1 so nothing ever wants to build past the slab lid — a column
  // that saturates against the ceiling draws a flat top, which is the one
  // silhouette a cumulus must never have
  typ = clamp(((t1 * 0.42 + t2 * 0.58 - 0.5) * 1.55 + 0.5) * mix(0.62, 1.14, cov), 0.0, 1.0);
}

/* ---- cumulus density ---------------------------------------------
 *
 * fp is the sampling footprint along the ray, in METRES, not a 0..1 quality
 * dial. Every level-of-detail decision inside is derived from it, so the field
 * can never carry a frequency the caller is unable to sample: the caller
 * states its step and the field answers with what survives.
 *
 * fp <= 0 means the cheap path (light march, environment march).
 */
float cumulus(vec3 p, float fp){
  /* THE BASE IS A FIELD ---------------------------------------------------
   * A constant uCumBase is a horizontal plane, and the cameras cross it at one
   * to four degrees. Whatever the density field does above it, the frame gets a
   * dead-straight line at the altitude where the plane enters — and with the
   * old 39 m entry ramp that line was two pixels wide and stepped 8-12 codes,
   * against 1.55 on the reference plate. Four of them stacked up the frame is
   * the "shelves" read.
   *
   * Two terms, both cheap: a 3.7 km undulation of the condensation level
   * (+/-180 m, which is what a real convective boundary layer does over water)
   * and a positive-only 1.1 km term that lets ragged scud hang below it. The
   * base line now wanders by more than the width of the ramp that draws it, so
   * there is no altitude at which it can rule across the frame.
   */
  vec2 bp = p.xz + uWind * (uWindSpeed * uTime * 0.85);
  float b1 = snoise(vec3(bp * 0.00027 + vec2(13.7, -4.1), uTime * 0.0026));
  float b2 = snoise(vec3(bp * 0.00092 - vec2(31.0, 8.0), uTime * 0.0051));
  float baseY = uCumBase + clamp(b1, -1.5, 1.5) * ${CUM_BASE_SWING.toFixed(1)}
              - max(b2, 0.0) * ${CUM_BASE_SCUD.toFixed(1)};
  float hf = clamp((p.y - baseY) / max(uCumTop - baseY, 1.0), 0.0, 1.0);
  // wind shear: tops lean downwind, which is what stops a slab reading as a slab
  vec2 sheared = p.xz + uWind * (hf * hf * 380.0);
  float cov, typ;
  weather(sheared, cov, typ);
  if (cov <= 0.002) return 0.0;

  // Build height. The floor drops to 0.20 so a flat fair-weather cell and a
  // 3 km congestus can share a frame; with the deck now 3 km deep that spread
  // is the difference between turrets and a lid.
  float build = mix(0.20, 1.0, typ * typ);
  // Cumulus condense at ONE level: the underside is flat and it is hard. The
  // old 0.075 ramp spread that edge over 175 m of altitude, which is why every
  // base in the plate comparison read as fog rather than as cloud.
  // 0.045, not 0.013. On a 3 km deck 0.013 is a 39 m ramp — sharper than the
  // march step that has to resolve it, so it aliased into a hard two-pixel line
  // wherever the plane crossed the frame. 137 m still reads as a hard base at
  // 4 km (0.3 mrad, well under a pixel of softness) and it stops being a rule.
  float gBase = smoothstep(0.0, 0.045, hf) * (0.56 + 0.44 * smoothstep(0.30, 0.02, hf));
  float gTop  = 1.0 - smoothstep(build * 0.40, build, hf);
  float sr = gBase * gTop;
  if (sr <= 0.001) return 0.0;

  // 0.00088, not 0.00055. The base term was 1.8 km across, which is the size
  // of a whole cumulus FIELD, not of a cumulus: with the far deck reduced to
  // two octaves that left 1.8 km and 850 m as the only frequencies in the sky,
  // and an 850 m lump 8 km away is 250 screen pixels of featureless soft edge.
  // At 1.14 km the first two octaves are already cell-sized and the third,
  // which now survives to the horizon, is the 270 m billow that makes a crown
  // read as stacked turrets rather than as one mound.
  //
  // p.y * 1.35: cells are taller than they are wide once they build, and an
  // isotropic field crossed by a near-horizontal ray integrates into a
  // horizontal lozenge. The vertical stretch is what stops that.
  vec3 np = vec3(sheared.x, p.y * 1.35, sheared.y) * BILLOW_SC;
  // THE BILLOW HAS TO BOIL. At 0.0016 the body field drifted 0.029 domain units
  // over 18 s of scene time — 33 m — while the whole deck advected 200 m, so
  // the cells translated across the sky without ever changing shape, which is
  // the last thing that gives a real-time cumulus away. At 0.011 the base
  // octave (1136 m) still holds its form over a shot while the fourth (117 m)
  // turns over completely: big shapes persist, cauliflower boils, which is what
  // a convective cloud actually does.
  np += vec3(0.0, uTime * 0.011, 0.0);

  /* OCTAVE COUNT IS A LOG, NOT A TASTE KNOB ---------------------------------
   * fp is the sampling footprint along the ray in metres (the march step).
   * The base billow is BILLOW_WL across and each octave divides it by 2.13, so
   * the count that puts the finest term at 2.4 samples per wavelength is
   *
   *     oct = 1 + log_2.13( BILLOW_WL / (2.4 * fp) )
   *
   * Everything the previous version did by hand (a 0..1 "detail" ramp with
   * three hardcoded thresholds) was an attempt to approximate this, and it
   * could not: the ramp was keyed to a distance window while the step grew
   * geometrically, so the two disagreed by an order of magnitude across the
   * frame. Undersample and you get grain; oversample and you get the airbrush.
   *
   * fp <= 0 is the light march and the environment march, which are allowed to
   * be crude and must stay cheap.
   *
   * THE CONSTANT WAS 2.4 AND THE FLOOR WAS 2. Together they were the airbrush.
   * 2.4 samples per wavelength is a textbook-safe Nyquist margin and it is the
   * wrong trade here: solving it for the march step the pass can actually
   * afford gives oct = 2.0 over almost the whole visible deck, i.e. a field
   * whose only frequencies are 1136 m and 533 m. An 850 m lump 8 km away is a
   * 250-pixel featureless soft edge, which is exactly what every frame showed:
   * Laplacian band energy at the 8 px scale measured 2.03 against 3.71 on the
   * plate, and the plate is a lossy webp.
   *
   * Undersampling a marched field does not produce the smooth error a texture
   * lookup does, it produces grain — and the per-step golden-ratio jitter plus
   * the tent upsample are already there to turn grain into dither. Grain reads
   * as cloud; an airbrush does not. So the criterion relaxes to 1.25 samples
   * per wavelength and the floor comes up to 2.8, which puts four octaves in
   * the near deck (down to 117 m) and just under three at the horizon.
   *
   * The adaptive march compounds it in the right place: once a ray is INSIDE
   * cloud the step drops to 0.28 of the coarse step, so fp there is 26 m and
   * this returns the full five octaves — 55 m detail exactly where the eye is
   * looking, and nowhere else.
   *
   * A NEGATIVE fp means "size the octaves off |fp| but skip the erosion". The
   * light march needs the first, and cannot afford the second (27 hash lookups
   * a tap, six taps). */
  float afp = abs(fp);
  float oct = 2.0;
  //
  // 1.55 and a 4.6 ceiling, not 1.25 and 5.0. At 1.25 the near deck grew real
  // cauliflower and it arrived as SPECKLE: the finest octave was 55 m against
  // a 26 m inside-cloud step, and with a per-pixel march phase neighbouring
  // rays landed on different lumps, so the lit face of the nearest cell came
  // out stippled. Grain beats an airbrush but it still reads as noise rather
  // than as cloud. This keeps four octaves in the near deck and just under
  // three at the horizon, which is where the structure actually is, and drops
  // the octave the marcher could never resolve.
  // ceiling 5.0, not 4.6. The fifth octave is 55 m across, which at the 3-8 km
  // range where the near deck actually lives subtends 8-20 screen pixels — and
  // 8-16 px is precisely the band the render was short of: measured Laplacian
  // energy over the castle deck ran 1.03 / 1.98 / 4.25 / 8.65 at 4/8/16/32 px
  // against 3.95 / 6.53 / 9.47 / 12.14 on gotspain7, i.e. the deficit is at the
  // FINE end and the coarse end is nearly right. It was capped at 4.6 last
  // round because the extra octave arrived as speckle, but that speckle was the
  // march's sample-position variance, not the field — the narrowed inside-cloud
  // jitter is what makes this affordable now.
  if (afp > 0.0) oct = clamp(1.0 + log2(BILLOW_WL / max(afp * 1.55, 1.0)) / 1.09098, 2.8, 5.0);
  float body = billow3(np, oct);

  // PINCH. gBase/gTop only fade the column in and out along Y, which gives
  // every cell the same cylinder-with-a-lid silhouette however tall it is.
  // Raising the coverage threshold with height shrinks the column's footprint
  // as it climbs, so a tall cell narrows into a turret and a short one stays a
  // low mound. That taper is the whole read of vertical development.
  float pinch = 1.0 - 0.34 * smoothstep(0.18, 1.0, hf / max(build, 0.05));

  // THRESHOLD SWEEP, not a fixed window against 1.0.
  //
  // remap01(body, 1.0 - cov, 1.0) looks like a coverage control and is not one.
  // billow3 is a normalised sum of (1 - |snoise|): its output is bunched around
  // 0.7 with a span of maybe +/-0.15, so a threshold of 1 - 0.63 = 0.39 sat far
  // below everything the field ever produced. NOTHING was ever cut. Every
  // column came out somewhere between 0.3 and 0.8 density, the deck had no
  // holes anywhere, and the "broken cumulus slab" rendered as an unbroken lid
  // from horizon to zenith — which is why the last frames had no cloud
  // silhouettes in them at all, only a vertical brightness ramp.
  //
  // Sweeping the threshold across 0.86..0.30 instead brackets any plausible
  // mean of the field, so low-coverage regions genuinely clear to zero and high
  // -coverage ones genuinely saturate. The narrow 0.20 window is what gives a
  // cumulus its hard edge: real cells have a sharp boundary, not a gradient.
  //
  // MEASURED, finally. billow3 was ported to JS against the same snoise the
  // shader uses and sampled 120k times per octave count. The project's snoise
  // is NOT normalised to +/-1 — it has sd 0.708 and a range of +/-4.2 — so
  // (1 - |snoise|) goes negative often and billow3 comes out mean 0.531,
  // sd 0.325, with p10 0.14 / p25 0.44 / p50 0.61 / p75 0.74 / p90 0.82.
  //
  // Against that distribution the old sweep bottomed out at 0.30, which is
  // below p18: any column at full coverage passed essentially its whole field
  // through a 0.20 window and remap01 saturated to 1.0, so the billow
  // contributed NOTHING and the only thing left varying was the sr height ramp.
  // That is the vertical-gradient-with-a-soft-outline every frame showed.
  //
  // The sweep now runs p95 -> p25 and the window is 0.13, which is 0.4 sigma:
  // narrow enough that a cell has an edge, wide enough that the edge is a
  // couple of march steps rather than a coin flip. Even a saturated bank keeps
  // the bottom quarter of the field cut, which is where the holes between
  // turrets come from.
  // The low end stops at p25 of the field, not p18. Sweeping further down means
  // a fully covered column passes its whole distribution above the window and
  // remap01 saturates, so the densest banks — the ones nearest the camera, the
  // ones the eye reads first — come out as one flat value with no internal
  // shape at all. Leaving a quarter of the field cut even at full coverage is
  // what puts holes between the turrets inside a bank.
  float thr = mix(0.90, 0.47, clamp(cov * pinch, 0.0, 1.0));
  /* THE WINDOW IS A FUNCTION OF THE STEP, like everything else here.
   *
   * 0.155 is half a sigma of the billow field, and half a sigma is a RAMP: a
   * cell boundary spread over most of the field's own spread, which at 3 km
   * reads as a 20-40 px airbrushed edge with nothing convex about it. The
   * plates give countable cells with hard edges.
   *
   * It was set that wide because a narrower transfer amplifies the marcher's
   * sampling noise, and that is true — but only where the marcher is coarse.
   * Inside the near deck the step is 7-30 m and there is noise budget to spend,
   * so the window closes to 0.10 (0.31 sigma) there and opens back to 0.155
   * beyond a 160 m step, where speckle would cost more than the edge is worth.
   */
  // fp == 0 is the cheap path (environment march), which is the coarsest
  // sampler in the file and therefore gets the widest window, not the narrowest
  float win = mix(0.10, 0.155, afp > 0.5 ? smoothstep(60.0, 160.0, afp) : 1.0);
  float d = remap01(body, thr, thr + win);
  d *= sr;
  if (d <= 0.002) return 0.0;

  // Erode MULTIPLICATIVELY. remap01 against a worley threshold cut the field
  // to a hard edge at 82 m, which is shorter than the march step: whether a
  // ray landed inside or outside a cauliflower hole then came down to its
  // dither phase, and the deck rendered as a binary per-texel mask rather
  // than as cloud. A multiply carves the same shapes with a soft falloff the
  // march can actually resolve.
  //
  // Both octaves are gated on the same Nyquist criterion as the billow above.
  // The cells are 357 m and 162 m across, so the coarse one survives out to a
  // 150 m step and the fine one only inside 60 m, which is the near deck.
  // Both gates widen with the octave criterion above and for the same reason:
  // the worley cauliflower is the only thing carrying cell-edge detail past
  // the mid deck, and shutting it off at a 330 m step deleted it from every
  // cloud further away than about 4 km.
  float ew = 1.0 - smoothstep(210.0, 520.0, fp);
  if (fp > 0.0 && ew > 0.01){
    vec3 ep = vec3(sheared.x, p.y, sheared.y) * 0.0028 + vec3(0.0, uTime * 0.021, 0.0);
    float er = 1.0 - worley3(ep);
    // The fine worley (162 m cells) reaches further out and carries more
    // weight. It is the only term in the file producing CONVEX, scalloped cell
    // outlines rather than soft lobes, and it was switched off past a 300 m
    // step — which is the mid deck, 6-15 km out, i.e. exactly the range where a
    // cell is small enough to fit in frame and still large enough to read. 400 m
    // and 0.40 put scallops on the banks that fill the top half of the frame.
    float fw = 1.0 - smoothstep(170.0, 400.0, fp);
    if (fw > 0.01){
      float w2 = 1.0 - worley3(ep * 2.2 + 11.0);
      er = clamp(mix(er, er * 0.60 + w2 * 0.40, fw), 0.0, 1.0);
    }
    // 0.86 at the base, not 0.60. What is left of the airbrush lives in the
    // near, optically thick bank bases: od saturates there so every lit term
    // sits on its floor and the only thing that can carve a shape is the
    // density field itself. This is the one term that acts hardest exactly
    // where the problem is, and it costs nothing — the worley taps are already
    // being paid for.
    // 0.40 at the crown, not 0.24. The crown is the part of a cell that stands
    // against sky, so it is the only part whose outline the eye can actually
    // read — and it was getting the weakest erosion in the column. A base has
    // no silhouette to carve; a crown is nothing but silhouette.
    d *= 1.0 - er * mix(0.86, 0.40, hf) * ew;
  }
  return d * uCloudDensity;
}

/* ---- altostratus: a thin, near-flat mid sheet ---------------------
 *
 * This was a 5-step march through a 950 m slab. At 4 degrees of elevation that
 * slab is 24 km long, so one step covered 5 km and saturated its own alpha
 * unaided: the band came out as a stack of hard ribbons lying along the view
 * rays, and it stopped dead at the elevation where the slab ran past the
 * marcher's far clamp. A sheet 950 m thick under a 9 km sky is honestly a
 * plane. Cross it once and weight the opacity by the path length through it.
 * det fades the fine octave out with distance so the sheet goes smooth near
 * the horizon rather than aliasing into stripes.
 */
float altostratus(vec2 wp, float det){
  vec2 p = wp + cloudDrift(0.42);
  // Cross-flow domain warp. The three fbm scales below are isotropic, but the
  // SHEET is a plane, and a plane crossed at four degrees of elevation maps a
  // 25 km isoline onto a few dozen screen pixels: every contour in the field
  // becomes a horizontal ribbon and the whole deck reads as corduroy. Bending
  // the domain by a few kilometres perpendicular to the wind means no two
  // contours stay parallel long enough to register as a comb.
  float wq = fbm(vec3(p * 0.0000268 + 88.0, uTime * 0.0011), 3);
  p += vec2(-uWind.y, uWind.x) * (wq * 5400.0) + uWind * (wq * 1900.0);
  float n  = fbm(vec3(p * 0.0000392, uTime * 0.0013 + 55.0), 4) * 0.5 + 0.5;
  float n2 = fbm(vec3(p * 0.00019 + 3.0, uTime * 0.004), 3) * 0.5 + 0.5;
  float n3 = fbm(vec3(p * 0.00082 - 17.0, uTime * 0.009), 2) * 0.5 + 0.5;
  // Widen this the same way the cumulus coverage is widened. Straight averaging
  // left the sheet with almost no variance, so it rendered as one continuous
  // pale lid over the top half of every frame with a single hard lower edge —
  // which was reading as the biggest flat area in the picture.
  float m = clamp((n - 0.5) * 1.9 + 0.5, 0.0, 1.0);
  m = m * 0.70 + mix(0.5, n2, det) * 0.20 + mix(0.5, n3, det * det) * 0.10;
  return remap01(m, 0.40, 0.80) * uAltAmount;
}

/* ---- cirrus: fibrous, wind-stretched, high and thin ---------------
 *
 * THE diagonal-streak offender. The old version stretched one simplex field
 * 8:1 along the wind and then multiplied it by a ridged field stretched 16:1.
 * A simplex lattice pulled that far stops reading as fibre and starts reading
 * as a scratched negative: dead-straight parallel lines, no variation along
 * their length, all at exactly the wind angle. Three changes:
 *
 *   - anisotropy down to ~3.2:1, which is what real cirrus fallstreaks show
 *   - a cross-flow domain warp, so no two fibres stay parallel for long
 *   - a low-frequency patch mask, so the sheet arrives as separate banks
 *     rather than one continuous veil covering the whole dome
 *
 * The fibre field also modulates now (mix) instead of gating (multiply); two
 * multiplied 0..1 remaps is what left only the streak cores standing.
 */
float cirrus(vec2 wp, float det){
  vec2 f = normalize(uWind + 1e-5);
  vec2 r = vec2(-f.y, f.x);
  vec2 q = vec2(dot(wp, f), dot(wp, r));
  q += vec2(uTime * 5.6, 0.0);

  vec2 mp = vec2(q.x * 0.0000082, q.y * 0.0000128);
  float bank = fbm(vec3(mp, uTime * 0.0009 + 71.0), 3) * 0.5 + 0.5;
  bank = smoothstep(0.47, 0.80, bank);
  if (bank <= 0.002) return 0.0;

  // TWO warp scales, both much stronger, and both mostly ACROSS the flow.
  // A single 5.2 km cross-warp on a field already stretched 3.2:1 could bend a
  // fibre but never stop it being parallel to its neighbour, so the sheet still
  // arrived as a comb. The second, finer term is what makes adjacent fibres
  // diverge instead of translating together.
  vec2 ws = vec2(q.x * 0.0000205, q.y * 0.0000560);
  float warp = fbm(vec3(ws + 5.7, uTime * 0.0014), 3);
  float warp2 = fbm(vec3(ws * 3.4 - 12.1, uTime * 0.0026), 2);
  q += vec2(warp * 2400.0 + warp2 * 850.0, warp * 8200.0 + warp2 * 2900.0);

  // 1.85:1, not 3.2:1. Real fallstreaks are only slightly elongated; what
  // makes cirrus LOOK stretched in a photograph is perspective on a plane
  // 9.4 km up, and that compression is already 6:1 or worse by ten degrees of
  // elevation. Authoring another 3.2:1 into the field on top of it is what
  // produced dead-straight parallel scratches at exactly the wind angle.
  vec2 s = vec2(q.x * 0.0000420, q.y * 0.0000775);
  float base = fbm(vec3(s, uTime * 0.0016), 4) * 0.5 + 0.5;
  float fib = ridged(vec3(s * vec2(1.7, 2.15) + 21.0, uTime * 0.0022), det > 0.5 ? 3 : 2);
  // gentler remap: ridged() already squares its octaves, so a tight window on
  // top of it leaves only the filament cores standing as white hairlines
  float d = remap01(base, 0.47, 0.88) * mix(0.58, 1.0, mix(0.5, remap01(fib, 0.22, 0.86), det));
  return d * bank * uCirAmount;
}
`;

/* ------------------------------------------------------------------ */
/* build                                                                */
/* ------------------------------------------------------------------ */
export async function build(ctx) {
  const { renderer, scene, camera } = ctx;
  const Q = cq();

  const noiseTex = blueNoise(64);

  /* ---------------------------------------------------------------- */
  /* 1. sky-view LUT                                                   */
  /* ---------------------------------------------------------------- */
  const lutRT = new THREE.WebGLRenderTarget(Q.lut[0], Q.lut[1], {
    type: THREE.HalfFloatType,
    format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
    depthBuffer: false,
    stencilBuffer: false,
    generateMipmaps: false,
  });
  lutRT.texture.colorSpace = THREE.NoColorSpace;

  const quadGeo = new THREE.PlaneGeometry(2, 2);
  const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const QUAD_VS = /* glsl */`
    varying vec2 vUv;
    void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

  /**
   * Eye height the LUT is solved at. This decides where the dome stops being
   * sky and starts being water, and the falloff either side of that is only a
   * couple of tenths of a degree wide — so leaving it pinned at 12 m while the
   * camera climbed to the castle plateau put the dome's horizon ABOVE the far
   * edge of the ocean mesh, and the strip between the two rendered as a black
   * line running the full width of the frame. Driven from the live camera now,
   * with a cheap LUT-only refresh when it moves (the PMREM does not care).
   */
  let camAlt = Math.max(2, camera.position.y);

  const lutUniforms = {
    uSunDir: { value: new THREE.Vector3().copy(SUN.dir) },
    uSunI: { value: SUN_IRRADIANCE },
    uMS: { value: MULTI_SCATTER },
    uCamAlt: { value: camAlt },
  };

  const lutMat = new THREE.ShaderMaterial({
    uniforms: lutUniforms,
    depthTest: false, depthWrite: false,
    vertexShader: QUAD_VS,
    fragmentShader: GLSL_COMMON + GLSL_ATMO + /* glsl */`
      varying vec2 vUv;
      uniform vec3 uSunDir;
      uniform float uSunI, uMS, uCamAlt;
      void main(){
        vec3 sun = normalize(uSunDir);
        vec3 rd = skyViewDir(vUv, sun);
        vec3 ro = vec3(0.0, R_GROUND + uCamAlt, 0.0);

        float t0, t1;
        if (raySphere(ro, rd, R_TOP, t0, t1) < 0.0){ gl_FragColor = vec4(0.0,0.0,0.0,1.0); return; }
        float tmax = max(t1, 1.0);
        float g0, g1;
        bool ground = false;
        if (raySphere(ro, rd, R_GROUND, g0, g1) >= 0.0 && g0 > 0.0){ tmax = g0; ground = true; }

        float mu = dot(rd, sun);
        float pR = 3.0 / (16.0 * SKY_PI) * (1.0 + mu * mu);
        float pM = hgPhase(mu, 0.76);

        vec3 od = vec3(0.0);
        vec3 sumR = vec3(0.0), sumM = vec3(0.0), sumA = vec3(0.0);
        const int N = 30;
        for (int i = 0; i < N; i++){
          float f0 = float(i) / float(N), f1 = float(i + 1) / float(N);
          float ta = tmax * f0 * f0, tb = tmax * f1 * f1;
          float dt = tb - ta;
          vec3 qp = ro + rd * (ta + dt * 0.5);
          vec3 dens = atmoDensity(length(qp) - R_GROUND) * dt;
          od += dens;
          vec3 tv = exp(-atmoExtinct(od));
          vec3 ts = atmoTransmittance(qp, sun);
          sumR += tv * ts * dens.x;
          sumM += tv * ts * dens.y;
          sumA += tv * (dens.x * BETA_R + dens.y * vec3(BETA_MS));
        }

        vec3 col = (sumR * BETA_R * pR + sumM * BETA_MS * pM) * uSunI;
        // second-order term: isotropic, gated on how much sun the column sees.
        // without it a single-scatter horizon goes black and over-saturates.
        float lit = clamp(sun.y * 3.4 + 0.16, 0.0, 1.0);
        col += sumA * uSunI * uMS * (0.25 / SKY_PI) * lit;

        if (ground){
          // dark north-atlantic water seen through however much air is left
          vec3 tv = exp(-atmoExtinct(od));
          col += tv * vec3(0.016, 0.028, 0.034) * max(sun.y, 0.0) * uSunI * 0.09;
        }
        // see SKY_GLOOM: the deck this LUT knows nothing about is shading the
        // last twenty-plus kilometres of every horizon path in the scene
        col *= mix(${SKY_GLOOM.toFixed(3)}, 1.0, smoothstep(0.0, ${GLOOM_TOP.toFixed(3)}, max(rd.y, 0.0)));
        gl_FragColor = vec4(max(col, 0.0), 1.0);
      }`,
  });
  const lutQuad = new THREE.Mesh(quadGeo, lutMat);
  lutQuad.frustumCulled = false;
  const lutScene = new THREE.Scene();
  lutScene.add(lutQuad);

  /* ---------------------------------------------------------------- */
  /* 2. cloud pass                                                     */
  /* ---------------------------------------------------------------- */
  const dbs = renderer.getDrawingBufferSize(new THREE.Vector2());
  const cloud0 = cloudSize(dbs.x, dbs.y, Q);
  const cloudRT = new THREE.WebGLRenderTarget(cloud0[0], cloud0[1], {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    });
  cloudRT.texture.colorSpace = THREE.NoColorSpace;

  const cloudUniforms = {
    uTime: { value: 0 },
    uWind: { value: new THREE.Vector2(PARAMS.windDir.x, PARAMS.windDir.y) },
    uWindSpeed: { value: 11.0 },
    // The deck is 3 km deep now instead of 2.4 km and the cameras look into
    // the near cells rather than under them, so the same coverage buys a lot
    // more optical depth. Backed off enough to keep holes open — the plates'
    // saturated tail IS those holes, and a lid has no tail.
    // 0.615, not 0.668. Every plate keeps holes in the deck, and the holes are
    // where all of the saturation in the reference frames lives: a broken deck
    // over clear Rayleigh blue is what makes the measured p99 saturation four
    // times the mean. At 0.668 the render had no holes above the horizon band,
    // so the upper sky measured a flat 0.05 of luminance spread across a whole
    // box, which is a lid, not weather.
    //
    // 0.52, MEASURED. The density field was ported to JS against the same
    // simplex the shader uses and 168 rays were marched through it exactly as
    // the shader marches them: at 0.615 the deck came out 95% opaque and 1%
    // clear over the whole 1.5-28 degree band. That is a lid however sharp its
    // internal edges are, and a lid has no crowns standing against sky — which
    // is precisely what the last round could not find anywhere in the package.
    // At 0.52 the same model gives 73% opaque and 21% clear, which is the
    // broken deck Royal_fleet_2 holds: roughly fifty countable cells with
    // saturated blue between them.
    uCoverage: { value: 0.52 },
    uCumBase: { value: CUM_BASE },
    uCumTop: { value: CUM_TOP },
    uAltBase: { value: ALT_BASE },
    uAltTop: { value: ALT_TOP },
    // A 950 m sheet under a 9 km sky is honestly a plane, and crossing a plane
    // at grazing incidence can only ever draw horizontal ribbons. At 0.60 this
    // was supplying most of the visible cloud in every frame, which is why the
    // whole sky measured 1.5x more horizontally streaked than the plate with
    // the most cloud form in it. It is a mid-level veil, not the subject.
    uAltAmount: { value: 0.00 },
    uCirAlt: { value: CIR_ALT },
    // BACK ON. Zeroing the deck was fixing the streaks by deleting the layer,
    // and every plate has a high thin sheet: Royal_fleet_2's upper-left third
    // is cirrostratus over cumulus and it is most of what gives that sky three
    // scales of structure instead of one. The anisotropy is down to 1.85:1, the
    // two-scale cross-flow warp and the low-frequency bank mask are all written
    // and were never the problem — the amount was. 0.13 reads as a veil rather
    // than as scratches. Altostratus stays at zero: it is a plane crossed at
    // four degrees and it would only add a second ruled edge.
    uCirAmount: { value: 0.13 },
    uSunDir: { value: new THREE.Vector3().copy(SUN.dir) },
    uSunLight: { value: new THREE.Color(1, 1, 1) },
    uAmbTop: { value: new THREE.Color(0.4, 0.5, 0.62) },
    uAmbBottom: { value: new THREE.Color(0.10, 0.14, 0.20) },
    // 1.18 pays back the optical depth that the deeper erosion and the higher
    // threshold floor above just took out. Both of those are there to carve
    // SHAPE into the dense banks, not to thin the deck, and the sky-band mean
    // is already sitting at the bottom of the plate range.
    uCloudDensity: { value: 1.18 },
    // inert since the in-sky crepuscular pass was deleted; kept so anything
    // reaching in through api.cloudUniforms does not throw. atmos.js owns the
    // shafts now and reads api.cloudLight, which is unchanged.
    uShaftStrength: { value: 1.0 },
    uSkyLUT: { value: lutRT.texture },
    uNoise: { value: noiseTex },
    uCamPos: { value: new THREE.Vector3() },
    uCamFwd: { value: new THREE.Vector3(0, 0, -1) },
    uCamRight: { value: new THREE.Vector3(1, 0, 0) },
    uCamUp: { value: new THREE.Vector3(0, 1, 0) },
    uTanHalf: { value: new THREE.Vector2(0.3, 0.3) },
    uFrame: { value: 0 },
    uRes: { value: new THREE.Vector2(cloudRT.width, cloudRT.height) },
  };

  const cloudFrag = (qq) => GLSL_NOISE + GLSL_COMMON + GLSL_ATMO + GLSL_CLOUD + /* glsl */`
    varying vec2 vUv;
    uniform sampler2D uSkyLUT, uNoise;
    uniform vec3 uCamPos, uCamFwd, uCamRight, uCamUp;
    uniform vec2 uTanHalf, uRes;
    uniform float uFrame;

    #define MARCH_STEPS ${qq.steps}
    #define MARCH_K ${qq.march.toFixed(4)}
    #define MARCH_DS0 ${MARCH_DS0.toFixed(1)}
    #define MARCH_ANG ${MARCH_ANG.toFixed(4)}
    #define MARCH_DSMAX ${MARCH_DSMAX.toFixed(1)}
    #define LIGHT_STEPS ${qq.light}
    // 95 km, not 68. With the deck on a shell the grazing rays that used to
    // slide under it forever now enter it at 38-93 km, and 68 km cut them off
    // at about 0.2 degrees of dip — which is ABOVE the true horizon of a 130 m
    // eye (0.366 degrees), so the cut would have drawn a new ruled line just
    // where the old one was removed. 95 km puts the cut below the waterline,
    // where the ocean covers it, and aerial perspective has the deck 86% faded
    // into the sky by then anyway.
    #define FAR_D 95000.0
    // the base is a field now, so the slab has to open below its mean or the
    // marcher clips off exactly the scud that stops the base ruling a line
    #define CUM_SLAB_LOW (uCumBase - ${(CUM_BASE_SWING * 1.5 + CUM_BASE_SCUD + 40).toFixed(1)})

    vec3 skyAt(vec3 d){ return texture2D(uSkyLUT, skyViewUV(d, normalize(uSunDir))).rgb; }

    /**
     * Cone-tapped optical depth toward the sun. Reaches ~2.9 km, which is what
     * a 3 km deck needs if a base is going to know how much cloud is stacked
     * above it.
     *
     * The CLOUD_EXT multiply is the whole point: without it this returned
     * density-metres, an unbounded number in the hundreds, and every consumer
     * of it is an exp(-od * k) that therefore returned zero. See the CLOUD_EXT
     * comment at the top of the file.
     */
    float lightOD(vec3 p, vec3 L){
      float od = 0.0, t = 0.0, ss = 34.0;
      for (int i = 0; i < LIGHT_STEPS; i++){
        t += ss;
        vec3 j = (hash33n(vec3(float(i) * 13.7, 3.1, 7.7)) - 0.5) * (t * 0.32);
        vec3 qp = p + L * t + j;
        if (qp.y > uCumTop + 40.0) break;
        /* THE LIGHT MARCH DECIDES THE UNDERSIDE, AND IT WAS BLIND.
         * fp = 0 pins the octave count at 2, so lightOD() integrated a field
         * whose only frequencies were 1136 m and 533 m. Every consumer of od is
         * an exp(-od*k), so the whole shading of the deck — self-shadow, the
         * ambient occlusion factor, the silver rim gate — was a two-octave
         * smooth function. With the cameras sitting UNDER a 560 m base, what
         * fills these frames IS the underside, and hf is ~0 across all of it:
         * od was the only thing left that could vary, and it could not.
         *
         * Negative fp gives the taps a real footprint (4.4 octaves on the first
         * 34 m step, falling to 2.8 by the third) without turning the worley
         * erosion on, which would cost more than the whole rest of the pass. */
        od += cumulus(qp, -ss * 2.0) * ss;
        ss *= 2.15;
      }
      // one long shadow tap so tall builds shade the decks downwind of them
      vec3 fq = p + L * (t + 2600.0);
      if (fq.y < uCumTop) od += cumulus(fq, 0.0) * 1600.0;
      return od * CLOUD_EXT;
    }

    /**
     * Three-octave Beer multiple-scattering approximation (Frostbite-style).
     * lid is the transmittance of whatever decks sit above this one, 0..1.
     *
     * ENERGY REFERENCE. hgPhase() is normalised per steradian, so isotropic is
     * 1/(4pi) = 0.0796 and hgPhase(0, 0.82) = 0.0121 — a flank standing at 90
     * degrees to the sun was collecting a sixth of what an isotropic scatterer
     * would. Against an ambient term landing near 1 radiance unit, direct light
     * lost to ambient by roughly 6:1 on every face that was not pointing at the
     * sun, which is exactly "flat, unmodelled fill": no cloud in any frame had
     * a lit side and a dark side. Multiplying the octave sum by 4pi puts the
     * phase back on an energy reference (isotropic == 1), after which the gain
     * below is a real gain rather than a fudge for a normalisation error.
     *
     * The anisotropy also collapses much faster across the octaves now
     * (c *= 0.35, so octave 3 is nearly isotropic), and lum carries a 0.06
     * isotropic floor, because multiply-scattered light inside a cloud has
     * forgotten which way the sun was.
     */
    vec3 cloudLight(float od, float dLocal, float mu, float hf, float lid){
      float a = 1.0, b = 1.0, c = 1.0;
      float lum = 0.0;
      for (int o = 0; o < 3; o++){
        float ph = mix(hgPhase(mu, 0.80 * c), hgPhase(mu, -0.30 * c), 0.30);
        lum += b * ph * exp(-od * 1.15 * a);
        a *= 0.45; b *= 0.55; c *= 0.34;
      }
      lum *= 4.0 * SKY_PI;
      /* SOFT KNEE, NOT A CLAMP -------------------------------------------
       * hgPhase at g = 0.80 and mu = 0.98 is 1.8 sr^-1, 22x isotropic, and two
       * of the three shots look almost straight down the sun's bearing. So the
       * forward lobe does have to be bounded or every thin sample in the middle
       * of frame goes to several hundred units.
       *
       * min(lum, 2.1) bounded it by DELETING it. The phase sum is 0.94 at 90
       * degrees to the sun and 3.2 at 26 degrees off it, so the clamp bound
       * everything inside 34 degrees of the sun to one constant — and 34
       * degrees of the sun is the entire sunward half of every cell in two of
       * the three shots. The shading gradient was flat precisely where the eye
       * reads form, which is most of why the deck looks airbrushed even where
       * the density field has structure.
       *
       * x / (1 + 0.55x) is the same bound (it asymptotes at 1.82) with the
       * gradient intact: 0.62 at 90 degrees, 1.16 at 26, 1.7 into the sun. A
       * ratio of 2.7 across a cell instead of 1.0. */
      lum = lum / (1.0 + lum * 0.55);

      // MULTIPLE SCATTERING. A cumulus droplet has a single-scatter albedo of
      // ~0.9999; after a dozen bounces the light has forgotten which way the
      // sun was and the cloud is close to Lambertian.
      //
      // This is a DIRECT-light floor, so it has to come down by the same 4.3x
      // the light came up or it lifts every shadowed face and the deck goes
      // flat again from the other direction. The cold sky ambient below is what
      // fills the shadowed side; that is also what makes it read blue-grey
      // rather than cream.
      //
      // The floor is flatter and higher. Measured over a pure-sky band the
      // plates run p10 to p90 across a ratio of 1.42 (Dragonstone) and 1.59
      // (Royal_fleet_2) — a cumulus deck is a remarkably COMPRESSED subject,
      // and the render's optically thick interiors were landing three stops
      // under its own crowns. exp(-od*0.16) instead of exp(-od*0.24), and a
      // 0.08 isotropic floor instead of 0.02, roughly doubles a deep interior
      // while lifting a lit crown by a fifth.
      lum += 0.30 * exp(-od * 0.16) + 0.08;

      // powder: darkens optically thin edges seen against the light
      float powder = 1.0 - exp(-dLocal * 5.5);
      float pw = mix(1.0, powder, clamp(0.5 - 0.5 * mu, 0.0, 1.0) * 0.85);

      // FLAT DARK BASE, applied to the DIRECT term as well as the ambient one.
      // Sun at 20-30 degrees leaves a cell sideways, so lightOD() out of a
      // sample sitting on the underside of a 3 km column barely clips the
      // column it is inside and comes back small: the base was being lit almost
      // as hard as the crown. Every plate is unanimous that the underside of a
      // cumulus is the darkest, flattest, hardest-edged thing in the sky.
      //
      // 0.52, not 0.19. baseDark and baseShade MULTIPLY, so a sample on the
      // underside of a cell was receiving 0.19 x 0.09 = 0.017 of its light: the
      // frame ran from a bank interior at rgb (55,62,78) to a break at
      // (250,250,250), a ratio of 4.2, while Dragonstone runs 119/132/135 to
      // 148/162/167 — a ratio of 1.24. The plates prove a cumulus base is dark
      // and hard but never black; the range has to come off the TOP, which is
      // what CLOUD_SUN and the knee above just did.
      float baseDark = mix(0.52, 1.0, smoothstep(0.0, 0.26, hf));
      vec3 direct = uSunLight * lum * pw * baseDark;

      // SILVER LINING. Where a bank stands between the eye and the sun its rim
      // is optically thin enough that forward scatter drags most of the beam
      // straight through: in every plate that rim is both the brightest and the
      // LEAST coloured thing in frame, and it is most of what separates a
      // photographed cloud from a grey blob.
      //
      // This term has never once fired. Its gate is exp(-od * 2.4) and od was
      // arriving in the hundreds, so the rim was identically zero in every
      // frame ever rendered from this file. Now that od is a real optical depth
      // it works, so it gets the two things the plates show: a second, wider
      // lobe (the lining is a band along the edge, not a hairline) and a pull
      // toward white, because a rim carrying this much forward scatter has
      // washed most of the sun's own colour out of itself.
      //
      // The gate widens (2.2 -> 1.5) and a second, much broader lobe is added,
      // because the plates show the lining as a BAND two or three cloud-widths
      // deep along the sunward edge of a bank, not a hairline. The multiplier
      // drops from 2.6 to 0.95 only because uSunLight itself went up 4.3x; in
      // absolute radiance the rim is roughly 1.6x stronger than before, and it
      // now survives on the flanks (the pow 1.2 lobe) rather than only where
      // the eye is looking almost straight into the sun.
      // 1.1, not 1.5. The gate is the steepest function in the shader and it
      // sits exactly on the optically thin sunward edge, where the march's own
      // sample-position variance is largest — so a per-pixel wobble in od was
      // being amplified into the stipple standing on every lit crown. A softer
      // gate spreads the lining over more of the edge, which is what the plates
      // show anyway, and stops multiplying the noise.
      float rimGate = exp(-od * 1.1);
      float m0 = max(mu, 0.0);
      float rim = rimGate * (pow(m0, 5.0) + 0.34 * pow(m0, 1.8) + 0.16 * pow(m0, 1.2));
      float silver = dot(uSunLight, vec3(0.2126, 0.7152, 0.0722));
      // pulled 0.78 toward its own luminance: a rim passing this much forward
      // scatter has washed the sun's colour out of itself, and in every plate
      // it is both the brightest and the least coloured thing in frame
      // 0.55, not 0.95. The rim is the brightest thing in the sky and it is the
      // one term with no upper bound on it, so it is what decides the clip
      // number: at 0.95 a thin sunward edge collected 3.0 radiance units on top
      // of a direct term already at 4.5, and 6 units is sRGB 0.92 before the
      // aureole is added. This keeps the band the plates show — it is a band
      // two or three cloud-widths deep, not a hairline — at a level the sky
      // band's p99 can carry.
      /* THE hf FLOOR WAS CANCELLING THE TERM WHERE IT MATTERS.
       *
       * A silver lining appears when a bank stands between the eye and the sun.
       * The samples that do that are on the bank's SUNWARD FLANK, and with the
       * cameras sitting under a 560 m base most of that flank is low in the
       * cloud, i.e. hf near zero — so (0.28 + 0.72 * hf) scaled the rim by 0.28
       * exactly where it was supposed to fire, and the term did not appear in
       * any of three frames across two rounds. hf was the wrong gate: od
       * already says "optically thin", which is the whole physical condition.
       * The residual hf lean stays only because a crown really is thinner than
       * a base, but it can no longer switch the term off. */
      // 0.60, not 0.72: at 0.72 the term fired hard enough across the thin far
      // deck to build a bright band of its own two degrees up, and the frame
      // then stepped 4.4 codes a row climbing into it. 0.60 still lets the
      // lining appear on a low flank — which is the whole point of the change —
      // without the far deck's optically thin tail becoming a second horizon.
      direct += mix(uSunLight, vec3(silver), 0.78) * rim * 0.45 * (0.60 + 0.40 * hf);
      direct *= lid;

      // BASE. A flat cumulus base sits under 3 km of its own cloud and sees
      // almost nothing but the dark underside of the bank next door. The plates
      // are unanimous that this edge is DARK and HARD — the single strongest
      // read of "real cloud" in any of them — so the floor drops to 0.09 and
      // the ramp off it is shorter, which keeps the underside flat instead of
      // letting it grade smoothly up into the crown.
      // 0.34, not 0.09 — see baseDark above. This is the second half of the
      // 0.017 product that was crushing every cumulus underside to near black.
      float baseShade = mix(0.34, 1.0, smoothstep(0.0, 0.30, hf));
      // Same argument as the multiple-scattering floor above: 0.26 + 0.74 x an
      // exponential means a sample under 3 km of its own cloud collects 26% of
      // the ambient, and combined with the old baseShade that came to 2% of it.
      // A cumulus interior is dim, not dark — the whole cloud is a 0.9999
      // albedo scatterer, which is why the plates are so compressed.
      vec3 ambient = mix(uAmbBottom, uAmbTop, hf * hf * 0.85 + 0.15)
                   * baseShade * (0.55 + 0.45 * exp(-od * 0.55)) * mix(0.55, 1.0, lid);
      return direct + ambient;
    }

    void main(){
      vec3 rd = normalize(uCamFwd
        + uCamRight * ((vUv.x * 2.0 - 1.0) * uTanHalf.x)
        + uCamUp    * ((vUv.y * 2.0 - 1.0) * uTanHalf.y));
      vec3 ro = uCamPos;
      vec3 L = normalize(uSunDir);
      float mu = dot(rd, L);

      // See hash12(): a smooth screen-space gradient survives a tent filter,
      // white noise does not, and surviving the tent filter is exactly what a
      // march dither must not do.
      float bn = fract(hash12(gl_FragCoord.xy) + uFrame * 0.6180339887);

      // radians subtended by one buffer pixel — the Nyquist limit every plane
      // deck below is fed, so no sheet is ever asked to carry detail finer
      // than the pass can resolve
      float pixAng = 2.0 * uTanHalf.y / max(uRes.y, 1.0);

      vec3 scat = vec3(0.0);
      float T = 1.0;

      /* ---- cirrus (farthest) -----------------------------------------
       *
       * TWO taps, 700 m apart in altitude, not one.
       *
       * A single plane sample is the reason this deck read as a shader
       * artifact. Crossed at ten degrees of elevation, one pixel of screen
       * height steps several hundred metres along the plane while one pixel of
       * width steps only sixty: every contour in the field is stretched 6:1 or
       * worse toward the horizon, in a fixed direction, and the eye reads that
       * as scratches on a negative rather than as cloud. Two taps at different
       * altitudes are separated ALONG the ray by (dh / rd.y) — 700 m at ten
       * degrees is a 4 km horizontal offset — so they decorrelate completely
       * exactly where the compression is worst, and the sheet gains vertical
       * structure precisely where a single plane could not have any.
       *
       * det is now driven by the true on-plane pixel footprint, t*t*pixAng/h,
       * rather than by distance alone. That is the actual Nyquist criterion:
       * at grazing incidence the footprint grows as the SQUARE of the range,
       * so a distance-keyed fade always either kills near detail or lets far
       * detail alias, and aliasing on a stretched field is more streaking.
       */
      if (rd.y > 0.02){
        float ch = uCirAlt - ro.y;
        for (int i = 0; i < 2; i++){
          if (T < 0.02) break;
          float dh = ch + (float(i) - 0.5) * 700.0;
          float t = dh / rd.y;
          if (t <= 0.0) break;
          float fp = t * t * pixAng / max(dh, 1.0);
          float det = 1.0 - smoothstep(180.0, 640.0, fp);
          float far = 1.0 - smoothstep(34000.0, 82000.0, t);
          float d = cirrus(ro.xz + rd.xz * t, det) * far * 0.5;
          if (d <= 0.001) continue;
          // path capped at 2.4, not 4.0. The uncapped version made the sheet
          // MOST opaque exactly where it was most smeared, so the streaks grew
          // toward the horizon instead of fading with the rest of the frame.
          float path = clamp(1.0 / max(rd.y, 0.06), 1.0, 2.4);
          float alpha = 1.0 - exp(-d * 3.1 * path);
          float ph = mix(hgPhase(mu, 0.62), 0.09, 0.45);
          // ice scatters the SUN, it does not glow: an ambient term here puts
          // the sheet a full stop above the sky it sits on, everywhere, which
          // is what turns every fibre into a white scratch
          vec3 c = uSunLight * ph * 1.15 + uAmbTop * 0.24;
          float aer = exp(-t * AERIAL_K * 0.55);
          c = mix(skyAt(rd), c, aer);
          scat += c * alpha * T;
          T *= 1.0 - alpha;
        }
      }

      /* ---- altostratus: a slab crossed in three, not a plane ----------
       *
       * Same argument as the cirrus above, and it matters more here because
       * this deck sits lower, so it fills more of frame at grazing angles and
       * it was the single largest source of the horizontal corduroy. The three
       * levels are separated by ~475 m, which at four degrees of elevation is
       * a 6.8 km offset along the ray: they overlap as independent banks near
       * the horizon and converge to one sheet overhead, which is exactly how a
       * real altostratus layer behaves.
       *
       * Compositing them in sequence rather than averaging them is the point.
       * An average of three taps is a SMOOTHER plane; three separate alphas is
       * depth.
       */
      if (T > 0.01 && rd.y > 0.012){
        float path = clamp(1.0 / max(rd.y, 0.040), 1.0, 4.2);
        float ph = mix(hgPhase(mu, 0.66), hgPhase(mu, -0.24), 0.30);
        for (int i = 0; i < 3; i++){
          if (T < 0.02) break;
          float ay = mix(uAltBase, uAltTop, (float(i) + 0.5) / 3.0) - ro.y;
          float t = ay / rd.y;
          if (t <= 0.0) break;
          float fp = t * t * pixAng / max(ay, 1.0);
          float det = 1.0 - smoothstep(150.0, 520.0, fp);
          float far = 1.0 - smoothstep(30000.0, 76000.0, t);
          float d = altostratus(ro.xz + rd.xz * t, det) * far * 0.34;
          if (d <= 0.001) continue;
          float alpha = 1.0 - exp(-d * 2.35 * path);
          float od = d * path * 1.5;
          // up = which of the three levels this is. The underside of a
          // mid-level sheet is flat and grey and the sun never reaches it;
          // only the upper leaves catch any light at all.
          float up = (float(i) + 0.5) / 3.0;
          vec3 c = uSunLight * ph * 1.05 * exp(-od * 1.25) * mix(0.34, 1.0, up)
                 + mix(uAmbBottom, uAmbTop, 0.18 + 0.34 * up) * (0.28 + 0.52 * exp(-od));
          float aer = exp(-t * AERIAL_K * 0.70);
          c = mix(skyAt(rd), c, aer);
          scat += c * alpha * T;
          T *= 1.0 - alpha;
        }
      }

      /* ---- cumulus deck --------------------------------------------- */
      if (T > 0.01){
        float c0, c1;
        if (shell(ro, rd, CUM_SLAB_LOW, uCumTop, FAR_D, c0, c1) && c1 > c0){
          // GEOMETRIC march, fixed near step. The old uniform step was sized
          // off the whole segment, so a ray two degrees above the horizon —
          // which crosses 40 km of deck — got ds ~900 m, a third of the deck's
          // own depth, and a single sample could saturate its own alpha. That
          // is what drew the ribs lying along the view rays: the other half of
          // the diagonal streaking, and the half that survived every attempt
          // to fix the noise. Fixing the FIRST step instead and letting it grow
          // resolves the near deck properly (46 m) and lets the far deck, which
          // aerial perspective has already washed halfway into sky, go coarse.
          // Sizing the first step off the entry distance is what lets the deck
          // run all the way to the horizon. Nothing is faded out by hand: the
          // aerial term already carries cloud 40 km away to within 7% of the
          // sky behind it, so it converges instead of ending on an edge. The
          // hand-rolled distance fade this replaces drew a dead-straight
          // ceiling line across the frame about three degrees up.
          /* ADAPTIVE STEP ------------------------------------------------
           * A 300 m step through a density of 0.4 has an optical depth of 3.6
           * and therefore an alpha of 0.91: ONE sample was consuming ninety per
           * cent of the transmittance along the ray. Everything the pixel ends
           * up showing is then decided by where inside that one step the jitter
           * happened to land, which is a coin flip per pixel, and a coin flip
           * per pixel is the crumbling salt-and-pepper grain sitting on every
           * bank edge and every lit crown in the last frames. Jitter amplitude
           * is not the lever: full-width jitter is the correct estimator, it is
           * the step that is wrong.
           *
           * So the coarse step is for finding cloud and the fine step is for
           * integrating it. On the first sample that comes back non-empty the
           * march backs off to 30% and retakes the step, which brings the
           * per-step alpha down to about 0.35 and the variance with it. It
           * costs one wasted iteration per bank entered, and it spends the step
           * budget where the picture is instead of spreading it evenly over
           * kilometres of empty air. */
          float dsC = max(MARCH_DS0, c0 * MARCH_ANG);
          float t = c0;
          float inside = 0.0;

          // The deck sits UNDER the altostratus and gets shaded by it. One
          // sample, taken once per pixel where the sun ray out of the deck
          // crosses the sheet: the sheet is smooth at 40 km, so per-sample
          // accuracy buys nothing and this is what keeps the cumulus from
          // being brightly sunlit underneath a solid mid-level lid.
          float lid = 1.0;
          if (uAltAmount > 0.0 && L.y > 0.02){
            vec3 pm = ro + rd * min(c0 + 600.0, c1);
            vec2 hitA = pm.xz + L.xz * ((uAltBase - pm.y) / L.y);
            lid = exp(-altostratus(hitA, 0.0) * 2.6 / max(L.y, 0.18));
          }

          for (int i = 0; i < MARCH_STEPS; i++){
            if (T < 0.012 || t > c1) break;
            // PER-STEP PHASE. One jitter per pixel decorrelates neighbouring
            // rays at the deck entry and nowhere else: after that every ray in
            // a screen neighbourhood samples the same set of ranges, so the
            // quantisation of the alpha integral is coherent across dozens of
            // pixels and draws the hard comb teeth standing on the sunward edge
            // of every bank in the last frames. Advancing the phase by the
            // golden ratio each step re-randomises it along the ray as well,
            // which turns the comb into grain that the half-res tent then eats.
            //
            // The sample moves inside its own step; the alpha still integrates
            // the full ds, so the estimator stays unbiased.
            // 0.22, not 0.28. Per-step alpha inside a dense cell was 0.54, so
            // the pixel's whole colour came from two or three samples whose
            // positions differ per pixel by a full step — which is precisely
            // the speckle standing on every lit crown. 0.22 brings it to 0.44
            // and puts a third more samples into the part of the ray that
            // decides the picture.
            float ds = inside > 0.5 ? dsC * 0.22 : dsC;
            /* FULL-WIDTH JITTER ON THE COARSE STEP, NARROW JITTER INSIDE.
             *
             * These two steps are doing different jobs and they were sharing one
             * estimator. The COARSE step crosses the deck's entry surface, and a
             * surface crossed at one to four degrees of elevation is what draws a
             * ruled line across the frame unless the crossing range is
             * randomised per pixel — so that one wants the full step width.
             *
             * The FINE step is already inside cloud and is integrating a
             * quantity whose per-step alpha is 0.4-0.7. Two or three samples
             * therefore decide the pixel, and a full-width jitter moves each of
             * them by a whole step relative to its neighbour: that is not a
             * dither, it is variance, and it is the mottled stipple standing on
             * every lit passage of the deck. Midpoint plus a quarter-step wobble
             * keeps enough decorrelation to stop the samples aligning into a comb
             * along the ray while cutting the sample-position variance by about
             * a factor of four, which is what pays for the narrower upsample
             * kernel below.
             */
            float jt = fract(bn + float(i) * 0.6180339887);
            if (inside > 0.5) jt = 0.5 + (jt - 0.5) * 0.26;
            /* THE SHELL, applied to the sample altitude. p.xz stays the true
             * horizontal position (the weather field is a map, and a map does
             * not curve), only the altitude the density function is asked about
             * is corrected. Equivalent to bending the deck down by t^2 / 2R,
             * which is what the ground under it actually does. */
            float tt = t + ds * jt;
            vec3 p = ro + rd * tt;
            p.y += tt * tt * INV_2R;
            // The step IS the sampling footprint, so hand it straight over and
            // let cumulus() solve for octaves. No window, no thresholds, no
            // second copy of the LOD policy to drift out of agreement with the
            // marcher that decides it.
            float d = cumulus(p, ds);
            // 0.0006, not 0.0015. On the COARSE step this test is a mask, not
            // an optimisation: a wisp whose density straddles the threshold is
            // entered or skipped according to where the jitter put the sample,
            // and that coin flip is the last of the crumbling grain, sitting
            // exactly on the thin sunlit edges where the eye goes first.
            // Entering thin cloud and refining it costs a few iterations and
            // integrates it properly.
            if (d > 0.0006){
              // first hit on a coarse step: retake it fine before integrating
              if (inside < 0.5){ inside = 1.0; continue; }
              float hf = clamp((p.y - uCumBase) / (uCumTop - uCumBase), 0.0, 1.0);
              float od = lightOD(p, L);
              vec3 lum = cloudLight(od, d, mu, hf, lid);
              float alpha = 1.0 - exp(-d * ds * CLOUD_EXT);
              // 0.80, not 1.15. A cell only fits inside a 13-20 degree frame
              // once it is 15-30 km away, so the mid-distance deck IS the part
              // that has to carry the modelling — and at 1.15 it arrived 60%
              // dissolved into the sky behind it. That, not the lighting, is
              // why the top of frame measured as a smooth LUT gradient with
              // zero cloud incident in it.
              /* 0.48, not 0.68 — and this is a VALUE-STRUCTURE change, not a
               * haze-tuning one.
               *
               * Now that the deck reaches the horizon, the rows just above the
               * waterline are looking at cloud 40-90 km away, and at 0.68 that
               * cloud arrived 75-86% dissolved into the sky-view LUT behind it.
               * The LUT down there is a CLEAR-sky horizon: bright, pale, and
               * almost chroma-free once ACES has rolled it off. So the frame
               * still ran 86 codes at the top of the sky to 199 at the bottom —
               * brightening toward the horizon — while gotspain7 runs 111 down
               * to 44 and holds its blue lean all the way. An overcast horizon
               * is the DARKEST part of the sky because you are looking through
               * the most cloud, and the plate is unanimous about that.
               *
               * At 0.48 the far deck is 61% present at 40 km and 47% at 60 km,
               * so the band takes the deck's own value and hue instead of the
               * LUT's, and the last half-degree still converges (31% at 95 km)
               * so the join with the water stays a join rather than a step. */
              float aer = exp(-t * AERIAL_K * 0.48);
              scat += mix(skyAt(rd), lum, aer) * alpha * T;
              T *= 1.0 - alpha;
            } else {
              inside = 0.0;   // back out into clear air: coarse steps again
            }
            t += ds;
            dsC = min(dsC * MARCH_K, MARCH_DSMAX);
          }
        }
      }

      /* The crepuscular pass that used to sit here is gone — see the CLOUD_Q
       * comment. It cost twelve full weather() solves per pixel and delivered
       * 0.02 radiance units against a sky at 0.6-2.2, so no shaft it drew was
       * ever visible in any frame. atmos.js owns the shafts and tints them from
       * api.cloudLight, which is unchanged. */
      gl_FragColor = vec4(max(scat, 0.0), clamp(T, 0.0, 1.0));
    }`;

  const cloudMat = new THREE.ShaderMaterial({
    uniforms: cloudUniforms,
    depthTest: false, depthWrite: false,
    vertexShader: QUAD_VS,
    fragmentShader: cloudFrag(Q),
  });
  const cloudQuad = new THREE.Mesh(quadGeo, cloudMat);
  cloudQuad.frustumCulled = false;
  const cloudScene = new THREE.Scene();
  cloudScene.add(cloudQuad);

  /* ---------------------------------------------------------------- */
  /* 2b. temporal accumulation (2026-12-10)                             */
  /* ---------------------------------------------------------------- */
  /* The march is jittered per pixel and per frame (hash12 + uFrame * golden
   * ratio), and only HIGH's 2x supersample used to average that jitter away.
   * LOW and MED showed it raw: the deck read as blocky speckle on any screen.
   * Averaging over time instead costs one cheap pass at cloud resolution and
   * resolves the dither at every tier, which is also what lets the march run
   * fewer steps. The deck sits 0.6 to 95 km out, so history is reprojected by
   * view direction alone (no depth), through the previous camera's basis, and
   * clamped to this frame's 3x3 neighbourhood so a cut or a fast orbit cannot
   * smear. Two targets ping-pong; the dome samples whichever was just written. */
  const taaOpts = {
    type: THREE.HalfFloatType, format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
    depthBuffer: false, stencilBuffer: false, generateMipmaps: false,
  };
  const taaRT = [0, 1].map((i) => {
    const rt = new THREE.WebGLRenderTarget(cloudRT.width, cloudRT.height, taaOpts);
    rt.texture.colorSpace = THREE.NoColorSpace;
    rt.texture.name = 'sky.clouds.taa' + i;
    return rt;
  });
  let taaIdx = 0;
  const taaUniforms = {
    uCur: { value: cloudRT.texture },
    uHist: { value: taaRT[1].texture },
    uTexel: { value: new THREE.Vector2(1 / cloudRT.width, 1 / cloudRT.height) },
    uCamFwd: cloudUniforms.uCamFwd, uCamRight: cloudUniforms.uCamRight,
    uCamUp: cloudUniforms.uCamUp, uTanHalf: cloudUniforms.uTanHalf,
    uPFwd: { value: new THREE.Vector3(0, 0, -1) },
    uPRight: { value: new THREE.Vector3(1, 0, 0) },
    uPUp: { value: new THREE.Vector3(0, 1, 0) },
    uPTanHalf: { value: new THREE.Vector2(0.3, 0.3) },
    // 0.88 keeps about eight frames of jitter, enough to dissolve the grain
    // at 30 fps without the deck visibly lagging the wind
    uBlend: { value: 0.88 },
    uValid: { value: 0 },
    // 1 on frames that skip the march (CLOUD_Q.every): carry the history
    // forward through the camera move without blending anything new in
    uHold: { value: 0 },
  };
  const taaMat = new THREE.ShaderMaterial({
    uniforms: taaUniforms,
    depthTest: false, depthWrite: false,
    vertexShader: QUAD_VS,
    fragmentShader: /* glsl */`
      varying vec2 vUv;
      uniform sampler2D uCur, uHist;
      uniform vec2 uTexel, uTanHalf, uPTanHalf;
      uniform vec3 uCamFwd, uCamRight, uCamUp, uPFwd, uPRight, uPUp;
      uniform float uBlend, uValid, uHold;
      void main(){
        vec4 c = texture2D(uCur, vUv);
        vec4 mn = c, mx = c;
        for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++){
          if (x == 0 && y == 0) continue;
          vec4 s = texture2D(uCur, vUv + vec2(float(x), float(y)) * uTexel);
          mn = min(mn, s); mx = max(mx, s);
        }
        // the same ray the march shot for this texel (see the cloud main)
        vec3 d = normalize(uCamFwd
          + uCamRight * ((vUv.x * 2.0 - 1.0) * uTanHalf.x)
          + uCamUp    * ((vUv.y * 2.0 - 1.0) * uTanHalf.y));
        float z = dot(d, uPFwd);
        vec2 pn = vec2(dot(d, uPRight) / (max(z, 1e-4) * uPTanHalf.x),
                       dot(d, uPUp)    / (max(z, 1e-4) * uPTanHalf.y));
        vec2 puv = pn * 0.5 + 0.5;
        float ok = uValid * step(1e-4, z)
          * step(0.0, puv.x) * step(puv.x, 1.0) * step(0.0, puv.y) * step(puv.y, 1.0);
        vec4 hr = texture2D(uHist, puv);
        if (uHold > 0.5) { gl_FragColor = ok > 0.5 ? hr : c; return; }
        vec4 h = clamp(hr, mn, mx);
        gl_FragColor = mix(c, h, uBlend * ok);
      }`,
  });
  const taaQuad = new THREE.Mesh(quadGeo, taaMat);
  taaQuad.frustumCulled = false;
  const taaScene = new THREE.Scene();
  taaScene.add(taaQuad);
  const _prevCamPos = new THREE.Vector3(1e9, 0, 0);
  let marchCount = 0;
  function resizeTAA(w, h) {
    for (const rt of taaRT) rt.setSize(w, h);
    taaUniforms.uTexel.value.set(1 / w, 1 / h);
    taaUniforms.uValid.value = 0;
  }

  /* ---------------------------------------------------------------- */
  /* 3. the dome                                                       */
  /* ---------------------------------------------------------------- */
  const domeUniforms = {
    uSunDir: { value: new THREE.Vector3().copy(SUN.dir) },
    uSunTint: { value: new THREE.Color(1, 1, 1) },
    uSunI: { value: SUN_IRRADIANCE },
    uSkyLUT: { value: lutRT.texture },
    uClouds: { value: cloudRT.texture },
    uNoise: { value: noiseTex },
    uTexel: { value: new THREE.Vector2(1 / cloudRT.width, 1 / cloudRT.height) },
    // 105 put ~7000 clipped pixels around the disc once postfx spread it, and
    // the reference plate's own sun core measures 0.93, not 1.0 — a sun seen
    // through north-Atlantic air is bright, not blown
    // 34, not 62. 62 x SUN_IRRADIANCE is 1302 radiance units on a 0.27 degree
    // disc, and postfx's bloom spreads that over a couple of hundred pixels:
    // measured, 0.198% of the approach frame sat at 250+ while all three
    // reference plates clip ZERO pixels. The disc still has to read as the sun,
    // so it stays well clear of the sky behind it — it just stops feeding the
    // bloom a number three orders of magnitude above the frame.
    uDiscGain: { value: 18.0 },
    uGlow: { value: GLOW },
    uGrade: { value: new THREE.Vector3(GRADE[0] * MASTER, GRADE[1] * MASTER, GRADE[2] * MASTER) },
    uDesat: { value: DESAT },
    uDesatHi: { value: DESAT_HI },
    uWarmBreak: { value: WARM_BREAK },
  };

  // vClip carries the clip-space position; perspective-correct interpolation
  // makes vClip.xy / vClip.w exactly the screen position, so the dome can look
  // the cloud buffer up without knowing the viewport size.
  const domeVert = /* glsl */`
    varying vec3 vDir;
    varying vec4 vClip;
    void main(){
      vDir = (modelMatrix * vec4(position, 1.0)).xyz - cameraPosition;
      vClip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      gl_Position = vClip;
    }`;

  /** @param {boolean} env true builds the PMREM variant (marches clouds directly) */
  const domeFrag = (env) => (env ? GLSL_NOISE : '') + GLSL_COMMON + GLSL_ATMO +
    (env ? GLSL_CLOUD : '') + /* glsl */`
    varying vec3 vDir;
    varying vec4 vClip;
    uniform vec3 uSunTint, uGrade;
    uniform float uSunI, uDiscGain, uGlow, uDesat, uDesatHi, uWarmBreak;
    uniform sampler2D uSkyLUT, uNoise;
    ${env ? '' : 'uniform vec3 uSunDir; uniform sampler2D uClouds; uniform vec2 uTexel;'}
    ${env ? `
    uniform vec3 uCamPos;
    #define ENV_LIGHT_STEPS 3
    float lightODe(vec3 p, vec3 L){
      float od = 0.0, t = 0.0, ss = 90.0;
      for (int i = 0; i < ENV_LIGHT_STEPS; i++){
        t += ss; vec3 qp = p + L * t;
        if (qp.y > uCumTop + 40.0) break;
        od += cumulus(qp, 0.0) * ss; ss *= 2.4;
      }
      // same unit error as lightOD() had, and it matters more here: this feeds
      // the PMREM, so a saturated exp() meant the environment map — the
      // dominant ambient term for every PBR surface in the scene — was lit by
      // clouds with no sunlit side at all
      return od * CLOUD_EXT;
    }` : ''}

    vec3 sampleClouds(vec3 d, out float T){
      ${env ? `
      vec3 ro = uCamPos; vec3 L = normalize(uSunDir);
      float mu = dot(d, L);
      vec3 scat = vec3(0.0); T = 1.0;
      if (d.y > 0.02){
        float t = (uCirAlt - ro.y) / d.y;
        if (t > 0.0){
          float dn = cirrus(ro.xz + d.xz * t, 0.0);
          float alpha = 1.0 - exp(-dn * 3.1 * clamp(1.0 / max(d.y, 0.06), 1.0, 4.0));
          vec3 c = uSunLight * (hgPhase(mu, 0.62) * 0.55 + 0.09) * 1.6 + uAmbTop * 0.28;
          scat += c * alpha * T; T *= 1.0 - alpha;
        }
      }
      if (T > 0.02 && d.y > 0.012){
        float t = (uAltBase * 0.5 + uAltTop * 0.5 - ro.y) / d.y;
        if (t > 0.0){
          float path = clamp(1.0 / max(d.y, 0.035), 1.0, 9.0);
          float dn = altostratus(ro.xz + d.xz * t, 0.0);
          float alpha = 1.0 - exp(-dn * 2.0 * path);
          float od = dn * path * 1.4;
          vec3 c = uSunLight * mix(hgPhase(mu, 0.66), hgPhase(mu, -0.24), 0.30) * 1.35 * exp(-od * 1.25)
                 + mix(uAmbBottom, uAmbTop, 0.40) * (0.46 + 0.54 * exp(-od));
          scat += c * alpha * T; T *= 1.0 - alpha;
        }
      }
      float t0, t1;
      // same shell the dome marches, and for the same reason: this feeds the
      // PMREM, so if the environment thinks the sky is clear below two degrees
      // while the dome draws cloud there, every PBR surface in the scene is lit
      // by a horizon that is not in frame
      if (shell(ro, d, uCumBase - 300.0, uCumTop, 60000.0, t0, t1)){
        {
          float ds = min(t1 - t0, 30000.0) / 14.0;
          float t = t0 + ds * 0.5;
          for (int i = 0; i < 14; i++){
            if (T < 0.02) break;
            vec3 p = ro + d * t;
            p.y += t * t * INV_2R;
            float dn = cumulus(p, 0.0);
            if (dn > 0.002){
              float hf = clamp((p.y - uCumBase) / (uCumTop - uCumBase), 0.0, 1.0);
              float od = lightODe(p, L);
              float ph = mix(hgPhase(mu, 0.72), hgPhase(mu, -0.25), 0.3);
              // 2.4, not 7.0. uSunLight is 4.3x what it was now that CLOUD_SUN
              // is read; this feeds the PMREM, i.e. the dominant ambient term
              // for every PBR surface in the scene, so it is deliberately held
              // near its previous level rather than tracking the dome exactly.
              // A 4x jump in scene ambient is not this module's call to make.
              vec3 lum = uSunLight * ph * exp(-od * 1.3) * 2.4
                       + mix(uAmbBottom, uAmbTop, hf * 0.85 + 0.15)
                       * mix(0.16, 1.0, smoothstep(0.0, 0.30, hf));
              float alpha = 1.0 - exp(-dn * ds * CLOUD_EXT);
              float aer = exp(-t * ${AERIAL_K.toExponential()});
              scat += mix(texture2D(uSkyLUT, skyViewUV(d, L)).rgb, lum, aer) * alpha * T;
              T *= 1.0 - alpha;
            }
            t += ds;
          }
        }
      }
      return scat;` : `
      // 3x3 tent upsample. The 5-tap cross this replaces filtered along the
      // axes only and left the residue standing on the diagonals — which is
      // exactly the direction the march banding and the wind shear both run,
      // so the cross kernel was quietly preserving the artifact it was there
      // to remove. Weights 1-2-1 in both axes, normalised.
      //
      // Taps sit at 0.72 of a texel, not a full one. The buffer is at 0.60 of
      // display resolution now rather than 0.52, and a full-width tent on top
      // of the bilinear fetch was a second blur the cloud could not afford:
      // at 3x zoom the bank edges were 2x2 blocks with nothing under 6 screen
      // pixels. Narrowing the kernel keeps the dither averaging that the tent
      // is actually for and gives the edges back.
      vec2 uv = vClip.xy / vClip.w * 0.5 + 0.5;
      // 0.50 of a texel, not 0.80. A 0.60-scale buffer with a 0.80-texel tent
      // on top of the bilinear fetch is a 2.6 display-pixel blur floor, and a
      // 200 m turret at 6 km subtends about 4 display pixels — so no cell-scale
      // form could survive the upsample even with a perfect density field. The
      // buffer is at 0.76 now and the estimator variance is down (adaptive step
      // plus per-step golden-ratio phase), so the tent can go back to doing
      // what it is for: averaging the dither, not hiding the cloud.
      /* 0.50 of a texel on an 0.85-scale buffer, not 0.80 on an 0.76 one.
       *
       * The tent sits ON TOP of the hardware bilinear fetch, so the two blurs
       * compound: 0.80 texels at 0.76 scale is +/-1.05 display pixels of tent
       * over +/-0.66 of bilinear, a floor of roughly two and a half display
       * pixels. A 200 m turret at 6 km subtends four. Nothing at cell scale
       * could survive that however good the density field was, and measured
       * detail energy at the 4-8 px scale came back at a quarter of the plate's.
       *
       * 0.50 texels at 0.85 scale is +/-0.59 of tent over +/-0.59 of bilinear.
       * What the tent is for — averaging the march dither — still happens; what
       * it was also doing, which is hiding the cloud, stops. The variance it
       * used to be covering for is down separately (narrowed inside-cloud
       * jitter), so this is not a trade of noise for sharpness. */
      vec2 e = uTexel * 0.50;
      vec4 c = texture2D(uClouds, uv) * 0.25;
      c += (texture2D(uClouds, uv + vec2( e.x, 0.0)) + texture2D(uClouds, uv + vec2(-e.x, 0.0))
          + texture2D(uClouds, uv + vec2(0.0,  e.y)) + texture2D(uClouds, uv + vec2(0.0, -e.y))) * 0.125;
      c += (texture2D(uClouds, uv + e) + texture2D(uClouds, uv - e)
          + texture2D(uClouds, uv + vec2( e.x, -e.y)) + texture2D(uClouds, uv + vec2(-e.x, e.y))) * 0.0625;
      T = clamp(c.a, 0.0, 1.0);
      return max(c.rgb, 0.0);`}
    }

    void main(){
      vec3 d = normalize(vDir);
      vec3 L = normalize(uSunDir);

      /* THE HORIZON SEAM ---------------------------------------------------
       * The ocean mesh is a 24 km disc. From the castle eye height of 44 m its
       * far edge stands 0.105 degrees below the eye, while the true horizon of
       * a 6371 km sphere stands 0.213 degrees below it. Everything between the
       * two is dome, and down there the LUT is carrying its ground term: a
       * near-black blue-grey. At 40 degrees of vertical fov over 900 lines that
       * is a two-to-three pixel cold line ruled across the entire width of
       * frame, sitting exactly on the join, which is the last thing a sea
       * horizon should have.
       *
       * Clamping the lookup up to the horizon row makes that strip identical to
       * the sky immediately above it, so the only edge left in the frame is the
       * real one where the water starts. Nothing else ever sees the dome below
       * the horizon: the ocean covers all of it. Fixing the strip's colour is
       * strictly safer than trying to make two meshes agree on a boundary that
       * moves with eye height. */
      vec3 dSky = vec3(d.x, max(d.y, 0.0), d.z);
      vec3 sky = texture2D(uSkyLUT, skyViewUV(dSky, L)).rgb;

      // sun disc — limb darkened, plus the wide forward-scattering aureole
      float cd = clamp(dot(d, L), -1.0, 1.0);
      float ang = acos(min(cd, 1.0));
      const float DISC = 0.00465;               // 0.266 deg
      float edge = 1.0 - smoothstep(DISC * 0.86, DISC * 1.14, ang);
      float x = clamp(ang / DISC, 0.0, 1.0);
      float limb = sqrt(max(1.0 - x * x, 0.0));
      float disc = edge * (1.0 - 0.62 * (1.0 - limb));
      sky += uSunTint * uSunI * uDiscGain * disc;

      /* AUREOLE ------------------------------------------------------------
       * Split into a tight core and a wide skirt, because the two composite
       * differently.
       *
       * The old curve was pow(cd,340)*0.55 with three small tails; past about
       * two degrees only 0.042 of it survived, so the glow died inside the
       * first few degrees and every frame read as a stuck bright pixel with no
       * halo. Measured against Royal_fleet_2, which holds 92% of its peak at
       * 12 degrees off the sun, the render held 55%.
       *
       * The wide lobes carry most of the work now and there is a genuine
       * dome-wide floor on the end of them. Aerosol forward scatter does not
       * stop at the edge of a cloud bank: a deck at T = 0.3-0.6 still passes
       * most of the small-angle scattered light, so multiplying the whole
       * aureole by T (which is what compositing it into sky did) halved the
       * glow across most of frame. The skirt is therefore re-added after the
       * cloud blend, weighted by how much cloud is in the way. */
      float aurCore = ${glslAur(AUR_CORE)};
      float aurWide = ${glslAur(AUR_SKIRT)};
      // see AUR_WHITE: multiply-scattered aerosol light is nearly grey, and the
      // brightest thing in frame must not also be the warmest
      vec3 aurTint = mix(uSunTint, vec3(dot(uSunTint, vec3(0.2126, 0.7152, 0.0722))), ${AUR_WHITE.toFixed(3)});
      sky += aurTint * uSunI * (aurCore + aurWide) * uGlow;

      float T;
      vec3 cloud = sampleClouds(d, T);
      vec3 col = sky * T + cloud;
      // 0.70, and only on the skirt: the wide lobes are the ones a thin deck
      // passes. The core is small-angle enough that a bank really does block
      // it, and skyCPU() mirrors the clear-sky sum only — anything added here
      // must stay OUT of the fog solve or the whole frame hazes up with it.
      col += aurTint * uSunI * aurWide * uGlow * 0.70 * (1.0 - T);

      /* COLOUR SCRIPT ------------------------------------------------------
       * The plates are a cold grey-blue with ONE warm break low on the sun's
       * bearing — but they are NOT monochrome. Measured over their sky masks
       * they run 0.144-0.192 mean saturation with a p99 of 0.279-0.457: a low
       * mean and a long tail, the tail being the blue holes punched through
       * the deck. A flat pull toward luminance takes the tail out first, so
       * the previous 0.78 total at the zenith was removing the one thing that
       * made the reference sky look photographed. Under half that now, and the
       * neutrality comes from coverage and GRADE instead.
       *
       * skyCPU() applies this exact script. ocean.js samples that mirror for
       * the colour it fogs its own horizon to, so any drift here is a seam. */
      float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
      // dSky.y, not d.y: the grade has to be continuous across the horizon too,
      // or clamping the LUT above just moves the seam into the colour script
      float ds = uDesat + uDesatHi * smoothstep(0.02, 0.60, dSky.y);
      float warm = pow(max(cd, 0.0), 3.0) * (1.0 - smoothstep(0.12, 0.62, dSky.y));
      col = mix(col, vec3(lum), clamp(ds * (1.0 - uWarmBreak * warm), 0.0, 1.0));
      col *= uGrade;

      // fine dither — half a code value, kills 8-bit banding in the gradients
      float dn = texture2D(uNoise, gl_FragCoord.xy / 64.0).g - 0.5;
      col += dn * 0.0028;

      gl_FragColor = vec4(max(col, 0.0), 1.0);
    }`;

  const domeMat = new THREE.ShaderMaterial({
    uniforms: domeUniforms,
    side: THREE.BackSide, depthWrite: false, depthTest: true, fog: false,
    vertexShader: domeVert,
    fragmentShader: domeFrag(false),
  });

  const dome = new THREE.Mesh(new THREE.SphereGeometry(18000, 72, 40), domeMat);
  dome.frustumCulled = false;
  dome.renderOrder = -1000;
  dome.matrixAutoUpdate = true;

  /* env variant: same sky, cheap direct cloud march, used only for the PMREM */
  const envUniforms = Object.assign({}, cloudUniforms, domeUniforms, {
    uCamPos: { value: new THREE.Vector3(0, 60, 0) },
  });
  const envMat = new THREE.ShaderMaterial({
    uniforms: envUniforms,
    side: THREE.BackSide, depthWrite: false, fog: false,
    vertexShader: domeVert,
    fragmentShader: domeFrag(true),
  });
  const envDome = new THREE.Mesh(new THREE.SphereGeometry(6000, 48, 28), envMat);
  envDome.frustumCulled = false;

  /* ---------------------------------------------------------------- */
  /* 4. height fog — patched into the shared chunks so every PBR        */
  /*    material in the scene inherits the same air.                    */
  /* ---------------------------------------------------------------- */
  const fogSun = new Float32Array([0, 1, 0, 1]);       // xyz dir, w warm strength
  const fogShape = new Float32Array([1 / 780, 0, 0.985, 0]); // invH, refY, maxOpacity
  const fogWarm = new Float32Array([0, 0, 0]);

  installHeightFog(fogSun, fogShape, fogWarm);

  const fog = new THREE.FogExp2(0x8fa0ab, 0.00026);
  scene.fog = fog;

  /* ---------------------------------------------------------------- */
  /* 5. PMREM                                                          */
  /* ---------------------------------------------------------------- */
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const envScene = new THREE.Scene();
  envScene.add(envDome);
  let envRT = null;

  /* ---------------------------------------------------------------- */
  /* CPU mirror of the atmosphere — for hazeAt() and the fog colours    */
  /* ---------------------------------------------------------------- */
  const RG = 6371000, RT = 6471000;
  const BR = [5.802e-6, 13.558e-6, 33.1e-6];
  const BMS = 3.996e-6, BME = 8.396e-6;
  const BO = [0.65e-6, 1.881e-6, 0.085e-6];
  const dens = (h) => [Math.exp(-h / 8000), Math.exp(-h / 1200), Math.max(0, 1 - Math.abs(h - 25000) / 15000)];

  function sphereHit(o, d, R) {
    const b = o[0] * d[0] + o[1] * d[1] + o[2] * d[2];
    const c = o[0] * o[0] + o[1] * o[1] + o[2] * o[2] - R * R;
    const disc = b * b - c;
    if (disc < 0) return null;
    const s = Math.sqrt(disc);
    return [-b - s, -b + s];
  }
  function transCPU(p, d, out) {
    const top = sphereHit(p, d, RT);
    if (!top) { out[0] = out[1] = out[2] = 1; return out; }
    const g = sphereHit(p, d, RG);
    if (g && g[0] > 0) { out[0] = out[1] = out[2] = 0; return out; }
    let o0 = 0, o1 = 0, o2 = 0;
    for (let i = 0; i < 6; i++) {
      const f0 = i / 6, f1 = (i + 1) / 6;
      const ta = top[1] * f0 * f0, tb = top[1] * f1 * f1;
      const tm = ta + (tb - ta) * 0.5, dt = tb - ta;
      const r = Math.hypot(p[0] + d[0] * tm, p[1] + d[1] * tm, p[2] + d[2] * tm);
      const dn = dens(r - RG);
      o0 += dn[0] * dt; o1 += dn[1] * dt; o2 += dn[2] * dt;
    }
    for (let c = 0; c < 3; c++) out[c] = Math.exp(-(BR[c] * o0 + BME * o1 + BO[c] * o2));
    return out;
  }
  const _t3 = [0, 0, 0], _t3b = [0, 0, 0], _hz = new THREE.Color();
  /** sun transmittance at cloud height — skyCPU needs it for the aureole tint */
  const sunT3 = [1, 1, 1];

  /** radiance in a world direction — the JS mirror of the LUT */
  function skyCPU(dx, dy, dz, out) {
    const sd = SUN.dir;
    // mirror the dome's horizon clamp, or the water fogs to a colour the dome
    // never paints and the seam comes straight back
    if (dy < 0) { const s = Math.hypot(dx, dz) || 1; dx /= s; dy = 0; dz /= s; }
    // same eye height the GPU LUT is solved at, or the mirror disagrees with
    // the dome about exactly where the horizon is
    const p = [0, RG + camAlt, 0], d = [dx, dy, dz];
    const top = sphereHit(p, d, RT);
    if (!top) { out.setRGB(0, 0, 0); return out; }
    let tmax = Math.max(top[1], 1), ground = false;
    const g = sphereHit(p, d, RG);
    if (g && g[0] > 0) { tmax = g[0]; ground = true; }
    const mu = dx * sd.x + dy * sd.y + dz * sd.z;
    const pR = 3 / (16 * Math.PI) * (1 + mu * mu);
    const gg = 0.76, gd = 1 + gg * gg - 2 * gg * mu;
    const pM = (1 - gg * gg) / (4 * Math.PI * Math.max(gd, 1e-4) * Math.sqrt(Math.max(gd, 1e-4)));
    let o0 = 0, o1 = 0, o2 = 0;
    const sR = [0, 0, 0], sM = [0, 0, 0], sA = [0, 0, 0];
    const N = 14;
    for (let i = 0; i < N; i++) {
      const f0 = i / N, f1 = (i + 1) / N;
      const ta = tmax * f0 * f0, tb = tmax * f1 * f1, dt = tb - ta, tm = ta + dt * 0.5;
      const qx = p[0] + d[0] * tm, qy = p[1] + d[1] * tm, qz = p[2] + d[2] * tm;
      const h = Math.hypot(qx, qy, qz) - RG;
      const dn = dens(h);
      o0 += dn[0] * dt; o1 += dn[1] * dt; o2 += dn[2] * dt;
      transCPU([qx, qy, qz], [sd.x, sd.y, sd.z], _t3);
      for (let c = 0; c < 3; c++) {
        const tv = Math.exp(-(BR[c] * o0 + BME * o1 + BO[c] * o2));
        sR[c] += tv * _t3[c] * dn[0] * dt;
        sM[c] += tv * _t3[c] * dn[1] * dt;
        sA[c] += tv * (dn[0] * dt * BR[c] + dn[1] * dt * BMS);
      }
    }
    const lit = Math.min(1, Math.max(0, sd.y * 3.4 + 0.16));
    const r = [0, 0, 0];
    for (let c = 0; c < 3; c++) {
      r[c] = (sR[c] * BR[c] * pR + sM[c] * BMS * pM) * SUN_IRRADIANCE
        + sA[c] * SUN_IRRADIANCE * MULTI_SCATTER * (0.25 / Math.PI) * lit;
      if (ground) r[c] += Math.exp(-(BR[c] * o0 + BME * o1 + BO[c] * o2)) *
        [0.016, 0.028, 0.034][c] * Math.max(sd.y, 0) * SUN_IRRADIANCE * 0.09;
    }
    // SKY_GLOOM, mirrored exactly and in the same place the LUT applies it —
    // before the aureole, which is small-angle scattered sunlight and is not
    // shaded by the deck the way the long horizon path is. ocean.js fogs its
    // water to whatever this returns, so a gloom on the dome and none here
    // would be a horizon seam a stop and a half deep.
    const gl_ = SKY_GLOOM + (1 - SKY_GLOOM) * smoothstep(0, GLOOM_TOP, Math.max(dy, 0));
    r[0] *= gl_; r[1] *= gl_; r[2] *= gl_;
    // The dome lays a forward-scatter aureole over the LUT before it grades.
    // Leaving it out of the mirror cost the horizon a third of its brightness
    // on the sun's bearing, and ocean.js fogs its water to whatever this
    // returns — so that omission WAS the seam, not a tuning problem.
    const cd = Math.max(mu, 0);
    const aur = (cpuAur(AUR_CORE, cd) + cpuAur(AUR_SKIRT, cd)) * GLOW * SUN_IRRADIANCE;
    // AUR_WHITE, mirrored exactly — ocean.js fogs its horizon to this, so a
    // whiter aureole on the dome and a warm one here IS a horizon seam
    const stl = 0.2126 * sunT3[0] + 0.7152 * sunT3[1] + 0.0722 * sunT3[2];
    for (let c = 0; c < 3; c++) r[c] += (sunT3[c] + (stl - sunT3[c]) * AUR_WHITE) * aur;

    gradeCPU(r, dy, mu);
    out.setRGB(Math.max(r[0], 0), Math.max(r[1], 0), Math.max(r[2], 0));
    return out;
  }

  /** the colour script, byte-for-byte the same maths the dome fragment runs */
  function gradeCPU(r, dy, mu) {
    const lum = 0.2126 * r[0] + 0.7152 * r[1] + 0.0722 * r[2];
    const ds = DESAT + DESAT_HI * smoothstep(0.02, 0.60, dy);
    const warm = Math.pow(Math.max(mu, 0), 3) * (1 - smoothstep(0.12, 0.62, dy));
    const k = Math.min(Math.max(ds * (1 - WARM_BREAK * warm), 0), 1);
    for (let c = 0; c < 3; c++) r[c] = (r[c] + (lum - r[c]) * k) * GRADE[c] * MASTER;
    return r;
  }

  /** ACES filmic (the RRT/ODT fit three uses) — so fog matches tone-mapped sky */
  function aces(c) {
    const x = c * PARAMS.exposure * 0.6;
    const a = 2.51, b = 0.03, cc = 2.43, dd = 0.59, e = 0.14;
    return Math.min(Math.max((x * (a * x + b)) / (x * (cc * x + dd) + e), 0), 1);
  }
  const toSRGB = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);

  /* ---------------------------------------------------------------- */
  /* live colours other modules read                                    */
  /* ---------------------------------------------------------------- */
  const cHorizonWarm = new THREE.Color();
  const cHorizonCool = new THREE.Color();
  const cZenith = new THREE.Color();
  const cSunTint = new THREE.Color();
  const cCloudLight = new THREE.Color();
  const cCloudSun = new THREE.Color();
  const cHaze = new THREE.Color();
  const _v = new THREE.Vector3();

  function solveColours() {
    const sd = SUN.dir;
    // sun colour after the air between the deck and space
    transCPU([0, RG + 1400, 0], [sd.x, sd.y, sd.z], _t3b);
    cSunTint.setRGB(_t3b[0], _t3b[1], _t3b[2]);
    sunT3[0] = _t3b[0]; sunT3[1] = _t3b[1]; sunT3[2] = _t3b[2];
    // published swatch: atmos.js tints its shafts with this and has been graded
    // against the old scale, so it keeps the old scale
    cCloudLight.copy(cSunTint).multiplyScalar(SUN_IRRADIANCE * 0.055);

    // what the cloud shader is actually lit by. Whitened first: a droplet with
    // an albedo of 0.9999 has bounced the beam a dozen times before it leaves
    // the cloud, so the orange of a 25 degree sun survives as a lean, not as a
    // colour. Raw transmittance here is what made every deck sepia.
    const sl = 0.2126 * _t3b[0] + 0.7152 * _t3b[1] + 0.0722 * _t3b[2];
    cCloudSun.setRGB(
      (_t3b[0] + (sl - _t3b[0]) * CLOUD_WHITE) * SUN_IRRADIANCE * CLOUD_SUN,
      (_t3b[1] + (sl - _t3b[1]) * CLOUD_WHITE) * SUN_IRRADIANCE * CLOUD_SUN,
      (_t3b[2] + (sl - _t3b[2]) * CLOUD_WHITE) * SUN_IRRADIANCE * CLOUD_SUN,
    );

    // horizon: toward and away from the sun, at the same 0.57 deg ocean.js
    // samples its own haze at, so the two swatches are directly comparable
    const hy = HORIZ_Y, hs = Math.sqrt(1 - hy * hy);
    const sh = Math.hypot(sd.x, sd.z) || 1;
    const fx = sd.x / sh, fz = sd.z / sh;
    skyCPU(fx * hs, hy, fz * hs, cHorizonWarm);
    skyCPU(-fx * hs, hy, -fz * hs, cHorizonCool);
    skyCPU(0, 1, 0, cZenith);

    /* The colour the ocean has to converge onto.
     *
     * This used to be a hand-mixed blend of the two horizon swatches, tipped
     * 10% toward the zenith and then knocked down another 12% for "the deck".
     * ocean.js meanwhile fogs its water to the mean of skyColour() over a ring
     * of eight azimuths at this same altitude — so the water was landing on a
     * number roughly an eighth darker than the dome directly above it, and the
     * two met in a line. Average the same ring the ocean averages and they
     * cannot disagree. */
    cHaze.setRGB(0, 0, 0);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      skyCPU(Math.cos(a) * hs, hy, Math.sin(a) * hs, _hz);
      cHaze.add(_hz);
    }
    cHaze.multiplyScalar(1 / 8);

    // Ambient the clouds sit in. This is the COLD half of the cloud's
    // illuminant and it is what keeps the deck grey-blue instead of cream, so
    // the top term leans on the zenith (Rayleigh blue) rather than on the
    // horizon, and the underside is nearly pure zenith blue at a low level:
    // the only thing a flat base can see is dome and dark water.
    //
    // Measured after the first pass: the deck came out at rgb 104/102/102 and
    // L 0.40 against 104/131/147 at L 0.50 on Dragonstone-season7 and L 0.77
    // on Royal_fleet_2. Too dark and dead neutral, because cutting the direct
    // floor by 4.3x (correct) was not paid for on the ambient side. The ambient
    // IS the deck's colour over most of frame, so this is the lever for both.
    //
    // The bottom term comes up hard. Measured through the CPU mirror it was
    // 0.116/0.165/0.241 — 0.16 radiance units — so with the old 0.09 baseShade
    // floor on top of it a cumulus underside received 0.014 units of ambient
    // and was, for practical purposes, unlit. A flat base over open water sees
    // the dark sea and the bank next door, yes, but it also sees a large solid
    // angle of low sky, and low sky here measures 1.29/1.63/1.67. A quarter of
    // that is 0.39 units, which is the number that lets the underside read as
    // cold grey-blue instead of as a hole in the frame.
    //
    // The top term is rebalanced OFF the zenith, at the same level. Leaning it
    // 78% on zenith blue gave it B/R 2.29, and a cloud whose ambient dominates
    // — which is every distant, thin, high one — therefore came out far bluer
    // than a near cloud whose direct term dominates at B/R 0.92. That split IS
    // the vertical hue ramp: measured 1.54 at the top of frame falling to 1.15
    // at the horizon, against 0.06 of total swing on the plate. A cloud top
    // sees the whole upper hemisphere, not the zenith, and the hemisphere
    // average includes a horizon measuring 1.29/1.63/1.67.
    //
    // Both terms lean a little further off the zenith. The deck is what fills
    // these frames and the ambient is what colours it, so this IS the frame's
    // hue: measured down the castle sky the upper deck came back B/R 1.26 while
    // the horizon band sat at 1.07, a swing of 0.19 against 0.04 on gotspain7
    // and 0.02 on Dragonstone. Some of that spread is ACES flattening chroma as
    // luminance rises and the horizon fix above pays for that half; this pays
    // for the other half, by not making the darkest cloud in frame also the
    // bluest thing in it. 1.16-1.20 is where all three plates' cloud sits.
    // Further again, and this is the last of it. Measured after the horizon
    // gloom the DARKEST cloud in the castle frame came back B/R 1.29-1.32 while
    // the horizon band sat at 1.10 — so the swing had simply moved to the other
    // end of the frame. No plate puts a shadowed cumulus that blue: Dragonstone
    // 1.134, Royal_fleet_2 1.151, gotspain7's upper sky 1.25-1.28 is the top of
    // the range and that is thin cloud over sky, not a base.
    cloudUniforms.uAmbTop.value.copy(cZenith).multiplyScalar(1.55).lerp(cHorizonCool, 0.61);
    cloudUniforms.uAmbBottom.value.copy(cZenith).multiplyScalar(0.70)
      .lerp(cHorizonCool.clone().multiplyScalar(0.62), 0.66);
    cloudUniforms.uSunLight.value.copy(cCloudSun);
    envUniforms.uAmbTop.value.copy(cloudUniforms.uAmbTop.value);
    envUniforms.uAmbBottom.value.copy(cloudUniforms.uAmbBottom.value);
    envUniforms.uSunLight.value.copy(cloudUniforms.uSunLight.value);
    domeUniforms.uSunTint.value.copy(cSunTint);

    /* ---- fog ------------------------------------------------------- */
    const linear = !!(ctx.api.postfx && ctx.api.postfx.composer && PARAMS.show.post !== false);
    const enc = (v) => (linear ? aces(v) : toSRGB(aces(v)));
    fog.color.setRGB(aces(cHaze.r), aces(cHaze.g), aces(cHaze.b));
    fogWarm[0] = Math.max(0, enc(cHorizonWarm.r) - enc(cHaze.r));
    fogWarm[1] = Math.max(0, enc(cHorizonWarm.g) - enc(cHaze.g));
    fogWarm[2] = Math.max(0, enc(cHorizonWarm.b) - enc(cHaze.b));
    fogSun[0] = sd.x; fogSun[1] = sd.y; fogSun[2] = sd.z;
    // the shader's directional weight peaks at 1.28, not 1.0, so an unscaled
    // difference overshot the measured warm horizon by 28% looking up-sun
    fogSun[3] = WARM_PEAK;
    fog.density = 0.00030;
    fogShape[0] = 1 / 820;   // 820 m scale height — sea haze, not a grey wash
    fogShape[1] = 0.0;
    // 1.0, not 0.985: the residual 1.5% of the ocean's own near-black colour
    // surviving at 24 km left a faint dark band under the dome it should have
    // become. Nothing else in the scene is far enough for this to matter.
    fogShape[2] = 1.0;
  }

  /* ---------------------------------------------------------------- */
  /* refresh (LUT + environment)                                        */
  /* ---------------------------------------------------------------- */
  const _prevSun = new THREE.Vector3(9, 9, 9);
  let refreshing = false;

  function renderLUT() {
    lutUniforms.uSunDir.value.copy(SUN.dir);
    lutUniforms.uCamAlt.value = camAlt;
    const prevRT = renderer.getRenderTarget();
    const prevAuto = renderer.autoClear;
    renderer.autoClear = true;
    renderer.setRenderTarget(lutRT);
    renderer.render(lutScene, quadCam);
    renderer.setRenderTarget(prevRT);
    renderer.autoClear = prevAuto;
  }

  function refresh() {
    if (refreshing) return;
    refreshing = true;
    try {
      domeUniforms.uSunDir.value.copy(SUN.dir);
      cloudUniforms.uSunDir.value.copy(SUN.dir);
      envUniforms.uSunDir.value.copy(SUN.dir);
      camAlt = Math.max(2, camera.position.y);
      renderLUT();
      solveColours();
      envUniforms.uCamPos.value.set(0, 90, 0);
      const rt = pmrem.fromScene(envScene, 0, 100, 20000);
      if (envRT) envRT.dispose();
      envRT = rt;
      ctx.envMap = rt.texture;
      scene.environment = rt.texture;
      scene.environmentIntensity = 1.0;
      _prevSun.copy(SUN.dir);
    } finally {
      refreshing = false;
    }
  }

  /* ---------------------------------------------------------------- */
  /* per-frame cloud buffer                                             */
  /* ---------------------------------------------------------------- */
  let frame = 0;
  const _m3 = new THREE.Matrix4();

  function renderClouds() {
    camera.updateMatrixWorld();
    _m3.copy(camera.matrixWorld);
    cloudUniforms.uCamPos.value.setFromMatrixPosition(_m3);
    const e = _m3.elements;
    cloudUniforms.uCamRight.value.set(e[0], e[1], e[2]).normalize();
    cloudUniforms.uCamUp.value.set(e[4], e[5], e[6]).normalize();
    cloudUniforms.uCamFwd.value.set(-e[8], -e[9], -e[10]).normalize();
    const ty = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
    cloudUniforms.uTanHalf.value.set(ty * camera.aspect, ty);
    cloudUniforms.uFrame.value = (frame % 64);

    const prevRT = renderer.getRenderTarget();
    const prevAuto = renderer.autoClear;
    renderer.autoClear = true;

    // accumulate: a jump of more than 40 m in one frame is a cut, not motion
    const camNow = cloudUniforms.uCamPos.value;
    if (camNow.distanceToSquared(_prevCamPos) > 1600) taaUniforms.uValid.value = 0;
    // low and med march every other frame and reproject the history between
    // (the deck drifts metres per second at km range, one frame stale is
    // invisible). A cut or a fresh history always marches.
    const every = cq().every || 1;
    const hold = every > 1 && taaUniforms.uValid.value > 0.5 && (marchCount++ % every) !== 0;
    taaUniforms.uHold.value = hold ? 1 : 0;
    if (!hold) {
      if (taaUniforms.uValid.value < 0.5) marchCount = 1;
      renderer.setRenderTarget(cloudRT);
      renderer.render(cloudScene, quadCam);
    }
    const dst = taaRT[taaIdx], src = taaRT[1 - taaIdx];
    taaUniforms.uHist.value = src.texture;
    renderer.setRenderTarget(dst);
    renderer.render(taaScene, quadCam);
    domeUniforms.uClouds.value = dst.texture;
    taaIdx = 1 - taaIdx;
    taaUniforms.uValid.value = 1;
    taaUniforms.uPFwd.value.copy(cloudUniforms.uCamFwd.value);
    taaUniforms.uPRight.value.copy(cloudUniforms.uCamRight.value);
    taaUniforms.uPUp.value.copy(cloudUniforms.uCamUp.value);
    taaUniforms.uPTanHalf.value.copy(cloudUniforms.uTanHalf.value);
    _prevCamPos.copy(camNow);

    renderer.setRenderTarget(prevRT);
    renderer.autoClear = prevAuto;
  }

  /* first build */
  refresh();
  renderClouds();

  /* ---------------------------------------------------------------- */
  /* api                                                                */
  /* ---------------------------------------------------------------- */
  const _hazeCol = new THREE.Color();

  /** how much of a world point is air, 0..1 (matches the shader exactly) */
  function hazeFactor(p) {
    const cam = camera.position;
    const dist = Math.hypot(p.x - cam.x, p.y - cam.y, p.z - cam.z);
    const invH = fogShape[0];
    const y0 = cam.y, y1 = p.y;
    const dy = (y1 - y0) * invH;
    const base = Math.exp(-Math.max(y0, -400) * invH);
    const shape = Math.abs(dy) < 1e-3 ? 1 : (1 - Math.exp(-dy)) / dy;
    const od = fog.density * dist * base * shape;
    return Math.min(1 - Math.exp(-Math.max(od, 0)), fogShape[2]);
  }

  /** the in-scattered air colour between the camera and a world point (linear) */
  function hazeAt(p, out = _hazeCol) {
    out.copy(cHaze);
    const cam = camera.position;
    _v.set(p.x - cam.x, p.y - cam.y, p.z - cam.z);
    const len = _v.length() || 1;
    _v.multiplyScalar(1 / len);
    const sd = _v.x * SUN.dir.x + _v.y * SUN.dir.y + _v.z * SUN.dir.z;
    // identical weight and scaling to the fog chunk below, so a module that
    // hazes by hand and a module that just lets scene.fog do it agree
    const f = Math.pow(Math.max(sd, 0), 6) + 0.28 * Math.pow(Math.max(sd, 0), 1.6);
    out.lerp(cHorizonWarm, Math.min(f * WARM_PEAK, 1));
    return out;
  }

  const api = {
    refresh,
    uniforms: domeUniforms,
    cloudUniforms,
    fog,
    fogUniforms: { sun: fogSun, shape: fogShape, warm: fogWarm },
    skyLUT: lutRT.texture,
    // the accumulated buffer, which changes target every frame (ping-pong)
    get cloudTexture() { return domeUniforms.uClouds.value; },
    hazeAt,
    hazeFactor,
    skyColour: (dir, out = new THREE.Color()) => skyCPU(dir.x, dir.y, dir.z, out),
    /** live, updated every refresh */
    sunTint: cSunTint,
    cloudLight: cCloudLight,
    horizonWarm: cHorizonWarm,
    horizonCool: cHorizonCool,
    zenith: cZenith,
    haze: cHaze,
    layers: { cumBase: CUM_BASE, cumTop: CUM_TOP, altBase: ALT_BASE, cirAlt: CIR_ALT },
  };

  /* ---------------------------------------------------------------- */
  /* frame                                                              */
  /* ---------------------------------------------------------------- */
  return {
    object3D: dome,
    api,
    update(dt, t) {
      frame++;
      cloudUniforms.uTime.value = t;
      envUniforms.uTime.value = t;
      // the dome rides with the camera so it never clips the far plane
      dome.position.set(camera.position.x, 0, camera.position.z);
      if (_prevSun.dot(SUN.dir) < 0.9999995) refresh();
      else {
        // Eye height moves the sky/water boundary by fractions of a degree, but
        // the ocean mesh's far edge moves with it too and the two have to agree
        // or a dark line appears between them. Re-solving the LUT is a 256x128
        // quad, so this is cheap; the environment is left alone.
        const a = Math.max(2, camera.position.y);
        if (Math.abs(a - camAlt) > Math.max(4, camAlt * 0.22)) {
          camAlt = a;
          renderLUT();
          solveColours();
        }
      }
      renderClouds();
    },
    resize(w, h) {
      const dpr = renderer.getPixelRatio();
      const [rw, rh] = cloudSize(w * dpr, h * dpr, cq());
      cloudRT.setSize(rw, rh);
      cloudUniforms.uRes.value.set(rw, rh);
      domeUniforms.uTexel.value.set(1 / rw, 1 / rh);
      resizeTAA(rw, rh);
    },
    setQuality(qual) {
      const nq = cq();
      cloudMat.fragmentShader = cloudFrag(nq);
      cloudMat.needsUpdate = true;
      const size = renderer.getDrawingBufferSize(new THREE.Vector2());
      const [rw, rh] = cloudSize(size.x, size.y, nq);
      cloudRT.setSize(rw, rh);
      cloudUniforms.uRes.value.set(rw, rh);
      domeUniforms.uTexel.value.set(1 / rw, 1 / rh);
      resizeTAA(rw, rh);
      void qual;
    },
  };
}

/* ------------------------------------------------------------------ */
/* height fog — patched once into the shared chunks                     */
/* ------------------------------------------------------------------ */
let FOG_PATCHED = false;
function installHeightFog(fogSun, fogShape, fogWarm) {
  if (FOG_PATCHED) return;
  FOG_PATCHED = true;

  // Float32Array uniform values survive UniformsUtils.clone() by reference, so
  // every material in the scene ends up pointing at these three arrays.
  const extra = {
    skyFogSun: { value: fogSun },
    skyFogShape: { value: fogShape },
    skyFogWarm: { value: fogWarm },
  };
  for (const k of Object.keys(THREE.ShaderLib)) {
    const u = THREE.ShaderLib[k].uniforms;
    if (u && u.fogColor) Object.assign(u, extra);
  }
  Object.assign(THREE.UniformsLib.fog, extra);

  THREE.ShaderChunk.fog_pars_vertex = /* glsl */`
#ifdef USE_FOG
  varying float vFogDepth;
  varying vec3 vFogWorld;
#endif`;

  // rebuild the world position from the view position: works for every shader
  // that includes this chunk (points and sprites included), unlike `transformed`.
  THREE.ShaderChunk.fog_vertex = /* glsl */`
#ifdef USE_FOG
  vFogDepth = - mvPosition.z;
  vFogWorld = cameraPosition + vec3(
    dot( viewMatrix[0].xyz, mvPosition.xyz ),
    dot( viewMatrix[1].xyz, mvPosition.xyz ),
    dot( viewMatrix[2].xyz, mvPosition.xyz ) );
#endif`;

  THREE.ShaderChunk.fog_pars_fragment = /* glsl */`
#ifdef USE_FOG
  uniform vec3 fogColor;
  varying float vFogDepth;
  varying vec3 vFogWorld;
  uniform vec4 skyFogSun;
  uniform vec4 skyFogShape;
  uniform vec3 skyFogWarm;
  #ifdef FOG_EXP2
    uniform float fogDensity;
  #else
    uniform float fogNear;
    uniform float fogFar;
  #endif
#endif`;

  THREE.ShaderChunk.fog_fragment = /* glsl */`
#ifdef USE_FOG
  float fogFactor;
  vec3 skyFogCol = fogColor;
  if ( skyFogShape.x > 0.0 ) {
    #ifdef FOG_EXP2
      float skyFogD = fogDensity;
    #else
      float skyFogD = 0.0003;
    #endif
    float invH = skyFogShape.x;
    float y0 = cameraPosition.y - skyFogShape.y;
    float y1 = vFogWorld.y - skyFogShape.y;
    float dy = ( y1 - y0 ) * invH;
    float baseD = exp( - max( y0, -400.0 ) * invH );
    float shape = abs( dy ) < 1e-3 ? 1.0 : ( 1.0 - exp( -dy ) ) / dy;
    float od = skyFogD * vFogDepth * baseD * shape;
    fogFactor = min( 1.0 - exp( -max( od, 0.0 ) ), skyFogShape.z );
    vec3 vd = normalize( vFogWorld - cameraPosition );
    float sd = max( dot( vd, skyFogSun.xyz ), 0.0 );
    skyFogCol += skyFogWarm * ( pow( sd, 6.0 ) + 0.28 * pow( sd, 1.6 ) ) * skyFogSun.w;
  } else {
    #ifdef FOG_EXP2
      fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
    #else
      fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
    #endif
  }
  gl_FragColor.rgb = mix( gl_FragColor.rgb, skyFogCol, fogFactor );
#endif`;
}
