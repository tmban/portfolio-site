/**
 * Storming Dragonstone — orchestrator.
 *
 * main.js owns: renderer, camera, the shot director, the frame loop and the
 * window.VV harness contract. It owns NO art. Every visual element lives in a
 * module under src/world, src/props, src/chars or src/fx, and each module is
 * loaded defensively — one broken module must never black out the scene.
 *
 * MODULE CONTRACT
 *   export async function build(ctx) => {
 *     object3D?: THREE.Object3D   // added to the scene for you
 *     update?:   (dt, t) => void  // called every frame, dt seconds
 *     api?:      object           // published on ctx.api[<name>] for other modules
 *     resize?:   (w, h) => void
 *   }
 * ctx gives you: THREE, scene, camera, renderer, sun, params, layout, palette,
 * quality, api, envMap (may be null until sky builds), and rng.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { PARAMS, LAYOUT, PALETTE, SUN, solveSun, q, QUALITY, clamp, lerp } from './core/params.js';
import { setAnisotropy, textureCount } from './core/textures.js';
import { rng } from './core/noise.js';
import { seaHeight } from './core/waves.js';

const HEADLESS = new URLSearchParams(location.search).has('headless');
if (HEADLESS) document.body.classList.add('shoot');
const ONLY = new URLSearchParams(location.search).get('only'); // debug: build one module

/* ------------------------------------------------------------------ */
/* renderer / scene / camera                                            */
/* ------------------------------------------------------------------ */
const app = document.getElementById('app');
const renderer = new THREE.WebGLRenderer({
  antialias: true,
  powerPreference: 'high-performance',
  stencil: false,
  logarithmicDepthBuffer: false,
});
const BASE_PR = Math.min(devicePixelRatio || 1, HEADLESS ? 1 : 1.75);
renderer.setPixelRatio(BASE_PR);
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = PARAMS.exposure;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.shadowMap.autoUpdate = true;
app.appendChild(renderer.domElement);
setAnisotropy(Math.min(q().aniso, renderer.capabilities.getMaxAnisotropy()));

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(32, innerWidth / innerHeight, 0.35, 40000);
camera.position.set(26, 8.5, 62);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.055;
controls.maxPolarAngle = Math.PI * 0.502;
controls.minDistance = 3;
controls.maxDistance = 2400;
controls.target.set(4, 22, -600);
if (HEADLESS) controls.enabled = false;

/* directional sun + its shadow rig */
const sunLight = new THREE.DirectionalLight(0xffffff, 3.0);
sunLight.castShadow = true;
sunLight.shadow.mapSize.set(q().shadowMap, q().shadowMap);
sunLight.shadow.bias = -0.00035;
sunLight.shadow.normalBias = 0.35;
sunLight.shadow.camera.near = 1;
sunLight.shadow.camera.far = 900;
const SH = 150;
Object.assign(sunLight.shadow.camera, { left: -SH, right: SH, top: SH, bottom: -SH });
sunLight.shadow.camera.updateProjectionMatrix();
scene.add(sunLight, sunLight.target);

/* sky bounce + a cold fill from the sea */
const hemi = new THREE.HemisphereLight(0x9fb6c8, 0x14201f, 1.0);
scene.add(hemi);

/* ------------------------------------------------------------------ */
/* context handed to every module                                       */
/* ------------------------------------------------------------------ */
const ctx = {
  THREE, scene, camera, renderer, controls,
  sun: SUN, sunLight, hemi,
  params: PARAMS, layout: LAYOUT, palette: PALETTE,
  quality: q(), QUALITY,
  api: {},
  envMap: null,
  rng,
  seaHeight,
  registered: [],
};

/* ------------------------------------------------------------------ */
/* defensive module loader                                              */
/* ------------------------------------------------------------------ */
const MODULES = [
  ['sky',     './world/sky.js'],
  ['ocean',   './world/ocean.js'],
  ['island',  './world/island.js'],
  ['castle',  './world/castle.js'],
  ['ship',    './props/ship.js'],
  ['fleet',   './props/fleet.js'],
  ['crew',    './chars/crew.js'],
  ['dragons', './chars/dragons.js'],
  ['atmos',   './fx/atmos.js'],
  ['postfx',  './fx/postfx.js'],
];

