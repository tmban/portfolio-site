// Player movement and the follow camera.
//
// The camera follows with mass and never snaps, per the house motion rule, and
// it pulls in when a conversation starts so the villager's face fills more of
// the frame. Both are eased on the same curve as everything else in the studio.

import * as THREE from '../vendor/three.module.js';
import { PLAYER, CAMERA, WORLD } from './config.js';

const tmp = new THREE.Vector3();

// Keyboard, pointer and touch all write into this. Nothing downstream knows
// which one produced a value.
export class Input {
  constructor(dom) {
    this.move = { x: 0, y: 0 };      // -1..1, y is forward
    this.look = 0;                   // yaw delta, radians, consumed each frame
    this.run = false;
    this.interact = false;
    this.keys = new Set();
    this.enabled = true;
    this.dragging = false;
    this.lastX = 0;
    this.dom = dom;
    this.bind();
  }

  bind() {
    const d = this.dom;
    addEventListener('keydown', (e) => {
      if (e.repeat) return;
      this.keys.add(e.code);
      if (e.code === 'KeyE' || e.code === 'Space') this.interact = true;
      // Arrow keys and WASD both scroll the page otherwise.
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());

    d.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      this.dragging = true; this.lastX = e.clientX;
      d.setPointerCapture(e.pointerId);
    });
    d.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      this.look -= (e.clientX - this.lastX) * 0.005;
      this.lastX = e.clientX;
    });
    const end = (e) => {
      this.dragging = false;
      try { d.releasePointerCapture(e.pointerId); } catch (_) { /* already gone */ }
    };
    d.addEventListener('pointerup', end);
    d.addEventListener('pointercancel', end);
  }

  // Called once per frame before update. Merges keyboard into the analogue
  // values the touch stick also writes.
  sample() {
    if (!this.enabled) { this.move.x = 0; this.move.y = 0; this.run = false; return; }
    const k = this.keys;
    let x = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
    let y = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
    if (x || y) { this.move.x = x; this.move.y = y; }
    else if (!this.stickActive) { this.move.x = 0; this.move.y = 0; }
    this.run = k.has('ShiftLeft') || k.has('ShiftRight');
  }

  takeInteract() { const v = this.interact; this.interact = false; return v; }
  takeLook() { const v = this.look; this.look = 0; return v; }
}

export class PlayerController {
  constructor(actor, camera, input) {
    this.actor = actor;
    this.camera = camera;
    this.input = input;
    this.yaw = 0;                    // camera yaw around the player
    this.speed = 0;
    this.camPos = new THREE.Vector3();
    this.camLook = new THREE.Vector3();
    this.pull = 0;                   // 0 walking, 1 in conversation
    this.pullTarget = 0;
    const s = PLAYER.spawn;
    actor.root.position.set(s.x, 0, s.z);
    actor.facing = actor.targetFacing = s.face;
    this.yaw = s.face;
    this.placeCamera(1);
  }

  // Push the player out of anything solid. Rectangles with a yaw cover every
  // building; a hut registers as a square that circumscribes nothing it should
  // not, because its own radius is what gets written.
  resolve(pos, blockers) {
    for (const b of blockers) {
      if (b.round) {
        const dx = pos.x - b.x, dz = pos.z - b.z;
        const d = Math.hypot(dx, dz);
        const r = b.r + 0.42;
        if (d < r && d > 1e-5) { pos.x = b.x + (dx / d) * r; pos.z = b.z + (dz / d) * r; }
        continue;
      }
      const c = Math.cos(-b.yaw), s = Math.sin(-b.yaw);
      const lx = (pos.x - b.x) * c - (pos.z - b.z) * s;
      const lz = (pos.x - b.x) * s + (pos.z - b.z) * c;
      const hw = b.hw + 0.42, hd = b.hd + 0.42;
      if (Math.abs(lx) > hw || Math.abs(lz) > hd) continue;
      // Out along whichever axis is the shallower push.
      const px = hw - Math.abs(lx), pz = hd - Math.abs(lz);
      let nx = lx, nz = lz;
      if (px < pz) nx = Math.sign(lx || 1) * hw; else nz = Math.sign(lz || 1) * hd;
      const c2 = Math.cos(b.yaw), s2 = Math.sin(b.yaw);
      pos.x = b.x + nx * c2 - nz * s2;
      pos.z = b.z + nx * s2 + nz * c2;
    }
    pos.x = Math.max(WORLD.min.x, Math.min(WORLD.max.x, pos.x));
    pos.z = Math.max(WORLD.min.z, Math.min(WORLD.max.z, pos.z));
  }

