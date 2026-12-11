// Browser viewer (prismarine-viewer) for watching the bot.
//
// prismarine-viewer's prebuilt browser bundle only knows block data up to Minecraft 1.21.4. For newer
// game versions this module translates chunks and block updates on the server side: every block
// state is mapped by name and properties to the closest 1.21.4 state (blocks that do not exist there
// become stone or air), and biomes are mapped by name. The browser then renders a 1.21.4 world.
// Blocks added after 1.21.4 show up as stone (solid) or are hidden (non-solid).

import { createRequire } from 'node:module';
import http from 'node:http';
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

export type ViewerCamera = 'orbit' | 'follow';

export interface ViewerOptions {
  port: number;
  viewDistance?: number;
  /**
   * orbit (default): the browser's mouse-controlled orbit camera, aimed at the bot's first position.
   * follow: a chase camera that stays behind the bot (see FollowCamera); the mouse does nothing.
   */
  camera?: ViewerCamera;
}

/**
 * Server-side chase camera for the browser viewer. prismarine-viewer's client aims its orbit camera
 * only at the bot's first position, so to follow the bot we drive its first-person camera instead:
 * a 'position' event with yaw and pitch places the camera at pos + 1.6 (eye height) and turns it.
 * The camera sits behind and above the bot, swings round slowly towards the direction of travel,
 * always looks at the bot, and is pulled in when leaves are in the way (where there is no room at all,
 * it looks through the bot's eyes). Underground it stays put: rock is see-through from inside, so it
 * shows the bot in its tunnel like a cutaway.
 */
export class FollowCamera {
  /** The camera's heading (yaw, radians; mineflayer convention: 0 = north/-z, π/2 = west/-x). */
  heading: number;
  private last: Vec3;
  private dist: number;
  /** Leaves all round, no room for a camera behind the bot: looking through its eyes instead. */
  inside = false;

  constructor(
    private readonly bot: Bot,
    private readonly o = { distance: 7, height: 3.5, turnRate: 0.6, minDist: 1.2, hz: 20 },
  ) {
    this.heading = bot.entity.yaw;
    this.last = bot.entity.position.clone();
    this.dist = Math.hypot(o.distance, o.height);
  }

  /** One camera step: where the camera is (eye position) and the yaw/pitch to look at the bot. */
  step(): { eye: Vec3; yaw: number; pitch: number } {
    const e = this.bot.entity;
    const p = e.position;
    const moved = p.minus(this.last);
    this.last = p.clone();
    const dt = 1 / this.o.hz;
    // Swing round towards the direction of travel, at most turnRate rad/s (smooth in a timelapse).
    const speed = Math.hypot(moved.x, moved.z) / dt;
    if (speed > 1 && speed < 30) {
      const travel = Math.atan2(-moved.x, -moved.z);
      const diff = wrapAngle(travel - this.heading);
      const maxTurn = this.o.turnRate * dt * Math.min(1, speed / 4);
      this.heading = wrapAngle(this.heading + Math.max(-maxTurn, Math.min(maxTurn, diff)));
    }
    const target = p.offset(0, 1.2, 0);
    // Behind the bot = opposite its heading's forward vector (-sin, -cos). If leaves are in the way,
    // try a higher spot.
    const back = new Vec3(Math.sin(this.heading), 0, Math.cos(this.heading));
    let best = { dir: new Vec3(0, 1, 0), len: 0, free: -1 };
    for (const [d, h] of [
      [this.o.distance, this.o.height],
      [this.o.distance * 0.75, this.o.height * 1.8],
    ] as const) {
      const want = new Vec3(back.x * d, h, back.z * d);
      const len = want.norm();
      const dir = want.scaled(1 / len);
      let free = len;
      try {
        const hit = (this.bot.world as any).raycast(target, dir, len, hidesBot);
        if (hit?.intersect) free = Math.max(this.o.minDist, hit.intersect.distanceTo(target) - 0.4);
      } catch {
        /* chunk not loaded */
      }
      if (free > best.free + 0.5) best = { dir, len, free };
      if (free >= len) break;
    }
    const { dir, free } = best;
    // Too tight to stand back (in a tree's crown): look through the bot's eyes, a little steadier
    // than its own head (it looks hard up or down to dig). Back out once there is room.
    if (this.inside ? free < 3 : free < 1.8) {
      this.inside = true;
      this.dist = free;
      return { eye: p.offset(0, 1.62, 0), yaw: e.yaw, pitch: Math.max(-0.6, Math.min(0.35, e.pitch)) };
    }
    this.inside = false;
    // Pull in at once, ease back out.
    this.dist = free < this.dist ? free : Math.min(free, this.dist + 0.25);
    const eye = target.plus(dir.scaled(this.dist));
    const look = target.minus(eye);
    const h = Math.hypot(look.x, look.z);
    return { eye, yaw: Math.atan2(-look.x, -look.z), pitch: Math.atan2(look.y, h) };
  }
}

