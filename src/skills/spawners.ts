// Mob spawners in the Overworld: a dungeon's zombie or skeleton cage, a mineshaft's cave spider one, a
// stronghold's silverfish one. A player who comes on one breaks it (a pickaxe does it in a second or
// two), or, when it can't be got at, mines somewhere else. Recording 37 mined iron and hunted beside a
// cave spider spawner at y -6 for two and a half minutes: ten cave spiders killed in four fights, then
// a swarm of seven killed it, with its new iron pickaxe and chestplate on it.
//
// (Not in the Nether: a blaze spawner is where the rods come from, and the blaze stage works by it.)

import type { Bot } from 'mineflayer';
import type { Vec3 } from 'vec3';
import pathfinderPkg from 'mineflayer-pathfinder';
import { forgetZone, markAvoid } from '../bot/danger.js';
import { dimensionOf } from '../goals/curriculum.js';
import { sightOf } from '../bot/sightings.js';
import { deepInRock, explore, undergroundIn } from './base.js';
import { abortable, abortableWithin, checkAbort, gotoGoal, timeLeft } from './helpers.js';
import { fmt } from './progression.js';
import { SkillError, type SkillContext, type SkillDef } from './types.js';

const { goals } = pathfinderPkg;

export interface SpawnerSeen {
  pos: Vec3;
  /** The mob in the cage, when the server sent the block's data ('cave_spider', 'zombie', ...). */
  mob?: string;
  dist: number;
}

