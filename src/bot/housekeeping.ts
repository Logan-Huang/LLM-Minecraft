// Small chores a player does without thinking (the ideas behind Wurst's AutoArmor and AutoDrop):
// put on armour that is better than what is worn, and drop junk when the inventory is almost full,
// so that useful drops are not left lying on the ground because there is no room for them.

import type { Bot } from 'mineflayer';
import type { Item } from 'prismarine-item';
import { Vec3 } from 'vec3';
import { ARMOR_SLOTS, ARMOR_TIERS } from './gear.js';
import { log } from '../log/logger.js';
import { lookSent } from './aim.js';

const WORN_SLOT: Record<string, number> = { head: 5, torso: 6, legs: 7, feet: 8 };
// A golden helmet counts as an iron one (the same 2 armour points): worn for the piglins, it is not
// swapped back for an iron one carried (and the other way round).
const tierOf = (name: string | undefined) => (name === 'golden_helmet' ? ARMOR_TIERS.indexOf('iron') : name ? ARMOR_TIERS.indexOf(name.split('_')[0]!) : -1);

/** Armour in the inventory that beats what is worn in its slot (lower tier index is better). */
export function armourUpgrades(bot: Bot): Array<{ item: Item; dest: 'head' | 'torso' | 'legs' | 'feet' }> {
  const out: Array<{ item: Item; dest: 'head' | 'torso' | 'legs' | 'feet' }> = [];
  const items = bot.inventory.items();
  for (const [piece, dest] of ARMOR_SLOTS) {
    const candidates = items.filter((i) => i.name.endsWith(`_${piece}`) && tierOf(i.name) >= 0);
    if (!candidates.length) continue;
    const best = candidates.sort((a, b) => tierOf(a.name) - tierOf(b.name))[0]!;
    const worn = bot.inventory.slots[WORN_SLOT[dest]!]?.name;
    if (!worn || tierOf(best.name) < tierOf(worn)) out.push({ item: best, dest });
  }
  return out;
}

/** Put on every armour upgrade (and a shield in the off-hand). Returns what was put on. */
export async function wearBest(bot: Bot): Promise<string[]> {
  const done: string[] = [];
  for (const { item, dest } of armourUpgrades(bot)) {
    await bot.equip(item, dest);
    done.push(item.name);
  }
  const shield = bot.inventory.items().find((i) => i.name === 'shield');
  if (shield && bot.inventory.slots[45]?.name !== 'shield') {
    await bot.equip(shield, 'off-hand');
    done.push('shield');
  }
  return done;
}

/** Free slots in the main inventory and hotbar. */
export function freeSlots(bot: Bot): number {
  let n = 0;
  for (let i = bot.inventory.inventoryStart; i < bot.inventory.inventoryEnd; i++) if (!bot.inventory.slots[i]) n++;
  return n;
}

