// Append-only JSONL log: one line per turn plus event lines (usage pauses, milestones, deaths).

import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

export class TurnLog {
  readonly file: string;

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    this.file = path.join(dir, `run-${stamp}.jsonl`);
  }

  turn(record: Record<string, unknown>): void {
    this.write({ type: 'turn', ...record });
  }

  event(kind: string, data: Record<string, unknown> = {}): void {
    this.write({ type: 'event', kind, ...data });
  }

  private write(record: Record<string, unknown>): void {
    appendFileSync(this.file, `${JSON.stringify({ ts: new Date().toISOString(), ...record })}\n`);
  }
}
