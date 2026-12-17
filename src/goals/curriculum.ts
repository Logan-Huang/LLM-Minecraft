// Milestones in order, from a fresh world to the Ender Dragon. Completion is always decided by
// check() against inventory or world state, never by what the LLM says.

import type { Bot } from 'mineflayer';
import type { IndexedData } from 'minecraft-data';
import { countItem, inventoryCounts, normalizeName } from '../bot/inventory.js';
// Food that hurts (or risks hurting) when eaten is not counted as a food supply.
import { BAD_FOOD } from '../bot/gear.js';
import { cookingNear } from '../bot/cooking.js';

export interface CheckContext {
  bot: Bot;
  mcData: IndexedData;
  inv: Record<string, number>;
  count(name: string): number;
  has(name: string, n?: number): boolean;
  /** Is a block of this type within `radius` blocks of the bot? */
  blockNearby(name: string, radius?: number): boolean;
  /** "overworld", "the_nether" or "the_end". */
  dimension: string;
  /** Armour worn: head, chest, legs, feet (item name or undefined). */
  worn: { head?: string; chest?: string; legs?: string; feet?: string };
  /** Hunger points of the safe food carried (raw chicken, rotten flesh and the like excluded). */
  foodPoints: number;
  /** Things the agent saw happen (src/agent/world.ts), e.g. dragonKilled. */
  flags: Record<string, unknown>;
}

export interface Milestone {
  id: string;
  title: string;
  /** Instruction shown to the LLM. */
  goal: string;
  /** Human-readable description of check(), shown to the LLM. */
  doneWhen: string;
  check(c: CheckContext): boolean;
  /**
   * Earlier milestones this one being done implies, even if their own checks fail now: the items
   * they asked for get used up on the way (logs become planks, obsidian becomes a portal, eyes of
   * ender go into the portal frame).
   */
  implies?: string[];
  /**
   * What must still hold once the bot is past this milestone. When it stops holding in the
   * Overworld (everything lost in a death), the milestone is worked on again before going on, as a
   * player re-makes a pickaxe and a sword and finds food before anything else.
   */
  keep?(c: CheckContext): boolean;
  /**
   * What must still hold in the Nether, for the few things worth going back through the portal for
   * (see regearTarget): nothing is made there, it is fetched from the Overworld. Looser than `keep`,
   * which is what a bot takes through: one that went in with just enough is not sent straight back.
   */
  keepInNether?(c: CheckContext): boolean;
  /** The last milestone (by id) for which `keep` matters; it is not re-made for later ones. */
  keepUntil?: string;
  /**
   * Later milestones (by id), past `keepUntil`, for which `keep` matters again: what a bot respawned
   * in the Overworld after a death in the End makes again before going back through the portal.
   */
  keepAgainAt?: string[];
  /**
   * A milestone a player puts off when the world doesn't offer it yet (no sheep about for a bed).
   * After `afterTurns` turns or more, the last 3 of them with `progress` not going up, it is set
   * aside and the next one taken up. It is taken up again once `resumeWhen` holds (sheep in sight,
   * 3 wool), and marked done whenever its check passes.
   */
  setAside?: {
    afterTurns: number;
    /** Why it stalls, for the log and the model ("no sheep found"). */
    why: string;
    /** When it is taken up again, for the log and the model. */
    resumeText: string;
    progress(c: CheckContext): number;
    resumeWhen(c: CheckContext): boolean;
    /**
     * Subgoals that are work on it. A turn on anything else (going back for items after a death,
     * sleeping, a sword, leggings) does not use up its turns: the world has not yet been found
     * wanting. Searching ("explore") always counts. Without it every turn counts.
     */
    work?: RegExp;
    /** Put off at once, without the turns, when this holds as the milestone comes up (`putOffWhy` says why). */
    putOffWhen?(c: CheckContext): boolean;
    putOffWhy?: string;
    /**
     * What it would be set aside for lacking is carried, or on its way (night brings the spiders): it
     * gets three times the turns (they went on smelting, on a detour, on waiting) before it counts as
     * stalled.
     */
    inHand?(c: CheckContext): boolean;
    /**
     * Where a turn counts as looking for what it lacks (the bow's chickens and spiders are out on
     * the surface). With this, it is set aside only after 3 turns picked there, or three times its
     * turns in all (a climb that never gets there does not hold it for ever). Recording 50 climbed
     * 120 blocks up from its portal for the bow, 7 turns of climbing and tunnelling, set the bow
     * aside the moment it came out, without a turn spent looking, and went all the way back down.
     */
    lookHere?(c: CheckContext): boolean;
  };
}

/** Turns spent on one milestone, and how its progress went (for Milestone.setAside). */
export interface StallTrack {
  id: string;
  /** Times it has been picked as the milestone to work on, this one included. */
  turns: number;
  best: number;
  /** Picks since its progress last went up. */
  sinceRise: number;
  /** Picks where it could be looked for (Milestone.setAside.lookHere), when that is given. */
  looked?: number;
}

