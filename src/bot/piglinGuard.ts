// Blocks piglins guard. Breaking one (the server's Block.playerWillDestroy, for the block tag
// minecraft:guarded_by_piglins) calls PiglinAi.angerNearbyPiglins with no sight check: every piglin
// not busy with something else (fighting, looking a gold ingot over) inside the player's box grown by
// 16 blocks turns on the player, and each tells the adults round it. Gold armour does not help: it
// only keeps a piglin calm until something angers it. So a player in the Nether leaves the gold ore
// alone while piglins are about, seen or not (26.1's server jar, read with javap; the tag is in its
// data/minecraft/tags/block/guarded_by_piglins.json, with gold_ores holding nether_gold_ore).
import type { Bot } from 'mineflayer';
import type { Vec3 } from 'vec3';

/** The 26.1 tag minecraft:guarded_by_piglins, spelled out (copper chests and shulker boxes by name). */
export const GUARDED_BY_PIGLINS =
  /^(?:gold_block|raw_gold_block|gilded_blackstone|chest|trapped_chest|ender_chest|barrel|(?:deepslate_|nether_)?gold_ore|(?:\w+_)?shulker_box|(?:(?:exposed|weathered|oxidized)_)?(?:waxed_)?(?:(?:exposed|weathered|oxidized)_)?copper_chest)$/;

/** The anger box: the player's box (0.6 wide, 1.8 high) grown by 16, against a piglin's (0.6 by 1.95). */
const HALF = 16 + 0.3 + 0.3;
const UP = 1.8 + 16;
const DOWN = 16 + 1.95;

/** Would a piglin at `pig` be inside the anger box of a player standing at `feet`, give or take `slack`? */
export function inAngerBox(feet: { x: number; y: number; z: number }, pig: { x: number; y: number; z: number }, slack = 0): boolean {
  return (
    Math.abs(pig.x - feet.x) < HALF + slack &&
    Math.abs(pig.z - feet.z) < HALF + slack &&
    pig.y < feet.y + UP + slack &&
    pig.y > feet.y - DOWN - slack
  );
}

const cache = new WeakMap<Bot, { at: number; pigs: Array<{ id: number; position: Vec3 }> }>();

/** Piglins (adults and babies; not brutes or zombified ones, which this does not touch) loaded now. */
function piglins(bot: Bot, now = Date.now()): Array<{ id: number; position: Vec3 }> {
  const c = cache.get(bot);
  if (c && now - c.at < 500) return c.pigs;
  const pigs = Object.values(bot.entities ?? {})
    .filter((e) => e && e.name === 'piglin' && e.position && e.isValid !== false)
    .map((e) => ({ id: e.id, position: e.position }));
  cache.set(bot, { at: now, pigs });
  return pigs;
}

/** A piglin in the anger box of the bot where it stands now: the server's own rule for a block broken now. */
export function piglinInAngerBox(bot: Bot): { id: number; position: Vec3 } | undefined {
  const feet = bot.entity?.position;
  return feet ? piglins(bot).find((g) => inAngerBox(feet, g.position)) : undefined;
}

/**
 * A piglin that breaking the block at `p` would anger, if the block is one piglins guard: one in the
 * anger box of the bot where it stands, or of a player standing at the block itself with `reach`
 * blocks of slack (where the bot will stand to break it: next to it in a tunnel, a little farther
 * for ore it walks up to).
 */
export function guardingPiglin(bot: Bot, p: Vec3, reach = 2, name = bot.blockAt(p)?.name): { id: number; position: Vec3 } | undefined {
  if (!name || !GUARDED_BY_PIGLINS.test(name)) return undefined;
  const feet = bot.entity?.position;
  const at = { x: p.x + 0.5, y: p.y, z: p.z + 0.5 };
  return piglins(bot).find((g) => (feet && inAngerBox(feet, g.position)) || inAngerBox(at, g.position, reach));
}