const loaded = {};
const failures = [];
const setStatus = (s) => { const el = document.getElementById('loadSt'); if (el) el.textContent = s; };
/* Loader progress (2026-12-10). Weights are measured build seconds per module
   on an M6 laptop, so the bar moves at the rate the wait actually passes; the
   last 16% is the shader compile and the first composited frame. */
const BUILD_W = { sky: 0.1, ocean: 0.4, island: 1.9, castle: 1.7, ship: 1.3, fleet: 2.0, crew: 0.8, dragons: 4.3, atmos: 0.3, postfx: 0.05 };
const BUILD_TOTAL = Object.values(BUILD_W).reduce((a, b) => a + b, 0) / 0.84;
let buildDone = 0;
const setProgress = (f) => {
  const k = Math.min(1, Math.max(0, f));
  const el = document.getElementById('loadBar'); if (el) el.style.transform = 'scaleX(' + k.toFixed(3) + ')';
  const pc = document.getElementById('loadPct'); if (pc) pc.textContent = Math.round(k * 100) + '%';
};

/* Load timings in ms from module start, on window.VV.timings. Measured
   2026-12-10 on an M6 before this pass: 16 s of module builds, then 23 s
   compiling 95 programs one after another inside the first frame. */
const T0 = performance.now();
const timings = {};
const mark = (k) => { timings[k] = Math.round(performance.now() - T0); };

/* Each module's programs go to the driver as soon as that module is built.
   With KHR_parallel_shader_compile the GPU process compiles them on its own
   threads while the CPU builds the next module, and nothing waits on them
   until COMPOSITING. Harmonise first: patching a shader after its program
   exists would compile the same material twice. */
const compiling = [];
/* The frame renders into postfx's half-float target, and three keys programs
   on the bound target: canvas means sRGB output plus tone mapping, any other
   target means linear and none. Compiling against the canvas built a second,
   unused set (155 programs instead of 95) and left the real set for frame
   one, so a 1x1 linear target stands in for postfx's while compiling. */
const compileRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
function precompile(root) {
  if (new URLSearchParams(location.search).has('noprecompile')) return;
  const prev = renderer.getRenderTarget();
  try {
    harmoniseToneMapping(root);
    renderer.setRenderTarget(compileRT);
    compiling.push(renderer.compileAsync(root, camera, scene).catch((e) => console.warn('[precompile]', e)));
  } catch (e) { console.warn('[precompile]', e); }
  finally { renderer.setRenderTarget(prev); }
}

async function loadModules() {
  for (const [name, path] of MODULES) {
    if (ONLY && ONLY !== name && !['sky', 'postfx'].includes(name)) continue;
    setStatus('BUILDING ' + name.toUpperCase());
    setProgress(buildDone / BUILD_TOTAL);
    try {
      const mod = await import(/* @vite-ignore */ path);
      if (!mod.build) throw new Error('module exports no build()');
      const res = await mod.build(ctx);
      // sky publishes the environment map the moment it is ready; set it
      // before precompiling, since it changes every PBR program's defines
      if (name === 'sky' && ctx.envMap) scene.environment = ctx.envMap;
      if (res) {
        if (res.object3D) { res.object3D.name = name; scene.add(res.object3D); precompile(res.object3D); }
        if (res.api) ctx.api[name] = res.api;
        loaded[name] = res;
      }
      mark('built_' + name);
    } catch (e) {
      // keep the stack in the failure string itself — the headless harness only
      // forwards console TEXT, so an Error object alone loses the one thing that
      // actually locates the bug
      const where = (e && e.stack ? String(e.stack).split('\n').slice(0, 4).join(' | ') : '');
      failures.push(name + ': ' + (e && e.message ? e.message : e) + (where ? '\n    at ' + where : ''));
      console.error('[module ' + name + '] ' + (e && e.stack ? e.stack : e));
    }
    buildDone += BUILD_W[name] || 0.2;
    setProgress(buildDone / BUILD_TOTAL);
    await new Promise((r) => setTimeout(r, 0)); // let the loader repaint
  }
}