/**
 * Count one more pick of milestone `id`, whose progress now reads `progress`. `stalled` once it has
 * had `afterTurns` turns or more and the last `window` of them didn't raise the progress.
 */
export function trackStall(
  track: StallTrack | undefined,
  id: string,
  progress: number,
  afterTurns: number,
  window = 3,
  lookedHere?: boolean,
): { track: StallTrack; stalled: boolean } {
  const here = lookedHere ? 1 : 0;
  if (!track || track.id !== id) return { track: { id, turns: 1, best: progress, sinceRise: 0, ...(lookedHere === undefined ? {} : { looked: here }) }, stalled: false };
  const rose = progress > track.best;
  const next: StallTrack = { id, turns: track.turns + 1, best: Math.max(track.best, progress), sinceRise: rose ? 0 : track.sinceRise + 1 };
  if (lookedHere !== undefined) next.looked = (track.looked ?? 0) + here;
  const searched = lookedHere === undefined || next.looked! >= window || next.turns - 1 >= 3 * afterTurns;
  return { track: next, stalled: next.sinceRise >= window && next.turns - 1 >= afterTurns && searched };
}

/**
 * Out under the sky in the Overworld, or under no more than trees: nothing but air, leaves, logs
 * and plants for 40 blocks over the head. Where chickens walk and spiders roam at night.
 */
export function underTheSky(c: CheckContext): boolean {
  const bot = c.bot;
  if (c.dimension !== 'overworld' || !bot?.entity?.position || typeof bot.blockAt !== 'function') return false;
  const p = bot.entity.position.floored();
  for (let dy = 2; dy <= 40; dy++) {
    const b = bot.blockAt(p.offset(0, dy, 0));
    if (!b) return p.y + dy > 319;
    if (b.boundingBox === 'block' && !/leaves|_log$|_wood$|mushroom_block|vine|snow$/.test(b.name)) return false;
  }
  return true;
}

/**
 * Does the turn just done (its subgoal) use up a turn of `aside`? Recording 44's bot had the bow
 * stage set aside "after 11 turns without progress", 4 of them on the bow: the rest went on getting
 * its things back after a death, a night's sleep, a sword and leggings. Recording 42's gold helmet
 * went so after 4 turns on leggings and a climb for wood.
 */
export function usesUpATurn(aside: NonNullable<Milestone['setAside']>, subgoal: string | undefined): boolean {
  if (!aside.work || !subgoal) return true;
  return aside.work.test(subgoal) || /explor|look (?:for|around)|search/i.test(subgoal);
}

/** The most wool of one colour carried. */
function woolOfOneColour(c: CheckContext): number {
  return Math.max(0, ...Object.entries(c.inv).filter(([n]) => n.endsWith('_wool')).map(([, n]) => n));
}

const ARMOR = { head: 5, chest: 6, legs: 7, feet: 8 } as const;

export function dimensionOf(bot: Bot): string {
  return String(bot.game?.dimension ?? 'overworld').replace(/^minecraft:/, '');
}

export function makeCheckContext(bot: Bot, mcData: IndexedData, flags: Record<string, unknown> = {}): CheckContext {
  const inv = inventoryCounts(bot);
  const slot = (i: number) => bot.inventory?.slots?.[i]?.name ?? undefined;
  let foodPoints = 0;
  for (const [name, n] of Object.entries(inv)) {
    const food = mcData.foodsByName?.[name];
    if (food && !BAD_FOOD.has(name)) foodPoints += food.foodPoints * n;
  }
  return {
    bot,
    mcData,
    inv,
    count: (name) => countItem(bot, name),
    has: (name, n = 1) => countItem(bot, name) >= n,
    blockNearby: (name, radius = 32) => {
      const id = mcData.blocksByName[name]?.id;
      return id !== undefined && bot.findBlock({ matching: id, maxDistance: radius }) !== null;
    },
    dimension: dimensionOf(bot),
    worn: { head: slot(ARMOR.head), chest: slot(ARMOR.chest), legs: slot(ARMOR.legs), feet: slot(ARMOR.feet) },
    foodPoints,
    flags,
  };
}

const PICKAXE_RANK: Record<string, number> = { wooden: 1, golden: 1, stone: 2, iron: 3, diamond: 4, netherite: 5 };
const MATERIAL_RANK: Record<string, number> = { wooden: 1, golden: 1, leather: 1, chainmail: 2, stone: 2, copper: 2, iron: 3, diamond: 4, netherite: 5 };

/** Has a pickaxe at least as good as `tier`. */
export function hasPickaxe(c: CheckContext, tier: keyof typeof PICKAXE_RANK): boolean {
  return hasTool(c, 'pickaxe', tier);
}

/** Has a tool or armour piece of this kind ("sword", "chestplate"...) of at least this material. */
export function hasTool(c: CheckContext, kind: string, tier: string): boolean {
  const need = MATERIAL_RANK[tier] ?? 99;
  const re = new RegExp(`^(\\w+?)_${kind}$`);
  return Object.keys(c.inv).some((name) => {
    const m = re.exec(name);
    return m !== null && (MATERIAL_RANK[m[1]!] ?? 0) >= need;
  });
}

