// The core loop: OBSERVE → PLAN (LLM) → ACT (sandbox) → REFLECT, with milestone checks in code.

import type { Bot } from 'mineflayer';
import type { IndexedData } from 'minecraft-data';
import { Vec3 } from 'vec3';
import pathfinderPkg from 'mineflayer-pathfinder';
import type { Config } from '../config.js';
import { formatDelta, gainedWorth, inventoryCounts, inventoryDelta } from '../bot/inventory.js';
import { bestFood, mildBadFood } from '../bot/gear.js';
import { haltBot } from '../bot/halt.js';
import { closeStrayWindow } from '../bot/crafting.js';
import { ControlLock } from './control.js';
import { buildSnapshot, isHostile } from '../bot/observe.js';
import { advance, dimensionOf, keepFor, makeCheckContext, regearTarget, trackStall, usesUpATurn, type CheckContext, type Milestone, type StallTrack } from '../goals/curriculum.js';
import { WorldMemory } from './world.js';
import type { ActionSummary, DeathRecord, ProgressState, ProgressStore, UsagePause } from '../goals/progress.js';
import { LLMAuthError, UsageLimitError, type LLMProvider, type LLMRequest, type LLMResponse } from '../llm/types.js';
import { log } from '../log/logger.js';
import type { TurnLog } from '../log/turnLog.js';
import { createBotProxy, type BotProxyHandle } from '../sandbox/botProxy.js';
import { fenceStaleCalls } from '../sandbox/actionScope.js';
import { runSandboxed, type RunResult } from '../sandbox/runner.js';
import type { SkillRegistry } from '../skills/registry.js';
import { SkillLibrary } from '../skills/library.js';
import { isNightTime } from '../skills/survival.js';
import { foodPointsOfItems, wayBackFood, WAY_BACK_FAR } from '../llm/scripted.js';
import { describeSpawner, refundSpawnerTry, spawnerChoice, spawnersNear } from '../skills/spawners.js';
import type { SkillContext } from '../skills/types.js';
import { parseAction, type Action } from './parse.js';
import { buildRetryPrompt, buildSystemPrompt, buildTurnPrompt } from './prompts.js';

const { goals } = pathfinderPkg;
const RECENT_KEPT = 5;
const FAILS_BEFORE_RETHINK = 3;
/**
 * Times in a row an action a reflex broke into is run again as it was, without a new plan: a player
 * who fights off a hoglin goes back to what they were doing. One Nether run had 13 of its 30 turns
 * stopped by a reflex, each a model call (and its wait) for the same plan again.
 */
const RESUMES_IN_A_ROW = 2;
/**
 * Times in a row the drowning reflex may haul the bot up out of the same work before that work counts
 * as failing. A reflex stop says nothing about the approach as a rule (a zombie came by), but one
 * that takes the bot under water further than a breath goes, time after time, is the approach:
 * recording 57 went back to the same iron under a flooded cave 217 times in 25 minutes, each
 * "carried on after the reflex" or planned the same again, as none of them counted.
 */
export const AIR_STOPS_BEFORE_RETHINK = 4;

/** The air-stop streak after one more result (see AIR_STOPS_BEFORE_RETHINK), and the rethink it calls for. */
export function airStreak(
  prev: { subgoal: string; errors: string[] },
  a: { subgoal: string; interrupted?: boolean; error?: string },
): { streak: { subgoal: string; errors: string[] }; rethink?: { subgoal: string; errors: string[] } } {
  const key = a.subgoal.trim().toLowerCase();
  if (!a.interrupted) return { streak: { subgoal: '', errors: [] } };
  if (!/Interrupted by reflex: running (out of|low on) air/.test(a.error ?? '')) return { streak: prev };
  const errors = prev.subgoal === key ? [...prev.errors, a.error!] : [a.error!];
  if (errors.length >= AIR_STOPS_BEFORE_RETHINK) return { streak: { subgoal: '', errors: [] }, rethink: { subgoal: a.subgoal, errors } };
  return { streak: { subgoal: key, errors } };
}

export interface AgentDeps {
  bot: Bot;
  mcData: IndexedData;
  provider: LLMProvider;
  config: Config;
  progress: ProgressStore;
  turnLog: TurnLog;
  skills: SkillRegistry;
  /** Learned skills (stage 3); persisted to skills/ when they work. */
  library: SkillLibrary;
  curriculum: Milestone[];
}

export interface RunOutcome {
  reason: 'complete' | 'max-turns' | 'stopped' | 'disconnected';
  turns: number;
}

/** Reasons a loop stops early; thrown inside the loop and caught in run(). */
class StopSignal extends Error {}
/** The LLM call waited out a usage limit: observe again before planning, the world has moved on. */
class RestartTurn extends Error {}

export { haltBot };

export class Agent {
  private stopRequested = false;
  private diedSinceLastTurn = false;
  private disconnected = false;
  private actionInterrupt?: AbortController;
  private sleepAbort?: AbortController;
  private staleToldAt = 0;
  private events: Array<{ text: string; count: number }> = [];
  private failStreak = { subgoal: '', errors: [] as string[] };
  private airStops = { subgoal: '', errors: [] as string[] };
  private idleStreak = { said: '', count: 0 };
  private rethink?: { subgoal: string; errors: string[] };
  /** The action a reflex broke into, to carry on with (see RESUMES_IN_A_ROW). */
  private resume?: { milestone: string; action: Action; times: number; why: string; dimension: string };
  private limitBackoffMs = 15 * 60_000;
  private readonly system: string;
  /** Set while paused for a usage limit; the reflex layer uses it to keep the bot safe. */
  paused = false;
  /** waitOutNight() asked for it: before the next turn, wait for morning in a covered hole. */
  private nightRestWanted = false;
  /** Set by hideAndHeal(): the next shelter rest ends once health is back to this (and no mob is close). */
  private healRestTo?: number;
  /** Waiting out a night between turns (the reflexes dig in as for a pause). */
  private resting = false;
  /** While resting: the health the rest ends at (hideAndHeal), else it waits for morning. */
  private restHealTo?: number;
  private shelterProbe?: () => boolean;
  readonly pauseListeners = new Set<(paused: boolean) => void>();
  /** Held by the running action, or by a reflex while it steers the bot. */
  readonly control = new ControlLock();
  /** Places, notes and flags (portals, the stronghold, the dragon's death). */
  readonly world: WorldMemory;