/* ------------------------------------------------------------------ */
/* tone-mapping harmonisation                                           */
/* ------------------------------------------------------------------ */
/**
 * A plain ShaderMaterial that writes gl_FragColor itself does NOT get tone
 * mapping or output encoding applied — three only injects the *call* for its
 * built-in materials. The function and the toneMappingExposure uniform are
 * already compiled into every program (WebGLProgram adds TONE_MAPPING +
 * tonemapping_pars_fragment whenever material.toneMapped is true, and the
 * renderer uploads the exposure for all programs), so the shader has the tools
 * and simply never reaches for them.
 *
 * Left alone, the custom sky/ocean/wake shaders bypass ACES entirely: they clip
 * to white and no exposure change can pull them back, while the PBR materials
 * beside them tone-map normally. That mismatch is what crushes the subject to
 * black and blows the sky out.
 *
 * We walk the live scene graph and append the two missing includes. Passes that
 * render to a target — the sky-view LUT, the cloud buffer, the PMREM env — are
 * never in the scene graph, so they correctly stay linear HDR.
 */
const TM_INCLUDES = '\n  #include <tonemapping_fragment>\n  #include <colorspace_fragment>\n';

function harmoniseToneMapping(root) {
  const patched = [];
  root.traverse((o) => {
    const mats = Array.isArray(o.material) ? o.material : (o.material ? [o.material] : []);
    for (const m of mats) {
      if (!m || !m.isShaderMaterial || m.isRawShaderMaterial) continue;
      if (m.userData && m.userData.__tmPatched) continue;
      if (!m.fragmentShader || m.fragmentShader.includes('tonemapping_fragment')) continue;
      const src = m.fragmentShader;
      const close = src.lastIndexOf('}');           // main()'s closing brace
      if (close < 0) continue;
      m.fragmentShader = src.slice(0, close) + TM_INCLUDES + src.slice(close);
      m.userData = m.userData || {};
      m.userData.__tmPatched = true;
      m.needsUpdate = true;
      patched.push(m.name || o.name || 'shader');
    }
  });
  return patched;
}

/* ------------------------------------------------------------------ */
/* shot director                                                        */
/* ------------------------------------------------------------------ */
const SHOTS = {
  // The hero ship was being cropped off the bottom-left corner of the money
  // shot: the target sat at y 26 to frame the castle, which tilted the lens up
  // and pushed the only foreground object out of frame. Pull back, drop the aim,
  // and swing left so the ship reads as a foreground anchor on the right third
  // with the island behind it, rather than the island filling frame alone.
  approach: { pos: [-34, 13, 86],     tgt: [10, 12, -700],   fov: 36, sun: 0.30, sea: 0.62, drift: [0.9, 0.25, -1.6] },
  // ride: the lens is carried by the hull (2026-12-10). Fixed in world space at
  // y 4.5 it sat inside the sail on a crest and under the boards in a trough,
  // because the hull heaves +/-3.9 m. pos/tgt still give the view direction;
  // the lens itself starts h metres above the deck at ship-space (x, z).
  deck:     { pos: [0.15, 4.5, 10.5], tgt: [0.2, 4.6, -70],  fov: 48, sun: 0.30, sea: 0.62, drift: [0.15, 0.2, -0.3],
              ride: { x: 0.15, z: 10.5, h: 1.7 } },
  /* 2026-12-11 (Thomas): the old castle shot was nearly the dragonpass frame,
     so dragonpass IS the castle view now and the old one is gone, with bow.
     dragon rides one of the three animals the way deck rides the hull: the lens
     sits over its back (local offset in the dragon's own frame) and turns with
     its heading, so you look where it flies; the horizon stays level. */
  castle:   { pos: [188, 196, -404], tgt: [40, 150, -772], fov: 38, sun: 0.34, sea: 0.55, drift: [-1.8, 0.3, -1.2] },
  dragon:   { pos: [0, 0, 0], tgt: [0, 0, -1], fov: 58, sun: 0.30, sea: 0.62,
              // malvarax, the 41 m animal. Raycast in its frame: the back's surface is
              // 3.3-3.5 m up from z -2.5 to -5 and the neck ridge climbs to 5.3 m by
              // z -8. The first seat (3.0 m) was INSIDE the body, where the hide's
              // back faces cull and the whole animal vanished. 5.0 m is ~1.5 m over
              // the back, a rider's eye, just aft of the wing roots.
              ride: { dragon: 1, local: [0, 6.4, 0.6], look: 120, drop: 0.10 } },
  fleet:    { pos: [-214, 58, 336],   tgt: [14, 26, -640],   fov: 30, sun: 0.36, sea: 0.58, drift: [1.6, 0.15, -1.9] },
};
const SHOT_NAMES = Object.keys(SHOTS);
let activeShot = 'approach';
let userTime = false;      // set once the visitor picks a time of day (see syncTimeUI)
let shotT = 0;