function wearsAtLeast(c: CheckContext, part: keyof CheckContext['worn'], tier: string): boolean {
  const item = c.worn[part];
  const m = item ? /^(\w+?)_(helmet|chestplate|leggings|boots)$/.exec(item) : null;
  return m !== null && (MATERIAL_RANK[m[1]!] ?? 0) >= (MATERIAL_RANK[tier] ?? 99);
}

/**
 * Gold for the helmet in hand: raw, smelted, or left cooking in a furnace near by (10 s an ingot
 * outlasts an action). Side run 15 set the helmet aside with 4 ingots carried and the fifth still in
 * the furnace, went into the Nether bare-headed and died to the piglins there.
 */
function goldInHand(c: CheckContext): number {
  // Nine nuggets make an ingot: the Nether's gold ore drops them, a few at a time.
  return c.count('raw_gold') + c.count('gold_ingot') + cookingNear(c.bot, 'raw_gold') + Math.floor(c.count('gold_nugget') / 9);
}

/** Gold ore (either kind) within `radius` blocks. */
function goldOreNear(c: CheckContext, radius: number): boolean {
  return c.blockNearby('deepslate_gold_ore', radius) || c.blockNearby('gold_ore', radius);
}

/** Nothing for the Nether made yet: no blaze rods, pearls or eyes (after them, gold is no use). */
function beforeTheNether(c: CheckContext): boolean {
  return ['blaze_rod', 'blaze_powder', 'ender_pearl', 'ender_eye'].every((n) => c.count(n) === 0);
}

/**
 * The obsidian for the portal is still at hand: 10 carried, or a lit portal near. Until then a bot
 * that lost its obsidian in a death makes it again, with the pickaxes that takes. Recording 78's bot
 * fell down its own shaft 21 s after its 10th obsidian, lost all of it, made its gear again and then
 * failed 276 turns in 46 minutes on "A portal frame needs 10 obsidian (have 0)".
 */
function portalObsidian(c: CheckContext): boolean {
  return c.count('obsidian') >= 10 || c.blockNearby('nether_portal', 16);
}

const START = ['wood', 'crafting_table', 'wooden_pickaxe'];
const EYES = ['blaze_rods', 'ender_pearls', 'eyes_of_ender'];

/**
 * The curriculum, from a fresh world to the Ender Dragon. Milestones are done in order; each check
 * looks at the inventory or the world, never at what the LLM says.
 */