/** Never worth carrying. */
const ALWAYS_JUNK = new Set([
  'poisonous_potato',
  'dead_bush',
  'wheat_seeds',
  'beetroot_seeds',
  'pumpkin_seeds',
  'melon_seeds',
  'tall_grass',
  'short_grass',
  'fern',
  // The ground cover of newer forests and deserts, picked up with every tree felled (recording 28's
  // bag, full at the obsidian, held leaf litter and wildflowers).
  'leaf_litter',
  'short_dry_grass',
  'tall_dry_grass',
  'bush',
  'firefly_bush',
  // What a tunnel through a crimson or warped forest picks up: recording 50's full bag in the Nether
  // held crimson roots, wart blocks and a stem beside 64 netherrack, and the netherrack went. (Wart
  // blocks build as well as netherrack: see KEEP.)
  'crimson_roots',
  'warped_roots',
  'nether_sprouts',
  'weeping_vines',
  'twisting_vines',
  'crimson_fungus',
  'warped_fungus',
]);
/** Worth some, not stacks of: how many to keep. */
const KEEP: Record<string, number> = {
  dirt: 32,
  coarse_dirt: 0,
  rooted_dirt: 0,
  gravel: 16,
  sand: 8,
  red_sand: 0,
  andesite: 0,
  diorite: 0,
  granite: 0,
  tuff: 0,
  calcite: 0,
  // Two stacks of each, as of cobblestone: the blocks for the Nether (see the planner's "blocks for
  // the Nether"), dug out of the deepslate round a portal built down by the lava lakes.
  cobbled_deepslate: 128,
  cobblestone: 128,
  netherrack: 64,
  // The nether skills build with these too (with netherrack); the rest only weighs the bag down.
  blackstone: 32,
  basalt: 32,
  // Blocks to bridge and pillar with like netherrack (see FILLER_BLOCKS). Dropped as junk, they left
  // recording 62's bot, on a perch in a crimson forest, with nothing to bridge with: its legs stopped
  // at "a gap ahead" every way, call after call, 7 blocks over a fortress's floors.
  nether_wart_block: 32,
  warped_wart_block: 32,
  // And soul soil (a blaze bench bot dropped 19 on the way across a soul sand valley and ran out of
  // blocks on its bridge there). Not soul sand: it slows whoever walks on it.
  soul_soil: 32,
  smooth_basalt: 0,
  soul_sand: 0,
  // Dug out of a bastion's walls on the way through, and the Nether's ores a player leaves be.
  polished_blackstone_bricks: 0,
  cracked_polished_blackstone_bricks: 0,
  polished_blackstone_brick_stairs: 0,
  polished_blackstone_brick_slab: 0,
  gilded_blackstone: 0,
  magma_block: 0,
  quartz: 0,
  // A stem or two makes the planks for sticks there (a new pickaxe), not more.
  crimson_stem: 4,
  warped_stem: 4,
  end_stone: 64,
  pointed_dripstone: 0,
  dripstone_block: 0,
  mud: 0,
  moss_block: 0,
  rotten_flesh: 8,
  spider_eye: 0,
  bone: 8,
  arrow: 128,
  // Four stacks of 16 (enough for nine blazes at 3 a hit). Every snow layer dug on a snowy walk adds
  // one: recording 85's bag, back from the Nether on a snowy peak, held 84 in 6 slots, and with
  // nothing else to give up the stone mined for the Nether had nowhere to go (5 failures in a turn,
  // "There are no defined chest locations!"). Snow blocks and mushrooms nothing uses.
  snowball: 64,
  snow_block: 0,
  brown_mushroom: 0,
  red_mushroom: 0,
  flint: 8,
  clay_ball: 0,
  kelp: 0,
  seagrass: 0,
  // Nothing the agent makes uses them (no compass, no enchanting), and a fortress's fences come off
  // with every way dug through its walls. Recording 69's bag, full back at the surface after the
  // Nether, held 15 nether brick fence, 13 redstone and 7 lapis: it killed 30 animals in 33 turns
  // and picked up none of the meat, with nothing that counted as junk to throw out.
  nether_brick_fence: 0,
  redstone: 0,
  lapis_lazuli: 0,
};
/**
 * A bag with no room for what is being mined: less of the bulk, as a player throws out a stack of
 * cobblestone to pick up the ore. At the gravel, recording 46's bag had no slot free, nearly all of it
 * within what is kept (123 cobblestone, 63 cobbled deepslate, 11 dirt among it); each makeRoom dropped
 * the few cobblestone over (1, 3, then 2), which freed one slot, the stone dug on the way to the
 * gravel filled it, and the gravel had nowhere to go (5 failures in one turn, the last "There are no
 * defined chest locations!").
 */
const TIGHT_KEEP: Record<string, number> = {
  dirt: 0,
  gravel: 8,
  cobbled_deepslate: 32,
  // Short of a full stack: the stone dug on the way to the ore goes onto it, not into the slot freed.
  cobblestone: 48,
  crafting_table: 1,
  netherrack: 32,
  blackstone: 0,
  basalt: 0,
  nether_wart_block: 16,
  warped_wart_block: 16,
  rotten_flesh: 4,
  bone: 0,
  // The 32 that stand in for a bow's arrows (the bow-and-arrows milestone), not more.
  snowball: 32,
  raw_copper: 0,
  // Kept toward a gold helmet while none is had (see junk): 45 make one.
  gold_nugget: 0,
  // Nothing the agent makes uses them (no leather armour, no books).
  rabbit_hide: 0,
  leather: 0,
};
const isFlowerOrSapling = (n: string) =>
  /_sapling$|^(dandelion|poppy|blue_orchid|allium|azure_bluet|\w+_tulip|oxeye_daisy|cornflower|lily_of_the_valley|torchflower|wildflowers|pink_petals|cactus_flower|\w+_eyeblossom)$/.test(n);

