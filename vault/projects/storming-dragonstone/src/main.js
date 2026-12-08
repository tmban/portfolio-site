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
renderer.setPixelRatio(Math.min(devicePixelRatio || 1, HEADLESS ? 1 : 1.75));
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

async function loadModules() {
  for (const [name, path] of MODULES) {
    if (ONLY && ONLY !== name && !['sky', 'postfx'].includes(name)) continue;
    setStatus('BUILDING ' + name.toUpperCase());
    try {
      const mod = await import(/* @vite-ignore */ path);
      if (!mod.build) throw new Error('module exports no build()');
      const res = await mod.build(ctx);
      if (res) {
        if (res.object3D) { res.object3D.name = name; scene.add(res.object3D); }
        if (res.api) ctx.api[name] = res.api;
        loaded[name] = res;
      }
      // sky publishes the environment map the moment it is ready
      if (name === 'sky' && ctx.envMap) scene.environment = ctx.envMap;
    } catch (e) {
      // keep the stack in the failure string itself — the headless harness only
      // forwards console TEXT, so an Error object alone loses the one thing that
      // actually locates the bug
      const where = (e && e.stack ? String(e.stack).split('\n').slice(0, 4).join(' | ') : '');
      failures.push(name + ': ' + (e && e.message ? e.message : e) + (where ? '\n    at ' + where : ''));
      console.error('[module ' + name + '] ' + (e && e.stack ? e.stack : e));
    }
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
  bow:      { pos: [-12.5, 2.4, -22], tgt: [1.5, 11, -420],  fov: 40, sun: 0.26, sea: 0.70, drift: [0.5, 0.6, -0.9] },
  deck:     { pos: [0.15, 4.5, 10.5], tgt: [0.2, 4.6, -70],  fov: 48, sun: 0.30, sea: 0.62, drift: [0.15, 0.2, -0.3] },
  dragonpass: { pos: [188, 196, -404], tgt: [40, 150, -772], fov: 38, sun: 0.34, sea: 0.55, drift: [-1.8, 0.3, -1.2] },
  castle:   { pos: [286, 44, -388],   tgt: [34, 132, -762],  fov: 40, sun: 0.24, sea: 0.72, drift: [-1.4, 0.25, -1.5] },
  fleet:    { pos: [-214, 58, 336],   tgt: [14, 26, -640],   fov: 30, sun: 0.36, sea: 0.58, drift: [1.6, 0.15, -1.9] },
};
const SHOT_NAMES = Object.keys(SHOTS);
let activeShot = 'approach';
let shotT = 0;

function applyShot(name, instant = true) {
  const s = SHOTS[name];
  if (!s) return;
  activeShot = name; shotT = 0;
  PARAMS.sunT = s.sun; PARAMS.sea = s.sea;
  solveSun();
  camera.fov = s.fov; camera.updateProjectionMatrix();
  if (instant) {
    camera.position.set(s.pos[0], s.pos[1], s.pos[2]);
    controls.target.set(s.tgt[0], s.tgt[1], s.tgt[2]);
    controls.update();
  }
  const sl = document.getElementById('sSun'); if (sl) { sl.value = s.sun; document.getElementById('vSun').textContent = s.sun.toFixed(2); }
  const sq = document.getElementById('sSea'); if (sq) { sq.value = s.sea; document.getElementById('vSea').textContent = s.sea.toFixed(2); }
  [...document.querySelectorAll('#shotRow button')].forEach((b) => b.classList.toggle('on', b.dataset.shot === name));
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
  }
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
  }
}

/* ------------------------------------------------------------------ */
/* interactive loop                                                     */
/* ------------------------------------------------------------------ */
const clock = new THREE.Clock();
function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 1 / 20);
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
function buildUI() {
  const row = document.getElementById('shotRow');
  if (row) {
    row.innerHTML = SHOT_NAMES.map((n, i) =>
      `<button class="tg${n === activeShot ? ' on' : ''}" data-shot="${n}">${(i + 1)} ${n.toUpperCase()}</button>`).join('');
    row.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) applyShot(b.dataset.shot); });
  }
  const slide = (id, valId, key, fmt = (v) => v.toFixed(2)) => {
    const el = document.getElementById(id); if (!el) return;
    el.addEventListener('input', () => {
      PARAMS[key] = parseFloat(el.value);
      document.getElementById(valId).textContent = fmt(PARAMS[key]);
      if (key === 'sunT') { solveSun(); if (loaded.sky && loaded.sky.api && loaded.sky.api.refresh) loaded.sky.api.refresh(); }
    });
  };
  slide('sSea', 'vSea', 'sea'); slide('sSun', 'vSun', 'sunT'); slide('sExp', 'vExp', 'exposure');
  slide('sSunG', 'vSunG', 'sunGain', (v) => v.toFixed(1));

  document.querySelectorAll('button.tg[data-t]').forEach((b) => {
    b.addEventListener('click', () => {
      const t = b.dataset.t;
      if (t === 'cinema') { PARAMS.cinema = !PARAMS.cinema; document.body.classList.toggle('cinema', PARAMS.cinema); b.classList.toggle('on', PARAMS.cinema); return; }
      PARAMS.show[t] = !PARAMS.show[t];
      b.classList.toggle('on', PARAMS.show[t]);
    });
  });
  document.querySelectorAll('button.tg[data-q]').forEach((b) => {
    b.addEventListener('click', () => {
      PARAMS.quality = b.dataset.q;
      ctx.quality = q();
      document.querySelectorAll('button.tg[data-q]').forEach((o) => o.classList.toggle('on', o === b));
      sunLight.shadow.mapSize.set(q().shadowMap, q().shadowMap);
      if (sunLight.shadow.map) { sunLight.shadow.map.dispose(); sunLight.shadow.map = null; }
      setAnisotropy(Math.min(q().aniso, renderer.capabilities.getMaxAnisotropy()));
      for (const n of Object.keys(loaded)) if (loaded[n].setQuality) try { loaded[n].setQuality(q()); } catch (e) { console.warn(e); }
    });
  });
  addEventListener('keydown', (e) => {
    const i = parseInt(e.key, 10);
    if (i >= 1 && i <= SHOT_NAMES.length) applyShot(SHOT_NAMES[i - 1]);
    if (e.key.toLowerCase() === 'c') { PARAMS.cinema = !PARAMS.cinema; document.body.classList.toggle('cinema', PARAMS.cinema); }
  });
  addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
    for (const n of Object.keys(loaded)) if (loaded[n].resize) try { loaded[n].resize(innerWidth, innerHeight); } catch (e) { console.warn(e); }
  });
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
};

/* ------------------------------------------------------------------ */
/* boot                                                                 */
/* ------------------------------------------------------------------ */
(async function boot() {
  try {
    buildUI();
    await loadModules();
    setStatus('COMPOSITING');
    applyShot('approach', true);
    updateLighting();
    // prime: run a second of sim so nothing is in its birth pose on frame one
    for (let i = 0; i < 60; i++) stepModules(1 / 60);
    // patch after priming, so lazily-created materials are caught too
    const tm = harmoniseToneMapping(scene);
    if (tm.length) console.info('tone-mapping harmonised on ' + tm.length + ' custom shader(s)');
    drawFrame();
    if (failures.length) {
      console.warn('modules failed:\n' + failures.join('\n'));
      const el = document.getElementById('err');
      if (el && !HEADLESS) { el.style.display = 'block'; el.textContent = 'MODULES FAILED\n' + failures.join('\n'); }
    }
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
