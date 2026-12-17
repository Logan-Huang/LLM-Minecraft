// Is the bot under water? The block at its eyes says so for open water, but a waterlogged block
// (dripleaf and glow lichen in lush caves, slabs, stairs) or a water plant (seagrass, kelp) holds
// water too. The air bar can't decide it alone, so it is only trusted together with water at the eyes.
//
// mineflayer 4.39 sets bot.oxygenLevel from the air of every entity whose data it is sent, not only
// the bot's: a dolphin swimming nearby read as 'air 286/20' while the bot drowned, and a mob drowning
// nearby read as 0 on dry land. trackAir keeps the bot's own air from its own entity data instead.
import type { Bot } from 'mineflayer';
import type { Block } from 'prismarine-block';
import type { Vec3 } from 'vec3';

const WATER_BLOCKS = new Set(['water', 'bubble_column', 'seagrass', 'tall_seagrass', 'kelp', 'kelp_plant']);

/** Water, or a block that holds water: plants that live in it and waterlogged blocks. */
export function isWaterBlock(b: Block | null | undefined): boolean {
  if (!b) return false;
  if (WATER_BLOCKS.has(b.name)) return true;
  const props = (b as unknown as { getProperties?: () => Record<string, unknown> }).getProperties?.();
  return props?.waterlogged === true || props?.waterlogged === 'true';
}

/**
 * Water with no air over it: going up from p (p's own block included) the water ends at a solid
 * block, or goes on past `reach` blocks. A flooded cave or tunnel, where a swimmer has no breath to
 * come up for (recording 70's bot drowned in one, let in by a walk that dug the block under it).
 * `cell` reads a block as water, air (or anything else open, or unloaded) or solid.
 */
export function sunkWater(cell: (x: number, y: number, z: number) => 'water' | 'air' | 'solid', p: Vec3, reach = 12): boolean {
  if (cell(p.x, p.y, p.z) !== 'water') return false;
  for (let dy = 1; dy <= reach; dy++) {
    const c = cell(p.x, p.y + dy, p.z);
    if (c === 'air') return false;
    if (c === 'solid') return true;
  }
  return true;
}

/**
 * How high water stands in its block (0 to 1), as the game measures it for eyes in water: a full
 * block with more water over it, 8/9 for a still block (a source, falling water, a plant or block
 * holding water), and less the further water has run: level 1 (just off a source) 7/9 down to level
 * 7 at 1/9.
 */
export function waterHeight(b: Block | null | undefined, above: Block | null | undefined): number {
  if (!isWaterBlock(b)) return 0;
  if (isWaterBlock(above)) return 1;
  if (b!.name !== 'water') return 8 / 9;
  const props = (b as unknown as { getProperties?: () => Record<string, unknown> }).getProperties?.();
  const level = Number(props?.level ?? 0);
  return (level >= 1 && level <= 7 ? 8 - level : 8) / 9;
}

/**
 * The bot's eyes are under water, as the game counts it for its air: water at a point a ninth of a
 * block under the eyes, standing higher than that point. The block at the eyes alone said so in a thin
 * run of water too: side run 19's bot, out of a lake bed in water run in from the side, its air full
 * (20/20) for 90 s, was "under water" all that while, and its leave-water reflex tried to get it out
 * three times over.
 */
export function headUnderWater(bot: Bot): boolean {
  const p = bot.entity.position.offset(0, 1.62 - 1 / 9, 0);
  const at = p.floored();
  const b = bot.blockAt(at);
  if (!isWaterBlock(b)) return false;
  return at.y + waterHeight(b, bot.blockAt(at.offset(0, 1, 0))) > p.y;
}

const AIR_TICKS = 300;
type AirState = { ticks: number };
const ownAir = new WeakMap<Bot, AirState>();

/** Air in 0..20 from the air supply in ticks (300 = full). */
export function airFromTicks(ticks: number): number {
  return Math.max(0, Math.min(20, Math.round(ticks / 15)));
}

/**
 * Keep the bot's own air: read it from data packets for the bot's own entity, reset it to full on a
 * respawn, and make bot.oxygenLevel read it, so mineflayer's writes from other entities are dropped.
 */
export function trackAir(bot: Bot): void {
  const state: AirState = { ticks: AIR_TICKS };
  ownAir.set(bot, state);
  bot._client.on('entity_metadata', (packet: { entityId: number; metadata: { key: number; value: unknown }[] }) => {
    if (!bot.entity || packet.entityId !== bot.entity.id) return;
    const keys = (bot.registry?.entitiesByName?.player as { metadataKeys?: string[] } | undefined)?.metadataKeys;
    const index = keys?.indexOf('air_supply') ?? -1;
    for (const m of packet.metadata) if (m.key === (index >= 0 ? index : 1) && typeof m.value === 'number') state.ticks = m.value;
  });
  bot.on('respawn', () => {
    state.ticks = AIR_TICKS;
  });
  Object.defineProperty(bot, 'oxygenLevel', { configurable: true, enumerable: true, get: () => airFromTicks(state.ticks), set: () => {} });
  // Where the bot last had its head out of water: the way back to air it knows is there.
  const timer = setInterval(() => {
    try {
      if (bot.entity?.position && bot.health > 0 && !headUnderWater(bot)) breaths.set(bot, { pos: bot.entity.position.clone(), at: Date.now() });
    } catch {
      /* not in the world yet */
    }
  }, 250);
  timer.unref?.();
  bot.once('end', () => clearInterval(timer));
}

const breaths = new WeakMap<Bot, { pos: Vec3; at: number }>();

/** What the game adds to a player's speed down each tick while sneak is held in water (goDownInWater). */
export const DIVE_PULL = 0.04;

/**
 * Sneak held in water pulls the bot down, as the game's own client does for a player who holds
 * shift to dive (0.04 a tick more downward speed: about 3.7 blocks a second against 0.5 sinking
 * idle). The physics mineflayer runs leaves this out, so a swim down a flooded passage only sank:
 * a late-chain bot, swimming out of a flooded cave by a way that went 3 to 6 blocks down before it
 * went across to the air, took 8 to 11 s on the way down and drowned the second time.
 */
export function guardDive(bot: Bot): void {
  bot.on('physicsTick', () => {
    const e = bot.entity as unknown as { velocity?: Vec3; isInWater?: boolean; onGround?: boolean } | undefined;
    if (!e?.velocity || !e.isInWater || e.onGround || bot.health <= 0) return;
    if (bot.getControlState('sneak')) e.velocity.y -= DIVE_PULL;
  });
}

/** Where and when the bot last had its head out of water (kept by trackAir). */
export function lastBreath(bot: Bot): { pos: Vec3; at: number } | undefined {
  return breaths.get(bot);
}

/** Air, 20 = full: the bot's own when trackAir runs, else mineflayer's reading capped at full. */
export function readAir(bot: Bot): number {
  const state = ownAir.get(bot);
  if (state) return airFromTicks(state.ticks);
  const air = bot.oxygenLevel ?? 20;
  return air > 20 ? 20 : air;
}