export const CURRICULUM: Milestone[] = [
  {
    id: 'wood',
    title: 'Get wood',
    goal: 'Collect at least 5 logs from trees.',
    doneWhen: 'inventory has 5 or more logs of any wood type',
    check: (c) => c.count('log') >= 5,
  },
  {
    id: 'crafting_table',
    title: 'Crafting table',
    goal: 'Craft a crafting table (logs → planks → crafting table).',
    doneWhen: 'a crafting_table is in inventory or placed within 32 blocks',
    check: (c) => c.has('crafting_table') || c.blockNearby('crafting_table', 32),
    implies: ['wood'],
  },
  {
    id: 'wooden_pickaxe',
    title: 'Wooden pickaxe',
    goal: 'Craft a wooden pickaxe.',
    doneWhen: 'inventory has a wooden pickaxe or any better pickaxe',
    check: (c) => hasPickaxe(c, 'wooden'),
    implies: ['wood', 'crafting_table'],
  },
  {
    id: 'stone_pickaxe',
    title: 'Stone pickaxe',
    goal: 'Mine cobblestone with the wooden pickaxe and craft a stone pickaxe.',
    doneWhen: 'inventory has a stone pickaxe or any better pickaxe',
    check: (c) => hasPickaxe(c, 'stone'),
    keep: (c) => hasPickaxe(c, 'stone'),
    implies: START,
  },
  {
    id: 'stone_sword',
    title: 'A weapon',
    goal: 'Craft a stone sword (2 cobblestone and a stick) so fights end quickly. Keep some spare cobblestone too.',
    doneWhen: 'inventory has a stone or better sword',
    check: (c) => hasTool(c, 'sword', 'stone'),
    keep: (c) => hasTool(c, 'sword', 'stone') || hasTool(c, 'axe', 'stone'),
  },
  {
    id: 'furnace',
    title: 'Furnace',
    goal: 'Craft a furnace from 8 cobblestone (at a crafting table). Keep it with you or place it at your base.',
    doneWhen: 'a furnace is in inventory or placed within 32 blocks',
    check: (c) => c.has('furnace') || c.blockNearby('furnace', 32),
  },
  {
    id: 'food',
    title: 'Food supply',
    goal:
      'Build up food: hunt cows, pigs, sheep or chickens (attack("cow")...) and cook the meat in a furnace (smeltItem("beef")), ' +
      'or gather bread, apples, carrots or potatoes. Cooked meat restores much more hunger than raw.',
    doneWhen: 'the safe food carried adds up to 20 or more hunger points (cooked beef is 8, bread 5; raw chicken and rotten flesh do not count)',
    check: (c) => c.foodPoints >= 20,
    keep: (c) => c.foodPoints >= 8,
  },
  {
    id: 'torches',
    title: 'Torches',
    goal:
      'Make at least 8 torches (a stick on top of coal or charcoal gives 4). Coal ore is common in stone near the surface; ' +
      'charcoal comes from smelting logs. Light up caves and your shelter so mobs do not spawn there.',
    doneWhen: 'inventory has 8 or more torches',
    check: (c) => c.count('torch') >= 8,
  },
  {
    id: 'bed',
    title: 'A bed',
    goal:
      'Get a bed to carry: 3 wool of one colour (kill sheep, or shear them with shears from 2 iron ingots) and 3 planks at a crafting table, ' +
      'or take one from a village (mineBlock("bed", 1)). ' +
      'From now on, when night falls, sleep in it (sleepInBed() places it, sleeps and picks it up again in the morning): ' +
      'the night is skipped instead of fought through, and the bed becomes your respawn point.',
    doneWhen: 'a bed is in the inventory (one left standing in a village stays behind when you move on)',
    check: (c) => Object.keys(c.inv).some((n) => n.endsWith('_bed')),
    // No sheep about: go on to the iron and make the bed when sheep turn up (one bot spent 6 turns
    // exploring for its last 2 wool).
    setAside: {
      afterTurns: 3,
      why: 'no sheep found',
      work: /\bbed\b|wool|sheep|shear/i,
      resumeText: 'sheep are in sight or 3 wool of one colour are carried',
      progress: (c) => woolOfOneColour(c),
      resumeWhen: (c) => {
        if (c.dimension !== 'overworld') return false;
        if (woolOfOneColour(c) >= 3) return true;
        const me = c.bot.entity?.position;
        return Boolean(me && Object.values(c.bot.entities ?? {}).some((e) => e.name === 'sheep' && e.position.distanceTo(me) < 24));
      },
    },
  },
  {
    id: 'iron_pickaxe',
    title: 'Iron pickaxe',
    goal:
      'Mine at least 3 iron ore (with a stone pickaxe; it is common in caves, around y 16 and in mountains; deepslate iron ore below y 0), ' +
      'smelt the raw iron into ingots and craft an iron pickaxe. Get extra iron while you are there: the next milestones need 12 more.',
    doneWhen: 'inventory has an iron or better pickaxe',
    check: (c) => hasPickaxe(c, 'iron'),
    // Worn out (250 uses) or lost before the diamonds: diamond ore needs one. After that only while
    // the diamonds for a pickaxe to mine obsidian with may be needed again (see portalObsidian).
    keep: (c) => hasPickaxe(c, 'iron') || portalObsidian(c),
    keepUntil: 'nether_portal',
  },
  {
    id: 'iron_armor',
    title: 'Armour and shield',
    goal:
      'Craft and wear an iron chestplate (8 iron ingots) and craft a shield (1 iron ingot and 6 planks). Put on any other armour you can make ' +
      '(equipBest("armor")) and hold the shield in your off-hand (equipBest("shield")).',
    doneWhen: 'an iron or better chestplate is worn and a shield is carried',
    check: (c) => wearsAtLeast(c, 'chest', 'iron') && c.has('shield'),
    // Lost in a death (run 14 went on bare for 30 minutes after one) or the shield broken: make
    // them again. A chestplate carried but not yet put on still counts.
    keep: (c) => (wearsAtLeast(c, 'chest', 'iron') || ['iron', 'diamond', 'netherite'].some((t) => c.has(`${t}_chestplate`))) && c.has('shield'),
  },
  {
    id: 'water_bucket',
    title: 'Water bucket',
    goal:
      'Craft a bucket (3 iron ingots) and fill it from a water source block (fillBucket("water")). It breaks long falls, puts out fire, ' +
      'and turns lava into obsidian.',
    doneWhen: 'inventory has a water bucket',
    check: (c) => c.has('water_bucket'),
    // Not made again for the milestones after it (the obsidian stage fills its own bucket), but before
    // going back into the End after a death there, where water at the feet keeps endermen off and
    // breaks falls. A test bot (job1111) died there, came back with no bucket, and two endermen took it
    // from 20 health to 1 in 5 s on the island; it died there again.
    keep: (c) => c.has('water_bucket'),
    keepUntil: 'water_bucket',
    keepAgainAt: ['ender_dragon'],
  },
  {
    id: 'bow_arrows',
    title: 'Bow and arrows',
    goal:
      'Make a bow (3 sticks + 3 string: spiders drop string, and roam at night; a cobweb cut with a sword drops it too) and at least 32 ' +
      'arrows (flint from gravel + a stick + a feather from chickens make 4). Blazes hover out of sword reach over the fortress lava: ' +
      'with a bow, a fight shoots them. Later the arrows shoot down the end crystals and the dragon, so have 32 again before going into the End ' +
      '(there is no way back). 32 snowballs do as well.',
    doneWhen: 'a bow and 32 or more arrows (or 32 snowballs)',
    check: (c) => (c.count('bow') >= 1 && c.count('arrow') >= 32) || c.count('snowball') >= 32,
    // Lost in a death (or shot away), made again before going back for the blazes, as a player does
    // not go back to a spawner with only a sword. Recording 73's bot lost its 32 snowballs in lava in
    // the Nether, came back with a bow it made but no arrows, and sat in its walls by the spawner for
    // an hour with 7 to 13 blazes about, killing none. Given up after its turns like the first time.
    keep: (c) => (c.count('bow') >= 1 && c.count('arrow') >= 8) || c.count('snowball') >= 8,
    // Shot away at the fortress: back through the portal for more once too few are left for one more
    // blaze (a blaze takes three or four arrows, or seven snowballs). Recording 75's bot went back in
    // with 8 arrows, had 2 left 16 minutes later and none two minutes after that, killing no blaze
    // with them, and went on walled in by the fortress with its sword. Given up, as in the Overworld,
    // after its turns without progress (and not taken up while given up or set aside), so a bot with
    // no chickens about is not sent to and fro.
    keepInNether: (c) => (c.count('bow') >= 1 && c.count('arrow') >= 4) || c.count('snowball') >= 7,
    keepUntil: 'blaze_rods',
    // And before going back into the End after a death there, for the crystals still standing: the
    // same test bot went back with a bow it made from string it had and a few arrows.
    keepAgainAt: ['ender_dragon'],
    // No chickens or spiders about: into the Nether with the sword, and the bow when they turn up,
    // or before the stronghold at the latest.
    setAside: {
      afterTurns: 6,
      why: 'no chickens or spiders found',
      // The climb up for it and the tunnel round a blocked climb are its own (the planner sends the
      // bot up for the bow's makings).
      work: /\bbow\b|arrow|string|spider|feather|chicken|flint|gravel|cobweb|snow|surface|tunnel/i,
      resumeText: 'chickens are in sight, or the eyes of ender are made, back in the Overworld',
      lookHere: underTheSky,
      progress: (c) => (c.count('bow') ? 40 : 0) + c.count('arrow') + 4 * c.count('string') + c.count('flint') + c.count('feather') + c.count('snowball'),
      // Spiders come out at dusk (13000) and roam until dawn: with no bow made yet, near dusk or at
      // night in the Overworld it gets three times the turns, as a player waits for the night they
      // need. Recording 43 set the bow aside at 10437 with no string, two minutes before dusk, and
      // went into the Nether with only the sword.
      inHand: (c) => {
        const t = c.bot?.time?.timeOfDay;
        return c.count('bow') === 0 && c.dimension === 'overworld' && typeof t === 'number' && t >= 10_000 && t < 23_000;
      },
      resumeWhen: (c) => {
        if (c.dimension !== 'overworld') return false;
        if (c.count('ender_eye') >= 12) return true;
        const me = c.bot.entity?.position;
        return Boolean(me && Object.values(c.bot.entities ?? {}).some((e) => e.name === 'chicken' && e.position.distanceTo(me) < 24));
      },
      // Not put off for a portal deep in a mine any more: the bow comes first, as a player brings
      // one to a fortress. Gone in with only a sword, the bot in recording 36 had ten to sixteen
      // blazes round it at a spawner and was killed by them; the climb that lost recording 32 its
      // portal is now followed by a walk back to the portal it saved.
      // Made up top, after the water bucket and before the dig for diamonds, as a player gets a bow
      // ready before going down: recording 50 filled its bucket among chickens at dusk, made its
      // portal 60 blocks down, then climbed 120 blocks back up for the bow (set aside at once) and
      // went all the way down again, 11 minutes in all.
    },
  },
  {
    id: 'diamond_pickaxe',
    title: 'Diamond pickaxe',
    goal:
      'Find at least 3 diamonds and craft a diamond pickaxe (it is the only pickaxe that mines obsidian). Diamond ore is deep: the best ' +
      'level is around y -58 (bedrock starts at -64). Dig down in a staircase, never straight down, then mine along a tunnel at that level. ' +
      'Lava pools are common down there: carry the water bucket, and do not dig into blocks you cannot see behind. Mark your way back.',
    doneWhen: 'inventory has a diamond or netherite pickaxe',
    check: (c) => hasPickaxe(c, 'diamond'),
    // Obsidian needs it: recording 63's bot lost its diamond pickaxe in a death at the obsidian stage,
    // and every obsidian turn after that failed at once ("Obsidian can only be mined with a diamond
    // pickaxe"), hundreds in a row. Until the portal is lit, unless its obsidian is at hand.
    keep: (c) => hasPickaxe(c, 'diamond') || portalObsidian(c),
    keepUntil: 'nether_portal',
  },
  {
    id: 'obsidian',
    title: 'Obsidian',
    goal:
      'Collect 10 obsidian with the diamond pickaxe (enough for a portal frame without corners). Obsidian forms where water meets a lava ' +
      'source: pour water from your bucket onto still lava (lava pools at the bottom of caves around y -54 and lower, or on the surface), then mine it. ' +
      'Mining obsidian takes about 9 seconds per block.',
    doneWhen: 'inventory has 10 or more obsidian (or a lit nether portal is within 16 blocks)',
    check: (c) => c.count('obsidian') >= 10 || c.blockNearby('nether_portal', 16),
    // Lost before the portal is lit (see portalObsidian). Obsidian close by may be a frame already
    // up and out, or part built (recording 61's bot built one and had no flint and steel to light
    // it): buildNetherPortal lights such a frame, so it is not made again then.
    keep: (c) => portalObsidian(c) || c.blockNearby('obsidian', 12),
    keepUntil: 'nether_portal',
    implies: ['diamond_pickaxe'],
  },
  {
    id: 'nether_portal',
    title: 'Nether portal',
    goal:
      'Build a nether portal and light it. The frame is obsidian, 4 wide and 5 tall, standing upright, with a 2 by 3 opening (the 4 corners may be left out): ' +
      'two blocks along the bottom, three up each side, two along the top. Light it with flint and steel (iron ingot + flint; flint drops from gravel) ' +
      'on the inside of the bottom frame: useItemOn("flint_and_steel", bottomBlockPosition).',
    doneWhen: 'a lit nether portal is within 16 blocks (or you are in the Nether)',
    check: (c) => c.blockNearby('nether_portal', 16) || c.dimension === 'the_nether',
    implies: ['diamond_pickaxe', 'obsidian'],
  },
  {
    id: 'gold_helmet',
    title: 'Gold helmet',
    goal:
      'Craft and wear a golden helmet (5 gold ingots): piglins in the Nether attack a player who wears no gold, and leave one who does alone ' +
      '(unless it hits them, or opens a chest or breaks gold near them). It protects as well as an iron helmet. Gold ore is common at diamond ' +
      'level (deepslate_gold_ore): mine 5, smelt the raw gold (smeltItem("raw_gold", "auto", 5)), craft the helmet and put it on (bot.equip(helmet, "head")).',
    doneWhen: 'a piece of gold armour is worn',
    check: (c) => Object.values(c.worn).some((n) => n?.startsWith('golden_')),
    // Made again after a death while the blaze rods are still to come: the fortress is reached across
    // the Nether's wastes, where piglins live. Recording 75's bot lost its helmet in lava at 67:15, made
    // its pickaxe, sword, food, armour and bow again, and went back through at 98:32 in an iron
    // chestplate alone, toward a fortress 280 blocks off. Not past the blaze rods: the pearls are hunted
    // on the surface by night and in warped forests, where piglins do not live.
    keep: (c) => Object.values(c.worn).some((n) => n?.startsWith('golden_')),
    keepUntil: 'blaze_rods',
    // Gold that is close by, as a player picks it up on the way: not a search of its own. Down where
    // the portal is cast (at the lava, around y -54) there is nearly always some within reach;
    // elsewhere it waits until some is seen.
    setAside: {
      afterTurns: 4,
      why: 'no gold ore within reach',
      work: /gold|helmet/i,
      resumeText: 'gold ore is in sight, before the Nether',
      // Smelting is progress (an ingot counts twice a raw one). Recording 42's bot came to it with 6
      // raw gold, spent 4 turns on iron leggings and a climb for wood, and it was set aside for "no gold
      // ore within reach"; taken up again, 6 raw gold became 4 ingots and 1 raw (1 in the furnace), and
      // it was set aside again: raw plus ingots had gone down.
      progress: (c) => c.count('raw_gold') + 2 * (c.count('gold_ingot') + cookingNear(c.bot, 'raw_gold')) + 12 * c.count('golden_helmet'),
      inHand: (c) => c.count('golden_helmet') > 0 || goldInHand(c) >= 5,
      // A turn with gold ore in reach (or the gold carried) is one that could get it. Made again after a
      // death, the bot is back on the surface, often hundreds of blocks from the portal cast deep down
      // where the gold is: its turns on the way there count only after 12. Taken up the first time, gold
      // is always in reach (put off at once otherwise, see putOffWhen).
      lookHere: (c) => goldOreNear(c, 32) || c.count('golden_helmet') > 0 || goldInHand(c) >= 5,
      // In the Nether too once the gold for it is carried (nuggets from its gold ore, picked up on the
      // way): the helmet is made there, as a player does. Recording 88's bot went back into the Nether
      // with none, the gold helmet set aside twice for no gold ore within reach, and a piglin killed
      // it there with 23 gold nuggets in its bag.
      resumeWhen: (c) =>
        beforeTheNether(c) && (c.count('golden_helmet') > 0 || goldInHand(c) >= 5 || (c.dimension === 'overworld' && goldOreNear(c, 12))),
      putOffWhen: (c) =>
        !beforeTheNether(c) ||
        (c.count('golden_helmet') === 0 && goldInHand(c) < 5 && (c.dimension !== 'overworld' || !goldOreNear(c, 32))),
      putOffWhy: 'no gold ore near here',
    },
  },
  {
    id: 'enter_nether',
    title: 'Enter the Nether',
    goal:
      'Stand in the portal for a few seconds to travel to the Nether. The agent records where the portal is on both sides. ' +
      'In the Nether, water cannot be placed, beds explode, and ghasts shoot fireballs: hit them back or hide behind blocks.',
    doneWhen: 'you are in the Nether',
    check: (c) => c.dimension === 'the_nether',
    implies: ['diamond_pickaxe', 'obsidian', 'nether_portal'],
  },
  {
    id: 'blaze_rods',
    title: 'Blaze rods',
    goal:
      'Get 7 blaze rods by killing blazes. Blazes live in nether fortresses, built of dark nether bricks, often over lava; they spawn around ' +
      'blaze spawners. Explore the Nether along one direction to find a fortress. Blazes fly and shoot fireballs: use the shield, fight from ' +
      'cover, and keep your health up.',
    doneWhen: 'inventory has 7 or more blaze rods (blaze powder counts as half a rod)',
    check: (c) => c.count('blaze_rod') + c.count('blaze_powder') / 2 >= 7,
  },
  {
    id: 'ender_pearls',
    title: 'Ender pearls',
    goal:
      'Get 12 ender pearls. Endermen drop them: they are common in warped forests in the Nether and walk around at night in the Overworld. ' +
      'Do not look at their faces until you are ready to fight; they teleport and hit hard. Piglins also trade for gold ingots (barterWithPiglins, wearing gold): on average 16 ingots bring back one pearl (one ingot in 47 brings 2 to 4), so trade gold you have to spare rather than hunt gold for it.',
    doneWhen: 'inventory has 12 or more ender pearls (eyes of ender count too)',
    check: (c) => c.count('ender_pearl') + c.count('ender_eye') >= 12,
  },
  {
    id: 'eyes_of_ender',
    title: 'Eyes of ender',
    goal: 'Craft 12 eyes of ender: a blaze rod makes 2 blaze powder, and 1 blaze powder + 1 ender pearl make an eye of ender.',
    doneWhen: 'inventory has 12 or more eyes of ender',
    check: (c) => c.count('ender_eye') >= 12,
    implies: ['blaze_rods', 'ender_pearls'],
  },
  {
    id: 'stronghold',
    title: 'Find the stronghold',
    goal:
      'Find the stronghold with the End portal, in the Overworld. throwEnderEye() throws an eye: it flies towards the stronghold and says which ' +
      'way it went (and where two throws from different places cross). Travel a few hundred blocks that way, throw again, and when the eye ' +
      'goes down instead of away, the portal room is below: dig down there. Eyes sometimes break, so keep at least 12 for the portal.',
    doneWhen: 'an end portal frame is within 48 blocks (or you are in the End)',
    check: (c) => c.blockNearby('end_portal_frame', 48) || c.dimension === 'the_end',
    // No implies: stumbling on a stronghold while still after blaze rods must not count as having the eyes.
  },
  {
    id: 'end_portal',
    title: 'Open the End portal',
    goal:
      'Put an eye of ender into every empty frame of the portal: useItemOn("ender_eye", framePosition). bot.blockAt(pos).getProperties().eye ' +
      'tells whether a frame already has one. Kill the silverfish spawner nearby if there is one. Before jumping in, be ready: full health and ' +
      'food, iron or better armour, a stack of blocks, a bow and arrows if you have them, and the water bucket.',
    doneWhen: 'an active End portal is within 16 blocks (or you are in the End)',
    check: (c) => c.blockNearby('end_portal', 16) || c.dimension === 'the_end',
    implies: [...EYES, 'stronghold'],
  },
  {
    id: 'enter_end',
    title: 'Enter the End',
    goal: 'Jump into the End portal. You arrive on an obsidian platform; there is no way back until the dragon is dead or you die.',
    doneWhen: 'you are in the End',
    check: (c) => c.dimension === 'the_end',
    implies: [...EYES, 'bow_arrows', 'stronghold', 'end_portal'],
  },
  {
    id: 'ender_dragon',
    title: 'Defeat the Ender Dragon',
    goal:
      'Kill the Ender Dragon. First destroy the end crystals on top of the obsidian pillars (they heal the dragon): shoot them, or pillar up ' +
      'and hit them, and back away from the explosion; some are in iron cages. Then hit the dragon when it swoops low or perches on the portal ' +
      'in the middle. Endermen are everywhere: do not look at them. Its breath leaves purple clouds that hurt: move out of them.',
    doneWhen: 'the dragon is dead (the exit portal in the middle opens and the dragon egg appears)',
    check: (c) =>
      c.flags.dragonKilled === true || (c.dimension === 'the_end' && (c.blockNearby('dragon_egg', 160) || c.flags.exitPortalOpen === true)),
    implies: ['enter_end'],
  },
];