const TOOL_KINDS = ['pickaxe', 'axe', 'shovel', 'sword', 'hoe'];
/**
 * Wooden and golden tools with a better one of the kind in the bag: a player throws the wooden
 * pickaxe away once there is an iron one. A stone tool is kept (the spare stone pickaxe is for the
 * plain rock, so the iron one lasts for the ore).
 */
function supersededTools(names: Set<string>): Set<string> {
  const out = new Set<string>();
  for (const kind of TOOL_KINDS) {
    const better = ['stone', 'iron', 'diamond', 'netherite'].some((t) => names.has(`${t}_${kind}`));
    if (!better) continue;
    for (const t of ['wooden', 'golden']) if (names.has(`${t}_${kind}`)) out.add(`${t}_${kind}`);
  }
  return out;
}

/** What to drop to make room: item name and how many. */
export function junk(bot: Bot, tight = false): Array<{ name: string; type: number; count: number }> {
  const totals = new Map<string, { type: number; count: number }>();
  for (const i of bot.inventory.items()) {
    const t = totals.get(i.name) ?? { type: i.type, count: 0 };
    t.count += i.count;
    totals.set(i.name, t);
  }
  const out: Array<{ name: string; type: number; count: number }> = [];
  const superseded = supersededTools(new Set(totals.keys()));
  // Tight: a stone sword beside an iron or better one too (the spare stone pickaxe stays, unless it
  // is all but worn out); wool beside the bed made of it (only a bed is), and eggs with a bow and
  // arrows to shoot instead. Recording 62's bag, no slot free in a mine, held 3 wool beside its bed,
  // an egg, a rabbit hide, 2 leather and a stone pickaxe with 6 uses left beside an iron and a diamond
  // one, and only 3 diorite to give up: each makeRoom freed a slot, the stone dug on the way filled
  // it, and the iron ore 1 block off was not got, 4 times in a turn ("There are no defined chest
  // locations!").
  if (tight) {
    const better = (kind: string) => ['iron', 'diamond', 'netherite'].some((t) => totals.has(`${t}_${kind}`));
    if (better('sword')) superseded.add('stone_sword');
    const stonePicks = bot.inventory.items().filter((i) => i.name === 'stone_pickaxe');
    const p = stonePicks[0] as unknown as { maxDurability?: number; durabilityUsed?: number } | undefined;
    if (stonePicks.length === 1 && better('pickaxe') && p?.maxDurability && p.maxDurability - (p.durabilityUsed ?? 0) <= 10) superseded.add('stone_pickaxe');
    if ([...totals.keys()].some((n) => n.endsWith('_bed'))) for (const n of totals.keys()) if (n.endsWith('_wool')) superseded.add(n);
    if (totals.has('bow') && totals.has('arrow')) superseded.add('egg');
    // Wart blocks beside the netherrack kept: one kind to build with is enough.
    if ((totals.get('netherrack')?.count ?? 0) >= 32) for (const n of ['nether_wart_block', 'warped_wart_block']) superseded.add(n);
  }
  // Gold nuggets toward a gold helmet, while none is worn or carried: 45 make one, and the Nether's
  // gold ore drops them a few at a time on the way through it.
  const goldHelmet = totals.has('golden_helmet') || bot.inventory.slots[5]?.name === 'golden_helmet';
  for (const [name, t] of totals) {
    const keep =
      name === 'gold_nugget' && !goldHelmet
        ? 45
        : ALWAYS_JUNK.has(name) || superseded.has(name)
        ? 0
        : isFlowerOrSapling(name)
          ? name.endsWith('_sapling')
            ? 4
            : 0
          : tight && TIGHT_KEEP[name] !== undefined
            ? TIGHT_KEEP[name]
            : KEEP[name];
    if (keep === undefined) continue;
    if (t.count > keep) out.push({ name, type: t.type, count: t.count - keep });
  }
  return out.sort((a, b) => b.count - a.count);
}