  constructor(private readonly d: AgentDeps) {
    this.system = buildSystemPrompt({
      mcVersion: d.bot.version,
      actionTimeoutSec: Math.round(d.config.actionTimeoutMs / 1000),
    });
    this.world = new WorldMemory(d.bot, d.mcData, d.progress, this).start();
    d.bot.on('death', () => this.onDeath());
    d.bot.on('end', () => {
      this.disconnected = true;
      this.stop('bot disconnected');
    });
  }

  /** Queue a note for the LLM's next turn (deaths, reflex actions, ...). Repeats are counted. */
  note(event: string): void {
    const last = this.events.at(-1);
    if (last && last.text === event) last.count += 1;
    else this.events.push({ text: event, count: 1 });
    if (this.events.length > 30) this.events.splice(0, this.events.length - 30);
  }

  // ReflexHost
  isActing(): boolean {
    return this.actionInterrupt !== undefined;
  }

  isPaused(): boolean {
    return this.paused || this.resting;
  }

  pauseReason(): string | undefined {
    if (!this.resting || this.paused) return undefined;
    return this.restHealTo ? `low health: healing in a covered hole until ${this.restHealTo}/20` : 'night with no bed or armour: waiting for morning in a covered hole';
  }

  /** The reflex layer says whether the bot is in a shelter it made (see Reflexes.sheltered). */
  setShelterProbe(fn: () => boolean): void {
    this.shelterProbe = fn;
  }

  /**
   * In the Nether, over WAY_BACK_FAR blocks (xz) from the portal known on this side, with less food
   * carried than the way back takes (see wayBackFood): what the planner sends the bot home for while
   * it still has some ("back for food"). The reflexes end camp walls on it (see campHolds).
   */
  shortOfFoodForTheWay(): boolean {
    const { bot } = this.d;
    if (dimensionOf(bot) !== 'the_nether' || !bot.entity) return false;
    const p = this.world.recall('nether portal (the_nether)') as { x: number; z: number; dimension?: string } | undefined;
    if (!p || typeof p !== 'object' || p.dimension !== 'the_nether') return false;
    const dist = Math.hypot(p.x - bot.entity.position.x, p.z - bot.entity.position.z);
    return dist > WAY_BACK_FAR && foodPointsOfItems(bot.inventory.items()) < wayBackFood(dist);
  }

  turnNumber(): number {
    return this.state.turn;
  }

  recordDeath(d: DeathRecord): void {
    const log = this.state.stats.deathLog;
    log.push(d);
    if (log.length > 100) log.splice(0, log.length - 100);
    this.d.progress.save();
  }

  event(type: string, data: Record<string, unknown>): void {
    this.d.turnLog.event(type, data);
  }

  stop(reason = 'stop requested'): void {
    this.stopRequested = true;
    this.actionInterrupt?.abort(reason);
    this.sleepAbort?.abort();
  }

  /** Interrupt the running action without stopping the agent (used by reflexes). */
  interruptAction(reason: string): void {
    this.actionInterrupt?.abort(reason);
  }

  /** Saved progress (milestones done, subgoal, stats), read-only for watchers such as the timelapse recorder. */
  get progress(): Readonly<ProgressState> {
    return this.d.progress.state;
  }

  private get state() {
    return this.d.progress.state;
  }

  private onDeath(): void {
    // The cause, the lost items and the note for the LLM come from the reflex layer's DeathTracker.
    this.state.stats.deaths += 1;
    this.diedSinceLastTurn = true;
    // What it gave up making again after the last death (no chickens about) is tried again after this one.
    this.regearDropped.clear();
    // Whatever the action was doing no longer applies: the inventory is gone and the bot is at spawn.
    // Nor does the one a reflex broke into just before (a blaze fight that ended in the death).
    this.resume = undefined;
    this.interruptAction('the bot died');
    this.d.progress.save();
    log.fail('Bot died');
    log.dumpRecentDebug('the death');
  }

