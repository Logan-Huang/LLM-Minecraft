// Browser viewer (prismarine-viewer) for watching the bot.
//
// prismarine-viewer's prebuilt browser bundle only knows block data up to Minecraft 1.21.4. For newer
// game versions this module translates chunks and block updates on the server side: every block
// state is mapped by name and properties to the closest 1.21.4 state (blocks that do not exist there
// become stone or air), and biomes are mapped by name. The browser then renders a 1.21.4 world.
// Blocks added after 1.21.4 show up as stone (solid) or are hidden (non-solid).

import { createRequire } from 'node:module';
import fs, { readFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { Bot } from 'mineflayer';
import type { Entity } from 'prismarine-entity';
import minecraftData from 'minecraft-data';
import { Vec3 } from 'vec3';
import { log } from '../log/logger.js';

const require = createRequire(import.meta.url);
const pvRequire = createRequire(require.resolve('prismarine-viewer/package.json'));

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyColumn = any;

export interface ViewerHandle {
  url: string;
  viewerVersion: string;
  close(): Promise<void>;
}

interface Translator {
  column(col: AnyColumn): AnyColumn;
  state(stateId: number): number;
}

export function createTranslator(fromVersion: string, toVersion: string): Translator {
  const from = minecraftData(fromVersion);
  const to = minecraftData(toVersion);
  const FromBlock = require('prismarine-block')(fromVersion);
  const ToBlock = require('prismarine-block')(toVersion);
  const ToChunk = require('prismarine-chunk')(toVersion);
  const stone = to.blocksByName.stone!.defaultState!;
  const plainsBiome = to.biomesByName?.plains?.id ?? 1;
  const states = new Map<number, number>();
  const biomes = new Map<number, number>();

  const state = (sid: number): number => {
    let out = states.get(sid);
    if (out !== undefined) return out;
    const fb = from.blocksByStateId[sid];
    if (!fb) out = 0;
    else {
      const tb = to.blocksByName[fb.name];
      if (!tb) out = fb.boundingBox === 'block' ? stone : 0;
      else {
        try {
          const props = FromBlock.fromStateId(sid, 0).getProperties() as Record<string, unknown>;
          const known = new Set((tb.states ?? []).map((s: { name: string }) => s.name));
          const filtered = Object.fromEntries(Object.entries(props).filter(([k]) => known.has(k)));
          out = ToBlock.fromProperties(fb.name, filtered, 0).stateId as number;
        } catch {
          out = tb.defaultState ?? tb.minStateId ?? stone;
        }
      }
    }
    states.set(sid, out!);
    return out!;
  };

  const biome = (id: number): number => {
    let out = biomes.get(id);
    if (out === undefined) {
      const name = from.biomes?.[id]?.name;
      out = (name ? to.biomesByName?.[name]?.id : undefined) ?? plainsBiome;
      biomes.set(id, out);
    }
    return out;
  };

  const column = (col: AnyColumn): AnyColumn => {
    const minY: number = col.minY ?? -64;
    const height: number = col.worldHeight ?? 384;
    const out = new ToChunk({ minY, worldHeight: height });
    const p = new Vec3(0, 0, 0);
    for (let s = 0; s < height >> 4; s++) {
      const section = col.sections?.[s];
      const baseY = minY + s * 16;
      if (section && section.solidBlockCount === 0) continue; // all air
      for (let y = baseY; y < baseY + 16; y++) {
        p.y = y;
        for (let x = 0; x < 16; x++) {
          p.x = x;
          for (let z = 0; z < 16; z++) {
            p.z = z;
            const sid = col.getBlockStateId(p);
            if (sid) out.setBlockStateId(p, state(sid));
          }
        }
      }
    }
    for (let y = minY; y < minY + height; y += 4) {
      p.y = y;
      for (let x = 0; x < 16; x += 4) {
        p.x = x;
        for (let z = 0; z < 16; z += 4) {
          p.z = z;
          try {
            out.setBiome(p, biome(col.getBiome(p)));
          } catch {
            /* biome data missing */
          }
        }
      }
    }
    return out;
  };

  return { column, state };
}

/**
 * prismarine-viewer's browser scripts were built when worlds began at y 0: the renderer meshes the
 * sections from y 0 to 256 only, the worker finds the section to mesh as if each column began at
 * y 0, and the mesher leaves out faces that look down below y 0. Since
 * 1.18 the world runs from y -64 to 320, and recording 28 showed the bot in an empty blue sky
 * everywhere below y 0: its diamonds, its obsidian and its portal at y -58. The chunk data down there
 * reaches the browser (the bundled chunks keep their minY); these are the scripts with the bounds
 * widened, served in place of the files. Each fix must match as often as expected, or the file is
 * served as it is (a newer bundle may have changed).
 */
/**
 * The background colour for a dimension, as the game's own fog colour: the bundle paints every
 * dimension light blue, and in recording 41 the gaps in the Nether's rock (and the cutaway views
 * through it) showed a blue overworld sky. Nether: the nether wastes' fog (#330808); the End: its
 * dark sky; anything else stays light blue.
 */
export function skyColour(dimension: string | undefined): number {
  const d = String(dimension ?? '');
  if (/nether/.test(d)) return 0x330808;
  if (/(^|[_:])end$/.test(d)) return 0x14101a;
  return 0xadd8e6;
}

export function patchedViewerScript(file: 'index.js' | 'worker.js', source: string): { text: string; ok: boolean } {
  const fixes: Array<[string, string, number]> =
    file === 'index.js'
      ? [
          ['for(let i=0;i<256;i+=16)', 'for(let i=-64;i<320;i+=16)', 2],
          // A 'sky' event sets the background colour (skyColour): the bundle paints every dimension
          // light blue, so in the Nether each gap in the rock showed an overworld sky.
          ['s=!0,u.listen(o),', 's=!0,u.listen(o),o.on("sky",(t=>{u.scene.background&&u.scene.background.set(t)})),', 1],
        ]
      : [
          ['if(g.position.y<0)continue', 'if(g.position.y<-64)continue', 1],
          ['if(n.position.y<0)continue', 'if(n.position.y<-64)continue', 1],
          // The section to queue and to mesh is looked up as if the column began at y 0: below 0 the
          // index is negative and nothing is drawn (depth checks with only the fixes above showed sky).
          ['i.sections[Math.floor(a/16)]', 'i.sections[Math.floor((a-(i.minY||0))/16)]', 1],
          ['l.sections[Math.floor(n/16)]', 'l.sections[Math.floor((n-(l.minY||0))/16)]', 1],
        ];
  let text = source;
  for (const [from, to, n] of fixes) {
    if (text.split(from).length - 1 !== n) return { text: source, ok: false };
    text = text.split(from).join(to);
  }
  return { text, ok: true };
}

export type ViewerCamera = 'orbit' | 'follow';

export interface ViewerOptions {
  port: number;
  viewDistance?: number;
  /**
   * orbit (default): the browser's mouse-controlled orbit camera, aimed at the bot's first position.
   * follow: a chase camera that stays behind the bot (see FollowCamera); the mouse does nothing.
   */
  camera?: ViewerCamera;
  /** With the follow camera: the steadier settings for a timelapse (STEADY_CAMERA). */
  steady?: boolean;
  /**
   * With the follow camera: a file to append a JSON line to at every camera step (t: ms; bot: the
   * bot's feet; eye, yaw, pitch: the camera; mode: which of its ways it was in). For finding which
   * way of the camera's a shaky stretch of a timelapse came from, and for walks for the camera bench.
   */
  cameraLog?: string;
}

export interface FollowCameraOptions {
  /** How far behind (horizontally) and above the bot the camera sits, in blocks. */
  distance: number;
  height: number;
  /** Closest the camera comes when leaves are in the way. */
  minDist: number;
  /** Steps per second when step() is called without a dt. */
  hz: number;
  /** Smoothing times (seconds, critically damped): the point looked at, its height, the camera itself. */
  targetLag: number;
  heightLag: number;
  eyeLag: number;
  /** Time to turn round behind the bot, and the fastest turn (rad/s). */
  turnLag: number;
  maxTurnRate: number;
  /** A move this long in one step (teleport, respawn) cuts to the new place instead of gliding. */
  cutDistance: number;
  /** Seconds the direction of travel is averaged over before the camera swings round behind it. */
  travelLag: number;
  /** The last smoothing of the view direction, and of the eyes when looking through the bot's. */
  viewLag: number;
  insideLag: number;
  /**
   * With the bot near the middle of the picture (within centreZone radians of the way the view
   * points), the view turns more slowly, up to centreLag seconds at the very middle; out towards the
   * zone's edge it is back to viewLag. 0 for none.
   */
  centreLag: number;
  centreZone: number;
  /**
   * Seconds a change of view (through the bot's eyes or not, under rock or not) must hold before the
   * camera switches; and seconds the room behind the bot must stay before it eases back out after
   * being pulled in, and how slowly it then does.
   */
  modeHold: number;
  outHold: number;
  outLag: number;
}

const CAMERA_DEFAULTS: FollowCameraOptions = {
  distance: 7,
  height: 3.5,
  minDist: 1.2,
  hz: 20,
  targetLag: 0.35,
  heightLag: 0.7,
  eyeLag: 0.45,
  turnLag: 1.2,
  maxTurnRate: 0.9,
  cutDistance: 12,
  travelLag: 0.5,
  viewLag: 0.12,
  insideLag: 0.15,
  centreLag: 0,
  centreZone: 0.25,
  modeHold: 1,
  outHold: 0,
  outLag: 0.8,
};

/**
 * For a timelapse, where each frame is a second or more of play: the defaults turn the camera up to
 * 50 degrees between two frames, and a bot walking round a tree trunk or along a zigzag swung it to
 * and fro from frame to frame (recording 29's biggest jumps, 20 to 60 pixels each way). Steady: it
 * follows where the bot has been going over the last 3 seconds, turns at most 17 degrees a second,
 * and glides after the bot more slowly; the bot stays in the picture, a little off its middle.
 */
export const STEADY_CAMERA: Partial<FollowCameraOptions> = {
  targetLag: 1.2,
  heightLag: 1.4,
  eyeLag: 1.3,
  turnLag: 5,
  maxTurnRate: 0.3,
  travelLag: 3,
  viewLag: 0.4,
  insideLag: 0.6,
  // The view swung to and fro with each zig and zag of the bot's way: on its trail through a wood
  // the camera is 4 to 5 blocks behind it and moves as fast as it does, so the line from the camera
  // to the bot turned with every bend, 5 to 10 degrees one way and back between two pictures
  // (recording 58's worst stretch, hunting chickens and spiders in a wood: 85 of its 161 pictures
  // that turned one way and straight back). Near the middle the view now lets the bot drift a
  // little and turns slowly; it turns at the old rate once the bot is a quarter radian out.
  // Over the camera bench's 14 scenes: 71 turns one way and straight back against 168, with the
  // bot more than 0.55 rad off the middle in 234 pictures against 222, the rest the same.
  centreLag: 4,
  centreZone: 0.25,
  // In caves the room behind the bot changes from moment to moment (pockets of air in the rock), and
  // with a picture a second the camera was pulled in to the bot's back in one frame, eased out in the
  // next, and in at the next again, or switched between its own view and the bot's eyes, frame after
  // frame: recording 36's most back-and-forth stretch was the bot in such a cave. So: once pulled in,
  // it stays in until there has been room for 3 s, and each view holds 3 s.
  modeHold: 3,
  outHold: 3,
  outLag: 1.5,
};

/**
 * One step of a critically damped spring towards `target` (Unity's SmoothDamp): no overshoot, and
 * the speed changes smoothly, so a camera driven by it never jerks when the bot starts or stops.
 */
export function smoothDamp(cur: number, target: number, vel: number, smoothTime: number, dt: number): [number, number] {
  const omega = 2 / Math.max(1e-4, smoothTime);
  const x = omega * dt;
  const k = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const change = cur - target;
  const temp = (vel + omega * change) * dt;
  return [target + (change + temp) * k, (vel - omega * temp) * k];
}

class DampedVec {
  v = new Vec3(0, 0, 0);
  constructor(public p: Vec3) {}
  /** Damped towards the goal; no faster than maxSpeed blocks a second, if given. */
  step(goal: Vec3, lagXZ: number, lagY: number, dt: number, maxSpeed = Infinity): Vec3 {
    const [x, vx] = smoothDamp(this.p.x, goal.x, this.v.x, lagXZ, dt);
    const [y, vy] = smoothDamp(this.p.y, goal.y, this.v.y, lagY, dt);
    const [z, vz] = smoothDamp(this.p.z, goal.z, this.v.z, lagXZ, dt);
    let next = new Vec3(x, y, z);
    let v = new Vec3(vx, vy, vz);
    const move = next.minus(this.p);
    const len = move.norm();
    if (len > maxSpeed * dt) {
      next = this.p.plus(move.scaled((maxSpeed * dt) / len));
      if (v.norm() > maxSpeed) v = v.scaled(maxSpeed / v.norm());
    }
    this.p = next;
    this.v = v;
    return this.p;
  }
  snap(p: Vec3): void {
    this.p = p.clone();
    this.v = new Vec3(0, 0, 0);
  }
}

/**
 * Server-side chase camera for the browser viewer. prismarine-viewer's client aims its orbit camera
 * only at the bot's first position, so to follow the bot we drive its first-person camera instead:
 * a 'position' event with yaw and pitch places the camera at pos + 1.6 (eye height) and turns it.
 *
 * The camera sits behind and above the bot and looks at it. Everything it does is damped: the point
 * it looks at follows the bot with a short lag (longer in height, so hops and steps don't bob the
 * picture), the camera glides after its spot, and it swings round behind the direction of travel
 * with an easing turn. Leaves in the way pull it in, or up, or to the side; where there is no room at
 * all (inside a tree's crown) it glides into the bot's eyes and looks on the way it was looking.
 * Only a jump of many blocks in one step (teleport, respawn) cuts. Under rock it goes into the rock
 * but not out of it: rock is see-through from inside, so it shows the bot in its tunnel like a
 * cutaway, where from outside the rock's face would hide it. Under the sky it stays in front of rock.
 */
export class FollowCamera {
  /** The camera's heading (yaw, radians; mineflayer convention: 0 = north/-z, π/2 = west/-x). */
  heading: number;
  /** Leaves all round, no room for a camera behind the bot: looking through its eyes instead. */
  inside = false;
  private readonly o: FollowCameraOptions;
  private turnRate = 0;
  private lastPos: Vec3;
  private vel = new Vec3(0, 0, 0);
  private target: DampedVec;
  private eye: DampedVec;
  private dist: number;
  private spot = 0;
  private modeSince = 0;
  /** Rock over the bot's head (a mine, a cave): the camera may go into the rock for a cutaway. */
  private under = false;
  private underSince = -Infinity;
  /**
   * Under a wood's leaves (not rock): the camera keeps low, at head height behind the bot, where
   * the room is. Switched on after a second of leaves over the bot, off after 2 modeHolds without.
   */
  /** When the camera was last pulled in because its line to the bot was blocked, and since when (see PULL_SPEED). */
  private lastPulled = -Infinity;
  private pullSince = 0;
  private canopy = false;
  private canopyAsk = 0;
  /**
   * In a tight tunnel under rock (see burrow in step): the camera on the bot's own way behind it, as
   * in a wood, not at a spot round it pulled in to its back or in its eyes. Switched on after a
   * second of no room, off after 2 modeHolds of room.
   */
  private burrow = false;
  private burrowAsk = 0;
  /** Where the bot's feet have been, a point every quarter block (the last 60 blocks of its way). */
  private trail: Vec3[] = [];
  /** The point of the trail the camera is making for in a wood, and when one last did (see trailSpot). */
  private trailGoal?: Vec3;
  private trailSeen = -Infinity;
  private trailHidSince = 0;
  /** Since when the room behind the bot has been more than the camera's distance (see outHold). */
  private roomySince = 0;
  private spotSince = 0;
  private clock = 0;
  private yaw = 0;
  private pitch = 0;
  private started = false;
  /**
   * Shut in a small shelter (see SHELL_ON): its rock round the bot (cells by key), which the camera
   * takes for air and the viewer draws as glass, so the camera stands outside and shows the bot in it.
   */
  private readonly shell = new Map<string, Vec3>();
  private shut = false;
  private shutAsk = 0;
  private overlay?: { base: unknown; world: any };

  constructor(
    private readonly bot: Bot,
    options: Partial<FollowCameraOptions> = {},
  ) {
    this.o = { ...CAMERA_DEFAULTS, ...options };
    this.heading = bot.entity.yaw;
    this.lastPos = bot.entity.position.clone();
    this.target = new DampedVec(this.lastPos.offset(0, 1.2, 0));
    this.eye = new DampedVec(this.lastPos.offset(0, 1.62, 0));
    this.dist = Math.hypot(this.o.distance, this.o.height);
  }

  /** One camera step of `dt` seconds: where the camera is (eye position) and the yaw/pitch it looks along. */
  step(dt = 1 / this.o.hz): { eye: Vec3; yaw: number; pitch: number } {
    dt = Math.max(1e-3, Math.min(0.25, dt));
    this.clock += dt;
    const e = this.bot.entity;
    const p = e.position.clone();
    const jump = p.distanceTo(this.lastPos);
    let cut = !this.started || jump > this.o.cutDistance;
    // Shut in (walls the reflexes put up round the bot, a hole it dug itself into), held SHELL_ON s
    // before the shell goes up and SHELL_OFF s before it comes down; a cut either way (see SHELL_ON).
    const sides = this.shutIn(p);
    const shut = this.shut ? sides >= SHELL_KEEP : sides >= 8;
    if (shut === this.shut) this.shutAsk = this.clock;
    else if (cut || this.clock - this.shutAsk >= (shut ? SHELL_ON : SHELL_OFF)) {
      this.shut = shut;
      this.shutAsk = this.clock;
      cut = true;
    }
    this.raiseShell(p);
    if (cut) {
      this.vel = new Vec3(0, 0, 0);
      this.turnRate = 0;
      this.target.snap(p.offset(0, 1.2, 0));
    } else {
      // Velocity, smoothed (half a second; 3 s steady): pathfinding zigzags and hops don't swing the camera.
      const a = 1 - Math.exp(-dt / this.o.travelLag);
      const inst = p.minus(this.lastPos).scaled(1 / dt);
      this.vel = this.vel.plus(inst.minus(this.vel).scaled(a));
      this.target.step(p.offset(0, 1.2, 0), this.o.targetLag, this.o.heightLag, dt);
      // On a leash: however far the smoothing lags, the point looked at stays within LEASH of the
      // bot. Without it a steady camera on a bot falling down a shaft had it 40 degrees off the
      // middle of the picture, out of the top, and recording 46's bot ran out of the picture from
      // a creeper.
      const off = this.target.p.minus(p.offset(0, 1.2, 0));
      const n = off.norm();
      if (n > LEASH) this.target.p = p.offset(0, 1.2, 0).plus(off.scaled(LEASH / n));
      // Nor in rock: lagging behind a bot that steps down and on, the point cut through the corner of
      // the step, every spot round it was rock, and the camera went into the bot's eyes for the hold,
      // looking at the rock face a block off (recording 49, two pictures of netherrack in the Nether).
      const head = p.offset(0, 1.2, 0);
      const back = this.target.p.minus(head);
      const len = back.norm();
      const world = this.world;
      if (len > 1e-3 && typeof world.getBlock === 'function') {
        try {
          const entry = rockLine((q) => world.getBlock(q), head, back.scaled(1 / len), len).entry;
          if (entry < len) this.target.p = head.plus(back.scaled(entry / len));
        } catch {
          /* not loaded */
        }
      }
    }
    this.lastPos = p;
    if (cut) {
      this.trail = [];
      this.trailGoal = undefined;
    }
    const lastT = this.trail[this.trail.length - 1];
    if (!lastT || lastT.distanceTo(p) >= 0.25) {
      this.trail.push(p.clone());
      if (this.trail.length > 240) {
        this.trail.shift();
      }
    }

    // Swing round behind the direction of travel: an eased turn, faster the further it has to go,
    // never faster than maxTurnRate, and slowing to a stop when the bot stops.
    const speed = Math.hypot(this.vel.x, this.vel.z);
    let want = 0;
    if (speed > 1 && speed < 30) {
      const diff = wrapAngle(Math.atan2(-this.vel.x, -this.vel.z) - this.heading);
      const limit = this.o.maxTurnRate * Math.min(1, speed / 4);
      want = Math.max(-limit, Math.min(limit, diff / this.o.turnLag));
    }
    this.turnRate += (want - this.turnRate) * (1 - Math.exp(-dt / 0.3));
    this.heading = wrapAngle(this.heading + this.turnRate * dt);

    const target = this.target.p;
    // Under rock or out under the sky, held for a second before it changes (a cave mouth, an overhang).
    const under = this.rockOverhead(target);
    if (under !== this.under && (cut || this.clock - this.underSince > this.o.modeHold)) {
      this.under = under;
      this.underSince = this.clock;
    }
    // Under a wood's leaves, or out of it (see canopy). Each held a while: at the wood's edge the
    // leaves over the bot come and go from step to step.
    const leafy = !this.under && this.leafCover(p) >= (this.canopy ? 3 : 6);
    if (leafy === this.canopy) this.canopyAsk = this.clock;
    else if (cut || this.clock - this.canopyAsk >= (leafy ? Math.min(1, this.o.modeHold) : 2 * this.o.modeHold)) {
      this.canopy = leafy;
      this.canopyAsk = this.clock;
      this.spot = 0;
      this.spotSince = this.clock;
    }
    const best = this.pickSpot(target);
    // Tight ways under rock (recording 62's worst minute, the bot in a Nether fortress's corridors and
    // its own tunnels by them): every spot round the bot came out into the air beyond a block or two
    // off, so the camera was pulled in to its back, hopped from spot to spot and went into its eyes
    // and out again. In there, as in a wood, the camera goes along the bot's own way, which is clear
    // behind it.
    const narrow = this.under && !this.canopy && best.free < (this.burrow ? 4 : 3);
    if (narrow === this.burrow) this.burrowAsk = this.clock;
    else if (cut || this.clock - this.burrowAsk >= (narrow ? Math.min(1, this.o.modeHold) : 2 * this.o.modeHold)) {
      this.burrow = narrow;
      this.burrowAsk = this.clock;
    }
    // In a wood or a tunnel, from the bot's own way (see trailSpot); else from a spot round it.
    const trailEye = (this.canopy || this.burrow) && !cut ? this.trailSpot(p) : undefined;
    if (!trailEye) this.trailGoal = undefined;
    const tight = trailEye ? false : this.inside ? best.free < 3 : best.free < 1.8;
    if (tight !== this.inside && (cut || this.clock - this.modeSince > this.o.modeHold)) {
      this.inside = tight;
      this.modeSince = this.clock;
    }

    let eye: Vec3;
    let yaw: number;
    let pitch: number;
    if (this.inside) {
      // From the bot's eyes, but looking the way the camera was looking (along its heading, which
      // follows where the bot goes), a little down, not where the bot's head points: digging through
      // leaves, it looks hard up, down and round from block to block, and recording 49's view from
      // its eyes in a swamp's trees jerked with its head from picture to picture.
      // Just in front of its face, not at its eyes: the viewer draws the bot, and from inside its
      // head the picture was the inside of its head and shirt (recording 51). Far enough out that the
      // head's corners miss it whichever way the bot faces, short of the next block.
      const head = this.eyeAhead(p.offset(0, 1.62, 0));
      eye = cut ? (this.eye.snap(head), head) : this.eye.step(head, this.o.insideLag, this.o.insideLag, dt);
      this.dist = best.free;
      yaw = this.heading;
      pitch = INSIDE_PITCH;
    } else {
      let want: Vec3;
      const from = this.eye.p.clone();
      if (trailEye) {
        want = trailEye;
        this.dist = trailEye.distanceTo(target);
        this.roomySince = this.clock;
        // Sideways (across the view) only a part of the way at each step while the bot is in sight:
        // on the trail ~7 blocks behind a bot running through a wood, the camera went every zig and
        // zag of its way, and each one slid the picture across and back (recording 59's wood: 40
        // slides one way and back in 3 minutes, against 15 turns). Back and forth along the view,
        // and with leaves between, the whole way as before.
        const v = this.eye.p.minus(target);
        const len = v.norm();
        const seen = len < 1e-3 || this.clearance(target, v.scaled(1 / len), len, 0) >= len - 0.05;
        let goal = want;
        if (seen) {
          const fwd = new Vec3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
          const d = want.minus(this.eye.p);
          const along = fwd.scaled(d.dot(fwd));
          const side = new Vec3(d.x - along.x, 0, d.z - along.z);
          goal = this.eye.p.plus(along).plus(side.scaled(TRAIL_SIDEWAYS)).offset(0, d.y, 0);
        }
        eye = this.eye.step(goal, TRAIL_GLIDE, this.o.eyeLag, dt, TRAIL_SPEED);
        // No lower than TRAIL_DROP under the bot's eyes, as far as the air over it goes: going up a
        // slope the glide's height lags 1.3 s, and on recording 60's hillside the camera was 3 to 5
        // blocks under the bot's eyes, looking 40 to 65 degrees up at it against the sky.
        const floorY = p.y + TRAIL_EYE - TRAIL_DROP;
        const top = eye.y < floorY ? this.airUp(eye, floorY) : eye.y;
        if (top > eye.y) {
          eye = new Vec3(eye.x, top, eye.z);
          this.eye.p = eye;
        }
        // Round the bot, not under or through it, to a spot on its far side (and backing off a bot
        // that walks at it): out to TRAIL_KEEP_MIN across, or where it was if closer, on its bearing.
        const ax = eye.x - p.x, az = eye.z - p.z;
        const flat = Math.hypot(ax, az);
        const keep = Math.min(TRAIL_KEEP_MIN, Math.hypot(from.x - p.x, from.z - p.z));
        if (flat < keep && flat > 1e-3) {
          eye = new Vec3(p.x + (ax / flat) * keep, eye.y, p.z + (az / flat) * keep);
          this.eye.p = eye;
        }
        // In the leaves, or with leaves (or a trunk) right in front of it on its line to the bot, for
        // TRAIL_HIDDEN_CUT s: a cut straight to the spot, whose line is clear (see TRAIL_SCREEN).
        if (!this.screened(p, eye)) this.trailHidSince = this.clock;
        else if (this.clock - this.trailHidSince >= TRAIL_HIDDEN_CUT && this.seesBot(p, want)) {
          eye = want;
          this.eye.snap(want);
          this.trailHidSince = this.clock;
        }
      } else {
        // Pull in fast (the bot must not be hidden for long), ease back out slowly, and only once the
        // room has been there for outHold seconds.
        if (best.free < this.dist + 0.05) this.roomySince = this.clock;
        const goal = best.free < this.dist || this.clock - this.roomySince >= this.o.outHold ? best.free : this.dist;
        this.dist = cut ? best.free : this.dist + (goal - this.dist) * (1 - Math.exp(-dt / (goal < this.dist ? 0.08 : this.o.outLag)));
        want = target.plus(best.dir.scaled(this.dist));
        eye = cut ? (this.eye.snap(want), want) : this.eye.step(want, this.o.eyeLag, this.o.eyeLag, dt);
      }
      // Where the gliding put it, not just where it is headed: no further than MAX_STRETCH times its
      // distance from the bot, and never where the bot can't be seen from. The glide carried it out
      // of the rock into the open (a bot walking into a hillside: the hill's face filled the
      // picture), and 20 blocks behind a bot running in a straight line. Pulled in along its line.
      const head = p.offset(0, 1.2, 0);
      const back = eye.minus(head);
      const len = back.norm();
      if (len > 1e-3) {
        const dir = back.scaled(1 / len);
        // On the trail its spot was checked clear, and it glides there at no more than a run: pulled in
        // to the first leaf or trunk on its line instead, it jumped 3 to 9 blocks at a time.
        const stretch = Math.hypot(this.o.distance, this.o.height) * MAX_STRETCH;
        const max = Math.min(len, stretch, trailEye ? len : this.clearance(head, dir, len));
        if (max < len - 0.05) {
          eye = head.plus(dir.scaled(max));
          // Pulled in no closer than minDist, it can end up behind the very corner that blocked it (a
          // bot stepping from a shaft under a tunnel's roof: the camera up the shaft came down to just
          // behind the roof's edge, a tenth of a block from its face). Then to the spot instead, whose
          // line from the bot was checked.
          const near = eye.distanceTo(head);
          if (!trailEye && this.clearance(head, dir, near, 0) < near - 0.45) eye = want;
          // There at no more than PULL_SPEED, not in one go, for up to PULL_HOLD seconds: lagging 7 to
          // 10 blocks behind a bot walking through a basalt delta, the camera lost it behind a column
          // the bot had just walked past, and was put 1.4 to 2.5 blocks from its back in one picture,
          // again and again (recording 53, the camera bench's basalt53 walk: 22 jumps of
          // over 3 blocks between pictures in 3 minutes). The bot is hidden for a picture or two
          // instead; if it still is after PULL_HOLD, the camera cuts to where it can see it. (A line
          // clear for a moment, through a gap between two columns, doesn't start the time again.)
          if (this.clock - this.lastPulled > PULL_GAP) this.pullSince = this.clock;
          this.lastPulled = this.clock;
          const move = eye.minus(from);
          const n = move.norm();
          if (!cut && n > PULL_SPEED * dt && this.clock - this.pullSince < PULL_HOLD) eye = from.plus(move.scaled((PULL_SPEED * dt) / n));
          this.eye.snap(eye);
        }
      }
      const look = target.minus(eye);
      const flat = Math.hypot(look.x, look.z);
      // Looking nearly straight down (over a shaft), a small sideways drift of the bot or the camera
      // is a big turn of the yaw: there it keeps to the camera's heading, which it turns to anyway.
      yaw = this.heading + wrapAngle(Math.atan2(-look.x, -look.z) - this.heading) * Math.min(1, flat / 2.5);
      pitch = Math.atan2(look.y, flat);
    }
    // A last, short smoothing of the view direction: switching between looking at the bot and
    // looking through its eyes turns the view instead of flicking it.
    if (cut) {
      this.yaw = yaw;
      this.pitch = pitch;
    } else {
      const k = 1 - Math.exp(-dt / this.o.viewLag);
      // Slower near the middle (see centreLag); not through the bot's eyes, which look its way. On
      // the trail in a wood the zone is wider (TRAIL_CENTRE_ZONE).
      const off = Math.abs(wrapAngle(yaw - this.yaw));
      const zone = this.trailGoal ? TRAIL_CENTRE_ZONE : this.o.centreZone;
      const slow = this.inside || this.o.centreLag <= this.o.viewLag ? 0 : Math.max(0, 1 - off / zone);
      const ky = 1 - Math.exp(-dt / (this.o.viewLag + (this.o.centreLag - this.o.viewLag) * slow));
      this.yaw = wrapAngle(this.yaw + wrapAngle(yaw - this.yaw) * ky);
      this.pitch += (pitch - this.pitch) * k;
    }
    this.started = true;
    return { eye, yaw: this.yaw, pitch: this.pitch };
  }

  /**
   * The spot to stand: behind the bot, else higher, else to either side, whichever has the most room
   * (leaves in the way). The current spot is kept unless it gets blocked, so the camera doesn't hop.
   */
  /**
   * Rock (a full cube that isn't see-through) in the 24 blocks straight over the point, or on three
   * or four sides of it (a shaft open to the sky). Recording 51: the bot pillared up a shaft it dug,
   * in a cutaway from the rock; once it had dug through the grass there was sky over it, the camera
   * could no longer be in the rock, every spot round it was a tenth of a block from the shaft's
   * walls, and it went into the bot's eyes (pictures of the inside of its head) for the last blocks.
   */
  /** The world as the camera sees it: the bot's, with the shell's cells as air. */
  private get world(): any {
    const base = this.bot.world as any;
    if (!this.shell.size) return base;
    let o = this.overlay;
    if (!o || o.base !== base) {
      const shell = this.shell;
      // Its own getBlock, which prismarine-world's raycast calls too (this.getBlock).
      const w = Object.create(base);
      w.getBlock = (pos: Vec3) => {
        const q = new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z));
        return shell.has(cellKey(q)) ? { name: 'air', type: 0, stateId: 0, boundingBox: 'empty', transparent: true, shapes: [], position: q } : base.getBlock(pos);
      };
      o = this.overlay = { base, world: w };
    }
    return o.world;
  }

  /** With rock over the bot's head (and none in its own two cells), how many of the 8 sides of its two cells are rock (else 0). */
  private shutIn(feet: Vec3): number {
    const world = this.bot.world as any;
    if (typeof world.getBlock !== 'function') return 0;
    try {
      const f = feet.floored();
      if (!isRock(world.getBlock(f.offset(0, 2, 0))) || isRock(world.getBlock(f)) || isRock(world.getBlock(f.offset(0, 1, 0)))) return 0;
      let n = 0;
      for (const dy of [0, 1]) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) if (isRock(world.getBlock(f.offset(dx, dy, dz)))) n++;
      return n;
    } catch {
      return 0;
    }
  }

  /** While shut in, the shell: the rock in the 3 by 3 by 3 cells round the bot's two, its floor left out. */
  private raiseShell(feet: Vec3): void {
    this.shell.clear();
    if (!this.shut) return;
    const world = this.bot.world as any;
    const f = feet.floored();
    for (let dy = 0; dy <= 2; dy++)
      for (let dx = -1; dx <= 1; dx++)
        for (let dz = -1; dz <= 1; dz++) {
          if (dx === 0 && dz === 0 && dy < 2) continue;
          const q = f.offset(dx, dy, dz);
          try {
            if (isRock(world.getBlock(q))) this.shell.set(cellKey(q), q);
          } catch {
            /* not loaded */
          }
        }
  }

  /** The cells the viewer is to draw as glass (see shell). */
  shellCells(): Vec3[] {
    return [...this.shell.values()];
  }

  private rockOverhead(p: Vec3): boolean {
    const world = this.world;
    if (typeof world.getBlock !== 'function') return false;
    try {
      for (let dy = 1; dy <= 24; dy++) if (isRock(world.getBlock(p.offset(0, dy, 0)))) return true;
      const sides = [p.offset(1, 0, 0), p.offset(-1, 0, 0), p.offset(0, 0, 1), p.offset(0, 0, -1)];
      if (sides.filter((q) => isRock(world.getBlock(q))).length >= 3) return true;
    } catch {
      /* not loaded */
    }
    return false;
  }

  /**
   * In a wood, a spot on the bot's own way: where its feet were, TRAIL_MIN to TRAIL_MAX blocks from
   * it now, at head height, with nothing (leaves, a trunk) between. The way it walked is clear of
   * trunks and has room under the leaves, which no spot set round the bot has for sure: recording
   * 52's bot, hunting chickens in a wood, wound round trunk after trunk and turned back again and
   * again, and the camera, lagging 4 blocks off, ended up beside it or ahead of it, behind a trunk,
   * and jumped. Of the points with a clear line to the bot, the one nearest the camera and nearest
   * TRAIL_DIST from the bot, so it moves along the way rather than hop: following a bot that walks
   * on, it keeps behind it; when the bot turns back towards it, it backs off along the way the bot
   * came by. With none, closer in or further off; with none at all, the last one for TRAIL_HOLD
   * seconds (a trunk between for a moment) before the spots round the bot take over.
   */
  /** Leaves (or a trunk) right in front of the camera at `eye`, on its line to the bot, or round it: a picture of them close up. */
  private screened(p: Vec3, eye: Vec3): boolean {
    const head = p.offset(0, 1.2, 0);
    const v = head.minus(eye);
    const len = v.norm();
    if (len < 1e-3) return false;
    const world = this.world;
    try {
      const b = typeof world.getBlock === 'function' ? world.getBlock(eye.floored()) : undefined;
      // Under rock, rock round the camera is see-through from inside (a cutaway), not a screen.
      if (b && b.boundingBox === 'block' && !(this.under && isRock(b))) return true;
      const near = Math.min(len - 0.3, TRAIL_SCREEN);
      const hit = world.raycast(eye, v.scaled(1 / len), near, hidesBot);
      return Boolean(hit);
    } catch {
      return false;
    }
  }

  /** The bot's head in sight from `eye`: no leaves or rock between, and `eye` not in leaves. */
  private seesBot(p: Vec3, eye: Vec3): boolean {
    const head = p.offset(0, 1.2, 0);
    const v = eye.minus(head);
    const len = v.norm();
    if (len < 1e-3) return true;
    const world = this.world;
    try {
      const b = typeof world.getBlock === 'function' ? world.getBlock(eye.floored()) : undefined;
      if (b && b.boundingBox === 'block') return false;
    } catch {
      /* not loaded */
    }
    return this.clearance(head, v.scaled(1 / len), len, 0) >= len - 0.05;
  }

  private trailSpot(p: Vec3): Vec3 | undefined {
    const head = p.offset(0, 1.2, 0);
    const clear = (e: Vec3): boolean => {
      const v = e.minus(head);
      const len = v.norm();
      return len > 1e-3 && this.clearance(head, v.scaled(1 / len), len, 0) >= len - 0.05;
    };
    // At least TRAIL_DROP under its eyes, where the air over the spot is free (see TRAIL_DROP).
    const low = p.y + TRAIL_EYE - TRAIL_DROP;
    const raised = (e: Vec3): Vec3 | undefined => {
      if (e.y >= low) return e;
      const world = this.world;
      if (typeof world.getBlock !== 'function') return undefined;
      try {
        for (let y = Math.floor(e.y) + 1; y <= Math.floor(low) + 1; y++) {
          const b = world.getBlock(new Vec3(Math.floor(e.x), y, Math.floor(e.z)));
          if (!b || b.boundingBox === 'block') return undefined;
        }
      } catch {
        return undefined;
      }
      return new Vec3(e.x, low, e.z);
    };
    const had = this.trailGoal;
    // Where it is making for, while that still does: TRAIL_KEEP_MIN to TRAIL_MAX blocks from the
    // bot, at its level, the line clear. Chosen afresh at each step, the spot slid to and fro along
    // the trail with each step the bot took to and fro in a fight, and the camera with it.
    if (had) {
      const h = Math.hypot(had.x - p.x, had.z - p.z);
      const up = had.y < low ? raised(had) : had;
      if (up && h >= TRAIL_KEEP_MIN && h <= TRAIL_MAX && Math.abs(up.y - TRAIL_EYE - p.y) <= 2.5 && clear(up)) {
        this.trailGoal = up;
        this.trailSeen = this.clock;
        return up;
      }
    }
    // Nearest the camera and about TRAIL_DIST from the bot; failing that, closer in or further off.
    // The way smoothed first (each point the mean of the points within TRAIL_SMOOTH steps of it): its
    // zigs and zags flattened, as long as the line from there is clear; the way itself after.
    const smooth = this.trail.map((_, k) => {
      const a = Math.max(0, k - TRAIL_SMOOTH), b = Math.min(this.trail.length - 1, k + TRAIL_SMOOTH);
      let x = 0, y = 0, z = 0;
      for (let j = a; j <= b; j++) {
        x += this.trail[j]!.x;
        y += this.trail[j]!.y;
        z += this.trail[j]!.z;
      }
      const n = b - a + 1;
      return new Vec3(x / n, y / n, z / n);
    });
    for (const [lo, hi] of [[TRAIL_MIN, TRAIL_MAX], [TRAIL_NEAR, TRAIL_FAR]] as const) {
      const near: Array<[number, Vec3]> = [];
      for (const q of [...smooth, ...this.trail]) {
        const e = q.offset(0, TRAIL_EYE, 0);
        const h = Math.hypot(e.x - p.x, e.z - p.z);
        if (h < lo || h > hi || q.y - p.y > 2.5 || p.y - q.y > TRAIL_BELOW) continue;
        near.push([e.distanceTo(this.eye.p) + 2 * Math.abs(h - TRAIL_DIST), e]);
      }
      near.sort((a, b) => a[0] - b[0]);
      for (const [, e0] of near.slice(0, 40)) {
        const e = raised(e0);
        if (!e || !clear(e)) continue;
        this.trailGoal = e;
        this.trailSeen = this.clock;
        return e;
      }
    }
    if (had && this.clock - this.trailSeen < TRAIL_HOLD) return had;
    return undefined;
  }

  /**
   * How many of 25 columns round the bot (every other block out to 4 each way) have leaves 2 to 6
   * blocks over its feet: a wood's crowns over it. Recording 52's wood had its leaves from 2 blocks
   * over the bot's feet, and over a quarter of those columns or more for most of its walk.
   */
  private leafCover(feet: Vec3): number {
    const world = this.world;
    if (typeof world.getBlock !== 'function') return 0;
    let n = 0;
    try {
      for (const a of [-4, -2, 0, 2, 4])
        for (const b of [-4, -2, 0, 2, 4])
          for (let dy = 2; dy <= 6; dy++) {
            const bl = world.getBlock(feet.offset(a, dy, b));
            if (bl && bl.boundingBox === 'block' && bl.transparent) {
              n++;
              break;
            }
          }
    } catch {
      /* not loaded */
    }
    return n;
  }

  /** How far up from `e` towards height y the column is free: to y, or 0.3 short of the first leaf or trunk. */
  private airUp(e: Vec3, y: number): number {
    const world = this.world;
    if (typeof world.getBlock !== 'function') return e.y;
    try {
      for (let by = Math.floor(e.y) + 1; by <= Math.floor(y); by++) {
        const b = world.getBlock(new Vec3(Math.floor(e.x), by, Math.floor(e.z)));
        if (!b || b.boundingBox === 'block') return Math.max(e.y, by - 0.3);
      }
    } catch {
      return e.y;
    }
    return y;
  }

  /** `head` moved up to HEAD_CLEAR along the camera's heading, staying 0.1 short of a solid block. */
  private eyeAhead(head: Vec3): Vec3 {
    const dir = new Vec3(-Math.sin(this.heading), 0, -Math.cos(this.heading));
    const world = this.world;
    let f = HEAD_CLEAR;
    if (typeof world.getBlock === 'function') {
      try {
        const b = world.getBlock(head.plus(dir.scaled(HEAD_CLEAR)).floored());
        if (b && b.boundingBox === 'block') {
          // Out to the face of the bot's own cell along the heading, less 0.1.
          const t = [head.x, head.z].map((v, i) => {
            const d = i === 0 ? dir.x : dir.z;
            return Math.abs(d) < 1e-6 ? Infinity : ((d > 0 ? Math.floor(v) + 1 : Math.floor(v)) - v) / d;
          });
          f = Math.max(0, Math.min(HEAD_CLEAR, Math.min(...t) - 0.1));
        }
      } catch {
        /* not loaded */
      }
    }
    return head.plus(dir.scaled(f));
  }

  /**
   * How far along `dir` from `from` the camera can be and still see it: short of leaves (and glass),
   * and of rock: under rock not out of it into the air beyond, under the sky not into it.
   */
  private clearance(from: Vec3, dir: Vec3, len: number, floor = this.o.minDist): number {
    const world = this.world;
    let free = len;
    try {
      const hit = world.raycast(from, dir, len, hidesBot);
      if (hit?.intersect) free = Math.max(floor, hit.intersect.distanceTo(from) - 0.4);
      if (typeof world.getBlock === 'function') {
        const line = rockLine((q) => world.getBlock(q), from, dir, free);
        free = Math.min(free, Math.max(floor, this.under ? line.exit : line.entry));
      }
    } catch {
      /* chunk not loaded */
    }
    return free;
  }

  /**
   * Which of its ways the camera took its last step in, for the camera log: eyes (from just in
   * front of the bot's face), trail (on the bot's own way, in a wood) or spot N (one of the spots
   * round it, 0 the plain one behind); with under (rock overhead), canopy (a wood's leaves) and
   * pulled (pulled in towards the bot within the last PULL_GAP s: something came between them).
   */
  mode(): string {
    const way = this.inside ? 'eyes' : this.trailGoal ? 'trail' : `spot${this.spot}`;
    const flags = [this.under && 'under', this.canopy && 'canopy', this.burrow && 'burrow', this.clock - this.lastPulled <= PULL_GAP && 'pulled', this.shell.size > 0 && 'shell'].filter(Boolean);
    return [way, ...flags].join(' ');
  }

  private pickSpot(target: Vec3): { dir: Vec3; free: number } {
    const { distance: d, height: h } = this.o;
    // Under a wood's leaves every spot above the bot's head is in them (recording 52: crowns from 2
    // blocks over its feet, and the camera hopped from one spot to another and into its eyes, 4.1%
    // of its pictures turning one way and straight back). There the spots are low, at head height
    // behind it and to the sides, under the leaves, as a player's own camera behind them would be.
    const spots: Array<[number, number, number]> = this.canopy
      ? [
          [0, d * 0.6, 0.45],
          [Math.PI / 6, d * 0.55, 0.6],
          [-Math.PI / 6, d * 0.55, 0.6],
          [Math.PI / 2.4, d * 0.5, 0.6],
          [-Math.PI / 2.4, d * 0.5, 0.6],
        ]
      : [
          [0, d, h],
          [0, d * 0.75, h * 1.8],
          [Math.PI / 2, d * 0.8, h * 1.4],
          [-Math.PI / 2, d * 0.8, h * 1.4],
          [0, d * 0.3, h * 2.4],
        ];
    // Under rock, two more behind it at 45 degrees to either side, taken only when none of the others
    // is clear: digging and pillaring up through netherrack under a fortress (recording 62, the camera
    // bench's climb62) every spot straight behind and beside the bot was walled in by turns, and the
    // picture swung from one to another and back. (Offered all the time, they made it hop more among
    // basalt columns, where one of the others is nearly always clear.)
    const base = spots.length;
    if (this.under && !this.canopy) spots.push([Math.PI / 4, d * 0.85, h * 1.3], [-Math.PI / 4, d * 0.85, h * 1.3]);
    if (this.spot >= spots.length) this.spot = 0;
    const room = spots.map(([turn, dd, hh]) => {
      const a = this.heading + turn;
      const want = new Vec3(Math.sin(a) * dd, hh, Math.cos(a) * dd);
      const len = want.norm();
      const dir = want.scaled(1 / len);
      const world = this.world;
      let free = len;
      try {
        const hit = world.raycast(target, dir, len, hidesBot);
        if (hit?.intersect) free = Math.max(this.o.minDist, hit.intersect.distanceTo(target) - 0.4);
        if (typeof world.getBlock === 'function') {
          const line = rockLine((q) => world.getBlock(q), target, dir, free);
          // Underground: into the rock for a cutaway, but not out of it. Out under the sky: in front
          // of it, as a player's third-person view does (from inside a hill beside the bot the
          // picture was an x-ray of the caves in it).
          free = Math.min(free, Math.max(this.o.minDist, this.under ? line.exit : line.entry));
        }
      } catch {
        /* chunk not loaded */
      }
      return { dir, free, len };
    });
    const cur = room[this.spot]!;
    // Kept while it has the room to show the bot from a few blocks off (pulled in before leaves, or
    // in the rock short of where it comes out): a hop to another spot swings the whole picture.
    if (cur.free >= Math.min(cur.len * 0.95, 4)) {
      // The current spot is clear: go back to the plain one behind the bot once that is clear too (the
      // steady camera after it has been somewhere for outHold seconds: no hop there and back again).
      if (this.spot !== 0 && room[0]!.free >= room[0]!.len * 0.95 && this.clock - this.spotSince >= this.o.outHold) {
        this.spot = 0;
        this.spotSince = this.clock;
      }
    } else {
      // Blocked: to a spot with a block more room, the one with most room less 0.4 for each block it is
      // from where the camera is now, so not to the far side of the bot for half a block more room
      // than one next to it.
      const clear = (r: { free: number; len: number }): boolean => r.free >= Math.min(r.len * 0.95, 4);
      const score = (r: { dir: Vec3; free: number; len: number }): number =>
        r.free - 0.4 * target.plus(r.dir.scaled(Math.min(r.free, r.len))).distanceTo(this.eye.p);
      const anyClear = room.slice(0, base).some(clear);
      let bi = this.spot;
      for (let i = 0; i < room.length; i++) {
        const r = room[i]!;
        if (r.free <= cur.free + 1 || (i >= base && anyClear)) continue;
        if (bi === this.spot || score(r) > score(room[bi]!)) bi = i;
      }
      if (bi !== this.spot) {
        this.spot = bi;
        this.spotSince = this.clock;
      }
    }
    return room[this.spot]!;
  }
}