/**
 * Advance through milestones from `index`: the furthest milestone whose check passes and which
 * implies all the ones before it (or the current one alone) is completed, then the next ones are
 * tried in turn, so several can complete at once (a bot that already has a furnace and food).
 */
export function advance(curriculum: Milestone[], index: number, passes: (m: Milestone) => boolean): Array<{ index: number; implied: boolean }> {
  const done: Array<{ index: number; implied: boolean }> = [];
  let i = index;
  while (i < curriculum.length) {
    let reach = -1;
    for (let j = curriculum.length - 1; j >= i; j--) {
      const m = curriculum[j]!;
      const coversGap = curriculum.slice(i, j).every((k) => m.implies?.includes(k.id));
      if (coversGap && passes(m)) {
        reach = j;
        break;
      }
    }
    if (reach < 0) break;
    for (let k = i; k <= reach; k++) done.push({ index: k, implied: k < reach });
    i = reach + 1;
  }
  return done;
}

/**
 * The rule a milestone already done is held to in a dimension (see regearTarget): `keep` in the
 * Overworld, `keepInNether` in the Nether, none in the End (there is no way back from it).
 */
export function keepFor(m: Milestone, dimension: string): ((c: CheckContext) => boolean) | undefined {
  const keep = dimension === 'overworld' ? m.keep : dimension === 'the_nether' ? m.keepInNether : undefined;
  return keep?.bind(m);
}