  /** Mark milestones complete when their code checks pass. Returns the current one, or null when done. */
  private updateMilestones(): Milestone | null {
    const { curriculum } = this.d;
    const st = this.state;
    if (st.milestoneIndex >= curriculum.length) return null;
    this.world.scan();
    const cc = makeCheckContext(this.d.bot, this.d.mcData, st.flags);
    const passes = (m: Milestone) => {
      try {
        return m.check(cc);
      } catch (err) {
        log.warn(`Milestone check ${m.id} threw: ${(err as Error).message}`);
        return false;
      }
    };
    const done = advance(curriculum, st.milestoneIndex, passes);
    for (const { index, implied } of done) {
      const m = curriculum[index]!;
      const entry = {
        id: m.id,
        at: new Date().toISOString(),
        turn: st.turn,
        llmCalls: st.stats.llmCallsByMilestone[m.id] ?? 0,
        ...(implied ? { implied: true } : {}),
      };
      st.completed.push(entry);
      log.goal(`Milestone complete: ${m.title} (${m.id})${implied ? ' [implied]' : ''} after ${entry.llmCalls} LLM calls`);
      this.d.turnLog.event('milestone', entry);
      this.note(`Milestone complete: ${m.title}.`);
    }
    if (done.length) {
      st.milestoneIndex = done.at(-1)!.index + 1;
      st.subgoal = undefined;
      this.failStreak = { subgoal: '', errors: [] };
      this.airStops = { subgoal: '', errors: [] };
      this.rethink = undefined;
      this.d.progress.save();
    }
    // Put off earlier and done on the way since (wool from sheep killed for food): mark them now.
    for (const id of [...(st.setAside ?? [])]) {
      const m = curriculum.find((x) => x.id === id);
      if (m && !passes(m)) continue;
      st.setAside = (st.setAside ?? []).filter((x) => x !== id);
      if (this.resumed === id) this.resumed = undefined;
      if (!m) continue;
      const entry = { id: m.id, at: new Date().toISOString(), turn: st.turn, llmCalls: st.stats.llmCallsByMilestone[m.id] ?? 0, afterSetAside: true };
      st.completed.push(entry);
      log.goal(`Milestone complete: ${m.title} (${m.id}) [set aside earlier] after ${entry.llmCalls} LLM calls`);
      this.d.turnLog.event('milestone', entry);
      this.note(`Milestone complete: ${m.title}.`);
      this.d.progress.save();
    }
    if (st.milestoneIndex >= curriculum.length) return null;
    const current = curriculum[st.milestoneIndex] ?? null;
    // Lost the basics (a death far from the items): make them again first.
    const again = current
      ? regearTarget(curriculum, st.milestoneIndex, cc.dimension, (m) => {
          // Set aside and never done (no chickens about for the bow): not "lost", still put off.
          if (this.regearDropped.has(m.id) || st.setAside?.includes(m.id)) return true;
          try {
            return keepFor(m, cc.dimension)?.(cc) ?? true;
          } catch {
            return true;
          }
        })
      : undefined;
    if (again?.id !== this.regearing) {
      this.regearing = again?.id;
      this.regearStall = undefined;
      if (again) {
        log.goal(`Lost what "${again.title.replace(/ \(again\)$/, '')}" gave: working on it again before "${current!.title}"`);
        this.d.turnLog.event('regear', { milestone: again.id, before: current!.id });
      }
    } else if (again && this.regearDimension !== cc.dimension) {
      // Fetched through the portal (the arrows, see keepInNether): its turns over here count afresh,
      // the walk back to the portal not among them.
      this.regearStall = undefined;
    }
    this.regearDimension = cc.dimension;
    if (again && this.regearStalled(again, cc)) {
      this.regearDropped.add(again.id);
      const why = again.setAside!.why;
      log.goal(`Not making "${again.title.replace(/ \(again\)$/, '')}" again for now (${why}): on with "${current!.title}"`);
      this.d.turnLog.event('regear_dropped', { milestone: again.id, before: current!.id, why });
      this.note(`Stopped making "${again.title.replace(/ \(again\)$/, '')}" again for now (${why}): on with "${current!.title}".`);
      this.regearing = undefined;
      this.regearStall = undefined;
      this.clearSubgoal();
      return this.updateMilestones();
    }
    if (again) return again;
    const pick = this.resumable(cc) ?? current;
    if (!pick?.setAside) {
      this.stall = undefined;
      return pick;
    }
    let progress = 0;
    try {
      progress = pick.setAside.progress(cc);
    } catch {
      /* counts as none */
    }
    if (pick.id !== this.resumed && pick.setAside.putOffWhen) {
      let off = false;
      try {
        off = pick.setAside.putOffWhen(cc);
      } catch {
        /* not now */
      }
      if (off) {
        this.putAside(pick, this.stall?.id === pick.id ? this.stall.turns : 0, pick.setAside.putOffWhy);
        return this.updateMilestones();
      }
    }
    let holding = false;
    try {
      holding = pick.setAside.inHand?.(cc) ?? false;
    } catch {
      /* not known: counts as not */
    }
    // With what it needs carried, it gets three times the turns (smelting, a detour), not for ever:
    // a furnace that can't be fuelled would hold it there.
    // A turn on something else (back for items after a death, sleep, a sword) uses up none of its
    // turns; what it brought back still counts as progress.
    if (this.stall?.id === pick.id && !usesUpATurn(pick.setAside, this.state.subgoal)) {
      const rose = progress > this.stall.best;
      this.stall = { ...this.stall, best: Math.max(this.stall.best, progress), sinceRise: rose ? 0 : this.stall.sinceRise };
      return pick;
    }
    let here: boolean | undefined;
    if (pick.setAside.lookHere) {
      try {
        here = pick.setAside.lookHere(cc);
      } catch {
        here = false;
      }
    }
    const { track, stalled } = trackStall(this.stall, pick.id, progress, pick.setAside.afterTurns * (holding ? 3 : 1), 3, here);
    this.stall = track;
    if (!stalled) return pick;
    this.putAside(pick, track.turns - 1);
    return this.updateMilestones();
  }

  /** The milestone being worked on that is past its turns without progress (Milestone.setAside). */
  private stall?: StallTrack;
  /** A set-aside milestone taken up again, worked on until it is done or stalls again. */
  private resumed?: string;
  /**
   * When each milestone was set aside: not taken up again before `turn` (the sheep it couldn't reach
   * may still be in sight), unless it has got further since (`progress` went up: wool came its way).
   */
  private readonly asideAt = new Map<string, { turn: number; progress: number }>();

  private resumable(cc: CheckContext): Milestone | undefined {
    const st = this.state;
    const ids = st.setAside ?? [];
    if (this.resumed && ids.includes(this.resumed)) return this.d.curriculum.find((m) => m.id === this.resumed);
    this.resumed = undefined;
    for (const id of ids) {
      const m = this.d.curriculum.find((x) => x.id === id);
      if (!m?.setAside) continue;
      let ready = false;
      try {
        const aside = this.asideAt.get(id);
        ready = m.setAside.resumeWhen(cc) && (!aside || aside.turn <= st.turn || m.setAside.progress(cc) > aside.progress);
      } catch {
        /* not yet */
      }
      if (!ready) continue;
      this.resumed = id;
      log.goal(`Back to "${m.title}", set aside earlier: ${m.setAside.resumeText}`);
      this.d.turnLog.event('resume', { milestone: id });
      this.note(`Back to "${m.title}" (set aside earlier): ${m.setAside.resumeText}.`);
      this.clearSubgoal();
      return m;
    }
    return undefined;
  }

  /** Put a stalled milestone off: the next one is taken up, and this one again later (Milestone.setAside). */
  private putAside(m: Milestone, turns: number, putOff?: string): void {
    const st = this.state;
    const next = this.resumed === m.id ? undefined : this.d.curriculum[st.milestoneIndex + 1];
    if (this.resumed === m.id) this.resumed = undefined;
    else {
      st.setAside = [...(st.setAside ?? []).filter((x) => x !== m.id), m.id];
      st.milestoneIndex += 1;
    }
    // Not straight back to it: the sheep it couldn't reach may still be in sight.
    this.asideAt.set(m.id, { turn: st.turn + 12, progress: this.stall?.best ?? 0 });
    this.stall = undefined;
    const then = next ? `on to "${next.title}"` : 'back to the milestone before it';
    const why = putOff ?? m.setAside!.why;
    log.goal(`Setting "${m.title}" aside ${putOff ? 'for now' : `after ${turns} turns without progress`} (${why}): ${then}; back to it when ${m.setAside!.resumeText}`);
    this.d.turnLog.event('set_aside', { milestone: m.id, turns, why });
    this.note(`Set "${m.title}" aside for now (${putOff ?? `${why} in ${turns} turns`}): ${then}. It comes back when ${m.setAside!.resumeText}.`);
    this.clearSubgoal();
    this.d.progress.save();
  }

