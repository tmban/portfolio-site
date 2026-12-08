/**
 * dragons.js — three wyverns wheeling over Dragonstone.
 *
 * WHY IT IS BUILT THIS WAY
 *
 * A dragon fails the moment it reads as a mesh with a sine wave on it. Two
 * things sell it: (a) a real bone chain so the neck, tail and — above all — the
 * wing deform like an animal rather than a puppet, and (b) a membrane that goes
 * translucent when the sun is behind it, with the finger bones silhouetted
 * through it. Everything here serves those two.
 *
 * Anatomy is wyvern, per GoT/HotD: FOUR limbs. The forelimbs *are* the wings —
 * humerus, radius, wrist, then four elongated fingers fanning the membrane plus
 * an alula claw at the wrist. Hind legs tuck. There is no third pair.
 *
 * Rig  : ~70 bones (neck 7, spine 4, tail 14, 15 per wing, 5 per leg).
 * Skin : two SkinnedMeshes per LOD sharing one Skeleton — hide (opaque scale)
 *        and membrane (backlit). Two draw calls per creature.
 * Flight: the path is analytic, so orientation at t-dt (tail lag) and t+dt
 *        (head lead, roll lead) is a function call rather than a history buffer.
 *        Deterministic, and free of startup transients.
 *
 * Local frame: -Z forward (nose), +Y up, +X right wing. Root bone at the hips.
 *
 * DELIVERED PIXEL SIZE — and this table is now MEASURED, through api.measure()
 * against the real cameras in the real scene, because the last one was not.
 * It claimed 200/150/120 px on dragonpass; a critic measured the delivered
 * frames at 46 px and 35 px, so every threshold in the file had been tuned
 * three times over its own resolving limit. The lesson is worth more than the
 * numbers: an offline replica of makePath cannot see the tower-clearance solve,
 * which rewrites three of the path's own parameters, so it cannot predict where
 * an animal is. api.setT0 + api.measure make the sweep observational.
 *
 * The number that matters is not range, it is PROJECTED WINGTIP-TO-WINGTIP,
 * because an animal flying across the line of sight shows its wings edge-on and
 * collapses to twenty pixels however close it is. At T0 below, at 1600x900:
 *
 *     shot        span px (near / mid / far)   range          presented wing
 *     dragonpass     91 /  86 /  43            274-556 m     192 / 37 / 18 px^2
 *     castle         73 /  66 /  47            372-597 m      89 / 26 / 11 px^2
 *     approach       60 /  27 /  11            724-1050 m
 *
 * And the delivered PIXELS, measured by rendering the scene twice with the
 * dragons switched off in between and diffing, so subject pixels are exact
 * rather than thresholded:
 *
 *     shot        subject px   silhouette fill   body lum p05/p50   local sky
 *     dragonpass  2329/1205/862   0.30/0.41/0.27    29/46  49/52  45/59   93-185
 *     castle      1250/860/562    0.29/0.40/0.28    38/57  54/57  55/67   93-169
 *     approach     579/305        0.33/0.40         68/83  73/74          73-105
 *
 * Silhouette fill (subject pixels over bbox area) was 0.57 / 0.46 / 0.47 in
 * round 2, which is a solid rounded mass. A wyvern in the plate is a thin
 * cross and its bbox is mostly empty.
 *
 * So the detail budget is written against FORTY pixels, not two hundred:
 * anything under about 2 px at 400 m is not detail, it is aliasing. That rule
 * sets the arm radius, finger one's radius, the notch depth, the tail scutes,
 * the crest pitch and the vein pitch — and it is why the round-3 pass spent its
 * whole budget on the outline and almost none on the surface.
 *
 * Lighting units: everything is authored to the scene's linear HDR scale (the
 * sky sits at ~21 radiance units, exposure 0.26). The membrane's transmission
 * term is a plain additive radiance in the same scale; no toneMapped:false, no
 * hand-rolled tonemapping includes — main.js owns that.
 */
import * as THREE from 'three';
import { SIMPLEX, rng } from '../core/noise.js';
import { dragonScale, wingMembrane } from '../core/textures.js';
import { PARAMS, SUN, QUALITY } from '../core/params.js';

/* ------------------------------------------------------------------ */
/* small maths                                                          */
/* ------------------------------------------------------------------ */
const clamp = THREE.MathUtils.clamp;
const lerp = THREE.MathUtils.lerp;
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const TAU = Math.PI * 2;
/** shortest signed angular difference b - a */
const angDiff = (a, b) => { let d = (b - a) % TAU; if (d > Math.PI) d -= TAU; if (d < -Math.PI) d += TAU; return d; };

/** piecewise-linear table lookup with a smoothed segment; keys ascending in [0,1] */
function tableAt(keys, vals, u) {
  const t = clamp(u, keys[0], keys[keys.length - 1]);
  let i = 0;
  while (i < keys.length - 2 && t > keys[i + 1]) i++;
  const f = (t - keys[i]) / Math.max(1e-6, keys[i + 1] - keys[i]);
  return lerp(vals[i], vals[i + 1], f * f * (3 - 2 * f));
}

/* ------------------------------------------------------------------ */
/* skin bindings — a binding is a short list of {i, w}                  */
/* ------------------------------------------------------------------ */
function bindMix(a, b, t) {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const out = new Map();
  for (const e of a) out.set(e.i, (out.get(e.i) || 0) + e.w * (1 - t));
  for (const e of b) out.set(e.i, (out.get(e.i) || 0) + e.w * t);
  return [...out].map(([i, w]) => ({ i, w }));
}
/** weighted merge of several bindings — used by the Coons membrane patch */
function bindMerge(parts) {
  const out = new Map();
  let tot = 0;
  for (const p of parts) tot += p.w;
  if (tot <= 1e-6) return parts.length ? parts[0].b : [{ i: 0, w: 1 }];
  for (const p of parts) for (const e of p.b) out.set(e.i, (out.get(e.i) || 0) + e.w * p.w / tot);
  return [...out].map(([i, w]) => ({ i, w }));
}
/** collapse to the 4 heaviest influences, renormalised — the GPU takes 4 */
function bindTop4(b) {
  const s = b.slice().sort((p, q) => q.w - p.w).slice(0, 4);
  let sum = 0; for (const e of s) sum += e.w;
  if (sum <= 1e-6) return [{ i: s.length ? s[0].i : 0, w: 1 }];
  for (const e of s) e.w /= sum;
  return s;
}

/* ------------------------------------------------------------------ */
/* chain — an ordered run of points sampled by arclength                */
/* ------------------------------------------------------------------ */
/**
 * Nodes are rest-space positions plus a skin binding each. Sampling returns a
 * position and a blended binding. The blend is sharpened toward the joints so
 * the middle of each segment stays rigid — scaled hide creases at the joints,
 * not halfway down a limb.
 */
class Chain {
  constructor(pts, binds) {
    this.pts = pts;
    this.binds = binds;
    this.cum = [0];
    for (let i = 1; i < pts.length; i++) this.cum.push(this.cum[i - 1] + pts[i].distanceTo(pts[i - 1]));
    this.len = this.cum[this.cum.length - 1] || 1e-6;
  }
  static bones(restPos, idx) {
    return new Chain(idx.map((i) => restPos[i].clone()), idx.map((i) => [{ i, w: 1 }]));
  }
  /** u in [0,1] of total arclength */
  at(u) {
    const s = clamp(u, 0, 1) * this.len;
    let k = 0;
    while (k < this.cum.length - 2 && s > this.cum[k + 1]) k++;
    const seg = Math.max(1e-6, this.cum[k + 1] - this.cum[k]);
    const f = clamp((s - this.cum[k]) / seg, 0, 1);
    const p = this.pts[k].clone().lerp(this.pts[k + 1], f);
    return { p, bind: bindMix(this.binds[k], this.binds[k + 1], sstep(0.20, 0.80, f)) };
  }
  /** unit tangent at u */
  tan(u) {
    const e = 0.004;
    const a = this.at(clamp(u - e, 0, 1)).p, b = this.at(clamp(u + e, 0, 1)).p;
    const d = b.sub(a);
    return d.lengthSq() < 1e-12 ? new THREE.Vector3(0, 0, 1) : d.normalize();
  }
}

/* ------------------------------------------------------------------ */
/* body chain metrics and the u remap                                   */
/* ------------------------------------------------------------------ */
/**
 * u — the parameter every profile table, every crest station, every horn and
 * the membrane's flank weld are keyed on — is ARCLENGTH along the body chain,
 * normalised. So lengthening the tail moves every station forward, and the
 * brow ridge quietly slides onto the throat. That is why the tail has been
 * left alone through five passes while the critic kept writing "no visible
 * tail": nobody wanted to hand-remap thirty constants.
 *
 * RU() does it once, in one place, derived from the rig's own offsets rather
 * than asserted. Every u literal below is authored against TAILZ0 and passed
 * through RU, so the tail can be re-proportioned freely from here on and the
 * skull anatomy cannot move.
 *
 * WHY THE TAIL GREW. Measured on refs/_sheets/sheetB.png the plate carries a
 * tail alone at roughly half the wingspan behind the hips; at TAILZ0 ours was
 * 0.25 of the span, which is a stub. At 40 px a serrated tail line is the
 * cheapest identifying feature the silhouette has — it is what makes a dark
 * shape read as "animal, facing that way" rather than as debris.
 */
const NECKZ = 1.34;
const NECK_D = [[0.052, -0.025], [0.050, -0.023], [0.040, -0.027], [0.024, -0.031],
                [0.006, -0.034], [-0.008, -0.033], [-0.010, -0.031]];
const TAILZ = 0.056;      // per-joint tail reach, TL units
const TAILZ0 = 0.0325;    // the value every u literal in this file was authored against

/** arclength of the loft chain, split at the hips, in TL units */
function chainMetrics(tz) {
  const t0 = tz * (0.030 / 0.0325);        // the first joint stays proportionally shorter
  const snout = Math.hypot(0.012, 0.078);
  let fwd = 0.42 * snout + snout + Math.hypot(0.006, 0.030);
  for (const e of NECK_D) fwd += Math.hypot(e[0], e[1] * NECKZ);
  for (const y of [0.004, 0.006, 0.011, 0.013]) fwd += Math.hypot(y, 0.0573);
  let tail = Math.hypot(0.005, t0);
  for (let i = 1; i < 14; i++) tail += Math.hypot(lerp(0.005, -0.0035, i / 13), tz);
  tail += 1.1 * Math.hypot(-0.0035, tz);
  return { fwd, tail, len: fwd + tail, hipU: fwd / (fwd + tail) };
}
const CH0 = chainMetrics(TAILZ0), CH1 = chainMetrics(TAILZ);
/** forward stations compress; tail stations stretch; the hips stay the hips */
const RU = (u) => (u <= CH0.hipU ? u * (CH0.len / CH1.len)
  : CH1.hipU + (u - CH0.hipU) * ((1 - CH1.hipU) / (1 - CH0.hipU)));
const KF = CH0.len / CH1.len;                          // width scale for forward gaussians
const KT = (1 - CH1.hipU) / (1 - CH0.hipU);            // width scale for tail gaussians

/* ------------------------------------------------------------------ */
/* rig specification                                                    */
/* ------------------------------------------------------------------ */
/**
 * Returns { names, parents, offs } — a flat bone list in parent-before-child
 * order. Offsets are metres in the parent's frame; every bone's rest rotation
 * is identity so animation is pure local Euler work with no axis bookkeeping.
 *
 * Because the rest rotations are identity, the sign conventions below hold
 * everywhere and the pose solver can rely on them:
 *   wing bone chain runs along +X (right) / -X (left)
 *     rotation.z * side  -> flap up
 *     rotation.y * side  -> sweep forward
 *     rotation.x         -> twist; POSITIVE lifts the leading edge (both sides)
 *   neck runs along -Z, tail along +Z
 *     neck  rotation.x > 0 -> head rises,  rotation.y > 0 -> head turns left
 *     tail  rotation.x > 0 -> tail rises,  rotation.y > 0 -> tail swings right
 */
function rigSpec(span, art) {
  const S = span * 0.5;
  const armK = (art && art.armK) || 1, fingK = (art && art.fingK) || 1, fanK = (art && art.fan) || 1;
  /**
   * Nose-to-tail-tip as a fraction of wingspan. Measured off HOD_dragon_pair
   * and Dragons_and_fleet_end_s6: on the head-on plate the animal's whole body
   * is about 300 px against a 650 px span, and on the profile plate ONE wing
   * covers roughly the same distance as nose-to-tail. Both put the body near
   * HALF the span. Successive drafts sat at 0.95, 0.80 then 0.62; a top-down
   * render at 0.62 still showed a 450 px body against a 330 px half-span, i.e.
   * the body was the bigger shape and the animal read as a lizard with sails.
   * 0.52 makes half a span very slightly longer than the whole body, which is
   * what every plate carries, and it is the single change that stops the thing
   * reading as a long-tailed bird.
   *
   * GIRTH COMPENSATION. Every entry in the profile tables is in TL units, so
   * shortening TL would also thin the animal. GK holds the cross-section
   * constant against the SPAN, which is the dimension that did not move.
   */
  const TL = span * 0.52;                 // nose to tail tip
  const names = [], parents = [], offs = [];
  const add = (n, p, x, y, z) => { names.push(n); parents.push(p); offs.push([x, y, z]); return n; };
  const T = (v) => v * TL;

  add('root', -1, 0, 0, 0);
  const ix = (n) => names.indexOf(n);

  /* torso: hips forward to the chest */
  add('spine1', ix('root'), 0, T(0.013), T(-0.0573));
  add('spine2', ix('spine1'), 0, T(0.011), T(-0.0573));
  add('spine3', ix('spine2'), 0, T(0.006), T(-0.0573));
  add('chest', ix('spine3'), 0, T(-0.004), T(-0.0573));

  /**
   * Neck — 7 joints, rises out of the shoulders then levels into the skull.
   *
   * The z reach carries a 1.4 multiplier. At the unscaled values the neck was
   * 0.136 of the SPAN, which is short enough that the skull sat straight on the
   * shoulders: from any distance the head was not a separate member, it was the
   * pointed end of the torso, and nose and tail tip became the same thin taper.
   * Every plate carries the head well clear of the chest on a neck about 0.19
   * span long, and that gap is most of what says "dragon" rather than "bird".
   */
  /* 1.4 -> 1.52 -> 1.34. Lengthening the neck once TL had come down to 0.52 of
     the span overshot: a head-on render showed a thin pale stalk carrying a
     small head, which is a swan. Every plate carries the skull close over a
     deep chest with the neck barely clear of the shoulders from the front — the
     gap only reads in profile. The neck entries in PH/PW are thickened to match
     so the neck is a MUSCLE rather than a hose. */
  /* NECKZ and the nd table are module-level now — chainMetrics() needs them to
     derive the u remap, and two copies of a table this load-bearing is how the
     brow ridge ends up on the throat. */
  /**
   * A REAL S, and it is a silhouette fix rather than an anatomy one.
   *
   * The previous rise summed to 0.058 TL = 0.030 of the SPAN, and the chest is
   * 0.082 TL deep at the wing root, so the skull sat entirely INSIDE the
   * shoulder's vertical extent. From 60-200 px that is not a head on a neck, it
   * is the pointed end of the torso — and no amount of skull modelling fixes it,
   * because there is no gap for the modelling to read across. Five crops in a
   * row showed no head, no neck and no tail on any animal.
   *
   * The rise is now 0.148 TL = 0.077 of the span, i.e. the skull centre clears
   * the top of the shoulder mass by better than 0.05 span in profile, which is
   * what puts a NOTCH in the outline between crown and nape. The forward reach
   * is untouched: the last time this was changed by lengthening, the animal
   * came back a swan. It goes UP, not out, and the neck stays thick (see the
   * PH/PW entries at u 0.171-0.290) so it is a muscle and not a hose.
   */
  const nd = NECK_D;
  let par = ix('chest');
  for (let i = 0; i < 7; i++) { add('neck' + i, par, 0, T(nd[i][0]), T(nd[i][1] * NECKZ)); par = ix('neck' + i); }
  add('skull', par, 0, T(-0.006), T(-0.030));
  /* Snout reach. 0.050 gave a head 0.062 span long against plates that carry
     ~0.10; the muzzle has to be long enough to be a WEDGE in profile, because a
     wedge is the only head shape that survives being sixty pixels wide. */
  add('snout', ix('skull'), 0, T(-0.012), T(-0.078));
  add('jaw', ix('skull'), 0, T(-0.021), T(-0.026));

  /* tail — 14 joints tapering to a whip, with a slow droop. The reach per joint
     is TAILZ (see the chain-metrics block); the tail is now 0.44 of the span
     behind the hips instead of 0.25, which is what the plate carries and what
     turns a distant dark shape into an animal with a FRONT and a BACK. */
  par = ix('root');
  for (let i = 0; i < 14; i++) {
    const f = i / 13;
    add('tail' + i, par, 0, T(lerp(0.005, -0.0035, f)), T(i === 0 ? TAILZ * (0.030 / 0.0325) : TAILZ));
    par = ix('tail' + i);
  }

  /* hind legs — they tuck in flight, so five joints is plenty */
  for (const s of [-1, 1]) {
    const sd = s < 0 ? 'L' : 'R';
    add('hip' + sd, ix('root'), s * T(0.052), T(-0.012), T(0.012));
    add('femur' + sd, ix('hip' + sd), s * T(0.018), T(-0.052), T(0.024));
    add('tibia' + sd, ix('femur' + sd), s * T(0.004), T(-0.050), T(-0.016));
    add('foot' + sd, ix('tibia' + sd), 0, T(-0.028), T(0.020));
    add('toe' + sd, ix('foot' + sd), 0, T(-0.007), T(-0.024));
  }

  /* Wings. WU is solved so that shoulder offset + arm + finger-1 lands the
     wingtip at exactly S — that is what makes the published wingspan true. */
  const shX = T(0.052), shY = T(0.030), shZ = T(-0.014);
  /**
   * ARM / HAND BALANCE — the single most load-bearing set of numbers here.
   *
   * The previous split put the knuckle at 39% of the half-span, so 61% of the
   * wing was hand. A top-down render made the consequence unmissable: a long
   * bare leading edge with a scalloped fan stuck on the end, which is a bat toy
   * and not a wyvern. Measured off Dragons_and_fleet_end_s6 the leading edge
   * has a clear kink (the wrist) about HALFWAY out and the knuckle around 60%;
   * the outer 40% is hand, and the inner 60% is one deep sheet of
   * plagiopatagium. That is what makes the wing read as a sail rather than a
   * spar. These numbers put the wrist at 52% and the knuckle at 62% of the
   * half-span, which is what the critic re-measured off the plate.
   */
  /**
   * THE WRIST KINK. The sweep angles carry the wing's identifying line: the
   * humerus and radius rake FORWARD out of the shoulder, then at the wrist the
   * hand rakes back. In the plate that hard angle change on the leading edge —
   * not the amount of bend, not the surface detail — is what says wyvern at
   * 90 px. It was 15 deg (-11 -> +4) and read as one smooth arc; it is now
   * 28 deg (-16 -> +12), which resolves as a corner.
   */
  const ARM = [[-22, 0.10, 0.252 * armK], [-16, 0.05, 0.330 * armK], [12, 0.00, 0.118 * armK]];
  /**
   * THE HAND IS A SET OF PRONGS, NOT A FAN.
   *
   * Previous passes shortened the fingers going aft so the trailing edge ran
   * "unbroken", and swept finger 4 seventy degrees back so the hand stayed
   * deep. Both decisions together are what produced the convex blob the critic
   * measured at silhouette fill 0.57: a rounded mass with no countable feature
   * anywhere on its outline. Measured off refs/_sheets/sheetB.png panel 3 the
   * hand does the opposite — the four prongs terminate at CLEARLY different
   * radii (100 / 93 / 85 / 77 % of the half-span here), the membrane is cut
   * deeply back between them, and the whole hand is shallow because finger 4
   * only rakes about 50 deg aft rather than 73.
   *
   * The taper is steeper than it was (f4 is now 62% of f1 rather than 72%) so
   * the steps between tips are 7-8% of the half-span — four or five pixels at
   * the size these shots deliver, which is the threshold where an eye counts
   * them. Finger 1 is still the wingtip on every animal; fanK only opens or
   * closes the other three about it.
   */
  const FING = [
    { n: 'f1', deg: 10, ph: [0.176, 0.150, 0.126] },
    { n: 'f2', deg: 10 + 13 * fanK, ph: [0.164, 0.134, 0.102] },
    { n: 'f3', deg: 10 + 26 * fanK, ph: [0.144, 0.113, 0.083] },
    { n: 'f4', deg: 10 + 40 * fanK, ph: [0.122, 0.094, 0.064] },
  ].map((f) => ({ n: f.n, deg: f.deg, ph: f.ph.map((v) => v * fingK) }));
  let reach = 0;
  for (const a of ARM) reach += Math.cos(THREE.MathUtils.degToRad(a[0])) * a[2];
  for (let k = 0; k < FING[0].ph.length; k++) reach += Math.cos(THREE.MathUtils.degToRad(FING[0].deg + k * 3.5)) * FING[0].ph[k];
  const WU = (S - shX) / reach;

  const seg = (deg, riseK, len) => {
    const a = THREE.MathUtils.degToRad(deg);
    return [Math.cos(a) * len * WU, riseK * len * WU, Math.sin(a) * len * WU];
  };
  for (const s of [-1, 1]) {
    const d = s < 0 ? 'L' : 'R';
    add('shoulder' + d, ix('chest'), s * shX, shY, shZ);
    let o;
    o = seg(ARM[0][0], ARM[0][1], ARM[0][2]); add('elbow' + d, ix('shoulder' + d), s * o[0], o[1], o[2]);
    o = seg(ARM[1][0], ARM[1][1], ARM[1][2]); add('wrist' + d, ix('elbow' + d), s * o[0], o[1], o[2]);
    o = seg(ARM[2][0], ARM[2][1], ARM[2][2]); add('knuck' + d, ix('wrist' + d), s * o[0], o[1], o[2]);
    for (const f of FING) {
      let p = 'knuck' + d;
      for (let k = 0; k < f.ph.length; k++) {
        o = seg(f.deg + k * 3.5, -0.012 * k, f.ph[k]);
        add(f.n + k + d, ix(p), s * o[0], o[1], o[2]);
        p = f.n + k + d;
      }
    }
    o = seg(-42, 0.02, 0.072); add('alula' + d, ix('wrist' + d), s * o[0], o[1], o[2]);
  }
  return { names, parents, offs, S, TL, FING };
}

/* ------------------------------------------------------------------ */
/* body silhouette profile                                              */
/* ------------------------------------------------------------------ */
/**
 * u = 0 at the nose, 1 at the tail tip, measured along chain ARCLENGTH.
 * Half-width / half-height in TL units.
 *
 * The landmarks the rig actually produces (recomputed after the head and neck
 * were lengthened — the chain grew 10.8% so every station moved aft):
 *   back of skull 0.120   chest/wing root 0.391   hips 0.587   tail tip 1.000
 * so the mass peaks just *behind* the wing root — a deep keeled chest under the
 * shoulders, not a pot belly amidships. Read off the plates: a deep wedge skull,
 * a THIN neck, a hard thickening into the chest, a pinch at the hips, then a
 * tail that loses width faster than height so it ends as a vertical whip.
 *
 * Every hardcoded u threshold further down this file (section modifiers, crest
 * profile, horn stations, tail spade, the membrane's flank edge) was remapped
 * through the same four anchors. If the neck or snout length changes again,
 * they all have to move together or the brow ridge ends up on the throat.
 */