/**
 * A milestone already done whose rule for this dimension (keepFor) no longer holds (the first one),
 * to be worked on again before the current one, worded for that; undefined when the bot still has
 * what it needs. In the Nether only what is worth going back through the portal for (no trees or
 * animals to re-make things from there); none in the End.
 */
export function regearTarget(curriculum: Milestone[], index: number, dimension: string, holds: (m: Milestone) => boolean): Milestone | undefined {
  const next = curriculum[index];
  if (!next) return undefined;
  const until = (m: Milestone) => {
    const i = m.keepUntil ? curriculum.findIndex((x) => x.id === m.keepUntil) : -1;
    return i < 0 ? Infinity : i;
  };
  const lost = curriculum.slice(0, index).find((m) => keepFor(m, dimension) && (index <= until(m) || Boolean(m.keepAgainAt?.includes(next.id))) && !holds(m));
  if (!lost) return undefined;
  return {
    ...lost,
    title: `${lost.title} (again)`,
    goal: `You no longer have this (lost in a death, or used up): ${lost.goal} Then go on with "${next.title}".`,
  };
}

/** The curriculum up to and including milestone `untilId` (all of it when undefined). */
export function curriculumUntil(untilId: string | undefined): Milestone[] {
  if (!untilId) return CURRICULUM;
  const i = CURRICULUM.findIndex((m) => m.id === untilId);
  if (i < 0) throw new Error(`Unknown milestone "${untilId}". Milestones: ${CURRICULUM.map((m) => m.id).join(', ')}`);
  return CURRICULUM.slice(0, i + 1);
}