  private clearSubgoal(): void {
    this.state.subgoal = undefined;
    this.failStreak = { subgoal: '', errors: [] };
    this.airStops = { subgoal: '', errors: [] };
    this.rethink = undefined;
  }

  private regearing?: string;
  /** The dimension the milestone being made again was last looked at in. */
  private regearDimension?: string;
  /** Turns on the milestone being made again, for one that can be set aside (see regearStalled). */
  private regearStall?: StallTrack;
  /** Milestones no longer made again (given up after their turns, see regearStalled) until the next death. */
  private readonly regearDropped = new Set<string>();

  /**
   * A lost milestone being made again that the world may not offer (the bow: no chickens or spiders
   * about), past its turns without progress as when first worked on (Milestone.setAside): left until
   * the next death rather than worked on for ever. One per turn, as updateMilestones is called.
   */
  private regearStalled(m: Milestone, cc: CheckContext): boolean {
    const aside = m.setAside;
    if (!aside) return false;
    let progress = 0;
    try {
      progress = aside.progress(cc);
    } catch {
      /* counts as none */
    }
    if (this.regearStall?.id === m.id && !usesUpATurn(aside, this.state.subgoal)) {
      this.regearStall = { ...this.regearStall, best: Math.max(this.regearStall.best, progress) };
      return false;
    }
    let holding = false;
    let here: boolean | undefined;
    try {
      holding = aside.inHand?.(cc) ?? false;
      if (aside.lookHere) here = aside.lookHere(cc);
    } catch {
      here = aside.lookHere ? false : undefined;
    }
    const { track, stalled } = trackStall(this.regearStall, m.id, progress, aside.afterTurns * (holding ? 3 : 1), 3, here);
    this.regearStall = track;
    return stalled;
  }

  async run(): Promise<RunOutcome> {
    let turns = 0;
    try {
      for (;;) {
        if (this.stopRequested) return { reason: this.disconnected ? 'disconnected' : 'stopped', turns };
        const milestone = this.updateMilestones();
        if (!milestone) return { reason: 'complete', turns };
        if (turns >= this.d.config.maxTurns) return { reason: 'max-turns', turns };
        await this.waitUntilAlive();
        if (this.nightRestWanted || this.healRestTo) {
          await this.restUntilDay();
          await this.waitUntilAlive();
        }
        turns++;
        try {
          await this.runTurn(milestone);
        } catch (err) {
          if (err instanceof StopSignal) continue;
          if (err instanceof RestartTurn) {
            turns--;
            await this.sleep(1000); // give the reflexes a tick to start undoing the pause shelter
            continue;
          }
          if (err instanceof LLMAuthError) throw err;
          log.error(`Turn failed: ${(err as Error).stack ?? err}`);
          this.d.turnLog.event('turn_error', { error: String((err as Error).message ?? err) });
          await this.sleep(10_000);
        }
      }
    } finally {
      this.d.progress.save();
    }
  }

  /**
   * Wait for morning between turns, as asked by waitOutNight(): paused, so the reflexes dig a covered
   * hole and stay in it (fighting only what gets in); they climb out once this ends. Gives up when
   * no shelter is up after 40 s (nowhere to dig), the bot leaves it, or after 12 minutes.
   * As asked by hideAndHeal(health): the same hole, day or night, until health is back to that with
   * no hostile mob within 10 blocks (or 30 s more), or morning, or 4 minutes.
   */
  private async restUntilDay(): Promise<void> {
    const { bot, mcData } = this.d;
    const healTo = this.healRestTo;
    this.nightRestWanted = false;
    this.healRestTo = undefined;
    if (!(bot.entity && bot.health > 0) || (!healTo && !isNightTime(bot))) return;
    const start = Date.now();
    const from = bot.time.timeOfDay;
    const p = bot.entity.position;
    const where = `(${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)})`;
    const hp0 = bot.health;
    this.d.turnLog.event('night_rest', { timeOfDay: from, position: where, health: hp0, healTo });
    log.info(healTo ? `Hiding to heal near ${where} until health ${healTo} (now ${Math.round(hp0)})` : `Waiting out the night near ${where} (time ${from})`);
    this.resting = true;
    this.restHealTo = healTo;
    let inside = false;
    let why = healTo ? `it waited 4 minutes` : 'morning came';
    let healedAt = 0;
    // Health only comes back with food 18 or more: with nothing left to eat it stops a few points
    // up (two runs with no food stood in their holes at 8 health for 3 minutes, until stopped by hand).
    let best = bot.health;
    let bestAt = Date.now();
    const night0 = isNightTime(bot);
    try {
      while (healTo ? Date.now() - start < 4 * 60_000 : isNightTime(bot)) {
        if (healTo && night0 && !isNightTime(bot)) {
          why = 'morning came';
          break;
        }
        if (healTo && bot.health >= healTo) {
          // Healed: out once no mob waits close by (they come back to the hole), or 30 s on anyway.
          // Healed before any hole was dug (eating brings health back fast): on at once.
          healedAt ||= Date.now();
          const me = bot.entity.position;
          const close = Object.values(bot.entities).some((e) => e !== bot.entity && isHostile(e, mcData) && e.position.distanceTo(me) < 10);
          if (!close || !inside || Date.now() - healedAt > 30_000) {
            why = `healed${inside ? '' : ' before a hole was dug'}${close && inside ? ', a mob still close' : ''}`;
            break;
          }
        }
        if (healTo && bot.health > best + 0.4) {
          best = bot.health;
          bestAt = Date.now();
        } else if (healTo && bot.food < 18 && Date.now() - bestAt > 20_000) {
          why = `health stopped coming back at ${Math.round(bot.health)} (food ${bot.food}/20, nothing left to eat)`;
          break;
        }
        if (this.stopRequested) {
          why = 'the run was stopped';
          break;
        }
        await this.sleep(2000);
        if (!(bot.entity && bot.health > 0) || this.diedSinceLastTurn) {
          why = 'the bot died';
          break;
        }
        const sheltered = this.shelterProbe?.() ?? false;
        if (sheltered) inside = true;
        else if (inside) {
          why = 'it came out of the shelter';
          break;
        } else if (Date.now() - start > 40_000) {
          why = 'it could not dig in there';
          break;
        }
        if (Date.now() - start > 12 * 60_000) {
          why = 'it waited 12 minutes';
          break;
        }
      }
    } finally {
      this.resting = false;
      this.restHealTo = undefined;
    }
    const mins = ((Date.now() - start) / 60_000).toFixed(1);
    this.d.turnLog.event('night_rest_end', { timeOfDay: bot.time.timeOfDay, why, minutes: Number(mins), health: bot.health });
    log.info(`${healTo ? 'Heal' : 'Night'} rest over: ${why} (${mins} min)`);
    this.note(
      healTo
        ? `Hid in a covered hole near ${where} to heal (${mins} min; ${why}); health ${Math.round(hp0)} → ${Math.round(bot.health)}/20.`
        : `Waited out the night near ${where} from time ${from} to ${bot.time.timeOfDay} (${mins} min; ${why}); health ${Math.round(hp0)} → ${Math.round(bot.health)}/20.`,
    );
    await this.sleep(1000); // give the reflexes a tick to start climbing out
  }