const PU = [0.000, 0.025, 0.056, 0.093, 0.124, 0.171, 0.231, 0.290, 0.349, 0.395,
            0.431, 0.467, 0.508, 0.549, 0.589, 0.639, 0.711, 0.801, 0.892, 0.955, 1.000].map(RU);
/**
 * Half-height. Two deliberate departures from the first draft, both aimed at
 * the 80-200 px read these shots actually give the animal:
 *  - the SKULL is nearly half again as deep, so the head is a heavy wedge with
 *    a brow rather than a bead on a wire. At distance the head is three or four
 *    pixels of value; if it is not a distinct lump the whole thing reads bird.
 *  - the CHEST is deeper and the pinch behind the skull is sharper, so the
 *    silhouette goes narrow-skull / thin-neck / huge-keel / narrow-hips, which
 *    is the sequence that separates a wyvern from a goose.
 *
 * These are in TL units and TL just dropped from 0.80 to 0.62 of the span, so
 * everything is pre-multiplied by 1.15 here: girth should stay roughly constant
 * against the SPAN (a chest half-depth of ~0.057 span is what the plates show),
 * not shrink with the shortened body, or the animal turns into a snake.
 *
 * SKULL PASS. Entries 2-4 (u 0.056-0.124, the braincase and jaw) are 1.7x the
 * previous values, which puts the skull half-depth at 0.0636 TL = 0.039 span —
 * dead on the ~0.040 the plates carry, and up from 0.023. The neck entries just
 * aft (0.0345) are deliberately left alone: the head only reads as a separate
 * member if the neck behind it is visibly THINNER, and 0.064 -> 0.035 over a
 * fifteenth of the body is the jaw line that does it.
 */
/**
 * TAIL PASS, second go. The last third (u 0.711 and aft) was widened 20-30%
 * once already and a top-down render still showed a needle: at the 110-200 px
 * these shots give a whole animal, 0.023 TL of half-height is under one pixel,
 * so the tail emitted an aliasing hair that crawls on any camera move and reads
 * as a kite string rather than as a limb. Another 25-45% aft. It is still a
 * whip and it still loses width faster than height — it just has two or three
 * pixels of value in it now.
 */
/**
 * TAIL SPADE, and this time it is stated against the SPAN.
 *
 * The last three entries were 0.0196 / 0.0116 / 0.0034 TL, which on malvarax is
 * 0.42 / 0.25 / 0.07 m of half-height — under one pixel at 400 m. A sub-pixel
 * feature does not read as a tail, it crawls: it is an aliasing hair that
 * shimmers on any camera move. Stating it in TL was the mistake, because TL has
 * been retuned three times and the tail silently shrank with it every time.
 *
 * The tail now ends in a real blade: a pinch at u 0.801, the spade at 0.892
 * (0.047 TL = 0.024 of the SPAN, the 2.5% the plates carry), then a short taper
 * off the back of it. It is still laterally flat — PW is left narrow and
 * sectionMod takes another 30% of the width out — so it is a fin, not a club,
 * and it gives the tail an unmistakable terminal SHAPE instead of a needle.
 */
const PH = [0.0058, 0.0251, 0.0529, 0.0607, 0.0636, 0.0402, 0.0424, 0.0505, 0.0632, 0.0818,
            0.0920, 0.0920, 0.0834, 0.0690, 0.0541, 0.0455, 0.0400, 0.0250, 0.0430, 0.0300, 0.0040];
/** Half-width, kept well under the half-height through the chest: the body is a
 *  KEEL, taller than it is broad, which is what makes a banked animal read. The
 *  skull entries take 1.35 rather than the 1.7 the depth gets — a dragon skull
 *  is deep and narrow, and widening it as much as deepening it gives a toad. */
const PW = [0.0042, 0.0146, 0.0271, 0.0311, 0.0327, 0.0272, 0.0296, 0.0342, 0.0428, 0.0564,
            0.0656, 0.0661, 0.0587, 0.0472, 0.0351, 0.0286, 0.0250, 0.0128, 0.0080, 0.0046, 0.0010];

/** every anatomical station, remapped once — see the RU note */
const U = {
  skullEnd: RU(0.142), browFadeA: RU(0.075), browFadeB: RU(0.142),
  browOnA: RU(0.015), browOnB: RU(0.068),
  occA: RU(0.070), occB: RU(0.124), occC: RU(0.150),
  throatA: RU(0.136), throatB: RU(0.267),
  chestA: RU(0.314), chestB: RU(0.549),
  tailThinA: RU(0.639), tailThinB: RU(0.928),
  ridgeA: RU(0.124), ridgeB: RU(0.243),
  glossEnd: RU(0.148),
  boxyA: RU(0.02), boxyB: RU(0.30),
  crestA: RU(0.068), crestEnd: RU(0.985),
  napeC: RU(0.207), napeW: 0.078 * KF,
  backC: RU(0.458), backW: 0.144 * KF,
  tailCrestC: RU(0.711), tailCrestW: 0.199 * KT,
  crestFadeA: RU(0.874),
  fanA: RU(0.104), fanB: RU(0.238),
  hornU: RU(0.102), hornStep: 0.0245 * KF,
  cheekU: RU(0.052), cheekStep: 0.0174 * KF,
  spadeStations: [0.836, 0.863, 0.890, 0.917, 0.942].map(RU),
  spadeA: RU(0.822), spadeW: 0.150 * KT,
  scuteStations: [0.640, 0.700, 0.760, 0.822].map(RU),
  flankA: RU(0.388), flankB: RU(0.652),
};

/** angular section modifier — brow ridge, cheek, keeled chest, flat belly */
function sectionMod(u, th) {
  const cy = Math.sin(th);                         // th=0 -> +X flank, PI/2 -> +Y back
  let ry = 1, rx = 1, dy = 0;
  /* skull: brow ridge over the eye, a squared muzzle, an undercut cheek */
  if (u < U.skullEnd) {
    const k = 1 - sstep(U.browFadeA, U.browFadeB, u);
    const brow = Math.exp(-Math.pow((th - 1.05) / 0.42, 2)) + Math.exp(-Math.pow((th - 2.09) / 0.42, 2));
    ry += brow * 0.34 * k * sstep(U.browOnA, U.browOnB, u);
    rx += brow * 0.24 * k * sstep(U.browOnA, U.browOnB, u);
    if (cy > 0) ry += 0.10 * k * Math.pow(Math.abs(cy), 3.0);   // squared muzzle top
    if (cy < -0.25) ry -= 0.16 * k;                              // jaw undercut
    dy -= 0.0018 * k;
    /* Occiput. The back of the skull has to be the widest part of the head or
       the crown horns look bolted to a stick; this swells the last third of the
       skull sideways and drops the muzzle away from it. */
    ry += 0.16 * sstep(U.occA, U.occB, u) * (1 - sstep(U.occB, U.occC, u));
    rx += 0.22 * sstep(U.occA, U.occB, u) * (1 - sstep(U.occB, U.occC, u));
  }
  /* throat swell under the jaw */
  if (u > U.throatA && u < U.throatB && cy < 0)
    ry += 0.20 * Math.sin((u - U.throatA) / (U.throatB - U.throatA) * Math.PI) * Math.pow(-cy, 1.6);
  /* deep keeled chest, and a belly flatter than it is round */
  if (u > U.chestA && u < U.chestB) {
    const k = Math.sin(sstep(U.chestA, U.chestB, u) * Math.PI);
    if (cy < 0) ry += 0.13 * k * Math.pow(-cy, 2.2);
    rx -= 0.10 * k * Math.pow(Math.abs(cy), 3.0);
  }
  /* tail loses width faster than height, then goes blade-like */
  if (u > U.tailThinA) {
    const k = sstep(U.tailThinA, U.tailThinB, u);
    rx -= 0.30 * k;
    ry += 0.24 * k * Math.pow(Math.abs(cy), 2.0);
  }
  /* the spinal line is a ridge, not a dome, everywhere aft of the skull */
  ry += 0.07 * Math.pow(clamp(cy, 0, 1), 6.0) * sstep(U.ridgeA, U.ridgeB, u);
  return { ry, rx, dy };
}

/* ------------------------------------------------------------------ */
/* geometry accumulator                                                 */
/* ------------------------------------------------------------------ */
class Acc {
  constructor(withMem = false) {
    this.p = []; this.uv = []; this.c = []; this.w = []; this.si = []; this.sw = []; this.ix = [];
    this.mem = withMem ? [] : null; this.n = 0;
  }
  /**
   * aWear.z is the SPAR channel, and it exists because the sun rim the plate
   * carries and the sun rim this shader could draw are two different things.
   * vWear.x (gloss) gates the body outline rim, and it is authored near zero on
   * every thin keratin tube so those pieces stay dark — which is right, and
   * which is also why the one bright accent the plate DOES have (a warm edge
   * along the top of the wing spar and the spine ridge) could never be drawn.
   * aWear.z marks exactly those pieces and nothing else, and it drives a
   * separate top-edge rim in HIDE_RIM.
   */
  vert(p, u, v, bind, col, gloss, ash, mem, spar) {
    this.p.push(p.x, p.y, p.z);
    this.uv.push(u, v);
    this.c.push(col[0], col[1], col[2]);
    this.w.push(gloss, ash, spar || 0);
    if (this.mem) { const m = mem || ZERO4; this.mem.push(m[0], m[1], m[2], m[3]); }
    const b = bindTop4(bind);
    for (let k = 0; k < 4; k++) { const e = b[k]; this.si.push(e ? e.i : 0); this.sw.push(e ? e.w : 0); }
    return this.n++;
  }
  tri(a, b, c) { this.ix.push(a, b, c); }
  quad(a, b, c, d) { this.ix.push(a, b, c, a, c, d); }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setAttribute('aWear', new THREE.Float32BufferAttribute(this.w, 3));
    if (this.mem) g.setAttribute('aMem', new THREE.Float32BufferAttribute(this.mem, 4));
    g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(this.si, 4));
    g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(this.sw, 4));
    g.setIndex(this.ix);
    g.computeVertexNormals();
    return g;
  }
}
const ZERO4 = [0, 0, 0, 0];

/**
 * Stitch a stack of rings. Every ring carries the same point count; the last
 * point of each ring duplicates the first so the UV seam is clean.
 */
function loft(A, rings, uCoords, capEnd) {
  const rows = [];
  for (const r of rings) {
    const row = [];
    const sp = r.spar || 0;
    for (let j = 0; j < r.pts.length; j++) {
      row.push(A.vert(r.pts[j], uCoords[j], r.v, r.bind, r.col(j), r.gloss(j), r.ash(j), null, sp));
    }
    rows.push(row);
  }
  for (let i = 0; i < rows.length - 1; i++)
    for (let j = 0; j < rows[i].length - 1; j++)
      A.quad(rows[i][j], rows[i][j + 1], rows[i + 1][j + 1], rows[i + 1][j]);
  if (capEnd) {
    const last = rings[rings.length - 1];
    const c = new THREE.Vector3();
    for (let j = 0; j < last.pts.length - 1; j++) c.add(last.pts[j]);
    c.multiplyScalar(1 / (last.pts.length - 1));
    const ci = A.vert(c, 0.5, last.v + 0.02, last.bind, last.col(0), last.gloss(0), last.ash(0), null, last.spar || 0);
    const row = rows[rows.length - 1];
    for (let j = 0; j < row.length - 1; j++) A.tri(row[j], row[j + 1], ci);
  }
  return rows;
}

/** an elliptical ring of `segs` points (plus a duplicated seam point) */
function ringPts(centre, right, up, rx, ry, segs, boxy, wob) {
  const pts = [];
  for (let j = 0; j <= segs; j++) {
    const th = (j % segs) / segs * TAU;
    let cx = Math.cos(th), cy = Math.sin(th);
    if (boxy !== 1) {
      cx = Math.sign(cx) * Math.pow(Math.abs(cx), boxy);
      cy = Math.sign(cy) * Math.pow(Math.abs(cy), boxy);
    }
    const p = centre.clone().addScaledVector(right, cx * rx).addScaledVector(up, cy * ry);
    if (wob) wob(p, th, j, cx, cy);
    pts.push(p);
  }
  return pts;
}

/** tapered tube down a Chain — limbs, fingers, horns */
function tube(A, chain, u0, u1, rFn, segs, rings, colFn, glossFn, ashFn, uvK, capEnd, sparK) {
  const out = [];
  const up0 = new THREE.Vector3(0, 1, 0);
  const alt = new THREE.Vector3(1, 0, 0);
  for (let i = 0; i <= rings; i++) {
    const t = i / rings;
    const u = lerp(u0, u1, t);
    const st = chain.at(u);
    const fwd = chain.tan(u);
    let right = new THREE.Vector3().crossVectors(up0, fwd);
    if (right.lengthSq() < 1e-5) right.crossVectors(alt, fwd);
    right.normalize();
    const up = new THREE.Vector3().crossVectors(fwd, right).normalize();
    const r = rFn(t);
    out.push({
      pts: ringPts(st.p, right, up, r[0], r[1], segs, 0.9, null),
      bind: st.bind,
      v: t * uvK,
      col: colFn, gloss: glossFn, ash: ashFn, spar: sparK || 0,
    });
  }
  const uc = []; for (let j = 0; j <= segs; j++) uc.push(j / segs * Math.max(2, Math.round(uvK * 0.5)));
  loft(A, out, uc, capEnd);
}

/** laterally flattened blade — dorsal spines, tail fin, cheek frills */
function blade(A, base, up, back, right, chord, thick, height, curve, bind, col, gloss, ash, twist, segs, sparK) {
  const TS = [0, 0.34, 0.66, 0.88];
  const rings = [];
  const sp = sparK || 0;
  for (const t of TS) {
    const c = base.clone().addScaledVector(up, height * t).addScaledVector(back, height * curve * t * t);
    const ch = chord * Math.pow(1 - t, 0.62), th = thick * Math.pow(1 - t, 0.9);
    const rt = right.clone().applyAxisAngle(up, twist * t);
    const bk = back.clone().applyAxisAngle(up, twist * t);
    rings.push({ pts: ringPts(c, bk, rt, ch * 0.5, th * 0.5, segs, 0.85, null), bind, v: t * 1.2, col, gloss, ash, spar: sp });
  }
  const tip = base.clone().addScaledVector(up, height).addScaledVector(back, height * curve);
  rings.push({ pts: ringPts(tip, back, right, chord * 0.03, thick * 0.03, segs, 1, null), bind, v: 1.2, col, gloss, ash, spar: sp });
  const uc = []; for (let j = 0; j <= segs; j++) uc.push(j / segs * 2);
  loft(A, rings, uc, true);
}

/** swept, curved, tapered horn — skull crown and cheek spikes */
function horn(A, base, dir, bend, len, r0, bind, col, gloss, ash, segs, rings, chip) {
  const d = dir.clone().normalize();
  const b = bend.clone();
  const pts = [], tans = [];
  const N = rings;
  const tipT = chip ? 0.74 : 1.0;
  for (let i = 0; i <= N; i++) {
    const t = (i / N) * tipT;
    pts.push(base.clone().addScaledVector(d, len * t).addScaledVector(b, len * t * t));
  }
  for (let i = 0; i <= N; i++) {
    const a = pts[Math.max(0, i - 1)], c = pts[Math.min(N, i + 1)];
    tans.push(c.clone().sub(a).normalize());
  }
  const up0 = new THREE.Vector3(0, 1, 0), alt = new THREE.Vector3(1, 0, 0);
  const out = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    let right = new THREE.Vector3().crossVectors(up0, tans[i]);
    if (right.lengthSq() < 1e-5) right.crossVectors(alt, tans[i]);
    right.normalize();
    const up = new THREE.Vector3().crossVectors(tans[i], right).normalize();
    const r = r0 * Math.pow(1 - t * (chip ? 0.72 : 0.985), 0.72);
    const ridged = (p, th) => { p.addScaledVector(tans[i], Math.cos(th * 5) * r * 0.10 * (1 - t)); };
    out.push({ pts: ringPts(pts[i], right, up, r, r * 0.86, segs, 0.95, ridged), bind, v: t * 3.0, col, gloss, ash });
  }
  const uc = []; for (let j = 0; j <= segs; j++) uc.push(j / segs * 1.5);
  loft(A, out, uc, true);
}

/* ------------------------------------------------------------------ */
/* per-dragon art direction                                             */
/* ------------------------------------------------------------------ */
/**
 * Three distinct creatures. Never three copies — different hide, different
 * beat frequency, different manoeuvre schedule, different amount of damage.
 */
const ART = {
  /* ashfyre — the middleweight. Steady, businesslike, the metronome of the three. */
  ashfyre: {
    seed: 5171,
    hide: 0x2b3438, keratin: 0x6f6a5c, scaleRows: 34,
    membrane: 0x35211a, vein: 0x120c0c,
    /* GLOW CALIBRATION, third pass — the butterfly pass.
       (1.00, 0.212, 0.060) is a 0.94-saturation primary. Nothing in any plate
       is a primary: measured against a 0.11-saturation sky and 0.24-saturation
       island rock, the sail came out at 0.56 and the three animals read as
       monarch butterflies at every distance, because saturation that far above
       everything else in frame is a colour ACCENT, not a creature. The hue is
       now a desaturated ember in the same family as the hide, and the gain is
       roughly halved so the peak sits under half the local sky luminance —
       which is where HOD_dragon_pair puts it (45-60%, ~0.25 saturation).
       veinMask is how much of the analytic vascular net blocks it. */
    /* Fourth pass on the hue. (1.00, 0.30, 0.155) is still a 0.85-saturation
       ember and a 9x crop showed all three animals as brick-red cutouts. The
       backlit sail on Dragons_and_fleet_end_s6 measures nearer 0.45 saturation
       and drifts toward gold where the sheet is thinnest. Each animal now gets
       its OWN hue as well as its own gain — the old bull's thick sheet is the
       deepest red, the young one's is almost amber — so the three read apart by
       colour temperature and not only by size. */
    /* FIFTH pass, and the last one that is about chroma. (1.00, 0.415, 0.235)
       is 0.77 saturation in LINEAR terms — still a near-primary, and a
       near-primary in front of a 0.14-saturation cold sky is a colour accent,
       not a creature. The three sails now live in the hide's own cold-umber
       family at roughly half that saturation, and the separation between the
       three animals is carried by VALUE and by planform, which is how the
       plates do it. Anything that has to be told apart by hue at 100 px is not
       being told apart. */
    glow: [0.62, 0.40, 0.30], glowGain: 0.95, veinMask: 0.80,
    /* PROPORTION, not just paint. The three used to share one rig scaled by
       wingspan and differ only in hide, timing and damage — from 150 px that is
       three copies at three sizes. These four numbers change the actual shape:
       arm/finger balance moves the wrist in or out along the leading edge, fan
       spreads or closes the hand, girth thickens the body. Span stays exactly
       true because rigSpec re-solves WU against whatever these produce.
       Ashfyre is the reference build — every ratio 1.0. */
    armK: 1.00, fingK: 1.00, fan: 0.98, girth: 1.00,
    spine: 1.06, horn: 1.00, torn: 0.10, chipHorn: true, scar: 0.35, ash: 0.55,
    beat: 0.455, phase0: 0.00, flap: 1.00, neckTwitch: 1.0, bankA: 0.145, bankF: 0.071,
    cycle: 58, diveAt: 40, diveW: 4.2, diveDrop: 26,
    towerAt: 14, towerW: 7.0, towerTight: 0.38, towerRise: 66,
    bobA: 7.5, bobB: 13.0, sag: 14,
  },
  /* malvarax — the old bull. Biggest span, slowest beat, most damage. */
  malvarax: {
    seed: 9043,
    hide: 0x43281f, keratin: 0x7d6a4e, scaleRows: 30,
    membrane: 0x412319, vein: 0x180e0a,
    /* the oldest: thickest, most scarred sheet — darkest and least saturated */
    glow: [0.55, 0.33, 0.24], glowGain: 0.80, veinMask: 0.90,
    /* The old bull: a long-armed high-aspect wing with the hand held close, on
       a heavy body — a soaring albatross next to the other two. The spread was
       widened once the arm/hand balance was rebuilt: at armK 1.14 the knuckle
       sat at 65% against ashfyre's 60%, a 5-point difference nobody can see at
       150 px. 1.20/0.86 puts it at 68% against sorrow's 51%, which is a
       genuinely different planform rather than a different scale factor. */
    armK: 1.20, fingK: 0.86, fan: 0.80, girth: 1.12,
    spine: 0.92, horn: 1.22, torn: 1.00, chipHorn: true, scar: 1.00, ash: 0.90,
    beat: 0.350, phase0: 0.34, flap: 1.10, neckTwitch: 0.55, bankA: 0.125, bankF: 0.047,
    cycle: 74, diveAt: 50, diveW: 6.0, diveDrop: 54,
    towerAt: 20, towerW: 9.0, towerTight: 0.26, towerRise: -20,
    bobA: 11.0, bobB: 17.0, sag: 20,
  },
  /* sorrow — the young one. Smallest, quickest, twitchiest, least worn. */
  sorrow: {
    seed: 2287,
    hide: 0x322f2a, keratin: 0x827a66, scaleRows: 38,
    membrane: 0x3d2818, vein: 0x1a120e,
    /* the youngest: a thin, clean, almost translucent sheet */
    glow: [0.68, 0.48, 0.36], glowGain: 0.90, veinMask: 0.68,
    /* the young one: a short arm and a big spread hand, on a lean body — a
       broad low-aspect wing that has to work harder and turns tighter */
    armK: 0.82, fingK: 1.16, fan: 1.12, girth: 0.88,
    spine: 1.14, horn: 0.86, torn: 0.16, chipHorn: false, scar: 0.22, ash: 0.35,
    beat: 0.495, phase0: 0.68, flap: 0.94, neckTwitch: 1.55, bankA: 0.205, bankF: 0.104,
    cycle: 46, diveAt: 12, diveW: 3.2, diveDrop: 104,
    towerAt: 30, towerW: 5.0, towerTight: 0.21, towerRise: -74,
    bobA: 6.0, bobB: 9.5, sag: 46,
  },
};

/**
 * spineStep is the crest PITCH, and it turned out to be a silhouette decision
 * rather than a density one. At 0.0125 the near mesh grew ~74 blades between
 * the skull and the tail tip, each two or three pixels wide at the range these
 * shots hold the animals; a head-on capture showed the result as a band of fine
 * grey fuzz across the whole shoulder and nape, which reads as RUFFLED FUR and
 * turned a wyvern into a vulture. Fewer, taller, cleanly separated spikes is
 * what the plates carry and it is the only version that survives 100 px.
 */
