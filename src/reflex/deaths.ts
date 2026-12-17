// Death bookkeeping: what killed the bot (from the server's death message), where, and what it lost.

import { createRequire } from 'node:module';
import type { Bot } from 'mineflayer';
import type { Entity } from 'prismarine-entity';
import type { Vec3 } from 'vec3';
import { inventoryCounts } from '../bot/inventory.js';
import { clearDeathSpot, deathSpot, itemsWaiting, itemTimeLeft, junk, setDeathSpot, TICK_RANGE, waterSurfaceAbove, underRock, worthFetching } from '../bot/deathSpot.js';
import { dangerAt, markAvoid, markDanger, noGearHelps, noteMobDeath } from '../bot/danger.js';
import { isHostile } from '../bot/observe.js';
import { dimensionOf } from '../goals/curriculum.js';
import { classify, isDying, isLava, swimRoute, threatWeight, touchingLava } from './senses.js';
import type { DeathRecord } from '../goals/progress.js';

const require = createRequire(import.meta.url);

export interface DeathHooks {
  /** Current turn number, for the record. */
  turn(): number;
  record(d: DeathRecord): void;
  note(text: string): void;
  log(text: string): void;
}

type Counts = Record<string, number>;
const total = (c: Counts) => Object.values(c).reduce((a, b) => a + b, 0);

export class DeathTracker {
  private samples: Counts[] = [{}, {}];
  private lastHurt?: { at: number; by?: string };
  private pending?: { at: Date; pos: Vec3; dimension: string; inv: Counts; message?: string; context: string; keptEarlier?: boolean; crowd?: string };
  private readonly toText: (msg: unknown) => string;

  constructor(
    private readonly bot: Bot,
    private readonly hooks: DeathHooks,
  ) {
    const ChatMessage = require('prismarine-chat')(bot.registry) as { fromNotch(m: unknown): { toString(): string } };
    this.toText = (m) => {
      try {
        return ChatMessage.fromNotch(m).toString();
      } catch {
        return '';
      }
    };
    bot._client.on('death_combat_event', (packet: { playerId: number; message: unknown }) => {
      if (packet.playerId !== bot.entity?.id) return;
      const text = this.toText(packet.message).trim();
      if (this.pending) this.pending.message = text;
      else this.earlyMessage = text;
    });
    bot.on('entityHurt', (e: Entity, source?: Entity) => {
      if (e !== bot.entity) return;
      this.lastHurt = { at: Date.now(), by: source?.name ?? source?.username };
    });
    bot.on('health', () => {
      if (bot.health > 0) this.sample();
    });
    bot.on('death', () => this.onDeath());
    bot.on('spawn', () => {
      if (this.pending) setTimeout(() => this.finish(), 1500);
    });
  }

  private earlyMessage?: string;

  /** Remember the inventory while alive; called from the reflex tick and on every health change. */
  sample(): void {
    if (!this.bot.entity || this.bot.health <= 0 || this.pending) return;
    this.samples = [this.samples[1]!, inventoryCounts(this.bot)];
  }

  private onDeath(): void {
    if (this.pending) return;
    const bot = this.bot;
    const inv = total(this.samples[0]!) > total(this.samples[1]!) ? this.samples[0]! : this.samples[1]!;
    const pos = bot.entity.position.clone();
    const ctx: string[] = [];
    const e = bot.entity as unknown as { isInLava?: boolean; isInWater?: boolean };
    // In lava as the server counts it (any part of the body box), or over it with nothing between:
    // what drops there burns. isInLava alone missed side run 12's death: it burned to death half in a
    // Nether lava pool at y 31, the message "burned to death" said nothing of lava, and the bot spent
    // over 40 minutes going back for its things (burned), wearing out three pickaxes on the way down
    // to its portal 150 blocks under the ground.
    const feet = pos.floored();
    const overLava = isLava(bot.blockAt(feet.offset(0, -1, 0))) && bot.blockAt(feet)?.boundingBox !== 'block';
    const inLava = Boolean(e.isInLava) || touchingLava(bot, pos) || overLava;
    if (inLava) ctx.push('in lava');
    if ((bot.oxygenLevel ?? 20) <= 0) ctx.push('out of air');
    if (this.lastHurt && Date.now() - this.lastHurt.at < 5000 && this.lastHurt.by) ctx.push(`last hit by ${this.lastHurt.by}`);
    if (bot.food === 0) ctx.push('starving');
    this.pending = { at: new Date(), pos, dimension: dimensionOf(bot), inv, message: this.earlyMessage, context: ctx.join(', '), crowd: crowdAt(bot, pos) };
    const minY = (bot.game as { minY?: number }).minY ?? -64;
    let lostForGood = inLava ? 'they burned in the lava' : pos.y < minY ? 'they fell into the void' : undefined;
    const surface = lostForGood ? undefined : waterSurfaceAbove(bot, pos.offset(0, 1, 0)) ?? waterSurfaceAbove(bot, pos);
    // Drowned in a flooded cave (a bot walked 172 blocks back towards one before the pathfinder gave up):
    // fetching them would be the same dive with no air at the end of it. Unless the way out to air is
    // short: 10 blocks of swimming is 5 s each way, a dive a player makes for an iron pickaxe and a
    // bed (recording 28 drowned under a lake's rock roof 5 blocks from open water, and left them).
    if (surface && (bot.oxygenLevel ?? 20) <= 0 && underRock(bot, surface)) {
      const route = swimRoute(bot, 12);
      if (!route || route.length - 1 > 10) lostForGood = 'they sank in a flooded cave, under rock with no air over the water: going back would mean drowning again';
    }
    // Died again with nothing worth the walk while the gear from the death before still lies there:
    // that is the spot to go back to. Recording 48 died at night with its iron pickaxe and chestplate,
    // then died again empty-handed, and recoverItems walked to the second, empty spot.
    const prev = deathSpot(bot);
    if (prev && !prev.lostForGood && itemTimeLeft(bot) > 0 && !worthFetching(inv)) this.pending.keptEarlier = true;
    else setDeathSpot(bot, { at: Date.now(), pos, dimension: dimensionOf(bot), lostForGood, items: inv, ...(surface ? { surface } : {}) });
    this.earlyMessage = undefined;
  }