  update(dt, blockers) {
    const inp = this.input;
    this.yaw += inp.takeLook();
    // Q and R swing the camera. E is interact, so it is deliberately not a
    // camera key - a key that both talks to someone and turns the camera is the
    // kind of thing that gets found by a player, not by a test.
    if (inp.keys.has('KeyQ')) this.yaw += dt * 1.9;
    if (inp.keys.has('KeyR')) this.yaw -= dt * 1.9;

    const mx = inp.move.x, my = inp.move.y;
    const mag = Math.min(1, Math.hypot(mx, my));
    let target = 0;
    if (mag > 0.06) {
      // Movement is relative to where the camera is looking, which is what makes
      // a follow camera feel like control rather than like a passenger seat.
      const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
      const dx = mx * cos + my * sin;
      const dz = -mx * sin + my * cos;
      const len = Math.hypot(dx, dz) || 1;
      target = (inp.run ? PLAYER.runSpeed : PLAYER.walkSpeed) * mag;
      const pos = this.actor.root.position.clone();
      pos.x += (dx / len) * target * dt;
      pos.z += (dz / len) * target * dt;
      this.resolve(pos, blockers);
      // Actual speed is measured from the distance covered, not from the input.
      // Walking into a wall must not keep the legs cycling.
      const moved = Math.hypot(pos.x - this.actor.root.position.x, pos.z - this.actor.root.position.z);
      this.actor.root.position.copy(pos);
      target = moved / Math.max(dt, 1e-4);
      this.actor.targetFacing = Math.atan2(dx, dz);
    }
    this.speed += (target - this.speed) * Math.min(1, dt * 12);
    if (this.speed < 0.04) this.speed = 0;
    this.actor.update(dt, this.speed);
    // The pull into and out of a conversation EASES. Snapping the camera in the
    // moment a villager starts talking is exactly the bounce the house motion
    // rule forbids; ~0.9 s to settle is the studio reveal timing.
    this.pull += (this.pullTarget - this.pull) * Math.min(1, dt * 3.6);
    if (Math.abs(this.pullTarget - this.pull) < 0.002) this.pull = this.pullTarget;
    this.placeCamera(Math.min(1, dt * CAMERA.followLag));
  }

  placeCamera(k) {
    const a = this.actor.root.position;
    const mix = (from, to) => from + (to - from) * this.pull;
    const back = mix(CAMERA.offset.back, CAMERA.talkOffset.back);
    const up = mix(CAMERA.offset.up, CAMERA.talkOffset.up);
    const ahead = mix(CAMERA.lookAhead, CAMERA.talkLookAhead);
    const height = mix(CAMERA.lookHeight, CAMERA.talkLookHeight);
    const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
    tmp.set(a.x - sin * back, up, a.z - cos * back);
    this.camPos.lerp(tmp, k);
    this.camera.position.copy(this.camPos);
    tmp.set(a.x + sin * ahead, height, a.z + cos * ahead);
    this.camLook.lerp(tmp, k);
    this.camera.lookAt(this.camLook);
  }

  // Frame a villager during a conversation: stand off to one side of the line
  // between the two so both faces are in shot, rather than looking over the
  // player's own shoulder at the back of their head.
  focusOn(actor) {
    this.pullTarget = 1;
    const a = this.actor.root.position, b = actor.root.position;
    const to = Math.atan2(b.x - a.x, b.z - a.z);
    // Off the axis between the two, so the shot is a two-shot rather than the
    // back of the player's own head.
    this.yaw = to + 0.62;
    this.actor.targetFacing = to;
    actor.faceTowards(a.x, a.z);
  }

  release() { this.pullTarget = 0; }
}