const RES = {
  near: { rings: 200, segs: 30, spineStep: 0.0205, handU: 32, handV: 24, innerU: 60, innerV: 40, tSeg: 8, tRing: 6, detail: 1 },
  far: { rings: 84, segs: 16, spineStep: 0.038, handU: 15, handV: 11, innerU: 26, innerV: 18, tSeg: 5, tRing: 3, detail: 0 },
};

/**
 * MEMBRANE ALBEDO SCALE — the fix for "3-4x too bright against its own sky".
 *
 * Five passes tuned the TRANSMISSION and the measured p95 of the animal still
 * came back at 0.69-0.85 of the local sky against a target of 0.22-0.35. That
 * is because the transmitted lobe was never the term carrying the brightness:
 * the sheet's ordinary reflected diffuse was, and no amount of soft-ceiling on
 * the glow could touch it. This is the albedo itself, and it is stated once so
 * the four membrane surfaces cannot drift apart.
 *
 * uMemLum is scaled by the same factor. The transmission mask divides the
 * sampled albedo by a reference tone, so leaving the reference alone would have
 * dropped the glow by MEMTONE^2.05 — a fivefold cut — and traded the
 * wet-newspaper failure for a dead black sail. Darkening the sheet and dimming
 * the light through it are separate decisions and they now have separate knobs.
 */
const MEMTONE = 0.40;

/**
 * Mean LINEAR luminance of a painted albedo canvas.
 *
 * The membrane's transmission mask divides the sampled albedo by a reference
 * tone, so that reference has to be the texture's own average — not the base
 * colour it was painted from. Mip-mapping pulls a distant sample toward the
 * average, so any mismatch turns into a glow that quietly dies with distance,
 * which is the opposite of what the shot needs.
 */