  private async waitUntilAlive(): Promise<void> {
    const { bot } = this.d;
    // Again when the bot dies while it waits for calm: recording 40 burned to death in a ghast fight
    // during that wait, and the next turn was planned a second later, before the death note said
    // where its gear lay, so it dug in for the night instead of going back for it.
    for (let round = 0; round < 3; round++) {
      if (!(bot.entity && bot.health > 0)) {
        log.info('Waiting for respawn...');
        await Promise.race([new Promise<void>((r) => bot.once('spawn', () => r())), this.sleep(30_000)]);
      }
      if (this.diedSinceLastTurn) {
        // mineflayer respawns on its own, often before this runs; the world around the respawn
        // point arrives over the next seconds, and until then every block search comes back empty.
        this.diedSinceLastTurn = false;
        await Promise.race([bot.waitForChunksToLoad(), this.sleep(20_000)]);
        await this.sleep(2000); // the death note arrives shortly after the respawn
      }
      // Let a running reflex (a fight, eating) finish, so the observation isn't taken mid-fight, and
      // give the reflexes a moment to deal with danger before spending a model call.
      const release = await this.control.acquire('observe');
      release();
      if (this.calmWaiter && !(await this.calmWaiter(30_000))) log.info('Still in danger after waiting; planning anyway');
      if (!this.diedSinceLastTurn && bot.entity && bot.health > 0) return;
    }
  }

  private calmWaiter?: (maxMs: number) => Promise<boolean>;

  /** The reflex layer tells the agent when it's calm enough to plan (see Reflexes.waitForCalm). */
  setCalmWaiter(fn: (maxMs: number) => Promise<boolean>): void {
    this.calmWaiter = fn;
  }