/**
 * Lava a toss lands in, as a player throws junk into it: 1.5 blocks off or more and within a
 * toss, no higher than the feet, in sight. A pile dropped on the ground where the bot stays (an enderman hunter's nook) is
 * picked straight back up: one bot dropped 1,026 netherrack and had 1,051 back a turn later, its
 * bag full again with pearls still to pick up.
 */
export function lavaToToss(bot: Bot, skip: (p: Vec3) => boolean = () => false): Vec3 | undefined {
  const lava = (bot as unknown as { registry?: { blocksByName?: Record<string, { id: number }> } }).registry?.blocksByName?.lava?.id;
  if (lava === undefined || typeof bot.findBlocks !== 'function') return undefined;
  const me = bot.entity.position;
  return bot
    .findBlocks({ matching: lava, maxDistance: 6, count: 40 })
    .filter((p) => {
      const flat = Math.hypot(p.x + 0.5 - me.x, p.z + 0.5 - me.z);
      return !skip(p) && flat >= 1.5 && flat <= 4.5 && p.y <= Math.floor(me.y) && p.y >= Math.floor(me.y) - 4 && tossPitch(flat, me.y + 1.62 - (p.y + 0.9)).miss < 0.4;
    })
    .find((p) => {
      const b = bot.blockAt(p);
      return Boolean(b && bot.canSeeBlock(b));
    });
}

/**
 * How far off a tossed stack lands, horizontally, `drop` blocks below the eyes, thrown at `pitch`
 * (up positive, as mineflayer has it). A toss leaves 0.3 below the eyes at 0.3 blocks a tick along
 * the look, plus 0.1 up; an item falls 0.04 a tick faster each tick and keeps 98% of its speed.
 */
export function tossLanding(pitch: number, drop: number): number {
  let vx = 0.3 * Math.cos(pitch);
  let vy = 0.3 * Math.sin(pitch) + 0.1;
  let x = 0;
  let y = -0.3;
  for (let t = 0; t < 80; t++) {
    vy -= 0.04;
    if (y + vy <= -drop) return x + vx * ((y + drop) / -vy);
    x += vx;
    y += vy;
    vx *= 0.98;
    vy *= 0.98;
  }
  return x;
}

/**
 * The pitch at which a toss lands nearest `dist` blocks off and `drop` below the eyes, and how far
 * from it that is. Looking straight at lava drops the stack short of anything over 2 blocks off.
 */
export function tossPitch(dist: number, drop: number): { pitch: number; miss: number } {
  let best = { pitch: -Math.PI / 4, miss: Infinity };
  for (let deg = -70; deg <= 50; deg += 2) {
    const pitch = (deg * Math.PI) / 180;
    const miss = Math.abs(tossLanding(pitch, drop) - dist);
    if (miss < best.miss) best = { pitch, miss };
  }
  return best;
}

/** A covered hole the junk was tossed into: the cell it lands in, and how to shut it after. */
export interface JunkHole {
  at: Vec3;
  cover: () => Promise<void>;
}

/** What `dropJunk` can call on: a hole dug beside the bot where there is no room to throw. */
export interface DropOptions {
  hole?: () => Promise<JunkHole | undefined>;
  /**
   * With no lava, no hole and no room to throw: drop it on the floor along the most open way all the
   * same, the pile noted for the pathfinder to keep off. For a bag with no free slot at all, where
   * the next ore or obsidian mined would be left lying: in recording 28 the bot, deep in a tunnel by
   * a lava lake, found no spot for a hole, kept its junk, and left the five obsidian it cast and
   * mined over the next two turns on the ground.
   */
  pile?: boolean;
  /** Keep less of the bulk (TIGHT_KEEP), for a bag the usual junk leaves full. */
  tight?: boolean;
  /** Never these this time: what is being mined, and what it drops. */
  spare?: string[];
}

/** Yaws (mineflayer's: 0 looks towards -z) a toss can go along, behind the bot first. */
function tossYaws(bot: Bot): number[] {
  const back = bot.entity.yaw + Math.PI;
  return [0, 1, -1, 2, -2, 3, -3, 4].map((k) => back + (k * Math.PI) / 4);
}

/**
 * How far a toss along `yaw` has before it meets a block: cells open at the feet and the head,
 * from the bot's own outwards, up to `max`. With no world to look at, all of it.
 */