/* Shots are framed for a 16:9 screen with a fixed vertical field of view, so
   a portrait phone kept the height and lost the sides: the hero ship on the
   right third went out of frame. Below 3:2 the vertical FOV opens by the
   square root of the lost width, about halfway to holding the horizontal
   framing. 3:2 and wider (laptops, desktops, the stills harness) unchanged. */
function fitFov(fov, aspect) {
  const k = Math.max(1, 1.5 / Math.max(aspect, 0.2));
  if (k === 1) return fov;
  const t = Math.tan(THREE.MathUtils.degToRad(fov * 0.5)) * Math.sqrt(k);
  return THREE.MathUtils.radToDeg(2 * Math.atan(t));
}

function applyShot(name, instant = true) {
  const s = SHOTS[name];
  if (!s) return;
  activeShot = name; shotT = 0;
  let rideSeed = null;
  // each view carries its own art-directed time until the visitor picks one
  if (!userTime) PARAMS.sunT = s.sun;
  PARAMS.sea = s.sea;
  solveSun();
  camera.fov = fitFov(s.fov, camera.aspect); camera.updateProjectionMatrix();
  if (instant) {
    camera.position.set(s.pos[0], s.pos[1], s.pos[2]);
    controls.target.set(s.tgt[0], s.tgt[1], s.tgt[2]);
    const ship = loaded.ship && loaded.ship.api;
    if (s.ride && s.ride.dragon === undefined && ship && ship.eyePoint) {
      const p = ship.eyePoint(s.ride.x, s.ride.z, s.ride.h, new THREE.Vector3());
      controls.target.sub(camera.position).add(p);
      camera.position.copy(p);
    }
    if (s.ride && s.ride.dragon !== undefined) {
      const D = dragonRoot(s.ride.dragon);
      if (D) {
        D.updateWorldMatrix(true, false);
        const p = dragonSeat(D, s.ride, new THREE.Vector3());
        const yaw = D.rotation.y;
        camera.position.copy(p);
        controls.target.set(p.x - Math.sin(yaw) * s.ride.look, p.y - s.ride.look * s.ride.drop, p.z - Math.cos(yaw) * s.ride.look);
        // seed the ride with the seat the lens was just placed on: starting it
        // empty made the next frame only record a reference, so the frame's own
        // motion (or a whole jump, on a scrub of PARAMS.time) was left behind
        rideSeed = { p: p.clone(), yaw };
      }
    }
    controls.update();
  }
  rideRef = rideSeed ? rideSeed.p : null; rideYaw = rideSeed ? rideSeed.yaw : null;
  syncTimeUI();
  [...document.querySelectorAll('#viewRow button')].forEach((b) => {
    b.classList.toggle('on', b.dataset.view === name);
    b.setAttribute('aria-pressed', String(b.dataset.view === name));
  });
}

/* ------------------------------------------------------------------ */
/* per-frame                                                            */
/* ------------------------------------------------------------------ */
const _sunTarget = new THREE.Vector3();

function updateLighting() {
  solveSun();
  const anchor = LAYOUT.island.centre;
  sunLight.position.copy(SUN.dir).multiplyScalar(620).add(_sunTarget.set(0, 0, -180));
  sunLight.target.position.set(0, 0, -180);
  sunLight.target.updateMatrixWorld();
  sunLight.color.copy(SUN.colour);
  sunLight.intensity = SUN.intensity;
  hemi.color.copy(SUN.zenith).multiplyScalar(2.1);
  hemi.groundColor.setRGB(0.05, 0.09, 0.10);
  hemi.intensity = SUN.ambientIntensity;
  renderer.toneMappingExposure = PARAMS.exposure;
  void anchor;
}

/** keep the shadow frustum tight around whatever we are actually looking at */
function updateShadowFrustum() {
  const d = controls.target.clone().sub(camera.position);
  const dist = clamp(d.length(), 30, 700);
  const focus = camera.position.clone().add(d.normalize().multiplyScalar(Math.min(dist, 240)));
  focus.y = 0;
  const ext = clamp(dist * 0.55, 60, 320);
  const c = sunLight.shadow.camera;
  c.left = -ext; c.right = ext; c.top = ext; c.bottom = -ext;
  c.far = ext * 5 + 400;
  c.updateProjectionMatrix();
  sunLight.position.copy(SUN.dir).multiplyScalar(ext * 3 + 200).add(focus);
  sunLight.target.position.copy(focus);
  sunLight.target.updateMatrixWorld();
}