  private async runTurn(milestone: Milestone): Promise<void> {
    const { bot, mcData, config, turnLog } = this.d;
    const st = this.state;
    st.turn += 1;
    const turn = st.turn;
    const started = Date.now();
    const subgoalBefore = st.subgoal;

    // OBSERVE
    const snapshot = buildSnapshot(bot, mcData);
    const events = this.events.splice(0).map((e) => (e.count > 1 ? `${e.text} (×${e.count})` : e.text));
    const rethink = this.rethink;
    this.rethink = undefined;
    const { library } = this.d;
    const lastResult = st.recentResults.at(-1);
    const skillQuery = [milestone.id, milestone.title, milestone.goal, subgoalBefore, lastResult?.subgoal, lastResult?.error].filter(Boolean).join(' ');
    const learnedShown = library.forPrompt(skillQuery, { turn, milestone: milestone.id });
    const prompt = buildTurnPrompt({
      milestone,
      // A set-aside milestone taken up again shows its own number, and the one it was put off for next.
      milestoneNumber: (this.resumed === milestone.id ? this.d.curriculum.findIndex((m) => m.id === milestone.id) : st.milestoneIndex) + 1,
      milestoneTotal: this.d.curriculum.length,
      upNext: this.d.curriculum.slice(st.milestoneIndex + (this.resumed === milestone.id ? 0 : 1), st.milestoneIndex + (this.resumed === milestone.id ? 2 : 3)).map((m) => m.title),
      memory: this.world.describe(),
      subgoal: subgoalBefore,
      snapshot,
      recent: st.recentResults,
      skills: this.d.skills.forPrompt(),
      learned: { shown: learnedShown, total: library.size },
      events,
      rethink,
    });
    if (rethink) {
      log.warn(`Asking the LLM to rethink "${rethink.subgoal}" after ${rethink.errors.length} failures`);
      turnLog.event('rethink', { turn, subgoal: rethink.subgoal, errors: rethink.errors });
    }
    log.turn(`#${turn} ${milestone.id}${subgoalBefore ? ` / ${subgoalBefore}` : ''} (prompt ${prompt.length + this.system.length} chars)`);

    // PLAN (or carry on with what a reflex broke into: the same milestone, nothing to rethink; or
    // first deal with a mob spawner close by, as a player does before going on with the work)
    const spawner = this.spawnerAction();
    // Not when hurt with nothing to eat and too hungry to heal: the plan the reflex broke into was made
    // for a bot that could heal, and the planner has a way out (food back through the portal, a hunt).
    // Recording 51's bot ate its last chicken in its walls by a blaze spawner, and five minutes on went
    // back to the same blaze code at 11 health and 17 food.
    const starving = bot.health < 14 && bot.food < 18 && !bestFood(bot, mcData) && !mildBadFood(bot, mcData);
    if (starving && this.resume) log.info(`Not carrying on after the reflex: health ${Math.round(bot.health)}/20, food ${bot.food}/20 and nothing to eat; planning afresh`);
    // Nor through a portal: the plan was made for the other side. A test bot sent back for arrows
    // was walked into its portal by the reflex that broke in, and the same plan, carried on in the
    // Overworld, took it straight back through.
    const crossed = this.resume && this.resume.dimension !== dimensionOf(bot);
    if (crossed) log.info(`Not carrying on after the reflex: the plan was made in the ${this.resume!.dimension}, and the bot is in the ${dimensionOf(bot)} now; planning afresh`);
    const again = !spawner && !starving && !crossed && this.resume && this.resume.milestone === milestone.id && !rethink ? this.resume : undefined;
    this.resume = undefined;
    let plan: Awaited<ReturnType<Agent['plan']>>;
    try {
      if (again || spawner) {
        if (again) log.info(`Carrying on after the reflex (${again.why}): no new plan`);
        else log.info(`Mob spawner close by: ${spawner!.subgoal} before the work`);
        // Nobody reads this turn's prompt: its notes wait for the next one that is planned.
        this.events.unshift(...events.map((text) => ({ text, count: 1 })));
      }
      plan = spawner ? { action: spawner, calls: [] } : again ? { action: { ...again.action, skills: undefined }, calls: [] } : await this.plan(prompt, milestone.id);
    } catch (err) {
      if (err instanceof RestartTurn) {
        // Put the notes back for the fresh observation.
        this.events.unshift(...events.map((text) => ({ text, count: 1 })));
        this.rethink = rethink;
        st.turn -= 1;
      }
      throw err;
    }
    const action = plan.action;

    // New or updated learned skills come first: the code may call them straight away.
    const skillsDefined = action?.skills !== undefined ? this.defineSkills(action.skills, turn, milestone.id) : [];
    const skillCalls: Array<{ name: string; ok: boolean; error?: string }> = [];

    // ACT
    const before = inventoryCounts(bot);
    const startPos = bot.entity?.position.clone();
    const startDimension = dimensionOf(bot);
    let result: RunResult;
    if (action) {
      log.llm(`${action.thought}${action.subgoal ? `  [${action.subgoal}]` : ''}`);
      log.debug(`code:\n${action.code}`);
      result = await this.execute(action.code, turn, skillCalls);
    } else {
      result = { ok: false, error: `The model did not return a usable reply: ${plan.error}`, logs: [], durationMs: 0, timedOut: false, interrupted: false, phase: 'compile' };
    }
    const delta = inventoryDelta(before, inventoryCounts(bot));

    // REFLECT
    const subgoal = action?.subgoal ?? subgoalBefore ?? milestone.id;
    const summary: ActionSummary = {
      turn,
      subgoal,
      ok: result.ok,
      durationMs: result.durationMs,
      returnValue: result.returnValue,
      error: result.error,
      stack: result.stack,
      timedOut: result.timedOut || undefined,
      interrupted: result.interrupted || undefined,
      inventoryDelta: formatDelta(delta),
      logs: result.logs.length ? result.logs : undefined,
      code: result.ok || result.interrupted ? undefined : action?.code,
    };
    if (result.ok) log.act(`OK in ${(result.durationMs / 1000).toFixed(1)}s → ${result.returnValue ?? '(no return value)'} | ${summary.inventoryDelta}`);
    else log.fail(`${result.error} | ${summary.inventoryDelta}`);

    st.recentResults = [...st.recentResults, summary].slice(-RECENT_KEPT);
    st.subgoal = subgoal;
    const moved = startPos && bot.entity ? startPos.distanceTo(bot.entity.position) : 0;
    this.reflect(summary, moved, gainedWorth(delta).length > 0);
    const broke = result.interrupted && !this.diedSinceLastTurn ? /Interrupted by reflex: (.*)/.exec(result.error ?? '')?.[1] : undefined;
    const tries = spawner && broke && this.spawnerTurn ? this.spawnerTries.get(this.spawnerTurn.key) : undefined;
    if (tries && refundSpawnerTry(tries, this.spawnerTurn!.act)) log.debug(`spawner: the ${this.spawnerTurn!.act} turn was cut short by a reflex (${broke}); not counted`);
    const times = (again?.times ?? 0) + 1;
    if (action && broke && times <= RESUMES_IN_A_ROW) this.resume = { milestone: milestone.id, action, times, why: broke, dimension: again?.dimension ?? startDimension };
    library.flush();

    turnLog.turn({
      turn,
      milestone: milestone.id,
      subgoal,
      snapshot,
      events,
      promptChars: prompt.length,
      systemChars: this.system.length,
      llm: plan.calls,
      response: action ?? null,
      parseError: plan.error,
      ...(skillsDefined.length ? { skillsDefined } : {}),
      ...(skillCalls.length ? { skillCalls } : {}),
      learnedShown: learnedShown.map((s) => s.name),
      result: { ...result, inventoryDelta: delta },
      durationMs: Date.now() - started,
    });
    this.d.progress.save();
  }

  /** Validate and register the skills a reply defines; problems go into the next prompt. */
  private defineSkills(raw: unknown, turn: number, milestoneId: string): Array<{ name: string; ok: boolean; error?: string; version?: number }> {
    const results = this.d.library.defineAll(raw, { turn, milestone: milestoneId });
    const out: Array<{ name: string; ok: boolean; error?: string; version?: number }> = [];
    for (const r of results) {
      if (r.ok && r.unchanged) {
        log.debug(`Skill ${r.skill.name}(${r.skill.params}) sent again unchanged: kept at v${r.skill.version}`);
        out.push({ name: r.skill.name, ok: true, version: r.skill.version });
      } else if (r.ok) {
        log.info(`Skill ${r.replaced ? 'updated' : 'defined'}: ${r.skill.name}(${r.skill.params}) v${r.skill.version}`);
        out.push({ name: r.skill.name, ok: true, version: r.skill.version });
      } else {
        log.warn(`Skill ${r.name} rejected: ${r.error}`);
        this.note(`Your skill "${r.name}" was not added: ${r.error}`);
        out.push({ name: r.name, ok: false, error: r.error });
      }
    }
    return out;
  }

  /** A learned skill call finished (from inside the sandbox). */
  private onSkillResult(name: string, ok: boolean, error: string | undefined, turn: number): void {
    const saved = this.d.library.recordResult(name, ok, error, turn);
    if (saved) {
      const s = this.d.library.get(name)!;
      this.note(`Skill ${name}(${s.params}) worked and is saved in your library${s.version > 1 ? ` (version ${s.version})` : ''}.`);
      this.d.turnLog.event('skill_saved', { turn, name, version: s.version });
    }
  }

