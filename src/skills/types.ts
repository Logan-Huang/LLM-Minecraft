import type { Bot } from 'mineflayer';
import type { IndexedData } from 'minecraft-data';

/** What every skill receives. `signal` fires when the action times out or is interrupted. */
export interface SkillContext {
  bot: Bot;
  mcData: IndexedData;
  signal: AbortSignal;
  /** Epoch ms when the current action will be killed; long skills stop early and report progress. */
  deadline: number;
  log: (...args: unknown[]) => void;
  /**
   * Ask the agent to wait out the night once this action ends: between turns, while the reflexes
   * keep the bot in a covered hole. Only set inside the agent loop.
   */
  restUntilDay?: () => void;
  /** Ask the agent to rest in a covered hole once this action ends until health is back to this. */
  restUntilHealed?: (health: number) => void;
}

export interface SkillDef {
  name: string;
  /** e.g. "mineBlock(name, count = 1)" */
  signature: string;
  /** One line, shown to the LLM. */
  description: string;
  /** Extra words for relevance matching. */
  keywords?: string[];
  source: 'base' | 'learned';
  // Skills take loosely typed arguments from LLM-written code.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  run: (ctx: SkillContext, ...args: any[]) => unknown;
}

export class SkillError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SkillError';
  }
}
