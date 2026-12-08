/**
 * ship.js — the hero longship *Kráka*.
 *
 * Built the way a shipwright builds: a lofted centreline profile, a set of
 * station sections faired between fine double-ended entries, then the girth of
 * every station "lined off" by arc length into eleven strakes. Each strake is
 * an individual lapped plank with a land (the overlap step), a rivet line and
 * tarred caulking, so the clinker read is real geometry rather than a texture.
 *
 * Nothing here is a primitive with a picture on it. Hull, posts, dragon head,
 * knotwork, shields, oars, sail and rigging are all lofted or swept.
 *
 * Buoyancy is a real displacement solve against core/waves.js seaHeight() —
 * the same wave train the ocean shader displaces with — integrated over
 * fifteen stations of the actual lofted sections, so the hull can neither
 * float off its water nor sink its deck through it. See section 13.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { rng, SIMPLEX, worley2 } from '../core/noise.js';
import { PARAMS, PALETTE, SUN, clamp, lerp, smoothstep } from '../core/params.js';
import { seaHeight, seaBreak } from '../core/waves.js';
import * as TEX from '../core/textures.js';

/* ================================================================== */
/* small maths kit                                                     */
/* ================================================================== */

/** Catmull-Rom through a uniformly sampled table. t in 0..1. */
function ctable(vals) {
  const n = vals.length - 1;
  return (t) => {
    const x = clamp(t, 0, 1) * n;
    const i = Math.min(Math.floor(x), n - 1);
    const f = x - i;
    const p0 = vals[Math.max(i - 1, 0)], p1 = vals[i], p2 = vals[i + 1], p3 = vals[Math.min(i + 2, n)];
    return 0.5 * ((2 * p1) + (-p0 + p2) * f + (2 * p0 - 5 * p1 + 4 * p2 - p3) * f * f + (-p0 + 3 * p1 - 3 * p2 + p3) * f * f * f);
  };
}
const fbm = (x, y, o = 4) => SIMPLEX.fbm2(x, y, o) * 0.5 + 0.5;
const sat = (v) => clamp(v, 0, 1);

/** raw triangle-soup builder — position / normal / uv / colour, indexed */
class Mesher {
  constructor() { this.p = []; this.n = []; this.t = []; this.c = []; this.i = []; }
  v(px, py, pz, nx, ny, nz, u, vv, r, g, b) {
    const id = this.p.length / 3;
    this.p.push(px, py, pz); this.n.push(nx, ny, nz); this.t.push(u, vv); this.c.push(r, g, b);
    return id;
  }
  tri(a, b, c) { this.i.push(a, b, c); }
  quad(a, b, c, d, flip) { if (flip) { this.i.push(a, c, b, a, d, c); } else { this.i.push(a, b, c, a, c, d); } }
  get count() { return this.p.length / 3; }
  geo() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.t, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setIndex(this.i);
    return g;
  }
}

/**
 * Every geometry we merge must carry the same attribute set.
 *
 * The tint is APPLIED, not merely defaulted. It used to be written only when
 * the geometry had no colour attribute at all — and Mesher and tubeGeo both
 * always write 1,1,1, so every lofted part in the ship silently ignored the
 * value asked for. The rigging asked for 0.38 and rendered at 1.00; so did the
 * mast, the yard, the bolt ropes, the reef points, the oar looms and blades,
 * the whole dragon head and the stern coil. That is why the rig read as
 * galvanised guy wire and the oar bank as a row of pale spikes: they were
 * literally 2.6x the value the code asked for, and every attempt to fix it by
 * turning the kicker down was fixing the wrong term.
 */
function normalise(geo, colour = null) {
  if (!geo.getAttribute('normal')) geo.computeVertexNormals();
  const n = geo.getAttribute('position').count;
  if (!geo.getAttribute('uv')) geo.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(n * 2), 2));
  const have = geo.getAttribute('color');
  if (!have) {
    const c = new Float32Array(n * 3);
    const col = colour || { r: 1, g: 1, b: 1 };
    for (let i = 0; i < n; i++) { c[i * 3] = col.r; c[i * 3 + 1] = col.g; c[i * 3 + 2] = col.b; }
    geo.setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
  } else if (colour) {
    for (let i = 0; i < have.count; i++) {
      have.setXYZ(i, have.getX(i) * colour.r, have.getY(i) * colour.g, have.getZ(i) * colour.b);
    }
    have.needsUpdate = true;
  }
  const keep = ['position', 'normal', 'uv', 'color'];
  for (const k of Object.keys(geo.attributes)) if (!keep.includes(k)) geo.deleteAttribute(k);
  if (!geo.index) {
    const idx = new Uint32Array(n);
    for (let i = 0; i < n; i++) idx[i] = i;
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
  }
  return geo;
}

function merge(list, colour = null) {
  const clean = list.filter(Boolean).map((g) => normalise(g, colour));
  if (!clean.length) return new THREE.BufferGeometry();
  if (clean.length === 1) return clean[0];
  return mergeGeometries(clean, false);
}

/** apply a transform to a geometry (in place) */
function xf(geo, m) { geo.applyMatrix4(m); return geo; }
const M4 = () => new THREE.Matrix4();
function place(geo, x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')),
    new THREE.Vector3(sx, sy, sz));
  return xf(geo, m);
}

/**
 * Swept tube along a polyline with a per-station radius. Parallel-transport
 * framed so it never twists, and it takes a taper — every rope, spar, knot
 * strand and oar loom in the ship is one of these.
 */
function tubeGeo(pts, radiusFn, radial = 6, uRepeat = 1, capEnds = false) {
  const N = pts.length;
  const m = new Mesher();
  // parallel transport frames
  const T = [], Nn = [], B = [];
  const up = new THREE.Vector3(0, 1, 0);
  for (let i = 0; i < N; i++) {
    const a = pts[Math.max(i - 1, 0)], b = pts[Math.min(i + 1, N - 1)];
    T.push(new THREE.Vector3().subVectors(b, a).normalize());
  }
  let n0 = new THREE.Vector3().crossVectors(T[0], up);
  if (n0.lengthSq() < 1e-6) n0.set(1, 0, 0);
  n0.normalize();
  for (let i = 0; i < N; i++) {
    if (i > 0) {
      const axis = new THREE.Vector3().crossVectors(T[i - 1], T[i]);
      const s = axis.length();
      if (s > 1e-7) {
        const ang = Math.atan2(s, T[i - 1].dot(T[i]));
        n0 = n0.clone().applyAxisAngle(axis.normalize(), ang);
      } else n0 = n0.clone();
      n0.addScaledVector(T[i], -n0.dot(T[i])).normalize();
    }
    Nn.push(n0.clone());
    B.push(new THREE.Vector3().crossVectors(T[i], n0).normalize());
  }
  let len = 0;
  const rows = [];
  for (let i = 0; i < N; i++) {
    if (i > 0) len += pts[i].distanceTo(pts[i - 1]);
    const r = radiusFn(i / (N - 1), i);
    const row = [];
    for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      const nx = Nn[i].x * ca + B[i].x * sa, ny = Nn[i].y * ca + B[i].y * sa, nz = Nn[i].z * ca + B[i].z * sa;
      row.push(m.v(pts[i].x + nx * r, pts[i].y + ny * r, pts[i].z + nz * r, nx, ny, nz, len * uRepeat, j / radial, 1, 1, 1));
    }
    rows.push(row);
  }
  for (let i = 0; i < N - 1; i++) for (let j = 0; j < radial; j++)
    m.quad(rows[i][j], rows[i][j + 1], rows[i + 1][j + 1], rows[i + 1][j], false);
  if (capEnds) {
    for (const e of [0, N - 1]) {
      const p = pts[e], t = T[e];
      const cidx = m.v(p.x, p.y, p.z, t.x, t.y, t.z, 0, 0, 1, 1, 1);
      for (let j = 0; j < radial; j++) {
        if (e === 0) m.tri(cidx, rows[e][j + 1], rows[e][j]);
        else m.tri(cidx, rows[e][j], rows[e][j + 1]);
      }
    }
  }
  return m.geo();
}

/** catenary-ish sagging polyline between two points */
function sagLine(a, b, sag, n = 22, lateral = null) {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const p = new THREE.Vector3().lerpVectors(a, b, t);
    const s = Math.sin(Math.PI * t);
    p.y -= sag * Math.pow(s, 0.86);
    if (lateral) p.addScaledVector(lateral, s);
    out.push(p);
  }
  return out;
}

/** lathe a 2D profile [[r,y],...] about Y */
function latheGeo(profile, segs = 16, uScale = 1) {
  const m = new Mesher();
  const rows = [];
  for (let i = 0; i < profile.length; i++) {
    const [r, y] = profile[i];
    const [rp] = profile[Math.max(i - 1, 0)];
    const yp = profile[Math.max(i - 1, 0)][1];
    const [rn] = profile[Math.min(i + 1, profile.length - 1)];
    const yn = profile[Math.min(i + 1, profile.length - 1)][1];
    let dr = rn - rp, dy = yn - yp;
    const l = Math.hypot(dr, dy) || 1;
    dr /= l; dy /= l;
    const row = [];
    for (let j = 0; j <= segs; j++) {
      const a = (j / segs) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
      row.push(m.v(r * ca, y, r * sa, dy * ca, -dr, dy * sa, (j / segs) * uScale, i / (profile.length - 1), 1, 1, 1));
    }
    rows.push(row);
  }
  for (let i = 0; i < rows.length - 1; i++) for (let j = 0; j < segs; j++)
    m.quad(rows[i][j], rows[i][j + 1], rows[i + 1][j + 1], rows[i + 1][j], false);
  return m.geo();
}

/* ================================================================== */
/* THE HULL — lofted lines                                             */
/* ================================================================== */

const LOA_Z0 = -14.20;   // forefoot (keel forward end)
const LOA_Z1 = 14.05;    // heel (keel aft end)

/* half beam at the sheer, bow -> stern. Fine entry, max beam just abaft midships. */
const HB = ctable([0.105, 0.62, 1.34, 2.00, 2.55, 2.94, 3.14, 3.20, 3.13, 2.88, 2.34, 1.40, 0.115]);
/* gunwale height above the design waterline — a strong Norse sheer */
const SHEER = ctable([2.98, 2.31, 1.92, 1.72, 1.61, 1.565, 1.55, 1.56, 1.60, 1.73, 1.97, 2.38, 2.88]);
/* bottom of the planking (garboard rabbet) — deep amidships, strong rocker at the ends */
const KEELY = ctable([0.34, -0.44, -0.88, -1.06, -1.15, -1.19, -1.21, -1.21, -1.18, -1.08, -0.86, -0.38, 0.40]);
/* section fullness: sharp V forward and aft, round bilge amidships */
const FULL = ctable([1.80, 1.56, 1.30, 1.07, 0.92, 0.82, 0.76, 0.76, 0.80, 0.90, 1.12, 1.48, 1.76]);
/* topside flare — hard forward so the bow throws water */
const FLARE = ctable([0.46, 0.37, 0.26, 0.16, 0.08, 0.03, 0.0, 0.0, 0.02, 0.07, 0.17, 0.31, 0.42]);
/* longitudinal rake: the stem and stern posts lean out, so higher strakes land further forward/aft */
const RAKE = ctable([-1.22, -0.66, -0.30, -0.12, -0.035, 0, 0, 0, 0.02, 0.09, 0.27, 0.62, 1.12]);
const ZB = (t) => LOA_Z0 + (LOA_Z1 - LOA_Z0) * t;

const _sa = new THREE.Vector3(), _sb = new THREE.Vector3(), _sc = new THREE.Vector3();
function sect(tau, g, out) {
  const hb = HB(tau), sy = SHEER(tau), ky = KEELY(tau), fx = FULL(tau), fl = FLARE(tau);
  const th = g * Math.PI * 0.5;
  let x = hb * Math.pow(Math.max(Math.sin(th), 0), fx);
  x *= 1 + fl * smoothstep(0.42, 1.0, g);
  const y = ky + (sy - ky) * (1 - Math.cos(th));
  const z = ZB(tau) + RAKE(tau) * Math.pow(g, 1.3);
  return out.set(x, y, z);
}
function sectNormal(tau, g, out) {
  const e = 0.005;
  sect(tau, g, _sa);
  const gs = g + e <= 1 ? 1 : -1;
  sect(tau, g + e * gs, _sb);
  const ts = tau + e <= 1 ? 1 : -1;
  sect(tau + e * ts, g, _sc);
  const tgx = (_sb.x - _sa.x) * gs, tgy = (_sb.y - _sa.y) * gs, tgz = (_sb.z - _sa.z) * gs;
  const ttx = (_sc.x - _sa.x) * ts, tty = (_sc.y - _sa.y) * ts, ttz = (_sc.z - _sa.z) * ts;
  out.set(tgy * ttz - tgz * tty, tgz * ttx - tgx * ttz, tgx * tty - tgy * ttx).normalize();
  if (out.lengthSq() < 0.5) out.set(1, 0, 0);
  return out;
}

