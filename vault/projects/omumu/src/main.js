// Boot, wiring and the frame loop.

import * as THREE from '../vendor/three.module.js';
import { loadCorpus } from './data.js';
import { Leitner } from './leitner.js';
import { PhraseIndex } from './phrases.js';
import { Conversation } from './dialogue.js';
import { Audio } from './audio.js';
import { buildVillage, buildStage } from './village.js';
import { buildVillager, buildPlayer } from './characters.js';
import { Input, PlayerController } from './player.js';
import { UI } from './ui.js';
import { Store } from './store.js';
import { WordShop } from './wordshop.js';
import { ZONES, ZONE_BY_ID, NPC_PLACEMENT, PLAYER, QUALITY, DAY, phaseForHour } from './config.js';

const bootMsg = document.getElementById('bootmsg');
const bootErr = document.getElementById('booterr');
const say = (t) => { if (bootMsg) bootMsg.textContent = t; };

async function boot() {
  say('reading the deck');
  const corpus = await loadCorpus();

  // Anything added since the export is layered on top of the shipped deck before
  // anything else touches it, so a word typed in last night is a first-class
  // card everywhere - journal, dialogue, Leitner - with no special casing.
  const store = new Store();
  await store.init();
  if (store.ready) {
    corpus.applyStore({ words: await store.allWords(), overrides: await store.allOverrides() });
  }

  const leitner = new Leitner(corpus);
  const index = new PhraseIndex(corpus);
  const audio = new Audio();
  // Clips added in game point at a Blob in IndexedDB rather than a file on disk.
  audio.blobResolver = async (id) => {
    const all = await store.allRecordings();
    const r = all.find((x) => x.id === id);
    return r ? r.blob : null;
  };

  // The village runs on the player's real local time, because a greeting that
  // matches the hour you are actually playing is the point.
  let phase = phaseForHour(new Date().getHours());
  index.time = phase.id;

  say('building the village');
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, QUALITY.maxPixelRatio));
  renderer.setSize(innerWidth, innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  document.body.append(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(46, innerWidth / innerHeight, 0.1, 400);
  const stage = buildStage(scene, renderer);
  const village = buildVillage(scene);

  say('waking the villagers');
  const player = buildPlayer(PLAYER.profile);
  scene.add(player.root);

  const npcs = corpus.npcs.map((n) => {
    const a = buildVillager(n, NPC_PLACEMENT[n.id]);
    scene.add(a.root);
    return a;
  });

  // Every figure is SAT on the floor by measurement, not by a typed height. The
  // rig is authored with its feet at y=0, and this proves it rather than
  // assuming it - two studio builds shipped products hovering over their own
  // contact shadows because a typed height was half of a dimension.
  const floorReport = [];
  const box = new THREE.Box3();
  for (const a of [player, ...npcs]) {
    a.root.updateWorldMatrix(true, true);
    // precise: true. The cheap form takes each geometry's LOCAL bounding box and
    // transforms its eight corners, and every limb here is authored with its
    // rows in root-space y while its mesh origin sits at the hip - so a stooped
    // elder's local box has corners a metre from the pivot that no real vertex
    // occupies. It over-reported this robe's depth by 33% and would have had the
    // rig lifted off the floor to clear a part that was never there.
    box.setFromObject(a.root, true);
    if (Math.abs(box.min.y) > 0.02) {
      a.root.position.y -= box.min.y;
      floorReport.push(`${a.name} lifted ${(-box.min.y).toFixed(3)} m onto the ground`);
    }
    floorReport.push(`${a.name}: ${(box.max.y - box.min.y).toFixed(3)} m tall, feet at ${box.min.y.toFixed(3)}`);
  }

  const input = new Input(renderer.domElement);
  const control = new PlayerController(player, camera, input);

  const ui = new UI(document.getElementById('ui'), {
    leitner, corpus, audio,
    onGrade: () => ui.setStats(),
  });
  ui.setStats();
  ui.setTime(phase);

  const shop = new WordShop(document.getElementById('ui'), {
    store, corpus, index, leitner, audio, ui,
    onChange: () => { ui.setStats(); if (ui.journalOpen) ui.renderJournal(); },
  });

  function setPhase(next) {
    if (!next || next === phase) return;
    phase = next;
    index.time = phase.id;
    stage.setPhase(phase);
    ui.setTime(phase);
  }

  // ---- interaction -------------------------------------------------------

  let convo = null;
  let convoActor = null;
  let nearest = null;

  function zoneAt(x, z) {
    for (const zn of ZONES) if (Math.hypot(x - zn.centre.x, z - zn.centre.z) <= zn.radius) return zn;
    return null;
  }

  function startConversation(actor) {
    audio.unlock();
    convoActor = actor;
    actor.setMode('talk');
    actor.lookAt = player.root.position;
    player.setMode('talk');
    player.lookAt = actor.root.position;
    control.focusOn(actor);
    input.enabled = false;
    const zone = ZONE_BY_ID[actor.zone] || null;
    convo = new Conversation({ npc: actor.profile, index, leitner, audio, zone, seed: actor.id + ':' + Math.floor(performance.now()) });
    // Warm the recordings this villager can actually reach, so the first line
    // is not preceded by a fetch.
    audio.prefetch(index.dialogue.filter((e) => e.clip));
    draw();
  }

  function endConversation() {
    if (convoActor) { convoActor.setMode('idle'); convoActor.lookAt = null; }
    player.setMode('idle'); player.lookAt = null;
    control.release();
    input.enabled = true;
    convo = null; convoActor = null;
    audio.stop();
    ui.hidePanel();
  }

  const handlers = {
    next: () => { convo.next(); draw(); },
    answer: (id) => {
      const r = convo.answer(id);
      if (r && !r.correct) {
        ui.toast(r.why ? `Not that one. ${r.why}` : 'Not that one.');
      } else if (r && r.correct) {
        ui.toast(`<b>${r.chosen.igbo}</b> box ${r.result.before} → ${r.result.after}`);
      }
      draw();
    },
    dontKnow: () => {
      const r = convo.dontKnow();
      if (r) ui.toast(`<b>${r.revealed.igbo}</b> is ${r.revealed.english}. Back to box 0.`);
      draw();
    },
    topic: (t) => { convo.chooseTopic(t); draw(); },
    leave: () => { convo.leave(); draw(); },
    abandon: () => { endConversation(); },
  };

  function draw() {
    if (!convo) return;
    if (convo.finished) { endConversation(); return; }
    ui.renderConversation(convo, handlers);
  }

  function interact() {
    if (!nearest) return;
    if (nearest.kind === 'npc') { startConversation(nearest.actor); return; }
    audio.unlock();
    input.enabled = false;
    const entry = corpus.get(nearest.item.igbo);
    if (!entry) return;
    ui.showNaming(entry, { onClose: () => { input.enabled = true; ui.hidePanel(); } });
  }

  // ---- touch stick -------------------------------------------------------

  if (matchMedia('(hover: none)').matches || 'ontouchstart' in window) {
    document.body.classList.add('touch');
    const stick = document.getElementById('stick');
    const nub = stick.querySelector('.nub');
    let id = null, cx = 0, cy = 0;
    stick.addEventListener('pointerdown', (e) => {
      id = e.pointerId; const r = stick.getBoundingClientRect();
      cx = r.left + r.width / 2; cy = r.top + r.height / 2;
      stick.setPointerCapture(id); input.stickActive = true;
    });
    stick.addEventListener('pointermove', (e) => {
      if (e.pointerId !== id) return;
      const dx = (e.clientX - cx) / 52, dy = (e.clientY - cy) / 52;
      const m = Math.min(1, Math.hypot(dx, dy));
      const a = Math.atan2(dy, dx);
      input.move.x = Math.cos(a) * m;
      input.move.y = -Math.sin(a) * m;
      nub.style.transform = `translate(${Math.cos(a) * m * 34}px, ${Math.sin(a) * m * 34}px)`;
    });
    const off = (e) => {
      if (e.pointerId !== id) return;
      id = null; input.stickActive = false;
      input.move.x = 0; input.move.y = 0;
      nub.style.transform = '';
    };
    stick.addEventListener('pointerup', off);
    stick.addEventListener('pointercancel', off);
  }

  // Declared above the listener that reads it. `const` at module scope is in the
  // temporal dead zone for anything running during evaluation, and the studio
  // log already has one build that died on exactly that ordering.
  const GREETING_HINT = {
    morning: 'Greet people with Ịbọlachi.',
    afternoon: 'Greet people with Ndewo.',
    evening: 'Greet people with Ndewo.',
    night: 'Greet people with Kachifo. They answer Kaobo.',
  };

  addEventListener('keydown', (e) => {
    if (e.code === 'Escape') {
      if (convo) endConversation();
      else if (shop.open) shop.close();
      return;
    }
    // A keystroke typed into the intake form must not also drive the village.
    if (e.target !== document.body) return;
    if (convo) return;
    if (e.code === 'KeyJ') ui.toggleJournal();
    if (e.code === 'KeyL') shop.toggle();
    if (e.code === 'KeyT') {
      // Cycle rather than wait for the sun. The village defaults to your real
      // local time; this is for practising a greeting the hour is not giving you.
      const i = DAY.phases.indexOf(phase);
      setPhase(DAY.phases[(i + 1) % DAY.phases.length]);
      ui.toast(`<b>${phase.label}.</b> ${GREETING_HINT[phase.id]}`);
    }
  });

  addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
  });

  // ---- loop --------------------------------------------------------------

  let last = performance.now();
  let currentZone = null;
  // When a capture drives the camera, the follow rig stands down. Without this
  // the next frame snaps straight back behind the player and every shot is the
  // same shot.
  let freeCam = null;

  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;

    stage.update(dt);

    if (freeCam) {
      camera.position.set(freeCam.pos[0], freeCam.pos[1], freeCam.pos[2]);
      camera.lookAt(freeCam.look[0], freeCam.look[1], freeCam.look[2]);
      // walkHold lets a capture freeze a figure mid-stride. Without it the
      // free camera drives every actor at speed 0 and the walk cycle a shot was
      // set up to show eases back to idle before the shutter opens.
      for (const a of npcs) a.update(dt, a.walkHold || 0);
      player.update(dt, player.walkHold || 0);
      renderer.render(scene, camera);
      return;
    }

    input.sample();
    if (input.takeInteract() && !convo) interact();
    control.update(dt, village.blockers);

    const p = player.root.position;

    // Nearest thing worth pressing E on. Villagers win ties against props,
    // because walking through a market to reach someone should not be blocked by
    // a basket of rice.
    nearest = null;
    let bestD = Infinity;
    for (const a of npcs) {
      const d = Math.hypot(a.root.position.x - p.x, a.root.position.z - p.z);
      a.lookAt = (!convo && d < PLAYER.noticeRange) ? p : (convo && a === convoActor ? p : null);
      if (d < PLAYER.talkRange && d < bestD) { bestD = d; nearest = { kind: 'npc', actor: a, d }; }
      a.update(dt, 0);
    }
    if (!nearest) {
      for (const it of village.interactables) {
        const d = Math.hypot(it.position.x - p.x, it.position.z - p.z);
        if (d < 2.4 && d < bestD) { bestD = d; nearest = { kind: 'name', item: it, d }; }
      }
    }

    if (!convo) {
      if (nearest && nearest.kind === 'npc') ui.setPrompt(`talk to ${nearest.actor.name}`, 'E');
      else if (nearest) ui.setPrompt('name this', 'E');
      else ui.setPrompt(null);
    } else ui.setPrompt(null);

    const z = zoneAt(p.x, p.z);
    if (z !== currentZone) { currentZone = z; ui.setZone(z); }

    renderer.render(scene, camera);
  }

  // ---- diagnostics -------------------------------------------------------

  // Clear ground north of the market, away from every zone, path and building.
  // Capture staging happens here so a figure shot is never obstructed by a stall
  // that happened to be standing where the origin is.
  const STAGE = new THREE.Vector3(0, 0, 46);

  // A pick helper and a corpus handle, exposed from day one. Every studio build
  // that skipped this paid for it: in a procedurally generated scene a mesh's
  // position tells you nothing, so reading add() calls cannot locate a feature.
  window.OMUMU = {
    THREE, scene, camera, renderer, player, npcs, village, corpus, leitner, index, audio,
    store, shop, stage,
    zones: ZONES,
    get timeOfDay() { return phase.id; },
    setTimeOfDay(id) { setPhase(DAY.phases.find((p) => p.id === id)); return phase.id; },
    get conversation() { return convo; },
    floorReport,
    pick(ndcX, ndcY) {
      const ray = new THREE.Raycaster();
      ray.setFromCamera(new THREE.Vector2(ndcX, ndcY), camera);
      return ray.intersectObjects(scene.children, true).slice(0, 4).map((h) => {
        const chain = [];
        for (let o = h.object; o; o = o.parent) if (o.name) chain.unshift(o.name);
        return { name: h.object.name || '(unnamed)', chain: chain.join(' / '), distance: +h.distance.toFixed(3), point: h.point.toArray().map((v) => +v.toFixed(3)) };
      });
    },
    // Prints the gate result for every villager. This is the requirement-3
    // evidence in one call.
    gateReport() {
      const out = {};
      for (const a of npcs) {
        const topics = index.topics(a.profile, 'mid').map((t) => t.topic);
        out[a.profile.name] = {
          profile: a.profile,
          topics,
          withheld: index.withheld(a.profile).map((w) => `${w.entry.igbo} (${w.reason})`),
        };
      }
      return out;
    },
    stats: () => leitner.stats(),

    // Every named mesh under a villager, with its own world size. An assertion
    // that NAMES the offending part and prints its numbers is worth ten that say
    // "something looks wrong" - the whole silhouette is generated, so nothing
    // can be located by reading add() calls.
    measure(id) {
      const a = id === 'player' ? player : npcs.find((n) => n.id === id);
      if (!a) throw new Error('no actor ' + id);
      a.root.updateWorldMatrix(true, true);
      const b = new THREE.Box3();
      const out = { name: a.name, spec: a.spec.height, parts: [] };
      b.setFromObject(a.root, true);
      out.overall = { w: +(b.max.x - b.min.x).toFixed(3), h: +(b.max.y - b.min.y).toFixed(3), d: +(b.max.z - b.min.z).toFixed(3), footY: +b.min.y.toFixed(3) };
      a.root.traverse((o) => {
        if (!o.isMesh || !o.name) return;
        b.setFromObject(o, true);
        out.parts.push({
          part: o.name,
          w: +(b.max.x - b.min.x).toFixed(3),
          h: +(b.max.y - b.min.y).toFixed(3),
          d: +(b.max.z - b.min.z).toFixed(3),
          y: [+b.min.y.toFixed(3), +b.max.y.toFixed(3)],
        });
      });
      return out;
    },

    // ---- capture hooks, used by tools/shoot.js -------------------------
    freeCam(pos, look) { freeCam = pos ? { pos, look } : null; },
    teleport(x, z, face = 0) {
      player.root.position.set(x, 0, z);
      player.facing = player.targetFacing = face;
      control.camPos.set(x - Math.sin(face) * 8.2, 4.6, z - Math.cos(face) * 8.2);
      control.yaw = face;
      control.placeCamera(1);
    },
    // Every villager in one row, facing camera, at true relative height. This is
    // the frame that answers "do eight profiles actually produce eight readable
    // figures" - which no in-world screenshot can, because they are never in
    // shot together.
    lineup() {
      camera.fov = 24; camera.updateProjectionMatrix();
      npcs.forEach((a, i) => {
        a.root.position.set(STAGE.x + (i - (npcs.length - 1) / 2) * 1.30, 0, STAGE.z);
        a.facing = a.targetFacing = Math.PI;
        a.lookAt = null;
        a.root.rotation.y = Math.PI;
      });
      player.root.position.set(STAGE.x, 0, STAGE.z + 14);
      freeCam = { pos: [STAGE.x, 0.95, STAGE.z - 12], look: [STAGE.x, 0.88, STAGE.z] };
    },
    // One figure alone on clear ground, WITH its camera. The stage position and
    // the camera position are set by the same call and the camera is derived
    // from the figure's own placement - the first version typed both and they
    // drifted apart the moment the stage moved, which is the same class of
    // failure as a typed prop position.
    //   dist   metres in front of the figure
    //   fov    degrees. 22 is a portrait lens; 46 at close range is a caricature
    //   aimAt  fraction of the figure's height the camera looks at
    solo(id, face = Math.PI, { dist = 6.4, fov = 46, aimAt = 0.52 } = {}) {
      npcs.forEach((a, i) => { a.root.position.set(300 + i * 4, 0, 300); a.lookAt = null; });
      player.root.position.set(300, 0, 340);
      const a = npcs.find((n) => n.id === id);
      if (!a) throw new Error('no villager ' + id);
      a.root.position.copy(STAGE);
      a.facing = a.targetFacing = face;
      a.root.rotation.y = face;
      camera.fov = fov;
      camera.updateProjectionMatrix();
      const h = a.height * aimAt;
      freeCam = { pos: [STAGE.x, h, STAGE.z - dist], look: [STAGE.x, h, STAGE.z] };
      return a;
    },
    talkTo(id) {
      const a = npcs.find((n) => n.id === id);
      if (!a) throw new Error('no villager ' + id);
      player.root.position.set(a.root.position.x + 1.6, 0, a.root.position.z + 1.6);
      startConversation(a);
      return a;
    },
    // Walk a conversation to a named beat without a human clicking through it.
    advance(steps = 20) {
      for (let i = 0; i < steps && convo && !convo.finished; i++) {
        const b = convo.current();
        if (b.kind === 'say') handlers.next();
        else if (b.kind === 'recall') handlers.answer(b.target.id);
        else break;
      }
      return convo ? convo.current().kind : 'ended';
    },
    // Skip past the opening beats to the mid-conversation topic menu, which is
    // the screen the profile gate is actually visible on.
    toMenu(steps = 12) {
      for (let i = 0; i < steps && convo && !convo.finished; i++) {
        const b = convo.current();
        if (b.kind === 'menu') {
          if (b.canLeave) return 'menu';
          handlers.topic('__skip');
        } else if (b.kind === 'say') handlers.next();
        else if (b.kind === 'recall') handlers.answer(b.target.id);
        else break;
      }
      return convo ? convo.current().kind : 'ended';
    },
    nameProp(igbo) {
      const it = village.interactables.find((i) => i.igbo === igbo);
      if (!it) throw new Error('no prop ' + igbo);
      player.root.position.set(it.position.x, 0, it.position.z + 1.4);
      nearest = { kind: 'name', item: it, d: 1.4 };
      interact();
    },
    openJournal(filter) { ui.filter = filter || ui.filter; if (!ui.journalOpen) ui.toggleJournal(); else ui.renderJournal(); },
    closeUI() { if (convo) endConversation(); ui.hidePanel(); if (ui.journalOpen) ui.toggleJournal(); },
    exportProgress: () => {
      const blob = new Blob([JSON.stringify(leitner.exportProgress(), null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'omumu-3d-progress.json';
      a.click();
    },
  };

  console.log('[Ọmụmụ 3D] ready.',
    `\n  deck: ${corpus.counts.total} words (${corpus.counts.lesson} lesson, ${corpus.counts.unverified} translated-unverified, ${corpus.counts.blocked} held on an open question), ${corpus.counts.withAudio} with a recording`,
    `\n  villagers: ${npcs.length}`,
    `\n  ${floorReport.join('\n  ')}`,
    '\n  window.OMUMU.gateReport() prints who can say what and why.');

  requestAnimationFrame(frame);
  setTimeout(() => document.getElementById('boot').classList.add('gone'), 260);
  return window.OMUMU;
}

boot().catch((e) => {
  console.error(e);
  say('could not start');
  if (bootErr) bootErr.textContent = (e && e.stack) || String(e);
});