/** In a wood, how far from the bot the camera stands on its way (blocks), at what height over that way's feet, and how slowly it glides (s). */
/**
 * The camera in a wood (see trailSpot): on the bot's trail TRAIL_MIN to TRAIL_MAX blocks from it,
 * best TRAIL_DIST (else TRAIL_NEAR to TRAIL_FAR), TRAIL_EYE over where its feet were; the last spot
 * kept TRAIL_HOLD seconds when none is clear, and kept while it is TRAIL_KEEP_MIN to TRAIL_MAX from
 * the bot and clear; the way smoothed over TRAIL_SMOOTH points each side first; gliding there with a
 * lag of TRAIL_GLIDE seconds and no faster than TRAIL_SPEED blocks a second (3 blocks between two
 * pictures of a timelapse at most), sideways only TRAIL_SIDEWAYS of the way at each step while the
 * bot is in sight. Over the camera bench's four woods those last three took the pictures that slide
 * one way and straight back from 100 to 52, and that turn so from 49 to 31; the bot was behind leaves
 * in 98 pictures against 87, and behind anything in 75 against 64. TRAIL_CENTRE_ZONE took the two
 * first on to 44 and 23.
 */
const TRAIL_MIN = 3.5;
const TRAIL_MAX = 6.5;
const TRAIL_NEAR = 2;
const TRAIL_FAR = 8;
const TRAIL_DIST = 4.5;
const TRAIL_KEEP_MIN = 2.5;
const TRAIL_EYE = 1.5;
const TRAIL_HOLD = 1;
const TRAIL_GLIDE = 0.35;
const TRAIL_SIDEWAYS = 0.15;
const TRAIL_SMOOTH = 8;
/**
 * The zone of slow turning round the middle of the picture (see centreLag) on the trail: wider than
 * elsewhere. The camera there keeps to the bot's way and slides across it only slowly, so a bot
 * weaving a block or two to each side 5 blocks off went out of the usual 0.25 rad and the view
 * swung after it, one way and back. A made-up weave under leaves, over 3 speeds, 3 widths and 5
 * points in the weave where the pictures fall: 153 turns one way and straight back at 0.25, 95
 * here. Over the camera bench's four woods: 23 such turns against 31, 44 slides against 52, and the
 * bot more than 0.55 rad off the middle in 125 pictures against 113 (0.45 halved the made-up turns
 * but put it that far off in 161).
 */
