// The agent's memory of the world, kept in progress.json so it survives restarts and deaths:
//
// - places: portals (both sides, recorded when the bot changes dimension), the stronghold's portal
//   room, a nether fortress; plus any the model saves with remember(name) / remember(name, pos).
// - notes: short texts the model saves with remember(key, text), shown in every prompt.
// - flags for milestone checks that can't be read from the inventory: dragonKilled (the dragon died,
//   or the bot went through the exit portal and saw the credits), exitPortalOpen.

import type { Bot } from 'mineflayer';
import type { IndexedData } from 'minecraft-data';
import { Vec3 } from 'vec3';
import { dimensionOf } from '../goals/curriculum.js';
import type { Place, ProgressStore } from '../goals/progress.js';
import { log } from '../log/logger.js';
import { describeSightings } from '../bot/sightings.js';
import { deathSpot, itemTimeLeft, TICK_RANGE, worthFetching } from '../bot/deathSpot.js';
import { geared } from '../bot/danger.js';
import { blockInSight, fortressDoneAt, inPlainSight } from '../bot/sightings.js';

/** Fortress blocks, as the fortress search looks for them. */
const FORTRESS_NAMES = ['nether_bricks', 'nether_brick_fence', 'nether_brick_stairs', 'cracked_nether_bricks', 'chiseled_nether_bricks'];
import { isUnreachable } from '../skills/helpers.js';

const MAX_NOTES = 30;
const MAX_MODEL_PLACES = 30;
const MAX_NOTE = 300;

export interface WorldHost {
  note(text: string): void;
  event(type: string, data: Record<string, unknown>): void;
}