function stepModules(dt) {
  PARAMS.time += dt;
  for (const name of Object.keys(loaded)) {
    const m = loaded[name];
    if (!m.update) continue;
    if (PARAMS.show[name] === false) continue;
    try { m.update(dt, PARAMS.time); } catch (e) { console.error('[update ' + name + ']', e); m.update = null; }
    if (name === 'ship' || name === 'dragons') rideCamera(name);
  }
}

/* A riding shot moves the lens and its orbit target by however far the deck
   point under it moved this frame. Translating both keeps the user's orbit
   intact (drag still works on deck) and the horizon level, while heave, surge
   and the slow pitch of the bow come through as they would to someone
   standing on the boards. */
let rideRef = null;
const _rideNow = new THREE.Vector3(), _rideOff = new THREE.Vector3(), _yAxis = new THREE.Vector3(0, 1, 0);
let rideYaw = null;
function dragonRoot(i) {
  const d = loaded.dragons && loaded.dragons.api && loaded.dragons.api.dragons;
  return d && d[i] ? d[i].root : null;
}
/* the rider's eye in the dragon's own frame: over the shoulders, forward of the
   wing roots, so the neck and head lead the frame and the wings beat at its edges */
function dragonSeat(root, ride, out) {
  return out.set(ride.local[0], ride.local[1], ride.local[2]).applyMatrix4(root.matrixWorld);
}
function rideCamera(module) {
  const s = SHOTS[activeShot];
  if (!s || !s.ride) { rideRef = null; rideYaw = null; return; }
  if (s.ride.dragon !== undefined) {
    if (module !== 'dragons') return;
    const D = dragonRoot(s.ride.dragon);
    if (!D) return;
    D.updateWorldMatrix(true, false);
    dragonSeat(D, s.ride, _rideNow);
    const yaw = D.rotation.y;
    if (rideRef) {
      // carry the lens and its target with the seat...
      const dx = _rideNow.x - rideRef.x, dy = _rideNow.y - rideRef.y, dz = _rideNow.z - rideRef.z;
      camera.position.x += dx; camera.position.y += dy; camera.position.z += dz;
      controls.target.x += dx; controls.target.y += dy; controls.target.z += dz;
      // ...and turn the view with the animal's heading, about the lens, so the
      // visitor keeps whatever look-around offset they dragged to. Yaw only:
      // following its bank and pitch as well would roll the horizon.
      const dyaw = Math.atan2(Math.sin(yaw - rideYaw), Math.cos(yaw - rideYaw));
      _rideOff.subVectors(controls.target, camera.position).applyAxisAngle(_yAxis, dyaw);
      controls.target.copy(camera.position).add(_rideOff);
    } else rideRef = new THREE.Vector3();
    rideRef.copy(_rideNow); rideYaw = yaw;
    return;
  }
  const ship = loaded.ship && loaded.ship.api;
  if (module !== 'ship' || !ship || !ship.eyePoint) { if (!ship) rideRef = null; return; }
  ship.eyePoint(s.ride.x, s.ride.z, s.ride.h, _rideNow);
  if (rideRef) {
    const dx = _rideNow.x - rideRef.x, dy = _rideNow.y - rideRef.y, dz = _rideNow.z - rideRef.z;
    camera.position.x += dx; camera.position.y += dy; camera.position.z += dz;
    controls.target.x += dx; controls.target.y += dy; controls.target.z += dz;
  } else rideRef = new THREE.Vector3();
  rideRef.copy(_rideNow);
}

function applyVisibility() {
  for (const name of Object.keys(loaded)) {
    const o = loaded[name].object3D;
    if (o && name in PARAMS.show) o.visible = PARAMS.show[name] !== false;
  }
}

function drawFrame() {
  updateLighting();
  updateShadowFrustum();
  applyVisibility();
  const post = loaded.postfx;
  if (post && post.api && post.api.composer && PARAMS.show.post !== false) post.api.composer.render();
  else renderer.render(scene, camera);
}