const TRAIL_CENTRE_ZONE = 0.35;
const TRAIL_SPEED = 6;
/**
 * The camera on the trail in the leaves, or with leaves or a trunk within TRAIL_SCREEN blocks in
 * front of it on its line to the bot, for TRAIL_HIDDEN_CUT seconds: a cut to its spot on the trail,
 * whose line to the bot is clear. Recording 62's bot climbed a shaft out of the ground into a wood
 * on a hillside (13:13), and the camera, gliding after it on its trail, was in the leaves for 5
 * pictures (13:17-13:20; its camera log replayed on the bench), the pictures nothing but leaves. Over the camera
 * bench's six woods (wood62 that stretch): pictures from in the leaves 8 against 26, with leaves
 * between the camera and the bot 129 against 149, and 15 more jumps of over 3 blocks (58 against
 * 43: the cuts); turns one way and straight back 69 against 67, slides so 183 against 184. Cutting
 * at any screen of leaves between them, however far from the camera, cut a further 37 of those
 * pictures for 43 more jumps; a glide that held still rather than go behind leaves, or kept to
 * spots it could glide to in a clear line, cut none: the leaves come between as the bot walks.
 */
const TRAIL_HIDDEN_CUT = 0.5;
const TRAIL_SCREEN = 1.5;
/**
 * On a slope (see trailSpot): a spot on the way the bot came up is raised to TRAIL_DROP under its
 * eyes where the air over that spot is free, and taken from as far as TRAIL_BELOW under its feet.
 * Recording 60's bot went up a wooded hillside after chickens (17:00-19:00): the way behind it was 3
 * to 4 blocks down, too low for any spot there, so the trail went over to the far side, and the
 * camera glided straight there, under the bot, looking 65 degrees up at the sky with the view
 * spinning round (62 of the recording's 461 pictures that went one way and straight back were in
 * 17:15-20:15). The camera on the trail also keeps no lower than TRAIL_DROP under the bot's eyes
 * (as far as the air over it goes), and goes round the bot rather than under it (TRAIL_KEEP_MIN
 * across). Over the camera bench's sixteen scenes: pictures looking more than 0.5 rad up at the bot
 * 0 against 44, the bot hidden in 241 against 259, more than 0.5 rad of turn between two pictures in
 * 72 against 81, the bot more than 0.55 rad off the middle in 268 against 275, the picture sliding
 * one way and straight back in 170 against 176; behind leaves in 141 against 135. Raised to 1 under
 * its eyes, the bot was hidden less but behind leaves more (146 against 135 in the five woods), and
 * the slides went up.
 */
