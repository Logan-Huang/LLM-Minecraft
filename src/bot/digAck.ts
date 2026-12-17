// Blocks the bot broke, as the server saw them. When mineflayer sends "finished digging" it sets the
// block to air in its own world at once, and never looks at the server's answer. The game's own
// client sets it to air at once too, but it numbers each dig, keeps the block the server last told it
// about, and when the server acknowledges the dig's number without having changed that block, puts the
// block back. A server short of ticks (ticks late, a pause) can count a dig as unfinished: it finishes
// the first such dig a few ticks later, and a second one while that one waits is dropped, with no word
// to the client. Two digs in a row are what a tunnel takes (head, then feet). The bot was then left
// with air in its world where the server had stone: its walks pressed into the stone and "had not
// moved", and a crafting table put down there was refused by the server, whose answer (stone, where the
// bot's world had air) mineflayer took for a block put down. Recording 91's bot, stuck in its own
// tunnel at y 12, was told "Placed a crafting table but it is out of reach" with the table still in
// its hand; recordings 89 and 71 and three runs before them had the same.
//
// So the bot's digs, placings and item uses carry numbers as the game's do, and when the server
// acknowledges a dig and has sent nothing for its cell meanwhile, the cell gets the block back.

import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { log } from '../log/logger.js';

type Pending = { pos: Vec3; seq: number; was: number; seen: boolean; at: number };
type RawClient = {
  write: (name: string, params: Record<string, unknown>) => void;
  on: (ev: string, f: (p: never) => void) => void;
};
type MultiPacket = {
  chunkCoordinates?: { x: number; y: number; z: number };
  chunkX?: number;
  chunkZ?: number;
  records: Array<number | { horizontalPos: number; y: number; blockId: number }>;
};

const key = (x: number, y: number, z: number) => `${x},${y},${z}`;

/**
 * The cells of a multi-block update, as mineflayer reads them (see its blocks plugin).
 * `threeD`: the packet gives the chunk section's x, y and z; `singleLong`: each record is one number.
 */
export function multiBlockCells(packet: MultiPacket, threeD: boolean, singleLong: boolean): Vec3[] {
  const base = threeD && packet.chunkCoordinates
    ? new Vec3(packet.chunkCoordinates.x, packet.chunkCoordinates.y, packet.chunkCoordinates.z)
    : new Vec3(packet.chunkX ?? 0, 0, packet.chunkZ ?? 0);
  return packet.records.map((r) => {
    let x: number, y: number, z: number;
    if (singleLong && typeof r === 'number') {
      z = (r >> 4) & 0x0f;
      x = (r >> 8) & 0x0f;
      y = r & 0x0f;
    } else {
      const rec = r as { horizontalPos: number; y: number };
      z = rec.horizontalPos & 0x0f;
      x = (rec.horizontalPos >> 4) & 0x0f;
      y = rec.y;
    }
    return base.scaled(16).offset(x, y, z);
  });
}

/**
 * The digs still waiting for the server's word, and what to do when it comes. Kept apart from the
 * bot so the rule can be tested without one.
 */
export class DigLedger {
  private readonly pending = new Map<string, Pending>();

  /** A dig sent as finished: `was` is the block state the bot's world held there before it. */
  sent(pos: Vec3, seq: number, was: number, now = Date.now()): void {
    this.pending.set(key(pos.x, pos.y, pos.z), { pos: pos.clone(), seq, was, seen: false, at: now });
  }

  /** The server sent the block at this cell. */
  serverSet(x: number, y: number, z: number): void {
    const p = this.pending.get(key(x, y, z));
    if (p) p.seen = true;
  }

  /** The server sent a whole chunk column, or the bot left it: its cells need nothing put back. */
  dropColumn(cx: number, cz: number): void {
    for (const [k, p] of this.pending) if (p.pos.x >> 4 === cx && p.pos.z >> 4 === cz) this.pending.delete(k);
  }

  clear(): void {
    this.pending.clear();
  }

  get size(): number {
    return this.pending.size;
  }

  /**
   * The server acknowledged every dig up to `seq`: the cells of those it never sent a block for, with
   * the state each held before. Cells it did send are done with.
   */
  acked(seq: number, now = Date.now()): Array<{ pos: Vec3; was: number }> {
    const back: Array<{ pos: Vec3; was: number }> = [];
    for (const [k, p] of this.pending) {
      if (p.seq <= seq) {
        this.pending.delete(k);
        if (!p.seen) back.push({ pos: p.pos, was: p.was });
      } else if (now - p.at > 10_000) {
        // An answer that never came (a reconnect): nothing to go on.
        this.pending.delete(k);
      }
    }
    return back;
  }
}

/** Number the bot's digs, placings and item uses, and put back cells whose digs the server dropped. */
export function installDigAck(bot: Bot): void {
  const client = bot._client as unknown as RawClient;
  const ledger = new DigLedger();
  let seq = 0;
  const raw = client.write.bind(client);
  client.write = (name, params) => {
    if (params && (name === 'block_place' || name === 'use_item' || (name === 'block_dig' && [0, 1, 2].includes(params.status as number)))) {
      params = { ...params, sequence: ++seq };
      if (name === 'block_dig' && params.status === 2) {
        const loc = params.location as { x: number; y: number; z: number } | undefined;
        const world = bot.world as unknown as { getBlockStateId?: (p: Vec3) => number | undefined } | undefined;
        if (loc && world?.getBlockStateId) {
          const pos = new Vec3(loc.x, loc.y, loc.z);
          const was = world.getBlockStateId(pos);
          if (typeof was === 'number' && was !== 0) ledger.sent(pos, seq, was);
        }
      }
    }
    return raw(name, params);
  };
  client.on('block_change', (p: { location: { x: number; y: number; z: number } }) => ledger.serverSet(p.location.x, p.location.y, p.location.z));
  client.on('multi_block_change', (p: MultiPacket) => {
    if (!ledger.size) return;
    const threeD = bot.supportFeature('usesMultiblock3DChunkCoords');
    const single = bot.supportFeature('usesMultiblockSingleLong');
    for (const c of multiBlockCells(p, threeD, single)) ledger.serverSet(c.x, c.y, c.z);
  });
  client.on('map_chunk', (p: { x: number; z: number }) => ledger.dropColumn(p.x, p.z));
  client.on('unload_chunk', (p: { chunkX: number; chunkZ: number }) => ledger.dropColumn(p.chunkX, p.chunkZ));
  client.on('respawn', () => ledger.clear());
  client.on('acknowledge_player_digging', (p: { sequenceId: number }) => {
    for (const { pos, was } of ledger.acked(p.sequenceId)) {
      const now = bot.blockAt(pos);
      // Only the bot's own air goes back: anything else came from somewhere the ledger did not see.
      if (!now || now.type !== 0) continue;
      const update = (bot as unknown as { _updateBlockState?: (p: Vec3, s: number) => void })._updateBlockState;
      if (!update) return;
      update(pos, was);
      log.debug(`dig at (${pos.x}, ${pos.y}, ${pos.z}): the server answered without breaking the ${bot.blockAt(pos)?.name ?? 'block'}; put back`);
    }
  });
}