/* ------------------------------------------------------------------ */
/* stats                                                                */
/* ------------------------------------------------------------------ */
let fpsAcc = 0, fpsN = 0, fps = 0;
function updateStatsUI(dt) {
  fpsAcc += dt; fpsN++;
  if (fpsAcc > 0.5) { fps = fpsN / fpsAcc; fpsAcc = 0; fpsN = 0;
    const i = renderer.info;
    const set = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
    set('stTri', i.render.triangles.toLocaleString());
    set('stCalls', i.render.calls);
    set('stTex', i.memory.textures);
    set('stFps', fps.toFixed(0));
    set('stRes', Math.round(renderer.getPixelRatio() / BASE_PR * 100) + '% · ' + PARAMS.quality.toUpperCase());
  }
}

/* ------------------------------------------------------------------ */
/* interactive loop                                                     */
/* ------------------------------------------------------------------ */
/* ADAPTIVE RESOLUTION (2026-12-10). The scene runs from a phone to a desktop
   GPU, and a fixed preset is wrong on nearly all of them: HIGH ran at 2-4 fps
   on an M6 laptop. The governor watches the real frame time and steps the
   render resolution down when frames run past ~28 fps, back up when there is
   clear headroom, never below a 0.7 device pixel ratio. Steps are coarse and
   held for a while, because every step reallocates the post and cloud
   targets and that frame hitches. Off for the headless harness and ?fixedres. */
const GOV = {
  enabled: !HEADLESS && !new URLSearchParams(location.search).has('fixedres'),
  scale: 1, min: Math.min(1, 0.7 / BASE_PR), ema: 1 / 45, hold: 2.5, userTier: false, dropped: false, raised: false, good: 0, ceil: 1.0001, lastUp: false,
};
function resizeAll() {
  camera.aspect = innerWidth / innerHeight;
  if (SHOTS[activeShot]) camera.fov = fitFov(SHOTS[activeShot].fov, camera.aspect);
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  for (const n of Object.keys(loaded)) if (loaded[n].resize) try { loaded[n].resize(innerWidth, innerHeight); } catch (e) { console.warn(e); }
}
function setRenderScale(s) {
  GOV.scale = s;
  PARAMS.renderScale = s;
  renderer.setPixelRatio(Math.max(0.5, BASE_PR * s));
  resizeAll();
}
function applyQuality(name) {
  PARAMS.quality = name;
  ctx.quality = q();
  document.querySelectorAll('button.tg[data-q]').forEach((o) => o.classList.toggle('on', o.dataset.q === name));
  sunLight.shadow.mapSize.set(q().shadowMap, q().shadowMap);
  if (sunLight.shadow.map) { sunLight.shadow.map.dispose(); sunLight.shadow.map = null; }
  setAnisotropy(Math.min(q().aniso, renderer.capabilities.getMaxAnisotropy()));
  for (const n of Object.keys(loaded)) if (loaded[n].setQuality) try { loaded[n].setQuality(q()); } catch (e) { console.warn(e); }
  // a new tier starts at full resolution and the governor refits it
  GOV.ema = 1 / 45; GOV.hold = 3.0; GOV.ceil = 1.0001; GOV.lastUp = false;
  if (GOV.scale !== 1) setRenderScale(1);
}
function governor(raw) {
  if (!GOV.enabled || (document.hidden && !GOV.test)) return;
  // a tab coming back or a debugger pause is not a slow frame
  if (raw > 0.5) return;
  GOV.ema += (raw - GOV.ema) * 0.1;
  GOV.hold -= raw;
  if (GOV.hold > 0) return;
  // already at the lowest resolution and still under ~24 fps: drop one tier,
  // once, and only on a tier the page picked (never override a click or ?q=).
  // A tier change recompiles a few materials, so this is a one-off hitch.
  const autoTier = !GOV.userTier && !new URLSearchParams(location.search).has('q');
  /* ...and the mirror (2026-12-11): a device that started on LOW (any touch
     screen does, an iPad Pro included) and holds better than ~50 fps at full
     resolution for four seconds steps up to MED, once. raised and dropped are
     both one-way, so the most it can ever do is up once and back down once. */
  GOV.good = (PARAMS.quality === 'low' && GOV.scale >= 1 - 1e-3 && GOV.ema < 1 / 50) ? GOV.good + raw : 0;
  if (GOV.good > 4 && autoTier && !GOV.raised && !GOV.dropped) {
    GOV.raised = true; GOV.good = 0;
    applyQuality('med');
    return;
  }
  if (GOV.ema > 1 / 24 && GOV.scale <= GOV.min + 1e-3 && autoTier && !GOV.dropped
      && PARAMS.quality !== 'low') {
    GOV.dropped = true;
    applyQuality(PARAMS.quality === 'med' ? 'low' : 'med');
    return;
  }
  if (GOV.ema > 1 / 28 && GOV.scale > GOV.min + 1e-3) {
    // a step up that had to be taken back: that scale is too slow here, so
    // never climb to it again (or the governor ping-pongs, hitching each time)
    if (GOV.lastUp) GOV.ceil = GOV.scale * 0.999;
    GOV.lastUp = false;
    setRenderScale(Math.max(GOV.min, GOV.scale * 0.8));
    GOV.ema = 1 / 40; GOV.hold = 1.5;
  } else if (GOV.ema < 1 / 54 && GOV.scale < 1 - 1e-3 && Math.min(1, GOV.scale * 1.15) < GOV.ceil) {
    GOV.lastUp = true;
    setRenderScale(Math.min(1, GOV.scale * 1.15));
    GOV.hold = 4.0;
  }
}