const TRAIL_DROP = 2.5;
const TRAIL_BELOW = 5;
/**
 * Fastest the camera is pulled in towards the bot when something comes between them (blocks a
 * second: 3 blocks between two pictures of a timelapse), and for how long (s) before it cuts.
 */
const PULL_SPEED = 6;
const PULL_HOLD = 1;
/** A clear line for less than this (s) between two blocked ones is the same pull. */
const PULL_GAP = 0.5;
/** Furthest the point the camera looks at lags behind the bot (blocks). */
const LEASH = 1.5;
/** Furthest the camera glides from the bot, as a multiple of its distance. */
const MAX_STRETCH = 1.4;
/** How far down the camera looks from the bot's eyes (radians) when there is no room behind it. */
const INSIDE_PITCH = -0.25;
/** How far in front of the bot's eyes that view is taken from: past the corners of its head (half a block wide). */
const HEAD_CLEAR = 0.4;

const isRock = (b: { boundingBox?: string; transparent?: boolean } | null | undefined) => Boolean(b && b.boundingBox === 'block' && !b.transparent);

/**
 * The shell (see FollowCamera.shell): up once the bot has been shut in for SHELL_ON seconds (rock over
 * its head and on all 8 sides of its two cells), down once it has not been for SHELL_OFF (rock over
 * its head and on SHELL_KEEP of the sides: a window opened in the walls keeps it). Recording 72's bot
 * camped in its walls by a fortress for 5 minutes and more: every spot round it was in the walls, and
 * the picture was the inside of a wall from the bot's eyes, close up and dark, the whole time. Leaves
 * and glass don't count (a bot in a tree's crown is not shut in). Up on 7 sides it would go up on
 * steps dug down under rock (the step behind the bot open at head height, rock on the other 7). Rock
 * in the bot's own two cells is no shelter: in the camera bench's wood62 the shaft the bot pillared up
 * out of a mine is full of its own pillar (the world was saved after), and with the shell up there
 * the camera was inside the bot in 9 pictures against 2 (16 with the shell up on 7 sides too).
 * SHELL_ON is long enough that a bot digging its way up through rock over its head, shut in while it
 * digs each block, is not (a block of deepslate takes 1.2 s with a stone pickaxe, 2.3 s with a
 * wooden one).
 * The camera cuts to its new place when the shell goes up or comes down: on the camera bench's
 * camp72 (that camp) it glided out from the bot's tunnel through the rock to a spot outside the
 * walls, and the picture slid one way and back 5 times in 8 s.
 */