export function openRun(bot: Bot, yaw: number, max = 6): number {
  if (typeof bot.blockAt !== 'function') return max;
  const me = bot.entity.position;
  const dx = -Math.sin(yaw);
  const dz = -Math.cos(yaw);
  for (let s = 0.5; s <= max; s += 0.5) {
    for (const dy of [0.2, 1.2]) {
      const b = bot.blockAt(new Vec3(Math.floor(me.x + dx * s), Math.floor(me.y + dy), Math.floor(me.z + dz * s)));
      if (!b || b.boundingBox !== 'empty' || b.name === 'water' || b.name === 'lava') return s - 0.5;
    }
  }
  return max;
}

/**
 * How far out along `yaw` the floor ends over a drop at least `deep` blocks down (the edge of a ledge
 * or a perch), within `max` and with nothing in the way at the feet or the head; undefined: none.
 * Water under it is no drop: what falls in floats.
 */
export function edgeRun(bot: Bot, yaw: number, max = 3, deep = 4): number | undefined {
  if (typeof bot.blockAt !== 'function') return undefined;
  const me = bot.entity.position;
  const dx = -Math.sin(yaw);
  const dz = -Math.cos(yaw);
  const fy = Math.floor(me.y + 0.01);
  for (let s = 0.5; s <= max; s += 0.5) {
    const cx = Math.floor(me.x + dx * s);
    const cz = Math.floor(me.z + dz * s);
    if (cx === Math.floor(me.x) && cz === Math.floor(me.z)) continue;
    for (const dy of [0, 1]) {
      const b = bot.blockAt(new Vec3(cx, fy + dy, cz));
      if (!b || b.boundingBox !== 'empty' || b.name === 'water' || b.name === 'lava') return undefined;
    }
    let open = 0;
    for (let d = 1; d <= deep; d++) {
      const b = bot.blockAt(new Vec3(cx, fy - d, cz));
      if (!b || b.boundingBox !== 'empty' || b.name === 'water' || b.name === 'bubble_column') break;
      open++;
    }
    if (open >= deep) return s;
  }
  return undefined;
}

/** Room to throw junk clear of where it will walk: 3.5 blocks open, behind the bot if there. */
const ROOM = 3.5;

/** Lava cells a toss missed lately (the stack landed beside it): not aimed at again for 2 minutes. */
const missedLava = new WeakMap<Bot, Map<string, number>>();
const key = (p: Vec3) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;

/**
 * Drop junk until at least `want` slots are free (or nothing is left to drop), where it won't be
 * picked straight back up: into lava if a toss reaches some; else thrown along the most open way,
 * behind the bot if that is open; where there is no room to throw (a tunnel, a shaft), into a hole
 * dug beside the bot and covered over (`opts.hole`), as an item two blocks down is out of a player's
 * pickup reach. With none of those it keeps the junk, unless `opts.pile`. Where the stacks really landed is watched and
 * noted for the pathfinder to keep off. In recording 25 the bot dropped the same 180 cobbled
 * deepslate twice in 9 s, and "50 into lava" three times in 34 s, picking each pile back up.
 */
/**
 * Toss `count` of an item, the smallest stacks first and whole, so that a slot comes free: mineflayer's
 * toss takes from the first stack it finds, and "dropped 1 cobblestone" from a bag of 64 and 1 left the
 * 1 where it was and 63 beside it, no slot freer (recording 62, eight such drops in a turn at the iron).
 */
async function tossSome(bot: Bot, j: { name: string; type: number; count: number }): Promise<void> {
  let left = j.count;
  if (typeof bot.tossStack === 'function') {
    const stacks = bot.inventory.items().filter((i) => i.name === j.name).sort((a, b) => a.count - b.count);
    for (const st of stacks) {
      if (st.count > left) break;
      await bot.tossStack(st);
      left -= st.count;
    }
  }
  if (left > 0) await bot.toss(j.type, null, left);
}