export class WorldMemory {
  private lastPos = new Map<string, Vec3>();
  private dimension: string;
  private diedAt = 0;
  /** Where the bot last looked round for water (noteWater). */
  private waterLookedFrom: Vec3 | undefined;
  private readonly listeners: Array<[string, (...a: unknown[]) => void]> = [];
  private readonly clientListeners: Array<[string, (...a: unknown[]) => void]> = [];
  private blazeTimer: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly bot: Bot,
    private readonly mcData: IndexedData,
    private readonly progress: ProgressStore,
    private readonly host: WorldHost,
  ) {
    this.dimension = dimensionOf(bot);
  }

  private get st() {
    return this.progress.state;
  }

  start(): this {
    const on = (ev: string, fn: (...a: unknown[]) => void) => {
      this.bot.on(ev as never, fn as never);
      this.listeners.push([ev, fn]);
    };
    on('move', () => {
      if (this.bot.entity) this.lastPos.set(dimensionOf(this.bot), this.bot.entity.position.clone());
    });
    on('death', () => (this.diedAt = Date.now()));
    on('respawn', () => this.onRespawn());
    on('entityDead', (e) => {
      if ((e as { name?: string }).name === 'ender_dragon') this.setFlag('dragonKilled', 'Saw the Ender Dragon die.');
    });
    // The credits after the exit portal (mineflayer answers them itself); the portal only opens once the dragon is dead.
    const onState = (packet: unknown) => {
      const p = packet as { reason?: unknown };
      if (p.reason === 4 || p.reason === 'win_game') this.setFlag('dragonKilled', 'Went through the exit portal: the dragon is dead.');
    };
    this.bot._client.on('game_state_change', onState);
    this.clientListeners.push(['game_state_change', onState as (...a: unknown[]) => void]);
    // Blazes are seen mid-action (killBlazes, a walk), not only at the turn's scan.
    this.blazeTimer = setInterval(() => {
      try {
        this.noteBlazes();
      } catch {
        /* the next look tries again */
      }
    }, 2000);
    this.blazeTimer.unref?.();
    return this;
  }

  stop(): void {
    if (this.blazeTimer) clearInterval(this.blazeTimer);
    for (const [ev, fn] of this.listeners) this.bot.removeListener(ev as never, fn as never);
    for (const [ev, fn] of this.clientListeners) this.bot._client.removeListener(ev, fn);
  }

  /** Changed dimension: through a portal (record both ends), or respawned after a death. */
  private onRespawn(): void {
    const from = this.dimension;
    const to = dimensionOf(this.bot);
    this.dimension = to;
    if (from === to) return;
    if (Date.now() - this.diedAt < 15_000) return; // a death, not a portal
    const left = this.lastPos.get(from);
    const kind = from === 'the_end' || to === 'the_end' ? 'end' : 'nether';
    if (from === 'the_end' && to === 'overworld') this.setFlag('dragonKilled', 'Left the End through the exit portal: the dragon is dead.');
    if (left && !(from === 'the_end')) this.savePlace(`${kind} portal (${from})`, left, from, 'auto');
    // The position in the new dimension arrives with the next position packet.
    this.bot.once('forcedMove', () => {
      if (to !== 'the_end' && this.bot.entity) this.savePlace(`${kind} portal (${to})`, this.bot.entity.position, to, 'auto');
      this.host.note(`Went from the ${pretty(from)} to the ${pretty(to)}. The portal${to === 'the_end' ? '' : 's'} on both sides are saved under "Places you know".`);
    });
    this.host.event('dimension_change', { from, to, at: left ? fmt(left) : undefined });
  }

  /** Look for landmarks around the bot (once per turn, before the milestone checks). */
  scan(): void {
    const bot = this.bot;
    if (!bot.entity) return;
    const dim = dimensionOf(bot);
    const find = (name: string, maxDistance: number) => {
      const id = this.mcData.blocksByName[name]?.id;
      return id === undefined ? null : bot.findBlock({ matching: id, maxDistance });
    };
    try {
      if (dim === 'overworld' && !this.st.places['stronghold portal room']) {
        const frame = find('end_portal_frame', 48);
        if (frame) {
          this.savePlace('stronghold portal room', frame.position, dim, 'auto');
          this.host.note(`Found the stronghold's End portal frame at ${fmt(frame.position)}; saved under "Places you know".`);
        }
      }
      if (dim === 'the_nether') {
        // Only a fortress in plain sight, as a player sees one across a cavern (until the code of 17
        // December, bricks within 32 blocks through rock). A second fortress seen far from the one
        // saved takes its place: the plans go back to the fortress saved.
        const known = this.st.places['nether fortress'];
        const ids = FORTRESS_NAMES.map((n) => this.mcData.blocksByName[n]?.id).filter((id): id is number => id !== undefined);
        const bricks = !known || known.dimension !== 'the_nether' || vec(known).distanceTo(bot.entity.position) > 96 ? blockInSight(bot, ids, 96) : undefined;
        if (bricks && (!known || known.dimension !== 'the_nether' || bricks.distanceTo(vec(known)) > 96)) {
          this.savePlace('nether fortress', bricks, dim, 'auto');
          this.host.note(`Saw nether fortress bricks at ${fmt(bricks)}; blazes spawn in fortresses. Saved under "Places you know".`);
        }
      }
      if (dim !== 'the_end') {
        const key = `nether portal (${dim})`;
        const portal = find('nether_portal', 16);
        const known = this.st.places[key];
        if (portal && (!known || portal.position.distanceTo(vec(known)) > 24)) this.savePlace(key, portal.position, dim, 'auto');
      }
      if (dim === 'overworld') this.noteWater();
      if (dim === 'the_end' && this.st.flags.exitPortalOpen !== true) {
        // Before the dragon dies the exit portal in the middle is bare bedrock; afterwards it holds end_portal blocks.
        const id = this.mcData.blocksByName.end_portal?.id;
        const open = id !== undefined && bot.findBlocks({ matching: id, maxDistance: 160, count: 30 }).some((p) => Math.abs(p.x) <= 5 && Math.abs(p.z) <= 5);
        if (open) this.setFlag('exitPortalOpen', 'The exit portal in the middle of the End island is open: the dragon is dead.');
      }
    } catch (err) {
      log.debug(`world scan failed: ${(err as Error).message}`);
    }
  }

  /**
   * Water in plain sight, saved as "water (overworld)", as a player remembers the lake they passed
   * and goes back to it for a bucketful. Recording 83's bot found a pool 24 blocks off, ran out of
   * time on its way there and explored on at random, and five minutes later, in the mountains, had
   * "No water source block within 48 blocks". Only while no water bucket is carried,
   * and once the bot has moved 16 blocks since the last look: the search is the cost of a scan.
   */
  private noteWater(): void {
    const bot = this.bot;
    const here = bot.entity.position;
    if (this.waterLookedFrom && this.waterLookedFrom.distanceTo(here) < 16) return;
    if (bot.inventory?.items?.().some((i) => i.name === 'water_bucket')) return;
    const id = this.mcData.blocksByName.water?.id;
    if (id === undefined) return;
    this.waterLookedFrom = here.clone();
    const isSource = (b: { type: number; metadata?: number; getProperties?: () => Record<string, unknown> }) =>
      b.type === id && Number(b.getProperties?.().level ?? b.metadata ?? 0) === 0;
    const seen = bot
      .findBlocks({ matching: isSource as never, maxDistance: 32, count: 48 })
      .filter((p) => !isUnreachable(bot, p))
      .slice(0, 16)
      .find((p) => inPlainSight(bot, { position: p.offset(0.5, 0, 0.5), height: 1 }));
    if (!seen) return;
    const key = 'water (overworld)';
    const known = this.st.places[key];
    if (known && known.dimension === 'overworld' && seen.distanceTo(vec(known)) <= 24) return;
    this.savePlace(key, seen, 'overworld', 'auto');
  }

  /**
   * A blaze in plain sight within 48 blocks in the Nether: where the bot stands is saved as "blazes
   * seen", a place apart from "nether fortress", as a player remembers where the blazes were. A
   * second fortress seen far from the saved one takes the saved one's place, and the plans went back
   * to that one: recording 89's bot killed blazes at a fortress 480 blocks from its portal, went back
   * through the portal for food, saw another fortress near the portal on its way back in, and from
   * then on walked that one over (no spawner) and searched round it, never going back to the blazes.
   * Where the bot stood, not where the blaze flew: a walk can end there. Public for the tests.
   */
  noteBlazes(): void {
    const bot = this.bot;
    if (!bot.entity || dimensionOf(bot) !== 'the_nether') return;
    const here = bot.entity.position;
    const blaze = Object.values(bot.entities ?? {})
      .filter((e) => e.name === 'blaze' && e.position && e.position.distanceTo(here) <= 48)
      .sort((a, b) => a.position.distanceTo(here) - b.position.distanceTo(here))
      .find((e) => inPlainSight(bot, e));
    if (!blaze) return;
    const key = 'blazes seen';
    const known = this.st.places[key];
    if (known && known.dimension === 'the_nether' && here.distanceTo(vec(known)) <= 48) return;
    this.savePlace(key, here, 'the_nether', 'auto');
    this.host.note(`Saw a blaze ${Math.round(blaze.position.distanceTo(here))} blocks off from ${fmt(here)}; blaze rods come from blazes. Saved under "Places you know" as "${key}".`);
  }

  private setFlag(name: string, note: string): void {
    if (this.st.flags[name] === true) return;
    this.st.flags[name] = true;
    if (name === 'exitPortalOpen' || name === 'dragonKilled') this.st.flags.dragonKilled = true;
    this.progress.save();
    this.host.note(note);
    this.host.event('flag', { name, note });
    log.goal(note);
  }

  savePlace(name: string, pos: { x: number; y: number; z: number }, dimension: string, by: Place['by']): void {
    this.st.places[name] = { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z), dimension, at: new Date().toISOString(), by };
    this.progress.save();
    if (by === 'auto') log.info(`Place saved: ${name} at ${fmt(pos)} (${dimension})`);
  }

  // --- for the model's code: remember / forget / recall -----------------------------------------

  /**
   * remember(key): save the bot's position as a place. remember(key, {x, y, z}): save that place.
   * remember(key, "text"): save a note shown in every prompt.
   */
  remember(key: unknown, value?: unknown): string {
    const k = typeof key === 'string' ? key.trim().slice(0, 60) : '';
    if (!k) throw new Error('remember(key, value): key must be a non-empty string');
    const dim = dimensionOf(this.bot);
    const isPos = (v: unknown): v is { x: number; y: number; z: number } =>
      !!v && typeof v === 'object' && ['x', 'y', 'z'].every((c) => Number.isFinite((v as Record<string, unknown>)[c]));
    if (value === undefined || isPos(value)) {
      const pos = value === undefined ? this.bot.entity.position : value;
      const own = Object.values(this.st.places).filter((p) => p.by === 'model').length;
      if (!this.st.places[k] && own >= MAX_MODEL_PLACES) throw new Error(`You already have ${MAX_MODEL_PLACES} places saved; forget(name) one first`);
      this.savePlace(k, pos, dim, 'model');
      return `saved place "${k}" at ${fmt(pos)} (${dim})`;
    }
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    if (!this.st.notes[k] && Object.keys(this.st.notes).length >= MAX_NOTES) throw new Error(`You already have ${MAX_NOTES} notes; forget(key) one first`);
    this.st.notes[k] = text.slice(0, MAX_NOTE);
    this.progress.save();
    return `saved note "${k}"`;
  }

  forget(key: unknown): string {
    const k = String(key);
    const had = k in this.st.notes || k in this.st.places;
    delete this.st.notes[k];
    delete this.st.places[k];
    this.progress.save();
    return had ? `forgot "${k}"` : `nothing saved under "${k}"`;
  }

  recall(key: unknown): unknown {
    const k = String(key);
    const p = this.st.places[k];
    if (p) return { x: p.x, y: p.y, z: p.z, dimension: p.dimension };
    return this.st.notes[k];
  }

  /** "Places you know" and "Your notes" for the prompt. */
  describe(): string {
    const parts: string[] = [];
    const here = this.bot.entity?.position;
    const dim = dimensionOf(this.bot);
    // What the bot dropped at its last death, while there is time to go back for it.
    const spot = deathSpot(this.bot);
    const left = spot && !spot.lostForGood ? itemTimeLeft(this.bot) : 0;
    if (spot && left > 0) {
      const mins = Math.max(1, Math.floor(left / 60_000));
      parts.push(
        '# Items you dropped when you died\n' +
          (spot.dimension === dim && worthFetching(spot.items) && spot.danger && !geared(this.bot)
            ? `- At ${fmt(spot.pos)}${here ? `, ${Math.round(here.distanceTo(spot.pos))} blocks off` : ''}, a dangerous place (${spot.danger}): they do not age while you are more than about ${TICK_RANGE} blocks from them (about ${mins} min left). Leave them until you have a sword and two pieces of armour again, then go back; recoverItems() fetches them.`
            : spot.dimension === dim
            ? `- At ${fmt(spot.pos)}${here ? `, ${Math.round(here.distanceTo(spot.pos))} blocks away` : ''}: about ${mins} min before they despawn (they age only while you are within about ${TICK_RANGE} blocks of them). recoverItems() walks back for them.`
            : worthFetching(spot.items) && spot.danger && !geared(this.bot)
              ? `- At ${fmt(spot.pos)} in the ${pretty(spot.dimension)}, a dangerous place (${spot.danger}): they do not age until you are back near them (about ${mins} min left then). Leave them until you have a sword and two pieces of armour again, then go back through the portal; recoverItems() fetches them.`
            : worthFetching(spot.items)
              ? `- At ${fmt(spot.pos)} in the ${pretty(spot.dimension)}; you are in the ${pretty(dim)}, so they do not age until you are back near them (about ${mins} min left then). Go back through the portal${spot.dimension === 'the_nether' ? ' with food to heal on (8 hunger points or more: nothing over there is fit to eat)' : ''}; recoverItems() fetches them.`
              : `- At ${fmt(spot.pos)} in the ${pretty(spot.dimension)}: only common blocks and wood, not worth a trip back through the portal. Let them go.`),
      );
    }
    const places = Object.entries(this.st.places);
    if (places.length) {
      parts.push(
        '# Places you know (recall(name) gives {x, y, z, dimension})\n' +
          places
            .map(([name, p]) => {
              const d = here && p.dimension === dim ? Math.round(here.distanceTo(vec(p).offset(0.5, 0, 0.5))) : undefined;
              const dist = d === undefined ? '' : d <= 1 ? ', here' : `, ${d} blocks away`;
              // Walked over lately with no spawner found (see markFortressDone): say so, so the plans
              // look on elsewhere rather than walk back to it.
              const done = (name === 'nether fortress' || name === 'blazes seen') && p.dimension === 'the_nether' ? fortressDoneAt(this.bot, p) : undefined;
              const walked =
                done === undefined
                  ? ''
                  : `; walked over ${Math.max(1, Math.round((Date.now() - done) / 60_000))} min ago with no blaze spawner found within 96 blocks: look for another part of it or another fortress (findFortress('<direction>')), not back here`;
              return `- ${name}: (${p.x}, ${p.y}, ${p.z}) in the ${pretty(p.dimension)}${dist}${walked}`;
            })
            .join('\n'),
      );
    }
    const seen = describeSightings(this.bot);
    if (seen) parts.push(seen);
    const notes = Object.entries(this.st.notes);
    if (notes.length) parts.push(`# Your notes\n${notes.map(([k, v]) => `- ${k}: ${v}`).join('\n')}`);
    return parts.join('\n\n');
  }
}

function vec(p: { x: number; y: number; z: number }): Vec3 {
  return new Vec3(p.x, p.y, p.z);
}

function fmt(p: { x: number; y: number; z: number }): string {
  return `(${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)})`;
}

function pretty(dim: string): string {
  return dim === 'the_nether' ? 'Nether' : dim === 'the_end' ? 'End' : dim === 'overworld' ? 'Overworld' : dim;
}