const SHELL_ON = 3;
const SHELL_OFF = 1.5;
const SHELL_KEEP = 7;
const cellKey = (q: Vec3) => `${q.x},${q.y},${q.z}`;

/**
 * Draws the camera's shell in the viewer as glass: at each paint, glass for the cells new to it and
 * the real block again for the cells that have left it.
 */
export class ShellPainter {
  private sent = new Map<string, Vec3>();
  constructor(
    private readonly emit: (pos: Vec3, stateId: number) => void,
    private readonly glass: number,
    private readonly real: (pos: Vec3) => number,
  ) {}

  /** Paints the shell's cells; how many updates it sent. */
  paint(cells: Vec3[]): number {
    const now = new Map(cells.map((c) => [cellKey(c), c] as const));
    let n = 0;
    for (const [k, c] of now) if (!this.sent.has(k)) (this.emit(c, this.glass), n++);
    for (const [k, c] of this.sent) if (!now.has(k)) (this.emit(c, this.real(c)), n++);
    this.sent = now;
    return n;
  }

  /** A cell drawn as glass now. */
  has(pos: Vec3): boolean {
    return this.sent.has(cellKey(new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z))));
  }

  /** A chunk column sent again (with its real blocks): its cells are painted again at the next paint. */
  forget(chunk: { x: number; z: number }): void {
    const cx = Math.floor(chunk.x / 16), cz = Math.floor(chunk.z / 16);
    for (const [k, c] of this.sent) if (Math.floor(c.x / 16) === cx && Math.floor(c.z / 16) === cz) this.sent.delete(k);
  }
}