/**
 * Raycast matcher for blocks that would hide the bot from the camera: leaves, glass and the like.
 * Opaque blocks don't: from inside rock the viewer culls the rock's faces, so a camera that ends up
 * underground shows a cutaway of the bot in its tunnel. (With a matcher, prismarine-world's raycast
 * returns the block without the hit point, so this works it out.)
 */
function hidesBot(block: any, iter: any): boolean {
  if (block.boundingBox !== 'block' || !block.transparent) return false;
  const hit = iter.intersect(block.shapes, block.position);
  if (!hit) return false;
  block.intersect = hit.pos;
  return true;
}

function wrapAngle(a: number): number {
  return Math.atan2(Math.sin(a), Math.cos(a));
}

export async function startViewer(bot: Bot, opts: ViewerOptions): Promise<ViewerHandle> {
  const express = pvRequire('express');
  const { Server } = pvRequire('socket.io');
  const { setupRoutes } = pvRequire('./lib/common');
  // Server-side pieces only: ./viewer (index) also loads the three.js renderer, which needs the
  // native canvas package.
  const { WorldView } = pvRequire('./viewer/lib/worldView');
  const { supportedVersions, getVersion } = pvRequire('./viewer/lib/version');

  const viewDistance = opts.viewDistance ?? 6;
  const native = getVersion(bot.version) !== null;
  const viewerVersion: string = native ? bot.version : supportedVersions[supportedVersions.length - 1];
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
  setupRoutes(app, '');
  const server = http.createServer(app);
  const io = new Server(server, { path: '/socket.io' });

  const entityPacket = (e: Entity) => ({ id: e.id, name: e.name, pos: e.position, width: e.width, height: e.height, username: e.username });

  io.on('connection', (socket: any) => {
    socket.emit('version', viewerVersion);
    const worldView = new WorldView(world, viewDistance, bot.entity.position, socket);
    void worldView.init(bot.entity.position);

    const sendPosition = () => {
      socket.emit('position', { pos: bot.entity.position, yaw: bot.entity.yaw, addMesh: true });
      worldView.updatePosition(bot.entity.position);
    };
    let camTimer: NodeJS.Timeout | undefined;
    if (opts.camera === 'follow') {
      // The client aims its orbit controls on the first position event with y > 0 and drops them on
      // the first camera event; send the former first so it does not touch the dropped controls.
      const p = bot.entity.position;
      socket.emit('position', { pos: { x: p.x, y: Math.max(p.y, 1), z: p.z } });
      const cam = new FollowCamera(bot);
      camTimer = setInterval(() => {
        if (!bot.entity) return;
        const { eye, yaw, pitch } = cam.step();
        socket.emit('position', { pos: eye.offset(0, -1.6, 0), yaw, pitch });
      }, 50);
    }
    const handlers: Record<string, (...args: any[]) => void> = {
      move: sendPosition,
      entitySpawn: (e: Entity) => e !== bot.entity && socket.emit('entity', entityPacket(e)),
      entityMoved: (e: Entity) => socket.emit('entity', { id: e.id, pos: e.position, pitch: e.pitch, yaw: e.yaw }),
      entityGone: (e: Entity) => socket.emit('entity', { id: e.id, delete: true }),
      chunkColumnLoad: (pos: Vec3) => worldView.loadChunk(pos),
      blockUpdate: (oldBlock: any, newBlock: any) => {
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