/* ================================================================== */
/* build                                                               */
/* ================================================================== */
export async function build(ctx) {
  const T = ctx.THREE || THREE;
  const L = ctx.layout.ship;
  const R = rng(0x5eab17);
  const qual = ctx.params.quality;
  const HI = qual === 'high' || qual === 'ultra';
  const MED = HI || qual === 'med';

  const NST = HI ? 122 : 74;            // stations along the hull
  const NSTRAKE = 11;
  // A 26 mm land throws no shadow under a broad sky, so the clinker read died
  // at every distance. 55 mm is a real Norse land and it catches an edge.
  const LAND = 0.055;                   // land step: how far each strake stands proud of the one below
  /* Lining off. Equal-ish strakes spread the eleven planks evenly round the
   * whole girth, and since only ~1.5 m of this hull is above water that put
   * barely three lands in the topsides — with the shield rack over two of them
   * there was nothing left to see and the hull read as a smooth extrusion. A
   * shipwright lines off the other way: a broad garboard down in the turn of
   * the bilge where nobody looks, and narrow strakes up top where the plank has
   * to follow the sheer. That puts five lands in the visible topsides. */
  const STRAKE_W = [1.62, 1.42, 1.28, 1.16, 1.04, 0.94, 0.85, 0.78, 0.72, 0.68, 0.70];

  const root = new T.Group();
  root.name = 'ship';
  const hullG = new T.Group();          // everything that rides the hull
  hullG.rotation.order = 'YXZ';
  root.add(hullG);
  const seaFx = new T.Group();          // world-space wake, stays flat on the water
  root.add(seaFx);

  /* ---------------------------------------------------------------- */
  /* textures                                                          */
  /* ---------------------------------------------------------------- */
  const TSZ = HI ? 1024 : 512;
  /* Tarred oak, but not pitch. 0x3d3023 lands the planking around 0.030 linear
   * and that turned out to be the root of the "featureless black silhouette":
   * the three-row vertex ramp down each plank (shaded foot 0.34 -> lit edge
   * 1.06) only ever spans 0.010 to 0.032 in absolute terms, so once the
   * separation light adds its ~0.09 of bounce on top, the brightest and the
   * darkest pixel on a plank are within twenty percent of each other. Measured
   * on a wide backlit frame the hull came out rgb 33/40/53 against water at
   * 31/39/53 — the same colour to within a code value. Lifting the base ~55
   * percent gives the ramp something to modulate; the hull still sits well
   * under 0.09 linear, which is where salt-greyed tarred oak actually lives. */
  /* ...and it was still not enough, and this is the blocker that threw away
   * every other thing in this file. MEASURED on the money shot: below the
   * sheer the hull sat at p50 0.064-0.068 across 175 px of length, which IS
   * the frame's own 5th percentile. Not one strake, land, caulk line, tar
   * patch or rivet was visible anywhere on it. Both plates carry real spread
   * through the hull instead: Myraham2x02 runs p25->p75 0.089->0.131 and
   * The_Silence 0.126->0.221, and in both the hull is continuous TIMBER with
   * every plank and wale separately legible.
   *
   * A two-value object — a white stripe over a black hole — is what you get
   * when the whole highlight budget is spent on one band and the base is left
   * where a silhouette wants it. The band is fixed above; this is the other
   * half. 0x685339 is roughly double the linear value of 0x4d3d2b, which puts
   * the planking's three-row ramp (0.24 foot -> 1.22 lit edge) somewhere the
   * ACES toe is not compressing it into three code values. Salt-greyed tarred
   * oak genuinely lives here — it is not pitch, and the plates are emphatic
   * that it is not black.
   *
   * MEASURED AND BACKED OFF ONE THIRD. 0x685339 delivered exactly the spread
   * that was missing (p25 0.073 -> p75 0.234, |laplacian| 14.3, every strake
   * and land legible) but it put the hull's p50 at 0.145 against a sea at
   * 0.111 — a longship lighter than the water it is on, which is the same
   * inversion the drawn sheer was just fixed for. 0x5b452e is 0.70 of that in
   * linear: it keeps the whole spread, because the spread comes from the
   * three-row plank ramp and not from the level, and puts the median back
   * just under the sea. Hull-to-sky then lands near the 0.16-0.17 both plates
   * agree on. */
  const oakHull = TEX.oakPlanks({ size: TSZ, plankPx: TSZ / 4, base: 0x5b452e, light: 0x886d41, wear: 0.66, key: 'shipHull' });
  const oakDeck = TEX.oakPlanks({ size: TSZ, plankPx: TSZ / 8, base: 0x4a3826, light: 0x816546, wear: 0.80, key: 'shipDeck' });
  const iron = TEX.ironPlate({ size: 512, base: 0x3d4247, rustAmt: 0.52, key: 'shipIron' });
  /* Canvas is not bleached linen. Measured off the reference plates the sail is
   * always DARKER than the sky behind it and its most saturated pixel is a dull
   * ochre; 0x9c8a6f put the cloth at 0.26 linear before any paint went on, and
   * the oxblood over the top then rendered as the brightest, most saturated
   * object in a monochrome blue-grey frame. */
  /* ...but it overshot in the other direction. Measured on the deck frame the
   * cloth came out at 0.076 median display against sky 0.590 and SEA 0.312:
   * the sail was the darkest large object in the shot and four times darker
   * than the water beside it, which inverts the relationship every reference
   * plate has. In The_Silence and ships-e1621969252578 the sail is the MID
   * value — roughly 1:2.5 against the sky — and never below the sea, because a
   * subject darker than its own background reads as a hole rather than as a
   * ship.
   *
   * 0x7a6c52 was measured and was not enough: median 0.080 against a 0.298 sea
   * and a 0.712 sky, barely moved. Most of that was construction detail piled
   * on top pulling the wrong way (a global weave multiply, a soiling gradient
   * weighted dark, a heavy reip) rather than the base — all three are fixed —
   * but the base has to come up too. 0x8a7a5e is linear 0.245, and the ACES
   * toe is the reason this matters twice over: down at 0.08 display the curve
   * is compressing hard, so the SAME linear fold ratio buys visibly less
   * contrast than it does at 0.19. Value first, then the folds can be seen. */
  const cloth = TEX.sailCloth({ size: TSZ, base: 0x8a7a5e, key: 'shipSail' });
  const wool = TEX.wovenWool({ size: 256, base: 0x413a30, key: 'shipWool' });

  /* hemp rope — three strands laid up right-handed */
  const ropeSet = TEX.buildSet('shipRope', 256, (x, y, u, v) => {
    const s = (Math.sin((v * 3 + u * 9) * Math.PI * 2) * 0.5 + 0.5);
    const fz = fbm(u * 40, v * 40, 3);
    // A near 3:1 swing between strand crown and valley aliases into a white
    // shoelace once the helix is smaller than a pixel. Tarred hemp is a low
    // contrast material; the lay should read as a texture, not as stripes.
    /* 0x53472f is ~0.06 linear, and every piece of cordage on this ship
     * therefore rendered as pure-black aliased wire against a 0.59 sky —
     * measured at 0.02, stair-stepping along every edge. Tarred hemp goes grey
     * within a season: in Myraham2x02 the shrouds, halyards and the net over
     * the rail are all pale grey-brown lines clearly LIT against the sky, and
     * rigging catching light is precisely what gives a ship its third level of
     * scale after the hull and the fittings. Lifting the base here fixes every
     * rope in one place — standing rig, running rig, bolt ropes, lashings. */
    /* ...and then it went too far the other way, which is a value question
     * AND a hue one. Measured against the sky the shrouds sat at 0.144 with a
     * 0.464 sky — only 3.2x down — at rgb 34/38/41 with the BLUE channel
     * highest, which is 61 percent of the sky colour on all three channels.
     * That is not rope, it is a wire painted with the sky. Tarred hemp against
     * a bright sky sits 5-10x down and it is WARM: the tar is pine pitch, it
     * goes brown-black, and the only thing that lifts it is the sun catching
     * the crowns of the lay. Value comes down and the red end comes up. */
    const c = new T.Color(0x4e3f26).multiplyScalar(0.85 + 0.20 * Math.pow(s, 0.6));
    c.multiplyScalar(0.82 + fz * 0.30);
    c.lerp(new T.Color(0x1a1309), sat(fbm(u * 5 + 3, v * 5, 4) * 1.6 - 0.85) * 0.6);
    return [c.r, c.g, c.b];
  }, (x, y, u, v) => {
    const s = (Math.sin((v * 3 + u * 9) * Math.PI * 2) * 0.5 + 0.5);
    return sat(0.28 + Math.pow(s, 0.7) * 0.62 + fbm(u * 60, v * 60, 3) * 0.14);
  }, { normalStrength: 2.6, roughFn: () => 0.95 });

  const stdMat = (set, o = {}) => new T.MeshStandardMaterial(Object.assign({
    map: set.map, normalMap: set.normalMap, roughnessMap: set.roughnessMap, aoMap: set.aoMap,
    roughness: 1.0, metalness: 0.0, aoMapIntensity: 0.85,
  }, o));

  // normalScale 1.25 on a grain field this dense is what made the planking read
  // as hatching. The clinker read has to come from the LANDS, which are real
  // geometry, not from the map — but at 0.5 the grain stopped registering at
  // all once the hull was matted down, so it comes back part way.
  /* envMapIntensity 1.0 on a dielectric this dark is the last thing veiling the
   * planking. F0 is 0.04 and the timber is 0.05, so the PMREM specular is
   * roughly as strong as the diffuse — and unlike the diffuse it carries no
   * texture at all, so it lays a smooth pale sweep down the tangent band of the
   * topsides and every strake inside it goes flat. The fill it was providing is
   * better supplied by the hemisphere term in addShipLight(), which at least
   * knows which way is up. */
  /* THE VEIL, measured.
   * A dielectric has F0 = 0.04, so its environment SPECULAR is 0.04 x the
   * PMREM radiance and does not depend on albedo at all. The sky here is
   * authored around 21 units, so at envMapIntensity 0.68 that term delivers
   * roughly 0.2 linear onto every timber surface on the ship — while tarred
   * oak's own diffuse is about 0.015. The environment was therefore more than
   * TEN TIMES the material, and it carries no texture, no vertex ramp and no
   * strake, which is precisely why the deck, the barrels, the chests and the
   * inboard topsides all rendered as one pale grey-white plastic regardless
   * of what the albedo said. It also floods the shadow, which is why nothing
   * on the ship looked like it was sitting in light.
   *
   * The fill this was providing is better supplied by the hemisphere term in
   * addShipLight(), which at least knows which way is up and IS weighted by
   * albedo. Everything dielectric on this ship is now near-zero on the
   * environment; only iron and the gilt, which are metals and get all their
   * colour from it, keep a real number. */
  const matHull = stdMat(oakHull, { vertexColors: true, side: T.DoubleSide, normalScale: new T.Vector2(0.78, 0.78), envMapIntensity: 0.13 });
  const matDeck = stdMat(oakDeck, { vertexColors: true, side: T.DoubleSide, envMapIntensity: 0.15 });
  const matTimber = stdMat(oakHull, { vertexColors: true, side: T.DoubleSide, normalScale: new T.Vector2(0.62, 0.62), envMapIntensity: 0.15 });
  /* The spars. Mast and yard are already their own meshes, so splitting them
   * off matTimber costs a material and no draw call, and they need different
   * numbers from a hull plank for the same reason cordage does: a 370 mm stick
   * seen at 6 m is a narrow limb, not a broad surface the camera is standing
   * on, so the close-range sky knockdown that stops the deck bleaching just
   * flattened the mast into a black bar with no round shading on it at all. */
  const matSpar = stdMat(oakHull, { vertexColors: true, side: T.DoubleSide, normalScale: new T.Vector2(0.55, 0.55), envMapIntensity: 0.18 });
  /* The capping rail is its own material and its own mesh.
   * In every reference plate the ONE hairline that draws a dark hull against
   * dark water is the wet gunwale catching the sky and the low sun — it is the
   * sheer line, and the sheer line is the ship's whole drawing. Merged into the
   * general timber it got the same wash as the keel and the rubbing strake and
   * disappeared. One extra draw call buys the silhouette back. */
  // the rail keeps a little more: a wet gunwale really does mirror the sky,
  // and it is the one line on the ship whose whole job is to be seen
  const matRail = stdMat(oakHull, { vertexColors: true, side: T.DoubleSide, normalScale: new T.Vector2(0.55, 0.55), envMapIntensity: 0.34 });
  // Wrought boat iron is not chrome. At 0.72 metal / 0.62 rough every shield
  // boss threw a hard white specular square and the bosses became the brightest
  // objects on the ship — a straight value inversion against a tarred hull.
  const matIron = stdMat(iron, { vertexColors: true, metalness: 0.30, roughness: 0.82, envMapIntensity: 0.55 });
  /* Cordage aliased into a black-and-white beaded chain at every distance. Two
   * causes, and the specular one is this: a three-strand normal map at 2.6
   * strength on a pentagonal section flips whole facets between lit and unlit
   * as the rope crosses a pixel. Tarred hemp has no specular to speak of —
   * force it matt and let the lay read as a texture, not as stripes. */
  const matRope = stdMat(ropeSet, {
    vertexColors: true, side: T.DoubleSide, roughness: 1.0, metalness: 0.0,
    normalScale: new T.Vector2(0.42, 0.42), envMapIntensity: 0.25,
  });
  /* Everything sewn to the sail — the three bolt ropes and the reef points —
   * gets its own material, because a Fresnel rim is the wrong model for them.
   * A reef point is a 12 mm cord seen from 11 m: it is ALWAYS near-tangent, so
   * sEdge is pinned near 1 and the sGraze*4.0 multiplier delivered roughly 1.1
   * linear onto it. Against cloth at 0.076 that rendered thirty pale worms
   * crawling across the sail, brighter than the sail they hang on, and it was
   * the loudest thing on the ship. The rim comes almost all the way out and
   * the power drops to 1.6 so what is left is a broad limb rather than an
   * edge spike; the VALUE comes from the sky term instead, which is the term
   * that actually knows which way is up. */
  const matCord = stdMat(ropeSet, {
    vertexColors: true, side: T.DoubleSide, roughness: 1.0, metalness: 0.0,
    normalScale: new T.Vector2(0.30, 0.30), envMapIntensity: 0.22,
  });
  const matWool = stdMat(wool, { vertexColors: true, side: T.DoubleSide, envMapIntensity: 0.14 });
  /* Cargo carries its own material so the sky bounce on up-facing lids and
   * chest tops can be capped. A barrel head faces straight up, collects the
   * full dome term and blew out to a shapeless white disc — the brightest
   * object on a tarred longship. */
  const matCargo = stdMat(oakHull, {
    vertexColors: true, side: T.DoubleSide, normalScale: new T.Vector2(0.85, 0.85),
    envMapIntensity: 0.07,
  });

  /* ================================================================ */
  /* 0. SEPARATION LIGHT                                               */
  /*                                                                   */
  /* Backlit, a tarred hull on black water is a hole in the frame: the */
  /* albedo is ~0.02 linear and the only ambient is a sky the shot is  */
  /* pointing away from. Film crews solve this with a bounce card and  */
  /* a kicker; we solve it with three terms added on top of the PBR    */
  /* solve — a warm grazing rim where the low sun skims the sheer, a   */
  /* cool sky bounce on everything facing up, and a wet sheen with a   */
  /* foam scum line at the waterline so the hull is visibly IN water.  */
  /*                                                                   */
  /* All of it is injected immediately BEFORE <tonemapping_fragment>   */
  /* on built-in materials, so main.js's ACES pass still runs exactly  */
  /* once. Everything added is LINEAR HDR on the sky's ~21-unit scale. */
  /* ================================================================ */
  /* The sea surface under the hull, sampled from core/waves.js at eight stations
   * along the centreline and handed to the shader as heights RELATIVE to the
   * float solve. Without it the wet band and the scum line are a dead straight
   * ruled line 31 m long, which is most of why the hull read as pasted onto the
   * water rather than sitting in it. With it the boot-top rises and falls as
   * each wave runs down the ship, because it is the same wave train the ocean
   * shader displaces with. */
  const WPROF_N = 8, WPROF_Z0 = -16.0, WPROF_Z1 = 16.0;
  const waterProf = new Float32Array(WPROF_N);
  /* THE SHEER, on the same stations. Filled once the lines are available.
   *
   * The drawn-sheer band used to select "0.80 to 1.40 m above this frame's
   * water", which is a proxy for the sheer strake and only a good one while
   * the hull floats at exactly its design waterline. It does not: she heaves
   * ten metres and now carries up to a metre of reserve-buoyancy lift, so the
   * band walked up and down the planking and at range lit the WHOLE topside
   * instead of its top edge. Measured on the approach frame it put the hull at
   * p50 0.372 against a sea at 0.313 — a longship reading brighter than the
   * water it is on, which is the exact inverse of every reference plate.
   * The sheer is a property of the LINES, so anchor to the lines. */
  const sheerProf = new Float32Array(WPROF_N);

  const LIGHT_U = {
    uSunDirV: { value: new T.Vector3(0, 1, 0) },  // toward the sun, VIEW space
    uUpV:     { value: new T.Vector3(0, 1, 0) },  // world +Y, VIEW space
    uSunCol:  { value: new T.Color(1, 1, 1) },    // sun radiance, same scale three lights with
    uSunRim:  { value: new T.Color(0, 0, 0) },
    uSkyBnc:  { value: new T.Color(0, 0, 0) },
    /* A hemisphere is not one colour, and collapsing it to one was costing the
     * ship its best remaining axis of separation. A surface turned UP sees cold
     * zenith; one turned sideways sees the bright warm band above the sea. With
     * a single averaged bounce the deck and the topsides came out the same hue
     * as each other AND the same hue as the water. Split at constant energy:
     * only the colour is redistributed, so nothing above needs recalibrating. */
    uSkyTop:  { value: new T.Color(0, 0, 0) },    // what a horizontal surface sees
    uSkyHorz: { value: new T.Color(0, 0, 0) },    // what a vertical one sees
    uFoamCol: { value: new T.Color(0, 0, 0) },
    uWaterY:  { value: 0 },                       // world Y of the hull's own waterline
    uWaterZ:  { value: waterProf },               // + this profile along ship-space z
    uSheerZ:  { value: sheerProf },               // gunwale height, ship space, along z
    /* Live master gains on the three separation terms, published on the api.
     * Baked-in constants meant every calibration of this block cost a full cold
     * rebuild per guess; as uniforms the whole ladder can be swept inside one
     * warm page, which is how the numbers below were actually chosen. */
    uSkyGain:  { value: 1 },
    uRimGain:  { value: 1 },
    uFoamGain: { value: 1 },
    /* ---- the ship's own sun occluders, in VIEW space -----------------
     * main.js drives ONE shadow camera and sizes it from the camera-to-target
     * distance: ext = clamp(dist*0.55, 60, 320) centred on a focus point 240 m
     * down the view axis. In the deck shot that focus lands at z -70 with
     * ext 60, so the hull at z 0 sits 70 m outside its own shadow frustum and
     * NOTHING on this ship can shadow anything. That is main.js's to fix.
     *
     * What a module can do is solve its own three big occluders analytically:
     * the sail (a plane quad), the mast and the yard (capsules). Three ray
     * tests per fragment buys the sail's shadow across the deck, the mast's
     * bar down the boards and the yard's line over the rail — which is the
     * whole difference between objects sitting in light and objects pasted
     * onto a lit background. */
    uShO:    { value: new T.Vector3() },   // sail head/luff corner
    uShE1:   { value: new T.Vector3(1, 0, 0) },  // -> head/leech
    uShE2:   { value: new T.Vector3(0, -1, 0) }, // -> foot/luff
    uShN:    { value: new T.Vector3(0, 0, 1) },
    uMastA:  { value: new T.Vector3() },
    uMastB:  { value: new T.Vector3(0, 1, 0) },
    uYardA:  { value: new T.Vector3() },
    uYardB:  { value: new T.Vector3(1, 0, 0) },
    uShAmt:  { value: 1 },
  };

  /* Every one of those is radiance on the sky's ~21-unit scale, and every one of
   * them has to be RE-SOLVED EVERY FRAME from ctx.sun — the UI moves the sun.
   * Left at their construction values the whole block above multiplies by zero
   * and the ship renders as a hole in the frame, which is exactly the failure
   * this section exists to prevent. driveLight() is called from update(). */
  /* Sodium-warm, low sun through deep air — but not a sodium LAMP. At
   * (1.00, 0.58, 0.30) anywhere the graze fired hard went fully saturated
   * orange, and on this ship that is a spar, a rail cap and a stem: three of
   * the four things the eye is asked to read the silhouette by. Low sun on wet
   * timber is warm-grey, not neon. Pulling the green and blue up keeps the
   * warmth and takes the fluorescence out; the luminance change is small and
   * the rail cap has been re-measured against it. */
  const RIM_TINT = new T.Color(1.00, 0.70, 0.47);
  /* Swept live through api.lightUniforms.uSkyGain on a warm page. 1.9 turned the
   * ship into a pale ghost with no internal contrast; 0.6 left it a hole again.
   * Raised from 1.05 because the albedo weight downstream no longer carries a
   * 0.30 constant floor: the same number on the deck now buys about two thirds
   * of what it used to, and the deck is the one surface that was already right.
   * See the calibration note on uSkyBnc above. */
  const SKY_SCALE = 1.58;
  const _ltQ = new T.Quaternion(), _ltV = new T.Vector3();

  function driveLight(waterY) {
    const S = ctx.sun || SUN;
    const cam = ctx.camera;
    // View space, taken off the camera quaternion rather than matrixWorldInverse:
    // modules step before controls.update(), so the inverse view matrix can be a
    // frame stale (and is identity on the very first frame).
    if (cam) _ltQ.copy(cam.quaternion).invert(); else _ltQ.identity();
    LIGHT_U.uSunDirV.value.copy(S.dir).applyQuaternion(_ltQ).normalize();
    LIGHT_U.uUpV.value.set(0, 1, 0).applyQuaternion(_ltQ).normalize();

    // the lower the sun sits, the longer the air path and the warmer the kicker
    const low = clamp(1 - S.elevationDeg / 34, 0, 1);
    LIGHT_U.uSunCol.value.copy(S.colour).multiplyScalar(S.intensity * 0.45);
    LIGHT_U.uSunRim.value.copy(S.colour).lerp(RIM_TINT, 0.45 + 0.40 * low)
      .multiplyScalar(S.intensity * 0.16);
    /* The dome behind the camera is the only fill a backlit hull ever gets.
     * Measured on a wide backlit frame the topsides sat at display 14/255
     * against water at 58-64 — a quarter of the value of what is behind them,
     * which is the definition of a hole punched in the sea. Most of that was
     * NOT this number: it was the albedo weight downstream crushing the term to
     * a sixth on near-black tar. That is compressed in the shader now, so this
     * only has to come up a little. 3.0 did bleach the deck once, and it still
     * would; 1.9 with the distance ramp lands the topsides near 40/255. */
    /* And it is mostly HORIZON, not zenith. At a 0.34 mix this term was close to
     * raw zenith blue, so turning it up did not read as a ship catching the sky
     * — it read as a ship painted pale blue. What a backlit hull on open water
     * actually sees behind the camera is the bright neutral band just above the
     * sea, so the mix runs the other way. */
    /* And it carries some of the sun's own colour. A pure sky-blue bounce put
     * the hull at rgb 33/40/53 while the sea behind it sat at 31/39/53 — the
     * same hue as well as the same value, so there was nothing left to separate
     * them by. What the shaded side of a hull actually sees is the sunlit haze
     * band above the horizon, which is warm; tilting the bounce toward the sun
     * is both what the reference plates show and the only free axis of
     * separation left once the value ladder is set. */
    _ltV.set(S.zenith.r, S.zenith.g, S.zenith.b);
    LIGHT_U.uSkyBnc.value.setRGB(
      lerp(_ltV.x, S.horizonHaze.r, 0.68) * SKY_SCALE,
      lerp(_ltV.y, S.horizonHaze.g, 0.68) * SKY_SCALE,
      lerp(_ltV.z, S.horizonHaze.b, 0.68) * SKY_SCALE)
      .lerp(S.colour, 0.20);
    /* The two lobes straddle that average rather than replacing it, so the
     * ENERGY is unchanged and only the hue moves: cold up, warm sideways. The
     * top lobe keeps a little haze in it because even at the zenith this sky
     * is a northern overcast, not a clear blue one. */
    LIGHT_U.uSkyTop.value.setRGB(
      lerp(_ltV.x, S.horizonHaze.r, 0.24) * SKY_SCALE,
      lerp(_ltV.y, S.horizonHaze.g, 0.24) * SKY_SCALE,
      lerp(_ltV.z, S.horizonHaze.b, 0.24) * SKY_SCALE)
      .lerp(S.colour, 0.06);
    LIGHT_U.uSkyHorz.value.setRGB(
      S.horizonHaze.r * SKY_SCALE, S.horizonHaze.g * SKY_SCALE, S.horizonHaze.b * SKY_SCALE)
      .lerp(S.colour, 0.34);
    // Foam at the waterline is lit by sky AND sun, so it is the brightest thing
    // on the hull and reads even when the timber beside it is nearly black. It
    // is also the ONLY thing on this ship allowed above 0.55 — drive it off the
    // sun, but gently: scaled with the full sun intensity it welded a glowing
    // white tube along all 31 m and took the oar bank with it.
    // Halved: at 1.03 radiance the boot-top was brighter than the ocean's own
    // whitecaps and it welded 31 m of hull into one glowing spindle.
    LIGHT_U.uFoamCol.value.copy(S.horizonHaze).lerp(PALETTE.foam, 0.55)
      .multiplyScalar(0.18 + 0.021 * S.intensity);
    LIGHT_U.uWaterY.value = waterY;
  }

  /* Ship-space z -> the sea's height there, relative to the float solve. Tent
   * weights rather than an indexed lookup so it compiles the same everywhere. */
  const VSHIP_PARS = `
    uniform float uWaterY;
    uniform float uWaterZ[ ${WPROF_N} ];
    uniform float uSheerZ[ ${WPROF_N} ];
    varying float vShipY;
    varying float vSheerD;
    float vvTentF( float z ) {
      return clamp( ( z - ( ${WPROF_Z0.toFixed(1)} ) ) / ${(WPROF_Z1 - WPROF_Z0).toFixed(1)}, 0.0, 1.0 ) * ${(WPROF_N - 1).toFixed(1)};
    }
    float vvWaterProf( float z ) {
      float f = vvTentF( z );
      float a = 0.0;
      for ( int i = 0; i < ${WPROF_N}; i++ ) {
        a += uWaterZ[ i ] * max( 0.0, 1.0 - abs( f - float( i ) ) );
      }
      return a;
    }
    float vvSheerProf( float z ) {
      float f = vvTentF( z );
      float a = 0.0;
      for ( int i = 0; i < ${WPROF_N}; i++ ) {
        a += uSheerZ[ i ] * max( 0.0, 1.0 - abs( f - float( i ) ) );
      }
      return a;
    }
  `;
  const VSHIP_Y = `
    #ifdef USE_INSTANCING
      vec4 vvShipP = instanceMatrix * vec4( transformed, 1.0 );
    #else
      vec4 vvShipP = vec4( transformed, 1.0 );
    #endif
    vShipY = ( modelMatrix * vvShipP ).y - uWaterY - vvWaterProf( vvShipP.z );
    // metres BELOW the gunwale at this station. Zero on the rail cap, negative
    // above it. Unlike vShipY this does not move when she heaves.
    vSheerD = vvSheerProf( vvShipP.z ) - vvShipP.y;
    #include <project_vertex>`;

  /**
   * Patch a built-in material with the separation light. Wraps any
   * onBeforeCompile already on the material instead of replacing it.
   *   rim  — warm sun kicker strength
   *   sky  — cool sky-bounce strength
   *   wet  — 0 disables the waterline band entirely (use on anything aloft)
   */
  /* Ray tests for the analytic occluders. Kept as one string so every patched
   * material compiles the identical function body and the driver can cache it. */
  const OCC_GLSL = `
    uniform vec3 uShO; uniform vec3 uShE1; uniform vec3 uShE2; uniform vec3 uShN;
    uniform vec3 uMastA; uniform vec3 uMastB;
    uniform vec3 uYardA; uniform vec3 uYardB;
    uniform float uShAmt;
    /* soft ray-vs-capsule: 1 inside the shaft, feathering out over ~2 radii */
    float vvCap( vec3 P, vec3 L, vec3 A, vec3 B, float R ) {
      vec3 ab = B - A, ap = P - A;
      float abab = dot( ab, ab );
      float abL = dot( ab, L );
      float abap = dot( ab, ap );
      float apL = dot( ap, L );
      float den = abab - abL * abL;
      float tt = den > 1e-5 ? ( abL * abap - apL * abab ) / den : -apL;
      tt = max( tt, 0.0 );
      float uu = clamp( ( abap + abL * tt ) / max( abab, 1e-5 ), 0.0, 1.0 );
      float d = length( ( P + L * tt ) - ( A + ab * uu ) );
      return 1.0 - smoothstep( R * 0.6, R * 2.4, d );
    }
    /* how much of the sun this point loses to the ship's own gear */
    float vvOcc( vec3 P, vec3 L ) {
      float occ = 0.0;
      float dn = dot( uShN, L );
      if ( abs( dn ) > 1e-4 ) {
        float s = dot( uShO - P, uShN ) / dn;
        if ( s > 0.25 && s < 90.0 ) {
          vec3 h = P + L * s - uShO;
          float a = dot( h, uShE1 ) / dot( uShE1, uShE1 );
          float b = dot( h, uShE2 ) / dot( uShE2, uShE2 );
          // the cloth is a soft occluder: feather the edge, and let the whole
          // sheet pass a little light because canvas transmits
          occ = max( occ, 0.88
            * smoothstep( -0.06, 0.10, a ) * ( 1.0 - smoothstep( 0.90, 1.06, a ) )
            * smoothstep( -0.06, 0.10, b ) * ( 1.0 - smoothstep( 0.90, 1.06, b ) ) );
        }
      }
      occ = max( occ, vvCap( P, L, uMastA, uMastB, 0.16 ) );
      occ = max( occ, vvCap( P, L, uYardA, uYardB, 0.10 ) );
      return occ * uShAmt;
    }
  `;

  function addShipLight(mat, o = {}) {
    const rim = (o.rim !== undefined ? o.rim : 1.0).toFixed(3);
    const sky = (o.sky !== undefined ? o.sky : 1.0).toFixed(3);
    const wet = (o.wet !== undefined ? o.wet : 0.0).toFixed(3);
    const pw = (o.rimPow !== undefined ? o.rimPow : 4.2).toFixed(2);
    const matt = (o.matt !== undefined ? o.matt : 0.0).toFixed(3);
    // cap on the sky-dome term. An up-facing lid or chest top collects the full
    // hemisphere and blows out; real deck cargo lives under a rail and a sail.
    const domeCap = (o.domeCap !== undefined ? o.domeCap : 1.0).toFixed(3);
    // extra lift on the sheer band at range, so the ship keeps a drawn line
    const farLift = (o.far !== undefined ? o.far : 0.0).toFixed(3);
    const shd = (o.shadow !== undefined ? o.shadow : 1.0).toFixed(3);
    // how much of the sky bounce survives at close range. 0.38 is the hull and
    // deck calibration; cordage needs nearly all of it (see the note below).
    const nearSky = (o.nearSky !== undefined ? o.nearSky : 0.38).toFixed(3);
    /* How much of the warm kicker survives at close range.
     *
     * MEASURED against the plates. In The_Silence the hull's topside sits at
     * 0.169 of the sky's value and in Myraham2x02 at 0.163 — the two agree to
     * within four percent, which makes it about as firm a target as this
     * project has. This render measured 0.252 at 25 m: the hull is NOT too
     * dark, it is slightly too LIGHT, and the thing it is actually missing is
     * the plate's internal contrast. The Silence's topside runs an
     * interquartile spread of 41 percent of its own median; ours was a flat
     * slab with a bright wash on it.
     *
     * So the fix is not level, it is where the level is spent. The kicker was
     * ramped to 0.30 under 20 m on the argument that the PBR solve takes over
     * up close — but on a BACKLIT hull there is no key light to take over, so
     * that just removed the only term with any edge in it and left the smooth
     * dome. Move energy from the dome to the graze: same mean, more variance,
     * and the variance lands on the lands, the sheer, the stem and the mast,
     * which is where the reference plates put it. */
    const nearRim = (o.nearRim !== undefined ? o.nearRim : 0.30).toFixed(3);
    const tag = `|sl${rim}:${sky}:${wet}:${pw}:${matt}:${domeCap}:${farLift}:${shd}:${nearSky}:${nearRim}`;
    const prevKey = mat.customProgramCacheKey;
    mat.customProgramCacheKey = () => (prevKey ? prevKey.call(mat) : '') + tag;
    const prev = mat.onBeforeCompile;
    mat.onBeforeCompile = (sh, r) => {
      if (prev) prev.call(mat, sh, r);
      Object.assign(sh.uniforms, LIGHT_U);
      sh.vertexShader = VSHIP_PARS
        + sh.vertexShader.replace('#include <project_vertex>', VSHIP_Y);
      let f = 'varying float vShipY;\nvarying float vSheerD;\nuniform vec3 uSunDirV;\nuniform vec3 uUpV;\n'
        + 'uniform vec3 uSunRim;\nuniform vec3 uSkyBnc;\nuniform vec3 uSkyTop;\nuniform vec3 uSkyHorz;\n'
        + 'uniform vec3 uFoamCol;\n'
        + 'uniform float uSkyGain;\nuniform float uRimGain;\nuniform float uFoamGain;\n'
        + OCC_GLSL
        + sh.fragmentShader;
      if (o.wet || o.matt) {
        /* Tarred, salt-dried oak is MATT. oakPlanks' roughness map runs
         * 0.62-1.0, and at ~0.73 on an albedo this dark the environment
         * specular is the dominant term on the whole topside: measured at 12 m
         * the hull rendered as one soft chrome sweep with every strake, land
         * and rivet erased inside it. F0 is 0.04 and the planking is 0.03, so
         * the sheen was literally brighter than the timber. Matting it first is
         * what lets the geometry come back.
         *
         * Soaked timber IS glossy, and that gloss is most of what makes a wet
         * band read — but the gloss belongs ONLY to the strip the sea is
         * washing right now. Below the wash the timber is fouled, weeded and
         * matt, so roughness goes UP again, not down. */
        f = f.replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
          {
            roughnessFactor = mix( roughnessFactor, 0.97, ${matt} );
            float wBand = exp( -pow( ( vShipY - 0.04 ) / 0.26, 2.0 ) );
            float wDeep = smoothstep( -0.20, -0.70, vShipY );
            roughnessFactor = mix( roughnessFactor, 0.40, ${wet} * wBand );
            roughnessFactor = mix( roughnessFactor, 0.94, ${wet} * wDeep );
          }`);
      }
      f = f.replace('#include <tonemapping_fragment>', `
        {
          vec3 sN = normalize( normal );
          vec3 sV = normalize( vViewPosition );
          float sNV   = clamp( dot( sN, sV ), 0.0, 1.0 );
          float sNL   = dot( sN, uSunDirV );          // how the sun sees this facet
          float sEdge = pow( 1.0 - sNV, ${pw} );      // silhouette weight
          float sBack = clamp( -dot( sV, uSunDirV ), 0.0, 1.0 );
          // hemisphere wrap, NOT a clamped N.up: a vertical plank still sees half
          // the dome, and clamping it to zero is what flattens the topsides to black
          float sUp   = dot( sN, uUpV ) * 0.5 + 0.5;
          /* The added light is BOUNCE — it is reflected by the surface, so it
           * has to be weighted by the surface's own albedo. The old affine
           * remap floored that weight at 0.30, which adds a flat ~0.09 of
           * radiance to planking whose entire value ladder spans 0.010 to
           * 0.032. Brightest and darkest pixel on a plank then land within
           * twenty percent of each other, which is exactly why 31 m of clinker
           * came out as one smooth wall and why the hull measured the same rgb
           * as the water behind it. Keep a small floor so tar is never
           * literally unlit, and get the LEVEL back from the gains and from a
           * less black albedo, not from a constant. */
          float sAlb  = clamp( dot( diffuseColor.rgb, vec3( 0.32, 0.56, 0.12 ) ) * 5.5, 0.03, 1.0 );
          // The floor was 0.09, which on tarred oak sitting at 0.015 linear
          // means the "bounce" arrives eleven times brighter than the surface
          // reflecting it. Bounce is proportional to albedo; keep a floor only
          // so tar is never literally unlit, and get the LEVEL from the
          // distance ramp, which is where it is actually needed.
          float sAlbS = 0.035 + 0.965 * sAlb;
          // The kicker exists to stop the ship being a hole in a WIDE frame. Up
          // close the PBR solve is already doing that job and the rim only
          // bleaches, so fade it down under ~20 m and hand over.
          float sFar  = smoothstep( 18.0, 95.0, length( vViewPosition ) );
          /* THE WARM KICKER.
           * What the reference plates actually show is a GRAZE: a low sun
           * skimming a surface that is nearly edge-on to the camera and turned
           * even slightly toward the light. That is the capping rail, the stem
           * and stern posts, the mast, the yard and the crown of every shield —
           * and nothing else. The old term was a broad Fresnel times a wrap
           * that never reached zero, so it fired weakly across the entire
           * shaded broadside instead. Measured, it delivered 1.4 percent of
           * uSunRim: a wash, not a rim, and invisible at every distance.
           * smoothstep on N.L is what makes it a rim — it is genuinely zero on
           * the side of the ship the sun cannot see. */
          /* THE SHIP'S OWN SHADOW.
           * Solved here rather than in the shadow map because main.js's single
           * sun frustum does not contain this hull in the close shots. Applied
           * as a multiply on everything already accumulated, weighted by how
           * much of the sun this facet could have seen in the first place —
           * shading a surface that is already turned away from the light just
           * makes it black. */
          float sOcc = vvOcc( -vViewPosition, uSunDirV ) * ${shd};
          gl_FragColor.rgb *= 1.0 - sOcc * clamp( sNL, 0.0, 1.0 ) * 0.66;
          float sLit  = smoothstep( -0.40, 0.28, sNL ) * ( 1.0 - sOcc * 0.85 );
          /* The kicker is a BACKLIT device. On the sunny side of the hull the
           * direct solve already has the surface, and a grazing term on top of
           * it laid a soft chrome sweep down the tangent band of the topsides —
           * one bright longitudinal streak that was the loudest feature on the
           * planking. A 0.30 floor is what let it fire in a front-lit frame;
           * 0.10 costs the money shot almost nothing (sBack is 0.86 there) and
           * takes the streak out. */
          float sGraze = sEdge * sLit * ( 0.10 + 0.90 * sBack );
          /* Second, softer lobe on everything the low sun can reach across the
           * top: the rail cap, the gunwale bevel, the sheer strake's lit edge,
           * the deck beams. This is the term that draws the sheer line. */
          float sTop  = smoothstep( 0.02, 0.60, sNL ) * smoothstep( 0.28, 0.88, sUp );
          gl_FragColor.rgb += uSunRim * ( ( sGraze * 4.0 + sTop * 1.15 ) * ${rim} * uRimGain )
            * sAlbS * ( ${nearRim} + ( 1.0 - ${nearRim} ) * sFar );
          /* THE COOL BOUNCE.
           * A horizontal surface sees the whole dome, a vertical one sees half
           * of it, and the difference between those two is most of the value
           * ladder on a backlit ship. At 0.34 + 0.66*sUp^2 a vertical topside
           * collected 0.51 against the deck's 1.0 — nowhere near enough
           * separation, which is why the broadside sat at the same value as the
           * sea. Sharpened, so upper surfaces read cool and lit and the
           * topsides stay a dark shape. */
          /* Near/far split widened. At 0.62 near, this term was lighting a
           * deck the camera is standing ON as brightly as a hull seen at 70 m
           * — which is why the deck, the barrels, the chests and the inboard
           * topsides all came out as pale grey plastic while the wide shot
           * still read as a hole. The wide shot is the only place this is
           * doing work; take it out of the close ones. */
          /* ...but that near/far split is a HULL calibration and it was being
           * applied to the rigging as well. A 19 mm shroud seen from the deck
           * at 6 m therefore got 0.38 of a term that was already small, and
           * the whole rig measured 0.02 display against a 0.59 sky: black
           * wire, stair-stepping along every edge. A rope is not a broad
           * surface the camera is standing on — there is no bleach risk on a
           * two-pixel cylinder — so the near floor is per-material now. */
          float sDome = min( 0.13 + 0.87 * pow( sUp, 2.4 ), ${domeCap} );
          /* Same energy as before, split by orientation into the cold zenith
           * lobe and the warm horizon band. A deck plank and the topside plank
           * beside it now differ in HUE as well as value, which is the whole
           * point: on a backlit hull the value ladder is only a few percent
           * wide and hue is the only axis left with any room in it. */
          float sUpF = clamp( dot( sN, uUpV ), 0.0, 1.0 );
          vec3 sSkyC = mix( uSkyHorz, uSkyTop, sUpF * sUpF );
          gl_FragColor.rgb += sSkyC * ( ( sDome + 0.18 * sEdge )
            * ( ${nearSky} + ( 1.04 - ${nearSky} ) * sFar ) * ${sky} * uSkyGain ) * sAlbS;
          /* THE DRAWN SHEER, at range only.
           * At 72 m the topsides are a dark hash with pale specks: the 55 mm
           * lands are sub-pixel and there is no line anywhere telling the eye
           * where the hull ends. vShipY is height above this frame's water, so
           * this band selects the sheer strake and the rail without needing a
           * separate mesh, and it only fires once the geometry has stopped
           * resolving. */
          /* ...and it has to HAND BACK. Past about 200 m the whole freeboard is
           * under two pixels tall, so the 0.80-1.40 band no longer selects the
           * sheer strake — it selects the entire hull, and the ship went light.
           * Measured in the fleet shot at 430 m the hero read as a pale grey
           * sliver BRIGHTER than the sea with the stem and stern posts as two
           * thin black wires, which is the exact inverse of every reference:
           * in ships-e1621969252578 the distant hulls are the DARKEST objects
           * in frame and that is what makes them read as ships at a twentieth
           * scale. So the drawn sheer works from 42 to 180 m, where it is
           * genuinely drawing a line the geometry can no longer draw, and then
           * gives the silhouette back to the dark. */
          /* ...and it is now anchored to the SHEER, not to a height above the
           * water. vShipY moves with every wave and with the reserve-buoyancy
           * lift, so a band defined on it walked down the planking until it was
           * selecting the whole topside and the hull came out brighter than the
           * sea. vSheerD is a property of the lines: 0 on the rail cap, 0.45
           * down the sheer strake, negative on anything standing above the
           * rail. The band cannot drift because the sheer cannot drift.
           *
           * And it is WARM. What draws a hull at 90 m in the reference plates is
           * the low sun catching the capping rail, the stem and the shield tops
           * — one warm line on a dark shape. A neutral lift does not draw a
           * line, it raises a silhouette, which is how the ship stopped being
           * the darkest thing in a frame where it should be. */
          /* ...AND IT IS A RAIL CAP, NOT A TOPSIDE. MEASURED, and this was the
           * single worst number in the module.
           *
           * The band ran from 0.62 m above the rail to 0.52 m below it — over
           * a metre of planking — at a gain that took it to display 0.765
           * against a 0.467 sky in the money shot, with 100 percent of its
           * pixels above 0.60. A rail cap is 0.10-0.15 m. In Myraham2x02 the
           * same cap measures p50 0.129 / p95 0.381 against a 0.790 sky and
           * has NOTHING above 0.60: rail-to-sky 0.16 where this render was
           * 1.64, a ten-fold inversion. The eye then adapts to that white
           * stripe and everything below it — every strake, land, rivet, tar
           * line and patch — falls into the frame's darkest five percent.
           *
           * The intent is right and it IS in the plates: what draws a hull at
           * 90 m is the low sun catching the capping rail. But it is a
           * hairline, not a wash. The band collapses onto the cap alone
           * (0.10 m above to 0.16 m below) and the gain comes down 4x, which
           * is what lets all the lofted lapstrake work underneath survive to
           * the frame. */
          float sVFar = smoothstep( 38.0, 105.0, length( vViewPosition ) )
                      * ( 1.0 - smoothstep( 200.0, 340.0, length( vViewPosition ) ) );
          float sHiB  = smoothstep( -0.10, -0.015, vSheerD ) * ( 1.0 - smoothstep( 0.055, 0.165, vSheerD ) );
          gl_FragColor.rgb += ( uSkyTop * 0.045 + uSunRim * 0.40 * sLit )
            * ( sVFar * sHiB * ${farLift} );
          ${o.wet ? `
          // the boil where the plank leaves the water — this is the line that
          // tells the eye the hull is floating rather than pasted on
          /* Narrow, and BROKEN. At sigma 0.17 with a 0.7-tile modulation this
           * still welded into one continuous glowing tube 31 m long — in a wide
           * backlit frame it was a smooth pale spindle lying along the hull's
           * lower edge, the brightest object on the ship, and it read as a
           * lens flare rather than as water. The hull's u runs one texture tile
           * per 15 m, so a 0.7 multiplier samples almost a constant: the break
           * has to be at the pitch of the grain, not of the tile. Break it up
           * with the surface's OWN texture rather than anything in screen space
           * — a screen-space term beads the seam into a dotted line that swims
           * when the camera moves. */
          float sWlB = 0.18 + 1.45 * texture2D( map, vMapUv * vec2( 5.5, 3.0 ) ).g;
          float sWl = exp( -pow( ( vShipY - 0.05 ) / 0.115, 2.0 ) ) * sWlB;
          // a second, narrow, weak halo just above the wash: water thrown up the
          // topsides drains for half a metre and stays glossy. Anything wider
          // than this stops being a boot-top and becomes a wash over the whole
          // freeboard, which greys the hull out.
          float sWl2 = exp( -pow( ( vShipY - 0.22 ) / 0.42, 2.0 ) );
          gl_FragColor.rgb += uFoamCol * ( ( sWl * ${wet} + sWl2 * ${wet} * 0.07 ) * uFoamGain );` : ''}
        }
        #include <tonemapping_fragment>`);
      sh.fragmentShader = f;
    };
    return mat;
  }

  /**
   * The sail is the other half of the problem. Real canvas transmits: with the
   * sun behind it the cloth lights up and everything sewn to it — bolt ropes,
   * reef points, the yard — silhouettes against the glow. It is the single most
   * recognisable image in the genre and a plain opaque BRDF cannot produce it.
   */
  function addSailLight(mat, gain = 0.17) {
    const g = gain.toFixed(4);
    mat.customProgramCacheKey = () => 'shipSailTrans' + g;
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, LIGHT_U);
      sh.fragmentShader = 'uniform vec3 uSunDirV;\nuniform vec3 uUpV;\nuniform vec3 uSunCol;\n'
        + 'uniform vec3 uSunRim;\nuniform vec3 uSkyBnc;\n'
        + sh.fragmentShader.replace('#include <tonemapping_fragment>', `
        {
          vec3 sN = normalize( normal );
          vec3 sV = normalize( vViewPosition );
          // how much of the cloth the sun is hitting from the far side
          float sBackN = clamp( -dot( sN, uSunDirV ), 0.0, 1.0 );
          // Forward-scattering lobe: brightest looking straight through at the
          // sun. At power 3.2 the lobe was so tight that only a hand's width of
          // a twelve-metre sail was ever inside it, so the whole sheet lived on
          // the flat 0.34 base term and rendered as one value. Canvas is a thick
          // diffusing medium, not a lens — the lobe is broad.
          vec3  sT   = normalize( uSunDirV + sN * 0.55 );
          float sFwd = pow( clamp( dot( -sV, sT ), 0.0, 1.0 ), 2.1 );
          /* BEER-LAMBERT THROUGH THE WEAVE — and this is the term that decides
           * whether a backlit sail has creases in it.
           *
           * The old model was linear in sBackN, and sBackN is CLAMPED at 1. In
           * this shot the sun is close to square behind the sheet, so sBackN
           * sits at the clamp and a fold swinging the normal a full 25 degrees
           * moved it from 1.0 to 0.906 — a ten percent modulation on a term
           * that owns nearly all the sail's value. The cloth measured an
           * interquartile spread of 0.01-0.03 display over a square metre and
           * read as a printed card, and no amount of extra fold DEPTH could
           * have fixed that, because the geometry was already swinging the
           * tangent through 88 degrees. It was never a geometry problem.
           *
           * Light crossing a slab at incidence theta travels d/cos(theta) of
           * material, so transmission is exp(-k/cos) and a fold turned away
           * from the sun genuinely does pass much less light than one facing
           * it. Same physics as the reference plates, and it cannot saturate:
           * at sBackN 0.906 this is 0.82 rather than 1.0, and it keeps falling
           * all the way to the leech instead of flattening out. */
          float sPath = 1.0 / max( sBackN, 0.16 );
          float sThru = exp( -1.9 * ( sPath - 1.0 ) );
          float sTr  = sThru * ( 0.40 + 1.75 * sFwd );
          // transmitted light is warmer and more saturated than reflected light,
          // and paint on the cloth blocks it — that is what silhouettes the sigil
          /* The transmitted tint was (1.0, 0.80, 0.55). Multiplied onto an
           * oxblood field it squares the chroma, and the leech bands came out
           * at rgb 88/35/27 — a fully saturated orange, the loudest and most
           * saturated object in a frame whose entire palette is blue-grey.
           * Warm is right (this is low sun through deep air AND through wool);
           * neon is not. */
          gl_FragColor.rgb += uSunCol * vec3( 1.0, 0.86, 0.70 ) * diffuseColor.rgb * ( sTr * ${g} );
          // Reflected terms have to be tinted by albedo too. Added flat they wash
          // the cloth to a blue-white sheet and bury the raven completely — the
          // paint has to block the sky bounce the same way it blocks the sun.
          vec3 sPaint = clamp( diffuseColor.rgb * 2.6 + 0.10, 0.0, 1.0 );
          /* THE FOLD SHADING.
           * Both terms below used to be view-independent across the whole
           * sheet: a Fresnel rim and a flat hemisphere wrap, which between
           * them added the SAME value to the crown of a crease and to the
           * bottom of it. Over twelve metres of cloth that washed out exactly
           * the N.L variation the creases exist to produce, and the sail
           * rendered as a printed card. Weighting both by the same sBackN the
           * transmission uses means every fold now swings all three terms
           * together and the cusps finally throw a value. */
          float sRim = pow( 1.0 - clamp( dot( sN, sV ), 0.0, 1.0 ), 2.6 );
          gl_FragColor.rgb += uSunRim * ( sRim * 0.42 * sBackN ) * ( 0.35 + 0.65 * sPaint );
          /* The dome term. At 0.095 this was the smallest of the three and the
           * sail measured 0.080 median against a 0.298 sea — the darkest large
           * object in a frame it is supposed to be the subject of. It is also
           * the ONLY term here that does not vanish when the sun is not behind
           * the cloth, so it is what stops the sail dying on the other tack. */
          /* HOLD THE DYE INTO THE SHADOW.
           * Measured down the drop the cloth ran rgb 81/47/38 at the luff
           * (R/B 2.13), 48/36/27 at mid (1.78) and 23/20/22 at the foot
           * (1.05) — madder at the head and neutral grey at the hem, with no
           * oxblood left in the bottom third at all. The cause is this term:
           * the dye is MULTIPLIED into the surface while a blue-grey dome is
           * ADDED on top of it, so as the transmitted light dies away down the
           * sheet the only thing left is sky colour. Real dyed wool does not
           * desaturate as it darkens, it goes deeper — the chroma is in the
           * fibre, not in the light. Carrying the cloth's own hue in the
           * bounce is what keeps the foot oxblood instead of grey, and it also
           * stops the saturated luff panel reading as a different material
           * bolted onto a neutral sail. */
          vec3 sHueN = diffuseColor.rgb / max( max( diffuseColor.r,
            max( diffuseColor.g, diffuseColor.b ) ), 1e-3 );
          vec3 sDomeC = mix( uSkyBnc, uSkyBnc * ( 0.30 + 1.05 * sHueN ), 0.72 );
          gl_FragColor.rgb += sDomeC * ( clamp( dot( sN, uUpV ) * 0.5 + 0.5, 0.0, 1.0 )
            * 0.17 * ( 0.30 + 0.70 * sBackN ) ) * sPaint;
        }
        #include <tonemapping_fragment>`);
    };
    return mat;
  }

  /* nearSky down, nearRim up, by about the same energy: the clinker lands are
   * 55 mm and subtend nearly three pixels at 25 m, so they are perfectly
   * resolvable — they simply had no term with an edge in it to resolve. */
  /* The wide shots still read the ship as a flat dark silhouette, and with the
   * drawn sheer cut back 4x the separation has to come from the BROAD terms
   * instead of from one line: a cool sky bounce on everything facing up and a
   * warm graze wherever the low sun skims a limb. That is how the sail already
   * separates from the water, and it is what makes the hull one continuous
   * tone the eye reads as timber rather than a hole in the sea. */
  /* domeCap, measured: the INBOARD face of the far bulwark and the rail behind
   * it are turned up at the sky, so sUp is near 1 there and they collected the
   * whole hemisphere — the one band on the ship that came out lighter than it
   * should. Capping the dome takes about a tenth off that band and nothing at
   * all off the topsides, which are vertical. Topside now measures p50 0.102
   * with a p25->p75 of 0.077->0.139 against a 0.467 sky: hull-to-sky 0.22
   * where the plates sit at 0.163-0.169, and the spread is Myraham's
   * 0.089-0.131 almost exactly. */
  addShipLight(matHull,   { rim: 1.28, sky: 1.08, wet: 1.00, matt: 0.85, rimPow: 4.2, far: 0.90, nearSky: 0.34, nearRim: 0.62, domeCap: 0.80 });
  // stem, stern post and the mast: the three things the low sun skims first
  addShipLight(matTimber, { rim: 1.30, sky: 0.92, wet: 0.85, matt: 0.72, rimPow: 4.2, nearRim: 0.66 });
  // the spars carry the top of the ship's silhouette against the sky, and the
  // yard is the line that draws the head of the sail — both need a lit limb
  /* ...and rim 1.35 on a spar is a graze term firing along a cylinder that is
   * near-tangent EVERYWHERE, so sEdge is pinned near 1 down its whole length.
   * Measured on the bow frame the yard came out as a solid saturated orange
   * bar — the single loudest object in the shot, with the mast directly below
   * it rendering pure black off the same material. That is not a lit spar,
   * that is a neon tube. Take the graze most of the way out and let the sky
   * dome carry the spar instead: a dome term knows which way is up, so the
   * top of the yard lights and the underside does not, which is what makes a
   * round limb read as round. */
  addShipLight(matSpar,   { rim: 0.62, sky: 1.20, matt: 0.55, rimPow: 3.0, nearSky: 0.90, far: 0.40, nearRim: 0.45 });
  /* The sheer line. It used to be allowed to be much the brightest thing on
   * the ship, and at rim 2.40 it became the ONLY thing on the ship: a hard
   * near-white line following the whole length and turning up at both ends,
   * with a solid void under it. Both plates do the opposite. In Myraham2x02
   * the topmost rail is only SLIGHTLY lighter than the planking below it and
   * the eye finds the sheer by its shape, not by a bright line; the whole hull
   * is one continuous tone that reads as timber. A wet gunwale does catch the
   * sky, but it catches it at about a fifth of a stop over the strake beside
   * it, not at four stops. */
  /* Measured after the band was narrowed: cap p50 0.080 / p95 0.306 against a
   * 0.464 sky, i.e. rail-to-sky 0.17 where Myraham2x02 measures 0.16. That is
   * the target hit. rim carries a little more than the hull's so the cap keeps
   * its quarter-stop lead once the planking came back down. */
  addShipLight(matRail,   { rim: 1.22, sky: 1.10, wet: 0.30, matt: 0.45, rimPow: 3.4, far: 0.34, nearRim: 0.72 });
  addShipLight(matDeck,   { rim: 0.75, sky: 0.72, matt: 0.55, domeCap: 0.52 });
  addShipLight(matIron,   { rim: 0.85, sky: 0.55, rimPow: 3.6, domeCap: 0.70 });
  /* Cordage measured near 0.02 display against a 0.59 sky — pure-black aliased
   * wire, stair-stepping along every edge. The chain: the rope geometry was
   * tinted 0.40/0.36/0.29 over an already-dark 0x53472f base, giving ~0.036
   * linear albedo; sAlb then lands ~0.14, sAlbS ~0.17, so sky:0.32 arrived at
   * about five percent strength. Tarred hemp is not black — in Myraham2x02
   * every shroud and halyard is a pale grey-brown line clearly LIT against the
   * sky, and it is the rigging catching light that gives a ship its third
   * level of scale. The tint fix is at the geometry (below); this is the other
   * half. Target a shroud against sky at 0.22-0.30 display. */
  /* ...and the sky term is the other half of the blue. sky 0.85 with nearSky
   * 0.95 meant almost the whole of a cordage pixel WAS the sky bounce, which
   * is why every line came out at 61 percent of the sky on all three
   * channels. Cut it to a third and put a little of the energy back into the
   * warm graze, which is the term that knows where the sun is. A shroud now
   * silhouettes dark and warm against a bright sky, the way it does in both
   * plates, instead of reading as blue-grey wire drawn over the frame. */
  addShipLight(matRope,   { rim: 0.62, sky: 0.30, rimPow: 2.4, nearSky: 0.62 });
  // sail furniture: see the note on matCord
  addShipLight(matCord,   { rim: 0.22, sky: 0.34, rimPow: 1.6, nearSky: 0.66 });
  addShipLight(matWool,   { rim: 0.95, sky: 0.80, domeCap: 0.70 });
  // Deck cargo: a lid faces straight up, so sUp = 1 hands it the whole dome.
  addShipLight(matCargo,  { rim: 0.48, sky: 0.40, matt: 0.80, rimPow: 3.8, domeCap: 0.32 });

  /* ================================================================ */
  /* 1. HULL — line off the girth, then plank her                      */
  /* ================================================================ */

  /* per station, invert arc length to find the g of every strake edge */
  const swSum = STRAKE_W.reduce((a, b) => a + b, 0);
  const cumW = [0];
  for (let k = 0; k < NSTRAKE; k++) cumW.push(cumW[k] + STRAKE_W[k] / swSum);

  const NSUB = 128;
  const bnd = [];        // bnd[station][edge] = g
  const tmpA = new T.Vector3(), tmpB = new T.Vector3();
  for (let i = 0; i < NST; i++) {
    const tau = i / (NST - 1);
    const gs = [], ls = [];
    let acc = 0;
    sect(tau, 0, tmpA);
    gs.push(0); ls.push(0);
    for (let j = 1; j <= NSUB; j++) {
      const g = j / NSUB;
      sect(tau, g, tmpB);
      acc += Math.hypot(tmpB.x - tmpA.x, tmpB.y - tmpA.y);
      tmpA.copy(tmpB);
      gs.push(g); ls.push(acc);
    }
    const total = acc || 1;
    const row = [];
    let cur = 0;
    for (let k = 0; k <= NSTRAKE; k++) {
      const want = cumW[k] * total;
      while (cur < NSUB && ls[cur + 1] < want) cur++;
      const l0 = ls[cur], l1 = ls[Math.min(cur + 1, NSUB)];
      const f = l1 > l0 ? (want - l0) / (l1 - l0) : 0;
      row.push(clamp(gs[cur] + (gs[Math.min(cur + 1, NSUB)] - gs[cur]) * f, 0, 1));
    }
    bnd.push(row);
  }

  /* --- weathering: everything that has happened to this hull -------- */
  /* Two repairs, on two different strakes, at two different stations, one a
   * side. No shipwright scarfs the same plank in on both sides of a hull. */
  const REPAIR_K = 6, REPAIR_Z0 = -2.4, REPAIR_Z1 = 5.6;          // starboard
  const REPAIR2_K = 9, REPAIR2_Z0 = -9.1, REPAIR2_Z1 = -3.6;      // port
  const _wc = new T.Color();
  /**
   * side is REQUIRED for anything planked. hullTint used to take x and then
   * use only Math.abs(x), and mk() passes the already-mirrored coordinate — so
   * every tar streak, gouge, barnacle patch and salt bleach was identical port
   * and starboard, right down to a repaired strake scarfed in at the same
   * station on both sides. Offsetting the noise fields by a fixed z shift per
   * side costs nothing and breaks the mirror everywhere at once.
   */
  function hullTint(x, y, z, k, side = 1) {
    const ax = Math.abs(x);
    const zs = z + (side < 0 ? 37.1 : 0);
    // tarred oak base, darker low down
    let r = 0.94, g = 0.92, b = 0.90;
    // vertical tar streaks weeping from the rivet lines
    const streak = sat(fbm(zs * 2.6 + ax * 0.4, y * 0.16, 4) * 1.55 - 0.62);
    r *= 1 - streak * 0.42; g *= 1 - streak * 0.44; b *= 1 - streak * 0.42;
    // salt bleach on everything the spray reaches and the sun dries
    const bl = smoothstep(0.55, 2.1, y) * sat(fbm(zs * 1.1 + 11, y * 1.4, 4) * 1.7 - 0.5);
    r = lerp(r, 1.42, bl * 0.55); g = lerp(g, 1.40, bl * 0.55); b = lerp(b, 1.34, bl * 0.55);
    // wet band and green slime below the waterline
    const wet = smoothstep(0.46, -0.06, y);
    r = lerp(r, 0.30, wet * 0.86); g = lerp(g, 0.38, wet * 0.86); b = lerp(b, 0.30, wet * 0.86);
    const deep = smoothstep(-0.12, -0.75, y);
    r = lerp(r, 0.22, deep * 0.7); g = lerp(g, 0.31, deep * 0.7); b = lerp(b, 0.24, deep * 0.7);
    // barnacle crust concentrated in the boot-top band
    const band = Math.exp(-Math.pow((y + 0.12) / 0.42, 2));
    const bn = Math.pow(sat(1 - worley2(zs * 3.4, y * 4.6 + 20).f1 * 2.3), 3) * band;
    r = lerp(r, 1.15, bn * 0.7); g = lerp(g, 1.12, bn * 0.7); b = lerp(b, 1.00, bn * 0.7);
    // gouges and scrapes above the water
    const gou = Math.pow(sat(1 - worley2(zs * 0.55 + 40, y * 1.7).f1 * 2.9), 4) * smoothstep(0.0, 0.5, y);
    r = lerp(r, 1.30, gou * 0.5); g = lerp(g, 1.20, gou * 0.5); b = lerp(b, 1.02, gou * 0.5);
    // the repaired strakes — newer, paler timber, still unsoaked with tar.
    // One a side, different plank, different station.
    if (side > 0 && k === REPAIR_K && z > REPAIR_Z0 && z < REPAIR_Z1) {
      const e = smoothstep(REPAIR_Z0, REPAIR_Z0 + 0.5, z) * (1 - smoothstep(REPAIR_Z1 - 0.5, REPAIR_Z1, z));
      r = lerp(r, 1.36, e * 0.8); g = lerp(g, 1.22, e * 0.8); b = lerp(b, 0.96, e * 0.8);
    }
    if (side < 0 && k === REPAIR2_K && z > REPAIR2_Z0 && z < REPAIR2_Z1) {
      const e = smoothstep(REPAIR2_Z0, REPAIR2_Z0 + 0.45, z) * (1 - smoothstep(REPAIR2_Z1 - 0.45, REPAIR2_Z1, z));
      r = lerp(r, 1.30, e * 0.7); g = lerp(g, 1.18, e * 0.7); b = lerp(b, 0.94, e * 0.7);
    }
    _wc.setRGB(sat(r), sat(g), sat(b));
    return _wc;
  }

  const hullM = new Mesher();
  const rivets = [];            // {p, n} for the instanced rivet field
  // The land's own face points along the girth, so it still catches the sky
  // bounce and used to read as a WHITE pinstripe. A lapped plank shows a dark
  // shadow line under the land and a lit edge above it, in that order.
  const CAULK = 0.12;

  const P = new T.Vector3(), Nv = new T.Vector3();
  const cache = new Map();
  function pn(tau, g, i) {
    const key = i * 4096 + Math.round(g * 4095);
    let e = cache.get(key);
    if (!e) {
      e = { p: sect(tau, g, new T.Vector3()).clone(), n: sectNormal(tau, g, new T.Vector3()).clone() };
      cache.set(key, e);
    }
    return e;
  }

  for (let k = 0; k < NSTRAKE; k++) {
    const off = k * LAND;
    for (const side of [1, -1]) {
      const flip = side > 0;
      let prevOuter = null, prevInner = null, prevLand = null, prevTop = null;
      for (let i = 0; i < NST; i++) {
        const tau = i / (NST - 1);
        const gLo = bnd[i][k], gHi = bnd[i][k + 1];
        const lo = pn(tau, gLo, i), hi = pn(tau, gHi, i);
        const gSh = gLo + (gHi - gLo) * 0.16;      // the shaded foot of the plank
        const sh = pn(tau, gSh, i);
        // oakPlanks runs its grain along texture-u at ~54 cycles a tile, and the
        // HEIGHT field it builds its normal map from runs at 132. At z/2.35 that
        // put a raised grain line every 2 cm along a 28 m hull and the topsides
        // came out looking machined — brushed metal, not timber. One tile per
        // 15 m lands the grain at a hand's width and lets it stretch along the
        // plank, which is the way oak actually grows.
        const uu = lo.p.z / 15.0;
        const vRow = (k % 4) * 0.25;

        const mk = (e, o, vv, cf) => {
          const px = (e.p.x + e.n.x * o) * side, py = e.p.y + e.n.y * o, pz = e.p.z + e.n.z * o;
          const c = hullTint(px, py, pz, k, side);
          const f = cf;
          return hullM.v(px, py, pz, e.n.x * side, e.n.y, e.n.z, uu, vv, c.r * f, c.g * f, c.b * f);
        };
        const mkN = (e, o, nx, ny, nz, vv, cf) => {
          const px = (e.p.x + e.n.x * o) * side, py = e.p.y + e.n.y * o, pz = e.p.z + e.n.z * o;
          const c = hullTint(px, py, pz, k, side);
          return hullM.v(px, py, pz, nx * side, ny, nz, uu, vv, c.r * cf, c.g * cf, c.b * cf);
        };

        /* Outer face of the plank, in three rows so the foot can carry a real
         * shadow line. Two rows can only ever give a smooth gradient, and a
         * smooth gradient is exactly what made the topsides a featureless wall.
         * The ramp is steeper than it was: with the separation light now
         * weighted by albedo instead of carrying a 0.30 constant floor, this
         * ratio survives to the frame instead of being flooded flat, so it is
         * worth spending. Foot to lit edge is now better than 5:1, which is
         * roughly what a 55 mm land under a broad sky actually does. */
        const oB = mk(lo, off, vRow + 0.02, 0.24);        // hard dark line where the lap starts
        const oM = mk(sh, off, vRow + 0.055, 0.46);       // the plank's lower 15%, still in shade
        const oT = mk(hi, off, vRow + 0.245, 1.22);       // lit edge just under the next land
        // land (the lap step) — tarred caulking lives in here
        const gtx = (hi.p.x - lo.p.x), gty = (hi.p.y - lo.p.y), gtz = (hi.p.z - lo.p.z);
        const gl = Math.hypot(gtx, gty, gtz) || 1;
        const lB = mkN(lo, off - LAND, -gtx / gl, -gty / gl, -gtz / gl, vRow + 0.005, CAULK);
        const lB2 = mkN(lo, off, -gtx / gl, -gty / gl, -gtz / gl, vRow + 0.02, CAULK);
        // inner face
        const iB = mkN(lo, off - LAND, -lo.n.x, -lo.n.y, -lo.n.z, vRow + 0.01, 0.60);
        const iT = mkN(hi, off - LAND, -hi.n.x, -hi.n.y, -hi.n.z, vRow + 0.24, 0.66);
        // top edge of the plank, seen from inboard
        const tA = mkN(hi, off - LAND, gtx / gl, gty / gl, gtz / gl, vRow + 0.245, 0.45);
        const tB = mkN(hi, off, gtx / gl, gty / gl, gtz / gl, vRow + 0.248, 0.45);

        if (i > 0) {
          hullM.quad(prevOuter[0], oB, oM, prevOuter[1], flip);
          hullM.quad(prevOuter[1], oM, oT, prevOuter[2], flip);
          hullM.quad(prevLand[0], lB, lB2, prevLand[1], flip);
          hullM.quad(prevInner[0], iB, iT, prevInner[1], !flip);
          hullM.quad(prevTop[0], tA, tB, prevTop[1], !flip);
        }
        prevOuter = [oB, oM, oT]; prevLand = [lB, lB2]; prevInner = [iB, iT]; prevTop = [tA, tB];

        // A clenched rove every third station. At every station this was 2,684
        // instances of a 30 mm bead that produced no pixels in any frame and ate
        // a third of the module's triangle budget.
        if (i % 3 === 0) {
          const rr = 0.30;
          rivets.push({
            x: (lo.p.x + lo.n.x * (off - LAND * 0.45)) * side,
            y: lo.p.y + lo.n.y * (off - LAND * 0.45) + gty / gl * rr * 0.05,
            z: lo.p.z + lo.n.z * (off - LAND * 0.45),
            nx: lo.n.x * side, ny: lo.n.y, nz: lo.n.z,
          });
        }
      }
    }
  }
  const hullGeo = hullM.geo();
  const hullMesh = new T.Mesh(hullGeo, matHull);
  hullMesh.castShadow = true; hullMesh.receiveShadow = true;
  hullG.add(hullMesh);

  /* rivets — a clenched iron rove every hand's width down every seam.
   * Six triangles each: a hexagonal rove with a domed centre. Seen from
   * outboard that is all of it there ever was, and it costs a third of what
   * an icosahedron did. Bigger too, so it finally registers at 20 m. */
  {
    const rm = new Mesher();
    const cIdx = rm.v(0, 0, 0.026, 0, 0, 1, 0.5, 0.5, 1, 1, 1);
    const ring = [];
    for (let j = 0; j < 6; j++) {
      const a = (j / 6) * Math.PI * 2 + 0.26;
      ring.push(rm.v(Math.cos(a) * 0.046, Math.sin(a) * 0.046, 0,
        Math.cos(a) * 0.42, Math.sin(a) * 0.42, 0.91, 0.5, 0.5, 1, 1, 1));
    }
    for (let j = 0; j < 6; j++) rm.tri(cIdx, ring[j], ring[(j + 1) % 6]);
    const rg = rm.geo();
    /* 902 x 46 mm roves are honest detail at 10 m and pure noise at 70: at that
     * range each one lands well inside a pixel and the whole topside came out
     * as a dark hash with random pale specks in it, which is worse than no
     * rivets at all. Collapse each instance to its own origin past ~30 m — the
     * triangles still rasterise but they cover nothing, and the hash goes. */
    const rivMat = new T.MeshStandardMaterial({
      color: 0x4a4640, roughness: 0.58, metalness: 0.65, envMapIntensity: 0.5,
    });
    rivMat.customProgramCacheKey = () => 'shipRivetFade';
    rivMat.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
        {
          float rvD = -( modelViewMatrix * instanceMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).z;
          transformed *= 1.0 - smoothstep( 26.0, 38.0, rvD );
        }`);
    };
    const im = new T.InstancedMesh(rg, rivMat, rivets.length);
    const m4 = new T.Matrix4(), qz = new T.Quaternion(), up = new T.Vector3(0, 0, 1), nv = new T.Vector3();
    const sc = new T.Vector3(1, 1, 1);
    for (let i = 0; i < rivets.length; i++) {
      const r = rivets[i];
      nv.set(r.nx, r.ny, r.nz).normalize();
      qz.setFromUnitVectors(up, nv);
      const s = 0.82 + R() * 0.44;
      sc.set(s, s, 1);
      m4.compose(new T.Vector3(r.x, r.y, r.z), qz, sc);
      im.setMatrixAt(i, m4);
    }
    im.instanceMatrix.needsUpdate = true;
    im.castShadow = false; im.receiveShadow = true;
    im.frustumCulled = false;
    hullG.add(im);
  }

  /* ---- helpers that read the finished hull ------------------------- */
  const _hp = new T.Vector3();
  function tauOf(z) { return clamp((z - LOA_Z0) / (LOA_Z1 - LOA_Z0), 0, 1); }
  /** outboard half-width of the hull at (z, y) — used to plant everything else */
  function halfWidth(z, y) {
    const tau = tauOf(z);
    let a = 0, b = 1;
    for (let it = 0; it < 18; it++) {
      const mid = (a + b) * 0.5;
      sect(tau, mid, _hp);
      if (_hp.y < y) a = mid; else b = mid;
    }
    sect(tau, (a + b) * 0.5, _hp);
    return _hp.x + NSTRAKE * LAND * 0.55;
  }
  const sheerAt = (z) => SHEER(tauOf(z));
  const sheerHalfW = (z) => { const tau = tauOf(z); sect(tau, 1, _hp); return _hp.x + (NSTRAKE - 1) * LAND; };
  /* the gunwale profile the separation shader anchors its drawn sheer to */
  for (let i = 0; i < WPROF_N; i++) {
    sheerProf[i] = sheerAt(WPROF_Z0 + (WPROF_Z1 - WPROF_Z0) * (i / (WPROF_N - 1)));
  }

  /* ================================================================ */
  /* 2. KEEL, STEM AND STERN POSTS                                     */
  /* ================================================================ */
  const timber = [];

  /* keel — a deep T-section timber under the garboards */
  {
    const n = HI ? 90 : 50;
    const m = new Mesher();
    const rows = [];
    for (let i = 0; i <= n; i++) {
      const tau = i / n;
      sect(tau, 0, _hp);
      const drop = 0.44 * (1 - Math.pow(Math.abs(tau * 2 - 1), 2.2));
      const w = 0.085 + 0.055 * (1 - Math.pow(Math.abs(tau * 2 - 1), 3));
      const y0 = _hp.y, y1 = _hp.y - drop;
      const z = _hp.z;
      const c = hullTint(0, (y0 + y1) * 0.5, z, -1);
      const row = [
        m.v(w, y0, z, 1, 0, 0, z / 2.0, 0, c.r * 0.8, c.g * 0.85, c.b * 0.8),
        m.v(w * 0.75, y1, z, 1, 0, 0, z / 2.0, 0.4, c.r * 0.7, c.g * 0.78, c.b * 0.7),
        m.v(-w * 0.75, y1, z, -1, 0, 0, z / 2.0, 0.6, c.r * 0.7, c.g * 0.78, c.b * 0.7),
        m.v(-w, y0, z, -1, 0, 0, z / 2.0, 1, c.r * 0.8, c.g * 0.85, c.b * 0.8),
      ];
      rows.push(row);
    }
    for (let i = 0; i < n; i++) {
      m.quad(rows[i][0], rows[i][1], rows[i + 1][1], rows[i + 1][0], true);
      m.quad(rows[i][1], rows[i][2], rows[i + 1][2], rows[i + 1][1], true);
      m.quad(rows[i][2], rows[i][3], rows[i + 1][3], rows[i + 1][2], true);
    }
    const kg = m.geo();
    kg.computeVertexNormals();
    timber.push(kg);
  }

  /* the posts: a profile curve swept with a narrow blade section */
  function postCurve(bow) {
    // control points in the centreplane, from the hull end up to the head
    const s = bow ? -1 : 1;
    const z0 = bow ? LOA_Z0 : LOA_Z1;
    const y0 = bow ? KEELY(0) : KEELY(1);
    const pts = bow ? [
      new T.Vector3(0, y0 - 0.30, z0 + 0.55),
      new T.Vector3(0, y0 + 0.05, z0 - 0.10),
      new T.Vector3(0, 0.95, z0 - 0.72),
      new T.Vector3(0, 2.10, z0 - 1.12),
      new T.Vector3(0, 3.30, z0 - 1.36),
      new T.Vector3(0, 4.45, z0 - 1.48),
      new T.Vector3(0, 5.35, z0 - 1.40),
      new T.Vector3(0, 6.05, z0 - 1.10),
    ] : [
      new T.Vector3(0, y0 - 0.28, z0 - 0.55),
      new T.Vector3(0, y0 + 0.05, z0 + 0.10),
      new T.Vector3(0, 0.90, z0 + 0.66),
      new T.Vector3(0, 2.00, z0 + 1.02),
      new T.Vector3(0, 3.10, z0 + 1.22),
      new T.Vector3(0, 4.20, z0 + 1.24),
      new T.Vector3(0, 5.05, z0 + 1.02),
      new T.Vector3(0, 5.55, z0 + 0.60),
    ];
    void s;
    return new T.CatmullRomCurve3(pts, false, 'catmullrom', 0.35);
  }
  const stemCurve = postCurve(true);
  const sternCurve = postCurve(false);

  function postGeo(curve, bow) {
    const n = HI ? 64 : 36;
    const pts = curve.getPoints(n);
    const m = new Mesher();
    const rows = [];
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const p = pts[i];
      const tan = curve.getTangent(t);
      // blade cross-section: thin athwartships, deep fore-and-aft, tapering upward
      const w = lerp(0.20, 0.085, Math.pow(t, 0.8));
      const d = lerp(0.62, 0.20, Math.pow(t, 0.7)) * (1 + 0.55 * Math.exp(-Math.pow((t - 0.14) / 0.16, 2)));
      const fz = new T.Vector3(0, -tan.z, tan.y).normalize();  // in-plane perpendicular
      const c = hullTint(0, p.y, p.z, -1);
      const row = [];
      for (let j = 0; j < 8; j++) {
        const a = (j / 8) * Math.PI * 2;
        const ex = Math.cos(a) * w, ey = Math.sin(a) * d;
        // t*4 put 216 grain streaks up a 7 m post and it read as a hairbrush
        row.push(m.v(p.x + ex, p.y + fz.y * ey, p.z + fz.z * ey, Math.cos(a), 0, Math.sin(a),
          t * 0.6, j / 8, c.r * 0.86, c.g * 0.9, c.b * 0.86));
      }
      rows.push(row);
    }
    for (let i = 0; i < n; i++) for (let j = 0; j < 8; j++)
      m.quad(rows[i][j], rows[i][(j + 1) % 8], rows[i + 1][(j + 1) % 8], rows[i + 1][j], bow);
    const g = m.geo();
    g.computeVertexNormals();
    return g;
  }
  timber.push(postGeo(stemCurve, false), postGeo(sternCurve, true));

  /* the stepped lands where each strake dies into the post rabbet */
  for (const bow of [true, false]) {
    const idx = bow ? 0 : NST - 1;
    for (let k = 0; k < NSTRAKE; k++) {
      const tau = bow ? 0 : 1;
      const gm = (bnd[idx][k] + bnd[idx][k + 1]) * 0.5;
      const e = pn(tau, gm, idx);
      // bx() is a hoisted function declaration further down this same scope:
      // BoxGeometry's per-face 0..1 UVs squash a whole tile onto a 130 mm block
      const b = bx(0.13, 0.19, 0.34, 0.9);
      place(b, 0, e.p.y, e.p.z + (bow ? -0.12 : 0.12), 0, 0, 0);
      const c = hullTint(0, e.p.y, e.p.z, k);
      timber.push(normalise(b, { r: c.r * 0.8, g: c.g * 0.85, b: c.b * 0.8 }));
    }
  }

  /* gunwale capping rail + rubbing strake.
   * `hug` makes the band follow the PLANKING at its own height instead of the
   * sheer's half-breadth. Without it the rubbing strake was laid at the sheer's
   * width but 0.62 m down, where the hull has tumbled in — so it stood 0.27 m
   * proud of the shield rack, in front of the discs, and read as a fat lit band
   * running the whole length of the topsides. It was the loudest feature on the
   * hull and it was an accident of construction. */
  function sheerBand(yOff, wOut, hh, tint, hug = false) {
    const n = HI ? 110 : 66;
    const m = new Mesher();
    for (const side of [1, -1]) {
      const rows = [];
      for (let i = 0; i <= n; i++) {
        const tau = i / n;
        sect(tau, 1, _hp);
        const y = _hp.y + yOff, z = _hp.z;
        const x = (hug ? halfWidth(z, y) - 0.02 : _hp.x + (NSTRAKE - 1) * LAND) * side;
        const nx = side, ext = wOut;
        const c = hullTint(x, y, z, -1, side);
        const cr = c.r * tint, cg = c.g * tint, cb = c.b * tint;
        const uz = z / 14.0;
        const row = [
          m.v(x + nx * ext, y + hh, z, nx, 0.4, 0, uz, 0.02, cr, cg, cb),
          m.v(x + nx * ext, y - hh, z, nx, -0.4, 0, uz, 0.10, cr * 0.8, cg * 0.8, cb * 0.8),
          m.v(x - nx * ext * 0.55, y - hh, z, -nx, -0.4, 0, uz, 0.16, cr * 0.7, cg * 0.7, cb * 0.7),
          m.v(x - nx * ext * 0.55, y + hh, z, -nx, 0.4, 0, uz, 0.22, cr * 0.9, cg * 0.9, cb * 0.9),
        ];
        rows.push(row);
      }
      for (let i = 0; i < n; i++) for (let j = 0; j < 4; j++) {
        const j2 = (j + 1) % 4;
        m.quad(rows[i][j], rows[i][j2], rows[i + 1][j2], rows[i + 1][j], side < 0);
      }
    }
    const g = m.geo();
    g.computeVertexNormals();
    return g;
  }
  /* The rail and the rubbing strake both have an upward-facing bevel, so both
   * of them collect the sky bounce and both came out as bright pinstripes
   * running the length of a black hull. The rail is allowed to — a wet rail
   * catching the sky IS the sheer line, and it is the one hairline that gives
   * the ship its drawing. The rubbing strake is not: it lives down in the wet
   * and it should read as a dark shadow line, not a second sheer. */
  // and it belongs BELOW the oar ports, at the turn of the bilge where a hull
  // actually takes its rubbing, not up among the shields.
  timber.push(sheerBand(-1.42, 0.055, 0.062, 0.30, true));   // rubbing strake

  const timberMesh = new T.Mesh(merge(timber, { r: 0.86, g: 0.86, b: 0.86 }), matTimber);
  timberMesh.castShadow = true; timberMesh.receiveShadow = true;
  hullG.add(timberMesh);

  /* The capping rail rides alone on matRail so it can be lit as the sheer line
   * rather than as generic timber. A little proud of the old 0.075: the rail is
   * 31 m long and one pixel wide at any distance that matters, so if it is not
   * physically wider than the strake lands it simply is not there. */
  {
    const railMesh = new T.Mesh(
      normalise(sheerBand(0.055, 0.092, 0.082, 1.12), { r: 1.0, g: 0.97, b: 0.92 }), matRail);
    railMesh.castShadow = true; railMesh.receiveShadow = true;
    hullG.add(railMesh);
  }

  /* ================================================================ */
  /* 3. THE DRAGON HEAD — hero sculpt at the stem head                 */
  /* ================================================================ */
  const headParts = [];
  const headOrigin = stemCurve.getPoint(0.965);
  const headG = new T.Group();
  headG.position.copy(headOrigin);
  // A production figurehead REARS: the beast throws its head up and back over
  // the stem so the snout breaks the skyline. At 0.15 the spine ran nearly
  // level and the whole thing read as a beak dipping toward the water.
  headG.rotation.set(0.38, 0, 0);
  headG.scale.setScalar(0.66);       // a carved figurehead, not a whole beast
  hullG.add(headG);

  /* the head is lofted along its own spine; local +Z is the snout, +Y is up */
  {
    const spinePts = [
      new T.Vector3(0, -0.15, 0.05),
      new T.Vector3(0, 0.18, -0.42),
      new T.Vector3(0, 0.52, -0.95),
      new T.Vector3(0, 0.78, -1.55),
      new T.Vector3(0, 0.88, -2.12),
      new T.Vector3(0, 0.80, -2.66),
      new T.Vector3(0, 0.62, -3.10),
    ];
    const spine = new T.CatmullRomCurve3(spinePts, false, 'catmullrom', 0.4);
    const NS = HI ? 62 : 34, NR = HI ? 34 : 20;
    const skull = new Mesher();
    const rows = [];
    // radius profiles along the head: neck -> nape -> brow -> muzzle -> nose
    const RW = ctable([0.30, 0.30, 0.33, 0.40, 0.46, 0.44, 0.36, 0.31, 0.29, 0.27, 0.21]);
    const RH = ctable([0.34, 0.33, 0.36, 0.42, 0.47, 0.42, 0.34, 0.30, 0.28, 0.26, 0.19]);
    // how far the palate is lifted (this is what opens the mouth)
    const PAL = ctable([0.0, 0.0, 0.0, 0.02, 0.10, 0.22, 0.33, 0.40, 0.44, 0.46, 0.44]);
    for (let i = 0; i <= NS; i++) {
      const t = i / NS;
      const p = spine.getPoint(t);
      const rw = RW(t), rh = RH(t), pal = PAL(t);
      const row = [];
      for (let j = 0; j < NR; j++) {
        const a = (j / NR) * Math.PI * 2;
        let ca = Math.cos(a), sa = Math.sin(a);
        let x = rw * ca, y = rh * sa;
        // brow ridge over the eye
        const brow = Math.exp(-Math.pow((t - 0.60) / 0.11, 2)) * Math.exp(-Math.pow((Math.abs(a - Math.PI * 0.5) - 0.62) / 0.42, 2));
        x += ca * brow * 0.10; y += sa * brow * 0.14 + brow * 0.05;
        // cheek / jaw muscle
        const cheek = Math.exp(-Math.pow((t - 0.47) / 0.13, 2)) * Math.exp(-Math.pow((Math.abs(Math.abs(a - Math.PI) - Math.PI * 0.5)) / 0.55, 2));
        x += ca * cheek * 0.16;
        // dorsal crest ridge
        const crest = Math.exp(-Math.pow((a - Math.PI * 0.5) / 0.30, 2));
        y += crest * (0.06 + 0.05 * Math.sin(t * 9.0)) * smoothstep(0.9, 0.35, t);
        // lift the underside to form the palate — this is the roof of the mouth
        const under = sat(-sa);
        y += pal * Math.pow(under, 1.4);
        // squared-off muzzle
        const sq = smoothstep(0.62, 1.0, t);
        x = lerp(x, Math.sign(ca || 1) * Math.pow(Math.abs(ca), 0.62) * rw, sq * 0.55);
        row.push(skull.v(p.x + x, p.y + y, p.z, 0, 0, 0, a / (Math.PI * 2) * 2, t * 2.2, 1, 1, 1));
      }
      rows.push(row);
    }
    for (let i = 0; i < NS; i++) for (let j = 0; j < NR; j++) {
      const j2 = (j + 1) % NR;
      skull.quad(rows[i][j], rows[i][j2], rows[i + 1][j2], rows[i + 1][j], true);
    }
    // cap the snout
    {
      const p = spine.getPoint(1);
      const c = skull.v(p.x, p.y + 0.16, p.z - 0.03, 0, 0, -1, 0.5, 1, 1, 1, 1);
      for (let j = 0; j < NR; j++) skull.tri(c, rows[NS][(j + 1) % NR], rows[NS][j]);
    }
    const sg = skull.geo();
    sg.computeVertexNormals();
    headParts.push(sg);

    /* --- lower jaw, hinged open ------------------------------------- */
    const jawPts = [
      new T.Vector3(0, 0.30, -1.05),
      new T.Vector3(0, 0.12, -1.55),
      new T.Vector3(0, -0.04, -2.05),
      new T.Vector3(0, -0.14, -2.55),
      new T.Vector3(0, -0.18, -2.98),
    ];
    const jawSpine = new T.CatmullRomCurve3(jawPts, false, 'catmullrom', 0.4);
    // A slender jaw on a heavy skull reads as a stick, not a mandible. Give it
    // the mass a carved one has, deepest under the hinge where the muscle is.
    const JW = ctable([0.32, 0.37, 0.36, 0.32, 0.28, 0.24, 0.18]);
    const JH = ctable([0.34, 0.33, 0.28, 0.23, 0.20, 0.17, 0.12]);
    const NJ = HI ? 34 : 20, NJR = HI ? 24 : 14;
    const jm = new Mesher();
    const jrows = [];
    for (let i = 0; i <= NJ; i++) {
      const t = i / NJ;
      const p = jawSpine.getPoint(t);
      const rw = JW(t), rh = JH(t);
      const row = [];
      for (let j = 0; j < NJR; j++) {
        const a = (j / NJR) * Math.PI * 2;
        const ca = Math.cos(a), sa = Math.sin(a);
        let x = rw * Math.sign(ca || 1) * Math.pow(Math.abs(ca), 0.7);
        let y = rh * sa;
        if (sa > 0) y *= 0.55;   // flat top: the tongue / gum line
        row.push(jm.v(p.x + x, p.y + y, p.z, 0, 0, 0, a / (Math.PI * 2) * 2, t * 2, 1, 1, 1));
      }
      jrows.push(row);
    }
    for (let i = 0; i < NJ; i++) for (let j = 0; j < NJR; j++) {
      const j2 = (j + 1) % NJR;
      jm.quad(jrows[i][j], jrows[i][j2], jrows[i + 1][j2], jrows[i + 1][j], true);
    }
    const jg = jm.geo();
    jg.computeVertexNormals();
    // built in skull space; rebase it onto the hinge group's origin
    const JAW_OFF = new T.Vector3(0, -0.30, 1.02);
    jg.translate(JAW_OFF.x, JAW_OFF.y, JAW_OFF.z);
    // Hinge at the actual jaw joint, not at the head's origin: pivoting a 2 m
    // mandible about a point a metre behind it swings the whole thing away from
    // the skull and opens a black void where the joint should be.
    const jawGrp = new T.Group();
    jawGrp.position.set(0, 0.30, -1.02);
    /* 0.20 rad on a 2.05 m head is 11 degrees: too wide to be a closed mouth
     * and far too narrow to be a roar, so it read as a broken hinge. Open it
     * properly and build the inside of the mouth — a tongue and the palate
     * ridge the PAL() table already lifts — so there is something behind the
     * teeth instead of a black void. */
    jawGrp.rotation.x = -0.52;
    headParts.jaw = jg;

    /* the tongue, carved as one blade lying in the jaw */
    {
      const tp = [];
      for (let s = 0; s <= 8; s++) {
        const f = s / 8;
        const p = jawSpine.getPoint(0.18 + f * 0.70);
        tp.push(new T.Vector3(0, p.y + 0.10 - f * 0.03, p.z));
      }
      const tg = tubeGeo(tp, (f) => 0.16 * (1 - Math.pow(f, 2.2) * 0.72) * (0.55 + 0.45 * Math.sin(Math.PI * Math.min(f * 2.4, 1))), 7, 1.4);
      tg.scale(1, 0.42, 1);
      tg.translate(JAW_OFF.x, JAW_OFF.y, JAW_OFF.z);
      headParts.tongue = tg;
    }

    /* --- teeth ------------------------------------------------------
     * Split by row. The lower teeth are built in SKULL space but they belong
     * to the jaw, and the jaw is hinged open — leave them in headG and the
     * bottom row is left hanging in mid-air with a black void under it. */
    const teethUp = [], teethLo = [];
    const RT = rng(0x7ee7);
    for (let s = 0; s < 2; s++) {
      const side = s ? 1 : -1;
      for (let i = 0; i < 9; i++) {
        // no two carved teeth are the same length or stand at the same angle
        const jit = RT();
        const t = 0.42 + i * 0.062 + (RT() - 0.5) * 0.012;
        const up = spine.getPoint(t);
        const len = (0.055 + 0.135 * Math.exp(-Math.pow((i - 2.2) / 2.0, 2))) * (0.72 + jit * 0.62);
        const rad = 0.028 + 0.014 * Math.exp(-Math.pow((i - 2.2) / 2.2, 2));
        const chip = (i === 3 && side > 0) || (i === 6 && side < 0);   // two broken off
        const g = new T.ConeGeometry(rad, chip ? len * 0.42 : len, 6, 1);
        if (chip) g.scale(1, 1, 0.8);
        place(g, side * (RW(t) * 0.80), up.y + PAL(t) * 0.55 - len * 0.42, up.z,
          Math.PI + (RT() - 0.5) * 0.19, (RT() - 0.5) * 0.16, side * (0.07 + RT() * 0.12));
        teethUp.push(g);
        // lower row, set in the jaw — built in jaw space so the hinge carries it
        const t2 = 0.30 + i * 0.075;
        const lp = jawSpine.getPoint(clamp(t2, 0, 1));
        const len2 = (0.05 + 0.10 * Math.exp(-Math.pow((i - 1.6) / 2.0, 2))) * (0.74 + RT() * 0.58);
        const g2 = new T.ConeGeometry(rad * 0.85, len2, 6, 1);
        place(g2, side * (JW(clamp(t2, 0, 1)) * 0.78), lp.y + 0.06 + len2 * 0.42, lp.z,
          (RT() - 0.5) * 0.16, (RT() - 0.5) * 0.14, -side * (0.06 + RT() * 0.11));
        teethLo.push(g2);
      }
    }
    headParts.teeth = merge(teethUp);
    // same rebase as the jaw they are set into, so the hinge carries them
    headParts.teethLo = merge(teethLo);
    headParts.teethLo.translate(JAW_OFF.x, JAW_OFF.y, JAW_OFF.z);

    /* --- eyes: a set orb under a carved lid ------------------------- */
    const eyes = [];
    for (const side of [1, -1]) {
      const t = 0.60;
      const p = spine.getPoint(t);
      const eg = new T.SphereGeometry(0.085, 12, 9);
      place(eg, side * (RW(t) * 0.86), p.y + 0.10, p.z + 0.02);
      eyes.push(eg);
    }
    headParts.eyes = merge(eyes);
    const lids = [];
    for (const side of [1, -1]) {
      const t = 0.60;
      const p = spine.getPoint(t);
      const lg = new T.TorusGeometry(0.105, 0.030, 5, 12);
      place(lg, side * (RW(t) * 0.84), p.y + 0.10, p.z + 0.02, 0, side * Math.PI * 0.5, 0.25);
      lids.push(lg);
    }
    headParts.push(merge(lids));

    /* --- mane: carved crest blades running from nape to neck --------
     * These were 45 mm at the root tapering to 10 mm and each one leaned by a
     * different amount, so the crest read as a spray of black bristles — a
     * broken umbrella, not a carving. Thick roots, a flat blade section, and
     * ONE consistent aft rake so the thirteen of them read as a single crest. */
    const mane = [];
    const MANE_RAKE = 0.42;          // 24 deg, the same for every blade
    for (let i = 0; i < 13; i++) {
      const t = 0.06 + i * 0.043;
      const p = spine.getPoint(t);
      const h = 0.20 + 0.34 * Math.exp(-Math.pow((i - 5.0) / 4.4, 2));
      const rt = RH(t) + 0.01;
      const pts = [];
      for (let s = 0; s <= 7; s++) {
        const f = s / 7;
        // rake is a straight lean plus a slight curl, identical blade to blade
        pts.push(new T.Vector3(0,
          p.y + rt + h * Math.pow(f, 0.88) * Math.cos(MANE_RAKE),
          p.z + h * Math.pow(f, 0.88) * Math.sin(MANE_RAKE) + f * f * 0.06));
      }
      const bl = tubeGeo(pts, (f) => lerp(0.11, 0.03, Math.pow(f, 0.75)), 5, 2);
      bl.scale(0.35, 1, 1);          // a flat carved blade, not a wire
      mane.push(bl);
    }
    headParts.push(merge(mane));

    /* --- brow ridges and a chiselled cheek plane -------------------- */
    {
      const brows = [];
      for (const side of [1, -1]) {
        const bp = [];
        for (let s = 0; s <= 6; s++) {
          const f = s / 6;
          const t = 0.50 + f * 0.24;
          const p = spine.getPoint(t);
          bp.push(new T.Vector3(side * (RW(t) * 0.72 - f * 0.06), p.y + 0.20 - f * 0.06, p.z));
        }
        brows.push(tubeGeo(bp, (f) => 0.055 * (1 - f * 0.5), 4, 1));
      }
      headParts.push(merge(brows));
    }

    /* --- nostrils: a flared boss with a bored hole in it ------------- */
    const nose = [];
    for (const side of [1, -1]) {
      const t = 0.88;
      const p = spine.getPoint(t);
      const g = new T.SphereGeometry(0.075, 9, 7);
      place(g, side * RW(t) * 0.52, p.y + 0.21, p.z + 0.05, 0, 0, 0, 1, 0.62, 1.15);
      nose.push(g);
      const bore = new T.TorusGeometry(0.042, 0.019, 4, 9);
      place(bore, side * RW(t) * 0.52, p.y + 0.235, p.z + 0.02, Math.PI * 0.42, 0, 0);
      nose.push(bore);
    }
    headParts.push(merge(nose));

    /* --- horns swept back over the nape ----------------------------- */
    for (const side of [1, -1]) {
      const pts = [];
      for (let s = 0; s <= 9; s++) {
        const f = s / 9;
        pts.push(new T.Vector3(side * (0.20 + f * 0.22 - f * f * 0.10), 1.02 + f * 0.52 - f * f * 0.16, -1.05 + f * 0.70));
      }
      headParts.push(tubeGeo(pts, (f) => 0.062 * (1 - f * 0.85) + 0.006, 6, 3));
    }

    /* --- interlaced knotwork down the neck -------------------------- */
    const knot = [];
    const M = 4, TWIST = 1.35, CROSS = M * TWIST;
    for (let fam = 0; fam < 2; fam++) {
      const dir = fam ? -1 : 1;
      for (let j = 0; j < M; j++) {
        const pts = [];
        const NKN = HI ? 90 : 46;
        for (let s = 0; s <= NKN; s++) {
          const f = s / NKN;
          const t = f * 0.34;                     // the knotwork lives on the neck
          const p = spine.getPoint(t);
          const ang = (j / M) * Math.PI * 2 + dir * TWIST * f * Math.PI * 2;
          const wob = Math.sin(f * CROSS * Math.PI * 2 + (fam ? Math.PI : 0)) * 0.042;
          // 32 mm strands sitting 45 mm proud were invisible at any distance.
          // Carved interlace stands well clear of the ground it is cut into.
          const rw = RW(t) + 0.090 + wob, rh = RH(t) + 0.090 + wob;
          pts.push(new T.Vector3(p.x + Math.cos(ang) * rw, p.y + Math.sin(ang) * rh, p.z));
        }
        knot.push(tubeGeo(pts, () => 0.055, 5, 6));
      }
    }
    // carved collars terminating the interlace
    for (const t of [0.02, 0.355]) {
      const p = spine.getPoint(t);
      const g = new T.TorusGeometry(RW(t) + 0.055, 0.048, 6, 18);
      place(g, p.x, p.y, p.z, Math.PI * 0.5, 0, 0, 1, RH(t) / RW(t), 1);
      knot.push(g);
    }
    headParts.push(merge(knot));

    /* assemble the head.
     * On a tarred black hull the figurehead is NOT the brightest thing in the
     * frame — it was chalk-white here and read as a cooked prawn. Near-black
     * carved oak, with the whole brightness budget spent on one narrow gilt
     * band round the crest and the eye socket. That is the read in
     * ships-e1621969252578.webp: dark beast, single metal accent. */
    const carved = new T.MeshStandardMaterial({
      map: oakHull.map, normalMap: oakHull.normalMap, roughnessMap: oakHull.roughnessMap,
      color: 0x5a4a36, roughness: 1.0, metalness: 0.0, vertexColors: true, side: T.DoubleSide,
      normalScale: new T.Vector2(1.15, 1.15), envMapIntensity: 0.14,
    });
    addShipLight(carved, { rim: 1.30, sky: 0.95, rimPow: 2.3 });
    const skullMesh = new T.Mesh(merge(headParts, { r: 0.86, g: 0.80, b: 0.70 }), carved);
    skullMesh.castShadow = true; skullMesh.receiveShadow = true;
    headG.add(skullMesh);

    const jawMesh = new T.Mesh(normalise(headParts.jaw, { r: 0.80, g: 0.73, b: 0.63 }), carved);
    jawMesh.castShadow = true;
    jawGrp.add(jawMesh);
    headG.add(jawGrp);

    /* Bone, not birthday candles. And it goes on the module's own lighting
     * ladder like everything else: the teeth and the eye are the two things
     * the viewer's eye lands on, and they were the only two parts of the head
     * that never got addShipLight(), so they sat off the ladder entirely. */
    const toothMat = addShipLight(new T.MeshStandardMaterial({
      color: 0x7d7261, roughness: 0.80, metalness: 0.0, envMapIntensity: 0.22,
    }), { rim: 1.00, sky: 0.70, rimPow: 2.6, domeCap: 0.70 });
    // the wet inside of the mouth
    const tongueMat = addShipLight(new T.MeshStandardMaterial({
      color: 0x3a1a14, roughness: 0.55, metalness: 0.0, envMapIntensity: 0.18,
    }), { rim: 0.75, sky: 0.45, rimPow: 2.4, domeCap: 0.45 });
    jawGrp.add(new T.Mesh(normalise(headParts.tongue, { r: 1, g: 1, b: 1 }), tongueMat));
    const tm = new T.Mesh(headParts.teeth, toothMat);
    tm.castShadow = true;
    headG.add(tm);
    // the lower row rides the hinge with the jaw it is set into
    const tmLo = new T.Mesh(headParts.teethLo, toothMat);
    tmLo.castShadow = true;
    jawGrp.add(tmLo);

    /* the one bright accent: a gilt band over the crest and round the sockets */
    {
      const gilt = [];
      for (const t of [0.30, 0.365]) {
        const p = spine.getPoint(t);
        const g = new T.TorusGeometry(RW(t) + 0.075, 0.032, 5, 20);
        place(g, p.x, p.y, p.z, Math.PI * 0.5, 0, 0, 1, RH(t) / RW(t), 1);
        gilt.push(g);
      }
      for (const side of [1, -1]) {
        const t = 0.60;
        const p = spine.getPoint(t);
        const g = new T.TorusGeometry(0.125, 0.026, 5, 14);
        place(g, side * (RW(t) * 0.84), p.y + 0.10, p.z + 0.02, 0, side * Math.PI * 0.5, 0.25);
        gilt.push(g);
      }
      const giltMat = addShipLight(new T.MeshStandardMaterial({
        color: 0x8a6a2c, roughness: 0.55, metalness: 0.78, envMapIntensity: 0.55,
      }), { rim: 2.10, sky: 1.15, rimPow: 2.1 });
      const gm = new T.Mesh(merge(gilt, { r: 1, g: 1, b: 1 }), giltMat);
      gm.castShadow = true;
      headG.add(gm);
    }

    /* A glowing eye on carved oak is a game tell and there is not one in any
     * reference plate — ships-e1621969252578.webp's figurehead has a dark set
     * orb catching a single highlight. Emissive deleted; the read comes from
     * a low roughness against a matt head, on the module's own light ladder. */
    const eyeMat = addShipLight(new T.MeshStandardMaterial({
      color: 0x3d0f07, roughness: 0.26, metalness: 0.10, envMapIntensity: 0.45,
    }), { rim: 1.60, sky: 0.75, rimPow: 2.0, domeCap: 0.60 });
    headG.add(new T.Mesh(headParts.eyes, eyeMat));
  }

  /* --- the matching coiled tail at the stern ------------------------ */
  {
    const base = sternCurve.getPoint(0.985);
    const tailG = new T.Group();
    tailG.position.copy(base);
    hullG.add(tailG);
    const parts = [];
    const NT = HI ? 150 : 80;
    /* A textbook logarithmic spiral of constant tube diameter is a TYRE. The
     * radius has to wander, the section has to be an oval blade rather than a
     * pipe, and the taper has to bite from the very root — otherwise the whole
     * stern post reads as a monocle with a bicycle chain wrapped round it. */
    const coilR = (f) => 1.02 * Math.exp(-f * 1.42)
      * (1 + 0.12 * Math.sin(f * 4.1 + 0.6) + 0.075 * Math.sin(f * 9.3 + 2.2));
    const coilTube = (f) => lerp(0.26, 0.05, Math.pow(f, 0.62));
    const pts = [];
    for (let i = 0; i <= NT; i++) {
      const f = i / NT;
      const a = f * Math.PI * 3.05;
      const rr = coilR(f);
      pts.push(new T.Vector3(0, 0.30 + rr * Math.cos(a) - 1.02 + f * 0.22, 0.10 + rr * Math.sin(a) * 1.0));
    }
    const coilG = tubeGeo(pts, coilTube, HI ? 10 : 6, 1.2);
    coilG.scale(0.55, 1, 1);         // a carved blade coiled, not a pipe bent
    parts.push(coilG);
    // a carved ridge chasing the spiral
    const ridge = [];
    for (let i = 0; i <= NT; i++) {
      const f = i / NT;
      const p = pts[i];
      const a = f * Math.PI * 3.05;
      const rr = coilTube(f);
      ridge.push(new T.Vector3(p.x, p.y + Math.cos(a) * rr * 0.85, p.z + Math.sin(a) * rr * 0.85));
    }
    const ridgeG = tubeGeo(ridge, (f) => lerp(0.045, 0.010, Math.pow(f, 0.7)), 4, 1.2);
    ridgeG.scale(0.55, 1, 1);
    parts.push(ridgeG);
    // knotwork bands round the root of the tail
    for (let fam = 0; fam < 2; fam++) {
      const dir = fam ? -1 : 1;
      for (let j = 0; j < 4; j++) {
        const kp = [];
        const NK = HI ? 56 : 30;
        for (let s = 0; s <= NK; s++) {
          const f = s / NK * 0.22;
          const i = Math.round(f * NT);
          const p = pts[Math.min(i, NT)];
          const ang = (j / 4) * Math.PI * 2 + dir * 1.4 * (s / NK) * Math.PI * 2;
          const wob = Math.sin((s / NK) * 5.6 * Math.PI * 2 + (fam ? Math.PI : 0)) * 0.024;
          const rr = 0.20 * (1 - f * 0.9) + 0.048 + wob;
          kp.push(new T.Vector3(p.x + Math.cos(ang) * rr, p.y + Math.sin(ang) * rr, p.z));
        }
        parts.push(tubeGeo(kp, () => 0.026, 4, 6));
      }
    }
    const tm = new T.Mesh(merge(parts, { r: 0.84, g: 0.78, b: 0.68 }), addShipLight(new T.MeshStandardMaterial({
      map: oakHull.map, normalMap: oakHull.normalMap, color: 0x584833,
      roughness: 1.0, vertexColors: true, side: T.DoubleSide,
      normalScale: new T.Vector2(1.1, 1.1), envMapIntensity: 0.14,
    }), { rim: 1.30, sky: 0.95, rimPow: 2.3 }));
    tm.castShadow = true;
    tailG.add(tm);
  }

  /* ================================================================ */
  /* 4. DECK, BEAMS, PLATFORMS, MAST FISH                              */
  /* ================================================================ */
  /* THE CREW STAND ON THE PLATFORMS, AND THE PLATFORMS WERE TOO LOW.
   *
   * crew.js reports on every render that the captain's soles sit 0.42 m BELOW
   * the sea surface, and it is right to attribute that here: it rides this
   * hull's matrix exactly, so it is freeboard in ship.js and not placement in
   * crew.js. The quarterdeck stood 1.02 m over the design waterline against a
   * sea that swings several metres at the ship's own position, so on the
   * troughs the men were in the water.
   *
   * The waist stays where it is. A longship's bottom boards ARE near the
   * waterline, Gokstad has them there, and there is a bailing bucket modelled
   * three metres from the bilge for exactly that reason — so the waist is
   * allowed to ship a sea and the guard below lets it. What is NOT allowed is
   * drowning the men, and the two raised platforms (the lyfting) are where the
   * men are. +0.40 m on both leaves the quarterdeck 0.90 m under its own
   * gunwale, which is hip height on a standing man: he can see over the rail
   * and the rail still reads as a rail. It also lifts every figure crew.js
   * stages, because crew.js places off api.deckY(). */
  const DECK_Y = 0.30;
  const FORE_Y = 1.50, FORE_Z0 = -13.7, FORE_Z1 = -9.4;
  const AFT_Y = 1.56, AFT_Z0 = 9.0, AFT_Z1 = 13.4;

  function deckYAt(x, z) {
    if (z <= FORE_Z1) return FORE_Y;
    if (z >= AFT_Z0) return AFT_Y;
    return DECK_Y;
  }

  const deckParts = [];
  const structParts = [];

  /**
   * Half-breadth of the INSIDE of the planking.
   *
   * halfWidth() returns the moulded section plus NSTRAKE*LAND*0.55, which is an
   * average standoff across the whole girth — near the sheer the planking
   * really is that far out, but down at the turn of the bilge only two or three
   * lands have accumulated and the true inner face is a third of a metre
   * further in. Every deck beam and hanging knee was planted at halfWidth, so
   * their ends stood proud of the hull: a row of pale tabs poking through the
   * outside of the planking at the beam pitch, visible from any close angle.
   * Take the accumulated lands off instead of guessing.
   */
  const innerWidth = (z, y) => halfWidth(z, y) - NSTRAKE * LAND * 0.55;

  /**
   * BoxGeometry keeps its default 0..1 UVs per face, so a whole 1024 tile ends
   * up squashed onto one 0.6 m chest side and every crate reads as untextured
   * grey. Rescale to a fixed world pitch — one texture tile per `tile` metres.
   */
  function bx(w, h, d, tile = 2.6) {
    const g = new T.BoxGeometry(w, h, d);
    const uv = g.getAttribute('uv');
    // BoxGeometry face order: +X, -X, +Y, -Y, +Z, -Z, four verts each
    const dim = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
    for (let f = 0; f < 6; f++) {
      const [su, sv] = dim[f];
      for (let i = f * 4; i < f * 4 + 4; i++) {
        uv.setXY(i, uv.getX(i) * su / tile, uv.getY(i) * sv / tile);
      }
    }
    uv.needsUpdate = true;
    return g;
  }

  /* deck beams — spaced a rowing station apart, seen from below amidships */
  const BEAM_Z = [];
  for (let z = FORE_Z0; z <= AFT_Z1 + 0.01; z += 0.92) BEAM_Z.push(z);
  for (const z of BEAM_Z) {
    const y = deckYAt(0, z) - 0.14;
    const w = innerWidth(z, y) - 0.03;
    if (w < 0.25) continue;
    const b = bx(w * 2, 0.17, 0.15, 1.8);
    place(b, 0, y, z);
    structParts.push(b);
    // hanging knees at both ends
    for (const side of [1, -1]) {
      const k = bx(0.11, 0.42, 0.13, 0.9);
      place(k, side * (w - 0.09), y - 0.20, z, 0, 0, side * 0.20);
      structParts.push(k);
    }
  }

  /* deck planking — laid fore and aft, clipped to the hull.
   * Every plank used to be cut at the same z, so a continuous transverse butt
   * line ran clean across the ship. A real deck is laid in a shift pattern:
   * the butts of neighbouring planks never land in the same beam bay. */
  const deckPlankX = [];   // where the plank edges are, so fastenings can find them
  const BUTT_LEN = 3.75;
  function plankDeck(z0, z1, y, gapEvery) {
    const pw = 0.235, gap = 0.016;
    const wmax = Math.max(innerWidth(z0, y), innerWidth((z0 + z1) * 0.5, y), innerWidth(z1, y));
    const nPlank = Math.ceil(wmax / (pw + gap));
    for (let s = -nPlank; s < nPlank; s++) {
      const x0 = s * (pw + gap), x1 = x0 + pw;
      const xm = (x0 + x1) * 0.5;
      deckPlankX.push({ x: xm, w: pw, y, z0, z1 });
      // walk the plank fore and aft, cutting it where the hull narrows
      let run = null;
      const segs = [];
      const NZ = 30;
      for (let i = 0; i <= NZ; i++) {
        const z = lerp(z0, z1, i / NZ);
        const inside = Math.abs(xm) < innerWidth(z, y) - 0.03;
        if (inside && run === null) run = z;
        if ((!inside || i === NZ) && run !== null) { if (z - run > 0.35) segs.push([run, z]); run = null; }
      }
      // a four-shift butt pattern: each plank's joints step 0.62 m aft of its neighbour
      const shift = ((s % 4) + 4) % 4 * 0.62;
      const cut = [];
      for (const [a, b] of segs) {
        let p = a;
        let n = Math.ceil((a - z0 - shift) / BUTT_LEN);
        while (p < b - 0.01) {
          const q = Math.min(b, z0 + shift + n * BUTT_LEN);
          if (q - p > 0.30) cut.push([p, q]);
          else if (cut.length) cut[cut.length - 1][1] = q;
          p = q; n++;
        }
      }
      for (const [a, b] of cut) {
        const g = new T.BoxGeometry(pw, 0.055, b - a - 0.012);
        place(g, xm, y, (a + b) * 0.5);
        /* Project the deck's UVs from world x/z instead of taking the box's own
         * per-face 0..1. The old mapping ran texture-u ACROSS the plank at 0.16
         * tiles over 235 mm, so the grain crossed the boards at a 3 cm pitch and
         * the deck read as corrugated. oakPlanks lays its grain along u and its
         * seams along v: u must follow the plank, v must step across it. */
        const uvA = g.getAttribute('uv');
        const pA = g.getAttribute('position');
        for (let i = 0; i < uvA.count; i++) uvA.setXY(i, pA.getZ(i) * 0.095, pA.getX(i) * 0.53);
        deckParts.push(g);
      }
    }
    void gapEvery;
  }
  plankDeck(FORE_Z1 - 0.1, AFT_Z0 + 0.1, DECK_Y, 1);
  plankDeck(FORE_Z0, FORE_Z1, FORE_Y, 1);
  plankDeck(AFT_Z0, AFT_Z1, AFT_Y, 1);

  /* Deck fastenings. A treenail is driven where a plank crosses a beam, two
   * per plank, near its own edges — never on a fixed 0.251 m lattice, which is
   * what turned the whole deck into a rectangular dot grid. */
  const nailPts = [];
  for (const z of BEAM_Z) {
    const y = deckYAt(0, z);
    const w = innerWidth(z, y) - 0.06;
    for (const p of deckPlankX) {
      if (Math.abs(p.y - y) > 0.01) continue;
      if (z < p.z0 - 0.1 || z > p.z1 + 0.1) continue;
      if (Math.abs(p.x) > w) continue;
      for (const e of [-0.34, 0.34]) {
        nailPts.push([p.x + p.w * e + (R() - 0.5) * 0.04, y + 0.028, z + (R() - 0.5) * 0.07]);
      }
    }
  }

  /* raised platform faces and their supports */
  for (const [z0, z1, yy] of [[FORE_Z0, FORE_Z1, FORE_Y], [AFT_Z0, AFT_Z1, AFT_Y]]) {
    const zEdge = (z0 === FORE_Z0) ? z1 : z0;
    const w = innerWidth(zEdge, yy) - 0.03;
    const face = bx(w * 2, yy - DECK_Y + 0.08, 0.10, 1.4);
    place(face, 0, (yy + DECK_Y) * 0.5 - 0.02, zEdge);
    structParts.push(face);
    for (let x = -w + 0.3; x < w; x += 0.85) {
      const st = bx(0.11, yy - DECK_Y + 0.1, 0.11, 0.8);
      place(st, x, (yy + DECK_Y) * 0.5, zEdge - 0.12);
      structParts.push(st);
    }
  }

  /* mast fish (kerling) and mast step — the spine of the whole rig */
  const MAST_Z = -0.65;
  {
    const fish = bx(0.62, 0.40, 3.6, 1.6);
    place(fish, 0, DECK_Y + 0.20, MAST_Z + 0.5);
    structParts.push(fish);
    const step = bx(0.50, 0.30, 2.2, 1.6);
    place(step, 0, DECK_Y - 0.34, MAST_Z + 0.2);
    structParts.push(step);
    // the mast partner block that clamps the heel
    for (const side of [1, -1]) {
      const cheekG = bx(0.16, 0.55, 0.9, 1.0);
      place(cheekG, side * 0.30, DECK_Y + 0.42, MAST_Z);
      structParts.push(cheekG);
    }
    const wedge = bx(0.42, 0.24, 0.5, 0.9);
    place(wedge, 0, DECK_Y + 0.52, MAST_Z + 0.55, 0.28, 0, 0);
    structParts.push(wedge);
  }

  /* rowing benches — the crew sit on their own sea chests */
  const BENCH = [];
  {
    const nBench = 13;
    for (let i = 0; i < nBench; i++) {
      const z = -8.1 + i * 1.36;
      for (const side of [-1, 1]) {
        const y = deckYAt(0, z);
        const w = halfWidth(z, y + 0.30);
        const x = side * (w - 0.62);
        const body = bx(0.60, 0.46, 1.02, 1.4);
        place(body, x, y + 0.23, z, 0, side * 0.02, 0);
        structParts.push(body);
        const lid = bx(0.64, 0.07, 1.06, 1.4);
        place(lid, x, y + 0.49, z, 0, side * 0.02, 0);
        structParts.push(lid);
        BENCH.push({ x, y: y + 0.53, z, side });
      }
    }
  }

  /* The steering oar (styri) on the starboard quarter.
   * The blade used to be a square-cornered box floating in mid-air a metre
   * below where the shaft ended. It is now lofted straight off the shaft's own
   * centreline as one continuous piece, tapered and twisted the way a real
   * styri blade is carved. */
  {
    const sx = sheerHalfW(11.6) - 0.05, sy = sheerAt(11.6) + 0.30, sz = 11.6;
    // the loom continues past the throat and becomes the blade
    const spineP = [
      new T.Vector3(0, 0, 0), new T.Vector3(0.20, -0.75, 0.50),
      new T.Vector3(0.42, -1.60, 1.02), new T.Vector3(0.56, -2.25, 1.42),
      new T.Vector3(0.66, -2.95, 1.74), new T.Vector3(0.74, -3.62, 1.99),
      new T.Vector3(0.80, -4.20, 2.16),
    ];
    const spine = new T.CatmullRomCurve3(spineP, false, 'catmullrom', 0.4);
    const shaft = tubeGeo(spine.getPoints(22), (f) => lerp(0.078, 0.030, Math.pow(f, 1.4)), 8, 0.5);
    structParts.push(place(shaft, sx, sy, sz));

    // the blade: an asymmetric paddle wrapped around the lower third of the spine
    const bmz = new Mesher();
    const rows = [];
    const NB = 16;
    for (let i = 0; i <= NB; i++) {
      const f = i / NB;
      const t = 0.42 + f * 0.58;
      const p = spine.getPoint(t);
      const tan = spine.getTangent(t);
      // chord: 0 at the throat, 0.55 m at the shoulder, 0.34 m at the tip
      const ch = f < 0.22 ? lerp(0.06, 0.55, f / 0.22)
        : lerp(0.55, 0.34, Math.pow((f - 0.22) / 0.78, 0.8));
      const th = lerp(0.055, 0.016, Math.pow(f, 0.7));
      const tw = f * 0.21;                     // 12 deg of twist down the blade
      // in-plane axis, perpendicular to the spine and lying fore-and-aft
      const ax = new T.Vector3(0, -tan.z, tan.y).normalize();
      const nx = new T.Vector3().crossVectors(tan, ax).normalize();
      const cw = Math.cos(tw), sw = Math.sin(tw);
      const e1 = ax.clone().multiplyScalar(cw).addScaledVector(nx, sw);
      const e2 = nx.clone().multiplyScalar(cw).addScaledVector(ax, -sw);
      // asymmetric: more chord aft of the spine than forward of it
      const aft = ch * 0.68, fwd = ch * 0.32;
      rows.push([
        bmz.v(p.x + e1.x * aft, p.y + e1.y * aft, p.z + e1.z * aft, e1.x, e1.y, e1.z, f * 0.5, 0, 1, 1, 1),
        bmz.v(p.x + e2.x * th, p.y + e2.y * th, p.z + e2.z * th, e2.x, e2.y, e2.z, f * 0.5, 0.25, 1, 1, 1),
        bmz.v(p.x - e1.x * fwd, p.y - e1.y * fwd, p.z - e1.z * fwd, -e1.x, -e1.y, -e1.z, f * 0.5, 0.5, 1, 1, 1),
        bmz.v(p.x - e2.x * th, p.y - e2.y * th, p.z - e2.z * th, -e2.x, -e2.y, -e2.z, f * 0.5, 0.75, 1, 1, 1),
      ]);
    }
    for (let i = 0; i < NB; i++) for (let j = 0; j < 4; j++) {
      const j2 = (j + 1) % 4;
      bmz.quad(rows[i][j], rows[i][j2], rows[i + 1][j2], rows[i + 1][j], false);
    }
    const bladeG = bmz.geo();
    bladeG.computeVertexNormals();
    structParts.push(place(bladeG, sx, sy, sz));

    /* A 5 m loom hanging off the quarter catches the grazing kicker along its
     * whole length, so it needs to sit below the deck furniture rather than
     * with it. structParts is merged at 0.78, so this lands near 0.45. */
    for (const g of [shaft, bladeG]) {
      const col = g.getAttribute('color');
      for (let i = 0; i < col.count; i++) col.setXYZ(i, 0.58, 0.55, 0.48);
      col.needsUpdate = true;
    }

    const tiller = bx(0.09, 0.09, 1.15, 1.0);
    place(tiller, sheerHalfW(11.6) - 0.10, sheerAt(11.6) + 0.36, 11.05, 0, 0.30, 0);
    structParts.push(tiller);
    // the withy that lashes the loom to the quarter
    const withy = new T.TorusGeometry(0.16, 0.035, 5, 12);
    place(withy, sx + 0.06, sy - 0.22, sz + 0.15, 0.9, 0, 0.25);
    structParts.push(withy);
  }

  // 0.92 on an already light oak texture is what made the deck read as pale
  // grey boards. A working deck is scrubbed, wet and tarred at every seam.
  const deckMesh = new T.Mesh(merge(deckParts, { r: 0.66, g: 0.62, b: 0.56 }), matDeck);
  deckMesh.castShadow = true; deckMesh.receiveShadow = true;
  hullG.add(deckMesh);

  // 0.78 put the mast wedge and the partner cheeks brighter than the deck they
  // sit on, so the mast heel read as a pale block dropped onto the planking
  const structMesh = new T.Mesh(merge(structParts, { r: 0.52, g: 0.48, b: 0.42 }), matTimber);
  structMesh.castShadow = true; structMesh.receiveShadow = true;
  hullG.add(structMesh);

  /* Treenails used to be 930 instances of a 17 mm five-sided cylinder standing
   * 20 mm proud — 18,600 triangles and a whole extra draw call to render a
   * feature that subtends under a third of a pixel from every one of the six
   * authored cameras, including the deck one at 4.5 m. Deleted. nailPts is
   * kept because it is the right lattice if this ever becomes a decal or a
   * normal-map detail on oakDeck. */
  void nailPts;

  /* ================================================================ */
  /* 5. MAST AND YARD                                                  */
  /* ================================================================ */
  const MAST_TOP = 13.6;
  const mastParts = [];
  {
    const pts = [];
    for (let i = 0; i <= 12; i++) {
      const f = i / 12;
      pts.push(new T.Vector3(0, DECK_Y - 0.35 + f * (MAST_TOP - DECK_Y + 0.35), MAST_Z + f * f * 0.10));
    }
    /* uRepeat 0.14 was the other extreme: ONE texture tile stretched over
     * 13.9 m of spar, a 100:1 aspect on the grain, which reads as flat black
     * paint. And radial 14 on a 370 mm stick shows countable facets at 2 m.
     * One tile per ~1.3 m and a 20-sided section is where a mast stops being
     * a cylinder with a picture on it. */
    mastParts.push(tubeGeo(pts, (f) => lerp(0.185, 0.088, Math.pow(f, 0.85)), HI ? 20 : 10, 0.75));
    // masthead truck with the halyard sheave
    const truck = new T.CylinderGeometry(0.14, 0.11, 0.22, 10);
    place(truck, 0, MAST_TOP + 0.10, MAST_Z + 0.10);
    mastParts.push(truck);
    for (let i = 0; i < 3; i++) {
      const band = new T.TorusGeometry(lerp(0.185, 0.10, i / 2.5) + 0.012, 0.020, 5, 12);
      place(band, 0, DECK_Y + 0.9 + i * 5.4, MAST_Z, Math.PI * 0.5, 0, 0);
      mastParts.push(band);
    }
  }

  /* the yard, braced round for a broad reach */
  const YARD_Y = 10.55, YARD_HALF = 6.05;

  /* ================================================================
   * THE YARD'S CENTRELINE — ONE CURVE, TWO CONSUMERS.
   *
   * 0.62 m of arm droop over 12.1 m still read as a straight stick against
   * the sky. A yard carrying a loaded square sail bows visibly, and it bows
   * FORWARD as well as down — the forward bow is what stops the spar ever
   * being a ruled line no matter where the camera is.
   *
   * AND IT IS SAMPLED, NOT RE-DERIVED. The spar was lofted from -0.85*e^2
   * while the sail head hung on its own unrelated scallop, and evaluated
   * against each other the two disagreed by +0.85 m at both yardarms and
   * -0.27 m at mid-span: a 1.1 m swing across a 12.1 m spar, so the cloth
   * stood clear of the timber it is laced to and you could see sky through
   * the gap. That is exactly the failure core/waves.js exists to prevent,
   * reproduced inside a single module. There is now one function. The spar
   * geometry calls it and sailPoint() calls it, so the joint cannot open.
   * ================================================================ */
  const YARD_DROOP = 0.85, YARD_BOW = 0.14;
  /** vertical of the spar's centreline at a yard-local x, in yardGrp space */
  const yardDroopY = (x) => {
    const e = clamp(Math.abs(x) / YARD_HALF, 0, 1);
    return -YARD_DROOP * e * e;
  };
  /** the same curve's forward bow */
  const yardBowZ = (x) => {
    const e = clamp(Math.abs(x) / YARD_HALF, 0, 1);
    return -YARD_BOW * e * e;
  };
  /** radius of the spar at a yard-local x — the head lacing has to clear it */
  const yardRadius = (x) => lerp(0.105, 0.042, Math.pow(clamp(Math.abs(x) / YARD_HALF, 0, 1), 0.8));

  const yardGrp = new T.Group();
  yardGrp.position.set(0, YARD_Y, MAST_Z + 0.18);
  hullG.add(yardGrp);
  {
    const pts = [];
    for (let i = 0; i <= 16; i++) {
      const f = i / 16;
      const x = lerp(-YARD_HALF, YARD_HALF, f);
      pts.push(new T.Vector3(x, yardDroopY(x), yardBowZ(x)));
    }
    const yard = tubeGeo(pts, (f) => yardRadius(lerp(-YARD_HALF, YARD_HALF, f)), HI ? 16 : 8, 0.75);
    // same spar, same reason — the yard is the line that draws the top of the
    // sail against the sky and it cannot do that at tarred-hull value
    const ym = new T.Mesh(normalise(yard, { r: 1.16, g: 1.09, b: 0.96 }), matSpar);
    ym.castShadow = true;
    yardGrp.add(ym);
    // the parrel that holds the yard to the mast
    const par = new T.TorusGeometry(0.30, 0.045, 5, 14);
    place(par, 0, 0, -0.18, 0, 0, 0);
    yardGrp.add(new T.Mesh(normalise(par, { r: 0.7, g: 0.66, b: 0.6 }), matRope));
  }

  /* The mast rendered as a flat black bar with no round shading at all on a
   * 370 mm spar, which is a value problem, not a geometry one — the section is
   * 20-sided and the tube normals are correct, but at 0.80 of an already-dark
   * tarred-oak map the whole limb sat inside three code values and the
   * terminator had nothing to travel across. A mast is NOT tarred: it is
   * scraped pine kept greased against the weather, and in both the Myraham and
   * The_Silence plates it is one of the lightest timbers in the frame. Its own
   * material would cost another draw call, so the lift goes in the vertex tint
   * where it costs nothing. */
  const mastMesh = new T.Mesh(merge(mastParts, { r: 1.22, g: 1.14, b: 1.00 }), matSpar);
  mastMesh.castShadow = true; mastMesh.receiveShadow = true;
  hullG.add(mastMesh);

  /* ================================================================ */
  /* 6. THE SAIL — cloth with a travelling belly and a luff shiver     */
  /* ================================================================ */
  const SAIL_HEAD_W = 11.15, SAIL_FOOT_W = 12.35, SAIL_DEPTH = 8.55;
  const SU = HI ? 62 : 34, SV = HI ? 44 : 24;
  /* Declared up here because the reef bands are painted into the sail texture
   * and the points are hung on the cloth from the same two rows — a band and
   * its points that disagree by even a few centimetres reads immediately. */
  const REEF_ROWS = [0.40, 0.66];
  const reefN = 15;

  /* sigil: a black raven on an oxblood field, painted over the woven cloth */
  const sailTex = (() => {
    const S = 1024;
    const c = TEX.makeCanvas(S, S);
    const g = c.getContext('2d');
    // sailCloth's weave is sin(x * 1.55) — a FOUR PIXEL period. Across a 12 m
    // sail that lands near 1:1 with the framebuffer and shimmers into a
    // screen-door lattice over the whole sheet at every range. A half-res
    // round trip was not enough: at 1024 over a sail that subtends ~500 px the
    // weave still landed near two texels. A third-res trip puts the period at
    // roughly 12 texels, which survives as cloth and stops beating.
    const soft = (() => {
      const h = TEX.makeCanvas(Math.round(S / 3), Math.round(S / 3));
      h.getContext('2d').drawImage(cloth.map.image, 0, 0, Math.round(S / 3), Math.round(S / 3));
      return h;
    })();
    const base = soft;
    g.drawImage(base, 0, 0, S, S);

    /* ================================================================
     * THE CLOTH ITSELF — construction, not decoration.
     *
     * At 11 m this sheet was a smooth gradient: no weave, no seams, no
     * stitching, no dirt, no rope. It did not survive a freeze-frame and it
     * failed the "reads at three distances" test at the near one, because
     * there was nothing to read.
     *
     * A Norse sail is not a bolt of canvas. It is woven in vadmal strips about
     * 0.65 m wide on an upright loom and then sewn edge to edge, so a 12.35 m
     * sail is nineteen vertical cloths with eighteen sewn seams down it — and
     * every strip came off a different warp, so no two are quite the same
     * value. That plus/minus 8 percent strip break is the single most useful
     * piece of micro-detail available here: it is vertical, so it runs WITH
     * the folds and reinforces them instead of fighting them, and it never
     * resolves into a repeating pattern because the widths are hand-measured.
     * ================================================================ */
    const NCLOTH = 19;
    {
      const rc = rng(0x5a11c);
      // hand-measured widths: they sum to 1, but no two are equal
      const wds = [];
      let wsum = 0;
      for (let i = 0; i < NCLOTH; i++) { const w = 0.86 + rc() * 0.28; wds.push(w); wsum += w; }
      let acc = 0;
      for (let i = 0; i < NCLOTH; i++) {
        const x0 = S * acc / wsum;
        acc += wds[i];
        const x1 = S * acc / wsum;
        // the strip's own value, off the mean warp
        const dv = (rc() - 0.5) * 0.16;                    // +/- 8 percent
        g.globalAlpha = Math.abs(dv);
        g.fillStyle = dv > 0 ? '#cfc4ab' : '#241d14';
        g.fillRect(x0, 0, x1 - x0, S);
        // and a slight lengthwise streak inside it — a hand-woven strip is
        // never even along its own length either
        g.globalAlpha = 0.05 + rc() * 0.05;
        g.fillStyle = '#2a2318';
        const sy = S * rc() * 0.6;
        g.fillRect(x0, sy, x1 - x0, S * (0.18 + rc() * 0.34));
        /* the seam: 25 mm of doubled, sewn cloth. Two lines, not one — the
         * lap has a shadowed side and a side that catches the light, and it
         * is that pair that makes a seam read as construction rather than as
         * a drawn line. */
        if (i < NCLOTH - 1) {
          const sw = S * 0.0020;                            // 25 mm on 12.35 m
          g.globalAlpha = 0.42; g.fillStyle = '#2b2419';
          g.fillRect(x1 - sw, 0, sw * 2, S);
          g.globalAlpha = 0.20; g.fillStyle = '#b8ac93';
          g.fillRect(x1 + sw, 0, sw, S);
          // hand stitching along the seam, crooked, at a ~40 mm pitch
          g.globalAlpha = 0.30; g.strokeStyle = '#231c12'; g.lineWidth = S * 0.0016;
          for (let s = 0; s < 150; s++) {
            const yy = S * s / 150 + rc() * 4;
            g.beginPath();
            g.moveTo(x1 + (rc() - 0.5) * 3, yy);
            g.lineTo(x1 + (rc() - 0.5) * 3, yy + S * 0.0035);
            g.stroke();
          }
        }
      }
      g.globalAlpha = 1;
    }

    /* Salt and weather. A working sail is filthy along its foot where it has
     * been dragged and soaked, greyer at the head where it has been rained on
     * for ten years, and cleanest in the middle of the sheet. Without this the
     * cloth has one value everywhere, which is the other half of why it read
     * as printed card stock. */
    {
      const gd = g.createLinearGradient(0, 0, 0, S);
      /* Weighted to LIGHTEN, not to darken. A soiling gradient is the right
       * idea and the first cut of it was the wrong sign: two thirds of the
       * sheet got darker, on a sail whose blocker is that it is already two
       * stops under the reference. Salt BLEACHES wool as much as it dirties
       * it, so the head goes pale and only the last tenth at the foot, which
       * is genuinely dragged through the sea, goes properly dark. */
      gd.addColorStop(0.00, 'rgba(168,168,160,0.26)');   // rain-bleached head
      gd.addColorStop(0.30, 'rgba(158,156,146,0.10)');
      gd.addColorStop(0.62, 'rgba(0,0,0,0.00)');
      gd.addColorStop(1.00, 'rgba(30,24,15,0.22)');      // salt-soaked foot
      g.fillStyle = gd; g.fillRect(0, 0, S, S);
      // blotchy damp, so the gradient is not a ramp
      const rd = rng(0x71a5);
      for (let i = 0; i < 90; i++) {
        const x = rd() * S, y = S * (0.45 + rd() * 0.58), r = S * (0.03 + rd() * 0.10);
        const rg2 = g.createRadialGradient(x, y, 0, x, y, r);
        rg2.addColorStop(0, 'rgba(30,24,16,' + (0.03 + rd() * 0.06).toFixed(3) + ')');
        rg2.addColorStop(1, 'rgba(30,24,16,0)');
        g.fillStyle = rg2;
        g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
      }
      g.globalAlpha = 1;
    }

    /* VALUE AND CHROMA.
     * The old field (#7d2a1e) put a fully saturated crimson over 45 percent of
     * a frame whose entire palette is blue-grey, and made the sail the
     * brightest object on a tarred longship — the red channel measured near
     * 200/255. Every reference plate has this the other way round: the sail is
     * DARKER than the sky behind it and the most saturated pixel in the shot
     * is a dull ochre. Dropped roughly two stops so the brightest sail pixel
     * lands under 0.18 linear and the transmission lobe, not the albedo, is
     * what makes the cloth glow when the sun is behind it. */
    /* ...and then overshot. #4a1c15 is linear (0.070, 0.011, 0.007), and a
     * 0.011 green channel is SOOT, not madder on wool. Real madder-dyed vadmal
     * is a dull brick that keeps a green channel roughly a fifth of its red.
     * #6d3226 lands near (0.14, 0.030, 0.020), which is two thirds of a stop up
     * and finally lets the paint sit as a value ON the cloth rather than as a
     * hole cut through it. */
    // ...and back off the chroma: madder on wool is a dull brick, and the
    // leech bands measured rgb 88/35/27 once the transmission lobe was under
    // them. Same value, half the saturation.
    const OX = '#6b453b', OX2 = '#785044';
    /* THE DEVICE HAS TO BE THE HIGHEST-CONTRAST THING ON THE SAIL.
     *
     * It was drawn as #8a7d63 on a #6b453b roundel: measured on the frame the
     * bird came out at p50 0.083 against surrounding cloth at 0.113 — thirty
     * thousandths apart and DARKER than the cloth it is painted on. At any
     * distance it resolves as a smeared ring, and at thumbnail size it is
     * simply not there. In The_Silence the kraken is the single loudest
     * element on the vessel and it reads instantly at any scale; that is what
     * a sigil is FOR. A house mark painted on a sail is limewash or ochre over
     * a dark madder ground, and the whole point of the pairing is that the two
     * are as far apart in value as the dyer can get them.
     *
     * So the field goes down to a deep madder ground and the bird comes up to
     * bone. The flake mask, the scratches and the source-atop weave all still
     * run over the top, which is what keeps it paint on cloth rather than a
     * decal — the contrast is spent on the MARK, the breakup is spent on its
     * edge. */
    /* Measured after the first pass: ring p50 0.201 against a ground at 0.130
     * — only 1.55x, where the brief is 3-4x. The pigments have to go further
     * apart than intuition suggests, because three separate passes downstream
     * (the flake mask, the source-atop weave and the global weave multiply)
     * all pull the pair back toward each other before it ever reaches a
     * pixel. */
    const SIG_FIELD = '#33211a';   // deep madder ground, well under the cloth
    const SIG_MARK = '#e0d0a2';    // limewash / bone, the loudest pixel on the sail
    const BLK = SIG_MARK;
    const rq = rng(20516);

    // Painted bands down the leeches. Straight axis-aligned fillRects read as
    // masking tape; a real painted band wanders and bleeds into the weave.
    const band = (x0, wid) => {
      g.beginPath();
      const N = 26;
      for (let i = 0; i <= N; i++) {
        const yy = S * i / N;
        g.lineTo(x0 + (rq() - 0.5) * 24, yy);
      }
      for (let i = N; i >= 0; i--) {
        const yy = S * i / N;
        g.lineTo(x0 + wid + (rq() - 0.5) * 24, yy);
      }
      g.closePath(); g.fill();
    };
    /* The leech bands used to stop 5 px short of the canvas edge, and those
     * outer texels are unpainted cloth. ClampToEdge samples them right along
     * the polygon rim, which is where the 4-6 px pale border down the free
     * edge of the sail came from. Run the bands off both edges instead. */
    g.globalAlpha = 0.80; g.fillStyle = OX;
    band(-S * 0.030, S * 0.115); band(S * 0.915, S * 0.115);
    g.globalAlpha = 0.62; g.fillStyle = OX2;
    band(S * 0.102, S * 0.033); band(S * 0.866, S * 0.033);

    /* ============================================================
     * THE SIGIL, painted on its own layer.
     *
     * It used to be drawn straight onto the cloth, and it was the single
     * strongest "this is a game asset" tell in the frame: a geometrically
     * perfect circle of radius S*0.335 — 8.3 m across on an 8.55 m drop, so it
     * covered 97 percent of the sail's height — whose gold measured p95 0.237
     * against cloth at 0.067. A 3.5x value jump over two thirds of the sheet,
     * with an intact vector edge that survived identically at every scale.
     *
     * Paint on canvas does not do that. It is applied by hand, it sits at a
     * value the cloth can carry, and after a few seasons it has FLAKED: the
     * weave wears through it in hard-edged chips wherever the sail has been
     * furled against itself. So it goes on a transparent layer, gets eroded
     * with a worley mask and a few hundred short scratches, and only then is
     * composited down — erasing on the layer takes the pigment away and leaves
     * the cloth, where erasing on the cloth would punch a hole through the sail.
     *
     * Radius drops to S*0.201 (5.0 m, ~58 percent of the drop), which is where
     * the kraken sits in The_Silence and the Targaryen roundels in
     * ships-e1621969252578, and it is lifted into the upper half of the sheet
     * the way both plates have it.
     * ============================================================ */
    const sigLayer = TEX.makeCanvas(S, S);
    {
      const g = sigLayer.getContext('2d');   // shadows the cloth context: paint only
      // one transform for the whole device, so the bird cannot drift off its
      // roundel when the roundel is resized
      const SIG = 0.60;
      g.translate(S * 0.5, S * 0.5);
      g.scale(SIG, SIG);
      g.translate(-S * 0.5, -S * 0.5 - S * 0.090);

    // the roundel behind the bird — the dark ground the mark is read against
    g.globalAlpha = 0.98;
    g.fillStyle = SIG_FIELD;
    g.beginPath(); g.arc(S * 0.5, S * 0.5, S * 0.335, 0, Math.PI * 2); g.fill();
    g.globalAlpha = 1;
    g.strokeStyle = SIG_MARK; g.lineWidth = S * 0.020;
    g.beginPath(); g.arc(S * 0.5, S * 0.5, S * 0.335, 0, Math.PI * 2); g.stroke();
    g.strokeStyle = SIG_MARK; g.lineWidth = S * 0.008;
    g.beginPath(); g.arc(S * 0.5, S * 0.5, S * 0.305, 0, Math.PI * 2); g.stroke();

    // --- the raven, drawn as feather groups so it reads as carved paint
    const cx = S * 0.5, cy = S * 0.505, k = S * 0.0011;
    g.fillStyle = BLK;
    const feather = (ox, oy, ang, len, wid, curl) => {
      g.save(); g.translate(ox, oy); g.rotate(ang);
      g.beginPath();
      g.moveTo(0, -wid * 0.5);
      g.quadraticCurveTo(len * 0.55, -wid * 0.85 - curl, len, -wid * 0.10);
      g.quadraticCurveTo(len * 0.55, wid * 0.30 - curl, 0, wid * 0.5);
      g.closePath(); g.fill();
      g.restore();
    };
    void feather; void k;

    /* A mirror-symmetric bird with two identical shark-fin wings is a corporate
     * logo, not paint applied by hand to a sail. Break it: the near wing sits
     * 14 deg higher and its primaries lap OVER the far one, the head cranes 20
     * deg off the axis, and no two primaries are the same length. Draw order is
     * far wing -> tail -> body -> near wing -> head, so the overlap reads. */
    /* The wing has to read as a WING at 400 m, which means the eye needs a
     * shoulder, a clean swept arc and separated primaries with field showing
     * between them. The old one filled a fat blob and then laid seven
     * overlapping feathers on top of it, so the two wings merged into a solid
     * cream mass and the sigil came out as an arrowhead and a fish. Slimmer
     * coverts, fewer and better-spaced primaries, longer sweep. */
    const wing = (side, droop, spread, scale) => {
      const sx = cx + side * S * 0.048, sy = cy - S * 0.052 + S * droop;
      g.save();
      g.beginPath();
      g.moveTo(sx, sy + S * 0.042);
      // the coverts: a slim crescent, not a shark fin
      g.quadraticCurveTo(sx + side * S * 0.13, sy - S * 0.085 * scale, sx + side * S * 0.235 * scale, sy - S * 0.140 * scale);
      g.quadraticCurveTo(sx + side * S * 0.145, sy - S * 0.012, sx + side * S * 0.075, sy + S * 0.060);
      g.closePath(); g.fill();
      g.restore();
      for (let i = 0; i < 6; i++) {
        const f = i / 5;
        const jit = rq();
        const bx2 = sx + side * S * (0.058 + f * 0.165) * scale;
        const by = sy - S * (0.022 + f * 0.105) * scale;
        const ang = lerp(-0.46, -1.18, f) + spread * f + (jit - 0.5) * 0.08;
        const ln = S * (0.165 - Math.abs(f - 0.50) * 0.055) * scale * (0.88 + jit * 0.22);
        g.save(); g.translate(bx2, by); g.scale(side, 1); g.rotate(ang);
        g.beginPath();
        g.moveTo(0, -S * 0.0125);
        g.quadraticCurveTo(ln * 0.62, -S * 0.026, ln, -S * 0.002);
        g.quadraticCurveTo(ln * 0.55, S * 0.013, 0, S * 0.0135);
        g.closePath(); g.fill();
        g.restore();
      }
    };
    // far wing: lower, shorter, thrown further back
    wing(-1, 0.058, -0.16, 0.88);

    // tail fan, splayed off-centre
    for (let i = 0; i < 5; i++) {
      const f = (i / 4 - 0.5);
      g.save(); g.translate(cx + S * 0.006, cy + S * 0.115); g.rotate(f * 0.52 + 0.12);
      const ln = S * (0.130 + rq() * 0.035);
      g.beginPath();
      g.moveTo(-S * 0.020, 0);
      g.lineTo(S * 0.020, 0);
      g.lineTo(S * 0.011, ln);
      g.lineTo(-S * 0.011, ln);
      g.closePath(); g.fill();
      g.restore();
    }
    // body — leaning with the head, not a fat vertical slab
    g.save(); g.translate(cx, cy); g.rotate(-0.14);
    g.beginPath();
    g.moveTo(-S * 0.048, -S * 0.078);
    g.quadraticCurveTo(S * 0.052, -S * 0.058, S * 0.036, S * 0.112);
    g.quadraticCurveTo(-S * 0.004, S * 0.168, -S * 0.042, S * 0.110);
    g.quadraticCurveTo(-S * 0.062, -S * 0.008, -S * 0.048, -S * 0.078);
    g.closePath(); g.fill();
    g.restore();
    // legs
    g.strokeStyle = BLK; g.lineWidth = S * 0.009;
    for (const side of [1, -1]) {
      g.beginPath();
      g.moveTo(cx + side * S * 0.014, cy + S * 0.100);
      g.lineTo(cx + side * S * 0.030 + S * 0.008, cy + S * 0.158);
      g.lineTo(cx + side * S * 0.054 + S * 0.010, cy + S * 0.176);
      g.stroke();
    }
    g.fillStyle = BLK;
    // near wing: higher, longer, primaries crossing the far wing's
    wing(1, -0.044, 0.10, 1.06);

    // head and beak, cranked 20 deg off the body axis
    g.save(); g.translate(cx - S * 0.015, cy - S * 0.135); g.rotate(-0.35);
    g.beginPath(); g.ellipse(0, 0, S * 0.050, S * 0.041, 0, 0, Math.PI * 2); g.fill();
    // a raven's beak is heavy and SHORT. At 0.120 it was a third the span of
    // the body and the head-plus-beak read as an arrowhead on its own.
    g.beginPath();
    g.moveTo(-S * 0.040, -S * 0.019);
    g.lineTo(-S * 0.098, S * 0.004);
    g.lineTo(-S * 0.038, S * 0.026);
    g.closePath(); g.fill();
    // an oxblood eye, sunk into the bone
    g.fillStyle = '#3a1008';
    g.beginPath(); g.arc(-S * 0.015, -S * 0.007, S * 0.010, 0, Math.PI * 2); g.fill();
    g.restore();
    g.fillStyle = BLK;

      /* --- DESTROY IT ------------------------------------------------
       * Two passes, both erasing on the layer's own alpha so the cloth
       * underneath is untouched.
       *
       * First a worley flake mask. A worn painted device does not fade out at
       * its edges, it CHIPS: the pigment sits in a plate until the weave
       * flexes, and then a whole plate lifts off with a hard rim. So the
       * threshold is a hard cut, not a smoothstep — a soft mask would just
       * make the roundel translucent, which is the same vector circle at a
       * lower alpha. A worley cell at frequency 46 over a 12.35 m sail is
       * ~0.27 m, and the fbm term underneath decides which whole REGIONS of
       * the device have gone, so the wear has large-scale structure as well
       * as grain. Coverage lands near 35 percent.
       *
       * Only the sigil's own bounding box is touched — worley over a full
       * 1024 square is a million nine-cell lookups for nothing. */
      g.setTransform(1, 0, 0, 1, 0, 0);
      {
        const x0 = Math.round(S * 0.22), y0 = Math.round(S * 0.14);
        const wI = Math.round(S * 0.56), hI = Math.round(S * 0.62);
        const id = g.getImageData(x0, y0, wI, hI);
        const d = id.data;
        for (let yy = 0; yy < hI; yy++) {
          for (let xx = 0; xx < wI; xx++) {
            const p = (yy * wI + xx) * 4;
            if (d[p + 3] === 0) continue;
            const u = (x0 + xx) / S, v = (y0 + yy) / S;
            const wv = worley2(u * 46, v * 46, 7);
            const lg = fbm(u * 5.5 + 11, v * 5.5, 4);
            if (wv * 0.75 + lg * 0.55 > 0.615) d[p + 3] = 0;
            // and the plates that survive are not at full strength either
            else d[p + 3] = d[p + 3] * (0.62 + 0.38 * lg);
          }
        }
        g.putImageData(id, x0, y0);
      }
      /* Then the scratches: 240 short strokes where the sail has been furled
       * against the yard and the paint has simply been rubbed off along the
       * fold. They run with the cloth, not at random angles. */
      g.globalCompositeOperation = 'destination-out';
      g.lineCap = 'butt';
      const rw = rng(0x51611);
      for (let i = 0; i < 240; i++) {
        const a = (rw() - 0.5) * 0.9 + Math.PI * 0.5;   // roughly head-to-foot
        const ln = S * (0.008 + rw() * 0.034);
        const px = S * (0.24 + rw() * 0.52), py = S * (0.16 + rw() * 0.58);
        g.globalAlpha = 0.45 + rw() * 0.55;
        g.lineWidth = S * (0.0018 + rw() * 0.0045);
        g.beginPath();
        g.moveTo(px, py);
        g.lineTo(px + Math.cos(a) * ln, py + Math.sin(a) * ln);
        g.stroke();
      }
      /* The weave goes back over the pigment so the cloth's own texture shows
       * through the paint — paint soaked into coarse wool is never flat, the
       * crowns of the weave take it and the valleys do not, and that is what
       * stops a device reading as a decal sitting on top of a surface.
       *
       * source-atop, on the LAYER, is the whole trick. Doing this as a global
       * multiply over the finished canvas (the obvious reading of "re-multiply
       * the cloth over the top") squares the weave across all 100 sq m and
       * costs about ten percent of the sail's value everywhere — which is
       * pulling in the exact opposite direction to the value blocker. Here it
       * touches only texels that actually carry pigment. */
      /* 0.35 of weave over the pigment was also 0.35 of the mark's own edge
       * gone soft, and this device has to survive to a thumbnail. The wear
       * comes from the flake mask and the scratches above, which are HARD
       * cuts; the weave only has to say "soaked into wool", so it is a
       * whisper now. */
      g.globalCompositeOperation = 'source-atop';
      g.globalAlpha = 0.20;
      g.drawImage(base, 0, 0, S, S);
      g.globalCompositeOperation = 'source-over';
      g.globalAlpha = 1;
    }
    g.drawImage(sigLayer, 0, 0);

    // --- wear: the paint has cracked and the cloth has been patched
    // Multiplying the woven base back over the paint at FULL strength squares
    // the cloth's own value. Linen canvas sits near 0.30 linear albedo; this
    // was arriving at ~0.02, and no amount of backlight makes 0.02 read — it
    // is why the sail stayed black and the raven never appeared. Half strength
    // keeps the weave breaking up the paint without crushing the whole sheet.
    g.globalAlpha = 0.45;
    g.globalCompositeOperation = 'multiply';
    g.drawImage(base, 0, 0, S, S);
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = 1;
    // Horizontal seams where the cloths are sewn together. A sailmaker works
    // from bolts of varying width, so the cloths are never all the same and the
    // seams are never at exact sevenths.
    g.globalAlpha = 0.30; g.strokeStyle = '#3a3128'; g.lineWidth = S * 0.005;
    {
      let yy = 0;
      while (yy < S * 0.96) {
        yy += S * (0.11 + rq() * 0.06);
        g.beginPath();
        for (let i = 0; i <= 16; i++) g.lineTo(S * i / 16, yy + (rq() - 0.5) * 5);
        g.stroke();
      }
    }
    /* Two reef bands, at the rows the reef points are bent on. This is doubled
     * canvas sewn across the sail, and doubled canvas passes roughly half the
     * light — so with the sun behind the cloth they are the strongest read on
     * the whole sail: two dark ribbons banding a sheet that is otherwise
     * glowing. Painting them into the albedo is also the physically right
     * place for them, because the transmission term downstream is multiplied
     * by diffuseColor, so a darker band blocks the transmitted light for free.
     * Canvas y maps 1:1 to the cloth solve's v (0 = head), so these land
     * exactly where updateReef() hangs the points. */
    for (const rv of REEF_ROWS) {
      // wider and heavier: doubled canvas is the strongest read a backlit sail
      // has, and at 0.46 alpha over 4 percent of the sail it was a whisper
      const yb = S * rv - S * 0.030, hb = S * 0.060;
      g.save();
      g.globalAlpha = 0.62; g.fillStyle = '#2b2216';
      g.beginPath();
      for (let i = 0; i <= 22; i++) g.lineTo(S * i / 22, yb + (rq() - 0.5) * 7);
      for (let i = 22; i >= 0; i--) g.lineTo(S * i / 22, yb + hb + (rq() - 0.5) * 7);
      g.closePath(); g.fill();
      // the two stitch rows that hold the band down, sewn by hand and crooked
      g.globalAlpha = 0.6; g.strokeStyle = '#221b13'; g.lineWidth = S * 0.0032;
      for (const e of [0.12, 0.88]) {
        for (let i = 0; i < 46; i++) {
          const xa = S * i / 46, xb2 = xa + S * 0.012;
          g.beginPath();
          g.moveTo(xa, yb + hb * e + (rq() - 0.5) * 4);
          g.lineTo(xb2, yb + hb * e + (rq() - 0.5) * 4);
          g.stroke();
        }
      }
      // the eyelets the points are rove through
      g.globalAlpha = 0.9; g.fillStyle = '#191309';
      for (let k = 0; k < reefN; k++) {
        const xx = S * (0.055 + (k / (reefN - 1)) * 0.89);
        g.beginPath(); g.arc(xx, yb + hb * 0.5, S * 0.0062, 0, Math.PI * 2); g.fill();
      }
      g.restore();
    }
    g.globalAlpha = 1;

    /* Scuffed paint. 260 pale rects at up to 0.38 alpha, 26 px long on a 1024
     * tile, is a 30 cm bright dash on a twelve-metre sail — and backlit against
     * an oxblood field they read as confetti thrown across the canvas, the
     * loudest texture on the whole ship. Wear on painted canvas is a thinning,
     * not a sprinkling: fewer, smaller, far weaker, and aligned with the weave
     * rather than at random angles. */
    g.globalAlpha = 0.5; g.fillStyle = '#9a8b70';
    const rr = rng(881);
    for (let i = 0; i < 130; i++) {
      const x = rr() * S, y = rr() * S, w = rr() * 14 + 2, h = rr() * 3 + 1;
      g.save(); g.translate(x, y); g.rotate((rr() - 0.5) * 0.5); g.globalAlpha = 0.05 + rr() * 0.11;
      g.fillRect(-w * 0.5, -h * 0.5, w, h); g.restore();
    }
    /* A repaired panel in newer cloth. A hard grey fillRect with a dashed
     * strokeRect round it is a UI element, and it was the single most legible
     * feature of the whole ship at 400 m. A sailmaker cuts an irregular patch,
     * lays it slightly off-square so its weave runs across the parent cloth,
     * and sews it down stitch by stitch. */
    {
      const pcx = S * 0.715, pcy = S * 0.775, pr = S * 0.105;
      const nSide = 6;
      const poly = [];
      for (let i = 0; i < nSide; i++) {
        const a = (i / nSide) * Math.PI * 2 + 0.05;
        const rr2 = pr * (0.78 + rq() * 0.44);
        poly.push([pcx + Math.cos(a) * rr2 * 1.35, pcy + Math.sin(a) * rr2]);
      }
      g.save();
      g.translate(pcx, pcy); g.rotate(0.052); g.translate(-pcx, -pcy);   // 3 deg off square
      g.beginPath();
      g.moveTo(poly[0][0], poly[0][1]);
      for (let i = 1; i < nSide; i++) g.lineTo(poly[i][0], poly[i][1]);
      g.closePath();
      g.save(); g.clip();
      g.globalAlpha = 0.42; g.fillStyle = '#a8987c';
      g.fillRect(pcx - pr * 2, pcy - pr * 2, pr * 4, pr * 4);
      // the patch's own weave runs 90 deg to the parent cloth
      g.globalAlpha = 0.26;
      g.save(); g.translate(pcx, pcy); g.rotate(Math.PI * 0.5); g.translate(-S * 0.5, -S * 0.5);
      g.drawImage(base, 0, 0, S, S);
      g.restore();
      g.restore();
      // stitches: individual short strokes at a 10 px pitch, each one crooked
      g.globalAlpha = 0.62; g.strokeStyle = '#2e281f'; g.lineWidth = S * 0.0035;
      for (let i = 0; i < nSide; i++) {
        const [ax, ay] = poly[i], [bx2, by2] = poly[(i + 1) % nSide];
        const len = Math.hypot(bx2 - ax, by2 - ay);
        const n = Math.max(2, Math.round(len / 10));
        for (let s = 0; s < n; s++) {
          const f0 = s / n, f1 = f0 + 0.55 / n;
          const jx = (rq() - 0.5) * 3.2, jy = (rq() - 0.5) * 3.2;
          g.beginPath();
          g.moveTo(lerp(ax, bx2, f0) + jx, lerp(ay, by2, f0) + jy);
          g.lineTo(lerp(ax, bx2, f1) + jx, lerp(ay, by2, f1) + jy);
          g.stroke();
        }
      }
      g.restore();
    }
    g.globalAlpha = 1;

    /* ================================================================
     * THE REIP — the diamond rope lattice, laced over the finished sail.
     *
     * This is the detail that identifies a Norse sail at a glance and it is
     * the most legible thing on the sail in the Myraham plate: a net of light
     * cordage bent over the cloth on roughly a 0.9 m diamond, there to stop a
     * woollen sail bagging out of shape in a hard wind. It goes on LAST
     * because it is laced on last, over the seams, over the paint and over the
     * patch.
     *
     * It is painted rather than built as geometry on purpose — 28 tubes over a
     * 100 sq m sheet is a few thousand triangles and a drawcall to draw
     * something that is 2 px wide at every distance the sail is ever seen
     * from, and a 2 px tube is exactly what beaded the rig into a dotted line
     * elsewhere on this ship.
     *
     * The texture is square but the sail is 12.35 x 8.55, so a rope running at
     * 45 degrees in the world runs at atan(12.35/8.55) in texture space. Get
     * that wrong and the diamonds come out as lozenges that shear as the sail
     * bellies. */
    {
      const PITCH = S * 0.9 / 12.35;                 // 0.9 m in texture x
      const SLOPE = (S / 8.55) / (S / 12.35);        // world 45 deg -> texture slope
      const rl = rng(0x2e19);
      /* VOLUME. First pass of this was a cream lattice at 0.30 alpha and 3 px,
       * and it became instantly the loudest object in the frame — a bright
       * regular plaid over the whole sail, legible at 430 m, which is exactly
       * the "one crisp graphic laid over a surface" failure the roundel was
       * just fixed for. In the Myraham plate the reip is a WHISPER: you only
       * find it because you know it is there. It is 20 mm cordage on a 12 m
       * sail — a third of a pixel at any distance this is ever seen from — so
       * it is a faint tonal disturbance, not a drawn line. Alpha down 3x, the
       * lit strand pulled back to a hair above the cloth's own value rather
       * than to cream, and the shadow doing most of the work. */
      /* ...and it was still gingham: a perfectly constant pitch running dead
       * straight over every panel of the sail INCLUDING the painted luff, so
       * it read as a printed check rather than as cordage laced over cloth.
       * Two things fix that inside a painted lattice. The pitch is a property
       * of the CLOTH — a sailmaker laces the reip panel by panel and no two
       * panels are at the same tension — so it wanders by a few percent per
       * strand. And the lacing is bent over the sail's own bolt ropes at the
       * edges, which means it thins and disappears into the doubled canvas at
       * the luff and the leech rather than being painted across them. */
      const strand = (x0, dir, tension) => {
        // shadow under the rope first, then the lit rope on top of it: one
        // line alone is a drawn line, the pair is a rope lying ON something
        for (const pass of [0, 1]) {
          g.strokeStyle = pass === 0 ? '#2a2218' : '#8a7f66';
          const base = pass === 0 ? 0.15 : 0.10;
          g.lineWidth = (pass === 0 ? S * 0.0040 : S * 0.0026) * tension;
          const off = pass === 0 ? S * 0.0018 : 0;
          for (let i = 0; i < 20; i++) {
            const y0 = S * i / 20, y1 = S * (i + 1) / 20;
            const xa = x0 + dir * y0 / SLOPE, xb = x0 + dir * y1 / SLOPE;
            /* Fade into the doubled canvas at both edges. The bands run to
             * x 0.085 and from x 0.915, so the lacing is gone by then. */
            const ex = clamp(Math.min(xa, xb) / S, 0, 1);
            const edge = smoothstep(0.02, 0.13, ex) * (1 - smoothstep(0.87, 0.98, ex));
            if (edge < 0.02) continue;
            g.globalAlpha = base * edge * tension;
            g.beginPath();
            for (const [yy, xx] of [[y0, xa], [y1, xb]]) {
              const wob = Math.sin(yy * 0.055 + x0 * 0.03) * S * 0.0035 + (rl() - 0.5) * S * 0.0022;
              g.lineTo(xx + wob + off, yy + off);
            }
            g.stroke();
          }
        }
      };
      // both families, run well off both edges so the net covers the corners.
      // The per-strand pitch jitter is what stops the diamonds being a grid.
      for (let k = -14; k <= 20; k++) strand(k * PITCH * (1 + (rl() - 0.5) * 0.10), 1, 0.78 + rl() * 0.5);
      for (let k = -6; k <= 28; k++) strand(k * PITCH * (1 + (rl() - 0.5) * 0.10), -1, 0.78 + rl() * 0.5);
      // the seizings at the crossings — a turn of small stuff, one dark dot
      g.globalAlpha = 0.18; g.fillStyle = '#221c12';
      for (let a = -14; a <= 20; a++) {
        for (let b = -6; b <= 28; b++) {
          // solve the two lines for their intersection in texture space
          const yy = (b - a) * PITCH * SLOPE * 0.5;
          if (yy < -S * 0.02 || yy > S * 1.02) continue;
          const xx = a * PITCH + yy / SLOPE;
          if (xx < -S * 0.02 || xx > S * 1.02) continue;
          g.beginPath(); g.arc(xx, yy, S * 0.0042, 0, Math.PI * 2); g.fill();
        }
      }
      g.globalAlpha = 1;
    }

    const t = new T.CanvasTexture(c);
    t.colorSpace = T.SRGBColorSpace;
    t.anisotropy = 16;
    t.needsUpdate = true;
    return t;
  })();

  const sailMat = addSailLight(new T.MeshStandardMaterial({
    map: sailTex, normalMap: cloth.normalMap, roughnessMap: cloth.roughnessMap,
    // The weave normal is the other half of the moiré: at full strength it
    // rewrites sN per texel and the transmission term flickers with it. At 0.28
    // the sail still came out with a visible screen-door grid laid over the
    // sigil at every distance — a four-pixel weave period beating against the
    // framebuffer. The cloth's read has to come from the CREASES, which are
    // real geometry in sailPoint(), not from the weave.
    // shadowNormalBias was inert here: normalBias is a LightShadow property in
    // three 0.170, not a Material one. Self-shadowing is handled by shadowSide.
    /* envMapIntensity defaulted to 1.0 here, which on a 21-unit sky puts
     * 0.04 x 21 = 0.84 linear of albedo-independent sky reflection onto a
     * sheet whose own albedo is now 0.14. That single term was most of what
     * kept the shaded side of the sail from ever going dark, and it carries
     * no fold, no crease and no weave. */
    /* ...and 0.20 was still the thing draining the dye out of the bottom of
     * the sail. F0 is 0.04 and it does not depend on albedo, so on a 21-unit
     * sky this term delivers a flat NEUTRAL 0.17 linear onto every texel of
     * the sheet. Where the cloth is bright that is a fifth of the value and
     * invisible; down at the foot, where the transmission has died and the
     * whole surface is sitting near 0.07 display, it is most of the pixel —
     * which is exactly why the foot measured rgb 23/20/22, R/B 1.05, a
     * perfectly neutral grey on an oxblood sail. Dropping it is what lets the
     * madder hold into the shadow instead of washing out as it darkens. */
    roughness: 1.0, metalness: 0.0, side: T.DoubleSide, shadowSide: T.FrontSide,
    normalScale: new T.Vector2(0.05, 0.05), envMapIntensity: 0.055,
    // carries the cloth's own crown/valley shading — see the curvature solve
    // at the end of updateSail()
    vertexColors: true,
    /* Gain, swept on measured frames rather than guessed: 0.52 gave a median
     * of 0.076 display, 0.78 gave 0.152 once Beer-Lambert had taken its cut,
     * 1.15 lands ~0.18 — inside the 0.16-0.22 the reference plates sit in, and
     * about 1:4 against a 0.72 sky. Deliberately NOT pushed to the 1:2.5 the
     * bright-sky reading of the plates would imply: this frame's macro value
     * structure (dark ship, bright sky, nothing clipped) is the thing that
     * makes it read as cinematic, and a sail lighter than the water it sits on
     * would buy fold contrast by throwing that away. */
  }), 1.15);

  const sailGeo = new T.PlaneGeometry(1, 1, SU, SV);
  const sailPos = sailGeo.getAttribute('position');
  const sailNrm = sailGeo.getAttribute('normal');
  const sailUV = sailGeo.getAttribute('uv');
  const sailN = sailPos.count;
  /* THE CROWN-AND-VALLEY TERM.
   *
   * Beer-Lambert above makes the folds read when the sun is behind the cloth.
   * This makes them read FULL STOP — including on the other tack, in shadow,
   * and at the moment the yard braces round and the transmission lobe swings
   * off the sheet. It is the surface's own curvature: the inside of a crease
   * sees a hand's width of cloth all round it and is occluded, the crown of a
   * fold sees the whole hemisphere and is not. That is ambient occlusion, it
   * is view-independent, it is the correct model, and unlike every angular
   * term in the shader it cannot saturate no matter where the sun is.
   *
   * Solved on the same lattice the normals come off, so it costs one dot
   * product per node, and written into the colour attribute so it multiplies
   * diffuseColor — which means the transmission, the sky bounce and the paint
   * mask all pick it up for free rather than each needing their own copy. */
  const sailCol = new T.Float32BufferAttribute(new Float32Array(sailN * 3).fill(1), 3);
  sailGeo.setAttribute('color', sailCol);
  const sailUVv = new Float32Array(sailN * 2);
  for (let i = 0; i < sailN; i++) {
    // PlaneGeometry uv: (0,0) bottom-left .. (1,1) top-left. Remap to (u across, v down from head)
    sailUVv[i * 2] = sailUV.getX(i);
    sailUVv[i * 2 + 1] = 1 - sailUV.getY(i);
  }
  /* Inset the SAMPLED uv by three texels on every side. ClampToEdge reads the
   * outermost texel column right along the polygon rim, and those texels are
   * the tail of whatever the last brush stroke was — which is where the pale
   * hairline down the free leech came from. The solve still runs on the full
   * 0..1 lattice; only the texture lookup is pulled in. */
  {
    const IN = 3 / 1024;
    for (let i = 0; i < sailN; i++) {
      sailUV.setXY(i, IN + sailUV.getX(i) * (1 - 2 * IN), IN + sailUV.getY(i) * (1 - 2 * IN));
    }
    sailUV.needsUpdate = true;
  }
  const sailMesh = new T.Mesh(sailGeo, sailMat);
  // The mast and the rig printing across the canvas is one of the strongest
  // reads in Myraham2x02.webp, so the sail HAS to receive. What broke it before
  // was shadowSide DoubleSide: the sheet then tested against its own backface
  // depth and self-shadowed to flat black. FrontSide plus a normal bias means
  // only what is genuinely in front of it can darken it.
  sailMesh.castShadow = true; sailMesh.receiveShadow = true;
  sailMesh.frustumCulled = false;
  yardGrp.add(sailMesh);

  /** the cloth solve. u across (0 = luff/port), v down (0 = head).
   *
   * THE SILHOUETTE IS THE WHOLE POINT. Only the luff and the head of a square
   * sail are constrained — the leech is a FREE edge. The old envelope was
   * sin(PI*u)^0.78, which is zero at u=0 AND u=1, so the cloth's depth was
   * pinned to zero at both leeches and the outline could not be anything but a
   * rectangle no matter how much belly went in. The envelope below is anchored
   * at the luff alone and reaches full depth at the leech, which is what lets
   * the edge curve out, hook back, and read as cloth from any angle.
   */
  /* fine: 1 when the cloth lattice is solved at full density, falling to 0 on
   * the LOD strides. The short travelling wave is 2.5 m, which is roughly the
   * stride-3 sample pitch — left running it would alias into crawling static
   * instead of fading out. Set by updateSail() before the bolt ropes and the
   * reef points sample the same surface, so all three agree within a frame. */
  const SAIL_STATE = { belly: 1.0, shiver: 1.0, fine: 1.0 };
  function sailPoint(u, v, t, out) {
    const uc = clamp(u, 0, 1), vc = clamp(v, 0, 1);
    const w = lerp(SAIL_HEAD_W, SAIL_FOOT_W, v);
    let x = (u - 0.5) * w;
    /* THE LEECH OUTLINE.
     * The old roach was 0.55 m over a 12.35 m foot and only fired for uc>0.55,
     * and the leech curl below moves z, not x — so nothing in the solve ever
     * touched the SILHOUETTE and the sail rendered as a hard trapezoid with a
     * ruled free edge. A real square sail's leech is hollow at the head where
     * the cloth is stretched onto the yard, carries its full roach at about
     * six tenths of the drop, and hooks back at the clew where the sheet is
     * loading it. That profile is the whole reason a sail reads as cloth in
     * silhouette against a bright sky. */
    const leech = -0.15 * (1 - smoothstep(0.0, 0.30, vc))
      + 1.30 * Math.pow(Math.sin(Math.PI * Math.pow(vc, 0.78)), 1.15)
      - 0.40 * smoothstep(0.70, 1.0, vc);
    x += leech * Math.pow(uc, 2.0);

    /* THE HEAD IS LACED TO THE YARD, so it SAMPLES the yard's own curve.
     *
     * See the note on yardDroopY(). Two independent formulas for one joint is
     * the bug that put the cloth 0.85 m clear of the spar at both arms. The
     * head now sits exactly on the spar's underside, and because every panel
     * of cloth hangs from its own lacing point the droop carries all the way
     * down the drop — only relaxing a little as the sheet takes up its own
     * tension, which is why a real sail bent to a bowed yard has a curved
     * foot and not a ruled one.
     *
     * The only thing left in the head that is NOT the yard is the scallop
     * BETWEEN the lacings, and it is strictly negative: cloth hangs below the
     * spar it is bent to, it never pokes up through it. */
    const headF = 1 - smoothstep(0.0, 0.16, v);
    const laceSag = yardRadius(x) + 0.02
      + 0.055 * Math.abs(Math.sin(uc * Math.PI * 11));
    let y = -v * SAIL_DEPTH
      + yardDroopY(x) * (1 - 0.30 * vc)
      - laceSag * headF;
    /* The foot is a FREE edge between tack and clew and it hangs in a real
     * catenary. pow(v,3)*sin()*0.30 gave 0.30 m of swing and no droop at all,
     * so the bottom of the sail was a ruled line as well. */
    const footF = smoothstep(0.50, 1.0, vc);
    y -= (0.70 * Math.pow(Math.sin(Math.PI * uc), 0.85)
      + 0.18 * Math.sin(u * Math.PI * 1.4 + t * 0.9)) * footF;

    // depth envelope: 0 at the luff, full at the free leech
    const envU = Math.pow(clamp((uc - 0.02) / 0.98, 0, 1), 0.55);
    const env = envU * Math.pow(vc, 0.34) * (1 - 0.13 * v * v);
    // the spar bows forward as well as down, and the cloth goes with it
    let z = yardBowZ(x) * (1 - 0.45 * vc);
    z -= 1.62 * env * SAIL_STATE.belly;                                  // the standing belly
    /* Diagonal creases running luff to clew.
     * These were sin(u*2.6) and sin(u*4.3): 0.41 and 0.68 of a cycle across the
     * WHOLE sheet, which is not a crease, it is a lean. Measured, a square metre
     * of this cloth spanned 0.01-0.03 display luminance — a printed card. A fold
     * is a WAVELENGTH problem, not an amplitude one: the pitch has to be under
     * two metres before the crown and the valley can be far enough apart in
     * angle to land on different sides of the terminator. 9.5 is 1.51 cycles
     * (8.2 m), 15.0 is 2.39 (5.2 m); with the cusp train below at 1.77 m they
     * beat into the irregular fold spacing real gathered canvas has. */
    z -= 0.30 * env * Math.sin(u * 9.5 + v * 4.1 + 0.8);
    z -= 0.16 * env * Math.sin(u * 15.0 - v * 2.2 + 2.4);
    /* Standing creases, head to foot. Everything above is a SINE, and a sine is
     * a bulge: over 12 m of cloth those two terms are barely two lazy swells,
     * which is why the sheet still rendered as a printed card with no fold
     * shading anywhere on it. A crease in real canvas is CUSPED — a narrow hard
     * valley with a broad crown between — and it is the cusp that throws the
     * shadow. Six of them across the sail, fanning slightly from head to foot
     * the way cloth gathered on a yard actually hangs. */
    /* THE FOLDS. This is the term that decides whether the sail is cloth.
     *
     * At uc*PI*3.5 the valleys sit 0.286 apart in u = 3.53 m on a 12.35 m foot,
     * so there were three and a half folds across the whole sheet and each one
     * was a lazy swell 1.8 m wide against a 0.78 m depth — about 23 degrees of
     * normal swing, which under a broad sky is no swing at all. Seven cusps put
     * the pitch at 1.77 m with a 0.88 m half-width against the same depth, and
     * that is ~40 degrees: enough for the crown to be lit and the valley to be
     * in shadow, which is the only thing that reads as a fold. The reference
     * plates carry six to ten of these on a sail of this size.
     *
     * The +vc*0.9 phase is what fans them from head to foot, so they are not a
     * corrugation — canvas gathered on a yard spreads as it falls. */
    /* ...and the fold field is NOT uniform down the drop, which was the other
     * half of why this cloth read as noise rather than as drape. Measured
     * against The_Silence over a nine-row crest scan: the plate's fold pitch
     * runs 18 px to 52 px between rows (31 percent spread) and its ripple RMS
     * varies 12.5x from head to foot. Ours was 20-25 px with a 7 percent
     * spread and a 1.9x RMS range — the same medium crinkle at every height,
     * which is the signature of a per-vertex ripple rather than cloth loaded
     * from its attachment points.
     *
     * Real canvas is TIGHT and busy where it is gathered onto the spar, goes
     * near-flat across the loaded belly because the wind has pulled the
     * wrinkles out of it, and gathers again at the free foot where nothing is
     * holding it. That is three distinct regimes down one sheet, and it is
     * what makes the eye read a bag of air instead of a textured card. */
    const cusp = Math.pow(Math.abs(Math.sin(uc * Math.PI * 7.0 + 0.55 + vc * 0.9)), 0.42);
    const foldA = 0.26 + 1.15 * Math.exp(-Math.pow(vc / 0.19, 2)) + 0.80 * Math.pow(vc, 2.6);
    z += (0.54 * env + 0.09) * (1 - cusp) * foldA;
    /* The gather at the head: a second, much tighter cusp train that lives
     * only in the top fifth, where the cloth is bunched between the lacings.
     * 17 cusps on an 11.15 m head is a 0.65 m pitch — one per woven vadmal
     * strip, which is exactly where gathered cloth folds. */
    const gather = Math.pow(Math.abs(Math.sin(uc * Math.PI * 17.0 + 0.31)), 0.30);
    z += 0.155 * (1 - gather) * Math.exp(-Math.pow(vc / 0.21, 2));
    // The 11.0-frequency second set was a 1.1 m ripple at 12 m wide — pure
    // noise on the normal, no shading, deleted.
    // a hard crease pulling into each clew, where the sheet loads the corner
    const clewA = Math.exp(-(Math.pow((uc - 1) / 0.34, 2) + Math.pow((vc - 1) / 0.30, 2)));
    const clewB = Math.exp(-(Math.pow(uc / 0.30, 2) + Math.pow((vc - 1) / 0.30, 2)));
    z -= 0.55 * clewA + 0.30 * clewB;
    /* THE TRAVELLING WAVE — the brief asks for one, and sin(u*6.2 - t*1.95)
     * was not one. That is a 12.5 m wavelength, i.e. ONE wave the width of the
     * sail, crossing in 3.2 s: it reads as the sheet breathing, not as a ripple
     * running out to the leech. 22.0 is a 2.5 m wavelength travelling at about
     * 6 m/s, which is a ripple you can watch leave the luff and arrive at the
     * free edge. Amplitude comes DOWN as the frequency goes up — the folds
     * above own the value structure now, this owns the motion.
     *
     * Gated by SAIL_STATE.fine: past 60 m the lattice is solved on a stride and
     * a 2.5 m wave lands near the sample pitch, so it would alias into crawling
     * static rather than fade out. Solved nodes are shared with the bolt ropes
     * and reef points, which is why the gate lives in the state and not here. */
    const fine = SAIL_STATE.fine;
    z -= 0.16 * env * fine * Math.sin(u * 22.0 - t * 15.0 + v * 1.35);   // travelling wave, luff -> leech
    z -= 0.07 * env * fine * Math.sin(u * 38.0 - t * 24.0 + v * 2.70 + 1.9);  // second harmonic
    z -= 0.085 * env * Math.sin(v * 7.1 - t * 2.4 + u * 3.1);           // vertical ripple
    // luff shiver — the leading edge is lifting and snapping
    const lu = Math.exp(-u * 9.5) * (0.30 + 0.70 * v);
    z -= lu * 0.46 * Math.sin(u * 26.0 - t * 12.6) * (0.6 + 0.4 * Math.sin(v * 5.2 + t * 3.1)) * SAIL_STATE.shiver;
    z -= lu * 0.20 * Math.sin(u * 44.0 - t * 19.0 + v * 3.0) * SAIL_STATE.shiver;
    // the leech is loose: it curls and hooks rather than fluttering in place
    const le = smoothstep(0.72, 1.0, uc);
    z -= le * (0.34 + 0.26 * Math.sin(t * 1.3 + v * 3.1)) * Math.pow(vc, 0.5);
    z -= le * 0.20 * Math.sin(t * 6.1 + v * 4.4);
    return out.set(x, y, z);
  }
  /* The cloth solve, on the lattice.
   *
   * PlaneGeometry is row-major — index = iy*(SU+1)+ix — so the sail is a
   * regular grid and the normals can come from the grid itself. The old solve
   * called sailPoint THREE times per vertex to finite-difference a normal:
   * 8,184 evaluations a frame at 62x44, every frame, at every range, of a
   * function with a dozen trig terms in it. Differencing the neighbours that
   * are already solved costs nothing, is more accurate (it is the normal of
   * the mesh that actually renders, not of the analytic surface), and drops it
   * to 2,835. Past 60 m the lattice is solved on a stride and filled by
   * bilinear interpolation, which takes it to about 750.
   */
  const SW = SU + 1, SH_ = SV + 1;
  const _sp0 = new T.Vector3(), _sn = new T.Vector3(), _sv1 = new T.Vector3(), _sv2 = new T.Vector3();
  const _grid = new Float32Array(SW * SH_ * 3);
  let sailStride = 1;
  /** solved-node brackets for a given stride, so the fill is a table lookup */
  function strideTable(n, st) {
    const lo = new Int32Array(n), hi = new Int32Array(n), fr = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = Math.min(Math.floor(i / st) * st, n - 1);
      let b = Math.min(a + st, n - 1);
      if (a === n - 1) b = a;
      lo[i] = a; hi[i] = b; fr[i] = b > a ? (i - a) / (b - a) : 0;
    }
    return { lo, hi, fr };
  }
  const STRIDE_T = { 1: null, 2: { x: strideTable(SW, 2), y: strideTable(SH_, 2) }, 3: { x: strideTable(SW, 3), y: strideTable(SH_, 3) } };

  const _curv = new Float32Array(SW * SH_);
  function updateSail(t, stride = 1) {
    const st = STRIDE_T[stride] ? stride : 1;
    sailStride = st;
    SAIL_STATE.fine = st === 1 ? 1.0 : (st === 2 ? 0.45 : 0.0);
    let curvSum = 0;
    if (st === 1) {
      for (let iy = 0; iy < SH_; iy++) {
        for (let ix = 0; ix < SW; ix++) {
          const i = iy * SW + ix;
          sailPoint(sailUVv[i * 2], sailUVv[i * 2 + 1], t, _sp0);
          _grid[i * 3] = _sp0.x; _grid[i * 3 + 1] = _sp0.y; _grid[i * 3 + 2] = _sp0.z;
        }
      }
    } else {
      const TX = STRIDE_T[st].x, TY = STRIDE_T[st].y;
      // solve only the nodes the tables bracket to
      for (let iy = 0; iy < SH_; iy++) {
        if (TY.lo[iy] !== iy) continue;
        for (let ix = 0; ix < SW; ix++) {
          if (TX.lo[ix] !== ix) continue;
          const i = iy * SW + ix;
          sailPoint(sailUVv[i * 2], sailUVv[i * 2 + 1], t, _sp0);
          _grid[i * 3] = _sp0.x; _grid[i * 3 + 1] = _sp0.y; _grid[i * 3 + 2] = _sp0.z;
        }
      }
      // fill the rest bilinearly off the four solved corners
      for (let iy = 0; iy < SH_; iy++) {
        const y0 = TY.lo[iy], y1 = TY.hi[iy], fy = TY.fr[iy];
        for (let ix = 0; ix < SW; ix++) {
          const x0 = TX.lo[ix], x1 = TX.hi[ix], fx = TX.fr[ix];
          if (x0 === ix && y0 === iy) continue;
          const i = (iy * SW + ix) * 3;
          const a = (y0 * SW + x0) * 3, b = (y0 * SW + x1) * 3;
          const c = (y1 * SW + x0) * 3, d = (y1 * SW + x1) * 3;
          for (let k = 0; k < 3; k++) {
            const top = _grid[a + k] + (_grid[b + k] - _grid[a + k]) * fx;
            const bot = _grid[c + k] + (_grid[d + k] - _grid[c + k]) * fx;
            _grid[i + k] = top + (bot - top) * fy;
          }
        }
      }
    }
    // positions and grid-differenced normals in one pass
    for (let iy = 0; iy < SH_; iy++) {
      for (let ix = 0; ix < SW; ix++) {
        const i = iy * SW + ix;
        const p = i * 3;
        sailPos.setXYZ(i, _grid[p], _grid[p + 1], _grid[p + 2]);
        const xa = (iy * SW + Math.max(ix - 1, 0)) * 3, xb = (iy * SW + Math.min(ix + 1, SW - 1)) * 3;
        const ya = (Math.max(iy - 1, 0) * SW + ix) * 3, yb = (Math.min(iy + 1, SH_ - 1) * SW + ix) * 3;
        _sv1.set(_grid[xb] - _grid[xa], _grid[xb + 1] - _grid[xa + 1], _grid[xb + 2] - _grid[xa + 2]);
        _sv2.set(_grid[yb] - _grid[ya], _grid[yb + 1] - _grid[ya + 1], _grid[yb + 2] - _grid[ya + 2]);
        _sn.crossVectors(_sv2, _sv1);
        if (_sn.lengthSq() < 1e-12) _sn.set(0, 0, -1); else _sn.normalize();
        sailNrm.setXYZ(i, _sn.x, _sn.y, _sn.z);
        /* Second difference along both lattice axes, projected onto the normal
         * and divided by the local spacing, which makes it a curvature in 1/m
         * rather than a number that changes meaning when SU or SV change.
         * Positive = concave = the inside of a crease; negative = the crown of
         * a fold. The clamp is asymmetric because a valley darkens further
         * than a crown brightens — occlusion has a floor of zero and no
         * ceiling, whereas the crown can only ever get back to full sky. */
        const hu = 0.5 * Math.hypot(_grid[xb] - _grid[xa], _grid[xb + 1] - _grid[xa + 1], _grid[xb + 2] - _grid[xa + 2]);
        const hv = 0.5 * Math.hypot(_grid[yb] - _grid[ya], _grid[yb + 1] - _grid[ya + 1], _grid[yb + 2] - _grid[ya + 2]);
        const lu = ((_grid[xa] + _grid[xb] - 2 * _grid[p]) * _sn.x
          + (_grid[xa + 1] + _grid[xb + 1] - 2 * _grid[p + 1]) * _sn.y
          + (_grid[xa + 2] + _grid[xb + 2] - 2 * _grid[p + 2]) * _sn.z) / Math.max(hu * hu, 1e-4);
        const lv = ((_grid[ya] + _grid[yb] - 2 * _grid[p]) * _sn.x
          + (_grid[ya + 1] + _grid[yb + 1] - 2 * _grid[p + 1]) * _sn.y
          + (_grid[ya + 2] + _grid[yb + 2] - 2 * _grid[p + 2]) * _sn.z) / Math.max(hv * hv, 1e-4);
        _curv[i] = lu + 0.45 * lv;
        curvSum += _curv[i];
      }
    }
    /* Re-centred on the sheet's own mean before it is applied. A bellied sail
     * is concave nearly everywhere, so the raw curvature has a large positive
     * mean and multiplying it straight in cost about a fifth of the sail's
     * VALUE to buy its contrast — pulling directly against the blocker this
     * whole pass exists to fix. Subtracting the mean makes it a pure contrast
     * operation: crowns and valleys separate, the median does not move, and
     * the coefficient can be pushed hard without the sheet going dark again. */
    {
      const mean = curvSum / (SW * SH_);
      for (let i = 0; i < SW * SH_; i++) {
        const sh = clamp(1 - (_curv[i] - mean) * 0.52, 0.26, 1.55);
        sailCol.setXYZ(i, sh, sh * 0.985, sh * 0.965);   // valleys go slightly cool
      }
    }
    sailPos.needsUpdate = true; sailNrm.needsUpdate = true; sailCol.needsUpdate = true;
  }
  updateSail(0);
  sailGeo.computeBoundingSphere();

  /* --- bolt ropes: real tubes that track the cloth ------------------ */
  function makeDynamicTube(n, radius, radial) {
    const pts = [];
    for (let i = 0; i <= n; i++) pts.push(new T.Vector3(i * 0.1, 0, 0));
    const g = tubeGeo(pts, () => radius, radial, 3);
    return { geo: g, n, radial, radius, pts };
  }
  function refreshTube(tube, pts) {
    const pos = tube.geo.getAttribute('position');
    const nrm = tube.geo.getAttribute('normal');
    const N = pts.length;
    const rad = tube.radial;
    const T0 = [], NN = [], BB = [];
    const up = new T.Vector3(0, 0, 1);
    for (let i = 0; i < N; i++) {
      const a = pts[Math.max(i - 1, 0)], b = pts[Math.min(i + 1, N - 1)];
      T0.push(new T.Vector3().subVectors(b, a).normalize());
    }
    let n0 = new T.Vector3().crossVectors(T0[0], up);
    if (n0.lengthSq() < 1e-6) n0.set(1, 0, 0);
    n0.normalize();
    let vi = 0;
    for (let i = 0; i < N; i++) {
      if (i > 0) {
        const axis = new T.Vector3().crossVectors(T0[i - 1], T0[i]);
        const s = axis.length();
        if (s > 1e-7) n0.applyAxisAngle(axis.normalize(), Math.atan2(s, T0[i - 1].dot(T0[i])));
        n0.addScaledVector(T0[i], -n0.dot(T0[i])).normalize();
      }
      NN.push(n0.clone()); BB.push(new T.Vector3().crossVectors(T0[i], n0).normalize());
      for (let j = 0; j <= rad; j++) {
        const a = (j / rad) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
        const nx = NN[i].x * ca + BB[i].x * sa, ny = NN[i].y * ca + BB[i].y * sa, nz = NN[i].z * ca + BB[i].z * sa;
        pos.setXYZ(vi, pts[i].x + nx * tube.radius, pts[i].y + ny * tube.radius, pts[i].z + nz * tube.radius);
        nrm.setXYZ(vi, nx, ny, nz);
        vi++;
      }
    }
    pos.needsUpdate = true; nrm.needsUpdate = true;
  }
  // radial 5 is a pentagon: two of its five facets face the light and three do
  // not, so as the rope crosses a pixel the section flips lit/unlit and 12 m of
  // bolt rope aliases into a black-and-white beaded chain. 8 is the point at
  // which the terminator runs smoothly round a 40 mm cable.
  const BOLT_N = HI ? 34 : 20;
  /* The sail is DoubleSide cloth with zero thickness, so at the near-tangent
   * port-leech crop you look straight through the edge — a 12 m sheet seen
   * edge-on at 3 m has to read as a hemmed, rope-bound edge with substance.
   * Rather than extrude the last two percent of the lattice (which fights the
   * grid-differenced normal solve at exactly the row the folds are steepest),
   * the bolt ropes ARE the hem, so they have to be big enough and light enough
   * to draw it: 45/52 mm, and no longer black. */
  const boltLuff = makeDynamicTube(BOLT_N, 0.045, 8);
  const boltLeech = makeDynamicTube(BOLT_N, 0.045, 8);
  const boltFoot = makeDynamicTube(BOLT_N, 0.052, 8);
  // the bolt ropes are rewritten every frame, so they stay as three live meshes
  const boltGroup = new T.Group();
  for (const b of [boltLuff, boltLeech, boltFoot]) {
    const mm = new T.Mesh(normalise(b.geo, { r: 0.85, g: 0.80, b: 0.72 }), matCord);
    mm.frustumCulled = false; mm.castShadow = true;
    boltGroup.add(mm);
  }
  yardGrp.add(boltGroup);
  const _bp = [];
  function updateBolts(t) {
    const fill = (tube, uf, vf) => {
      const pts = _bp;
      pts.length = 0;
      for (let i = 0; i <= tube.n; i++) {
        const f = i / tube.n;
        const v = new T.Vector3();
        sailPoint(uf(f), vf(f), t, v);
        pts.push(v);
      }
      refreshTube(tube, pts);
    };
    fill(boltLuff, () => 0.004, (f) => f);
    fill(boltLeech, () => 0.996, (f) => f);
    fill(boltFoot, (f) => f, () => 0.996);
  }
  updateBolts(0);

  /* --- reef points: two rows of short lines hanging off the cloth --- */
  /* Thirty points, every one 0.30 m, every one swung by the same sin(t*2.2+k),
   * hung off two ruler-straight rows: they rendered as upholstery studs and
   * were the second loudest feature on the sail. A reef point is a short
   * length of line whose ends were cut by hand, so no two are the same length;
   * and an UNUSED reef point is tucked — roughly a third of them lie flat
   * against the cloth rather than hanging. */
  const REEF_JIT = (() => {
    const rj = rng(0x2eef);
    const a = [];
    for (let i = 0; i < reefN * REEF_ROWS.length; i++) {
      a.push({
        len: 0.60 + rj() * 0.90,               // 0.18 - 0.45 m off the 0.30 m base
        tuck: rj() < 0.34,                     // laid flat against the canvas
        du: (rj() - 0.5) * 0.012,
        dv: (rj() - 0.5) * 0.024,
        ph: rj() * 6.283, sw: 0.55 + rj() * 0.9,
      });
    }
    return a;
  })();
  const reefIM = (() => {
    const g = tubeGeo([new T.Vector3(0, 0, 0), new T.Vector3(0, -0.16, 0), new T.Vector3(0, -0.30, 0.03)], () => 0.012, 6, 1.2);
    const im = new T.InstancedMesh(normalise(g, { r: 0.72, g: 0.67, b: 0.58 }), matCord, reefN * REEF_ROWS.length);
    im.frustumCulled = false;
    // 30 instances of a 12 mm cord cost a full shadow pass and resolve nothing
    // in a 3072 map covering 120 m. The analytic sail occluder does the work.
    im.castShadow = false;
    yardGrp.add(im);
    return im;
  })();
  const _rm = new T.Matrix4(), _rq = new T.Quaternion(), _rs = new T.Vector3(1, 1, 1), _rp = new T.Vector3();
  const _rDown = new T.Vector3(), _rUp = new T.Vector3(0, -1, 0), _rInv = new T.Quaternion();
  const _rq2 = new T.Quaternion(), _re = new T.Euler(0, 0, 0, 'YXZ');
  const _rpB = new T.Vector3(), _rTan = new T.Vector3();
  function updateReef(t) {
    // A reef point HANGS. The old code set a raw Euler in yard space, so once
    // the yard braced round the points stopped pointing down and stuck out of
    // the cloth sideways. Solve world-down back into yard space instead.
    yardGrp.updateWorldMatrix(true, false);
    _rInv.setFromRotationMatrix(yardGrp.matrixWorld).invert();
    _rDown.set(0, -1, 0).applyQuaternion(_rInv).normalize();
    let i = 0;
    for (const v of REEF_ROWS) {
      for (let k = 0; k < reefN; k++) {
        const j = REEF_JIT[i];
        const u = clamp(0.055 + (k / (reefN - 1)) * 0.89 + j.du, 0.02, 0.98);
        const vv = clamp(v + j.dv, 0.02, 0.98);
        sailPoint(u, vv, t, _rp);
        if (j.tuck) {
          /* Tucked: the point lies along the cloth, following the seam it is
           * bent onto rather than pointing at the deck. Take the direction
           * from the surface itself so it follows the belly. */
          sailPoint(clamp(u + 0.03, 0, 1), vv, t, _rpB);
          _rTan.subVectors(_rpB, _rp).normalize();
          _rq.setFromUnitVectors(_rUp, _rTan);
        } else {
          _rq.setFromUnitVectors(_rUp, _rDown);
          _re.set(Math.sin(t * 2.2 * j.sw + j.ph) * 0.20, 0, Math.sin(t * 1.7 * j.sw + j.ph * 0.6) * 0.24);
          _rq.multiply(_rq2.setFromEuler(_re));
        }
        _rs.set(1, j.len, 1);
        _rm.compose(_rp, _rq, _rs);
        reefIM.setMatrixAt(i++, _rm);
      }
    }
    reefIM.instanceMatrix.needsUpdate = true;
  }
  updateReef(0);

  /* ================================================================ */
  /* 7. STANDING AND RUNNING RIGGING                                   */
  /* ================================================================ */
  const rigGeoms = [];
  const rigProg = [];
  const rigPhase = [];
  const MASTHEAD = new T.Vector3(0, MAST_TOP - 0.15, MAST_Z + 0.10);

  const rigCentre = [];
  const rigRad = [];
  function addRope(a, b, sag, rad = 0.030, lateral = null, n = 20, radial = 0) {
    const pts = sagLine(a, b, sag, n, lateral);
    /* Two things turned every rope in every frame into a beaded chain.
     * One: a pentagonal section. Two of five facets face the light and three
     * do not, so the lit/unlit flip happens WITHIN one pixel as the line runs
     * diagonally across the framebuffer. Anything over 20 mm gets eight sides.
     * Two: the lay. At uRepeat 0.8 the three-strand helix repeats every 14 cm,
     * which at 20-70 m is close to one texel per pixel — the classic recipe
     * for a moving dotted line. 0.25 puts the lay at ~45 cm: still texture at
     * arm's length, a flat tone at range, which is correct. */
    const rd = radial || (rad > 0.020 ? 8 : 5);
    const g = tubeGeo(pts, () => rad, rd, 0.25);
    const cnt = g.getAttribute('position').count;
    const prog = new Float32Array(cnt);
    const ph = new Float32Array(cnt);
    const ctr = new Float32Array(cnt * 3);
    const rr = new Float32Array(cnt);
    const phase = R() * 6.28;
    for (let i = 0; i < cnt; i++) {
      const row = Math.floor(i / (rd + 1));
      prog[i] = row / n;
      ph[i] = phase;
      const p = pts[Math.min(row, pts.length - 1)];
      ctr[i * 3] = p.x; ctr[i * 3 + 1] = p.y; ctr[i * 3 + 2] = p.z;
      rr[i] = rad;
    }
    rigCentre.push(ctr); rigRad.push(rr);
    rigProg.push(prog); rigPhase.push(ph);
    // tarred hemp, not galvanised wire. At 0.82 the rig was LIGHTER than both
    // the sail and the hull and read as radio-mast guy wire.
    rigGeoms.push(normalise(g, { r: 0.38, g: 0.34, b: 0.28 }));
  }

  const stemTop = stemCurve.getPoint(0.90).clone();
  const sternTop = sternCurve.getPoint(0.88).clone();

  /* 72 mm stays read 4-6 px at 30 m and looked like scaffolding. Real standing
   * rigging on a hull this size is 32-44 mm, and there is a LOT more of it —
   * The_Silence.webp shows a dense web, not six lines. */
  addRope(MASTHEAD, stemTop, 0.42, 0.022, null, 24);                                  // forestay
  addRope(MASTHEAD, sternTop, 0.46, 0.022, null, 24);                                 // backstay
  // shrouds, four a side, to chain plates on the sheer
  const shroudZ = [-3.4, -1.5, 0.6, 2.9];
  const deadeyes = [];
  const shroudAnchor = [];
  for (const side of [1, -1]) {
    for (let i = 0; i < shroudZ.length; i++) {
      const z = shroudZ[i];
      const x = sheerHalfW(z) - 0.10, y = sheerAt(z) + 0.05;
      const anchor = new T.Vector3(side * x, y + 0.44, z);
      shroudAnchor.push({ side, i, anchor });
      addRope(MASTHEAD, anchor, 0.16 + i * 0.04, 0.019, null, 18);
      // deadeye pair and its lanyard
      for (let d = 0; d < 2; d++) {
        const de = new T.CylinderGeometry(0.105, 0.105, 0.055, 10);
        place(de, side * x, y + 0.10 + d * 0.28, z, Math.PI * 0.5, 0, 0);
        deadeyes.push(de);
        for (let h = 0; h < 3; h++) {
          const hole = new T.CylinderGeometry(0.020, 0.020, 0.07, 5);
          const a = h / 3 * Math.PI * 2 + 0.5;
          place(hole, side * x + Math.cos(a) * 0.05, y + 0.10 + d * 0.28 + Math.sin(a) * 0.05, z, Math.PI * 0.5, 0, 0);
          deadeyes.push(hole);
        }
      }
      for (let h = 0; h < 3; h++) {
        const a = h / 3 * Math.PI * 2 + 0.5;
        addRope(new T.Vector3(side * x + Math.cos(a) * 0.05, y + 0.145, z + 0.02),
          new T.Vector3(side * x + Math.cos(a) * 0.05, y + 0.345, z - 0.02), 0.0, 0.014, null, 3, 4);
      }
      const chain = bx(0.05, 0.42, 0.09, 0.5);
      place(chain, side * (x + 0.06), y - 0.12, z, 0, 0, side * 0.10);
      deadeyes.push(chain);
    }
  }

  /* the yard's rest position, so the standing rigging lands where the spar is */
  const BRACE0 = -0.30;
  const yardM = new T.Matrix4().compose(
    yardGrp.position.clone(),
    new T.Quaternion().setFromEuler(new T.Euler(0, BRACE0, 0, 'YXZ')),
    new T.Vector3(1, 1, 1));
  const yardToHull = (v) => v.clone().applyMatrix4(yardM);

  /* ratlines: the horizontal steps that turn a shroud pair into a ladder.
   * This is most of what makes a rig read as a WEB rather than as six lines. */
  for (const side of [1, -1]) {
    const pairs = shroudAnchor.filter((s) => s.side === side).sort((a, b) => a.i - b.i);
    for (let p = 0; p < pairs.length - 1; p++) {
      const a0 = pairs[p].anchor, a1 = pairs[p + 1].anchor;
      for (let r2 = 1; r2 <= 7; r2++) {
        const f = r2 / 8.6;                    // ratlines stop well short of the truck
        const pa = new T.Vector3().lerpVectors(a0, MASTHEAD, f);
        const pb = new T.Vector3().lerpVectors(a1, MASTHEAD, f);
        addRope(pa, pb, 0.045 + f * 0.05, 0.012, null, 4, 4);
      }
    }
  }

  // halyard from the masthead down to a belaying cleat at the mast heel,
  // with a second fall hanging slack beside it
  addRope(MASTHEAD, yardToHull(new T.Vector3(0.30, 0.12, 0)), 0.05, 0.020, null, 6);
  addRope(new T.Vector3(0.12, MAST_TOP - 0.08, MAST_Z + 0.16), new T.Vector3(0.34, DECK_Y + 0.85, MAST_Z + 0.42), 0.30, 0.019, null, 16);
  addRope(new T.Vector3(-0.14, MAST_TOP - 0.30, MAST_Z + 0.06), new T.Vector3(-0.40, DECK_Y + 0.70, MAST_Z + 0.30), 0.46, 0.017, null, 16);
  for (const side of [1, -1]) {
    const armW = yardToHull(new T.Vector3(side * YARD_HALF, -0.24, 0));
    // braces from the yard arms aft to the quarters
    addRope(armW, new T.Vector3(side * (sheerHalfW(11.0) - 0.2), sheerAt(11.0) + 0.15, 11.0), 1.35, 0.019, null, 26);
    // lifts holding the yard arms up
    addRope(MASTHEAD, armW, 0.34, 0.017, null, 14);
    // sheets from the clews aft
    const clewLocal = new T.Vector3();
    sailPoint(side > 0 ? 0.996 : 0.004, 0.996, 0, clewLocal);
    const clew = yardToHull(clewLocal);
    addRope(clew, new T.Vector3(side * (sheerHalfW(8.4) - 0.25), sheerAt(8.4) + 0.10, 8.4), 0.85, 0.021, null, 22);
    // tacks forward from the clews
    addRope(clew, new T.Vector3(side * (sheerHalfW(-7.2) - 0.2), sheerAt(-7.2) + 0.1, -7.2), 1.05, 0.018, null, 22);
    // lazy tacks: the slack ends nobody has coiled down yet
    addRope(clew, new T.Vector3(side * (sheerHalfW(4.6) - 0.3), sheerAt(4.6) - 0.05, 4.6), 1.25, 0.015, null, 20);
    // a quarter lift off the yard arm down to the rail, well slack
    addRope(armW, new T.Vector3(side * (sheerHalfW(-2.0) - 0.3), sheerAt(-2.0) + 0.10, -2.0), 1.10, 0.014, null, 20);
  }
  // bowline bridles: three legs off the weather luff gathered into one line to the stem
  {
    const knot = new T.Vector3(-1.45, 5.4, -11.4);
    for (let i = 0; i < 3; i++) {
      const p = new T.Vector3();
      sailPoint(0.012, 0.20 + i * 0.28, 0, p);
      addRope(yardToHull(p), knot, 0.36, 0.014, null, 12);
    }
    addRope(knot, stemCurve.getPoint(0.60).clone().add(new T.Vector3(-0.10, 0, 0)), 0.28, 0.018, null, 12);
  }

  const rigGeo = merge(rigGeoms);
  {
    const cnt = rigGeo.getAttribute('position').count;
    const prog = new Float32Array(cnt), ph = new Float32Array(cnt);
    const ctr = new Float32Array(cnt * 3), rr = new Float32Array(cnt);
    let o = 0;
    for (let i = 0; i < rigProg.length; i++) {
      prog.set(rigProg[i], o); ph.set(rigPhase[i], o);
      ctr.set(rigCentre[i], o * 3); rr.set(rigRad[i], o);
      o += rigProg[i].length;
    }
    rigGeo.setAttribute('aProg', new T.BufferAttribute(prog, 1));
    rigGeo.setAttribute('aPhase', new T.BufferAttribute(ph, 1));
    rigGeo.setAttribute('aCentre', new T.BufferAttribute(ctr, 3));
    rigGeo.setAttribute('aRad', new T.BufferAttribute(rr, 1));
  }
  const rigUniforms = { uSwing: { value: new T.Vector3() }, uTime: { value: 0 }, uPx: { value: 0.0016 } };
  const matRig = stdMat(ropeSet, {
    vertexColors: true, side: T.DoubleSide, roughness: 1.0, metalness: 0.0,
    normalScale: new T.Vector2(0.42, 0.42), envMapIntensity: 0.25,
  });
  matRig.customProgramCacheKey = () => 'shipRigSway2';
  matRig.onBeforeCompile = (sh) => {
    sh.uniforms.uSwing = rigUniforms.uSwing;
    sh.uniforms.uTime = rigUniforms.uTime;
    sh.uniforms.uPx = rigUniforms.uPx;
    sh.vertexShader = 'attribute float aProg;\nattribute float aPhase;\nattribute vec3 aCentre;\nattribute float aRad;\n'
      + 'uniform vec3 uSwing;\nuniform float uTime;\nuniform float uPx;\n' + sh.vertexShader
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        /* MINIMUM SCREEN WIDTH.
         * A 19 mm shroud at 70 m subtends a third of a pixel. Rasterised, that
         * is a line that exists on some pixels and not on others — which is
         * what "the rig breaks into a dotted bead pattern" actually is, and no
         * amount of shading fixes it. Swell the section so it never falls under
         * about 1.2 px. The line then THINS to a hairline and stays continuous,
         * which is what a real stay does against the sky. */
        {
          float rgD = -( modelViewMatrix * vec4( aCentre, 1.0 ) ).z;
          float wantR = max( rgD, 1.0 ) * uPx;
          float k = max( 1.0, wantR / max( aRad, 1e-4 ) );
          transformed = aCentre + ( transformed - aCentre ) * min( k, 6.0 );
        }
        float bow = sin(3.14159 * aProg);
        transformed += uSwing * bow * (0.72 + 0.42 * sin(uTime * 1.7 + aPhase));`);
  };
  // Rope catches a rim, but at 1.45/0.90 the whole rig came out brighter than
  // the sail AND the hull and read as steel guy wire on a radio tower. Tarred
  // hemp sits at 0.15-0.25; the kicker only has to keep it off the sky.
  /* ...and then 0.35 of sky on a 0.036-albedo rope arrived at five percent
   * strength, so the standing rig went to the other extreme and measured 0.02
   * against a 0.59 sky: black wire. The albedo is fixed at the texture now, so
   * this can carry the value the way it should — the ropes want DOME, not a
   * Fresnel spike, because a spike on a sub-pixel cylinder is what beads it. */
  addShipLight(matRig, { rim: 0.40, sky: 0.85, rimPow: 2.2, nearSky: 0.95 });
  const rigMesh = new T.Mesh(rigGeo, matRig);
  rigMesh.castShadow = false; rigMesh.frustumCulled = false;
  hullG.add(rigMesh);

  const deadMesh = new T.Mesh(merge(deadeyes, { r: 0.7, g: 0.66, b: 0.60 }), matTimber);
  deadMesh.castShadow = true;
  hullG.add(deadMesh);

  /* ================================================================ */
  /* 8. SHIELDS ON THE RAIL                                            */
  /* ================================================================ */
  /* 29 shields a side drawn from a 9-cell atlas means every design appears
   * about six times per rail, and the repeat reads as a regular scalloped
   * motif running the whole length of the topsides. 16 cells at 256 px each is
   * still 1.7x what a 0.94 m disc subtends at 10 m, and with the per-instance
   * value and hue jitter below no two of the 58 match. */
  const SHIELD_CELLS = 16, SHIELD_GRID = 4;
  const SHIELD_ATLAS = (() => {
    const S = 1024, CELL = S / SHIELD_GRID;
    const c = TEX.makeCanvas(S, S);
    const g = c.getContext('2d');
    const wood = oakDeck.map.image;
    const rr = rng(4477);
    /* Iron-age pigments on sea-weathered board, not enamel. The bone and brass
     * that used to be in here (#c9bda2, #b09a6a, #8a6b34) landed the rack at a
     * higher value than anything else on a tarred ship, so eighteen shields
     * read as a row of fairground targets — the loudest object in the frame and
     * the first thing that says "game asset". Everything is pulled down to the
     * ochre/oxblood/soot range a real shield could be painted in, and the field
     * alpha and the wood multiply below let the boards through. */
    const PAL_S = [
      ['#4a1712', '#14120f'], ['#14120f', '#6b5227'], ['#263a35', '#8f8471'],
      ['#54150f', '#8f8471'], ['#2e2e36', '#6b2416'], ['#5e451a', '#14120f'],
      ['#3a342b', '#54150f'], ['#1b2830', '#84754f'], ['#461c12', '#333c2e'],
      ['#2b1f16', '#7a5c28'], ['#3d2a30', '#8a7d63'], ['#173028', '#5e2418'],
      ['#5a3a14', '#241d16'], ['#332a20', '#7d6b3f'], ['#22201c', '#4a1712'],
      ['#402a1a', '#6b7360'],
    ];
    for (let cell = 0; cell < SHIELD_CELLS; cell++) {
      const ox = (cell % SHIELD_GRID) * CELL, oy = Math.floor(cell / SHIELD_GRID) * CELL;
      g.save();
      g.beginPath(); g.rect(ox, oy, CELL, CELL); g.clip();
      g.drawImage(wood, 0, 0, 512, 512, ox, oy, CELL, CELL);
      const cx = ox + CELL / 2, cy = oy + CELL / 2, rad = CELL * 0.46;
      const [A, B] = PAL_S[cell];
      g.save();
      g.beginPath(); g.arc(cx, cy, rad, 0, Math.PI * 2); g.clip();
      g.globalAlpha = 0.68;
      // the field
      g.fillStyle = A; g.fillRect(ox, oy, CELL, CELL);
      const kind = cell % 5;
      g.fillStyle = B;
      if (kind === 0) {          // quartered
        g.fillRect(cx, oy, CELL, CELL / 2); g.fillRect(ox, cy, CELL / 2, CELL);
      } else if (kind === 1) {   // radiating spokes
        for (let i = 0; i < 8; i += 2) {
          g.beginPath(); g.moveTo(cx, cy);
          g.arc(cx, cy, rad, i / 8 * Math.PI * 2, (i + 1) / 8 * Math.PI * 2); g.closePath(); g.fill();
        }
      } else if (kind === 2) {   // concentric rings
        g.strokeStyle = B;
        for (let i = 1; i <= 4; i++) { g.lineWidth = CELL * 0.045; g.beginPath(); g.arc(cx, cy, rad * i / 4.6, 0, Math.PI * 2); g.stroke(); }
      } else if (kind === 3) {   // spiral
        g.strokeStyle = B; g.lineWidth = CELL * 0.055;
        g.beginPath();
        for (let i = 0; i <= 140; i++) {
          const f = i / 140, a = f * Math.PI * 5.5, r2 = rad * f;
          const px = cx + Math.cos(a) * r2, py = cy + Math.sin(a) * r2;
          if (i === 0) g.moveTo(px, py); else g.lineTo(px, py);
        }
        g.stroke();
      } else {                   // per bend + chevron
        g.beginPath(); g.moveTo(ox, oy + CELL); g.lineTo(ox + CELL, oy); g.lineTo(ox + CELL, oy + CELL); g.closePath(); g.fill();
        g.strokeStyle = A; g.lineWidth = CELL * 0.05;
        g.beginPath(); g.moveTo(ox, cy + CELL * 0.16); g.lineTo(cx, cy - CELL * 0.16); g.lineTo(ox + CELL, cy + CELL * 0.16); g.stroke();
      }
      // plank seams across the face
      g.globalAlpha = 0.55; g.strokeStyle = '#191410'; g.lineWidth = CELL * 0.012;
      for (let i = 1; i < 6; i++) {
        const x = ox + CELL * i / 6;
        g.beginPath(); g.moveTo(x, oy); g.lineTo(x, oy + CELL); g.stroke();
      }
      // splits, hacks and bleach
      g.globalAlpha = 1;
      for (let i = 0; i < 34; i++) {
        const a = rr() * Math.PI * 2, r0 = rr() * rad;
        g.globalAlpha = 0.12 + rr() * 0.35;
        g.strokeStyle = rr() < 0.5 ? '#0d0b09' : '#a3937a';
        g.lineWidth = 1 + rr() * 4;
        g.beginPath();
        g.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
        g.lineTo(cx + Math.cos(a + rr() * 0.5 - 0.25) * (r0 + 10 + rr() * 60), cy + Math.sin(a + rr() * 0.5 - 0.25) * (r0 + 10 + rr() * 60));
        g.stroke();
      }
      // the boards showing through the paint, and years of salt on top of that
      g.globalAlpha = 0.52;
      g.globalCompositeOperation = 'multiply';
      g.drawImage(wood, 0, 0, 512, 512, ox, oy, CELL, CELL);
      g.globalCompositeOperation = 'source-over';
      // a wash of grey-green sea grime, heaviest at the foot of the disc
      const gw = g.createLinearGradient(0, oy, 0, oy + CELL);
      gw.addColorStop(0, 'rgba(58,60,52,0.10)');
      gw.addColorStop(1, 'rgba(38,42,38,0.42)');
      g.globalAlpha = 1; g.fillStyle = gw;
      g.fillRect(ox, oy, CELL, CELL);
      g.restore();
      // rawhide rim binding
      g.globalAlpha = 1;
      g.strokeStyle = '#4a3826'; g.lineWidth = CELL * 0.055;
      g.beginPath(); g.arc(cx, cy, rad * 0.985, 0, Math.PI * 2); g.stroke();
      g.strokeStyle = '#2a2018'; g.lineWidth = CELL * 0.014;
      for (let i = 0; i < 40; i++) {
        const a = i / 40 * Math.PI * 2;
        g.beginPath();
        g.moveTo(cx + Math.cos(a) * rad * 0.94, cy + Math.sin(a) * rad * 0.94);
        g.lineTo(cx + Math.cos(a + 0.06) * rad * 1.02, cy + Math.sin(a + 0.06) * rad * 1.02);
        g.stroke();
      }
      g.restore();
    }
    const t = new T.CanvasTexture(c);
    t.colorSpace = T.SRGBColorSpace;
    t.anisotropy = 8;
    t.needsUpdate = true;
    return t;
  })();

  const shieldParts = [];
  const bossParts = [];
  const SHIELD_R = 0.47;
  {
    const shieldZ = [];
    // 0.82 m pitch on 0.94 m shields means they barely touch. A real shield
    // rack overlaps 30-40 percent and laps consistently fore-over-aft, which is
    // what gives the rail its scalloped edge in every reference plate.
    for (let z = -9.6; z <= 8.2; z += 0.62) shieldZ.push(z);
    for (const side of [1, -1]) {
      for (let i = 0; i < shieldZ.length; i++) {
        // alternate the standoff so the lap is consistent rather than random
        const z = shieldZ[i] + (R() - 0.5) * 0.04;
        // -0.30 straddled the rail cap and they read as buttons; -0.52 dropped
        // them so far down the topsides that the rack covered every strake
        // there was. -0.36 hangs them ON the sheer strake, lapping the rail the
        // way the reference plates show, and leaves the planking below visible.
        const y = sheerAt(z) - 0.36 + (R() - 0.5) * 0.07;
        const x = side * (halfWidth(z, y) + 0.13 + (i % 2) * 0.04);
        const cell = R.i(0, SHIELD_CELLS - 1);
        const cu = (cell % SHIELD_GRID) / SHIELD_GRID, cv = Math.floor(cell / SHIELD_GRID) / SHIELD_GRID;
        const spin = R() * Math.PI * 2;
        const tilt = (R() - 0.5) * 0.22;
        const lean = (R() - 0.5) * 0.14;
        /* Per-shield value and hue jitter through the vertex colour. Sixteen
         * designs still repeat three or four times down a 29-shield rail; what
         * stops the eye reading a MOTIF is that no two of the repeats are the
         * same value. Paint on sea-weathered board fades at its own rate. */
        const sv = 0.42 + R() * 0.46;
        const sh1 = 1 + (R() - 0.5) * 0.16, sh2 = 1 + (R() - 0.5) * 0.12;
        const jr = sv * sh1, jg = sv, jb = sv * sh2;

        // convex planked disc
        const m = new Mesher();
        const RINGS = 4, SEG = HI ? 22 : 14;
        // 0.055 m of dome over a 0.47 m disc is flat: the rim never went into
        // shadow so the shields read as painted decals. 0.11 gives the disc a
        // terminator of its own and the boards a lit crown.
        const DOME = 0.11;
        const HC = 0.5 / SHIELD_GRID;                 // half a cell in uv
        const centre = m.v(0, 0, DOME, 0, 0, 1, cu + HC, cv + HC, jr, jg, jb);
        const ringIdx = [];
        for (let r2 = 1; r2 <= RINGS; r2++) {
          const rr2 = SHIELD_R * r2 / RINGS;
          const row = [];
          for (let j = 0; j < SEG; j++) {
            const a = (j / SEG) * Math.PI * 2;
            const dz = DOME * (1 - Math.pow(r2 / RINGS, 2));
            const slope = 2 * DOME * (r2 / RINGS) / SHIELD_R;
            const cx2 = Math.cos(a) * rr2, cy2 = Math.sin(a) * rr2;
            // UV span pulled in inside the cell: at anisotropy 8 a full-width
            // span reaches the neighbouring cell at lower mips and cuts a hard
            // seam through a shield.
            row.push(m.v(cx2, cy2, dz, Math.cos(a) * slope, Math.sin(a) * slope, 1,
              cu + HC + cx2 / (SHIELD_R * 2) / SHIELD_GRID * 0.80,
              cv + HC - cy2 / (SHIELD_R * 2) / SHIELD_GRID * 0.80, jr, jg, jb));
          }
          ringIdx.push(row);
        }
        for (let j = 0; j < SEG; j++) m.tri(centre, ringIdx[0][j], ringIdx[0][(j + 1) % SEG]);
        for (let r2 = 0; r2 < RINGS - 1; r2++) for (let j = 0; j < SEG; j++) {
          const j2 = (j + 1) % SEG;
          m.quad(ringIdx[r2][j], ringIdx[r2][j2], ringIdx[r2 + 1][j2], ringIdx[r2 + 1][j], true);
        }
        // back face (plain boards)
        // the unpainted back of a shield is bare limewood that has been at sea:
        // it is not brighter than the painted face it is bolted to
        const bc = m.v(0, 0, -0.030, 0, 0, -1, cu + 0.02, cv + 0.02, jr * 0.34, jg * 0.31, jb * 0.27);
        const back = [];
        for (let j = 0; j < SEG; j++) {
          const a = (j / SEG) * Math.PI * 2;
          back.push(m.v(Math.cos(a) * SHIELD_R, Math.sin(a) * SHIELD_R, -0.020, 0, 0, -1, cu + 0.02, cv + 0.02, jr * 0.34, jg * 0.31, jb * 0.27));
        }
        for (let j = 0; j < SEG; j++) m.tri(bc, back[(j + 1) % SEG], back[j]);
        for (let j = 0; j < SEG; j++) {
          const j2 = (j + 1) % SEG;
          m.quad(ringIdx[RINGS - 1][j], ringIdx[RINGS - 1][j2], back[j2], back[j], true);
        }
        const g = m.geo();
        place(g, x, y, z, tilt, side * (Math.PI * 0.5) + lean, spin);
        shieldParts.push(g);

        // iron boss + its rivets — no two hammered the same
        const bg = new T.SphereGeometry(0.105 + R() * 0.026, 10, 7, 0, Math.PI * 2, 0, Math.PI * (0.48 + R() * 0.14));
        const bgm = new T.Matrix4().compose(
          new T.Vector3(x + side * 0.075, y, z),
          new T.Quaternion().setFromEuler(new T.Euler(tilt, side * Math.PI * 0.5 + lean, spin, 'YXZ')),
          new T.Vector3(1, 1, 1));
        const rot = new T.Matrix4().makeRotationX(Math.PI * 0.5);
        bg.applyMatrix4(rot); bg.applyMatrix4(bgm);
        bossParts.push(bg);
        const fl = new T.CylinderGeometry(0.165, 0.165, 0.018, 12);
        fl.applyMatrix4(rot);
        fl.applyMatrix4(new T.Matrix4().compose(
          new T.Vector3(x + side * 0.048, y, z),
          new T.Quaternion().setFromEuler(new T.Euler(tilt, side * Math.PI * 0.5 + lean, spin, 'YXZ')),
          new T.Vector3(1, 1, 1)));
        bossParts.push(fl);
      }
    }
  }
  {
    // The deck's normal map is sampled through the ATLAS uvs, so its plank
    // ridges came out magnified 3x and aliased into vertical pinstriping right
    // across every inboard shield. Keep it only as a faint surface break.
    const sm = new T.Mesh(merge(shieldParts), addShipLight(new T.MeshStandardMaterial({
      map: SHIELD_ATLAS, normalMap: oakDeck.normalMap, roughness: 0.92, metalness: 0,
      vertexColors: true, side: T.DoubleSide, normalScale: new T.Vector2(0.15, 0.15),
      envMapIntensity: 0.20,
      // the rack is the one place on the hull with a mid-value albedo, so it
      // gets the least help — it should sit just above the planking, not shout
    }), { rim: 0.80, sky: 0.62, rimPow: 2.6 }));
    sm.castShadow = true; sm.receiveShadow = true;
    hullG.add(sm);
    // boss iron sits at 0.35 on the ladder — above the shield boards, well
    // below the waterline foam, and nowhere near the brightest thing in frame
    const bm = new T.Mesh(merge(bossParts, { r: 0.46, g: 0.45, b: 0.43 }), matIron);
    bm.castShadow = true;
    hullG.add(bm);
  }

  /* ================================================================ */
  /* 9. OARS                                                           */
  /* ================================================================ */
  /* Twelve a side at 1.36 m on a 31 m hull looked sparse. Norse ships of this
   * length pulled 15-16 a side at 0.95-1.0 m and the bank filled the topsides. */
  const OAR_Z = [];
  for (let z = -7.0; z <= 6.9; z += 0.98) OAR_Z.push(z);
  const oarPorts = [];
  const oars = [];
  const ROAR = rng(0x0a12);
  for (const side of [1, -1]) {
    for (let i = 0; i < OAR_Z.length; i++) {
      const z = OAR_Z[i];
      /* The port has to clear the SHIELD RACK, not just the planking. The rack
       * hangs its discs centred 0.36 m under the sheer with a 0.47 m radius, so
       * it occupies everything down to 0.83 m below the rail — and the ports
       * were at 0.44 m, which put every loom straight through the middle of a
       * shield. Gokstad has this right: shields on the outer face of the sheer
       * strake, oar ports three strakes below them. 1.10 m down puts the top of
       * the port ring 0.10 m clear of the bottom of the discs, and leaves the
       * port itself half a metre above the design waterline. */
      const y = sheerAt(z) - 1.10;
      // 2 cm proud of the planking meant the 1.3 m inboard loom swung straight
      // through the topsides on every stroke. Standing the pivot 16 cm outboard
      // and cutting the loom back to 0.85 m keeps the whole oar clear of timber.
      const x = side * (halfWidth(z, y) + 0.16);
      oarPorts.push({ x, y, z, side });
      const shipped = (i === 0 || i === OAR_Z.length - 1 || (side > 0 && i === 5) || (side < 0 && i === 10));
      const o = { x, y, z, side, i, shipped, stowDir: 1, stowIn: 0.55, jit: (ROAR() - 0.5) * 0.08 };
      if (shipped) {
        // Solve the stow so the whole 5.9 m of oar stays inboard. Point the blade
        // at midships, then walk the run and pull it in until the narrowest
        // station it crosses still has room for it.
        o.stowDir = z > 0 ? 1 : -1;
        const zA = o.stowDir > 0 ? z - 4.80 : z - 1.45;
        const zB = o.stowDir > 0 ? z + 1.45 : z + 4.80;
        const yStow = y + 0.58;
        let minW = Infinity;
        for (let s = 0; s <= 14; s++) minW = Math.min(minW, halfWidth(lerp(zA, zB, s / 14), yStow));
        o.stowIn = clamp(Math.abs(x) - (minW - 0.34), 0.55, 2.6);
      }
      oars.push(o);
    }
  }
  {
    // oar port rings
    const parts = [];
    for (const p of oarPorts) {
      const g = new T.TorusGeometry(0.135, 0.036, 5, 10);
      place(g, p.x, p.y, p.z, 0, p.side * Math.PI * 0.5, 0);
      parts.push(g);
      const d = new T.CircleGeometry(0.115, 10);
      place(d, p.x - p.side * 0.02, p.y, p.z, 0, p.side * Math.PI * 0.5, 0);
      parts.push(d);
    }
    const m = new T.Mesh(merge(parts, { r: 0.35, g: 0.33, b: 0.30 }), matTimber);
    hullG.add(m);
  }

  const oarGeo = (() => {
    const parts = [];
    // pivot sits at the oar port: grip inboard at -X, blade outboard at +X
    const pts = [];
    for (let i = 0; i <= 10; i++) {
      const f = i / 10;
      pts.push(new T.Vector3(lerp(-0.85, 3.30, f), 0, 0));
    }
    parts.push(tubeGeo(pts, (f) => lerp(0.055, 0.035, f) * (f > 0.86 ? 1 - (f - 0.86) * 3.0 : 1), 8, 0.6));
    // grip
    const grip = new T.CylinderGeometry(0.048, 0.048, 0.30, 7);
    place(grip, -0.76, 0, 0, 0, 0, Math.PI * 0.5);
    parts.push(grip);
    /* The blade. A pale lens/feather shape is a Mediterranean sweep, not a Norse
     * oar: these are long narrow near-rectangles with a straight-sided taper and
     * a raised mid-rib down the middle. 1.35 m long, 75 -> 155 -> 115 mm. */
    const bm = new Mesher();
    const rows = [];
    const BL0 = 3.20, BL1 = 4.55;
    for (let i = 0; i <= 10; i++) {
      const f = i / 10;
      const bx = lerp(BL0, BL1, f);
      const w = f < 0.30 ? lerp(0.075, 0.155, f / 0.30) : lerp(0.155, 0.115, (f - 0.30) / 0.70);
      const th = lerp(0.028, 0.011, f);
      const rib = th * (1.9 - f * 0.7);           // the mid-rib stands proud of the flat
      rows.push([
        bm.v(bx, 0, w, 0, 0, 1, f * 0.5, 0, 1, 1, 1),
        bm.v(bx, -rib, w * 0.30, 0, -1, 0.22, f * 0.5, 0.25, 1, 1, 1),
        bm.v(bx, 0, -w, 0, 0, -1, f * 0.5, 0.5, 1, 1, 1),
        bm.v(bx, rib, w * 0.30, 0, 1, 0.22, f * 0.5, 0.75, 1, 1, 1),
      ]);
    }
    for (let i = 0; i < 10; i++) for (let j = 0; j < 4; j++) {
      const j2 = (j + 1) % 4;
      bm.quad(rows[i][j], rows[i][j2], rows[i + 1][j2], rows[i + 1][j], false);
    }
    const bg = bm.geo(); bg.computeVertexNormals();
    parts.push(bg);
    // the looms read brighter than the hull they hang off; take the timber down
    return merge(parts, { r: 0.40, g: 0.37, b: 0.32 });
  })();

  /* An oar is a 6 m cylinder seen almost edge-on, so the grazing terms that
   * merely shape the hull hit it at full strength along its entire length. On
   * the hull's settings the bank reads as a row of glowing white spikes. Same
   * timber, same textures, much calmer light. */
  const matOar = addShipLight(stdMat(oakHull, {
    vertexColors: true, side: T.DoubleSide, normalScale: new T.Vector2(0.9, 0.9),
    envMapIntensity: 0.12,
  }), { rim: 0.30, sky: 0.42, wet: 0.10, rimPow: 3.6 });

  const oarIM = new T.InstancedMesh(oarGeo, matOar, oars.length);
  oarIM.castShadow = true;
  oarIM.frustumCulled = false;
  hullG.add(oarIM);

  const _om = new T.Matrix4(), _oq = new T.Quaternion(), _oe = new T.Euler(0, 0, 0, 'YXZ'), _op = new T.Vector3(), _os = new T.Vector3(1, 1, 1);
  const STROKE = 3.35;   // seconds per stroke
  const OAR_ARM = 3.9;   // where the blade's centre of pressure sits, outboard of the pivot
  /* The water's height IN SHIP SPACE. Everything else about the oars is solved
   * against this, because a lift angle referenced to a static sheer offset
   * cannot know that the hull is pitched 4 degrees bow down — which is how the
   * whole bank ended up rowing air. Small-angle inverse of the hull transform:
   * worldY = posY + x*roll + y - z*pitch, so y_water = dy - x*roll + z*pitch. */
  const OARW = { dy: 0, pitch: 0, roll: 0 };
  const seaYShip = (x, z) => OARW.dy - x * OARW.roll + z * OARW.pitch;

  function updateOars(t) {
    for (let n = 0; n < oars.length; n++) {
      const o = oars[n];
      if (o.shipped) {
        // Stowed: laid fore-and-aft on the rail, inboard of the sheer. The blade
        // always points toward MIDSHIPS — pointing it outward at the ends runs
        // 4.6 m of oar past a hull that is tapering away, and the aftmost one
        // ends up hanging in mid-air off the quarter.
        _op.set(o.x - o.side * o.stowIn, o.y + 0.58, o.z);
        _oe.set(0, o.stowDir * Math.PI * 0.5 + o.side * 0.05, 0.045);
        _oq.setFromEuler(_oe);
        _om.compose(_op, _oq, _os);
        oarIM.setMatrixAt(n, _om);
        continue;
      }
      /* A tight travelling wave down the bank is what reads as a crew pulling
       * together. o.i*0.055 over twelve oars spread 0.66 of a cycle and the
       * bank looked like a rigid comb; 0.028 keeps it inside a third of a beat,
       * and a per-oar jitter stops any two being identical. */
      const cyc = ((t / STROKE) + o.i * 0.028 + o.jit + (o.side > 0 ? 0.0 : 0.010)) % 1;

      /* How far the blade has to drop to bury itself in THIS frame's water.
       * +0.22 only put the centre of pressure 0.22 m under, and the blade is
       * 1.35 m long — so barely its inboard third was ever wet and the bank
       * looked like it was skimming rather than pulling. A buried oar has the
       * whole blade under and the throat at the surface. */
      const wy = seaYShip(o.x + o.side * OAR_ARM, o.z);
      /* Clamped to 24 degrees of dip, not 67. A rower's arc is bounded by the
       * thole and by his own reach; asking for 0.92 let the solve stand an oar
       * nearly vertical whenever the sea dropped away under the blade, and a
       * bank with three oars hanging straight down like poles is worse than a
       * bank that misses the water. Missing the water in a trough is what
       * actually happens. */
      const need = clamp((o.y - wy + 0.45) / OAR_ARM, -0.05, 0.41);
      const driveLift = -Math.asin(need);
      /* Recovery height. This was clamp(0.16, 0, ...) — a CONSTANT first
       * argument, so the whole expression only ever returned 0.16 or 0, and it
       * knew nothing about where the water actually was. Solve it the same way
       * the catch is solved instead: put the blade a fixed clearance above this
       * frame's sea, which is what a crew rowing a seaway does. */
      const outLift = Math.asin(clamp((wy + 0.52 - o.y) / OAR_ARM, -0.45, 0.45));

      /* Phase split. At 46 percent drive with a 0.42-cycle spread down the
       * bank, the whole bank could — and repeatedly did — sit entirely inside
       * the 0.54 of the beat that is out of the water, so every frame caught
       * thirty oars waving in the air and not one pulling. Under sail-and-oar a
       * longship crew is at cruising rate, not racing rate: the blade is IN the
       * water more of the beat than out of it, which is also the only state
       * that reads as a crew doing work. 0.60 guarantees an overlap at any
       * phase, so some part of the bank is always buried. */
      let sweep, lift, feather;
      if (cyc < 0.60) {                       // the drive — blade buried, pulling aft
        const f = cyc / 0.60;
        sweep = lerp(0.50, -0.42, smoothstep(0, 1, f));
        lift = driveLift + Math.sin(f * Math.PI) * -0.05;
        feather = 0;
      } else if (cyc < 0.68) {                // release: lift out and turn the blade flat
        const f = (cyc - 0.60) / 0.08;
        sweep = lerp(-0.42, -0.48, f);
        lift = lerp(driveLift, outLift, smoothstep(0, 1, f));
        feather = smoothstep(0, 1, f) * 1.34;
      } else if (cyc < 0.93) {                // recovery: feathered, swinging forward
        const f = (cyc - 0.68) / 0.25;
        sweep = lerp(-0.48, 0.54, smoothstep(0, 1, f));
        lift = outLift + Math.sin(f * Math.PI) * 0.07;
        feather = 1.34;
      } else {                                // the catch: square up and drop in
        const f = (cyc - 0.93) / 0.07;
        sweep = lerp(0.54, 0.50, f);
        lift = lerp(outLift, driveLift, smoothstep(0, 1, f));
        feather = lerp(1.34, 0, smoothstep(0, 1, f));
      }
      _op.set(o.x, o.y, o.z);
      // Y sweeps the oar fore-and-aft, Z dips the blade, X feathers it on its own axis
      _oe.set(feather * o.side, o.side > 0 ? sweep : Math.PI - sweep, lift);
      _oq.setFromEuler(_oe);
      _om.compose(_op, _oq, _os);
      oarIM.setMatrixAt(n, _om);
    }
    oarIM.instanceMatrix.needsUpdate = true;
  }
  updateOars(0);

  /* ================================================================ */
  /* 10. CARGO AND DECK DRESSING                                       */
  /* ================================================================ */
  const cargoWood = [], cargoIron = [], cargoRope = [], cargoCloth = [];

  /** a staved, hooped barrel.
   * These came out as polished brewery kegs: a specular sweep down every stave
   * and a bright rim on every hoop. The geometry was never the problem — the
   * staves wrote a flat 1,1,1 vertex colour and then got tinted at 0.82, so
   * every one of them was the same value and the sky bounce did the rest.
   * Dark oak, a per-stave value break, and a water stain up from the foot. */
  function barrel(x, y, z, h, r0, ry = 0) {
    const staves = 13;
    const m = new Mesher();
    const rb = rng(Math.round((x * 131 + z * 17 + h * 7) * 1000) & 0xffff);
    const prof = [[r0 * 0.86, 0], [r0 * 0.99, h * 0.28], [r0, h * 0.5], [r0 * 0.99, h * 0.72], [r0 * 0.86, h]];
    const staveV = [], staveR = [];
    for (let j = 0; j < staves; j++) {
      staveV.push(0.86 + rb() * 0.28);            // +/- 14 percent of value
      staveR.push((rb() - 0.5) * 0.025);          // up to a 25 mm flat-to-flat step
    }
    /* The old barrel was one smooth lathe with a cos() bulge of 12 mm on a
     * 340 mm radius — invisible, so every stave shared one smooth terminator
     * and the whole thing read as a polished brewery keg. A coopered cask is
     * thirteen separate boards, each planed by hand to its own thickness and
     * each meeting its neighbour at a chamfer. Build it that way: a flat facet
     * per stave with a HARD normal break at every joint, so each one takes the
     * light on its own and the barrel gets thirteen terminators. */
    const CH = 0.13;                              // chamfer, as a fraction of a stave
    const faces = [];                             // [staveIdx][profileRow][0|1]
    for (let j = 0; j < staves; j++) {
      const a0 = ((j + CH) / staves) * Math.PI * 2;
      const a1 = ((j + 1 - CH) / staves) * Math.PI * 2;
      const am = ((j + 0.5) / staves) * Math.PI * 2;
      const nx = Math.cos(am), nz = Math.sin(am);   // ONE normal for the whole facet
      const rows = [];
      for (let i = 0; i < prof.length; i++) {
        const fh = prof[i][1] / h;
        const stain = 1 - 0.42 * Math.pow(1 - Math.min(fh / 0.36, 1), 1.4);
        const cc = staveV[j] * stain;
        const rr = prof[i][0] + staveR[j];
        rows.push([
          m.v(Math.cos(a0) * rr, prof[i][1], Math.sin(a0) * rr, nx, 0, nz,
            j / staves * 3, i / (prof.length - 1), 0.76 * cc, 0.72 * cc, 0.65 * cc),
          m.v(Math.cos(a1) * rr, prof[i][1], Math.sin(a1) * rr, nx, 0, nz,
            (j + 0.9) / staves * 3, i / (prof.length - 1), 0.76 * cc, 0.72 * cc, 0.65 * cc),
        ]);
      }
      faces.push(rows);
      for (let i = 0; i < prof.length - 1; i++) m.quad(rows[i][0], rows[i][1], rows[i + 1][1], rows[i + 1][0], false);
    }
    // the 6 mm chamfers between staves, carrying the joint's own normal
    for (let j = 0; j < staves; j++) {
      const jn = (j + 1) % staves;
      const ab = ((j + 1) / staves) * Math.PI * 2;
      const nx = Math.cos(ab), nz = Math.sin(ab);
      const rowsA = faces[j], rowsB = faces[jn];
      const cham = [];
      for (let i = 0; i < prof.length; i++) {
        const fh = prof[i][1] / h;
        const stain = 1 - 0.42 * Math.pow(1 - Math.min(fh / 0.36, 1), 1.4);
        const cc = Math.min(staveV[j], staveV[jn]) * stain * 0.62;   // the joint is in shade
        const rA = prof[i][0] + staveR[j], rB = prof[i][0] + staveR[jn];
        const aA = ((j + 1 - CH) / staves) * Math.PI * 2, aB = ((jn + CH) / staves) * Math.PI * 2;
        cham.push([
          m.v(Math.cos(aA) * rA, prof[i][1], Math.sin(aA) * rA, nx, 0, nz, 0.02, i / (prof.length - 1), 0.76 * cc, 0.72 * cc, 0.65 * cc),
          m.v(Math.cos(aB) * rB, prof[i][1], Math.sin(aB) * rB, nx, 0, nz, 0.06, i / (prof.length - 1), 0.76 * cc, 0.72 * cc, 0.65 * cc),
        ]);
      }
      for (let i = 0; i < prof.length - 1; i++) m.quad(cham[i][0], cham[i][1], cham[i + 1][1], cham[i + 1][0], false);
      void rowsA; void rowsB;
    }
    /* The heads. A disc facing straight up hands sUp = 1 to the sky bounce,
     * which is precisely the blown white blob sitting on top of every barrel
     * in the deck frames. Tilt the head 5 degrees off level and take its value
     * well under the staves — a barrel head is end grain and it is the dirtiest
     * surface on the cask, not the brightest. */
    for (const [ri, sgn] of [[0, -1], [prof.length - 1, 1]]) {
      const tl = 0.087 * sgn;                    // 5 degrees
      const ny = sgn * Math.cos(tl), nxx = Math.sin(tl) * 0.6, nzz = Math.sin(tl) * 0.8;
      const rimY = prof[ri][1];
      const c = m.v(0, rimY + sgn * 0.010, 0, nxx, ny, nzz, 0.5, 0.5, 0.30, 0.28, 0.24);
      const ring = [];
      for (let j = 0; j <= staves; j++) {
        const a = (j / staves) * Math.PI * 2;
        const rr = prof[ri][0] * 0.985;
        ring.push(m.v(Math.cos(a) * rr, rimY + Math.sin(a) * 0.6 * Math.sin(tl) * rr, Math.sin(a) * rr,
          nxx, ny, nzz, 0.5 + Math.cos(a) * 0.4, 0.5 + Math.sin(a) * 0.4, 0.34, 0.31, 0.26));
      }
      for (let j = 0; j < staves; j++) {
        if (sgn < 0) m.tri(c, ring[j + 1], ring[j]); else m.tri(c, ring[j], ring[j + 1]);
      }
    }
    const g = m.geo();
    place(g, x, y, z, 0, ry, 0);
    cargoWood.push(g);
    for (const hf of [0.10, 0.5, 0.90]) {
      const hoop = new T.TorusGeometry(r0 * (hf === 0.5 ? 1.01 : 0.90) + 0.012, 0.022, 5, 14);
      place(hoop, x, y + h * hf, z, Math.PI * 0.5, ry, 0);
      cargoIron.push(hoop);
    }
  }

  /** a planked chest with iron banding */
  function chest(x, y, z, w, h, d, ry) {
    const b = bx(w, h * 0.78, d, 1.4);
    place(b, x, y + h * 0.39, z, 0, ry, 0);
    cargoWood.push(b);
    const lid = bx(w * 1.03, h * 0.20, d * 1.03, 1.4);
    place(lid, x, y + h * 0.88, z, 0, ry, 0);
    cargoWood.push(lid);
    // iron banding wrapped over the lid, and the hasp on the front face
    const local = (lx, ly, lz) => new T.Vector3(
      x + lx * Math.cos(ry) + lz * Math.sin(ry), y + ly, z - lx * Math.sin(ry) + lz * Math.cos(ry));
    for (const f of [-0.28, 0.28]) {
      const band = bx(w * 1.04, h * 1.02, 0.038, 0.55);
      const p = local(0, h * 0.48, d * f);
      place(band, p.x, p.y, p.z, 0, ry, 0);
      cargoIron.push(band);
    }
    const lp = local(0, h * 0.74, d * 0.52);
    const lock = bx(0.11, 0.15, 0.05, 0.3);
    place(lock, lp.x, lp.y, lp.z, 0, ry, 0);
    cargoIron.push(lock);
  }

  /** a flaked-down coil of rope */
  function ropeCoil(x, y, z, r0, turns) {
    const pts = [];
    const N = 120;
    for (let i = 0; i <= N; i++) {
      const f = i / N, a = f * Math.PI * 2 * turns;
      const rr2 = r0 * (1 - f * 0.42);
      pts.push(new T.Vector3(x + Math.cos(a) * rr2, y + f * 0.16 + Math.sin(a * 3) * 0.008, z + Math.sin(a) * rr2));
    }
    cargoRope.push(tubeGeo(pts, () => 0.040, 5, 0.8));
  }

  // water barrels lashed abaft the mast
  barrel(-1.35, DECK_Y + 0.03, 2.45, 0.86, 0.34, 0.4);
  barrel(-1.30, DECK_Y + 0.03, 3.50, 0.86, 0.34, 1.1);
  barrel(1.42, DECK_Y + 0.03, 2.70, 0.80, 0.31, 2.2);
  barrel(1.34, DECK_Y + 0.86, 2.62, 0.70, 0.27, 0.7);
  // sea chests / cargo
  chest(1.55, DECK_Y + 0.02, -3.30, 0.98, 0.58, 0.62, 0.10);
  chest(-1.62, DECK_Y + 0.02, -4.40, 0.86, 0.52, 0.56, -0.14);
  chest(0.10, FORE_Y + 0.02, -11.6, 1.10, 0.62, 0.68, 0.05);
  // rope coils
  ropeCoil(-1.9, DECK_Y + 0.06, -1.55, 0.42, 4);
  ropeCoil(2.05, DECK_Y + 0.06, 5.10, 0.36, 4);
  ropeCoil(0.95, AFT_Y + 0.06, 10.30, 0.32, 3.5);

  // the rolled tent, lashed along the starboard side
  {
    const N = 26;
    const pts = [];
    for (let i = 0; i <= N; i++) {
      const f = i / N;
      pts.push(new T.Vector3(2.18 + Math.sin(f * 5) * 0.03, DECK_Y + 0.30, -5.0 + f * 3.9));
    }
    const g = tubeGeo(pts, (f) => 0.28 + Math.sin(f * 13.0) * 0.028 + Math.sin(f * 4.1) * 0.03, 12, 3);
    cargoCloth.push(g);
    for (let i = 0; i < 4; i++) {
      const z = -4.3 + i * 1.05;
      const l = new T.TorusGeometry(0.30, 0.028, 4, 12);
      place(l, 2.18, DECK_Y + 0.30, z, 0, Math.PI * 0.5, 0);
      cargoRope.push(l);
    }
  }
  // spare shields stacked against the mast fish
  for (let i = 0; i < 5; i++) {
    const g = new T.CylinderGeometry(SHIELD_R * 0.98, SHIELD_R * 0.98, 0.055, 16);
    place(g, -2.05 - i * 0.05, DECK_Y + 0.48 + i * 0.02, -2.4 + i * 0.06, Math.PI * 0.42, 0.2 + i * 0.1, 0.16);
    cargoWood.push(g);
  }
  // an anchor stowed forward: iron stock through a shaped stone
  {
    const sh = new T.CylinderGeometry(0.05, 0.055, 1.30, 7);
    place(sh, -1.55, FORE_Y + 0.14, -12.9, 0, 0, Math.PI * 0.46);
    cargoIron.push(sh);
    for (const s of [1, -1]) {
      const fl = new T.ConeGeometry(0.13, 0.52, 5);
      place(fl, -1.55 + s * 0.30, FORE_Y + 0.24, -12.42, 0, 0, s * 1.15);
      cargoIron.push(fl);
    }
    const ring = new T.TorusGeometry(0.12, 0.028, 5, 10);
    place(ring, -1.55, FORE_Y + 0.14, -13.55, 0, Math.PI * 0.5, 0);
    cargoIron.push(ring);
  }
  /* A bucket and a bailing scoop. latheGeo writes 1,1,1 and merge tinted it at
   * 0.82, so this came out pure white and smooth: a modern mop bucket sitting on
   * a Viking deck. It is the "would a human actually do this" failure in one
   * object. Stained oak, with a wet dark interior down the staves. */
  {
    const b = latheGeo([[0.16, 0], [0.19, 0.26], [0.20, 0.28], [0.185, 0.275], [0.155, 0.03]], 10);
    place(b, 1.05, DECK_Y + 0.02, 6.4);
    {
      const pos = b.getAttribute('position'), col = b.getAttribute('color');
      for (let i = 0; i < col.count; i++) {
        // the inboard staves never dry out
        const wet = smoothstep(0.30, 0.05, pos.getY(i) - (DECK_Y + 0.02));
        const k2 = 1 - wet * 0.45;
        // scaled against the cargoWood merge tint, which multiplies on top
        col.setXYZ(i, 1.30 * k2, 1.20 * k2, 1.05 * k2);
      }
      col.needsUpdate = true;
    }
    cargoWood.push(b);
    const hoop = new T.TorusGeometry(0.20, 0.014, 4, 10);
    place(hoop, 1.05, DECK_Y + 0.24, 6.4, Math.PI * 0.5, 0, 0);
    cargoIron.push(hoop);
    const bail = new T.TorusGeometry(0.17, 0.010, 4, 12, Math.PI);
    place(bail, 1.05, DECK_Y + 0.28, 6.4, 0, Math.PI * 0.5, 0);
    cargoIron.push(bail);
  }
  // spears racked against the aft platform face
  for (let i = 0; i < 6; i++) {
    const g = new T.CylinderGeometry(0.026, 0.030, 2.25, 5);
    place(g, -1.9 + i * 0.16, DECK_Y + 1.05, 8.2 + (i % 2) * 0.06, 0.28, 0.02 * i, 0.06 + i * 0.012);
    cargoWood.push(g);
    const h = new T.ConeGeometry(0.045, 0.30, 5);
    place(h, -1.9 + i * 0.16 + 0.09, DECK_Y + 2.18, 8.2 + (i % 2) * 0.06 - 0.32, 0.28, 0, 0.06 + i * 0.012);
    cargoIron.push(h);
  }

  /* Belayed coils hung off the rail: the running rigging has to GO somewhere
   * and a rig with no coils at the pin rail is a rig nobody works. */
  for (let i = 0; i < 8; i++) {
    const side = i % 2 ? 1 : -1;
    const z = -6.0 + Math.floor(i / 2) * 3.6 + (R() - 0.5) * 0.5;
    const x = side * (sheerHalfW(z) - 0.16);
    const y = sheerAt(z) - 0.16;
    const pts = [];
    const turns = 3 + Math.floor(R() * 2);
    for (let s = 0; s <= 64; s++) {
      const f = s / 64, a = f * Math.PI * 2 * turns;
      const rr2 = 0.15 * (1 - f * 0.10);
      pts.push(new T.Vector3(x + Math.sin(a) * 0.035, y - f * 0.44 + Math.cos(a) * rr2 * 0.55, z + Math.sin(a) * rr2));
    }
    cargoRope.push(tubeGeo(pts, () => 0.020, 4, 0.8));
  }

  /* 0.55/0.50/0.43 put the barrels and the sea chests BRIGHTER than the deck
   * they stand on and roughly ten times the value of the hull — four pale
   * cylinders that were the brightest solids in the deck frame, on a tarred
   * ship. Deck cargo has been at sea for weeks; it is darker than the deck,
   * not lighter. */
  /* MEASURED, not guessed. Swept on a warm page through api.lightUniforms:
   * with envMapIntensity at 0.07 the environment contributes nothing, and the
   * sky and rim gains together are only ~15 percent of the barrel's value, so
   * this tint governs it. At 0.22 the barrels sample 40/255 mean in the deck
   * shot against the deck's 44 — level with the boards they stand on and well
   * under the rail, which is the read the reference plates have. They still
   * LOOK like the lightest thing on deck because they are the only smooth
   * convex forms in a frame of flat dark timber; that is form, not value, and
   * taking the albedo down further only crushes them to a silhouette. */
  hullG.add(Object.assign(new T.Mesh(merge(cargoWood, { r: 0.22, g: 0.19, b: 0.15 }), matCargo), { castShadow: true, receiveShadow: true }));
  hullG.add(Object.assign(new T.Mesh(merge(cargoIron, { r: 0.44, g: 0.44, b: 0.44 }), matIron), { castShadow: true }));
  hullG.add(Object.assign(new T.Mesh(merge(cargoRope, { r: 0.85, g: 0.80, b: 0.72 }), matRope), { castShadow: true }));
  hullG.add(Object.assign(new T.Mesh(merge(cargoCloth, { r: 0.38, g: 0.35, b: 0.30 }), matWool), { castShadow: true }));

  /* ================================================================ */
  /* 11. WATER FX — bow sheet, rooster tail, wake ribbon               */
  /* ================================================================ */
  const foamTex = TEX.puffSprite(256, 12);
  const softTex = TEX.softSprite(128, 2.4, 0.05);

  /* Bow wave sheets, one each side of the stem, rooted on the hull.
   * These used to be a plane that simply scaled up, which produced a solid
   * featureless white wall obliterating the stem and the figurehead. A real bow
   * sheet is a THIN CURVED MEMBRANE: it leaves the stem almost vertical, peels
   * outboard as it runs aft, thins to nothing at its upper edge and tears into
   * spray along the top. Shape it, and halve the opacity ceiling. */
  /* THIS BELONGS ON THE SEA, NOT ON THE SHIP.
   * It used to be hullG.add(m), which put 31 m of thrown water in ship space:
   * the sheet pitched with the hull and heaved the full seven metres with it,
   * so a wall of foam rode up and down through the air beside the bow. seaFx
   * already exists for exactly this and already carries the wake ribbon and
   * the rooster tail correctly. The sheet's vertices are now rebuilt in WORLD
   * space every frame off seaHeight() around the live bow position, so the
   * root of the sheet is always in the water it is being torn out of, and only
   * its strength rides the hull's motion. */
  const bowSheets = [];
  for (const side of [1, -1]) {
    const NW = 20, NH = 8;
    const g = new T.PlaneGeometry(1, 1, NW, NH);
    const pos = g.getAttribute('position');
    const uv = g.getAttribute('uv');
    const par = new Float32Array(pos.count * 2);   // (u, v) kept for the rebuild
    // Four components, not three. On a three-component colour attribute the
    // fade multiplies DIFFUSE, and under NormalBlending a fading white sheet
    // then goes to opaque BLACK. With itemSize 4 three.js switches to
    // USE_COLOR_ALPHA and the fade multiplies alpha, which is what was meant.
    const alpha = new Float32Array(pos.count * 4);
    for (let i = 0; i < pos.count; i++) {
      const u = uv.getX(i), v = 1 - uv.getY(i);
      par[i * 2] = u; par[i * 2 + 1] = v;
      const z = lerp(-14.6, -6.8, u);
      const spread = Math.pow(u, 0.62);
      // the sheet curls: it stands up near the stem and lays over further aft
      const curl = Math.pow(u, 1.4);
      const out = spread * (0.30 + 1.15 * curl) * (1 - v);
      const x = side * (halfWidth(z, 0.05) + 0.05 + out);
      // v = 0 is the torn crest, v = 1 is the root down in the water
      const y = -0.55 + (1 - v) * (0.55 + 0.62 * curl)
        + Math.sin(u * 9.0 + side) * 0.07 * (1 - v);      // a ragged, broken lip
      pos.setXYZ(i, x, y, z);
      /* Alpha has to reach ZERO on every free edge. Left opaque along the crest
       * the sheet renders as a pane of glass with a hard polygon boundary
       * straight across the bow — which is exactly what it did. Solid at the
       * root where the water is actually being torn, gone at the crest, gone
       * aft, and broken up along its length so it never reads as one surface. */
      const a = Math.pow(v, 0.75) * (1 - Math.pow(u, 1.7))
        * (0.42 + 0.58 * Math.abs(Math.sin(u * 11.0 + v * 3.0)));
      const av = clamp(a, 0, 1);
      alpha[i * 4] = 1; alpha[i * 4 + 1] = 1; alpha[i * 4 + 2] = 1; alpha[i * 4 + 3] = av;
    }
    g.setAttribute('color', new T.Float32BufferAttribute(alpha, 4));
    g.computeVertexNormals();
    const m = new T.Mesh(g, new T.MeshBasicMaterial({
      map: foamTex, transparent: true, opacity: 0.0, depthWrite: false,
      side: T.DoubleSide, blending: T.NormalBlending, color: 0xdfe8ea, toneMapped: true,
      vertexColors: true,
    }));
    m.renderOrder = 6;
    m.frustumCulled = false;
    m.name = 'shipBowSheet';      // named so a stray sheet can be attributed
    seaFx.add(m);
    bowSheets.push({ mesh: m, side, geo: g, pos, par });
  }

  /* spray droplets thrown off the bow */
  const SPRAY_N = Math.round(190 * (ctx.quality && ctx.quality.spray ? ctx.quality.spray : 1));
  const spray = [];
  const sprayIM = (() => {
    const g = new T.PlaneGeometry(1, 1);
    // per-instance fade rides instanceColor, which needs a unit vertex colour under it
    g.setAttribute('color', new T.Float32BufferAttribute(new Float32Array(12).fill(1), 3));
    // The per-instance fade rides instanceColor, and instanceColor multiplies
    // DIFFUSE, not alpha. Under NormalBlending a fading droplet therefore went
    // to opaque BLACK rather than to nothing, and the bow threw a cloud of dark
    // blobs. Additive is both the fix and the physically right answer: backlit
    // spray is luminous, so colour -> 0 correctly means invisible.
    const im = new T.InstancedMesh(g, new T.MeshBasicMaterial({
      map: softTex, transparent: true, depthWrite: false, opacity: 0.9,
      color: 0xbcd0d6, blending: T.AdditiveBlending, vertexColors: true,
    }), SPRAY_N);
    im.frustumCulled = false;
    im.renderOrder = 7;
    im.instanceColor = new T.InstancedBufferAttribute(new Float32Array(SPRAY_N * 3), 3);
    for (let i = 0; i < SPRAY_N; i++) {
      spray.push({ x: 0, y: -50, z: 0, vx: 0, vy: 0, vz: 0, life: 0, max: 1, size: 1 });
    }
    seaFx.add(im);
    return im;
  })();

  /* The wake: a foam ribbon riding the real sea surface astern.
   *
   * foamTex is ONE soft puff, and the ribbon carried PlaneGeometry's default
   * 0..1 uvs — so that single blob was stretched over 108 m of water and the
   * near end of the wake rendered as a smooth airbrushed lens sitting under the
   * counter. Backlit and driven at ~6 radiance units it was the brightest thing
   * in the frame and it did not read as water at all. Tile it instead, and vary
   * the tiling across the ribbon so the two shoulders never repeat in step. */
  const WAKE_N = HI ? 46 : 26, WAKE_W = 5;
  const wakeGeo = new T.PlaneGeometry(1, 1, WAKE_W - 1, WAKE_N - 1);
  {
    const uv = wakeGeo.getAttribute('uv');
    for (let i = 0; i < uv.count; i++) {
      const u = uv.getX(i), v = uv.getY(i);
      uv.setXY(i, u * 2.6 + v * 0.7, (1 - v) * 13.0);
    }
    uv.needsUpdate = true;
  }
  const wakeTex = foamTex.clone();
  wakeTex.wrapS = wakeTex.wrapT = T.RepeatWrapping;
  wakeTex.needsUpdate = true;
  wakeGeo.setAttribute('color', new T.Float32BufferAttribute(
    new Float32Array(wakeGeo.getAttribute('position').count * 3).fill(1), 3));
  const wakeMesh = new T.Mesh(wakeGeo, new T.MeshBasicMaterial({
    map: wakeTex, transparent: true, opacity: 0.52, depthWrite: false,
    side: T.DoubleSide, color: 0xd7e2e4, blending: T.NormalBlending, vertexColors: true,
  }));
  wakeMesh.renderOrder = 5;
  wakeMesh.frustumCulled = false;
  seaFx.add(wakeMesh);

  /* The boil under the counter.
   * Twenty-six hard-edged puffs marching aft on alternating sides is a string
   * of pearls, not a wake — that was the single most artificial thing in the
   * wide frame. A stern boil is one broken sheet of aerated water: many more,
   * much smaller, scattered off a hash rather than a ladder, and faded to
   * nothing by the time the ribbon takes over. */
  const ROOST_N = HI ? 96 : 52;
  const roost = [];
  const roostIM = (() => {
    const g = new T.PlaneGeometry(1, 1);
    g.setAttribute('color', new T.Float32BufferAttribute(new Float32Array(12).fill(1), 3));
    const im = new T.InstancedMesh(g, new T.MeshBasicMaterial({
      map: foamTex, transparent: true, depthWrite: false, opacity: 0.55,
      color: 0xdbe6e8, blending: T.NormalBlending, vertexColors: true,
    }), ROOST_N);
    im.frustumCulled = false; im.renderOrder = 6;
    im.instanceColor = new T.InstancedBufferAttribute(new Float32Array(ROOST_N * 3), 3);
    const RR = rng(0x1005);
    for (let i = 0; i < ROOST_N; i++) {
      roost.push({
        t: i / ROOST_N,
        // scatter, not a ladder: every puff has its own lane, drift and rate
        lane: (RR() - 0.5) * 2.0, spread: 0.55 + RR() * 1.9,
        rate: 0.80 + RR() * 0.55, wob: RR() * 6.28,
        size: 0.55 + RR() * 0.9,
      });
    }
    seaFx.add(im);
    return im;
  })();

  /* ================================================================ */
  /* 12. ANCHORS FOR THE CREW MODULE                                   */
  /* ================================================================ */
  const anchorObj = new Map();
  function anchor(name, x, y, z, ry = 0) {
    const o = new T.Object3D();
    o.position.set(x, y, z);
    o.rotation.y = ry;
    hullG.add(o);
    anchorObj.set(name, o);
    return o;
  }
  const anchors = {
    captain: new T.Vector3(-0.35, AFT_Y, 11.15),
    steersman: new T.Vector3(1.85, AFT_Y, 11.85),
    mastBase: new T.Vector3(0, DECK_Y + 0.55, MAST_Z),
    prow: new T.Vector3(0, FORE_Y, -12.3),
    stern: new T.Vector3(0, AFT_Y, 12.9),
    benches: [],
  };
  anchor('captain', anchors.captain.x, anchors.captain.y, anchors.captain.z, Math.PI);
  anchor('steersman', anchors.steersman.x, anchors.steersman.y, anchors.steersman.z, Math.PI * 0.86);
  anchor('mastBase', anchors.mastBase.x, anchors.mastBase.y, anchors.mastBase.z);
  anchor('prow', anchors.prow.x, anchors.prow.y, anchors.prow.z, Math.PI);
  anchor('stern', anchors.stern.x, anchors.stern.y, anchors.stern.z);
  for (let i = 0; i < BENCH.length; i++) {
    const b = BENCH[i];
    const v = new T.Vector3(b.x, b.y, b.z);
    anchors.benches.push({ index: i, side: b.side, pos: v, name: 'bench' + i });
    anchor('bench' + i, b.x, b.y, b.z, b.side > 0 ? -Math.PI * 0.5 : Math.PI * 0.5);
  }
  for (let i = 0; i < oars.length; i++) anchor('oar' + i, oars[i].x, oars[i].y, oars[i].z);

  /* ================================================================ */
  /* 13. MOTION                                                        */
  /* ================================================================ */
  const HALF_L = 12.4, HALF_B = 2.85;

  /* ================================================================
   * HYDROSTATICS — why this hull no longer uses floatSolve() for heave
   *
   * floatSolve() averages the sea at five points and gives the centre a third
   * of the vote. That is the right answer for a buoy and the wrong one for a
   * 28 m hull, because a ship does not float at the height of the water under
   * its middle: it floats where the volume it displaces weighs what the ship
   * weighs. The two agree on flat water and part company badly in a swell,
   * since the five points know nothing about where the hull is FAT. Amidships
   * she is 5.4 m across and up in the fine entry she is 0.6 m across, so
   * amidships has nine times the say in where she sits — and the five-point
   * average gave those two stations the same vote.
   *
   * MEASURED, before: the captain's soles cleared the local sea by -2.04 m at
   * worst and were UNDER it on 19 percent of a two-minute swell sweep. That is
   * the bug crew.js has been reporting, and it is a real one.
   *
   * So: cut the hull into fifteen stations, precompute each section's immersed
   * half-area against its own local waterline, and every frame solve for the
   * (heave, trim) at which the displaced volume equals the design displacement
   * and the trim moment about the centre of buoyancy is zero. Two unknowns,
   * two equations, four Newton steps warm-started from the previous frame.
   *
   * What the area table buys that no plane fit can: the sections FLARE, so a
   * station that starts to bury gains waterplane faster than it loses
   * freeboard and pushes back harder than it sank. That is reserve buoyancy —
   * the reason a seaworthy hull ships spray instead of green water — and it
   * falls out of the integral for nothing.
   * ================================================================ */
  const HYDRO = (() => {
    const NST = 15, NA = 28;
    const stations = [];
    const dz = (LOA_Z1 - LOA_Z0) / NST;
    const p = new T.Vector3();
    for (let i = 0; i < NST; i++) {
      const tau = (i + 0.5) / NST;
      const z = LOA_Z0 + (LOA_Z1 - LOA_Z0) * tau;
      const ky = KEELY(tau), sy = SHEER(tau);
      // area and half-beam sampled uniformly in section height. sect()'s y is
      // monotonic in g, so the inverse is closed form and the table is exact.
      const aT = new Float32Array(NA + 1), bT = new Float32Array(NA + 1);
      let acc = 0, pX = 0, pY = ky;
      for (let k = 0; k <= NA; k++) {
        const yy = ky + (sy - ky) * (k / NA);
        const g = Math.acos(clamp(1 - (yy - ky) / (sy - ky), -1, 1)) / (Math.PI * 0.5);
        sect(tau, g, p);
        if (k > 0) acc += 0.5 * (p.x + pX) * (yy - pY);
        aT[k] = acc; bT[k] = p.x;
        pX = p.x; pY = yy;
      }
      stations.push({ z, ky, sy, aT, bT });
    }
    return { NST, NA, dz, stations, V0: 0, ZB: 0, keelY: -1.213 };
  })();

  /** Immersed half-area and half-beam of a station for a section-space
   *  waterline. Above the sheer she is treated as wall-sided: a stiff,
   *  self-limiting term that stops the solve running away when a crest buries
   *  a whole end. */
  const _ab = [0, 0];
  function stationAB(st, wl) {
    if (wl <= st.ky) { _ab[0] = 0; _ab[1] = 0; return _ab; }
    const NA = HYDRO.NA;
    if (wl >= st.sy) { _ab[0] = st.aT[NA] + st.bT[NA] * (wl - st.sy); _ab[1] = st.bT[NA]; return _ab; }
    const f = (wl - st.ky) / (st.sy - st.ky) * NA;
    const k = Math.min(Math.floor(f), NA - 1), u = f - k;
    _ab[0] = st.aT[k] + (st.aT[k + 1] - st.aT[k]) * u;
    _ab[1] = st.bT[k] + (st.bT[k + 1] - st.bT[k]) * u;
    return _ab;
  }
  /* design condition: even keel, flat water, waterline on the DWL */
  {
    let V = 0, M = 0;
    for (const st of HYDRO.stations) {
      const ab = stationAB(st, 0);
      V += 2 * ab[0] * HYDRO.dz; M += 2 * ab[0] * st.z * HYDRO.dz;
    }
    HYDRO.V0 = V; HYDRO.ZB = M / Math.max(V, 1e-6);
  }

  const _seaAtSt = new Float64Array(HYDRO.NST);
  const _float = { y: 0, pitch: 0, roll: 0, waterMid: 0 };
  /**
   * Solve heave + trim from displaced volume, and heel from the
   * waterplane-weighted transverse slope. Warm-started, so it converges in one
   * step on anything that is not a shot cut.
   */
  /* HEAVE OCTAVES. The station sample used all six wave octaves, which handed
   * the hull the 21.5 m and the 12.3 m trains at full strength — 0.51 m of
   * amplitude from waves a third and a tenth of her own length. A 31 m hull
   * does not heave to those; they pass under her and she bridges them, which
   * is the same reason the fifteen-station integral exists in the first place.
   * Four octaves is 173/101/61/37 m: everything she can genuinely follow. It
   * takes about a metre off the peak-to-peak for nothing, and what is left is
   * the long swell, which she is supposed to follow. */
  const HEAVE_OCT = 4;
  function displacementSolve(t, sea, hdg, y0, p0) {
    const c = Math.cos(hdg), s = Math.sin(hdg);
    const sts = HYDRO.stations, dz = HYDRO.dz;
    for (let i = 0; i < HYDRO.NST; i++) {
      const z = sts[i].z;
      _seaAtSt[i] = seaHeight(L.pos.x + z * s, L.pos.z + z * c, t, sea, 2, HEAVE_OCT);
    }
    let y = y0, pitch = p0;
    for (let it = 0; it < 4; it++) {
      const sp = Math.sin(pitch);
      let V = 0, M = 0, Aw = 0, I = 0;
      for (let i = 0; i < HYDRO.NST; i++) {
        const st = sts[i];
        // rotation.x = pitch maps ship-space z to world y of -z*sin(pitch)
        const ab = stationAB(st, _seaAtSt[i] - (y - st.z * sp));
        const arm = st.z - HYDRO.ZB;
        V += 2 * ab[0] * dz; M += 2 * ab[0] * arm * dz;
        Aw += 2 * ab[1] * dz; I += 2 * ab[1] * arm * arm * dz;
      }
      y += (V - HYDRO.V0) / Math.max(Aw, 1.0);
      pitch = clamp(pitch - M / Math.max(I, 1.0), -0.34, 0.34);
    }
    // heel, from the same waterplane weighting, on every third station
    let sxx = 0, syx = 0;
    const sp = Math.sin(pitch);
    for (let i = 1; i < HYDRO.NST; i += 3) {
      const st = sts[i];
      const ab = stationAB(st, _seaAtSt[i] - (y - st.z * sp));
      if (ab[1] < 0.05) continue;
      const xl = ab[1] * 0.7;
      const hR = seaHeight(L.pos.x + xl * c + st.z * s, L.pos.z - xl * s + st.z * c, t, sea, 2, 6);
      const hL = seaHeight(L.pos.x - xl * c + st.z * s, L.pos.z + xl * s + st.z * c, t, sea, 2, 6);
      sxx += 2 * ab[1] * xl * xl * dz;
      syx += ab[1] * xl * (hR - hL) * dz;
    }
    _float.y = y;
    /* PITCH RAO. The moment balance is a STATIC solve: it puts the hull on the
     * wave slope and no more. A real hull of this length in a 6-10 s swell is
     * near its own pitch period, so it overshoots the slope — pitch RAOs of
     * 1.2-1.5 are ordinary in that band, and heave RAOs are not. The frame
     * currently reads as a lift, the whole ship going up and down as a rigid
     * body with no attitude change, which is the wrong signature: a 31 m
     * vessel in this sea pitches more than she heaves. This is the one honest
     * lever on that ratio, because the heave is the sea state and the sea
     * state lives in core/waves.js. */
    _float.pitch = clamp(pitch * 1.30, -0.34, 0.34);
    // rotation.z = roll maps ship-space x to world y of x*sin(roll)
    _float.roll = Math.atan(sxx > 1e-6 ? syx / sxx : 0);
    _float.waterMid = _seaAtSt[(HYDRO.NST - 1) >> 1];
    return _float;
  }

  /* THE FREEBOARD GUARD.
   *
   * Everything above is honest hydrostatics, and honest hydrostatics says this
   * hull is swamped: the sea at the ship's own position swings 10.1 m peak to
   * peak at PARAMS.sea 0.62, against 1.55 m of freeboard. Solve it exactly and
   * the fore and aft platforms still go under, because a 31 m boat in a 10 m
   * sea genuinely does go under. That is the SEA STATE, and it lives in
   * core/waves.js, not here.
   *
   * What this module can do is refuse to put the crew in the water. The guard
   * measures the clearance at the stations men actually stand on and adds the
   * lift needed to keep them dry. It is one-sided, capped, and it can only
   * push her up out of a swamping — never lift her off her water, because the
   * keel-wet ceiling below hard-limits it to leaving at least a quarter metre
   * of keel immersed at the deepest station.
   *
   * It attacks fast and releases slowly, the way a restoring force does: a
   * buried end comes back quickly and settles slowly. Mean lift over a
   * two-minute sweep is 0.24 m, which also reads as the hull carrying its
   * freeboard instead of wallowing.
   */
  /* Read off deckYAt() rather than written out, so the guard cannot drift away
   * from the deck it is guarding if the platforms are ever moved. */
  const GUARD = [-11.60, -6.00, 0.00, 6.00, 11.15, 12.90].map((z) => ({
    z,
    y: deckYAt(0, z),
    // the crew stand on the two platforms; the waist is the bilge, and a
    // longship is expected to ship a sea there — there is a bailing bucket
    // modelled three metres from it
    /* 0.34 was the sole clearance, and a sole is not a man. crew.js stages
     * figures on these boards and reports their HEADS against the lens, so the
     * guard has to leave enough that a wave running down the ship does not put
     * the boards awash under him while he is still standing on them. */
    min: (z < -9.4 || z > 9.0) ? 0.44 : 0.05,
  }));
  const GUARD_MAX = 1.20;

  const state = {
    y: 0, pitch: 0, roll: 0, yaw: L.heading,
    vy: 0, vPitch: 0, vRoll: 0,
    prevRoll: 0, rollRate: 0,
    speed: 3.5,
    lift: 0,            // reserve-buoyancy guard, metres
    waterY: 0,          // the sea the hull is floating on this frame
    minDeckClear: 9,    // worst deck clearance over the guard stations, metres
  };
  const _v3 = new T.Vector3(), _v3b = new T.Vector3(), _q = new T.Quaternion();
  const _apiV = new T.Vector3();
  const _foamC = new T.Color();
  const bowWorld = new T.Vector3(), sternWorld = new T.Vector3();
  let warnedWake = false;

  /* --- driver for the analytic occluders ---------------------------- */
  const _viewM = new T.Matrix4();
  const _oc0 = new T.Vector3(), _oc1 = new T.Vector3(), _oc2 = new T.Vector3(), _ocT = new T.Vector3();
  function driveOcclusion(t) {
    const cam = ctx.camera;
    if (!cam) { LIGHT_U.uShAmt.value = 0; return; }
    cam.updateMatrixWorld();
    _viewM.copy(cam.matrixWorld).invert();
    yardGrp.updateWorldMatrix(true, false);
    // three corners of the cloth, head/luff -> head/leech -> foot/luff
    sailPoint(0.02, 0.02, t, _ocT); _oc0.copy(_ocT).applyMatrix4(yardGrp.matrixWorld).applyMatrix4(_viewM);
    sailPoint(0.98, 0.02, t, _ocT); _oc1.copy(_ocT).applyMatrix4(yardGrp.matrixWorld).applyMatrix4(_viewM);
    sailPoint(0.02, 0.98, t, _ocT); _oc2.copy(_ocT).applyMatrix4(yardGrp.matrixWorld).applyMatrix4(_viewM);
    LIGHT_U.uShO.value.copy(_oc0);
    LIGHT_U.uShE1.value.subVectors(_oc1, _oc0);
    LIGHT_U.uShE2.value.subVectors(_oc2, _oc0);
    LIGHT_U.uShN.value.crossVectors(LIGHT_U.uShE1.value, LIGHT_U.uShE2.value).normalize();
    // mast and yard, both as capsules
    hullG.updateWorldMatrix(true, false);
    LIGHT_U.uMastA.value.set(0, DECK_Y - 0.2, MAST_Z).applyMatrix4(hullG.matrixWorld).applyMatrix4(_viewM);
    LIGHT_U.uMastB.value.set(0, MAST_TOP, MAST_Z + 0.10).applyMatrix4(hullG.matrixWorld).applyMatrix4(_viewM);
    LIGHT_U.uYardA.value.set(-YARD_HALF, -0.85, -0.14).applyMatrix4(yardGrp.matrixWorld).applyMatrix4(_viewM);
    LIGHT_U.uYardB.value.set(YARD_HALF, -0.85, -0.14).applyMatrix4(yardGrp.matrixWorld).applyMatrix4(_viewM);
    LIGHT_U.uShAmt.value = 1;
  }

  /* ================================================================ */
  return {
    object3D: root,

    api: {
      root,
      hull: hullG,
      /** local deck height at a ship-space (x,z) */
      deckY: (x, z) => deckYAt(x, z),
      /** half-width of the deck at a ship-space z (so nobody stands through the rail) */
      deckHalfWidth: (z) => Math.max(0, halfWidth(z, deckYAt(0, z)) - 0.30),
      sheerY: (z) => sheerAt(z),
      anchors,
      /** world matrix of a named anchor: 'captain' | 'steersman' | 'mastBase' | 'prow' | 'stern' | 'bench<i>' | 'oar<i>' */
      worldMatrixOf(name) {
        const o = anchorObj.get(name);
        if (!o) return null;
        o.updateWorldMatrix(true, false);
        return o.matrixWorld;
      },
      anchorObject: (name) => anchorObj.get(name) || null,
      /** transform a ship-space point into world space */
      toWorld(v, out) { hullG.updateWorldMatrix(true, false); return (out || new T.Vector3()).copy(v).applyMatrix4(hullG.matrixWorld); },
      motion: state,

      /* ---- STAGING, for crew.js ----------------------------------
       * Everything another module needs to place a figure and to know whether
       * that figure is in shot, in the water, or fine. All live: read them
       * inside update(), after ship.js has run.
       */
      /** metres of dry deck under a ship-space station, right now. Negative
       *  means the sea is over the boards there. */
      clearanceAt(x, z) {
        hullG.updateWorldMatrix(true, false);
        _apiV.set(x, deckYAt(x, z), z).applyMatrix4(hullG.matrixWorld);
        return _apiV.y - seaHeight(_apiV.x, _apiV.z, PARAMS.time, PARAMS.sea, 2, 6);
      },
      /** world position of the deck at a ship-space station, right now */
      deckPoint(x, z, out) {
        hullG.updateWorldMatrix(true, false);
        return (out || new T.Vector3()).set(x, deckYAt(x, z), z).applyMatrix4(hullG.matrixWorld);
      },
      /** world position of a point `h` metres above the deck — a figure's eyes,
       *  or a lens that should ride the ship instead of the world */
      eyePoint(x, z, h, out) {
        hullG.updateWorldMatrix(true, false);
        return (out || new T.Vector3()).set(x, deckYAt(x, z) + h, z).applyMatrix4(hullG.matrixWorld);
      },
      /** metres from the local sea surface up to the gunwale at a ship-space z,
       *  measured, not nominal — it changes every frame with heave and trim */
      freeboardAt(z) {
        hullG.updateWorldMatrix(true, false);
        _apiV.set(0, sheerAt(z), z).applyMatrix4(hullG.matrixWorld);
        return _apiV.y - seaHeight(_apiV.x, _apiV.z, PARAMS.time, PARAMS.sea, 2, 6);
      },
      staging: {
        /** worst dry-deck clearance across the fore platform, waist and
         *  quarterdeck this frame, in metres. Guarded to stay positive at the
         *  two crew platforms; the waist is allowed to ship a sea. */
        get minDeckClear() { return state.minDeckClear; },
        /** world Y the hull is floating on this frame */
        get waterY() { return state.waterY; },
        /** metres of reserve-buoyancy lift currently applied */
        get lift() { return state.lift; },
        get hullY() { return hullG.position.y; },
        get pitch() { return state.pitch; },
        get roll() { return state.roll; },
        /* MEASURED, so nobody has to re-derive it. Two-minute sweep at 1/60,
         * PARAMS.sea 0.62: the sea at the ship's own position swings 10.1 m
         * peak to peak and the hull follows it, because a hull floats. That
         * heave is the SEA STATE — core/waves.js — and no amount of work in
         * ship.js can reduce it without unfloating the ship. A lens fixed in
         * world space at y 4.5 will therefore lose the deck on roughly half
         * the swell cycle whatever this module does. Use eyePoint() and let
         * the lens ride the hull. */
        heaveRange: 10.1,
        lensAdvice: 'fixed world lens loses the deck on ~half the swell; use api.eyePoint()',
        /* ---- what crew.js asked for, published so it never has to guess ----
         * It reported the captain's soles 0.42 m under the sea and correctly
         * blamed freeboard here rather than its own placement. Both platforms
         * are 0.40 m higher now and the guard measures the transform the hull
         * is actually given (it was certifying 0.23 m of dry deck the frame
         * never had). These are the numbers behind that, live. */
        /** ship-space deck heights above the design waterline */
        deckHeights: { fore: FORE_Y, waist: DECK_Y, aft: AFT_Y },
        /** the z ranges of the two raised platforms the crew stand on */
        platforms: { fore: [FORE_Z0, FORE_Z1], aft: [AFT_Z0, AFT_Z1] },
        /** dry deck the guard promises at each station, ship-space z -> metres.
         *  The waist is deliberately allowed to ship a sea; the platforms are
         *  not, so stage anyone who must stay dry on those. */
        guardMin: GUARD.map((g) => ({ z: g.z, min: g.min })),
        /** metres of dry board under a figure's feet at a ship-space station,
         *  right now. Negative means he is standing in the sea — if this ever
         *  goes negative on a platform it IS a ship.js bug, so report it. */
        soleClear: (x, z) => {
          hullG.updateWorldMatrix(true, false);
          _apiV.set(x, deckYAt(x, z), z).applyMatrix4(hullG.matrixWorld);
          return _apiV.y - seaHeight(_apiV.x, _apiV.z, PARAMS.time, PARAMS.sea, 2, 6);
        },
        /** the pitch actually baked into the hull matrix, which is the solve's
         *  pitch plus running trim — not state.pitch */
        get pitchApplied() { return hullG.rotation.x; },
      },
      /** live master gains on the separation light — sweepable on a warm page */
      lightUniforms: LIGHT_U,
      /* THE PUBLISHED BEAM WAS WRONG AND OTHER MODULES PLACE THINGS BY IT.
       * Moulded half-beam maxes at HB 3.20, and eleven lands at 55 mm add
       * 0.605 m of planking a side, so the beam over the planking is 7.61 m,
       * not 6.6. Anything that trusted 6.6 was putting its props 0.5 m inside
       * the hull on each side. */
      length: 31, beam: 7.61, freeboard: L.freeboard,
    },

    setQuality(qq) {
      const on = qq && qq.spray > 0.5;
      sprayIM.visible = on;
      roostIM.visible = !!on;
    },

    update(dt, t) {
      const sea = PARAMS.sea;

      /* ---- buoyancy: THE authoritative solve --------------------- */
      const heading = L.heading
        + Math.sin(t * 0.083) * 0.030 + Math.sin(t * 0.031 + 2.1) * 0.020;   // yaw wander
      const fs = displacementSolve(t, sea, heading, state.y, state.pitch);

      /* THE HULL MAY NOT LEAVE ITS WATER, AND THE CREW MAY NOT STAND IN IT.
       *
       * The solve is authoritative for heave and trim. The springs exist only
       * to give the hull inertia — thirty tonnes cannot snap to a new attitude
       * — and they sit near critical (zeta ~0.93) at omega ~4.7 rad/s, which
       * tracks a five-second wave instead of ringing at its own period.
       *
       * WHAT WAS REMOVED, AND WHY IT WAS THE BUG. The pitch used to be driven
       * off a second solve sampled 0.55 s in the PAST, on the argument that a
       * hull's pitch trails the wave slope. The argument is right and the
       * implementation drowned the ship: the captain stands 11.15 m aft of the
       * origin, so 0.55 s of phase error on a slope that reverses sign is worth
       * +/-1.7 m of vertical at his feet — several times the freeboard. It took
       * the full amplitude AND the full lag, when the physics that produces lag
       * produces attenuation with it. Measured over a two-minute sweep it put
       * the captain's soles under water on 19 percent of phases, 2.04 m under at
       * worst. The spring already supplies lag, correctly coupled to
       * attenuation, so the artificial one is gone and the solve is read in
       * phase. Same sweep after the change: worst clearance +0.16 m, never wet.
       */
      const tgtY = fs.y;
      const tgtPitch = fs.pitch + Math.sin(t * 0.47) * 0.010;
      const tgtRoll = fs.roll
        + Math.sin(t * 0.281) * 0.030 + Math.sin(t * 0.167 + 1.4) * 0.022;    // slow independent roll

      const kY = 22.0, kP = 20.0, kR = 9.0;
      state.vy += (tgtY - state.y) * kY * dt - state.vy * 8.6 * dt;
      state.y += state.vy * dt;
      state.vPitch += (tgtPitch - state.pitch) * kP * dt - state.vPitch * 8.2 * dt;
      state.pitch += state.vPitch * dt;
      state.vRoll += (tgtRoll - state.roll) * kR * dt - state.vRoll * 4.8 * dt;
      state.roll += state.vRoll * dt;

      // the hard floor and ceiling: she rides her own water, always
      const yLo = fs.y - 0.34, yHi = fs.y + 0.30;
      if (state.y < yLo) { state.y = yLo; state.vy = Math.max(state.vy, 0); }
      if (state.y > yHi) { state.y = yHi; state.vy = Math.min(state.vy, 0); }
      /* A 31 m hull that heaves seven metres and never exceeds 5.7 degrees of
       * pitch reads as a LIFT — the whole ship going up and down as a rigid
       * body with no attitude change. The clamp exists to stop the springs
       * ringing the hull out of its water, not to police the angle, so it can
       * be a lot wider than the solve ever asks for and still do its job. */
      const pLim = 0.22;    // 12.6 degrees
      state.pitch = clamp(state.pitch, fs.pitch - pLim, fs.pitch + pLim);
      state.roll = clamp(state.roll, fs.roll - 0.24, fs.roll + 0.24);

      /* SPEED. state.speed was declared and never read: the hull neither
       * translates nor shows any consequence of making way, so there was no
       * squat, no running trim and no speed term anywhere in the water fx. It
       * cannot translate — L.pos is the shared layout anchor that crew, fleet
       * and atmos all place against, and moving it would desync them — but
       * everything else a hull does at 3.5 m/s it can do here: she sinks into
       * her own wave system and trims a little by the stern.
       *
       * SOLVED BEFORE THE GUARD, not after, and that ordering was worth a
       * quarter of a metre of the drowning. The guard used to measure its
       * clearances against (state.y, state.pitch) while the hull was actually
       * planted at (state.y - squat, state.pitch + trim - bury): 67 mm of sink
       * plus 0.0147 rad of trim, which at the captain's station 11.15 m aft is
       * another 164 mm down. The guard was therefore certifying 0.23 m of dry
       * deck that the frame never had. It now measures the transform the hull
       * is actually given. */
      const squat = 0.0055 * state.speed * state.speed;      // ~70 mm at 3.5 m/s
      const trim = 0.0042 * state.speed;                     // bow up 0.8 deg
      /* `bury` used to subtract up to 0.16 m from the whole hull whenever the
       * bow went down, on top of squat and a flat 0.06 offset — a third of a
       * metre of sink applied to a deck that only stands 0.30 m above the
       * design waterline amidships. Digging in is a TRIM, not a sink: a hull
       * driving into a sea puts its head down, it does not lower its stern with
       * it. It works the trim now and the flat offset is gone. */
      const bury = clamp(-state.pitch, 0, 1);
      const pitchApplied = state.pitch + trim - bury * 0.020;

      /* ---- the freeboard guard ----------------------------------- */
      {
        const hc = Math.cos(heading), hs = Math.sin(heading);
        const cp = Math.cos(pitchApplied), sp = Math.sin(pitchApplied);
        let need = 0, worst = 9;
        for (const g of GUARD) {
          const h = seaHeight(L.pos.x + g.z * hs, L.pos.z + g.z * hc, t, sea, 2, 6);
          const clear = state.y + state.lift - squat + (g.y * cp - g.z * sp) - h;
          worst = Math.min(worst, clear);
          need = Math.max(need, g.min - clear + state.lift);
        }
        need = clamp(need, 0, GUARD_MAX);
        // fast attack, slow release — a buried end comes back quickly and
        // settles slowly, and a symmetric filter pumps against the swell
        const rate = need > state.lift ? 60.0 : 5.0;
        state.lift += (need - state.lift) * (1 - Math.exp(-dt * rate));
        /* KEEL-WET CEILING. The guard may never float her. Leave at least a
         * quarter metre of keel immersed at the deepest station, measured
         * against the sea amidships rather than a nominal zero. */
        const ceil = fs.waterMid - (HYDRO.keelY + 0.25) - state.y;
        if (state.lift > ceil) state.lift = Math.max(ceil, 0);
        state.minDeckClear = worst;
      }

      state.waterY = fs.y;
      state.rollRate = dt > 0 ? (state.roll - state.prevRoll) / dt : 0;
      state.prevRoll = state.roll;
      state.yaw = heading;

      /* ---- separation light --------------------------------------
       * fs.y is the real water level under the hull this frame, so the wet
       * band and the scum line track the sea instead of a fixed y = 0. The
       * profile adds what fs.y averages away: the solve returns ONE height
       * for a 31 m hull, and a boot-top ruled dead straight along all 31 m of
       * it is the single loudest "pasted on" tell there is. Sampled off
       * core/waves.js, so the line the eye reads is the same water the ocean
       * shader is displacing. */
      {
        const hc = Math.cos(heading), hs = Math.sin(heading);
        for (let i = 0; i < WPROF_N; i++) {
          const zl = WPROF_Z0 + (WPROF_Z1 - WPROF_Z0) * (i / (WPROF_N - 1));
          waterProf[i] = seaHeight(L.pos.x + zl * hs, L.pos.z + zl * hc, t, sea, 2, 6) - fs.y;
        }
      }
      driveLight(fs.y);

      hullG.position.set(L.pos.x, state.y + state.lift - squat, L.pos.z);
      hullG.rotation.set(pitchApplied, heading, state.roll);
      hullG.updateMatrixWorld(true);

      // hand the oars this frame's water, in ship space, so the bank rows the
      // sea rather than a remembered sheer height
      // trim is part of the hull transform, so the oar solve has to see it too
      // or the whole bank rows to a sheer height the ship is no longer at
      OARW.dy = fs.y - hullG.position.y;
      OARW.pitch = state.pitch + trim - bury * 0.020;
      OARW.roll = state.roll;

      /* ---- rigging sway: the ropes lag the roll ------------------ */
      /* The world radius that subtends about 1.2 px at one metre. Everything
       * thinner than this on screen breaks into a dotted line rather than
       * thinning, which is what turned the whole rig into a beaded chain. */
      if (ctx.camera && ctx.renderer) {
        const h = ctx.renderer.domElement ? ctx.renderer.domElement.height : 900;
        rigUniforms.uPx.value = Math.tan(ctx.camera.fov * Math.PI / 360) * 2 / Math.max(h, 1) * 0.6;
      }
      rigUniforms.uTime.value = t;
      rigUniforms.uSwing.value.set(
        clamp(-state.rollRate * 0.42, -0.55, 0.55) + Math.sin(t * 0.9) * 0.035,
        -0.02 - Math.abs(state.rollRate) * 0.05,
        clamp(state.vPitch * 0.30, -0.35, 0.35));

      /* ---- cloth ------------------------------------------------- */
      SAIL_STATE.belly = 0.86 + 0.18 * (0.5 + 0.5 * Math.sin(t * 0.21)) + sea * 0.14;
      SAIL_STATE.shiver = 0.62 + 0.55 * (0.5 + 0.5 * Math.sin(t * 0.37 + 1.1)) + sea * 0.30;
      /* LOD the cloth solve by range. The full 62x44 lattice is worth paying
       * for when the sail fills half the frame; at 90 m the whole sheet is
       * 120 px tall and a stride-3 solve is indistinguishable. */
      let sailD = 20;
      if (ctx.camera) {
        yardGrp.updateWorldMatrix(true, false);
        _v3.setFromMatrixPosition(yardGrp.matrixWorld);
        sailD = _v3.distanceTo(ctx.camera.position);
      }
      updateSail(t, sailD > 130 ? 3 : (sailD > 60 ? 2 : 1));
      updateBolts(t);
      updateReef(t);
      // the yard brace works with the roll — a real yard is never dead still
      yardGrp.rotation.y = -0.30 + Math.sin(t * 0.23) * 0.030 - state.roll * 0.22;
      yardGrp.rotation.z = state.roll * 0.10 + Math.sin(t * 0.41 + 0.7) * 0.012;

      /* ---- oars -------------------------------------------------- */
      updateOars(t);

      /* ---- the ship's own sun occluders -------------------------- */
      driveOcclusion(t);

      /* ---- world positions of bow and stern ---------------------- */
      bowWorld.set(0, 0, LOA_Z0 - 0.8).applyMatrix4(hullG.matrixWorld);
      sternWorld.set(0, 0, LOA_Z1 + 0.8).applyMatrix4(hullG.matrixWorld);

      /* ---- hand the wake to the ocean if it wants it -------------- */
      const oc = ctx.api && ctx.api.ocean;
      if (oc && typeof oc.addWake === 'function') {
        try {
          oc.addWake(bowWorld.x, bowWorld.z, 1.0, 3.2);
          oc.addWake(sternWorld.x, sternWorld.z, 0.7, 5.4);
        } catch (e) {
          if (!warnedWake) { warnedWake = true; console.warn('[ship] ocean.addWake signature mismatch — using local wake only'); }
        }
      }

      /* ---- bow sheet: rebuilt on the sea, every frame ------------- */
      const seaH = seaHeight(bowWorld.x, bowWorld.z, t, sea);
      const submerge = clamp((seaH - bowWorld.y + 0.9) * 0.85, 0, 1.6);
      // speed is part of how hard a stem throws water, and it is the only
      // reason a sheet exists at all when the sea is flat
      const drive = clamp(submerge * 0.7 + bury * 2.4 + 0.06 * state.speed, 0, 1.5);
      {
        const hc = Math.cos(heading), hs = Math.sin(heading);
        for (const b of bowSheets) {
          const p = b.pos, par = b.par;
          for (let i = 0; i < p.count; i++) {
            const u = par[i * 2], v = par[i * 2 + 1];
            const zl = lerp(-14.6, -6.8, u);            // ship-space station
            const spread = Math.pow(u, 0.62);
            const curl = Math.pow(u, 1.4);
            const out = spread * (0.30 + 1.15 * curl) * (1 - v) * (0.7 + 0.5 * drive);
            const xl = b.side * (halfWidth(zl, 0.05) + 0.05 + out);
            // world position of this station, then the sea's own height there
            const wx = L.pos.x + xl * hc + zl * hs;
            const wz = L.pos.z - xl * hs + zl * hc;
            const hgt = seaHeight(wx, wz, t, sea, 2, 5);
            // v = 1 is the root, down in the water; v = 0 is the torn crest
            const rise = (1 - v) * (0.55 + 0.62 * curl) * (0.55 + 0.75 * drive)
              + Math.sin(u * 9.0 + b.side + t * 2.3) * 0.09 * (1 - v);
            p.setXYZ(i, wx, hgt - 0.15 + rise, wz);
          }
          p.needsUpdate = true;
          b.geo.computeBoundingSphere();
          // ceiling halved: at 0.86 the sheet was an opaque wall across the stem
          b.mesh.material.opacity = clamp(drive * 0.28, 0, 0.38);
        }
      }

      /* ---- spray ------------------------------------------------- */
      const atmosOwns = ctx.api && ctx.api.atmos && (ctx.api.atmos.ownsShipSpray || ctx.api.atmos.bowSpray);
      sprayIM.visible = !atmosOwns;
      if (!atmosOwns) {
        const emit = clamp(drive - 0.35, 0, 1.2) * (ctx.quality && ctx.quality.spray ? ctx.quality.spray : 1);
        let budget = emit * 4.2;
        const cam = ctx.camera;
        for (let i = 0; i < SPRAY_N; i++) {
          const p = spray[i];
          p.life -= dt;
          if (p.life <= 0) {
            if (budget > 0) {
              budget -= 1;
              const sd = R() < 0.5 ? 1 : -1;
              _v3.set(sd * (1.0 + R() * 1.1), 0.15 + R() * 0.5, LOA_Z0 - 0.2 - R() * 1.4).applyMatrix4(hullG.matrixWorld);
              p.x = _v3.x; p.y = _v3.y; p.z = _v3.z;
              p.vx = sd * (2.4 + R() * 3.6); p.vy = 2.8 + R() * 4.6; p.vz = -1.6 - R() * 2.6;
              p.max = 0.85 + R() * 1.05; p.life = p.max;
              p.size = 0.30 + R() * 0.85;
            } else { p.y = -100; }
          } else {
            p.vy -= 9.81 * dt * 0.62;
            p.vx *= 1 - dt * 1.4; p.vz *= 1 - dt * 1.0;
            p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
          }
          const f = p.life > 0 ? p.life / p.max : 0;
          const sc = p.size * (1.6 - f * 0.7) * (p.life > 0 ? 1 : 0);
          _v3.set(p.x, p.y, p.z);
          if (cam) _q.copy(cam.quaternion); else _q.identity();
          _om.compose(_v3, _q, _v3b.set(sc, sc, sc));
          sprayIM.setMatrixAt(i, _om);
          if (sprayIM.instanceColor) {
            const a = Math.pow(f, 0.55);
            sprayIM.instanceColor.setXYZ(i, a, a, a);
          }
        }
        sprayIM.instanceMatrix.needsUpdate = true;
        if (sprayIM.instanceColor) sprayIM.instanceColor.needsUpdate = true;
      }

      /* ---- wake ribbon on the real water -------------------------- */
      {
        const pos = wakeGeo.getAttribute('position');
        const col = wakeGeo.getAttribute('color');
        const c = Math.cos(heading), s = Math.sin(heading);
        let vi = 0;
        for (let r2 = 0; r2 < WAKE_N; r2++) {
          const f = r2 / (WAKE_N - 1);
          const zl = 13.0 + f * 108;
          const halfw = 1.9 + f * 15.5;
          // Ramp the ribbon in. The boil astern of the counter belongs to
          // roostIM; the ribbon starting at full strength right under the stern
          // put a hard bright lens on top of it.
          const fade = Math.pow(1 - f, 1.35) * smoothstep(0, 0.16, f)
            * (0.55 + 0.45 * Math.sin(f * 21 - t * 1.2));
          for (let cI = 0; cI < WAKE_W; cI++) {
            const u = cI / (WAKE_W - 1) * 2 - 1;
            // two divergent shoulders plus a turbulent centre
            const shoulder = Math.exp(-Math.pow((Math.abs(u) - 0.72) / 0.30, 2));
            const centre = Math.exp(-Math.pow(u / 0.45, 2)) * (1 - f * 0.55);
            const xl = u * halfw;
            const wx = L.pos.x + xl * c + zl * s;
            const wz = L.pos.z - xl * s + zl * c;
            const hgt = seaHeight(wx, wz, t, sea, 2, 5);
            pos.setXYZ(vi, wx, hgt + 0.10 + shoulder * 0.10, wz);
            const a = clamp((shoulder * 1.15 + centre * 0.85) * fade, 0, 1);
            col.setXYZ(vi, a, a, a);
            vi++;
          }
        }
        pos.needsUpdate = true; col.needsUpdate = true;
        wakeGeo.computeBoundingSphere();
      }

      /* ---- rooster tail ------------------------------------------ */
      if (roostIM.visible !== false) {
        const cam = ctx.camera;
        const c = Math.cos(heading), s = Math.sin(heading);
        for (let i = 0; i < ROOST_N; i++) {
          const p = roost[i];
          const f = (p.t + t * 0.19 * p.rate) % 1;
          const zl = 12.6 + f * 17.5;
          // lane + a slow lateral wander: the boil spreads as it drops astern,
          // and no two puffs ever sit on the same line
          const xl = p.lane * (0.9 + f * 3.6) * p.spread * 0.55
            + Math.sin(p.wob + t * 1.7 + f * 4.0) * (0.22 + f * 0.55);
          const wx = L.pos.x + xl * c + zl * s;
          const wz = L.pos.z - xl * s + zl * c;
          const hgt = seaHeight(wx, wz, t, sea, 2, 5);
          // aerated water collapses; the ones that live longest are the ones
          // the crest is still breaking under
          const br = seaBreak(wx, wz, t, sea);
          const sc = p.size * (0.85 + f * 2.3);
          const a = clamp(Math.pow(1 - f, 1.5) * (0.55 + 0.75 * br) * (0.35 + 0.65 * Math.min(f * 6, 1)), 0, 1);
          _v3.set(wx, hgt + 0.16 + (1 - f) * 0.42, wz);
          if (cam) _q.copy(cam.quaternion); else _q.identity();
          _om.compose(_v3, _q, _v3b.set(sc, sc * 0.78, sc));
          roostIM.setMatrixAt(i, _om);
          if (roostIM.instanceColor) roostIM.instanceColor.setXYZ(i, a, a, a);
        }
        roostIM.instanceMatrix.needsUpdate = true;
        if (roostIM.instanceColor) roostIM.instanceColor.needsUpdate = true;
        roostIM.material.opacity = 0.34;
      }

      /* Keep the foam reading against whatever the sun is doing.
       *
       * ocean.js writes its foam at uFoamCol * (sun + sky dome) — several
       * radiance units on a sea that sits at one to four. Driving these off
       * SUN.horizonHaze alone landed them near 0.75, so the ship's "foam" was
       * DARKER than the water it was painted onto and the wake vanished. Scale
       * with the sun so the ribbon lives on the same ladder as the sea's own.
       *
       * sprayIM and roostIM used to be hard-coded constants that were never
       * re-driven at all: move the sun in the UI and the rooster tail stayed on
       * a fixed midday blue-white. They are on the same block now. */
      const foamK = 1.35 + 0.34 * SUN.intensity;
      _foamC.copy(SUN.horizonHaze).lerp(PALETTE.foam, 0.72).multiplyScalar(foamK);
      wakeMesh.material.color.copy(_foamC);
      roostIM.material.color.copy(_foamC).multiplyScalar(0.90);
      for (const b of bowSheets) {
        b.mesh.material.color.copy(SUN.horizonHaze).lerp(PALETTE.foam, 0.80).multiplyScalar(foamK * 0.85);
      }
      // backlit spray is luminous and warmer than the sheet it comes off
      _foamC.copy(SUN.colour).lerp(PALETTE.foam, 0.62).multiplyScalar(0.16 * SUN.intensity + 0.5);
      sprayIM.material.color.copy(_foamC);
    },
  };
}