  /**
   * Track consecutive failures of the same subgoal; after three, ask for a rethink. An action that
   * "works" but gains nothing, goes nowhere and says the same thing each time is stuck too. A failure
   * that still gained something worth having (raw gold mined, ingots out of the furnace) is a plan
   * getting there a turn at a time, not one going round: the gold helmet's mine-and-smelt failed on
   * "ingots so far" three turns running, gaining each time, and the rethink sent the bot up out of the
   * mine and away from its furnace.
   */
  private reflect(a: ActionSummary, moved = 0, gained = false): void {
    const air = airStreak(this.airStops, a);
    this.airStops = air.streak;
    if (air.rethink) {
      this.rethink = air.rethink;
      this.failStreak = { subgoal: '', errors: [] };
      return;
    }
    if (a.interrupted) return; // a reflex or a death stopped it: says nothing about the approach (but see airStreak)
    if (a.ok) {
      const idle = a.inventoryDelta === 'no change' && moved < 2;
      const said = `${a.subgoal.trim().toLowerCase()}|${a.returnValue ?? ''}`;
      this.idleStreak = idle ? { said, count: this.idleStreak.said === said ? this.idleStreak.count + 1 : 1 } : { said: '', count: 0 };
      if (this.idleStreak.count < FAILS_BEFORE_RETHINK) {
        this.failStreak = { subgoal: '', errors: [] };
        return;
      }
      this.idleStreak = { said: '', count: 0 };
      this.rethink = {
        subgoal: a.subgoal,
        errors: Array(FAILS_BEFORE_RETHINK).fill(`no error, but nothing gained and no movement: "${a.returnValue ?? '(no return value)'}"`),
      };
      this.failStreak = { subgoal: '', errors: [] };
      return;
    }
    this.idleStreak = { said: '', count: 0 };
    if (gained) {
      this.failStreak = { subgoal: '', errors: [] };
      return;
    }
    const key = a.subgoal.trim().toLowerCase();
    if (this.failStreak.subgoal !== key) this.failStreak = { subgoal: key, errors: [] };
    this.failStreak.errors.push(a.error ?? 'unknown error');
    if (this.failStreak.errors.length >= FAILS_BEFORE_RETHINK) {
      this.rethink = { subgoal: a.subgoal, errors: [...this.failStreak.errors] };
      this.failStreak = { subgoal: '', errors: [] };
    }
  }

  private async plan(
    prompt: string,
    milestoneId: string,
  ): Promise<{ action?: Action; error?: string; calls: Array<Record<string, unknown>> }> {
    const calls: Array<Record<string, unknown>> = [];
    const record = (purpose: string, res: LLMResponse, promptChars: number) =>
      calls.push({ purpose, promptChars, durationMs: res.durationMs, model: res.model, usage: res.usage, text: res.text });

    const first = await this.callLLM({ system: this.system, prompt, purpose: 'plan' }, milestoneId);
    record('plan', first, prompt.length);
    let parsed = parseAction(first.text);
    if (parsed.ok) return { action: parsed.action, calls };

    log.warn(`Malformed reply (${parsed.error}); asking once more`);
    const retryPrompt = buildRetryPrompt(prompt, parsed.error, first.text);
    const second = await this.callLLM({ system: this.system, prompt: retryPrompt, purpose: 'plan-retry' }, milestoneId);
    record('plan-retry', second, retryPrompt.length);
    parsed = parseAction(second.text);
    if (parsed.ok) return { action: parsed.action, calls };
    return { error: parsed.error, calls };
  }

  private async callLLM(req: LLMRequest, milestoneId: string): Promise<LLMResponse> {
    const stats = this.state.stats;
    for (let attempt = 1; ; attempt++) {
      if (this.stopRequested) throw new StopSignal();
      stats.llmCalls += 1;
      stats.llmCallsByMilestone[milestoneId] = (stats.llmCallsByMilestone[milestoneId] ?? 0) + 1;
      try {
        const res = await this.d.provider.complete(req);
        for (const w of res.warnings ?? []) log.warn(w);
        log.debug(`LLM ${req.purpose} took ${(res.durationMs / 1000).toFixed(1)}s`);
        this.limitBackoffMs = 15 * 60_000;
        return res;
      } catch (err) {
        if (err instanceof UsageLimitError) {
          await this.pauseForUsageLimit(err);
          throw new RestartTurn();
        }
        if (err instanceof LLMAuthError) throw err;
        if (this.stopRequested) throw new StopSignal();
        if (attempt >= 4) throw err;
        const wait = 5_000 * 2 ** (attempt - 1);
        log.warn(`LLM call failed (${(err as Error).message}); retrying in ${wait / 1000}s`);
        await this.sleep(wait);
      }
    }
  }

  private async pauseForUsageLimit(err: UsageLimitError): Promise<void> {
    const now = Date.now();
    let wakeAt: number;
    if (err.resetsAt && err.resetsAt.getTime() > now) {
      wakeAt = err.resetsAt.getTime() + 60_000; // a minute of slack after the reset
    } else {
      wakeAt = now + this.limitBackoffMs;
      this.limitBackoffMs = Math.min(this.limitBackoffMs * 2, 60 * 60_000);
    }
    const pause: UsagePause = {
      at: new Date(now).toISOString(),
      resetsAt: err.resetsAt?.toISOString(),
      limitType: err.limitType,
      message: err.message,
    };
    this.state.stats.usagePauses.push(pause);
    this.d.progress.save();
    this.d.turnLog.event('usage_pause', { ...pause, wakeAt: new Date(wakeAt).toISOString() });
    log.warn(
      `Usage limit reached: ${err.message}. ` +
        (err.resetsAt ? `Resets at ${err.resetsAt.toLocaleString()}. ` : 'Reset time unknown. ') +
        `Pausing until ${new Date(wakeAt).toLocaleString()}.`,
    );
    this.setPaused(true);
    try {
      while (Date.now() < wakeAt && !this.stopRequested) {
        await this.sleep(Math.min(wakeAt - Date.now(), 5 * 60_000));
        if (Date.now() < wakeAt && !this.stopRequested) {
          log.info(`Still paused for usage limit; ${Math.ceil((wakeAt - Date.now()) / 60_000)} min left`);
        }
      }
    } finally {
      this.setPaused(false);
      pause.resumedAt = new Date().toISOString();
      this.d.progress.save();
      this.d.turnLog.event('usage_resume', { at: pause.resumedAt });
      if (!this.stopRequested) log.info('Resuming after usage-limit pause');
    }
    if (this.stopRequested) throw new StopSignal();
  }