/**
 * Where a line from `from` along `dir` (a unit vector) first goes into rock (`entry`, 0.4 short of
 * it) and first comes out of rock on the far side (`exit`, 0.3 short of it); `len` for either if it
 * doesn't within `len`. From inside rock the viewer culls the rock's faces, so a camera in the rock
 * sees through to the bot (a cutaway of it in its tunnel); one that comes out into the air beyond
 * sees the face the rock turns to it, and that hides the bot: in recording 31, along a ravine, half
 * the picture was the face of the rock fin between the camera and the bot, and over a tunnel just
 * under the ground the camera showed the grass. Rock is any full cube that isn't see-through (leaves
 * and glass are hidesBot's); out of rock is into anything else (air, water, a slab).
 */
export function rockLine(blockAt: (p: Vec3) => { boundingBox?: string; transparent?: boolean } | null | undefined, from: Vec3, dir: Vec3, len: number): { entry: number; exit: number } {
  const cell = [Math.floor(from.x), Math.floor(from.y), Math.floor(from.z)];
  const pos = [from.x, from.y, from.z];
  const d = [dir.x, dir.y, dir.z];
  const step = d.map((v) => Math.sign(v));
  // Distance along the line to the next cell boundary on each axis, and between boundaries.
  const tMax = d.map((v, i) => (v > 0 ? (cell[i]! + 1 - pos[i]!) / v : v < 0 ? (cell[i]! - pos[i]!) / v : Infinity));
  const tDelta = d.map((v) => (v ? Math.abs(1 / v) : Infinity));
  let inRock = isRock(blockAt(new Vec3(cell[0]!, cell[1]!, cell[2]!)));
  let entry = inRock ? 0 : len;
  for (let n = 0; n < 256; n++) {
    const axis = tMax[0]! < tMax[1]! ? (tMax[0]! < tMax[2]! ? 0 : 2) : tMax[1]! < tMax[2]! ? 1 : 2;
    const t = tMax[axis]!;
    if (t > len) break;
    cell[axis]! += step[axis]!;
    tMax[axis]! += tDelta[axis]!;
    const now = isRock(blockAt(new Vec3(cell[0]!, cell[1]!, cell[2]!)));
    if (!inRock && now && entry === len) entry = Math.max(0, t - 0.4);
    if (inRock && !now) return { entry, exit: Math.max(0, t - 0.3) };
    inRock = now;
  }
  return { entry, exit: len };
}