/**
 * Turn a --goal string into a milestone. If it names an amount of an item ("collect 10 cobblestone",
 * "craft a stone pickaxe", "get 5 oak logs") completion is checked against the inventory; otherwise
 * there is no code check and the run continues until --max-turns.
 */
export function customGoalMilestone(text: string, mcData: IndexedData): Milestone {
  const target = parseItemTarget(text, mcData);
  if (target) {
    return {
      id: 'custom',
      title: 'Custom goal',
      goal: text,
      doneWhen: `inventory has ${target.count} or more ${target.name}`,
      check: (c) => c.count(target.name) >= target.count,
    };
  }
  return {
    id: 'custom',
    title: 'Custom goal',
    goal: text,
    doneWhen: 'not checkable in code; the run continues until --max-turns',
    check: () => false,
  };
}

const NUMBER_WORDS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, sixteen: 16 };
const FAMILY_NAMES = new Set(['log', 'logs', 'planks', 'wool', 'coal']);

export function parseItemTarget(text: string, mcData: IndexedData): { name: string; count: number } | null {
  const words = text.toLowerCase().replace(/[^a-z0-9_ ]/g, ' ').split(/\s+/).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    const n = /^\d+$/.test(w) ? Number(w) : NUMBER_WORDS[w];
    if (n === undefined) continue;
    for (let len = 3; len >= 1; len--) {
      const phrase = words.slice(i + 1, i + 1 + len);
      if (phrase.length < len) continue;
      const candidates = [phrase.join('_'), phrase.join('_').replace(/s$/, ''), phrase.join('_').replace(/es$/, '')];
      for (const cand of candidates) {
        const name = normalizeName(cand);
        if (mcData.itemsByName[name]) return { name, count: n };
        if (FAMILY_NAMES.has(name)) return { name: name.replace(/s$/, '') === 'plank' ? 'planks' : name.replace(/^logs$/, 'log'), count: n };
      }
    }
  }
  return null;
}