  private setPaused(paused: boolean): void {
    this.paused = paused;
    for (const l of this.pauseListeners) l(paused);
  }

  /** Mob spawners met, by position: how often each was gone for or left (see spawnerAction). */
  private readonly spawnerTries = new Map<string, { breaks: number; leaves: number; refunds?: number; at: number }>();
  /** The spawner this turn's action went for, and how (see refundSpawnerTry). */
  private spawnerTurn?: { key: string; act: 'break' | 'leave' };

  /**
   * A mob spawner within 20 blocks in the Overworld: break it before going on with the work, as a
   * player does, or, too hurt, crowded or without a pickaxe, keep away from it and work somewhere
   * else. Twice each per spawner in 10 minutes, then the planner is left to it. (Recording 37 worked
   * beside a cave spider spawner for two and a half minutes, through four fights, and died there.)
   */
  private spawnerAction(): Action | undefined {
    const { bot, mcData } = this.d;
    this.spawnerTurn = undefined;
    if (!bot.entity) return undefined;
    const sp = spawnersNear(bot, 20)[0];
    if (!sp) return undefined;
    const now = Date.now();
    const key = sp.pos.toString();
    let t = this.spawnerTries.get(key);
    if (!t || now - t.at > 10 * 60_000) this.spawnerTries.set(key, (t = { breaks: 0, leaves: 0, at: now }));
    const what = describeSpawner(sp);
    const me = bot.entity.position;
    const crowd = Object.values(bot.entities).filter((e) => e !== bot.entity && isHostile(e, mcData) && e.position.distanceTo(me) < 10).length;
    const pickaxe = bot.inventory.items().some((i) => i.name.endsWith('_pickaxe'));
    const covered = Boolean(bot.inventory.slots[6]) || bot.inventory.items().some((i) => i.name === 'shield') || bot.inventory.slots[45]?.name === 'shield';
    const choice = spawnerChoice({ pickaxe, health: bot.health, crowd, mob: sp.mob, covered, breaks: t.breaks, leaves: t.leaves });
    if (choice?.act) this.spawnerTurn = { key, act: choice.act };
    if (choice?.act === 'break') {
      t.breaks++;
      return {
        thought: `A ${what}, ${Math.round(sp.dist)} blocks off: break it before going on, or it keeps sending ${sp.mob ?? 'mob'}s at me.`,
        subgoal: 'break the spawner',
        code: 'return await breakSpawner();',
      };
    }
    if (choice?.act === 'leave') {
      t.leaves++;
      return {
        thought: `A ${what}, ${Math.round(sp.dist)} blocks off, and I can't break it now (${choice.why}): keep away from it and work somewhere else.`,
        subgoal: 'leave the spawner',
        code: 'return await leaveSpawner();',
      };
    }
    return undefined;
  }

  private async execute(code: string, turn = this.state.turn, calls: Array<{ name: string; ok: boolean; error?: string }> = []): Promise<RunResult> {
    const { bot, mcData, config, skills, library } = this.d;
    // Wait for any reflex that has the bot right now.
    const release = await this.control.acquire('action');
    // A container left open by the last action (cut short) would make the server ignore this one's
    // clicks in the inventory: crafting, equipping, dropping.
    const stray = closeStrayWindow(bot);
    if (stray) log.info(`Closed a ${stray} window the last action left open`);
    const interrupt = new AbortController();
    this.actionInterrupt = interrupt;
    // What an action leaves running once stopped may not act on the bot (see actionScope.ts).
    fenceStaleCalls(bot, (what) => {
      if (Date.now() - this.staleToldAt > 5000) {
        this.staleToldAt = Date.now();
        log.debug(`refused bot.${what}() from an action already stopped`);
      }
    });
    let handle: BotProxyHandle | undefined;
    try {
      return await runSandboxed({
        code,
        timeoutMs: config.actionTimeoutMs,
        interrupt: interrupt.signal,
        globals: (rt) => {
          handle = createBotProxy(bot, rt.signal);
          const ctx: SkillContext = {
            bot,
            mcData,
            signal: rt.signal,
            deadline: rt.deadline,
            log: rt.log,
            restUntilDay: () => {
              this.nightRestWanted = true;
            },
            restUntilHealed: (health: number) => {
              this.healRestTo = health;
            },
          };
          const bound = skills.bind(ctx);
          const findSkills = (query?: unknown) => {
            const q = typeof query === 'string' ? query : '';
            const found = q.trim() ? library.search(q, 12) : library.all();
            return found.map((s) => `${s.name}(${s.params}) — ${s.description} [${SkillLibrary.record(s)}]`);
          };
          const world = this.world;
          return {
            ...bound,
            skills: bound,
            findSkills,
            remember: (key: unknown, value?: unknown) => world.remember(key, value),
            forget: (key: unknown) => world.forget(key),
            recall: (key: unknown) => world.recall(key),
            bot: handle.proxy,
            mcData,
            Vec3,
            goals,
          };
        },
        learned: {
          skills: library.sandboxSkills(),
          onResult: (name, ok, error) => {
            calls.push({ name, ok, ...(error ? { error } : {}) });
            this.onSkillResult(name, ok, error, turn);
          },
        },
        onLog: (line) => log.act(`  log: ${line}`),
        onFinish: () => {
          handle?.dispose();
          haltBot(bot);
        },
      });
    } finally {
      if (this.actionInterrupt === interrupt) this.actionInterrupt = undefined;
      release();
    }
  }

  /** Sleep that wakes early when the agent is stopped. */
  private sleep(ms: number): Promise<void> {
    const ac = new AbortController();
    this.sleepAbort = ac;
    return new Promise<void>((resolve) => {
      const t = setTimeout(done, ms);
      ac.signal.addEventListener('abort', done, { once: true });
      function done() {
        clearTimeout(t);
        resolve();
      }
    });
  }
}