/** How far the camera can go along the line without coming out of rock on the far side (rockLine). */
export function rockExit(blockAt: (p: Vec3) => { boundingBox?: string; transparent?: boolean } | null | undefined, from: Vec3, dir: Vec3, len: number): number {
  return rockLine(blockAt, from, dir, len).exit;
}

/**
 * Raycast matcher for blocks that would hide the bot from the camera: leaves, glass and the like.
 * Opaque blocks only from the far side (see rockExit): from inside rock the viewer culls the rock's
 * faces, so a camera that ends up underground shows a cutaway of the bot in its tunnel. (With a
 * matcher, prismarine-world's raycast returns the block without the hit point, so this works it out.)
 */
function hidesBot(block: any, iter: any): boolean {
  if (block.boundingBox !== 'block' || !block.transparent) return false;
  const hit = iter.intersect(block.shapes, block.position);
  if (!hit) return false;
  block.intersect = hit.pos;
  return true;
}

/** A position to 2 decimals, for the camera log. */
function xyz(v: Vec3): [number, number, number] {
  return [+v.x.toFixed(2), +v.y.toFixed(2), +v.z.toFixed(2)];
}

function wrapAngle(a: number): number {
  return Math.atan2(Math.sin(a), Math.cos(a));
}

/** The game version whose textures and block data the viewer draws a world of `botVersion` with. */
export function viewerVersionFor(botVersion: string): string {
  const { supportedVersions, getVersion } = pvRequire('./viewer/lib/version');
  return getVersion(botVersion) !== null ? botVersion : supportedVersions[supportedVersions.length - 1];
}

