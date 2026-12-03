/**
 * Background work that gives way to the user's actions (the offline fork-coverage
 * check, which runs by itself when the page is idle).
 *
 * Before: every action waited for the whole check, so clicking Step right after
 * step 6 waited for all eight configs (about 1.7 s in Chrome, 2 to 3 s in Node).
 * Now an action waits only until the check reaches its next safe point (between
 * two of its steps), runs, and the check resumes once no action has run for
 * `graceMs`. Measured actions still never overlap the check: while one runs, the
 * check is parked.
 */
export class ForegroundGate {
  private running = 0;
  private backgroundBusy = false;
  private lastActionEnd = Number.NEGATIVE_INFINITY;
  private parkedWaiters: Array<() => void> = [];
  private idleWaiters: Array<() => void> = [];
  private chain: Promise<unknown> = Promise.resolve();
  private readonly graceMs: number;

  constructor(graceMs: number) {
    this.graceMs = graceMs;
  }

  /** Run a user action. It waits for background work to park, never for it to finish. */
  async foreground<T>(action: () => Promise<T>): Promise<T> {
    this.running++;
    try {
      while (this.backgroundBusy) await new Promise<void>(resolve => this.parkedWaiters.push(resolve));
      return await action();
    } finally {
      this.running--;
      if (this.running === 0) {
        this.lastActionEnd = performance.now();
        const waiters = this.idleWaiters;
        this.idleWaiters = [];
        for (const resolve of waiters) resolve();
      }
    }
  }

  /**
   * Run background work, one at a time. `work` calls `yieldPoint` at safe points;
   * it returns how long the work stayed parked there (0 when nothing was waiting),
   * so the work can report its own busy time.
   */
  background<T>(work: (yieldPoint: () => Promise<number>) => Promise<T>): Promise<T> {
    const run = this.chain.then(async () => {
      await this.acquire();
      try {
        return await work(() => this.yieldPoint());
      } finally {
        this.release();
      }
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async yieldPoint(): Promise<number> {
    if (this.running === 0) return 0;
    const t = performance.now();
    this.release();
    await this.acquire();
    return performance.now() - t;
  }

  private release(): void {
    this.backgroundBusy = false;
    const waiters = this.parkedWaiters;
    this.parkedWaiters = [];
    for (const resolve of waiters) resolve();
  }

  /** Wait until no action is running and none has ended within graceMs, then mark the background busy. */
  private async acquire(): Promise<void> {
    for (;;) {
      if (this.running > 0) {
        await new Promise<void>(resolve => this.idleWaiters.push(resolve));
        continue;
      }
      const wait = this.lastActionEnd + this.graceMs - performance.now();
      if (wait > 0) {
        await new Promise<void>(resolve => setTimeout(resolve, wait));
        continue;
      }
      // Checked and set in the same synchronous turn: no action can slip in between.
      this.backgroundBusy = true;
      return;
    }
  }
}