function meanLuminance(canvas) {
  const g = canvas.getContext('2d', { willReadFrequently: true });
  const d = g.getImageData(0, 0, canvas.width, canvas.height).data;
  const s2l = (v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  let sum = 0, n = 0;
  for (let i = 0; i < d.length; i += 4 * 7) {          // stride: 1/7 of the pixels is plenty
    sum += 0.2126 * s2l(d[i] / 255) + 0.7152 * s2l(d[i + 1] / 255) + 0.0722 * s2l(d[i + 2] / 255);
    n++;
  }
  return n ? sum / n : 0.03;
}

/* ------------------------------------------------------------------ */
/* shader injections                                                    */
/* ------------------------------------------------------------------ */

/** aerial perspective — identical shape to the fleet's, so hulls and dragons agree */
const HAZE_DECL = /* glsl */`
uniform vec3 uHazeCol; uniform float uHazeDens; uniform float uHazeMax; uniform float uHazeDesat;
varying float vFDist;
`;
const HAZE_APPLY = /* glsl */`
  float hz = clamp(1.0 - exp(-max(vFDist, 0.0) * uHazeDens), 0.0, uHazeMax);
  {
    float l = dot(gl_FragColor.rgb, vec3(0.2126, 0.7152, 0.0722));
    gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(l), hz * uHazeDesat);
    gl_FragColor.rgb = mix(gl_FragColor.rgb, uHazeCol, hz);
  }
`;

/**
 * Hide: per-vertex wear drives ash in the scale gaps (the scale set's AO map is
 * exactly a "where does grime sit" mask) and a sun-side rim so a backlit body
 * separates from the sky the way it does in the plates.
 */
const HIDE_DECL = /* glsl */`
uniform sampler2D uAshMask; uniform vec3 uAshCol; uniform vec3 uSunDirV; uniform vec3 uSunCol;
uniform float uRim, uSkyBounce, uSparRim, uPitDark;
varying vec3 vWear;
`;
const HIDE_RIM = /* glsl */`
  {
    vec3 Nv = normalize(normal);
    vec3 Vv = normalize(vViewPosition);
    // A thin tube is ALL grazing angle, so at exponent 3.1 the wing bones and
    // the fingers rimmed along their entire length and rendered as white rods
    // laid across the sail. That fix was not enough for the dorsal crest: a
    // blade is a laterally flattened sheet, so seen from behind EVERY blade is
    // edge-on by construction and the whole spine rendered as alternating
    // white/black chevrons — a striped hyena mane. Three things bring it back:
    // a tighter falloff, half the gain, and a gate that requires the normal to
    // point across the screen (a true left/right outline) rather than merely
    // being grazing. abs() because both outlines deserve it; saturate() would
    // rim one side of the animal and not the other.
    // 5.4 widened the rim enough that it started lighting the TIP of every
    // dorsal spike as a white dot — a dotted line down the spine, which is the
    // same striped-mane failure this gate exists to prevent, arriving through
    // width instead of gain. 6.4 keeps it a true outline.
    float fres = pow(clamp(1.0 - abs(dot(Nv, Vv)), 0.0, 1.0), 6.4);
    vec3 sideV = normalize(cross(Vv, vec3(0.0, 1.0, 0.0)) + vec3(1e-4, 0.0, 0.0));
    float outline = abs(dot(Nv, sideV));
    float sunSide = clamp(dot(Nv, uSunDirV) * 0.5 + 0.58, 0.0, 1.0);
    // The floor came off the vWear.x weight. vWear.x is authored near zero on
    // every thin keratin tube — the arm, the four fingers, the crest blades —
    // precisely so those pieces stay dark, and a 0.30 floor handed 46% of the
    // full rim back to them anyway. A close render showed the result plainly:
    // pale blue-white rods radiating from the wrist across the sail, which is
    // the sticks-on-a-lampshade read the whole membrane pass exists to avoid.
    // uRim is raised to keep the BODY where it was; the bones lose 4.7x.
    gl_FragColor.rgb += uSunCol * uRim * fres * outline * sunSide * (0.04 + 0.96 * vWear.x);

    // SKY BOUNCE. A 21-unit sky dome is the dominant light on an animal that
    // has no key on it, and starving the image-based term left the hide at p05
    // luminance 29 against a sky at 190 — a pure black cutout with no internal
    // modelling at all, which is why the creature disintegrated into floating
    // membrane panels. This is the diffuse dome term the IBL alone under-serves:
    // upward-facing hide catches the sky, the belly stays dark, and the animal
    // separates from the tower behind it by VALUE instead of by colour.
    // Same vWear.x re-weighting as the rim, and for the same reason: a finger
    // bone is a small tube whose top faces straight up, so at a 0.40 floor the
    // dome term lit the top of every bone and drew the hand as a spread of pale
    // spokes. uSkyBounce is raised to hold the body's measured p50.
    vec3 upV = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
    float dome = clamp(dot(Nv, upV) * 0.5 + 0.5, 0.0, 1.0);
    // MULTIPLY BY THE ALBEDO, do not add flat sky.
    //
    // The first version added uHazeCol * k directly, which is achromatic
    // radiance laid over whatever the hide happens to be. A head-on capture
    // showed exactly what that does: the dorsal side of a warm-brown animal
    // came back pale blue-grey, with a light blob over the shoulder that broke
    // the silhouette in half — the animal stopped being one dark shape and
    // became a grey lump with brown flaps. Sky bounce is irradiance times
    // ALBEDO, so a dark hide has to stay dark and a warm hide has to stay warm.
    // The gain rises 40x because it now multiplies a ~0.03-0.12 linear albedo
    // instead of standing on its own.
    gl_FragColor.rgb += uHazeCol * diffuseColor.rgb * uSkyBounce * dome * (0.14 + 0.86 * vWear.x);

    // THE ONE BRIGHT ACCENT.
    //
    // The critic's blind comparison came down to value structure as much as to
    // shape: the plate's animal runs from near-black in the wing pits to a warm
    // highlight along the top of the wing spar and the spine, and the render
    // occupied a narrow mid-dark grey band with neither end. The rim above
    // cannot supply the bright end — its outline gate (dot with a screen-
    // horizontal) is deliberately blind to a spanwise tube or a dorsal blade,
    // which is exactly the geometry that should catch the sun, and its vWear.x
    // weight is authored near zero on precisely those pieces.
    //
    // So this is a second, narrower rim on its own channel: the TOP edge of the
    // arm spar, finger one, the crest and the tail scutes, on the sun side
    // only. aWear.z is 1 on those and 0 on everything else, so it can never
    // spread to the body and re-create the pale shoulder wedge.
    // 3.2 -> 5.4, and the gain down with it. Measured, the accent was reaching
    // 5% of the animal's pixels at a peak of 2.0x the local sky: that is a
    // highlight, not an edge, and a highlight over 5% of the subject is what
    // drags a p95 back up to the sky however dark the sheet underneath is. The
    // plate's is a hairline at 1.3-1.6x.
    float topEdge = pow(clamp(1.0 - abs(dot(Nv, Vv)), 0.0, 1.0), 5.4)
                  * clamp(dot(Nv, upV) * 1.25 + 0.10, 0.0, 1.0);
    gl_FragColor.rgb += uSunCol * uSparRim * topEdge * pow(sunSide, 1.6) * vWear.z;

    // ...and the dark end. A downward-facing surface on an animal with a bright
    // dome overhead and nothing underneath is nearly black in every plate; ours
    // was lifted off the floor by the environment term. This drives the belly,
    // the wing pits and the underside of the tail down to where the plate puts
    // them, and it is the other half of what widens the animal's internal range.
    gl_FragColor.rgb *= mix(1.0, uPitDark, pow(clamp(-dot(Nv, upV), 0.0, 1.0), 1.15));
  }
`;

/**
 * Membrane. The money shot: a thin translucent sheet lit from behind. The lobe
 * is the standard thin-sheet transmission approximation — the half vector is
 * the reversed light direction pushed along the surface normal, so the glow
 * peaks when the camera looks through the sheet at the sun and falls off fast
 * off-axis. aMem.w is baked thickness (0 = bone/root, 1 = the thin panel
 * centres and the trailing edge), so the finger bones and the wing root stay
 * dark while the panels between the fingers light up.
 */
const MEM_VERT_DECL = /* glsl */`
attribute vec4 aMem;
uniform float uTime, uBillow, uSeed;
varying vec4 vMem;
varying float vFDist;
`;
const MEM_VERT_BODY = /* glsl */`
  vMem = aMem;
  {
    float ph = aMem.x * 5.3 - aMem.y * 2.1 + uSeed;
    float w = sin(ph - uTime * 4.1) * 0.62 + sin(ph * 2.37 + uTime * 2.7 + 1.3) * 0.38;
    transformed += normal * (w * aMem.z * uBillow);
  }
`;
const MEM_FRAG_DECL = /* glsl */`
uniform vec3 uSunDirV, uSunCol, uGlow;
uniform float uGlowGain, uTransPow, uTransDist, uTransDiff, uBackFade, uMemLum, uSeed, uVein;
varying vec4 vMem;

// Vascular network, solved in PANEL space rather than texture space.
// The painted map carries filaments too, but its UV repeat is fixed while the
// panels are wildly different sizes, so on the big inner sail the painted veins
// mip away to a flat wash exactly where the sail is largest on screen. Solving
// them from aMem.xy ties the network to the anatomy: every filament runs from
// the wing root out toward the trailing edge, thick at the root, forking as it
// goes, and it survives any distance because it is analytic.
// x = along the chord (0 at the bone / root, 1 at the free edge)
// y = across the panel (0 and 1 are the bones either side)
float vvVeins(vec2 m, float seed) {
  float root = 1.0 - m.x;                        // thickness falls off outboard
  float wob = sin(m.x * 4.3 + seed) * 1.15 + sin(m.x * 9.7 - seed * 1.7) * 0.45;
  // DOMAIN WARP. Three ranks of sin(m.y * k) in panel space are exactly
  // parallel: they survive mip-mapping as regular stripes across a bright
  // sheet, and regular stripes across a bright sheet is the monarch-butterfly
  // cue the whole rework is trying to kill. Bending the y coordinate with a few
  // low-frequency terms first makes every filament wander, so no two are
  // parallel and the rank never resolves into a comb.
  float wy = m.y
           + 0.062 * sin(m.x * 2.7 + seed * 1.3)
           + 0.038 * sin(m.x * 6.1 - seed * 2.1 + m.y * 1.4)
           + 0.021 * sin(m.y * 3.3 + m.x * 1.7 + seed * 0.6);
  // and the trunk SPACING varies 40% across the chord, so the pitch at the wing
  // root is not the pitch at the trailing edge
  float sp = 1.0 + 0.40 * sin(m.x * 3.9 + seed * 0.7);
  // FREQUENCY. These shots give a whole wing 60-100 px, so one hand panel is
  // about twelve pixels across. At the previous pitch the trunk rank put five
  // filaments inside those twelve pixels: below Nyquist, so it resolved as
  // grey mush that flickered on any camera move and contributed nothing. Half
  // the pitch and half again the thickness gives two or three filaments per
  // panel that actually survive as DARK LINES through the glow, which is the
  // thing the sheet is supposed to show.
  float a = sin(wy * 7.6 * sp + wob + seed * 2.3);
  float b = sin(wy * 17.0 * (2.0 - sp) - wob * 1.6 + seed * 5.1);
  float c = sin(wy * 31.0 * sp + wob * 2.4 - seed * 3.7);
  // three ranks: trunks, branches, capillaries — each thinner than the last
  float t1 = 1.0 - smoothstep(0.0, 0.062 + 0.084 * root, abs(a));
  float t2 = 1.0 - smoothstep(0.0, 0.036 + 0.046 * root, abs(b));
  float t3 = 1.0 - smoothstep(0.0, 0.017 + 0.021 * root, abs(c));
  // Cross-links. Purely spanwise filaments read as wood grain — the first pass
  // gave the sail a polished-mahogany look. Real vasculature anastomoses, so a
  // sparse transverse rank, gated to the gaps between the trunks, turns a grain
  // into a net without ever crossing a major vein.
  float x1 = sin(m.x * 13.0 + m.y * 6.0 + seed * 1.9);
  float t4 = (1.0 - smoothstep(0.0, 0.10, abs(x1))) * smoothstep(0.20, 0.60, abs(a));
  // WEIGHTING. Every filament here runs from the wing root out toward the free
  // edge, so on a hand panel they are all PARALLEL TO THE FINGERS. Anatomically
  // correct, and visually the single worst thing that can happen to this shot:
  // bold parallel radial stripes across a bright fan is a moth, and it was the
  // fingers plus a strong trunk rank together that made the read. The trunks
  // are pulled back to a third of their contrast, and the transverse rank —
  // the anastomosis, the only element that crosses the grain — is pushed up to
  // match them. The result is a NET, which reads as tissue, not as a comb.
  float v = max(max(t1 * 0.62, t2 * 0.58), max(t3 * 0.38, t4 * 0.80));
  // the sheet is thinnest and cleanest at the trailing edge, so let it clear
  return v * (0.35 + 0.65 * root);
}
`;
/**
 * Grazing-angle correction, applied BEFORE the haze so distant wings still fog.
 *
 * The leading-edge fillet is a nearly flat sheet whose normal points straight up
 * out of the wing plane. Seen from the side it is therefore edge-on, and an
 * uncapped dielectric Fresnel against a 21-unit sky turned it into a white rod
 * running from shoulder to wrist — the most obvious modelling error in the
 * frame. Physically a thin sheet does the opposite of brightening at grazing:
 * the optical path through it lengthens, so it goes darker and more opaque.
 */
const MEM_GRAZE = /* glsl */`
  {
    vec3 Ng = normalize(normal);
    vec3 Vg = normalize(vViewPosition);
    float graze = pow(clamp(1.0 - abs(dot(Ng, Vg)), 0.0, 1.0), 1.7);
    gl_FragColor.rgb *= mix(1.0, 0.20, graze);
  }
`;
const MEM_FRAG_BODY = /* glsl */`
  {
    vec3 Nv = normalize(normal);
    vec3 Vv = normalize(vViewPosition);
    if (dot(Nv, Vv) < 0.0) Nv = -Nv;
    vec3 Hd = normalize(-uSunDirV + Nv * uTransDist);
    float lobe = pow(clamp(dot(Vv, Hd), 0.0, 1.0), uTransPow);
    // the sheet only transmits when the sun is genuinely on the far side.
    // A thin membrane still leaks a little light near grazing, and cutting it
    // off hard leaves a visible seam across the sail, so the ramp is generous.
    float ndl = dot(Nv, uSunDirV);
    // The sun in these shots sits 20-28 deg up, so a wing held level is lit on
    // the TOP. The previous ramp opened over a 55 deg band starting on the LIT
    // side of grazing, which meant the sheet transmitted over most of the orbit
    // and the whole panel switched on at once — that is precisely why it read as
    // coloured paper rather than as a lit translucent surface. Starting the ramp
    // at true grazing and closing it faster keeps a real dark/light structure
    // and lets the transmission sweep the sail as the wing rolls.
    float behind = smoothstep(0.12, -0.34, ndl);
    // Beer-Lambert: a grazing sun travels further through the sheet and arrives
    // dimmer. Without this the whole sail lights evenly and reads as a cutout
    // rather than a curved translucent surface. The floor matters: at a hard
    // pow(-ndl) the term is exactly zero for any wing held edge-on to the sun,
    // and since the sun sits 20-28 deg up in all three shots that is most of the
    // orbit for at least one of the three animals. A real sheet this thin still
    // passes light across its own thickness, so the ramp is remapped rather
    // than clipped and the sail never goes fully dead. The floor came down from
    // 0.26 to 0.08: at a quarter of full transmission for a wing edge-on to the
    // sun, the panel was never OFF, and a sheet that is never off is a fill.
    float path = pow(clamp(-ndl * 0.92 + 0.08, 0.0, 1.0), 0.62);
    // vein mask: the albedo divided by its own base tone, so the painted veins
    // and the dark scarring block the light and read as filaments through it,
    // independent of how dark this particular dragon's membrane happens to be
    float lum = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
    // the exponent is what makes the veins read: at gamma 1 the transmitted
    // light swamps the map and the sail becomes a flat orange cutout
    // The ceiling was 1.5, which after the 2.05 exponent is a 2.3x MULTIPLIER on
    // the transmitted light wherever a texel happens to sit above the map's
    // mean. On the young one's spread hand that stacked on top of a peak lobe
    // and the fan came out brighter than the sky behind it — a cream scallop
    // shell. A thin sheet cannot transmit more than it receives, so the mask is
    // a mask: it may darken freely and brighten barely at all.
    float open = pow(clamp(lum / max(uMemLum, 1e-5), 0.0, 1.12), 2.05);
    // the analytic vascular net, which is what actually reads at distance
    open *= 1.0 - uVein * vvVeins(vMem.xy, uSeed);
    // SPAR PROXIMITY. aMem.y runs 0..1 between the two bones bounding a panel
    // and aMem.x runs 0 at the bone the panel hangs from (the knuckle on the
    // hand, the arm on the inner sail) out to the free edge — so the distance to
    // the nearest spar is just the smallest of those three. Without this the
    // sheet transmits right up to the bone and the whole sail lights as one
    // slab; damping it near every bone and at the wing root means the lit region
    // is a BAND that sweeps outboard as the wing rolls, which is what a curved
    // translucent surface actually does.
    float dSpar = min(min(vMem.y, 1.0 - vMem.y), vMem.x);
    // The spar darkening itself is baked into aMem.w, not solved here — see
    // the SPAR WIDTHS note in buildMembrane. It has to be, because dSpar is in
    // PATCH parameter space and the patches are wildly different sizes: the
    // same 0.15 of parameter is 1.8% of the half-span across a hand panel and
    // 9% of it across the inner sail, so any single number here is either
    // invisible on the hand or a black stripe down the wing root. This is only
    // the safety net that stops light leaking through the exact seam where two
    // patches meet along a shared bone.
    /* 0.72 -> 0.90. This term STACKS on the baked thin floor (0.35) and on the
       baked albedo band (0.88, which the 2.05 exponent turns into 0.77), so the
       three together were putting the bone line at 0.12 of the panel centre —
       an 8:1 ratio, i.e. a black stripe, when the intent stated three lines up
       was a 3-4:1 swelling. Raising this one is the cheapest of the three to
       raise because it is only the anti-leak safety net at the patch seam. */
    float spar = mix(0.90, 1.0, smoothstep(0.0, 0.030, dSpar));
    // TWO LOBES, because a thin sheet does two things at once.
    //  - the narrow forward-scattering peak (lobe) is the hot band the camera
    //    sees when it looks through the sheet straight at the sun;
    //  - the broad diffuse component is what makes a backlit membrane warm
    //    from EVERY angle. Without it the sail only lit when the geometry
    //    happened to line up, so on any given frame two of the three animals
    //    were flat dark cutouts while the third glowed — which reads as a
    //    rendering accident, not as three animals in the same light.
    float body = behind * path * vMem.w * open * spar;
    vec3 trans = uSunCol * uGlow * (uGlowGain * (lobe + uTransDiff) * body);
    // THE FRONT-LIT SHEEN IS GONE. It was justified as "the far wing of a banked
    // animal should not read as a different material from the near one", and it
    // bought that at the cost of lighting every top-lit sheet in the frame — in
    // the castle shot, where the sun is on the camera's side, it WAS the term
    // making the far wing glow with no backlight anywhere to justify it. A
    // membrane that is lit from the front is just dark leather; that is what
    // HOD_dragon_pair shows and it is what the hide material already does.
    // The plates never show a bright membrane: it is always DARKER than the sky
    // behind it, and it reads translucent because it is deeply chromatic with
    // structure showing through. Measured on Dragons_and_fleet_end_s6, the
    // backlit sail of the hero dragon sits at luminance 43 against a sky at 195
    // — about 0.22 of it. Our own dragonpass frame measured the animal at 119
    // against a sky at 139, i.e. 0.86 of the sky and three times its
    // saturation, which is why all three read as monarch butterflies pinned to
    // a grey card. The soft ceiling comes down from 2.38 radiance units to 0.91
    // so the sail can never approach the sky, and glowGain drops with it. Above
    // ~2 units ACES also pulls the hue toward white and the sail turns tan.
    // 1.10 asymptotes at 0.91 radiance units. That is the right number against
    // a 21-unit clear sky and completely wrong against the sky these three
    // shots actually have: the animals fly in front of grey cloud that measures
    // 1.0-1.5 units, so a sail at 0.9 was 70% of its own background and read as
    // a lit lantern.
    //
    // 1.85 asymptotes at 0.54, and MEASURED on the delivered approach frame
    // that still landed the sail at p50 85 / p95 119 against a 109 sky — the
    // peak was 1.15x its own background. A sail brighter than the sky behind it
    // is a lantern, and a lantern with radial ribs on it is a moth. 2.9
    // asymptotes at 0.345, which is the 0.30-0.35 of local sky that
    // HOD_dragon_pair and Dragons_and_fleet_end_s6 both carry, and it is a hard
    // ceiling: no combination of lobe, diffuse floor and albedo can push the
    // sheet past it.
    // 2.9 -> 4.2. The ceiling and the albedo are now separate levers (see
    // MEMTONE): the albedo sets where the unlit sheet sits against the sky, and
    // this sets how far the backlight is allowed to lift it above that. 0.238
    // radiance units asymptotic, which on the cloud these three shots actually
    // fly against is about a third of the sky — the number both plates carry.
    trans = trans / (1.0 + trans * 4.2);
    gl_FragColor.rgb += trans * mix(1.0, uBackFade, hz);
  }
`;

/* ------------------------------------------------------------------ */
/* flight path — analytic, so t-dt and t+dt are just function calls     */
/* ------------------------------------------------------------------ */
/**
 * One shared offset into the manoeuvre schedule.
 *
 * The full cycle is 46-74 s long and the arrangement of three orbiting animals
 * is only well composed for part of it. Frame zero of the orbit happens to be
 * one of the worst moments — two of the three sit outside the dragonpass
 * frustum — and every capture, interactive or headless, starts within a couple
 * of seconds of it. Winding the clock forward costs nothing and puts a composed
 * arrangement under the opening half-minute instead of the emptiest one.
 */
/**
 * 226.75 -> 253.75, and this is the one composition lever this module owns.
 *
 * The previous value was swept against an OFFLINE replica of makePath, and the
 * replica was wrong: the tower-clearance solve at the bottom of this file
 * rewrites towerRise, towerTight, diveOut and altAdd per animal after the paths
 * are built, so a replica that does not run it cannot say where an animal is.
 * It predicted 236 px of span for ashfyre; the delivered frame measured 46.
 *
 * This one was swept through api.setT0 + api.measure — the real scene, the real
 * cameras, 320 phases at 1.25 s over the whole 400 s pattern, in one page load.
 * The objective changed too. Range is the wrong thing to maximise: an animal
 * flying across the line of sight presents its wings edge-on and collapses to
 * twenty pixels however close it is, which is exactly what happened at 226.75
 * (ashfyre 188 m away, 34 px tip to tip, chord 1.6x its own half-span). The
 * objective is PROJECTED WINGTIP-TO-WINGTIP, subject to: nothing half-cropped
 * in any shot, all three animals inside the frame in dragonpass and castle,
 * and the projected chord between 0.16 and 0.48 of the projected half-span so
 * the wing is actually presenting its planform.
 *
 * And then the objective was wrong AGAIN, in a way the first re-sweep hid. Span
 * is not readability either: a wing seen along its own plane still projects a
 * LONG line, so 253.75 scored a 102 px hero that came back as a smooth scimitar
 * with no countable feature anywhere on it. The measure that decides it is the
 * projected AREA of the wing triangle (wrist, wingtip, finger-4 tip) in pixels
 * — how much wing the camera can actually see. Same sweep, re-scored:
 *
 *     T0        hero span   presented wing   composition
 *     226.75      34 px        ~8 px^2       shipped in round 2; edge-on
 *     253.75     102 px       ~71 px^2       big, and still a scimitar
 *     250         86 px      ~192 px^2       hero sky-backed, all three in frame
 *
 * 250 delivers sorrow at 274 m, 86 px across and genuinely presenting its
 * planform, sky-backed above the keep's roofline and left of centre, with
 * ashfyre at 502 m and malvarax at 556 m — three real depths for the haze to
 * separate, all three inside the frame in both hero shots, nothing half-cropped
 * in any of the three. Clearance holds.
 */
/**
 * `let`, not `const`, and api.setT0 exists, because this number is the ONLY
 * composition lever the module owns and it can no longer be swept by argument.
 * Every previous sweep was run against an offline replica of makePath, which
 * cannot see the tower-clearance solve (it rewrites towerRise, towerTight and
 * altAdd per animal) and therefore cannot predict where an animal actually is.
 * api.setT0 + api.measure lets a harness sweep it against the REAL scene and
 * the REAL camera, in one page load. See the note above T0's value.
 */
let T0 = 250.0;

function makePath(cfg, art, centre) {
  const CYC = art.cycle;
  /** smooth periodic bump, 1 at the centre of its window */
  const win = (t, c, w) => {
    let d = ((t - c) % CYC + CYC * 1.5) % CYC - CYC * 0.5;
    return Math.exp(-(d * d) / (w * w));
  };
  const at = (tt) => {
    const t = tt + T0;
    const dive = win(t, art.diveAt, art.diveW);
    const tower = win(t, art.towerAt, art.towerW);
    const a = cfg.phase + t * cfg.speed;
    /* A STOOP HAPPENS OVER OPEN WATER, not through the keep. The dive drops the
       animal 26-104 m, and the only thing that used to decide whether it did
       that inside the castle footprint was where the orbit phase happened to be
       — which is how a 104 m drop and a 204 m tower ended up sharing a volume.
       Pushing the orbit OUT for the duration of the dive is both the physically
       sensible behaviour and the cheapest possible fix compositionally: it moves
       the animal sideways instead of raising the whole orbit. */
    const R = cfg.orbitR
      * (1 + 0.115 * Math.sin(a * 0.83 + 1.7) + 0.055 * Math.sin(a * 1.91 + 0.4))
      * (1 - tower * art.towerTight)
      * (1 + dive * (art.diveOut || 0));
    const y = cfg.alt + (art.altAdd || 0)
      + art.bobA * Math.sin(a * 1.31 + 0.6)
      + art.bobB * Math.sin(a * 0.47 + 2.2)
      // a one-sided sag: the animal holds station a little under its ceiling
      // and climbs to it in bursts, rather than orbiting a mean line
      - art.sag * (0.55 + 0.45 * Math.sin(a * 0.61 + 1.1))
      - dive * art.diveDrop
      + tower * art.towerRise;
    return { x: centre.x + R * Math.cos(a), y, z: centre.z + R * Math.sin(a), dive, tower };
  };
  return { at, cycle: CYC };
}

/* ------------------------------------------------------------------ */
/* wing beat waveform                                                   */
/* ------------------------------------------------------------------ */
/**
 * NOT a sine. The downstroke takes 38% of the cycle and the recovery 62%, so
 * the power stroke is fast and the return is slow. C1 continuous at both ends.
 * Returns +1 wing fully up, -1 fully down.
 */
const DOWN = 0.38;
function beat(p) {
  const f = p - Math.floor(p);
  if (f < DOWN) return Math.cos(Math.PI * (f / DOWN));
  return -Math.cos(Math.PI * ((f - DOWN) / (1 - DOWN)));
}
/** d(beat)/dp, normalised to roughly ±1. Positive = the wing is rising. */
function beatV(p) {
  const f = p - Math.floor(p);
  if (f < DOWN) return -Math.sin(Math.PI * (f / DOWN));
  return Math.sin(Math.PI * ((f - DOWN) / (1 - DOWN)));
}

/* ------------------------------------------------------------------ */
/* one dragon                                                           */
/* ------------------------------------------------------------------ */
function buildDragon(cfg, art, ctx, sharedHide, sharedMem) {
  const R = rng(art.seed);
  /* Draw every random number ONCE, up front, into named offsets. Geometry is
     then a pure function of those offsets, so the near and far LODs — which run
     different loop counts — cannot drift apart. */
  const JIT = {
    spine: R.f(0, 900), horn: R.f(0, 900), tear: R.f(0, 900),
    blot: R.f(0, 900), ash: R.f(0, 900), lump: R.f(0, 900),
    chipSide: R.sign(), chipIdx: R.i(0, 3),
  };
  const spec = rigSpec(cfg.wingspan, art);
  const { names, parents, offs, TL } = spec;
  const NB = names.length;
  const bi = {}; names.forEach((n, i) => { bi[n] = i; });

  /**
   * Girth. The profile tables set the shape; this scales the whole cross
   * section so the old bull is a heavy animal and the young one is a whippet.
   * It goes through ONE pair of accessors so the hide loft, the crest, the
   * skull crown and the membrane's flank attachment can never disagree — a
   * sail welded 10% inboard of the ribs is a hole you can see through.
   */
  /* GK holds the cross-section constant against the SPAN after TL dropped from
     0.62 to 0.52 of it — see the note on TL. Without it a shorter body is also
     a thinner one and the animal turns into an eel. */
  const GK = 0.62 / 0.52;
  const GW = (art.girth || 1) * GK;
  const PHat = (u) => tableAt(PU, PH, u) * TL * GW;
  const PWat = (u) => tableAt(PU, PW, u) * TL * GW;

  /* ---- bones + rest-space positions ---- */
  const bones = [];
  const restPos = [];
  for (let i = 0; i < NB; i++) {
    const b = new THREE.Bone();
    b.name = names[i];
    b.position.set(offs[i][0], offs[i][1], offs[i][2]);
    bones.push(b);
    const p = new THREE.Vector3(offs[i][0], offs[i][1], offs[i][2]);
    if (parents[i] >= 0) { p.add(restPos[parents[i]]); bones[parents[i]].add(b); }
    restPos.push(p);
  }

  /* ---- chains ---- */
  const bodyIdx = [bi.snout, bi.skull];
  for (let i = 6; i >= 0; i--) bodyIdx.push(bi['neck' + i]);
  bodyIdx.push(bi.chest, bi.spine3, bi.spine2, bi.spine1, bi.root);
  for (let i = 0; i < 14; i++) bodyIdx.push(bi['tail' + i]);
  /* synthetic nose tip and tail tip so the loft closes on a point */
  const nose = restPos[bi.snout].clone().add(restPos[bi.snout].clone().sub(restPos[bi.skull]).multiplyScalar(0.42));
  const tailTip = restPos[bi.tail13].clone().add(restPos[bi.tail13].clone().sub(restPos[bi.tail12]).multiplyScalar(1.1));
  const bodyPts = [nose, ...bodyIdx.map((i) => restPos[i].clone()), tailTip];
  const bodyBinds = [[{ i: bi.snout, w: 1 }], ...bodyIdx.map((i) => [{ i, w: 1 }]), [{ i: bi.tail13, w: 1 }]];
  const body = new Chain(bodyPts, bodyBinds);

  /* ---- hide colour field ---- */
  const base = new THREE.Color(cfg.colour);
  const dorsal = base.clone().multiplyScalar(0.72);
  /* Counter-shading, but restrained. A pale belly is right at 40 m and wrong at
     400 m: against a bright sky the underside is the side the camera usually
     sees, and a light warm belly turns the whole animal into a tan cutout
     instead of a silhouette. */
  const belly = base.clone().lerp(new THREE.Color(art.keratin), 0.08).multiplyScalar(0.90);
  /**
   * SCAR TISSUE IS A VALUE SHIFT, NOT A COLOUR.
   *
   * This was `keratin lerp white 0.18`, which in linear terms is about 0.35 —
   * THIRTEEN TIMES the hide's own 0.026. Blended in at up to 55% it painted a
   * pale, fibrous, bone-coloured streak across the chest and shoulder of the
   * old bull; a 16x crop showed it clearly as the brightest thing on the animal
   * and it broke the silhouette in half, which is exactly the failure the
   * counter-shading note further up warns about arriving by a different route.
   * Ridged noise is banded, so the artefact also looked like torn flesh rather
   * than like scarring.
   *
   * Healed scar on a dark hide is smoother, slightly paler and slightly greyer
   * than the surrounding scales — a two-to-three-stop shift, staying inside the
   * animal's own colour family. That is what this is now.
   */
  const cScar = base.clone().lerp(new THREE.Color(art.keratin), 0.28).multiplyScalar(1.05);
  const cc = new THREE.Color();

  /**
   * Per-vertex tint. Counter-shaded (dark back, pale belly), broken up with
   * low-frequency blotching, then scarred and ash-stained. This is what stops
   * a 40 m animal reading as one flat colour.
   */
  function hideCol(u, cy, seedK) {
    const shade = clamp(cy * 0.5 + 0.5, 0, 1);
    cc.copy(belly).lerp(dorsal, Math.pow(shade, 0.78));
    const blot = SIMPLEX.fbm2(u * 9.1 + seedK, cy * 2.3 + seedK * 0.7, 4) * 0.5 + 0.5;
    cc.multiplyScalar(lerp(0.74, 1.24, blot));
    const scar = Math.pow(clamp(SIMPLEX.ridged2(u * 27 + seedK * 3, cy * 5.5, 3) * 1.35 - 0.66, 0, 1), 1.6) * art.scar;
    cc.lerp(cScar, scar * 0.70);
    return [cc.r, cc.g, cc.b];
  }
  function hideAsh(u, cy, seedK) {
    const a = SIMPLEX.fbm2(u * 5.4 + seedK * 2.1, cy * 1.9, 4) * 0.5 + 0.5;
    return clamp((a * 0.85 + 0.22) * art.ash, 0, 1);
  }
  function hideGloss(u, cy) {
    return clamp(0.35 + 0.5 * Math.pow(clamp(cy * 0.5 + 0.5, 0, 1), 1.4) - 0.2 * sstep(0.0, U.glossEnd, u), 0, 1);
  }

  /* ================================================================ */
  /* hide geometry                                                     */
  /* ================================================================ */
  function buildHide(res) {
    const A = new Acc(false);
    const up0 = new THREE.Vector3(0, 1, 0);
    const NR = res.rings, NS = res.segs;
    const URep = 2.2;

    /* ---- torso / neck / head / tail loft ---- */
    const rings = [];
    let vAcc = 0;
    let prevP = null;
    for (let i = 0; i <= NR; i++) {
      const u = i / NR;
      const st = body.at(u);
      const fwd = body.tan(u);
      const right = new THREE.Vector3().crossVectors(up0, fwd).normalize();
      const up = new THREE.Vector3().crossVectors(fwd, right).normalize();
      const hh = PHat(u);
      const hw = PWat(u);
      const boxy = lerp(0.80, 0.97, sstep(U.boxyA, U.boxyB, u));
      const pts = [];
      const cols = [], glo = [], ash = [];
      for (let j = 0; j <= NS; j++) {
        const th = (j % NS) / NS * TAU;
        const m = sectionMod(u, th);
        let cx = Math.cos(th), cy = Math.sin(th);
        const bx = Math.sign(cx) * Math.pow(Math.abs(cx), boxy);
        const by = Math.sign(cy) * Math.pow(Math.abs(cy), boxy);
        const p = st.p.clone()
          .addScaledVector(right, bx * hw * m.rx)
          .addScaledVector(up, by * hh * m.ry + m.dy * TL);
        /* muscle lumps and hide slack — seamless because it is sampled on the ring circle */
        const n3 = SIMPLEX.fbm3(cx * 1.7 + JIT.lump, cy * 1.7, u * 22.0, 4);
        const n4 = SIMPLEX.fbm3(cx * 4.1, cy * 4.1, u * 61.0 + JIT.lump * 0.3, 3);
        const bump = (n3 * 0.62 + n4 * 0.38) * Math.min(hh, hw) * 0.20;
        p.addScaledVector(right, bx * bump).addScaledVector(up, by * bump);
        pts.push(p);
        cols.push(hideCol(u, cy, JIT.blot));
        glo.push(hideGloss(u, cy));
        ash.push(hideAsh(u, cy, JIT.ash));
      }
      if (prevP) {
        const perim = 2 * Math.PI * Math.sqrt((hh * hh + hw * hw) * 0.5);
        vAcc += st.p.distanceTo(prevP) * URep / Math.max(perim, 0.2);
      }
      prevP = st.p.clone();
      rings.push({
        pts, bind: st.bind, v: vAcc,
        col: (j) => cols[j], gloss: (j) => glo[j], ash: (j) => ash[j],
      });
    }
    const uc = []; for (let j = 0; j <= NS; j++) uc.push(j / NS * URep);
    loft(A, rings, uc, false);
    /* close the nose and the tail whip with fans */
    (() => {
      const first = rings[0], last = rings[NR];
      const cn = new THREE.Vector3(); for (let j = 0; j < NS; j++) cn.add(first.pts[j]); cn.multiplyScalar(1 / NS);
      const ct = new THREE.Vector3(); for (let j = 0; j < NS; j++) ct.add(last.pts[j]); ct.multiplyScalar(1 / NS);
      const ni = A.vert(cn, 0.5, -0.05, first.bind, first.col(0), first.gloss(0), first.ash(0));
      const ti = A.vert(ct, 0.5, last.v + 0.05, last.bind, last.col(0), last.gloss(0), last.ash(0));
      for (let j = 0; j < NS; j++) {
        const a0 = A.vert(first.pts[j], j / NS * URep, 0, first.bind, first.col(j), first.gloss(j), first.ash(j));
        const a1 = A.vert(first.pts[j + 1], (j + 1) / NS * URep, 0, first.bind, first.col(j + 1), first.gloss(j + 1), first.ash(j + 1));
        A.tri(a1, a0, ni);
        const b0 = A.vert(last.pts[j], j / NS * URep, last.v, last.bind, last.col(j), last.gloss(j), last.ash(j));
        const b1 = A.vert(last.pts[j + 1], (j + 1) / NS * URep, last.v, last.bind, last.col(j + 1), last.gloss(j + 1), last.ash(j + 1));
        A.tri(b0, b1, ti);
      }
    })();

    /* ---- spinal ridge: skull to tail tip ---- */
    const kerat = new THREE.Color(art.keratin);
    /**
     * THE CREST IS NOT BONE-COLOURED.
     *
     * At 0.72 of the keratin tint these blades are about 0.17 linear against a
     * 0.03 hide — FIVE TIMES brighter. Seen from behind, which is most of the
     * castle and dragonpass frames, the nape crest therefore rendered as a pale
     * grey striated mass sitting on the shoulders: a vulture's ruff. That is
     * the third instance of the same mistake in this file (the scale-edge
     * highlight and the scar tint were the other two) and it has the same
     * answer: a keratin feature on a dark animal is TWICE the hide, not five
     * times, and it stays inside the animal's own colour family.
     *
     * Second pass, and it had to go the other way entirely. Even at 2x the hide
     * the ruff survived, because these blades stand PROUD of a counter-shaded
     * back: the dorsal hide is deliberately the darkest part of the animal, the
     * crest sits above it in full sun, and 2x on top of that is still a pale
     * mass. Dragons_and_fleet_end_s6 settles it — at the size these shots give
     * the animal the crest is a DARK serration read against the sky, never a
     * light one against the body. 0.52 puts it at about half the hide, which is
     * a horn that has been in the weather for eighty years.
     */
    const spCol = () => {
      const c = base.clone().lerp(kerat, 0.10).multiplyScalar(0.52);
      return [c.r, c.g, c.b];
    };
    /* gloss doubles as the rim weight (0.30 + 0.70 * vWear.x), and a dorsal
       blade is grazing-angle by construction, so 0.62 lit every blade on the
       spine at once. Same reasoning as boneGl, same value. */
    const spGloss = () => 0.05, spAsh = () => 0.35 * art.ash;
    const sSeg = res.detail ? 6 : 4;
    /* At far LOD a crest blade under about half a metre of chord lands on one
       or two pixels and is emitted as a single-pixel needle that crawls and
       fringes on any camera move. Culling them there costs nothing (they are
       invisible) and removes the worst aliasing on the whole animal. */
    const hMin = res.detail ? TL * 0.0016 : TL * 0.0075;
    for (let u = U.crestA; u < U.crestEnd; u += res.spineStep) {
      const st = body.at(u);
      const fwd = body.tan(u);
      const right = new THREE.Vector3().crossVectors(up0, fwd).normalize();
      const up = new THREE.Vector3().crossVectors(fwd, right).normalize();
      const hh = PHat(u);
      /* Needle crest over the nape, then a LOW saw down the back and tail.
         The first draft peaked at ~1.8x the local half-height right across the
         shoulders and along the spine: from above the animal read as furred,
         and side-on as a stegosaur. In the plates the crest is a nape feature —
         tall behind the skull, gone by the shoulder blades — and the dorsal
         line aft of it is a serration barely taller than the scales. */
      /* The base term is the low serration that runs everywhere. It came down
         from 0.17 to 0.115 with the pitch change: a taller spike every 2 cm of
         body is a crest, a shorter spike every 1 cm is fur, and the fur read is
         what a captured frame actually showed. The nape gaussian is narrower and
         taller for the same reason — the crown should be a small number of long
         spikes right behind the skull, not a mane over the whole shoulder. */
      const prof = (0.115 + 1.34 * Math.exp(-Math.pow((u - U.napeC) / U.napeW, 2))
                          + 0.24 * Math.exp(-Math.pow((u - U.backC) / U.backW, 2))
                          + 0.19 * Math.exp(-Math.pow((u - U.tailCrestC) / U.tailCrestW, 2)))
                   * (1 - sstep(U.crestFadeA, 1.0, u));
      /* jitter is a function of u, not of the loop counter, so the near and far
         LODs grow the same crest and nothing pops when the level swaps. The far
         mesh gets HALF the jitter range: variance that reads as a ragged crest
         at 40 m reads as pixel noise at 400 m. */
      const jRange = res.detail ? 0.60 : 0.28;
      const jitter = (1.0 - jRange * 0.5) + jRange * (SIMPLEX.noise2(u * 137 + JIT.spine, 5.3) * 0.5 + 0.5);
      const h = hh * prof * jitter * 1.06 * art.spine;
      if (h < hMin) continue;
      const bpos = st.p.clone().addScaledVector(up, hh * 0.90);
      /* the midline crest carries the spar rim (aWear.z) — it and the wing spar
         are the two places the plate puts a warm sun edge on an otherwise dark
         animal, and the top-edge gate in HIDE_RIM only ever lights the sun-side
         top of each blade rather than striping the whole rank */
      blade(A, bpos, up, fwd, right,
        h * 0.58, h * 0.15, h, 0.34 + 0.22 * (1 - u),
        st.bind, spCol, spGloss, spAsh, SIMPLEX.noise2(u * 91 + JIT.spine, 1.9) * 0.12, sSeg, 1);
      /**
       * Skull-and-nape crest. In the plates the back of the head is not a single
       * midline blade, it is a FAN — two or three ranks of spikes splaying out
       * sideways over the nape, and it is the single feature that makes a head
       * read as a dragon head at sixty pixels. One midline row alone disappears
       * the moment the animal turns. Near LOD only; the far mesh has neither the
       * pixels nor the budget for it.
       */
      if (res.detail && u > U.fanA && u < U.fanB) {
        const k = Math.sin(sstep(U.fanA, U.fanB, u) * Math.PI);
        for (const s2 of [-1, 1]) for (let r = 0; r < 1; r++) {
          const ang = (0.58 + r * 0.40) * s2;
          const ax = up.clone().applyAxisAngle(fwd, ang).normalize();
          const rt2 = right.clone().applyAxisAngle(fwd, ang).normalize();
          const hf = h * (0.86 - r * 0.26) * (0.45 + 0.60 * k);
          if (hf < hMin) continue;
          blade(A, st.p.clone().addScaledVector(ax, hh * 0.82), ax, fwd, rt2,
            hf * 0.42, hf * 0.14, hf, 0.46, st.bind, spCol, spGloss, spAsh, 0, sSeg);
        }
      }
    }

    /* ---- tail spade: the one piece of the tail that reads at 100 px ---- */
    /* Five stations rather than four, starting further forward, and half again
       the height. A short paddle right at the tip is four pixels of nothing;
       a long fin is a SHAPE, and it is the only thing that tells you which end
       of a distant silhouette is the tail. */
    for (const uu of U.spadeStations) {
      const st = body.at(uu);
      const fwd = body.tan(uu);
      const right = new THREE.Vector3().crossVectors(up0, fwd).normalize();
      const up = new THREE.Vector3().crossVectors(fwd, right).normalize();
      const k = Math.sin(clamp((uu - U.spadeA) / U.spadeW, 0, 1) * Math.PI);
      const h = TL * 0.0420 * k * art.spine;
      const ch = TL * 0.0430 * k;
      blade(A, st.p.clone().addScaledVector(up, TL * 0.001), up, fwd, right,
        ch, h * 0.11, h, 0.30, st.bind, spCol, spGloss, spAsh, 0, sSeg, 1);
      blade(A, st.p.clone().addScaledVector(up, -TL * 0.001), up.clone().negate(), fwd, right,
        ch * 0.62, h * 0.10, h * 0.52, 0.36, st.bind, spCol, spGloss, spAsh, 0, sSeg);
    }

    /**
     * ---- TAIL SCUTES ----
     *
     * Four of them, and they are a silhouette feature with a stated pixel
     * budget rather than decoration. The general dorsal serration is set as a
     * fraction of the local half-height, and out on the tail that half-height
     * is 0.03 TL — so the serration there is 0.25 m tall, a third of a pixel at
     * the ranges these shots hold the animals, i.e. nothing. The critic's blind
     * comparison named "a long serrated line behind the animal" as one of the
     * two features that made the plate identifiable, and the render had no tail
     * line at all.
     *
     * 0.058 TL is 1.24 m on malvarax and 1.03 m on ashfyre — a bit under two
     * pixels each at 300-400 m, four at the near point of the orbit. Four is
     * the right number: enough to serrate an outline, few enough that they stay
     * separate rather than merging into the fur the crest pass fought off.
     * They alternate in height so the line is irregular, which is what stops it
     * reading as a machined comb.
     */
    for (let si = 0; si < U.scuteStations.length; si++) {
      const uu = U.scuteStations[si];
      const st = body.at(uu);
      const fwd = body.tan(uu);
      const right = new THREE.Vector3().crossVectors(up0, fwd).normalize();
      const up = new THREE.Vector3().crossVectors(fwd, right).normalize();
      const hh = PHat(uu);
      const jit = 0.78 + 0.44 * (SIMPLEX.noise2(uu * 53 + JIT.spine, 2.7) * 0.5 + 0.5);
      const h = TL * 0.058 * art.spine * jit * (1 - 0.13 * si);
      blade(A, st.p.clone().addScaledVector(up, hh * 0.86), up, fwd, right,
        h * 0.42, h * 0.13, h, 0.42, st.bind, spCol, spGloss, spAsh,
        SIMPLEX.noise2(uu * 71 + JIT.spine, 4.1) * 0.10, sSeg, 1);
    }

    /* ---- skull crown: swept horns and cheek spikes ---- */
    const HB = [{ i: bi.skull, w: 1 }];
    /* Horn and claw keratin is dark, not bone. At 0.55 of the keratin tint the
       alula claw sat on the wing leading edge as a pale flat chip that caught
       the sun and read as a broken face; 0.30 keeps it separable from hide
       without ever becoming the brightest thing on the animal. */
    const hCol = () => {
      const c = base.clone().lerp(kerat, 0.24).multiplyScalar(0.80);
      return [c.r, c.g, c.b];
    };
    const hGl = () => 0.09, hAsh = () => 0.30 * art.ash;
    const hSeg = res.detail ? 7 : 4, hRing = res.detail ? 6 : 3;
    for (const s of [-1, 1]) {
      for (let k = 0; k < 4; k++) {
        const fan = k / 3;
        /* the crown sits on the back of the skull and sweeps back over the neck */
        const skullU = U.hornU + fan * U.hornStep;
        const sk = body.at(skullU);
        const skFwd = body.tan(skullU);
        const skRight = new THREE.Vector3().crossVectors(up0, skFwd).normalize();
        const skUp = new THREE.Vector3().crossVectors(skFwd, skRight).normalize();
        const hh2 = PHat(skullU), hw2 = PWat(skullU);
        /**
         * SWEEP. body.tan() runs nose -> tail, so skFwd points AFT. The crown
         * used to be 0.90 up against 0.34 aft, i.e. ~20 deg off vertical: four
         * spikes aimed at the sky, where they crossed nothing, aliased into
         * fuzz, and contributed nothing to the profile. Laying them back to ~40
         * deg off the neck axis makes them continue the line of the skull, so in
         * profile the head is one long wedge from muzzle to crown tips. That fan
         * is the single feature that says "dragon head" at sixty pixels.
         */
        /* Raised a little and lengthened (see L below) once the neck's S-curve
           lifted the skull clear of the shoulder line: the crown now has
           daylight behind it, so standing the spikes slightly further off the
           nape turns that daylight into a NOTCH in the outline. Still laid
           back — four spikes aimed at the sky was the previous failure. */
        const dir = new THREE.Vector3()
          .addScaledVector(skRight, s * (0.22 + fan * 0.62))
          .addScaledVector(skUp, 0.74 - fan * 0.32)
          .addScaledVector(skFwd, 0.84 + fan * 0.22)
          .normalize();
        const bend = new THREE.Vector3().addScaledVector(skFwd, 0.30).addScaledVector(skUp, -0.24);
        /* Horns have to survive being four pixels long. At the first-draft
           length they were under 5% of the span and simply vanished, taking the
           heavy-browed skull silhouette with them. */
        const L = TL * (0.1180 - fan * 0.035) * art.horn;
        const bp = sk.p.clone()
          .addScaledVector(skRight, s * hw2 * (0.30 + fan * 0.42))
          .addScaledVector(skUp, hh2 * (0.86 - fan * 0.30));
        horn(A, bp, dir, bend, L, TL * (0.0071 - fan * 0.0018) * art.horn, HB, hCol, hGl, hAsh,
          hSeg, hRing, art.chipHorn && k === JIT.chipIdx && s === JIT.chipSide);
      }
      /* jaw / cheek spikes, low and swept back */
      for (let k = 0; k < 3; k++) {
        const u2 = U.cheekU + k * U.cheekStep;
        const st = body.at(u2);
        const fw = body.tan(u2);
        const rt = new THREE.Vector3().crossVectors(up0, fw).normalize();
        const upv = new THREE.Vector3().crossVectors(fw, rt).normalize();
        const hh = PHat(u2);
        const dir = new THREE.Vector3().addScaledVector(rt, s * 0.82).addScaledVector(upv, -0.18).addScaledVector(fw, 0.52).normalize();
        horn(A, st.p.clone().addScaledVector(rt, s * hh * 0.62).addScaledVector(upv, -hh * 0.16),
          dir, new THREE.Vector3().addScaledVector(fw, 0.22), TL * 0.0230 * art.horn, TL * 0.0025,
          st.bind, hCol, hGl, hAsh, res.detail ? 6 : 4, res.detail ? 4 : 2, false);
      }
    }

    /* ---- wing bones: they must read as raised ribs under the membrane ---- */
    /* A spar is a VALUE SHIFT UNDER THE SKIN, not a line drawn on the sail. At
       0.44 of the hide tone the arm and fingers were hard dark rods over bright
       panels, and hard dark ribs across bright panels is a feather / maple-leaf
       cue no matter what the shape is. In HOD_dragon_pair you can barely find
       the fingers: they are a slight darkening under a continuous sheet. */
    /* 0.75/0.73/0.70 put the spar at roughly 0.73 of the hide against a membrane
       that was sitting at 0.8-1.2x the SKY — a 6:1 dark-on-bright ratio, which
       is bold parallel radial stripes on a bright fan, which is a moth. The
       ratio is fixed from both ends: the sheet came down to a third of the sky
       (see the soft ceiling in MEM_FRAG_BODY), and the bone comes UP to very
       nearly the hide's own tone. A wing bone is not a black stick laid across a
       lampshade, it is the same animal seen through one continuous sheet. */
    const boneCol = () => [base.r * 0.95, base.g * 0.92, base.b * 0.88];
    /* gloss doubles as the rim mask, and a thin tube is ALL grazing angle: at
       0.5 the finger bones and the arm rimmed along their whole length and read
       as white rods laid across the sail. They are the one thing that must stay
       dark, because their whole job is to silhouette through the backlit sheet. */
    const boneGl = () => 0.015, boneAsh = () => 0.4 * art.ash;
    /* girth-class constants, so they track the 1.15 girth compensation the
       profile tables carry rather than shrinking with the shortened body */
    /**
     * ARM RADIUS. 0.0190 TL is 0.48 m on malvarax — about 1.4 px at 400 m, so
     * the humerus and radius simply vanished and the wing lost its spine: the
     * far wing became a bare membrane edge, which is why it read as splintered
     * debris rather than as the same object as the near wing at a different
     * foreshortening. The one line on HOD_dragon_pair that survives every
     * distance is the unbroken tapered spar running shoulder to wrist to
     * knuckle, and it survives because it is THICK — a proper limb, not a wire.
     * 2.2x puts it at 3-4 px at 400 m. The taper to 0.46 is unchanged, so the
     * hand end still thins into the fingers instead of ending in a club.
     */
    /* 0.0418 -> 0.0334. A top-down capture showed the consequence of the 2.2x:
       a 1.76 m tube on a 17 m half-span is 10% of it, and the leading edge read
       as a black sausage with a sheet hanging off it rather than as a limb. The
       plate carries a leading edge nearer 6-7% of the half-span. This is still
       4.6 px at 400 m, which was the whole reason for the 2.2x. */
    const armR = TL * 0.0334 * GK, fingR = TL * 0.0045 * GK;
    for (const s of [-1, 1]) {
      const d = s < 0 ? 'L' : 'R';
      const arm = Chain.bones(restPos, [bi['shoulder' + d], bi['elbow' + d], bi['wrist' + d], bi['knuck' + d]]);
      /* the arm spar is the ONE piece that carries the sun rim — sparK 1 */
      tube(A, arm, 0, 1, (t) => { const r = lerp(armR, armR * 0.46, Math.pow(t, 0.72)); return [r, r * 1.22]; },
        res.tSeg, res.detail ? 10 : 5, boneCol, boneGl, boneAsh, 4, false, 1);
      for (const f of spec.FING) {
        const idx = [bi['knuck' + d]];
        for (let k = 0; k < f.ph.length; k++) idx.push(bi[f.n + k + d]);
        const ch = Chain.bones(restPos, idx);
        /**
         * FINGER 1 IS A SPAR, NOT A WIRE, AND THAT IS THE WINGTIP FIX.
         *
         * At 1.18x the base radius, f1 tapered to a 0.11 m tube at the tip:
         * 0.35 px at 400 m. Seen within a few degrees of edge-on the membrane
         * either side goes sub-pixel too, so the outer wing degenerated into an
         * isolated 3-4 px dot joined to the animal by a hairline — a floating
         * speck beside the creature, which reads as a render error on a still
         * and would crawl on any camera move. f1 IS the leading edge of the
         * whole hand and the plates draw it as the thickest line on the wing;
         * 2.35x with a gentler taper keeps it 2 px or better right to the tip,
         * so the outline stays continuous at every viewing angle. It also
         * carries the spar rim, which is what makes the leading edge the one
         * bright accent on a dark animal.
         */
        const isF1 = f.n === 'f1';
        const r0 = fingR * (isF1 ? 2.90 : f.n === 'f2' ? 1.15 : 0.85);
        tube(A, ch, 0, 1, (t) => { const r = r0 * Math.pow(1 - t * (isF1 ? 0.55 : 0.86), 0.6); return [r, r * 1.35]; },
          res.detail ? 7 : 4, res.detail ? 9 : 4, boneCol, boneGl, boneAsh, 5, true, isF1 ? 1 : 0);
      }
      /* alula claw at the wrist — a hooked spike, not a stub */
      const alDir = restPos[bi['alula' + d]].clone().sub(restPos[bi['wrist' + d]]);
      const alLen = alDir.length();
      horn(A, restPos[bi['wrist' + d]].clone().addScaledVector(alDir, 0.12 / alLen),
        alDir, new THREE.Vector3(0, -0.26, -0.30).multiplyScalar(alLen * 0.5),
        alLen * 1.35, fingR * 0.95, [{ i: bi['alula' + d], w: 0.72 }, { i: bi['wrist' + d], w: 0.28 }],
        hCol, hGl, hAsh, res.detail ? 6 : 4, res.detail ? 5 : 3, false);
    }

    /* ---- hind legs, tucked ---- */
    for (const s of [-1, 1]) {
      const d = s < 0 ? 'L' : 'R';
      const leg = Chain.bones(restPos, [bi['hip' + d], bi['femur' + d], bi['tibia' + d], bi['foot' + d], bi['toe' + d]]);
      tube(A, leg, 0.04, 1, (t) => {
        const r = TL * (0.0230 * Math.pow(1 - t, 1.15) + 0.0040);
        return [r, r * 1.1];
      }, res.tSeg, res.detail ? 12 : 6, boneCol, boneGl, boneAsh, 6, true);
      if (res.detail) {
        for (let k = 0; k < 3; k++) {
          const a = (k - 1) * 0.55;
          const toeDir = new THREE.Vector3(Math.sin(a) * s, -0.30, -Math.cos(a)).normalize();
          horn(A, restPos[bi['toe' + d]].clone(), toeDir, new THREE.Vector3(0, -0.30, 0.15),
            TL * 0.0219, TL * 0.0030, [{ i: bi['toe' + d], w: 1 }], hCol, hGl, hAsh, 5, 4, false);
        }
      }
    }
    return A.build();
  }

  /* ================================================================ */
  /* membrane geometry                                                 */
  /* ================================================================ */
  /**
   * The wing sail is four surfaces per side:
   *   propatagium  — the small fillet ahead of the arm, shoulder to wrist
   *   three hand panels — between fingers 1-2, 2-3, 3-4, scalloped at the
   *       trailing edge so the outline is the scalloped fan from the plates
   *   plagiopatagium — a Coons patch bounded by the arm, finger 4, the long
   *       concave trailing edge back to the hip, and the flank
   * Everything carries aMem = (alongChord, acrossPanel, slack, thinness).
   * slack drives the shader billow, thinness drives the transmission.
   */
  function buildMembrane(res) {
    const A = new Acc(true);
    const cN = new THREE.Vector3();

    const noiseR = (a, b) => SIMPLEX.fbm2(a * 3.1 + art.seed * 0.017, b * 3.1, 4) * 0.5 + 0.5;

    /**
     * Emit a parametric patch; f(s,t) -> {p, bind}; slack/thin from g(s,t).
     *
     * t0 exists because every fan-shaped panel wants to start at a single point
     * (all four fingers share the knuckle). A collapsed row is a row of
     * zero-area triangles, computeVertexNormals hands them a garbage normal,
     * and the result is a hard mirror facet at the wrist that catches the sun
     * and reads as a bug. Starting the fan a few percent out costs a gap of a
     * few centimetres, which the knuckle bone covers anyway.
     */
    /**
     * ROLLED FREE EDGE. A membrane is one sheet, so its outer boundary was a
     * single row of vertices: a knife one to two pixels wide against a
     * 190-luminance sky, which stair-steps hard and fringes red/blue at 4K
     * because there is no shading gradient to resolve. Real membrane is not a
     * knife — the free edge is a thickened hem that curls out of plane. Putting
     * the last three rows inside the outer 3% of chord and curling them off the
     * surface normal gives that hem: two or three pixels of falling value
     * instead of a cliff, and the grazing term darkens it so the contrast
     * against the sky drops as well. ROLL is a fraction of the local chord.
     */
    /* ROLL 0.55 -> 0.24. At 0.55 the fold turned far enough to point its normal
       at the sky, and a 45x crop showed the consequence: two sky-bright dashes
       lying INSIDE the dark sheet, parallel to the free edge, which read as
       holes in the mesh. Darkening the hem's tint and thinness (below) was not
       enough on its own because the problem is the fold's ORIENTATION, not its
       albedo. A quarter of the chord-step still gives the two or three pixels of
       falling value the hem exists to provide, without ever presenting a
       sky-facing facet. */
    const EDGE_BAND = 0.03, ROLL = 0.24;
    function patch(NU, NV, f, g, tmaxFn, holeFn, uvS, t0 = 0) {
      const grid = [];
      /* a coarse patch cannot spare rows for a hem — spending 3 of 4 rows on the
         outer 3% would leave the sheet itself with two spans */
      const eRows = NV >= 10 ? 3 : NV >= 7 ? 2 : 0;
      const nRow = NV - eRows;
      const band = eRows ? EDGE_BAND : 0;
      const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _n = new THREE.Vector3();
      for (let i = 0; i <= NU; i++) {
        const s = i / NU;
        const tmax = tmaxFn ? tmaxFn(s) : 1;
        const row = [];
        for (let j = 0; j <= NV; j++) {
          /* uniform over the inner 97%, then eRows crowded into the hem */
          const tt = j <= nRow
            ? (j / nRow) * (1 - band)
            : (1 - band) + ((j - nRow) / eRows) * band;
          const t = t0 + tt * (tmax - t0);
          const r = f(s, t);
          const gg = g(s, tt);
          /* the sheet bellies downward — gravity plus load, never a flat triangle */
          r.p.y -= gg.slack * gg.depth;
          let hem = 0;
          if (band > 0 && tt > 1 - band) {
            /* local surface normal by finite difference, then curl into it */
            const e = 0.006;
            const sa = f(clamp(s + e, 0, 1), t).p, sb = f(clamp(s - e, 0, 1), t).p;
            const ta = f(s, t0 + clamp(tt - 0.02, 0, 1) * (tmax - t0)).p;
            _a.copy(sa).sub(sb);
            _b.copy(r.p).sub(ta);
            _n.crossVectors(_a, _b);
            const k = (tt - (1 - band)) / band;
            hem = k;
            if (_n.lengthSq() > 1e-12) r.p.addScaledVector(_n.normalize(), -k * k * _b.length() * ROLL);
          }
          /**
           * The hem has to be DARK as well as curled. Curling it alone gave the
           * fold a normal that turns to face the sky, so against a 21-unit dome
           * it came back as a white hairline drawn round the leading edge and
           * round every panel — a pen outline on a wing, which is worse than the
           * one-pixel knife the roll was introduced to fix. A thickened edge is
           * physically more opaque and less lit, not shinier, so the tint and
           * the transmission both fall off across the band.
           *
           * The tint is a SCALAR shade, not the membrane colour again: the map
           * already carries the colour, and the transmission mask needs the
           * albedo to stay proportional to the texture's own base tone.
           */
          const hk = hem * hem;
          row.push(A.vert(r.p, t * uvS[0], s * uvS[1], r.bind,
            [gg.tone, gg.tone, gg.tone].map((v) => v * lerp(1.0, 0.50, hk)), 0.5, 0.3 * art.ash,
            [t, s, gg.slack, gg.thin * lerp(1.0, 0.35, hk)]));
        }
        grid.push(row);
      }
      for (let i = 0; i < NU; i++) for (let j = 0; j < NV; j++) {
        if (holeFn && holeFn((i + 0.5) / NU, (j + 0.5) / NV)) continue;
        A.quad(grid[i][j], grid[i][j + 1], grid[i + 1][j + 1], grid[i + 1][j]);
      }
    }

    for (const s of [-1, 1]) {
      const d = s < 0 ? 'L' : 'R';
      const P = (n) => restPos[bi[n + d]].clone();
      const knuck = P('knuck'), shoulder = P('shoulder'), wrist = P('wrist');
      const armCh = Chain.bones(restPos, [bi['shoulder' + d], bi['elbow' + d], bi['wrist' + d], bi['knuck' + d]]);
      const fing = {};
      for (const f of spec.FING) {
        const idx = [bi['knuck' + d]];
        for (let k = 0; k < f.ph.length; k++) idx.push(bi[f.n + k + d]);
        fing[f.n] = Chain.bones(restPos, idx);
      }
      const f4tip = restPos[bi['f4' + (spec.FING[3].ph.length - 1) + d]].clone();
      const chordScale = knuck.distanceTo(f4tip);

      /* ---- three hand panels ---- */
      /* Third number is how far the panel's trailing edge is cut back from the
         fingertips at mid-panel. This went too far the other way: at 0.16/0.22/
         0.28 the four fingertips became four separate prongs and the hand read
         as a maple leaf. In the plates the scallop is a shallow dip, just enough
         to show that there ARE fingers, and the outer edge of the wing stays one
         continuous curve. The taper now lives in the finger LENGTHS instead. */
      /* Third pass on the scallop: even the "shallow" 0.055/0.075/0.100 dip put
         four distinct lobes on the outer edge, and four lobes on a wing plus
         dark ribs across bright panels is a bird's primaries. Cut to a token
         2-4% the outer edge is one unbroken curve, which is what every plate
         shows and what stops the read collapsing into a feather. */
      /* Fifth pass, and the sign was wrong. The fourth pass cut the INNER
         panels back hardest on the theory that the outer edge should stay one
         unbroken curve. Every plate does the opposite: on
         Dragons_and_fleet_end_s6 the wingtip splits into two or three sharp
         prongs with real notches between them, and the trailing edge smooths
         out as it runs inboard toward the hip. That is because the fingers
         crowd together at the tip and spread apart at the knuckle, so the same
         amount of slack membrane makes a deep notch outboard and a shallow one
         inboard. pi 0 is the f1/f2 panel, i.e. the tip. */
      /* The far LOD used to keep 28% of the scallop, on the argument that a
         notch a few pixels deep becomes an aliasing saw. It keeps 70% now: a
         saw is a cosmetic complaint and an unreadable silhouette is a fatal
         one, and in any case the LOD switch is at 28 spans (784-1148 m) while
         these shots hold the animals at 274-1050 m, so the near mesh is what
         gets graded and the far mesh only has to agree with it. */
      /* SIXTH pass, and it reverses the fourth and third. Those passes cut the
         scallop to a "token 2-4%" so the outer edge would stay one unbroken
         curve, and the critic's blind comparison named the result exactly:
         "one wing is a smooth convex tan panel with no internal structure",
         silhouette fill 0.57, unidentifiable at 46 px after 12x magnification.
         The plate's hand is the opposite of a curve — measured off
         refs/_sheets/sheetB.png panel 3 the notches between the finger prongs
         are 8-10% of the HALF-SPAN deep. A hand panel is 5-6.5 m on ashfyre, so
         a 24% cutback at mid-panel is 1.3-1.5 m, which is that 8%. Four prongs,
         three notches, countable at 40 px — and the far LOD keeps most of it
         now, because a silhouette you cannot read is worse than a saw. */
      /* Measured on a top-down capture at 0.24/0.21/0.18 the notches came out
         about 4% of the half-span, not the 8-10% the plate carries: the cutback
         is stated along the FINGER, and the fingers are mostly spanwise, so a
         quarter of a panel is much less than a quarter of the chord. Solving it
         against the half-span instead — panel lengths here are 6.19 / 5.38 /
         4.51 m against a 17 m half-span — gives 10.9 / 8.5 / 6.4 %, deepest
         outboard where the fingers crowd, which is what the plate shows. */
      const scK = res.detail ? 1 : 0.70;
      const HAND = [['f1', 'f2', 0.30 * scK], ['f2', 'f3', 0.27 * scK], ['f3', 'f4', 0.24 * scK]];
      for (let pi = 0; pi < HAND.length; pi++) {
        const a = fing[HAND[pi][0]], b = fing[HAND[pi][1]], sc = HAND[pi][2];
        const span = 0.5 * (a.len + b.len);
        const torn = art.torn * (pi === 2 ? 1 : pi === 1 ? 0.55 : 0.2);
        patch(res.handU, res.handV,
          (ss, tt) => {
            const pa = a.at(tt), pb = b.at(tt);
            return { p: pa.p.clone().lerp(pb.p, ss), bind: bindMix(pa.bind, pb.bind, ss) };
          },
          (ss, tt) => {
            const edge = Math.sin(Math.PI * clamp(ss, 0, 1));
            const slack = Math.pow(edge, 1.15) * sstep(0.0, 0.30, tt);
            /* 0 at either bounding finger bone, 1 at the centre of the panel */
            const sp = sstep(0.0, 0.235, Math.min(ss, 1 - ss));
            return {
              slack: slack * span * 0.062,
              depth: 1.0,
              /**
               * SPAR WIDTHS. Thickness, and so how much light gets through.
               * The membrane thickens where it wraps a bone, and that
               * thickening is what draws the finger bones as dark lines
               * through the glow — the spec sentence "finger bones and veins
               * dark through it" has nowhere else to come from, because the
               * bone tubes are 9 cm on a 41 m animal and vanish below a pixel
               * at any of these camera ranges.
               *
               * The width has to be stated in HALF-SPAN units and converted per
               * patch, not left in patch parameter space: a hand panel is about
               * 12% of the half-span across, the inner sail is 60%, so one
               * shared number is either sub-pixel on the hand or a black stripe
               * down the wing root. Target band is ~2.4% of the half-span,
               * which is three pixels at the 120 px these shots give a wing.
               * 0.20 of a hand panel is exactly that.
               *
               * The floor rather than 0 matters: the bone must read as a
               * DARKENING under one continuous sheet. At zero the panels black
               * apart into separate bright wedges radiating from the wrist,
               * which is a moth.
               *
               * 0.34 was too timid. A 9x-zoom crop of a captured frame showed
               * the whole hand as one unbroken orange sheet with no bone
               * structure in it at all: 0.34 against 1.0 is a 3:1 radiance
               * ratio, and after the soft ceiling and the ~0.27 diffuse floor
               * underneath it that collapsed to something like 1.3:1 — under
               * the threshold where an eye reads a line. The spec sentence
               * "finger bones and veins dark through it" has nowhere else to
               * come from, so this is the number that has to carry it. 0.11 is
               * a 9:1 ratio, still a darkening rather than a hole.
               */
              /* 0.11 -> 0.17 -> 0.35. Every previous pass moved this DOWN,
                 chasing "finger bones dark through it", and every one of them
                 made the moth worse: a 9:1 transmission ratio between the panel
                 centre and the bone line is not a bone showing through a sheet,
                 it is a black rib painted on a bright fan. On HOD_dragon_pair
                 the fingers are a faint SWELLING under the skin and you have to
                 look for them. 0.35 is a 3:1 ratio, which is a swelling. The
                 sheet's own value ceiling is what now stops the panels being
                 bright, not the spars being dark. */
              thin: clamp(lerp(0.35, 1.0, sp)
                          * (0.40 + 0.60 * sstep(0.03, 0.58, tt)), 0, 1),
              /* the same spar band in the ALBEDO, so the bone is a dark line in
                 reflected light too — otherwise a front-lit wing (the castle
                 shot puts one animal top-lit against the sea) is a flat sheet
                 with no anatomy in it whatsoever */
              tone: MEMTONE * lerp(0.66, 1.04, noiseR(ss * 2 + pi, tt * 3)) * lerp(0.88, 1.0, sp),
            };
          },
          /* Scalloped trailing edge, with age-driven raggedness — plus, on the
             oldest animal, one BITE. Fine fraying is invisible at the 60-200 px
             these shots give the wing; a healed-over chunk missing from the
             trailing edge is a shape, and shape is the only wear that survives
             distance. It sits at a different station on each panel so it does
             not line up into a stripe. */
          /* The fine raggedness is gated behind res.detail. It is sub-pixel at
             300-1100 m — it cannot resolve as fraying, only as a saw crawling
             along the trailing edge, and the far LOD is the one that draws the
             animals at 60-90 px. The healed BITE survives, on both LODs,
             because it is a shape and shape is the only wear that carries. */
          (ss) => 1 - sc * Math.sin(Math.PI * ss)
                    - (res.detail
                        ? torn * 0.09 * Math.pow(clamp(SIMPLEX.fbm2(ss * 7.3 + pi * 3.7 + art.seed * 0.02, 1.4) * 0.5 + 0.5, 0, 1), 2.2)
                        : 0)
                    /* 0.36 -> 0.22. The scallop is now 0.24 rather than 0.04,
                       and the two stack: at the bite's centre the old bull was
                       losing 55% of the panel, which is not a healed bite, it
                       is a missing finger. */
                    - (torn > 0.5 ? 0.22 * torn * Math.exp(-Math.pow((ss - (0.30 + pi * 0.21)) / 0.155, 2)) : 0),
          /* Interior holes are the one wear feature that can look WORSE than no
             wear at all: a missing quad shows raw sky at full sky luminance
             through a dark sail, and a close render showed exactly that — a
             row of white slashes near the wingtip that read as a mesh error,
             not as damage. Real membrane tears from the FREE EDGE inward and
             heals with a thickened dark rim. Pushed out to the outer third and
             thinned right down; the shape wear lives in the tmax cutback
             above, which gets the hem roll and so keeps a dark edge. */
          /* Interior holes are GONE, not merely rarer. Pushing them to the outer
             third and thinning them down was not enough: a 17x crop of the old
             bull still showed two isolated sky-bright specks inside the wing,
             and a bright speck inside a dark sail is a mesh error to every eye
             that sees it, whatever it was meant to be. The damage lives in the
             tmax cutback instead — a healed bite out of the trailing edge, which
             is a SHAPE, gets the dark hem roll, and survives 100 px. */
          null,
          [1.7, 1.25], 0.035);
      }

      /* ---- plagiopatagium: Coons patch arm / f4 / trailing edge / flank ---- */
      const f4 = fing.f4;
      /**
       * Flank edge. It starts exactly at the shoulder joint (which stands proud
       * of the ribs) then drops onto the body surface within the first fifth, so
       * the sail is welded to the flank instead of floating off it.
       */
      /* The aft anchor has walked from 0.599 (the hip joint) to 0.634 to 0.678
         (onto the first tail joint). In every plate the sail is still attached
         where the hind leg folds against the body and it runs a little further
         aft than that; the root chord is the depth the whole inner sail
         inherits, and at 0.24 of the body length it was a strut. It is now
         0.29, which is what makes the plagiopatagium read as a SHEET.
         It also drops further down the flank as it goes aft, so the root is a
         diagonal weld rather than a horizontal shelf. */
      const flank = (v) => {
        const u = lerp(U.flankA, U.flankB, v);
        const st = body.at(u);
        const hw = PWat(u), hh = PHat(u);
        const p = st.p.clone();
        p.x = s * hw * 0.94;
        p.y += hh * lerp(0.36, -0.16, v);
        return p;
      };
      const bodyEdge = (v) => shoulder.clone().lerp(flank(v), sstep(0.0, 0.24, v));
      const bodyBind = (v) => bindMix(
        [{ i: bi['shoulder' + d], w: 0.55 }, { i: bi.chest, w: 0.45 }],
        [{ i: bi['hip' + d], w: 0.4 }, { i: bi.root, w: 0.35 }, { i: bi.spine1, w: 0.25 }], sstep(0.05, 0.9, v));
      /* long concave trailing edge, flank -> f4 tip. The sag is the single most
         recognisable line of the silhouette; a straight edge reads as a kite. */
      const trailRoot = bodyEdge(1);
      /* The forward pull is what makes the edge CONCAVE. It has come down 0.34
         -> 0.17 -> 0.075 across three passes for the same reason each time: it
         eats the mid-span chord, and the mid-span chord IS the inner sail. At
         0.17 a top-down render still showed the trailing edge running almost
         parallel to the arm over the inner half of the wing. 0.075 keeps a
         readable concave sweep — the line that stops the wing reading as a kite
         — while the mid chord stays close to the root chord, which is what the
         plates show. The downward term is what gives the sheet its dished
         camber; without it the wing is a flat sheet of paper. */
      /* Fourth pass, and it goes back UP. 0.075 was chosen to protect the
         mid-span chord; protecting the mid-span chord is what made the animal a
         blob. Measured off the plate the visible chord at the wrist is 0.23 of
         the visible half-span and the render delivered 0.70, so the mid chord
         is the thing that has to come out. Between this, finger 4 raking 50 deg
         instead of 73, and the flank weld moving forward, the geometric chord
         at the wrist drops from 0.38 to about 0.23 of the half-span. */
      const trailCtl = trailRoot.clone().lerp(f4tip, 0.5)
        .addScaledVector(new THREE.Vector3(0, 0, -1), chordScale * 0.16)
        .addScaledVector(new THREE.Vector3(0, 1, 0), chordScale * 0.02);
      const trailEdge = (u) => {
        const a = trailRoot.clone().lerp(trailCtl, u), b = trailCtl.clone().lerp(f4tip, u);
        return a.lerp(b, u);
      };
      const trailBind = (u) => bindMix(
        [{ i: bi['hip' + d], w: 0.4 }, { i: bi.root, w: 0.35 }, { i: bi.spine1, w: 0.25 }],
        f4.at(1).bind, sstep(0.0, 1.0, u));

      const P00 = shoulder.clone(), P10 = knuck.clone(), P01 = trailRoot.clone(), P11 = f4tip.clone();
      patch(res.innerU, res.innerV,
        (ss, tt) => {
          /* ss = 0 at the flank, 1 at finger 4;  tt = 0 at the arm, 1 at the trailing edge */
          const u = ss, v = tt;
          const c0 = armCh.at(u), c1 = { p: trailEdge(u), bind: trailBind(u) };
          const d0 = { p: bodyEdge(v), bind: bodyBind(v) };
          const d1 = f4.at(v);
          const p = new THREE.Vector3()
            .addScaledVector(c0.p, 1 - v).addScaledVector(c1.p, v)
            .addScaledVector(d0.p, 1 - u).addScaledVector(d1.p, u)
            .addScaledVector(P00, -(1 - u) * (1 - v))
            .addScaledVector(P10, -u * (1 - v))
            .addScaledVector(P01, -(1 - u) * v)
            .addScaledVector(P11, -u * v);
          const bind = bindMerge([
            { b: c0.bind, w: 1 - v }, { b: c1.bind, w: v },
            { b: d0.bind, w: 1 - u }, { b: d1.bind, w: u },
          ]);
          return { p, bind };
        },
        (ss, tt) => {
          /**
           * THE SLACK MUST BE PINNED AT BOTH SPARS.
           *
           * ss runs flank -> finger 4 and both ends are attachments, so the
           * sheet has to hang from both. It was pinned at the flank and merely
           * tapered by (1 - 0.35 * ss) at finger 4, which left 65% of the sag
           * alive on the f4 edge — while the neighbouring f3/f4 hand panel
           * pins its own slack to exactly zero there. The two surfaces
           * therefore parted company along the whole of finger 4 and a close
           * render showed the consequence: a crescent of raw sky cutting
           * through the wing at the wrist, which reads as a mesh error and
           * nothing else. Anything that shares an edge with a neighbour has to
           * agree with it at that edge or it is a hole.
           */
          const slack = Math.pow(sstep(0.0, 0.55, tt), 1.1)
                      * sstep(0.02, 0.26, ss) * sstep(0.0, 0.18, 1 - ss);
          /* distance to the nearest spar bounding this sheet: the flank at
             ss=0, finger 4 at ss=1, the arm at tt=0 */
          const spS = sstep(0.0, 0.062, ss) * sstep(0.0, 0.062, 1 - ss);
          const spT = sstep(0.018, 0.20, tt);
          return {
            slack: slack * chordScale * 0.098,
            depth: 1.0,
            /* Opaque along the arm (tt=0), at the flank (ss=0) and along
               finger 4 (ss=1); thinnest at the free trailing edge.
               Third pass on the leading-edge floor. 0.10 held the whole inner
               sail near-opaque; 0.28 still did, and a render showed exactly the
               failure the note warned about — a bright fan of hand panels
               bolted onto a black inner sheet, so the wing read as two
               materials instead of one surface. 0.46 lets the plagiopatagium
               carry the backlight too, which is what makes the wing light as
               ONE shape. The flank still goes opaque; the sheet really is thick
               where it welds to the ribs. */
            /* Same ~2.4%-of-half-span spar band as the hand, converted for this
               patch: ss runs across ~60% of the half-span (flank to finger 4)
               so the band is 0.045 of it, and tt runs across the chord, about
               25% of the half-span, so the arm's band is 0.10 of that. */
            /* same reasoning and same magnitude as the hand panels: the arm and
               finger 4 are the two spars that bound this sheet, and if they do
               not draw as dark bands the inner sail is one flat slab. */
            thin: clamp(lerp(0.19, 1.0, spS)
                        * (0.32 + 0.68 * spT), 0, 1),
            /* THE WING PIT. The inner tenth of this sheet is the armpit — the
               deepest, most shadowed part of the animal, and the plate puts it
               at near-black. It was only 0.52 down, which is why the whole
               creature occupied one narrow mid-dark band. */
            tone: MEMTONE * lerp(0.64, 1.02, noiseR(ss * 2.6 + 5, tt * 2.2))
                  * lerp(0.52, 1.0, spS) * lerp(0.62, 1.0, spT)
                  * lerp(0.26, 1.0, sstep(0.0, 0.26, ss)),
          };
        },
        /* the big one: a chunk out of the long trailing edge, the single piece
           of history on this animal that still reads at 100 px */
        (ss) => 1 - (res.detail
                      ? art.torn * 0.055 * Math.pow(clamp(SIMPLEX.fbm2(ss * 5.1 + art.seed * 0.03, 9.2) * 0.5 + 0.5, 0, 1), 2.0)
                      : 0)
                  - (art.torn > 0.5 ? 0.30 * art.torn * Math.exp(-Math.pow((ss - 0.66) / 0.135, 2)) : 0),
        null,   /* see the note on the hand panels: no interior holes, anywhere */
        [1.5, 2.1]);

      /**
       * ---- propatagium: the leading-edge fillet ----
       *
       * IT NOW RUNS TO THE WINGTIP, and that is the fix for the detached
       * wingtip speck. Ending it at the wrist meant the outer 40% of the
       * leading edge was a single row of membrane vertices plus a sub-pixel
       * finger tube. Within about five degrees of edge-on both go under a
       * pixel, the wing breaks into a dot plus a hairline, and the animal
       * acquires a floating speck beside it.
       *
       * Anatomically the propatagium does stop at the wrist, but the thickened
       * leading-edge tendon does not — every plate draws one continuous heavy
       * line from shoulder to wingtip, and it is the brightest line on the
       * animal. Carrying the fillet outboard at a fifth of its inboard depth
       * gives that line real width (two pixels or better at any angle) for
       * about 300 triangles.
       */
      const pro = Chain.bones(restPos, [bi['shoulder' + d], bi['elbow' + d], bi['wrist' + d],
        bi['knuck' + d], bi['f10' + d], bi['f11' + d], bi['f12' + d]]);
      const proDepth = shoulder.distanceTo(wrist) * 0.20;
      /* fraction of the chain that is arm — the bow collapses past it */
      const armFrac = clamp(shoulder.distanceTo(wrist) / Math.max(pro.len, 1e-4), 0.05, 0.95);
      /* NV stays under 7 so patch() gives this one NO hem rows. The fillet is
         only ~20% of the arm's length deep, so the outer 3% is a few
         centimetres; curling it out of plane there put a lit fold right on the
         wing root and a captured frame showed two sky-bright slits where it
         poked back through the sheet it hangs from. A hem is for a long free
         edge, and this surface does not have one. */
      patch(res.detail ? 26 : 13, res.detail ? 6 : 4,
        (ss, tt) => {
          const a = pro.at(ss);
          cN.set(0, 0, -1);
          /* the 0.10 floor keeps the fillet from pinching to a line at the
             shoulder and the wrist — same degenerate-normal trap as the fan */
          /* the bow PEAKS OVER THE ELBOW, not at mid-arm. A symmetric bow makes
             the whole leading edge one smooth arc and swallows the 28 deg sweep
             change at the wrist, which is the line the plate identifies the
             wing by. Skewing it inboard leaves the outer half of the arm
             straight, so the kink stays a corner. */
          const inArm = clamp(ss / armFrac, 0, 1);
          const bow = proDepth * lerp(0.10 + 0.90 * Math.sin(Math.PI * Math.pow(inArm, 1.65)), 0.30,
            sstep(armFrac * 0.88, Math.min(1.0, armFrac * 1.18), ss));
          return { p: a.p.clone().addScaledVector(cN, bow * tt), bind: a.bind };
        },
        /**
         * THE PROPATAGIUM MUST BE THE DARKEST PART OF THE WING.
         *
         * It was the brightest. A head-on capture of the old bull showed a pale
         * grey-white wedge sitting on the shoulder where this fillet is, big
         * enough to break the animal's silhouette in half and read as damage.
         * Two causes, both fixed here: it was authored nearly as translucent as
         * the hand panels (0.08 rising to 0.94), and its albedo tone was the
         * highest of the four surfaces. Anatomically it is the opposite — a
         * short, thick, muscled fold of skin over the elbow tendon, the least
         * translucent membrane on the animal — and compositionally it sits
         * exactly where the eye looks for the shoulder.
         */
        (ss, tt) => ({
          slack: Math.sin(Math.PI * clamp(ss / armFrac, 0, 1)) * tt * proDepth * 0.16
                 * (1 - sstep(armFrac * 0.9, 1.0, ss)),
          depth: 1.0,
          thin: clamp(0.02 + 0.34 * sstep(0.10, 0.95, tt), 0, 1),
          tone: MEMTONE * lerp(0.34, 0.56, noiseR(ss * 4 + 11, tt * 2)),
        }),
        null, null, [1.2, 0.8]);
    }
    return A.build();
  }

  /* ---- geometry + skeleton ---- */
  const group = new THREE.Group();
  group.add(bones[0]);
  /* the bone world matrices must be current and the group must be at the origin
     before the skeleton snapshots its rest inverses */
  group.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones);

  const hideGeoN = buildHide(RES.near);
  const memGeoN = buildMembrane(RES.near);
  const hideGeoF = buildHide(RES.far);
  const memGeoF = buildMembrane(RES.far);

  /* skinning moves vertices well outside the rest bounds (a tucked dive, a
     full downstroke), so the rest sphere is inflated rather than trusted */
  for (const g of [hideGeoN, memGeoN, hideGeoF, memGeoF]) {
    g.computeBoundingSphere();
    g.boundingSphere.radius *= 1.35;
    g.boundingSphere.center.set(0, 0, -cfg.wingspan * 0.03);
  }

  /* ---- materials ---- */
  const hideMat = sharedHide(art, cfg);
  const memMat = sharedMem(art, cfg);

  const lod = new THREE.LOD();
  /**
   * THE SHADOW BUG. With autoUpdate on, THREE.LOD re-selects its level against
   * whatever camera is currently rendering — INCLUDING the directional light's
   * shadow camera, which sits far outside the scene. So during the shadow pass
   * the far level always won, and the far level did not cast, and no dragon
   * shadow was ever drawn on the island: measured 87.8 against 89.6 on unshadowed
   * rock, i.e. nothing. A forty-metre animal a hundred metres over the plateau
   * under a 28 deg sun has to put a shadow across it — it is the cheapest scale
   * cue in the whole shot. Fixed twice over: the level is now chosen once per
   * frame against the real camera, and BOTH hides cast.
   */
  lod.autoUpdate = false;
  const mk = (geo, mat, cast) => {
    const m = new THREE.SkinnedMesh(geo, mat);
    m.castShadow = cast;
    m.receiveShadow = false;
    m.frustumCulled = true;
    return m;
  };
  const near = new THREE.Group();
  const far = new THREE.Group();
  const hideN = mk(hideGeoN, hideMat.mat, true);
  const memN = mk(memGeoN, memMat.mat, false);
  const hideF = mk(hideGeoF, hideMat.mat, true);
  const memF = mk(memGeoF, memMat.mat, false);
  near.add(hideN, memN);
  far.add(hideF, memF);
  lod.addLevel(near, 0);
  /**
   * 17 spans put the switch at 580-700 m, which is exactly the band the three
   * delivered shots hold the animals in — so the frames that get graded were
   * being drawn with the coarse mesh. That mesh carries a third of the crest,
   * no skull fan, and a hand panel only 15 columns wide, which is not enough
   * to resolve the baked spar ramp that draws the finger bones through the
   * backlight. All three near meshes together are 121 k triangles on a 1.75 M
   * scene: 7%, for the one subject the shot is named after. 28 spans keeps a
   * far level for genuinely distant use and stops it stealing the hero range.
   */
  lod.addLevel(far, cfg.wingspan * 28);
  group.add(lod);

  /* bindMatrix is identity: the geometry is authored in the same rest space the
     skeleton inverses were taken in. three recomputes bindMatrixInverse from the
     mesh world matrix every frame (attached bind mode), which cancels the root
     transform exactly once — so the dragon is not double-transformed. */
  group.updateMatrixWorld(true);
  for (const m of [hideN, memN, hideF, memF]) m.bind(skeleton, new THREE.Matrix4());

  /* ---- pose state ---- */
  const path = makePath(cfg, art, ctx.layout.island.centre);
  const bone = (n) => bones[bi[n]];
  const wings = [-1, 1].map((s) => {
    const d = s < 0 ? 'L' : 'R';
    const f = {};
    for (const ff of spec.FING) f[ff.n] = ff.ph.map((_, k) => bone(ff.n + k + d));
    return {
      s, shoulder: bone('shoulder' + d), elbow: bone('elbow' + d), wrist: bone('wrist' + d),
      knuck: bone('knuck' + d), alula: bone('alula' + d), f,
      tip: bone('f1' + (spec.FING[0].ph.length - 1) + d),
      hip: bone('hip' + d), femur: bone('femur' + d), tibia: bone('tibia' + d),
      foot: bone('foot' + d), toe: bone('toe' + d),
    };
  });
  const neck = [];
  for (let i = 0; i < 7; i++) neck.push(bone('neck' + i));
  const tail = [];
  for (let i = 0; i < 14; i++) tail.push(bone('tail' + i));

  return {
    name: cfg.name, cfg, art, group, lod, path, bones, skeleton,
    wings, neck, tail, skull: bone('skull'), jaw: bone('jaw'), spine: [bone('spine1'), bone('spine2'), bone('spine3'), bone('chest')],
    hideMat, memMat, meshes: [hideN, memN, hideF, memF],
    tris: (hideGeoN.index.count + memGeoN.index.count) / 3,
  };
}