export async function startViewer(bot: Bot, opts: ViewerOptions): Promise<ViewerHandle> {
  const express = pvRequire('express');
  const { Server } = pvRequire('socket.io');
  const { setupRoutes } = pvRequire('./lib/common');
  // Server-side pieces only: ./viewer (index) also loads the three.js renderer, which needs the
  // native canvas package.
  const { WorldView } = pvRequire('./viewer/lib/worldView');

  const viewDistance = opts.viewDistance ?? 6;
  const viewerVersion = viewerVersionFor(bot.version);
  const native = viewerVersion === bot.version;
  const translator = native ? null : createTranslator(bot.version, viewerVersion);
  if (translator) {
    log.info(`Viewer: Minecraft ${bot.version} is newer than prismarine-viewer supports; rendering with ${viewerVersion} block data`);
  }
  const world = translator
    ? {
        getColumnAt: async (pos: Vec3) => {
          const col = await (bot.world as any).getColumnAt(pos);
          return col ? translator.column(col) : col;
        },
        raycast: (...args: unknown[]) => (bot.world as any).raycast(...args),
      }
    : bot.world;

  const app = express();
  const pub = path.join(path.dirname(pvRequire.resolve('./package.json')), 'public');
  for (const file of ['index.js', 'worker.js'] as const) {
    const { text, ok } = patchedViewerScript(file, readFileSync(path.join(pub, file), 'utf8'));
    if (!ok) log.warn(`Viewer: ${file} is not the build the depth fix knows; nothing below y 0 will show`);
    else app.get(`/${file}`, (_req: unknown, res: any) => res.type('application/javascript').send(text));
  }
  setupRoutes(app, '');
  const server = http.createServer(app);
  const io = new Server(server, { path: '/socket.io' });

  const entityPacket = (e: Entity) => ({ id: e.id, name: e.name, pos: e.position, width: e.width, height: e.height, username: e.username });

  io.on('connection', (socket: any) => {
    socket.emit('version', viewerVersion);
    let sky = skyColour(bot.game?.dimension);
    socket.emit('sky', sky);
    const worldView = new WorldView(world, viewDistance, bot.entity.position, socket);
    void worldView.init(bot.entity.position);

    const sendPosition = () => {
      socket.emit('position', { pos: bot.entity.position, yaw: bot.entity.yaw, addMesh: true });
      worldView.updatePosition(bot.entity.position);
    };
    let camTimer: NodeJS.Timeout | undefined;
    let painter: ShellPainter | undefined;
    if (opts.camera === 'follow') {
      // The client aims its orbit controls on the first position event with y > 0 and drops them on
      // the first camera event; send the former first so it does not touch the dropped controls.
      const p = bot.entity.position;
      socket.emit('position', { pos: { x: p.x, y: Math.max(p.y, 1), z: p.z } });
      const cam = new FollowCamera(bot, opts.steady ? STEADY_CAMERA : {});
      const glass: number | undefined = (bot as any).registry?.blocksByName?.glass?.defaultState;
      if (glass !== undefined) {
        const state = (sid: number) => (translator ? translator.state(sid) : sid);
        painter = new ShellPainter((pos, sid) => socket.emit('blockUpdate', { pos, stateId: state(sid) }), glass, (pos) => (bot.world as any).getBlock(pos)?.stateId ?? 0);
      }
      const camLog = opts.cameraLog ? fs.createWriteStream(opts.cameraLog, { flags: 'a' }) : undefined;
      let last = Date.now();
      camTimer = setInterval(() => {
        if (!bot.entity) return;
        const now = Date.now();
        const { eye, yaw, pitch } = cam.step((now - last) / 1000);
        last = now;
        painter?.paint(cam.shellCells());
        socket.emit('position', { pos: eye.offset(0, -1.6, 0), yaw, pitch });
        if (camLog) camLog.write(`${JSON.stringify({ t: now, dim: bot.game?.dimension, bot: xyz(bot.entity.position), eye: xyz(eye), yaw: +yaw.toFixed(3), pitch: +pitch.toFixed(3), mode: cam.mode() })}\n`);
      }, 50);
      socket.on('disconnect', () => camLog?.end());
    }
    const handlers: Record<string, (...args: any[]) => void> = {
      move: sendPosition,
      entitySpawn: (e: Entity) => e !== bot.entity && socket.emit('entity', entityPacket(e)),
      entityMoved: (e: Entity) => socket.emit('entity', { id: e.id, pos: e.position, pitch: e.pitch, yaw: e.yaw }),
      entityGone: (e: Entity) => socket.emit('entity', { id: e.id, delete: true }),
      chunkColumnLoad: (pos: Vec3) => {
        worldView.loadChunk(pos);
        painter?.forget(pos);
      },
      // Through a portal mineflayer drops every chunk of the old dimension: drop them from the view
      // too, or the Overworld stays on screen in the Nether (and chunks at the same coordinates
      // count as loaded already and never come through).
      chunkColumnUnload: (pos: Vec3) => worldView.unloadChunk(pos),
      // A portal (or a death in the Nether) changes the dimension: change the sky with it. 'game'
      // comes once mineflayer has read the new dimension ('respawn' can come before).
      game: () => {
        const c = skyColour(bot.game?.dimension);
        if (c !== sky) socket.emit('sky', (sky = c));
      },
      blockUpdate: (oldBlock: any, newBlock: any) => {
        // A cell of the camera's shell that is still rock stays glass in the picture.
        if (painter?.has(oldBlock.position) && isRock(newBlock)) return;
        const sid: number = newBlock?.stateId ?? 0;
        socket.emit('blockUpdate', { pos: oldBlock.position, stateId: translator ? translator.state(sid) : sid });
      },
    };
    for (const [evt, fn] of Object.entries(handlers)) bot.on(evt as any, fn);
    for (const e of Object.values(bot.entities)) if (e !== bot.entity) socket.emit('entity', entityPacket(e));
    sendPosition();
    socket.on('disconnect', () => {
      if (camTimer) clearInterval(camTimer);
      for (const [evt, fn] of Object.entries(handlers)) bot.removeListener(evt as any, fn);
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, () => resolve());
  });
  const url = `http://localhost:${opts.port}`;
  return {
    url,
    viewerVersion,
    close: () =>
      new Promise<void>((resolve) => {
        io.close();
        server.close(() => resolve());
      }),
  };
}
