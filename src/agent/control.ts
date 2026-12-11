// Who is steering the bot right now: the LLM's action or a reflex. A small FIFO mutex.
//
// The agent holds the lock while an action runs; a reflex interrupts the action, takes the lock,
// does its thing and releases it. The agent also waits for the lock before each turn, so the LLM
// never plans from a snapshot taken in the middle of a fight.

export class ControlLock {
  private held = false;
  private holder = '';
  private readonly queue: Array<{ who: string; grant: () => void }> = [];

  /** Resolves with a release function once the caller holds the lock. */
  acquire(who: string): Promise<() => void> {
    return new Promise((resolve) => {
      const grant = () => {
        this.held = true;
        this.holder = who;
        let released = false;
        resolve(() => {
          if (released) return;
          released = true;
          this.release();
        });
      };
      if (!this.held) grant();
      else this.queue.push({ who, grant });
    });
  }

  isFree(): boolean {
    return !this.held;
  }

  /** Name passed to acquire() by the current holder ('' when free). */
  get owner(): string {
    return this.held ? this.holder : '';
  }

  private release(): void {
    const next = this.queue.shift();
    if (next) next.grant();
    else {
      this.held = false;
      this.holder = '';
    }
  }
}