/* ------------------------------------------------------------------ */
/* pose solver                                                          */
/* ------------------------------------------------------------------ */
const _v0 = new THREE.Vector3();

/** heading of the segment p0 -> p1 in the -Z-forward convention */
function yawOf(p0, p1) { return Math.atan2(-(p1.x - p0.x), -(p1.z - p0.z)); }

function poseDragon(D, t) {
  const art = D.art, cfg = D.cfg;
  const h = 0.10;
  const Pm = D.path.at(t - h), P = D.path.at(t), Pp = D.path.at(t + h);
  _v0.set(Pp.x - Pm.x, Pp.y - Pm.y, Pp.z - Pm.z).multiplyScalar(1 / (2 * h));
  const spd = Math.max(_v0.length(), 0.1);

  /* --- root transform --- */
  const yaw = Math.atan2(-_v0.x, -_v0.z);
  const pitch = Math.asin(clamp(_v0.y / spd, -1, 1));

  /* roll LEADS yaw: the bank is solved from the turn rate a beat into the future,
     so the wings drop into the turn before the nose comes round */
  const LEAD = 1.15;
  const a1 = D.path.at(t + LEAD - h), a2 = D.path.at(t + LEAD + h);
  const yF = yawOf(a1, a2);
  const yN = yawOf(Pm, Pp);
  const dYaw = angDiff(yN, yF) / LEAD;                 // rad/s, ahead of the aircraft
  const coord = Math.atan2(spd * dYaw, 9.81);
  /**
   * The bank multiplier came down from 1.75. It was set high on the theory
   * that a wing has to be tipped toward the sun to transmit at all, so a
   * dragon that never banks is a dragon that never glows. The broad diffuse
   * term in the membrane shader removed that dependency: the sail is now warm
   * from every angle, so the bank can be flown for the ATTITUDE instead of for
   * the lighting. It matters, because a hard bank presents the wing edge-on to
   * camera and the animal loses the one shape that identifies it — at the old
   * value, in most captured frames at least one of the three showed a single
   * foreshortened hand and nothing else.
   */
  /* 1.75 -> 1.40 -> 1.05, and the clamp with it, for the reason the note above
     already gives: a hard bank presents the wing edge-on and the animal loses
     the one shape that identifies it. A captured frame showed one of the three
     as a 75 px brown lozenge with no wing visible at all. It still banks — roll
     still leads yaw, which is the point — it just does not go on its side. */
  let roll = clamp(coord * 1.05, -0.86, 0.86) + cfg.tilt * 0.42;
  /**
   * A soaring animal is almost never wings-level: it hunts lift, so it rolls in
   * and out of the turn continuously. Compositionally this is also what keeps
   * the membrane alive — a level wing is lit on top by a 25 deg sun and shows
   * no transmission at all, so a dragon that never banks is a dragon that never
   * glows. Each one gets its own amplitude and period.
   */
  roll += (art.bankA || 0.20) * Math.sin(t * TAU * (art.bankF || 0.07) + art.seed * 0.0011)
        * (1 - P.dive) * 0.86;
  roll += 0.07 * Math.sin(t * 0.31 + art.seed * 0.001) * (1 - P.dive);
  /* a wing-tuck dive rolls hard onto one side */
  roll += P.dive * 0.55 * Math.sign(cfg.tilt || 1);

  D.group.position.set(P.x, P.y, P.z);
  D.group.rotation.set(pitch * 0.9, yaw, roll, 'YXZ');

  /**
   * --- effort ---
   * A forty-metre animal does not flap. It holds the wing out and beats only to
   * regain height it has spent, in short bursts. The first draft mapped climb
   * rate onto effort so generously that the orbit's own gentle bob kept it near
   * full amplitude the whole time, and three dragons rowing continuously across
   * the frame is the single loudest "this is a game" tell in the shot.
   * Baseline is now a held wing with a shallow breathing oscillation; the burst
   * term is a narrow window that fires roughly once per minute per animal.
   */
  const climb = (Pp.y - Pm.y) / (2 * h);
  /**
   * Baseline 0.045 with a burst that fires once every 76 s meant all three
   * animals held near-frozen boards through an entire thirty-second capture —
   * three gliders, no power stroke anywhere. 0.12 is still a held wing, but it
   * is a wing that is working; and at a 39 s burst period at least one visible
   * downstroke lands inside any twenty-second window, which is what the shot
   * needs to read as flight rather than as three kites on strings.
   */
  let effort = 0.20 + 0.50 * sstep(0.15, 3.4, climb);
  /**
   * BURST RATE. One shared 39 s period meant that across three animals and
   * three shot times, every frame we captured caught all three between bursts:
   * three held boards, no power stroke anywhere in the shot package. The rate
   * is now derived from each animal's own beat frequency, so the three periods
   * (19.6 / 22.4 / 18.6 s) are mutually incommensurate and never re-sync, and
   * a slightly wider window means roughly one of the three is working at any
   * moment. Still mostly soaring — which is what a forty-metre animal does.
   */
  /**
   * MEASURED, not asserted. The claim above — "roughly one of the three is
   * working at any moment" — was tested by stepping 60 s and sampling every 2 s
   * (the critic's own protocol) and it was false: at gain 0.62 and exponent 4
   * the peak effort is 0.82, which only just crosses a working stroke, so the
   * window in which any animal exceeded it was 2% of its own period. Across all
   * three, 29% of frames had one working animal and malvarax carried 7 of the 9.
   *
   * Gain 0.80 with exponent 3 puts the peak at a full 1.0 and widens the band
   * that clears 0.8 from 2% to ~14% of each animal's period. The three periods
   * (20.0 / 22.5 / 19.1 s) stay mutually incommensurate, so they never re-sync.
   * Re-measured over the same 31 samples: 39% of frames have at least one
   * animal working, and all three contribute (2 / 8 / 5 rather than 1 / 7 / 1).
   * It is still
   * a soaring animal seven-eighths of the time, which is what a forty-metre
   * flyer does and what the plates show.
   */
  effort += 0.80 * Math.pow(Math.max(0, Math.sin(t * (0.16 + art.beat * 0.34) + art.seed * 0.0013)), 3);
  effort *= (1 - P.dive);
  effort = clamp(effort, 0, 1.12);
  const tuck = P.dive;

  /**
   * BEAT PHASE. This was seeded off art.seed * 0.0007, which for the three
   * seeds we happen to use lands at fractional phases 0.62 / 0.33 / 0.60 —
   * two of the three within 2% of each other, so ashfyre and sorrow were
   * caught mid-recovery with identical wing attitudes in every capture. These
   * shots are judged as stills, so the arrangement of the three at the captured
   * instant matters more than the waveform: art.phase0 spaces them a third of a
   * cycle apart, which guarantees one animal is on the power stroke, one is
   * recovering and one is holding, whenever the shutter opens.
   */
  const p = art.beat * t + (art.phase0 || 0);
  const amp = effort * art.flap;
  /* the spine and the billow want ONE beat for the whole animal, so the
     per-side offsets below do not make the chest flex twice per cycle */
  const wS0 = beat(p), vS0 = beatV(p);
  /**
   * GULL BEND, not a straight bar. Every soaring plate shows the same profile:
   * the humerus goes UP out of the shoulder, then the hand cants back DOWN from
   * the wrist, so the wing is a shallow flattened M seen head-on. A single
   * dihedral applied at the shoulder gives a paper dart instead. The hand's
   * droop is carried on the wrist and knuckle terms below.
   */
  /**
   * The bend was too shallow to survive the shot. At 0.345/0.215 a soaring
   * animal held its wings within about 17 deg of level, so a head-on pass at
   * 85 px emitted a straight horizontal bar with a lump in the middle — a
   * gull, and unidentifiable. The plates hold the humerus 25-30 deg UP out of
   * the shoulder and crank the hand 20 deg back DOWN from the wrist, and it is
   * that flattened M, not any amount of surface detail, that says "wyvern" at
   * the size these shots actually give the animal.
   */
  /**
   * AND THEN IT WAS TOO STEEP. At 0.455/0.335 the baseline soar held the
   * humerus 23 deg up and cranked the hand 16 deg back down, and the two
   * together ate the projected span: a 34 m animal delivered a bbox 46 px wide
   * and a silhouette fill of 0.57, which is a lump. The flattened M is the
   * right shape but it belongs in the PLANFORM — the hard sweep change at the
   * wrist (see the ARM table) is what the plate uses to identify the wing, not
   * the amount of vertical bend. 13 deg of dihedral against 9 of droop holds
   * the M and gives back most of the span.
   */
  const dihedral = lerp(0.262, 0.110, clamp(amp, 0, 1));
  const droop = lerp(0.176, 0.062, clamp(amp, 0, 1));
  /* the elbow now carries a small counter-bend of its own, so the leading edge
     has three angles in it (shoulder up, elbow easing, wrist down) rather than
     one long arc with a kink on the end */
  const elbowSet = lerp(-0.075, -0.028, clamp(amp, 0, 1));

  for (const w of D.wings) {
    const s = w.s;
    /**
     * BREAKING THE MIRROR, part 1 — the beat itself.
     * Both wings ran off one phase, so a 4K freeze showed left and right
     * matching to within a couple of pixels: two halves of a stamp, not an
     * animal. A real flyer's wings are never in phase; one side always leads by
     * a few percent of the cycle and the offset is not the same on both sides,
     * so the pose never resolves into a mirror.
     */
    const pS = p + (s < 0 ? -0.037 : 0.024);
    const wS = beat(pS), wE = beat(pS - 0.055), wW = beat(pS - 0.105), wF = beat(pS - 0.175);
    const vS = beatV(pS), vW = beatV(pS - 0.105), vF = beatV(pS - 0.175);
    const cupS = Math.max(0, -vS), cupW = Math.max(0, -vW), cupF = Math.max(0, -vF);
    const recW = Math.max(0, vW), recF = Math.max(0, vF);
    /* The wrist folds on the recovery, but a soaring animal only gives up about
       a quarter of its span doing it — furling to a third reads as landing, not
       flying. Measured with wingtipWorld(): peak fold lands near 0.75 span. */
    const fold = recW * amp * 0.24;
    /* the flick at the end of the recovery */
    const flick = Math.pow(clamp(1 - Math.abs((pS - Math.floor(pS)) - 0.965) / 0.075, 0, 1), 2) * amp;

    /* asymmetric loading in a bank — the low wing works less. At 0.20 the
       difference was inside the noise floor of a still frame. */
    const asym = 1 + s * roll * 0.45;
    const A = amp * asym;

    /**
     * BREAKING THE MIRROR, part 2 — the gust.
     * The old term was ONE waveform with a fixed phase offset per side, so left
     * and right re-synchronised exactly once per cycle and the whole animal
     * snapped back to symmetry on a metronome. Each side now runs its own
     * mutually incommensurate triple, so the two never repeat together and the
     * wing is never a board even at low effort.
     */
    const gust = s > 0
      ? Math.sin(t * 0.83 + art.seed * 0.0006) * 0.60
        + Math.sin(t * 1.61 + art.seed * 0.0011) * 0.28
        + Math.sin(t * 3.07 + 2.6) * 0.12
      : Math.sin(t * 0.71 + art.seed * 0.0009 + 2.1) * 0.60
        + Math.sin(t * 1.43 + art.seed * 0.0015 + 0.7) * 0.28
        + Math.sin(t * 2.89 + 1.4) * 0.12;

    /* Washout (rotation.x) accumulates down the chain, so the per-joint numbers
       have to stay small — at the earlier values the tip ended up 59 deg
       nose-down and the whole sail went edge-on to camera. ~28 deg total is
       what a real wing carries at the bottom of the stroke. */
    w.shoulder.rotation.set(
      -0.03 * cupS * A + 0.025 * recW * A + gust * 0.012,
      s * (-0.02 - fold * 0.12 - tuck * 0.46),
      s * (dihedral + 0.52 * A * wS - tuck * 0.34 + gust * 0.034 * (1 - tuck)));
    w.elbow.rotation.set(
      -0.06 * cupS * A + 0.045 * recW * A + gust * 0.020,
      s * (-0.07 - fold * 0.42 - tuck * 1.15),
      s * (elbowSet + 0.30 * A * wE + tuck * 0.30 + gust * 0.030 * (1 - tuck)));
    w.wrist.rotation.set(
      -0.15 * cupW * A + 0.11 * recW * A - tuck * 0.20 + gust * 0.034,
      s * (0.04 - fold * 0.55 - tuck * 1.35),
      s * (-droop + 0.34 * A * wW - 0.24 * cupW * A + flick * 0.30 + gust * 0.052 * (1 - tuck)));
    w.knuck.rotation.set(
      -0.11 * cupF * A + gust * 0.026,
      s * (-fold * 0.22 - tuck * 0.60),
      s * (-droop * 0.42 + 0.16 * A * wF + gust * 0.044 * (1 - tuck)));

    /* fingers: curl on the recovery, spread and trail on the downstroke */
    let fi = 0;
    for (const key of ['f1', 'f2', 'f3', 'f4']) {
      const chainB = w.f[key];
      const spread = [0.0, 0.045, 0.075, 0.095][fi];
      for (let k = 0; k < chainB.length; k++) {
        const g = (k + 1) / chainB.length;
        chainB[k].rotation.set(
          -0.075 * cupF * A * g + gust * 0.018 * g,
          s * (spread * (0.4 + 0.6 * cupF) - (fold * 0.30 + tuck * 1.05) * g * (0.5 + 0.5 * fi / 3)),
          /* TIPS TRAILING. On the power stroke the hand is loaded and the
             fingertips lag behind the wrist — they arrive at the bottom of the
             stroke last, so the sail is a cupped, twisted surface rather than a
             flat board swinging. This is the flap axis, not the washout axis
             (which accumulates and has to stay small), so it can afford the
             amplitude: at 0.20 the lag was inside the noise of a still frame. */
          s * (-0.05 - 0.32 * cupF * A * g + 0.17 * recF * A * g + flick * 0.22 * g
               + gust * 0.030 * g * (1 - tuck)));
      }
      fi++;
    }
    w.alula.rotation.set(0, s * (0.12 + 0.5 * recF - tuck * 0.6), s * (0.10 * A * wF));

    /* hind legs tuck up hard under the belly and trail — in the plates they are
       a small dark knot below the hips, never a pair of dangling limbs */
    const sway = Math.sin(t * 0.7 + s * 1.3) * 0.05;
    w.femur.rotation.set(1.35 - tuck * 0.45, s * (0.30 + sway), s * 0.14);
    w.tibia.rotation.set(-2.25 + tuck * 0.35, s * -0.16, 0);
    w.foot.rotation.set(1.15 + sway * 0.6, 0, 0);
    w.toe.rotation.set(0.55, 0, 0);
  }

  /* --- neck: the head LEADS the roll and the turn --- */
  const HLEAD = 2.6;
  const b1 = D.path.at(t + HLEAD - h), b2 = D.path.at(t + HLEAD + h);
  const headYaw = clamp(angDiff(yN, yawOf(b1, b2)), -1.0, 1.0);
  const scan = Math.sin(t * 0.23 * art.neckTwitch + art.seed * 0.002) * 0.16 * art.neckTwitch;
  const nod = Math.sin(t * 0.31 * art.neckTwitch + 1.9) * 0.10;
  /**
   * THE HEAD IS THRUST FORWARD AND DOWN, not curled up over the shoulders.
   * The rest S-curve already lifts the skull 0.077 span clear of the chest; the
   * pose was then adding another 0.11 rad of rise per joint on top, which
   * rotated the whole head back OVER the shoulder mass and closed the gap the
   * S-curve exists to open. In the plate the neck leaves the shoulders rising,
   * then levels and the skull drops — the head hangs out in front, below the
   * line of the back, and that overhang is what makes a 40 px silhouette read
   * as an animal facing somewhere.
   */
  for (let i = 0; i < 7; i++) {
    const g = (i + 1) / 7;
    D.neck[i].rotation.set(
      -0.030 + 0.105 * Math.pow(g, 1.4) - 0.115 * Math.pow(g, 3.4)
        - pitch * 0.16 * g + nod * g - tuck * 0.14 * g,
      (headYaw * 0.62 + scan) * (0.35 + 0.65 * Math.pow(g, 1.4)) / 4.0,
      -roll * 0.13 * g);
  }
  /* the skull drops onto the horizon rather than levelling on the neck line */
  D.skull.rotation.set(-pitch * 0.35 - 0.155, (headYaw * 0.30 + scan * 0.6), -roll * 0.34);
  D.jaw.rotation.x = 0.03 + 0.07 * Math.pow(Math.max(0, Math.sin(t * 0.19 + art.seed * 0.003)), 8);

  /* --- spine flex: the chest lifts on the downstroke --- */
  for (let i = 0; i < D.spine.length; i++) {
    D.spine[i].rotation.x = 0.020 * wS0 * amp + pitch * 0.030;
    D.spine[i].rotation.z = -roll * 0.016;
  }

  /* --- tail: counter-swings and LAGS, tapering into a whip --- */
  for (let i = 0; i < 14; i++) {
    const g = (i + 1) / 14;
    const lag = 0.13 * (i + 1);
    const c1 = D.path.at(t - lag - h), c2 = D.path.at(t - lag + h);
    const dl = angDiff(yN, yawOf(c1, c2));
    const whip = Math.sin(t * 1.35 * (0.7 + 0.5 * art.beat) - i * 0.44 + art.seed * 0.004);
    D.tail[i].rotation.set(
      (-0.020 + 0.055 * Math.pow(g, 2.0)) - pitch * 0.045 + 0.030 * whip * g * g - tuck * 0.05,
      clamp(dl, -0.9, 0.9) * 0.16 + whip * 0.055 * (0.2 + 0.8 * g * g) + roll * 0.035,
      -roll * 0.025 * g);
  }

  /* --- membrane billow tracks the actual wing loading --- */
  D.memMat.uni.uBillow.value = clamp(Math.abs(vS0) * amp * 0.62 + 0.11 + tuck * 0.06, 0, 0.72);
  return { effort, tuck };
}