/** What the cage holds: the server sends it with the block, so that the client can show it spinning. */
export function spawnerMob(bot: Bot, p: Vec3): string | undefined {
  try {
    const be = (bot.blockAt(p) as unknown as { blockEntity?: Record<string, unknown> } | null)?.blockEntity as
      | { SpawnData?: { entity?: { id?: unknown }; id?: unknown }; SpawnPotentials?: Array<{ data?: { entity?: { id?: unknown } } }> }
      | undefined;
    const id = be?.SpawnData?.entity?.id ?? be?.SpawnData?.id ?? be?.SpawnPotentials?.[0]?.data?.entity?.id;
    return typeof id === 'string' && id ? id.replace(/^minecraft:/, '') : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Spawners within range in the Overworld in plain sight (see sightOf: a face open toward the bot's
 * eyes and nothing solid between), nearest first; none in the Nether or the End. bot.findBlocks finds
 * them through rock, as no player can. (On the diamond bench, spot 4, the bot went for a zombie
 * spawner 20 blocks off and three walks at it got stuck 12 blocks short; whether it could see the
 * spawner from where it stood is not known.)
 */
export function spawnersNear(bot: Bot, range = 20): SpawnerSeen[] {
  if (dimensionOf(bot) !== 'overworld' || !bot.entity) return [];
  const id = bot.registry.blocksByName.spawner?.id;
  if (id === undefined) return [];
  const me = bot.entity.position;
  return bot
    .findBlocks({ matching: id, maxDistance: range, count: 8 })
    .filter((pos) => sightOf(bot, pos, [id])?.equals(pos))
    .slice(0, 4)
    .map((pos) => ({ pos, mob: spawnerMob(bot, pos), dist: pos.offset(0.5, 0.5, 0.5).distanceTo(me) }))
    .sort((a, b) => a.dist - b.dist);
}

/**
 * Break the spawner, keep away from it, or neither (tried both twice already): a pickaxe, 12 health or
 * more and no more than 3 mobs round it to break it; and for a cage of archers (skeletons, strays,
 * bogged; or a cage whose mob the server didn't say), a chestplate on or a shield, which stop their
 * arrows. Side run 2's bot, just back from a death with nothing on, went for a skeleton spawner 20
 * blocks off at full health with a stone sword: its skeletons shot it down to half a heart, and a
 * player with no armour keeps away from one.
 */
export function spawnerChoice(o: { pickaxe: boolean; health: number; crowd: number; mob?: string; covered: boolean; breaks: number; leaves: number }): { act: 'break' | 'leave'; why?: string } | undefined {
  const archers = !o.mob || /^(skeleton|stray|bogged|parched)$/.test(o.mob);
  const why = !o.pickaxe ? 'no pickaxe' : o.health < 12 ? `health ${Math.round(o.health)}` : o.crowd > 3 ? `${o.crowd} mobs round it` : archers && !o.covered ? "no chestplate or shield against its skeletons' arrows" : undefined;
  if (!why && o.breaks < 2) return { act: 'break' };
  if (o.leaves < 2) return { act: 'leave', why: why ?? 'could not break it' };
  return undefined;
}

/**
 * A spawner turn a reflex broke into (a mob from the cage, most often) was no try at breaking it or
 * at keeping away: it is not counted, four times at most per spawner. Recording 85's bot, 5 blocks
 * from a zombie spawner 14 blocks from its portal, had both of its breaks cut short by zombies from
 * the cage, killed them at full health, and then was sent away from the spawner, 2 blocks off,
 * "could not break it", and back down to its portal past it.
 */
export function refundSpawnerTry(t: { breaks: number; leaves: number; refunds?: number }, act: 'break' | 'leave'): boolean {
  if ((t.refunds ?? 0) >= 4) return false;
  t.refunds = (t.refunds ?? 0) + 1;
  if (act === 'break') t.breaks = Math.max(0, t.breaks - 1);
  else t.leaves = Math.max(0, t.leaves - 1);
  return true;
}

export function describeSpawner(s: SpawnerSeen): string {
  return `${s.mob ? `${s.mob} ` : ''}spawner at ${fmt(s.pos)}`;
}

const PICKAXES = ['netherite_pickaxe', 'diamond_pickaxe', 'iron_pickaxe', 'stone_pickaxe', 'golden_pickaxe', 'wooden_pickaxe'];

function bestPickaxe(bot: Bot) {
  const items = bot.inventory.items();
  for (const name of PICKAXES) {
    const it = items.find((i) => i.name === name);
    if (it) return it;
  }
  return undefined;
}

/**
 * breakSpawner(range = 24): walk up to the nearest mob spawner and break it with the best pickaxe, as
 * a player does: it keeps sending mobs (four at a time, every 10 to 40 s) until it is gone.
 */
export async function breakSpawner(ctx: SkillContext, range: unknown = 24): Promise<string> {
  const { bot } = ctx;
  const r = Math.max(4, Math.min(48, Number(range) || 24));
  const sp = spawnersNear(bot, r)[0];
  if (!sp) throw new SkillError(`No mob spawner within ${r} blocks${dimensionOf(bot) === 'overworld' ? '' : ' (spawners are only broken in the Overworld)'}`);
  const what = describeSpawner(sp);
  const pick = bestPickaxe(bot);
  if (!pick) throw new SkillError(`No pickaxe to break the ${what} with (by hand it takes 25 s); make one, or keep away from it`);
  const centre = sp.pos.offset(0.5, 0.5, 0.5);
  const eyeTo = () => bot.entity.position.offset(0, 1.62, 0).distanceTo(centre);
  if (eyeTo() > 4.2) {
    try {
      await gotoGoal(ctx, new goals.GoalNear(sp.pos.x, sp.pos.y, sp.pos.z, 2), Math.min(30_000, timeLeft(ctx) - 8000));
    } catch (err) {
      checkAbort(ctx);
      if (eyeTo() > 4.5) throw new SkillError(`Could not get to the ${what} (${Math.round(eyeTo())} blocks off): ${(err as Error).message}`);
    }
  }
  const b = bot.blockAt(sp.pos);
  if (!b || b.name !== 'spawner') return `The ${what} is gone already`;
  if (!bot.canDigBlock(b)) throw new SkillError(`The ${what} is out of reach (${eyeTo().toFixed(1)} blocks)`);
  await abortable(ctx, bot.equip(pick, 'hand'));
  const expected = bot.digTime(b);
  await abortableWithin(ctx, bot.dig(b, true), Math.max(10_000, expected * 1.5 + 3000), `Breaking the ${what}`, () => bot.stopDigging());
  forgetZone(bot, sp.pos);
  const mob = sp.mob ? `${sp.mob}${/s$/.test(sp.mob) ? '' : 's'}` : 'mobs';
  return `Broke the ${what} with the ${pick.name} in ${(expected / 1000).toFixed(1)} s: no more ${mob} from it`;
}

const AWAY: Array<[string, number, number]> = [
  ['east', 1, 0],
  ['west', -1, 0],
  ['south', 0, 1],
  ['north', 0, -1],
];

/**
 * leaveSpawner(): keep away from the nearest mob spawner for 15 minutes (mining, exploring and the
 * pathfinder all go round it) and walk 40 blocks away from it. Down a mine (under rock, below y 40) it
 * tunnels 28 blocks away at its own level, as a player who comes on a dungeon while mining mines on
 * somewhere else, in place of climbing out to walk off: on the diamond bench (spot 4) keeping away
 * took the bot from y -12 to y 48 and from y -6 to y 43, each a whole call, before it dug back down.
 */
export async function leaveSpawner(ctx: SkillContext): Promise<string> {
  const { bot } = ctx;
  const sp = spawnersNear(bot, 32)[0];
  if (!sp) return 'No mob spawner within 32 blocks: nothing to leave';
  const what = describeSpawner(sp);
  const zone = markAvoid(bot, sp.pos, `a ${sp.mob ? `${sp.mob} ` : ''}spawner, its mobs swarm whoever comes near`, 24);
  if (zone.count === 1) zone.spawner = true;
  const me = bot.entity.position;
  const dx = me.x - (sp.pos.x + 0.5);
  const dz = me.z - (sp.pos.z + 0.5);
  const [dir] = AWAY.reduce((best, d) => (d[1] * dx + d[2] * dz > best[1] * dx + best[2] * dz ? d : best));
  let res: string;
  if (me.y < 40 && (undergroundIn(bot) || deepInRock(bot))) {
    const { tunnel } = await import('./progression.js');
    res = await tunnel(ctx, dir, 28);
  } else res = await explore(ctx, dir, 40);
  const now = Math.round(sp.pos.offset(0.5, 0.5, 0.5).distanceTo(bot.entity.position));
  return `Keeping away from the ${what} (now ${now} blocks off): ${res}`;
}

export const SPAWNER_SKILLS: SkillDef[] = [
  {
    name: 'breakSpawner',
    signature: 'breakSpawner(range = 24)',
    description:
      'Walk up to the nearest mob spawner (a dungeon, mineshaft or stronghold cage) and break it with the best pickaxe, so that it stops sending mobs. Overworld only.',
    keywords: ['spawner', 'dungeon', 'mineshaft', 'cave', 'spider', 'break', 'cage', 'silverfish'],
    source: 'base',
    run: breakSpawner,
  },
  {
    name: 'leaveSpawner',
    signature: 'leaveSpawner()',
    description: 'Keep away from the nearest mob spawner for 15 minutes and walk 40 blocks away from it (up out of the mine first), when it cannot be broken.',
    keywords: ['spawner', 'leave', 'away', 'avoid', 'swarm', 'mineshaft'],
    source: 'base',
    run: (ctx) => leaveSpawner(ctx),
  },
];