const clock = new THREE.Clock();
function animate() {
  requestAnimationFrame(animate);
  const raw = clock.getDelta();
  governor(raw);
  const dt = Math.min(raw, 1 / 20);
  shotT += dt;
  // gentle director drift so nothing is ever a locked-off still
  const s = SHOTS[activeShot];
  if (s && s.drift && !HEADLESS) {
    const k = Math.sin(shotT * 0.055) * 0.5 + Math.sin(shotT * 0.021 + 1.7) * 0.5;
    camera.position.x += s.drift[0] * dt * 0.16 * k;
    camera.position.y += s.drift[1] * dt * 0.16 * k;
    camera.position.z += s.drift[2] * dt * 0.16 * k;
  }
  controls.update();
  stepModules(dt);
  drawFrame();
  updateStatsUI(dt);
}

/* ------------------------------------------------------------------ */
/* UI                                                                   */
/* ------------------------------------------------------------------ */
/* Time of day as a clock (2026-12-11, Thomas). PARAMS.sunT runs 0 at sunrise to
   1 at sunset (solveSun keeps the sun low and raking either way), shown here as
   06:00 to 18:00 in half hours. Each view keeps its own art-directed time until
   the visitor picks one; after that the picked time holds across views. */
const TIME_STEPS = 25;                       // 06:00 .. 18:00 every 30 min
const stepToT = (i) => i / (TIME_STEPS - 1);
const tToStep = (t) => Math.round(THREE.MathUtils.clamp(t, 0, 1) * (TIME_STEPS - 1));
const stepLabel = (i) => { const m = 360 + i * 30; return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };
function syncTimeUI() {
  const sel = document.getElementById('tSel');
  if (sel) sel.value = String(tToStep(PARAMS.sunT));
}
function setTimeStep(i) {
  i = THREE.MathUtils.clamp(i, 0, TIME_STEPS - 1);
  userTime = true;
  PARAMS.sunT = stepToT(i);
  solveSun();
  if (loaded.sky && loaded.sky.api && loaded.sky.api.refresh) loaded.sky.api.refresh();
  syncTimeUI();
}

function buildUI() {
  const row = document.getElementById('viewRow');
  if (row) {
    row.innerHTML = SHOT_NAMES.map((n, i) =>
      `<button class="gl${n === activeShot ? ' on' : ''}" data-view="${n}" aria-pressed="${n === activeShot}" aria-keyshortcuts="${i + 1}">${n}</button>`).join('');
    row.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) applyShot(b.dataset.view); });
  }
  const sel = document.getElementById('tSel');
  if (sel) {
    sel.innerHTML = Array.from({ length: TIME_STEPS }, (_, i) => `<option value="${i}">${stepLabel(i)}</option>`).join('');
    sel.addEventListener('change', () => setTimeStep(parseInt(sel.value, 10)));
  }
  const prev = document.getElementById('tPrev'), next = document.getElementById('tNext');
  if (prev) prev.addEventListener('click', () => setTimeStep(tToStep(PARAMS.sunT) - 1));
  if (next) next.addEventListener('click', () => setTimeStep(tToStep(PARAMS.sunT) + 1));
  syncTimeUI();
  // the page opens letterboxed; [C] hides the dock for a clean frame
  PARAMS.cinema = true;
  addEventListener('keydown', (e) => {
    if (e.target && e.target.tagName === 'SELECT') return;
    const i = parseInt(e.key, 10);
    if (i >= 1 && i <= SHOT_NAMES.length) applyShot(SHOT_NAMES[i - 1]);
    if (e.key.toLowerCase() === 'c') document.body.classList.toggle('hideui');
  });
  addEventListener('resize', resizeAll);
}