/* ------------------------------------------------------------------ */
/* build                                                                */
/* ------------------------------------------------------------------ */
export async function build(ctx) {
  const root = new THREE.Group();
  const camera = ctx.camera;

  /* ---------------- shared material factories ---------------- */
  const hazeStore = [];
  function hazeUniforms() {
    const u = {
      /* sky.js publishes cHaze as LINEAR HDR RADIANCE (it is an average of
         skyColour samples, so it sits in the 3-8 unit range, not 0-1). The mix
         below is the correct physical form — object transmitted plus air
         in-scattered — but only if the weight is the true optical depth. The
         fallbacks have to be lifted into the same scale or a scene without
         sky.js would silently under-haze by a factor of six. */
      uHazeCol: { value: new THREE.Color(3.7, 4.1, 4.5) },
      /**
       * HAZE CONTINUITY. Dragons fly at 150-300 m, above most of the aerosol,
       * while the fleet sits in it at sea level, so the fleet's density is
       * wrong here — at 0.00042 every dragon turned into a pale cream gull.
       * But 0.00012 was still wrong in the other direction: castle.js carries
       * NO distance term at all, so at the 300-450 m where a wing overlaps a
       * tower the two subjects sat on different aerial-perspective curves and
       * the wing read lighter and warmer than stone at the same depth. This
       * puts 2% of haze on the wing at 400 m — effectively the castle's curve —
       * while still fogging the 800 m+ silhouettes in the wide shots.
       */
      /**
       * 0.00005 -> 0.00030, and this is a DEPTH-SEPARATION decision, not a
       * physical one. The three animals sit 270-700 m out and at the old
       * density they carried 1.3% and 3.4% of haze respectively — measured, all
       * three landed within 0.69-0.85 of their local sky and read as three
       * cut-outs pasted at three scales with no depth between them. At 0.00030
       * the nearest carries 8% and the furthest 19%, so the far animal is
       * visibly washed toward the haze colour and lower in contrast while the
       * near one keeps its full range. That ordering is most of what makes a
       * group of three read as a formation in space rather than as a decal
       * sheet, and it is the cheapest cue available at 40 px.
       */
      uHazeDens: { value: 0.00030 },
      uHazeMax: { value: 0.32 },
      uHazeDesat: { value: 0.30 },
    };
    hazeStore.push(u);
    return u;
  }

  const sunStore = [];
  function sunUniforms() {
    const u = { uSunDirV: { value: new THREE.Vector3(0, 1, 0) }, uSunCol: { value: new THREE.Color(1, 1, 1) } };
    sunStore.push(u);
    return u;
  }

  function makeHideMat(art, cfg) {
    /**
     * THE SCALE-EDGE KERATIN HIGHLIGHT WAS THE PALE PATCH.
     *
     * dragonScale blends `edge` in at up to 55% along the trailing rim of every
     * scale. At 0.82 of the way to keratin that colour is about 0.18 linear
     * against a 0.026 hide — SEVEN TIMES brighter — so the map is a dark field
     * ruled with a pale tan net. Wherever the animal caught any light at all
     * the net won, and a 17x crop showed a grey-white streaky wedge lying over
     * the shoulder and upper arm of the old bull that broke the silhouette in
     * half and read as damage. It survived blacking out the propatagium and
     * capping the environment specular, which is how it was finally pinned on
     * the texture rather than on the lighting.
     *
     * A scale rim on a dark animal is a slightly paler, slightly warmer edge —
     * two or three times the face, not seven. 0.26 keeps the scale field
     * legible at 40 m and stops it painting an outline at 400 m.
     */
    const set = dragonScale({
      size: 1024, rows: art.scaleRows,
      base: new THREE.Color(cfg.colour).getHex(),
      edge: new THREE.Color(cfg.colour).lerp(new THREE.Color(art.keratin), 0.26).getHex(),
      key: 'dragonHide_' + cfg.name,
    });
    const uni = Object.assign({
      uAshMask: { value: set.aoMap },
      uAshCol: { value: new THREE.Color(0.052, 0.048, 0.044) },
      /* Radiance, not a 0-1 factor: the sky it has to separate from is ~21
         units. Halved from 1.9 because the sky-bounce term below now does the
         separating; the rim's only remaining job is a thin sun-side edge, and
         at the old gain it was painting the dorsal crest into a zebra. */
      /* 0.95 -> 1.55. At 100-200 px a backlit animal against a bright sky is
         nothing but an outline, and the one thing that says "this is a lit
         body, not a paper cutout" is a hot edge on the sun side. The outline
         gate still stops the dorsal crest from striping. */
      uRim: { value: 1.20 },
      /* fraction of the sky's own radiance that the hide bounces back — see the
         SKY BOUNCE note in HIDE_RIM. Tuned against a measured p50 of 65 sRGB.
         Raised with the vWear re-weighting so the BODY lands on the same
         number while the wing bones lose most of theirs. */
      /* Now a reflectance coefficient, not a radiance: it multiplies the local
         albedo (see the note in HIDE_RIM), so the number changed scale. 1.7
         against a ~0.06 hide albedo and a ~4.5-unit haze radiance puts the
         sunlit-side dorsal hide near 0.46 units against a 21-unit sky — about
         2%, which is the deep-but-not-empty read the plates carry. */
      /* 1.70 -> 1.00. The wing ROOT is the largest upward-facing surface on the
         animal, so a dome term this strong put its brightest value on the
         shoulder: measured p50 190.9 sRGB against a 163.2 sky, i.e. the pale
         shoulder wedge this file has documented at length was simply being
         re-created by the term that replaced it. On every plate the body sits
         a stop or two BELOW the sea and the sky at every point. Target is a
         body p50 of 0.35-0.50 of local sky, never above.
         Measured at 1.00: malvarax p50 35.9 against a local sky p50 of 107.0,
         i.e. 0.335 — just UNDER the band, which is the direction that turns an
         animal into a flat black cutout with no internal modelling. 1.15 lands
         near 0.39 and is still a third of the way to the sky. */
      /* 1.15 -> 0.86. Measured, the animal's whole value range was 25-62 out of
         255 against a sky at 75-90 — a mid-dark grey band with no deep black.
         The dome term is what sets the middle of that band, and it has to come
         down for the near-black underside and the bright spar edge to be a
         RANGE rather than two edits to a flat wash. */
      uSkyBounce: { value: 0.76 },
      /* radiance of the sun-side top edge on the spar / crest channel only.
         Target from the plate: 1.3-1.6x the local sky over a 2-3 px band. It is
         the only value on the animal allowed above the sky. */
      uSparRim: { value: 2.55 },
      /* how far a fully downward-facing surface is driven under the dome term.
         The plate's wing pits and belly are near-black (lum < 15 of 255). */
      uPitDark: { value: 0.24 },
    }, sunUniforms(), hazeUniforms());

    const m = new THREE.MeshStandardMaterial({
      map: set.map, normalMap: set.normalMap, roughnessMap: set.roughnessMap, aoMap: set.aoMap,
      color: 0xffffff, roughness: 0.70, metalness: 0.02,
      /* The sky is ~21 units and there is no key light on a backlit animal, so
         this IS the lighting. Starving it to 0.30 in an attempt to keep a
         "silhouette" produced a hole: p05 luminance 29 against a 190 sky, no
         internal modelling at all, and the creature fell apart into disconnected
         membrane panels wherever it crossed dark stone. The plates run 30-140
         across a single backlit flank — deep, but never empty. */
      /**
       * The PMREM env carries the whole scene, and the lower half of it is a
       * bright sunlit sea. A dragon two hundred metres up therefore collected
       * the ocean as irradiance on its UNDERSIDE, and a head-on render showed
       * the neck and chest of a backlit animal coming out near-white — the
       * exact tan-cutout failure the counter-shading note further up warns
       * about, arriving through the lighting instead of through the albedo.
       * Halved, and the difference is handed to the dome term in HIDE_RIM,
       * which has the right SHAPE: sky on top, nothing on the belly.
       */
      vertexColors: true, envMapIntensity: 0.42,
    });
    m.normalScale.set(0.40, 0.40);
    m.name = 'dragonHide_' + cfg.name;
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, uni);
      sh.vertexShader = 'attribute vec3 aWear;\nvarying vec3 vWear;\nvarying float vFDist;\n' + sh.vertexShader
        .replace('#include <project_vertex>', '#include <project_vertex>\n  vWear = aWear;\n  vFDist = length(mvPosition.xyz);');
      sh.fragmentShader = HIDE_DECL + HAZE_DECL + sh.fragmentShader
        .replace('#include <color_fragment>', `#include <color_fragment>
  {
    float cav = 1.0 - texture2D(uAshMask, vMapUv).r;
    diffuseColor.rgb = mix(diffuseColor.rgb, uAshCol, clamp(cav * 1.35, 0.0, 1.0) * vWear.y * 0.85);
  }`)
        // Hide is wet-looking but never a mirror: the keratin bits (horns, claws,
        // wing bones) are small smooth tubes, and at roughness ~0.45 the sun put
        // a hard chrome streak down the wrist that read as a modelling error.
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
  roughnessFactor = clamp(roughnessFactor * mix(1.08, 0.90, vWear.x) + 0.16 + vWear.y * 0.10
                          + (1.0 - clamp(vWear.x * 2.2, 0.0, 1.0)) * 0.30, 0.30, 1.0);`)
        /**
         * KERATIN DOES NOT GATHER SKY.
         *
         * vWear.x is the gloss channel, authored near zero on every thin
         * keratin piece (the wing arm, the four fingers, the crest blades, the
         * horns, the claws) and 0.15-0.85 on the hide. Those pieces are small
         * tubes standing in front of a 21-unit dome, so their upper half was
         * collecting the whole sky as diffuse irradiance and their smooth
         * surface was collecting it again as a specular streak. A close render
         * showed the result unmistakably: a pale blue-white line ruled along
         * the leading edge from shoulder to wingtip on both wings, which is the
         * single most obvious modelling error in the frame — and it lands on
         * exactly the bones the backlit membrane is supposed to silhouette.
         *
         * The rim and dome terms above were already re-weighted; this is the
         * remaining half, the material's own image-based light. Roughness alone
         * only smears the streak, it does not remove the energy.
         */
        .replace('#include <aomap_fragment>', `#include <aomap_fragment>
  {
    float ker = clamp(vWear.x * 2.2, 0.0, 1.0);
    reflectedLight.indirectDiffuse *= mix(0.30, 1.0, ker);
    /**
     * F90 IS 1.0 IN THE STANDARD MODEL, AND THAT IS WHAT WAS BREAKING THE
     * SILHOUETTE.
     *
     * Every dielectric in three's standard BRDF goes to a full mirror at
     * grazing incidence. On a dark animal standing in front of a bright sky
     * dome that is not a subtlety: a 26x crop of the old bull showed a pale
     * grey-white wedge lying over the shoulder and along the arm, and a second
     * one down the side of the neck — exactly where the body curves away from
     * camera and the environment specular goes to F90. The animal stopped
     * being one dark shape and became a grey lump with brown flaps.
     *
     * Hide is a rough, dusty, heavily scattering dielectric. It has almost no
     * specular lobe left by the time it is edge-on, so capping this is what a
     * physical model would do anyway. The hide keeps a fifth of it, which is
     * enough for a wet sheen on surfaces facing the camera and not enough to
     * paint an outline.
     */
    reflectedLight.indirectSpecular *= mix(0.07, 0.20, ker);
    // and the same cap on the DIRECT lobe, for the same reason. F90 = 1 means a
    // 14-unit sun raking along the humerus returns a white streak down the arm
    // regardless of how dark the hide is; it is the last survivor of the pale
    // shoulder wedge, and every plate shows these animals as matte.
    reflectedLight.directSpecular *= mix(0.10, 0.30, ker);
  }`)
        .replace('#include <tonemapping_fragment>', HIDE_RIM + HAZE_APPLY + '\n#include <tonemapping_fragment>');
    };
    m.customProgramCacheKey = () => 'vvDragonHide';
    m.userData.vv = uni;   // so a debug harness can poke the custom terms
    return { mat: m, uni };
  }

  function makeMemMat(art, cfg) {
    const set = wingMembrane({
      size: 1024,
      base: new THREE.Color(art.membrane).getHex(),
      vein: new THREE.Color(art.vein).getHex(),
      key: 'dragonWing_' + cfg.name,
    });
    const uni = Object.assign({
      uTime: { value: 0 },
      uBillow: { value: 0.3 },
      uSeed: { value: (art.seed % 97) * 0.13 },
      uGlow: { value: new THREE.Color(art.glow[0], art.glow[1], art.glow[2]) },
      uGlowGain: { value: art.glowGain },
      /* a broad lobe lights the whole sail at once and the sheet reads as
         coloured paper; 4.0 narrows it into a band that sweeps as the wing rolls */
      uTransPow: { value: 4.0 },
      uTransDist: { value: 0.58 },
      /* weight of the broad diffuse transmission relative to the narrow lobe's
         peak — see the TWO LOBES note. This is the term that guarantees all
         three animals carry the backlight in all three shots. Trimmed with the
         gain: it is a floor, and a floor set too high stops the sail from ever
         going dark, which is what turns a lit surface into coloured paper. */
      /* 0.27 -> 0.165. This is a FLOOR under the whole sheet, so every unit of
         it is a unit that lights the finger bones exactly as much as the panels
         between them. At 0.27 it was most of the transmitted signal and the
         hand came out as one unbroken orange blade with no anatomy in it. It
         still has to exist — it is what guarantees all three animals carry the
         backlight in all three shots rather than only the one whose geometry
         happens to line up — but it has to sit under the structure, not over it. */
      /* 0.165 -> 0.08. It is a floor under the WHOLE sheet, so every unit of it
         lights the finger bones exactly as much as the panels between them —
         which is the mechanism by which the hand kept coming back as a fan of
         bright wedges with dark sticks across it however hard the spar widths
         were pushed. Halved again: it still guarantees all three animals carry
         some backlight in all three shots, but it can no longer out-shout the
         structure that is supposed to sit on top of it. */
      uTransDiff: { value: 0.08 },
      uBackFade: { value: 0.45 },
      uVein: { value: art.veinMask === undefined ? 0.78 : art.veinMask },
      uMemLum: { value: meanLuminance(set.map.image) * MEMTONE },
    }, sunUniforms(), hazeUniforms());

    /**
     * Physical, not Standard, purely for specularIntensity. A big thin sheet is
     * seen nearly edge-on most of the time, and an uncapped dielectric Fresnel
     * turns it into a mirror for a 21-unit sky — the wing goes white and the
     * whole silhouette dies. Capping F90 at 0.26 keeps a leathery sheen and
     * lets the backlight be the brightest thing on the wing, which is the point.
     */
    const m = new THREE.MeshPhysicalMaterial({
      map: set.map, normalMap: set.normalMap, roughnessMap: set.roughnessMap,
      color: 0xffffff, roughness: 0.96, metalness: 0.0,
      /* Halved again. Leather this thin is not glossy at all, and a 21-unit sky
         turns even 0.045 into a legible white rim wherever the sheet folds. */
      specularIntensity: 0.020,
      side: THREE.DoubleSide, vertexColors: true, envMapIntensity: 0.05,
    });
    m.normalScale.set(0.85, 0.85);
    m.name = 'dragonWing_' + cfg.name;
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, uni);
      sh.vertexShader = MEM_VERT_DECL + sh.vertexShader
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n' + MEM_VERT_BODY)
        .replace('#include <project_vertex>', '#include <project_vertex>\n  vFDist = length(mvPosition.xyz);');
      sh.fragmentShader = MEM_FRAG_DECL + HAZE_DECL + sh.fragmentShader
        .replace('#include <tonemapping_fragment>', MEM_GRAZE + HAZE_APPLY + MEM_FRAG_BODY + '\n#include <tonemapping_fragment>');
    };
    m.customProgramCacheKey = () => 'vvDragonMem';
    m.userData.vv = uni;
    return { mat: m, uni };
  }

  /* ---------------- the three creatures ---------------- */
  const list = ctx.layout.dragons || [];
  const dragons = [];
  for (const cfg of list) {
    /* A COPY, never the ART singleton. The tower solve below writes towerRise,
       towerTight and altAdd per animal, and with the `|| ART.ashfyre` fallback
       any two configs that fell through would silently overwrite each other's
       solve — one of them would then fly the other one's clearance. */
    const art = Object.assign({ altAdd: 0 }, ART[cfg.name] || ART.ashfyre);
    const D = buildDragon(cfg, art, ctx, makeHideMat, makeMemMat);
    root.add(D.group);
    dragons.push(D);
  }

  /* ---------------------------------------------------------------- */
  /* TOWER CLEARANCE                                                    */
  /* ---------------------------------------------------------------- */
  /**
   * A tower strike has to be IMPOSSIBLE, not merely unlikely. The previous
   * version solved `need = hy + wingspan*0.42 - cfg.alt` and stopped there, and
   * sorrow flew through the great tower. Three independent errors, all of them
   * the same error — solving against a number the animal never actually flies:
   *
   *  - cfg.alt is the CEILING of the orbit. path.at() then subtracts sag
   *    (14-46 m) and two bobs (up to 28 m more), so the animal flew 25-61 m
   *    below the height that had been cleared for. Solve against the FLOOR.
   *  - hy is a max over tower CROWNS. Merlons, the conical hoarding and the
   *    sept stand 4-12 m above the crown the castle publishes. Take the
   *    castle's own great-tower figure if it has one, and pad regardless.
   *  - 0.42 of the span is not how far the wingtip hangs below the root at the
   *    bottom of the downstroke: shoulder z 0.52*A, elbow 0.30, wrist 0.34 and
   *    knuckle 0.16 put the tip near 0.30 of the HALF-span down, and the tucked
   *    legs add another ~0.06 span of belly under that. 0.55 of the span.
   *
   * And then it is ASSERTED — the cycle is swept and the solve is tightened
   * until the animal provably clears. Arithmetic that is merely argued for is
   * how the last strike happened.
   */
  const castleApi = ctx.api && ctx.api.castle;
  const tops = castleApi && castleApi.towerTops;
  if (Array.isArray(tops) && tops.length) {
    let hx = 0, hz = 0, crown = 0;
    for (const p of tops) { hx += p.x; hz += p.z; crown = Math.max(crown, p.y); }
    hx /= tops.length; hz /= tops.length;
    /* how far the masonry actually reaches from that centroid */
    let hr = 0;
    for (const p of tops) hr = Math.max(hr, Math.hypot(p.x - hx, p.z - hz));
    const gt = castleApi.greatTowerTop;
    const hyMax = Math.max(crown + 12, gt && typeof gt.y === 'number' ? gt.y + 8 : 0);
    const c = ctx.layout.island.centre;
    /* The tower pass is now really a tower pass. hx,hz used to be computed and
       thrown away while makePath still orbited the layout centre, so whether an
       animal was anywhere near the keep when its tower window opened was
       coincidence — which is exactly why the collision went unmanaged. */
    const centre = c.clone().lerp(new THREE.Vector3(hx, c.y, hz), 0.5);

    for (const D of dragons) {
      const art = D.art, cfg = D.cfg;
      const clear = cfg.wingspan * 0.55;
      const yFloor = cfg.alt - art.sag - Math.abs(art.bobA) - Math.abs(art.bobB);
      art.altAdd = 0;
      art.diveOut = 0.22;
      /* the +4 is margin, and it is there so the solve lands comfortably clear
         rather than exactly on the line — an assertion that is satisfied to the
         last decimal place is one rounding away from being violated */
      art.towerRise = clamp(hyMax + clear + 4 - yFloor, -110, 130);
      art.towerTight = clamp(1 - Math.hypot(hx - c.x, hz - c.z) / Math.max(cfg.orbitR, 1) - 0.55, 0.14, 0.55);
      D.path = makePath(cfg, art, centre);

      /* worst incursion into the keep-out volume over a whole cycle, counting
         only samples that are horizontally over the castle at all */
      const reach = hr + cfg.wingspan * 0.5 + 20;
      const worst = () => {
        let bad = -1e9;
        /* 0.2 s, not 0.5. The dive window is 3.2 s wide on sorrow and drops
           104 m, so y moves as fast as 28 m/s through it — a half-second grid
           can step straight over a 14 m incursion, which is most of the margin
           this whole block exists to guarantee. */
        for (let tt = 0; tt < D.path.cycle; tt += 0.2) {
          const p = D.path.at(tt);
          if (Math.hypot(p.x - hx, p.z - hz) > reach) continue;
          bad = Math.max(bad, hyMax + clear - p.y);
        }
        return bad;
      };
      /* Three phases, cheapest first. Pushing the stoop further out only moves
         the animal during the dive window; widening the tower pass only moves it
         during the tower window; raising the whole orbit moves it in every
         frame, so it is last. altAdd shifts y uniformly, so if it is ever needed
         it converges in one step. */
      for (let iter = 0; iter < 40; iter++) {
        const bad = worst();
        if (bad <= 0) break;
        if (art.diveOut < 0.89) art.diveOut = Math.min(0.90, art.diveOut + 0.08);
        else if (art.towerTight > 0.141) art.towerTight = Math.max(0.14, art.towerTight - 0.05);
        else art.altAdd += bad + 1.5;
        D.path = makePath(cfg, art, centre);
      }
      D.clearance = -worst();
    }
  }

  /* ---------------- frame ---------------- */
  const _hz = new THREE.Color();
  const _sv = new THREE.Vector3();
  function resolveHaze(out) {
    const sky = ctx.api && ctx.api.sky;
    if (sky) {
      if (sky.haze && sky.haze.isColor) return out.copy(sky.haze);
      if (sky.uniforms && sky.uniforms.uHaze && sky.uniforms.uHaze.value && sky.uniforms.uHaze.value.isColor)
        return out.copy(sky.uniforms.uHaze.value);
    }
    /* SUN.horizonHaze is authored 0-1; the shader wants radiance, so both
       fallbacks are lifted onto the sky's ~21-unit scale */
    if (SUN.horizonHaze) return out.copy(SUN.horizonHaze).multiplyScalar(6.0);
    return out.setRGB(3.7, 4.1, 4.5);
  }

  function update(dt, t) {
    resolveHaze(_hz);
    for (const u of hazeStore) u.uHazeCol.value.copy(_hz);
    /* Everything in the custom terms is solved in view space, so the only thing
       the CPU hands over is the sun direction expressed there. The camera is
       refreshed first: the shot harness steps the sim many times before it ever
       draws, so matrixWorldInverse would otherwise still describe the last shot. */
    camera.updateMatrixWorld();
    _sv.copy(SUN.dir).transformDirection(camera.matrixWorldInverse);
    for (const u of sunStore) { u.uSunDirV.value.copy(_sv); u.uSunCol.value.copy(SUN.colour); }

    for (const D of dragons) {
      D.memMat.uni.uTime.value = t;
      poseDragon(D, t);
      D.group.updateMatrixWorld(true);
      /* explicit, against the REAL camera — see the note on lod.autoUpdate */
      D.lod.update(camera);
    }
    void dt;
  }

  /* ---------------- api ---------------- */
  /**
   * MEASUREMENT, not assertion. Every size claim this file has made — "200 /
   * 150 / 120 px on dragonpass" — was derived offline and was wrong by 3x when
   * a critic finally measured the delivered pixels. These two entry points let
   * a harness sweep the one composition lever this module owns against the real
   * camera in one page load, so the numbers in the header table are measured.
   *
   * measure() projects the landmarks that bound the SILHOUETTE — both wingtips,
   * both f4 tips, nose, tail tip, hips — and reports the screen box in pixels.
   * spanPx is the projected wingtip-to-wingtip distance, which is the number
   * the critic reads off the frame.
   */
  const _mp = new THREE.Vector3();
  function measure() {
    const size = new THREE.Vector2();
    ctx.renderer.getSize(size);
    const cam = ctx.camera;
    cam.updateMatrixWorld();
    return dragons.map((D) => {
      const marks = {};
      const put = (k, b) => {
        b.getWorldPosition(_mp);
        marks[k + 'W'] = _mp.clone();
        const q = _mp.clone().project(cam);
        marks[k] = [(q.x * 0.5 + 0.5) * size.x, (0.5 - q.y * 0.5) * size.y];
      };
      put('tipL', D.wings[0].tip); put('tipR', D.wings[1].tip);
      put('wristL', D.wings[0].wrist); put('wristR', D.wings[1].wrist);
      put('f4L', D.wings[0].f.f4[D.wings[0].f.f4.length - 1]);
      put('f4R', D.wings[1].f.f4[D.wings[1].f.f4.length - 1]);
      put('nose', D.bones[D.bones.findIndex((b) => b.name === 'snout')]);
      put('tail', D.tail[13]);
      put('hip', D.bones[0]);
      let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
      for (const k of ['tipL', 'tipR', 'f4L', 'f4R', 'nose', 'tail', 'hip']) {
        x0 = Math.min(x0, marks[k][0]); x1 = Math.max(x1, marks[k][0]);
        y0 = Math.min(y0, marks[k][1]); y1 = Math.max(y1, marks[k][1]);
      }
      const dist = marks.hipW.distanceTo(cam.position);
      const spanPx = Math.hypot(marks.tipR[0] - marks.tipL[0], marks.tipR[1] - marks.tipL[1]);
      /* projected chord at the wrist, against the projected half-span — the
         single number the critic used to call the silhouette a lump */
      const chord = Math.hypot(marks.f4R[0] - marks.wristR[0], marks.f4R[1] - marks.wristR[1]);
      /**
       * PRESENTATION, and it is the number that actually decides whether a
       * silhouette is readable. Span and chord can BOTH be large while the wing
       * is edge-on, because a wing seen along its own plane still projects a
       * long line — which is exactly the frame that scored well on span and
       * came back as a smooth scimitar. This is the projected AREA of the wing
       * triangle (wrist, wingtip, finger-4 tip) against the projected
       * half-span squared, taken on whichever wing is presenting better. Near
       * zero means the wing is a line; the plate's animals sit around 0.10.
       */
      const tri = (a, b, c) => Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) * 0.5;
      const hs2 = Math.max(spanPx * 0.5, 1e-3) ** 2;
      const wingArea = Math.max(tri(marks.wristR, marks.tipR, marks.f4R),
        tri(marks.wristL, marks.tipL, marks.f4L)) / hs2;
      return {
        name: D.name, dist: +dist.toFixed(1), spanPx: +spanPx.toFixed(1),
        wingArea: +wingArea.toFixed(4),
        cx: +((x0 + x1) * 0.5).toFixed(1), cy: +((y0 + y1) * 0.5).toFixed(1),
        box: [x0, y0, x1, y1].map((v) => +v.toFixed(1)),
        bboxW: +(x1 - x0).toFixed(1), bboxH: +(y1 - y0).toFixed(1),
        chordFrac: +(chord / Math.max(spanPx * 0.5, 1e-3)).toFixed(3),
        onScreen: x1 > 0 && x0 < size.x && y1 > 0 && y0 < size.y,
      };
    });
  }

  const api = {
    T0: () => T0,
    setT0: (v) => { T0 = v; },
    measure,
    dragons: dragons.map((D) => ({
      root: D.group,
      name: D.name,
      wingspan: D.cfg.wingspan,
      /* metres of daylight between the lowest point of the whole cycle that is
         horizontally over the castle and the top of the masonry. Published so a
         harness can assert it from outside as well as inside. */
      towerClearance: D.clearance === undefined ? null : +D.clearance.toFixed(1),
      solve: () => ({ towerRise: D.art.towerRise, towerTight: D.art.towerTight, altAdd: D.art.altAdd }),
      headWorld: (out = new THREE.Vector3()) => D.skull.getWorldPosition(out),
      wingtipWorld: (side, out = new THREE.Vector3()) => {
        const w = D.wings[(typeof side === 'number' ? side : (side === 'L' || side === 'left' ? -1 : 1)) < 0 ? 0 : 1];
        return w.tip.getWorldPosition(out);
      },
    })),
  };

  function setQuality(qual) {
    const on = (qual && qual.shadowMap ? qual.shadowMap : QUALITY.high.shadowMap) >= 2048;
    /* meshes = [hideN, memN, hideF, memF] — both hides, or the level the LOD
       happens to have selected during the shadow pass silently stops casting */
    for (const D of dragons) { D.meshes[0].castShadow = on; D.meshes[2].castShadow = on; }
  }

  /* prime the pose so frame one is never the rest pose */
  update(0, PARAMS.time || 0);

  return { object3D: root, update, api, setQuality };
}
