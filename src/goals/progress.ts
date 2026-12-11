// Persistent run state (data/progress.json) so a crashed or paused run resumes where it left off.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export interface ActionSummary {
  turn: number;
  subgoal: string;
  ok: boolean;
  durationMs: number;
  returnValue?: string;
  error?: string;
  stack?: string;
  timedOut?: boolean;
  /** Stopped by a reflex or by death, not by its own error. */
  interrupted?: boolean;
  inventoryDelta: string;
  logs?: string[];
  /** Kept for failed actions so the LLM can fix its code. */
  code?: string;
}

export interface UsagePause {
  at: string;
  resetsAt?: string;
  limitType?: string;
  message: string;
  resumedAt?: string;
}

export interface DeathRecord {
  at: string;
  turn: number;
  cause: string;
  position: string;
  lost: string;
}

/** A remembered location. */
export interface Place {
  x: number;
  y: number;
  z: number;
  dimension: string;
  at: string;
  /** Who recorded it: the agent itself ('auto') or the model's code ('model'). */
  by: 'auto' | 'model';
}

export interface ProgressState {
  version: 1;
  createdAt: string;
  updatedAt: string;
  goalKey: string;
  milestoneIndex: number;
  completed: Array<{ id: string; at: string; turn: number; llmCalls: number; implied?: boolean; afterSetAside?: boolean }>;
  /** Milestones put off for now (Milestone.setAside), by id, behind milestoneIndex. */
  setAside?: string[];
  turn: number;
  subgoal?: string;
  recentResults: ActionSummary[];
  /** The model's own notes (remember(key, text)), shown in every prompt. */
  notes: Record<string, string>;
  /** Places worth finding again: portals, the stronghold, ... (auto-recorded or remember(key, pos)). */
  places: Record<string, Place>;
  /** Things the agent saw happen that milestone checks need, e.g. dragonKilled. */
  flags: Record<string, unknown>;
  stats: {
    runs: number;
    llmCalls: number;
    llmCallsByMilestone: Record<string, number>;
    deaths: number;
    deathLog: DeathRecord[];
    usagePauses: UsagePause[];
  };
}

function fresh(goalKey: string): ProgressState {
  const now = new Date().toISOString();
  return {
    version: 1,
    createdAt: now,
    updatedAt: now,
    goalKey,
    milestoneIndex: 0,
    completed: [],
    turn: 0,
    recentResults: [],
    notes: {},
    places: {},
    flags: {},
    stats: { runs: 0, llmCalls: 0, llmCallsByMilestone: {}, deaths: 0, deathLog: [], usagePauses: [] },
  };
}

export class ProgressStore {
  private constructor(
    readonly file: string,
    public state: ProgressState,
  ) {}

  /**
   * The built-in curriculum uses progress.json; each custom goal gets its own file so switching
   * goals does not clobber curriculum progress.
   */
  static open(dataDir: string, customGoal: string | undefined, startFresh: boolean): ProgressStore {
    mkdirSync(dataDir, { recursive: true });
    const goalKey = customGoal ? `custom:${customGoal}` : 'curriculum';
    const name = customGoal
      ? `progress-custom-${createHash('sha1').update(customGoal).digest('hex').slice(0, 10)}.json`
      : 'progress.json';
    const file = path.join(dataDir, name);
    let state = fresh(goalKey);
    if (!startFresh && existsSync(file)) {
      try {
        const loaded = JSON.parse(readFileSync(file, 'utf8')) as ProgressState;
        if (loaded.version === 1 && loaded.goalKey === goalKey) state = { ...fresh(goalKey), ...loaded, stats: { ...fresh(goalKey).stats, ...loaded.stats } };
      } catch {
        renameSync(file, `${file}.corrupt-${Date.now()}`);
      }
    }
    state.stats.runs += 1;
    const store = new ProgressStore(file, state);
    store.save();
    return store;
  }

  save(): void {
    this.state.updatedAt = new Date().toISOString();
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.state, null, 2));
    renameSync(tmp, this.file);
  }
}
