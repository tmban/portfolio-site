// Build-time clearance and assembly assertions.
//
// WHY THESE LIVE IN src AND NOT ONLY IN tools/check.js
// ---------------------------------------------------------------------------
// The AA tier asks for every joined or moving part to have its clearance solved
// algebraically and asserted AT BUILD TIME. The difference is not pedantry:
//
//   * A check-suite assertion runs when somebody remembers to run the suite. A
//     build-time one runs every single time the page loads, including the run
//     that produced the render being looked at.
//   * A check-suite assertion measures the geometry AFTERWARDS, so it can only
//     see the consequence. This sees the SOLVE - the actual number the geometry
//     was built from - so the failure names the parameter rather than the
//     symptom. "spf.lid clears the table by -3.2 mm over its swing" points at
//     the lift solve; "the SPF is 3 mm lower than expected" does not.
//   * Several of these clearances are solved by a loop over a motion path. The
//     number only exists during the build. Once the mesh is made it is gone.
//
// Every registered clearance is also exposed to the harness, so the suite can
// assert that the LIST ITSELF is populated. An assertion framework nobody calls
// is the same as no framework, and that failure mode is invisible from inside.

const CLEARANCES = [];

let strict = true;

// Register a solved clearance. `actual` and `min` are millimetres.
//
// Throwing is deliberate. A clearance violation means two parts interpenetrate
// or a mechanism drives through the table, and there is no useful render on the
// far side of that - a scene that quietly builds wrong is exactly how the gaps
// in the first pass survived review.
export function clearance(name, actual, min, note) {
  const rec = { name, actual, min, slack: actual - min, note: note || '', kind: 'clearance' };
  CLEARANCES.push(rec);
  if (strict && actual < min - 1e-6) {
    throw new Error(
      `[clearance] ${name}: ${actual.toFixed(3)} mm against a required ${min.toFixed(3)} mm`
      + ` (short by ${(min - actual).toFixed(3)} mm)${note ? '. ' + note : ''}`
    );
  }
  return actual;
}

// Register a solved fit: two numbers that must agree, rather than one that must
// exceed another. Used where a part is SIZED from another part rather than
// spaced from it - a cap that has to match the neck it grips, a carton that has
// to match the product it holds.
export function fits(name, actual, expected, tol, note) {
  const rec = {
    name, actual, min: expected - tol, expected, tol,
    slack: tol - Math.abs(actual - expected), note: note || '', kind: 'fit',
  };
  CLEARANCES.push(rec);
  if (strict && Math.abs(actual - expected) > tol + 1e-6) {
    throw new Error(
      `[fit] ${name}: ${actual.toFixed(3)} mm against an expected ${expected.toFixed(3)} mm`
      + ` +/- ${tol} (off by ${Math.abs(actual - expected).toFixed(3)} mm)${note ? '. ' + note : ''}`
    );
  }
  return actual;
}

// Solve a clearance over a whole MOTION PATH rather than at its end poses.
//
// This is the one that keeps being needed. The SPF's lid dipped 3.2 mm through
// the table in the middle of its swing while both end poses sat perfectly on it,
// because tilt and hinge share an axis so their contributions compound somewhere
// in between. A two-pose check cannot see that; only sampling the path can.
export function overPath(name, samples, fn, min, note) {
  let worst = Infinity, at = 0;
  for (let i = 0; i <= samples; i++) {
    const k = i / samples;
    const v = fn(k);
    if (v < worst) { worst = v; at = k; }
  }
  clearance(name, worst, min, `${note ? note + '. ' : ''}worst at t=${at.toFixed(2)} of the path`);
  return worst;
}

export function allClearances() {
  return CLEARANCES.map((c) => ({ ...c }));
}

// Used only by the gate render, which rebuilds the scene with mechanisms parked
// and has no business throwing on a pose it never shows.
export function setStrict(on) { strict = on; }
