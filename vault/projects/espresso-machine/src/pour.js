// The shot: two streams from the spouts into the cup, and the cup filling.
//
// THE POUR IS AN ARC, NOT A ROD. This is the banked technique from the Kilbride
// film and it is the single thing that decides whether a pour reads: rebuild a
// TubeGeometry each frame along a bezier that starts at the spout tip, whose
// control point continues the spout's own direction, and whose end is the
// impact point - gravity bends it. A straight cylinder always reads as a wire,
// however good the material on it is.
//
// Not a fluid sim and not claiming to be. What it does claim: the stream leaves
// where the coffee actually leaves, it lands where the surface actually is, it
// thins as the shot ends the way a real one does, and the cup fills to a level
// the same code reads back.

import * as THREE from 'three';
import { M, mm } from './params.js';

export function buildPour(mats, q) {
  const group = new THREE.Group();
  group.name = 'pour';
  group.renderOrder = 1;

  const SEG = Math.max(18, q.seg >> 1);
  const RAD = Math.max(6, q.seg >> 2);

  // Seeded with a real (if degenerate) geometry rather than a bare
  // BufferGeometry. An empty one has no position attribute, and every routine
  // that counts triangles off the scene graph then dies on
  // `getAttribute('position').count` - which is what took out the whole build
  // report on the first run, three frames away from the actual cause.
  const seedGeo = () => new THREE.BufferGeometry()
    .setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0], 3));

  const streams = [0, 1].map((i) => {
    const m = new THREE.Mesh(seedGeo(), mats.stream);
    m.name = `stream${i}`;
    m.castShadow = false;          // a 2 mm stream casting a shadow map texel
    m.receiveShadow = false;       // reads as a black bar, not as liquid
    m.visible = false;
    group.add(m);
    return m;
  });

  // Impact disturbance: a small ring of ripple on the crema where the stream
  // lands. Cheap, and without it the stream and the surface read as two separate
  // objects that happen to touch.
  const splash = new THREE.Mesh(
    new THREE.RingGeometry(mm(2.0), mm(7.0), 24),
    mats.crema.clone());
  splash.rotation.x = -Math.PI / 2;
  splash.material.transparent = true;
  splash.material.opacity = 0;
  splash.name = 'splash';
  group.add(splash);

  let t = 0;                       // 0 = idle, 1 = shot complete
  let running = false;
  let wobble = 0;

  // Flow profile of a real shot: nothing for the pre-infusion, then first drops,
  // then a steady stream that thins toward the end as the puck gives up. A
  // constant-diameter stream for the whole pull is the second-most obvious tell
  // after a straight one.
  const flowAt = (x) => {
    if (x < 0.10) return 0;                        // pre-infusion, no flow
    if (x < 0.20) return (x - 0.10) / 0.10 * 0.55; // first drops
    if (x < 0.72) return 0.55 + (x - 0.20) / 0.52 * 0.45;
    return Math.max(0, 1.0 - (x - 0.72) / 0.28);   // thinning to a stop
  };

  // Volume is the integral of flow, so the cup fills at a rate that matches what
  // is visibly coming out of the spouts rather than on its own separate clock.
  const FILL_NORM = (() => {
    let a = 0;
    for (let i = 0; i < 400; i++) a += flowAt(i / 400) / 400;
    return a || 1;
  })();
  let filled = 0;

  function rebuild(spoutTipsWorld, surfaceWorldY, dt) {
    const f = flowAt(t);
    wobble += dt * 9.0;
    for (let i = 0; i < 2; i++) {
      const m = streams[i];
      if (f <= 0.001) { m.visible = false; continue; }
      m.visible = true;
      const from = spoutTipsWorld[i];
      const fall = Math.max(mm(2), from.y - surfaceWorldY);

      // Start at the spout tip. The control point CONTINUES the spout's own
      // direction (straight down, splayed by the spout angle), and the end is
      // the impact point. That is what makes gravity bend it: the curve leaves
      // along the spout and arrives vertical.
      const splay = (i === 0 ? -1 : 1) * M.spoutSplay;
      const p0 = from.clone();
      const p3 = new THREE.Vector3(
        from.x + Math.sin(splay) * fall * 0.42,
        surfaceWorldY,
        from.z + Math.sin(wobble * 0.35 + i) * mm(0.4));
      const p1 = p0.clone().add(new THREE.Vector3(
        Math.sin(splay) * fall * 0.30, -fall * 0.34, 0));
      const p2 = new THREE.Vector3(
        p3.x + Math.sin(splay) * fall * 0.06, p3.y + fall * 0.30, p3.z);
      const curve = new THREE.CubicBezierCurve3(p0, p1, p2, p3);

      // Radius tapers along the fall: a stream necks down as it accelerates,
      // which is real and is also what stops it reading as a tube.
      const r0 = mm(1.05 + 0.85 * f);
      const pts = [];
      for (let k = 0; k <= SEG; k++) {
        const u = k / SEG;
        const p = curve.getPoint(u);
        // Tiny sinusoidal wander, so it is not a machined curve.
        p.x += Math.sin(wobble + u * 5.0 + i * 2.1) * mm(0.16) * u;
        p.z += Math.cos(wobble * 0.8 + u * 4.2 + i) * mm(0.16) * u;
        pts.push(p);
      }
      const path = new THREE.CatmullRomCurve3(pts);
      const g = new THREE.TubeGeometry(path, SEG, r0, RAD, false);
      // Neck the far end down by scaling the ring radii after the fact: cheaper
      // than a custom sweep and the taper is what carries the read.
      const pos = g.getAttribute('position');
      for (let k = 0; k <= SEG; k++) {
        const u = k / SEG;
        const shrink = 1 - 0.42 * u;
        for (let j = 0; j <= RAD; j++) {
          const idx = k * (RAD + 1) + j;
          if (idx >= pos.count) break;
          const c = path.getPoint(u);
          pos.setXYZ(idx,
            c.x + (pos.getX(idx) - c.x) * shrink,
            c.y + (pos.getY(idx) - c.y) * shrink,
            c.z + (pos.getZ(idx) - c.z) * shrink);
        }
      }
      g.computeVertexNormals();
      m.geometry.dispose();
      m.geometry = g;
    }

    // Impact ripple, following the fill level.
    if (f > 0.02) {
      splash.visible = true;
      splash.position.set(spoutTipsWorld[0].x + mm(M.spoutX), surfaceWorldY + mm(0.4),
                          spoutTipsWorld[0].z);
      splash.material.opacity = 0.30 * f * (0.7 + 0.3 * Math.sin(wobble * 2.2));
      const s = 1 + 0.12 * Math.sin(wobble * 3.1);
      splash.scale.set(s, 1, s);
    } else {
      splash.visible = false;
    }
  }

  function update(dt, spoutTipsWorld, surfaceWorldY) {
    if (running) {
      t = Math.min(1, t + dt / M.brewSeconds);
      filled = Math.min(1, filled + (flowAt(t) / FILL_NORM) * (dt / M.brewSeconds));
      if (t >= 1) running = false;
    }
    if (t > 0 && t < 1) rebuild(spoutTipsWorld, surfaceWorldY, dt);
    else {
      for (const m of streams) m.visible = false;
      splash.visible = false;
    }
    return { t, fill: filled, flow: flowAt(t) };
  }

  return {
    group, update,
    start: () => { if (t >= 1) { t = 0; filled = 0; } running = true; },
    stop: () => { running = false; },
    reset: () => { running = false; t = 0; filled = 0; for (const m of streams) m.visible = false; splash.visible = false; },
    setProgress: (v) => {
      // For deterministic captures: jump straight to a point in the shot rather
      // than waiting for wall-clock. A capture must not depend on how long the
      // page has been up.
      t = Math.min(1, Math.max(0, v));
      let a = 0;
      for (let i = 0; i < 400; i++) { const x = i / 400; if (x <= t) a += flowAt(x) / 400; }
      filled = Math.min(1, a / FILL_NORM);
      running = false;
    },
    get t() { return t; },
    get fill() { return filled; },
    get running() { return running; },
    flowAt,
  };
}