export async function dropJunk(bot: Bot, want = 4, opts: DropOptions = {}): Promise<string[]> {
  const dropped: string[] = [];
  const list = junk(bot, opts.tight).filter((j) => !opts.spare?.includes(j.name));
  if (!list.length) return dropped;
  const now = Date.now();
  const missed = missedLava.get(bot) ?? new Map<string, number>();
  missedLava.set(bot, missed);
  for (const [k, until] of missed) if (until < now) missed.delete(k);
  const lava = lavaToToss(bot, (p) => missed.has(key(p)));
  const me = bot.entity.position;
  let where = '';
  let hole: JunkHole | undefined;
  let aim: { yaw: number; pitch: number } | undefined;
  let overEdge = false;
  if (lava) {
    const at = lava.offset(0.5, 0.9, 0.5);
    aim = { yaw: Math.atan2(-(at.x - me.x), -(at.z - me.z)), pitch: tossPitch(Math.hypot(at.x - me.x, at.z - me.z), me.y + 1.62 - at.y).pitch };
    where = ' into lava';
  } else {
    const runs = tossYaws(bot).map((yaw) => ({ yaw, run: openRun(bot, yaw) }));
    const open = runs.find((r) => r.run >= ROOM);
    // Under a roof (a tunnel, a cave) a pile on the floor is on the way back: into a hole with it.
    const low = typeof bot.blockAt === 'function' && bot.blockAt(me.floored().offset(0, 2, 0))?.boundingBox === 'block';
    // On a ledge or a perch, over the side, as a player does: thrown along the floor, it lies where
    // the bot walks next. Recording 62's bot, on a perch over a 19-block drop, threw 18 wart blocks
    // along it five times in four minutes and walked back over them each time.
    const edge = low ? undefined : tossYaws(bot).map((yaw) => ({ yaw, s: edgeRun(bot, yaw) })).find((r) => r.s !== undefined);
    if (!edge && (low || !open) && opts.hole) hole = await opts.hole().catch(() => undefined);
    if (edge) {
      aim = { yaw: edge.yaw, pitch: tossPitch(Math.min(edge.s! + 1, 4), 1.62).pitch };
      where = ' over the edge';
      overEdge = true;
    } else if (hole) {
      // Through the opening at floor level, a little short of its middle: on into the far wall and
      // down. Aimed at the bottom instead, the stacks crossed the floor half a block out, on the rim,
      // and were picked back up.
      const at = hole.at.offset(0.5, 0, 0.5);
      const here = bot.entity.position;
      const flatTo = Math.hypot(at.x - here.x, at.z - here.z);
      aim = { yaw: Math.atan2(-(at.x - here.x), -(at.z - here.z)), pitch: tossPitch(Math.max(0.6, flatTo - 0.15), here.y + 1.62 - (hole.at.y + 2)).pitch };
      where = ' into a covered hole';
    } else if (open) {
      // Out past the pickup reach, short of the first block; flat under a low ceiling.
      const dist = Math.min(open.run - 0.5, 4);
      aim = { yaw: open.yaw, pitch: Math.min(tossPitch(dist, 1.62).pitch, low ? 0 : 0.6) };
    } else {
      // At least 1.5 blocks out, past the pickup reach of a bot that stays where it is: nearer, it is
      // picked straight back up two seconds later.
      const longest = runs.sort((a, b) => b.run - a.run)[0];
      if (!opts.pile || !longest || longest.run < 2) return dropped;
      const dist = Math.min(longest.run - 0.5, 4);
      aim = { yaw: longest.yaw, pitch: Math.min(tossPitch(dist, 1.62).pitch, 0) };
      where = ' on the floor';
    }
  }
  // The stacks as they leave: item entities that appear while tossing.
  const spawned = new Set<number>();
  const onSpawn = (e: { id: number; name?: string }) => {
    if (e.name === 'item') spawned.add(e.id);
  };
  const watch = typeof bot.on === 'function';
  if (watch) bot.on('entitySpawn', onSpawn as never);
  try {
    await bot.look(aim.yaw, aim.pitch, true);
    await lookSent(bot as never);
    for (const j of list) {
      if (freeSlots(bot) >= want && dropped.length) break;
      await tossSome(bot, j);
      dropped.push(`${j.count} ${j.name}${where}`);
    }
    if (watch && dropped.length) await new Promise((r) => setTimeout(r, 900));
    // Into a hole: until every stack is down at the bottom (2.5 s more at most). The server tells
    // where a falling item is about once a second; the cover put over the top cell on a stack still
    // falling through it pushes the stack back up to the bot. A full-bag bot in a netherrack shaft
    // had one of its 3 stacks seen at 1.4 blocks up, covered, and 64 netherrack back in its bag.
    const low = () => [...spawned].every((id) => {
      const p = bot.entities?.[id]?.position;
      return !p || p.y <= hole!.at.y + 0.9;
    });
    for (let t = 0; hole && watch && dropped.length && t < 2500 && !low(); t += 100) await new Promise((r) => setTimeout(r, 100));
  } finally {
    if (watch) bot.removeListener('entitySpawn', onSpawn as never);
  }
  // Where they came to rest: stacks still about after a toss into lava missed it, and ones still at
  // the rim missed the hole.
  const landed = [...spawned].map((id) => bot.entities?.[id]?.position).filter((p): p is Vec3 => Boolean(p));
  // Over the edge, the ones still falling (well below the feet by now) are gone; ones still up on the
  // ledge missed it.
  const stray = hole ? landed.filter((p) => p.y > hole!.at.y + 0.9) : overEdge ? landed.filter((p) => p.y > me.y - 1.5) : landed;
  if (landed.length) log.debug(`dropJunk: ${landed.length} stacks${where} at ${landed.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)}`).join(' ')}`);
  if (lava && stray.length) missed.set(key(lava), now + 120_000);
  const seen = new Set<string>();
  for (const p of stray) {
    if (seen.has(key(p))) continue;
    seen.add(key(p));
    notePile(bot, p);
  }
  if (!lava && !hole && dropped.length && !spawned.size) {
    // Not watched: where it lands by the throw (about 3 blocks out), for the pathfinder to keep off.
    const d = tossLanding(aim.pitch, 1.62);
    notePile(bot, new Vec3(me.x - Math.sin(aim.yaw) * d, me.y, me.z - Math.cos(aim.yaw) * d));
  }
  if (hole && dropped.length) {
    await hole.cover().catch((e: Error) => log.debug(`dropJunk: the hole at ${hole!.at} was left open: ${e.message}`));
    // Covered, it is still within pickup reach of a bot walking or digging past it (pickup goes
    // through rock): noted, so the pathfinder and the staircase keep off where they can.
    notePile(bot, hole.at.offset(0.5, 0, 0.5));
    if (stray.length) dropped.push(`(${stray.length} of the ${spawned.size} stacks missed the hole)`);
  }
  return dropped;
}

/**
 * Piles of junk the bot dropped on the ground, kept until they despawn (5 minutes). Walking within
 * a block or so of one picks it all up again: a bot that dropped 397 cobblestone ran back over it
 * from a creeper and had all 397 back, its bag full again.
 */
const piles = new WeakMap<Bot, Array<{ at: Vec3; until: number }>>();
const PILE_MS = 5 * 60_000;

export function notePile(bot: Bot, at: Vec3, now = Date.now()): void {
  const list = (piles.get(bot) ?? []).filter((p) => p.until > now);
  list.push({ at, until: now + PILE_MS });
  piles.set(bot, list.slice(-12));
}

/** How far across from the middle of cell `p` the nearest dropped pile within 2.5 blocks up or down lies (Infinity: none). */
export function pileDistance(bot: Bot, p: { x: number; y: number; z: number }, now = Date.now()): number {
  let best = Infinity;
  for (const q of piles.get(bot) ?? []) {
    if (q.until > now && Math.abs(q.at.y - p.y) <= 2.5) best = Math.min(best, Math.hypot(q.at.x - p.x - 0.5, q.at.z - p.z - 0.5));
  }
  return best;
}

/** A dropped pile within reach of a bot standing at `p` (the pickup reach plus a little), if any. */
export function nearPile(bot: Bot, p: { x: number; y: number; z: number }, now = Date.now()): boolean {
  return pileDistance(bot, p, now) <= 2.5;
}

/** Pathfinder step cost: keep off the junk piles where there is another way (a cost, not a ban). */
export function pileStepCost(bot: Bot): (block: { position?: Vec3 } | null) => number {
  return (block) => (block?.position && nearPile(bot, block.position) ? 8 : 0);
}