  private finish(): void {
    const p = this.pending;
    if (!p) return;
    this.pending = undefined;
    const bot = this.bot;
    const after = inventoryCounts(bot);
    const lostParts: string[] = [];
    for (const [name, n] of Object.entries(p.inv)) {
      const gone = n - (after[name] ?? 0);
      if (gone > 0) lostParts.push(`${gone} ${name}`);
    }
    const name = bot.username;
    let cause = p.message ?? '';
    if (cause.startsWith(name)) cause = cause.slice(name.length).trim();
    if (!cause) cause = p.context ? `unknown (${p.context})` : 'unknown';
    const position = `(${Math.floor(p.pos.x)}, ${Math.floor(p.pos.y)}, ${Math.floor(p.pos.z)})`;
    const lost = lostParts.length ? lostParts.join(', ') : 'nothing';
    const record: DeathRecord = { at: p.at.toISOString(), turn: this.hooks.turn(), cause, position, lost };
    this.hooks.record(record);
    this.hooks.log(`Died: ${cause} at ${position}; lost ${lost}`);
    const here = bot.entity.position;
    // Where it died, not where it came back to life: by now the bot has respawned, and a death in the
    // Nether comes back in the Overworld. Recording 80's bot, killed by a wither skeleton at a fortress
    // it had fled 3 mobs at (a place marked dangerous), was told nothing of it: its turns walked 5 minutes
    // down its mine to the portal before recoverItems, there, found the danger and left the items.
    const dim = p.dimension;
    // Killed by mobs a second time near the same place: the place is the trouble (a cave mouth full
    // of skeletons). Remember it and keep away, items and all, until geared.
    // A warden: one death is enough. The bot went back to its sonic boom four times in a minute.
    if (/warden|sonically-charged/i.test(`${cause} ${p.context}`)) markAvoid(bot, p.pos, 'a warden killed the bot (the deep dark)', 48, dim);
    else if (mobDeath(cause, p.context)) noteMobDeath(bot, p.pos, cause.replace(/^was /, ''), dim);
    // Died among a crowd (see crowdAt): there they still are, and somewhere to keep away from until
    // geared, as a run from three or more is (see flee). Side run 17's bot ran from two zombies from a
    // dungeon's cage and died among four; its next turn (iron for leggings and boots) took it back to
    // its mine with nothing on, and it was dead again 39 s later among four, 14 blocks from the first spot.
    if (p.crowd && !dangerAt(bot, p.pos, dim)?.always) markDanger(bot, p.pos, `died among ${p.crowd}`, dim);
    const den = dangerAt(bot, p.pos, dim);
    const worth = Object.keys(p.inv).some((n) => (p.inv[n] ?? 0) > (after[n] ?? 0) && !junk(n));
    // Across a portal the items do not age while the bot is away: there a dangerous place is one to go
    // back to with a sword and armour (recording 80's diamond pickaxe and iron armour lay 25 blocks from
    // the fortress it went back to 45 minutes later), not one to give up on. So too in the same world
    // when the bot came back to life out of their tick range: recording 85's bot, slain by zombies from
    // a spawner by its portal with its iron sword, armour, shield, gold helmet and bow on it (206:16),
    // came back to life about 650 blocks off, was told to leave them and made new ones; 44 minutes on,
    // its walks were heading back down to that portal, 23 blocks from where they lay.
    const away = dim !== dimensionOf(bot) || itemsWaiting(bot, { pos: p.pos, dimension: dim });
    const hopeless = noGearHelps(den);
    const later = Boolean(den && !hopeless && worth && away && !p.keptEarlier && deathSpot(bot) && !deathSpot(bot)!.lostForGood);
    if (later) deathSpot(bot)!.danger = den!.why;
    else if (lostParts.length && (den || !worth) && !p.keptEarlier) clearDeathSpot(bot);
    const earlier = p.keptEarlier ? deathSpot(bot) : undefined;
    const earlierNote = earlier
      ? ` The items from the death before still lie at (${Math.floor(earlier.pos.x)}, ${Math.floor(earlier.pos.y)}, ${Math.floor(earlier.pos.z)}), ` +
        `about ${Math.max(0, Math.round(itemTimeLeft(bot) / 60_000))} min before they despawn: recoverItems() goes back for them.`
      : '';
    this.hooks.note(
      `You died: ${cause}, at ${position}. Lost: ${lost}. ` +
        `You respawned at (${Math.floor(here.x)}, ${Math.floor(here.y)}, ${Math.floor(here.z)}). ` +
        (lostParts.length
          ? /lava/i.test(cause) || /in lava/.test(p.context)
            ? 'They burned in the lava: there is nothing to go back for.'
            : hopeless && /warden|deep dark/i.test(den!.why)
              ? `A warden is there (${den!.why}): no gear stands up to it. Leave the items; make new tools and work well away from it, out of the deep dark.`
              : hopeless
              ? `That is a place to keep away from whatever the gear (${den!.why}). Leave the items; make new tools and work well away from it.`
              : later && dim === dimensionOf(bot)
              ? `That is a dangerous place (${den!.why}), ${Math.round(here.distanceTo(p.pos))} blocks from where you came back to life: the items there do not age while you are more than about ${TICK_RANGE} blocks from them. ` +
                'Leave them until you have a sword and two pieces of armour again, then go back for them; recoverItems() fetches them.'
              : later
              ? `That is a dangerous place (${den!.why}), in the ${dim === 'the_nether' ? 'Nether' : dim}: the items there do not age while you are away. ` +
                'Leave them until you have a sword and two pieces of armour again, then go back through the portal for them; recoverItems() fetches them.'
              : den
              ? `That is a dangerous place (${den.why}): going back there without a sword and armour would mean dying again. Leave the items; get wood, stone and food somewhere else, away from it.`
              : !worth
                ? 'Only common blocks were lost: not worth the walk back. Get on with the work.'
                : deathSpot(bot) && deathSpot(bot)!.dimension !== dimensionOf(bot)
                  ? `The dropped items lie where you died, in the ${deathSpot(bot)!.dimension === 'the_nether' ? 'Nether' : deathSpot(bot)!.dimension}, and you are in the ${dimensionOf(bot) === 'overworld' ? 'Overworld' : dimensionOf(bot)}: ` +
                    'they do not age while you are away (they despawn after about 5 minutes near them). Go back through the portal for them; recoverItems() fetches them from there.'
                  : 'The dropped items lie where you died and despawn about 5 minutes after death. recoverItems() walks back and picks them up ' +
                    '(if it is not far); do it first unless whatever killed you is still there.'
          : '') +
        earlierNote,
    );
  }
}