/* ------------------------------------------------------------------ */
/* harness contract                                                     */
/* ------------------------------------------------------------------ */
window.VV = {
  ready: false,
  error: null,
  shots: SHOT_NAMES,
  THREE, scene, camera, renderer, ctx, loaded, PARAMS,
  shot(name) { applyShot(name, true); },
  step(dt) { stepModules(dt); controls.update(); },
  draw() { drawFrame(); },
  stats() {
    const i = renderer.info;
    return { triangles: i.render.triangles, calls: i.render.calls, textures: i.memory.textures, geometries: i.memory.geometries, fps: Math.round(fps), failures };
  },
  failures,
  timings,
  gov: GOV,
  governor,
};

/* ------------------------------------------------------------------ */
/* boot                                                                 */
/* ------------------------------------------------------------------ */
(async function boot() {
  try {
    buildUI();
    await loadModules();
    mark('modules');
    setStatus('COMPILING SHADERS');
    setProgress(0.86);
    applyShot('approach', true);
    updateLighting();
    // prime: run a second of sim so nothing is in its birth pose on frame one
    for (let i = 0; i < 60; i++) stepModules(1 / 60);
    mark('primed');
    // patch after priming, so lazily-created materials are caught too
    const tm = harmoniseToneMapping(scene);
    if (tm.length) console.info('tone-mapping harmonised on ' + tm.length + ' custom shader(s)');
    // whatever priming created, then wait for every program still compiling
    precompile(scene);
    if (!new URLSearchParams(location.search).has('noprecompile')) await Promise.all(compiling);
    mark('compiled');
    timings.programsBefore = renderer.info.programs.length;
    setStatus('COMPOSITING');
    setProgress(0.92);
    await new Promise((r) => setTimeout(r, 0));
    // ?profile: time every draw of the first frame, to find which programs pay
    // the deferred driver compile that compileAsync does not reach
    const PROFILE = new URLSearchParams(location.search).has('profile');
    let rbd = null;
    if (PROFILE) {
      rbd = renderer.renderBufferDirect;
      const rows = (window.VV.profile = []);
      renderer.renderBufferDirect = function (cam, sc, geo, mat, obj, grp) {
        const t = performance.now();
        rbd.call(this, cam, sc, geo, mat, obj, grp);
        const ms = performance.now() - t;
        let path = obj.name || obj.type; let p = obj.parent;
        while (p && !p.isScene) { if (p.name) path = p.name + '/' + path; p = p.parent; }
        rows.push({ ms: Math.round(ms), path, mat: mat.name || mat.type, target: renderer.getRenderTarget()?.texture?.name || 'screen' });
      };
    }
    drawFrame();
    if (rbd) renderer.renderBufferDirect = rbd;
    mark('firstFrame');
    timings.programsAfter = renderer.info.programs.length;
    if (PROFILE) window.VV.newPrograms = renderer.info.programs.slice(timings.programsBefore).map((p) => p.name + ' | ' + String(p.cacheKey).slice(0, 140));
    if (failures.length) {
      console.warn('modules failed:\n' + failures.join('\n'));
      const el = document.getElementById('err');
      if (el && !HEADLESS) { el.style.display = 'block'; el.textContent = 'MODULES FAILED\n' + failures.join('\n'); }
    }
    setProgress(1);
    document.getElementById('loader').classList.add('done');
    window.VV.ready = true;
    if (!HEADLESS) animate();
  } catch (e) {
    window.VV.error = (e && e.stack) || String(e);
    const el = document.getElementById('err');
    if (el) { el.style.display = 'block'; el.textContent = window.VV.error; }
    document.getElementById('loader').classList.add('done');
    console.error(e);
  }
})();

export { ctx, scene, camera, renderer };