/**
 * The hostile mobs round where the bot died, when they come to a load of three or more within 6
 * blocks (threatWeight: a blaze or wither skeleton counts two): "4 zombies", "2 zombies, a skeleton".
 * Read as it dies, while the entities are still there to see.
 */
export function crowdAt(bot: Bot, pos: Vec3): string | undefined {
  const near = Object.values(bot.entities ?? {}).filter(
    (m) => m !== bot.entity && m.name && m.position && !isDying(m) && m.position.distanceTo(pos) <= 6 && isHostile(m, bot.registry) && classify(m.name) !== 'avoid',
  );
  if (near.reduce((n, m) => n + threatWeight({ name: m.name!, entity: m }), 0) < 3) return undefined;
  const counts = new Map<string, number>();
  for (const m of near) counts.set(m.name!, (counts.get(m.name!) ?? 0) + 1);
  return [...counts].map(([n, k]) => (k > 1 ? `${k} ${n.replace(/_/g, ' ')}s` : `${/^[aeiou]/.test(n) ? 'an' : 'a'} ${n.replace(/_/g, ' ')}`)).join(', ');
}

/** Killed by a mob (shot, slain, blown up by one, or fell or burned while fleeing one). */
export function mobDeath(cause: string, context = ''): boolean {
  return /\b(by|escape|escaping|fighting) [A-Z][a-z]/.test(cause) || /last hit by [a-z]/.test(context);
}

export { junk, worthFetching };
