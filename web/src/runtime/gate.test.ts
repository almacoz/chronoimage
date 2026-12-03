import { describe, expect, it } from 'vitest';
import { ForegroundGate } from './gate.js';

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** Background work of `pieces` pieces of `pieceMs` each, with a yield point between pieces. */
function work(log: string[], state: { inBackground: boolean }, pieces: number, pieceMs: number) {
  return async (yieldPoint: () => Promise<number>) => {
    let parked = 0;
    for (let i = 0; i < pieces; i++) {
      state.inBackground = true;
      await sleep(pieceMs);
      state.inBackground = false;
      log.push(`bg${i}`);
      parked += await yieldPoint();
    }
    return parked;
  };
}

describe('ForegroundGate', () => {
  it('an action waits for the background to reach its next yield point, not for all of it, and never overlaps it', async () => {
    const gate = new ForegroundGate(0);
    const log: string[] = [];
    const state = { inBackground: false };
    const background = gate.background(work(log, state, 20, 10)); // about 200 ms in all
    await sleep(25);
    const t = performance.now();
    await gate.foreground(async () => {
      expect(state.inBackground).toBe(false);
      log.push('action');
      await sleep(5);
      expect(state.inBackground).toBe(false);
    });
    const waited = performance.now() - t;
    expect(waited).toBeLessThan(100); // one piece (10 ms) plus the action, far from the whole 200 ms
    const parked = await background;
    expect(log.indexOf('action')).toBeGreaterThan(0);
    expect(log.indexOf('action')).toBeLessThan(log.length - 1); // the background finished after the action
    expect(parked).toBeGreaterThan(0);
  });

  it('the background resumes only after no action has run for graceMs', async () => {
    const gate = new ForegroundGate(80);
    const log: string[] = [];
    const state = { inBackground: false };
    const background = gate.background(work(log, state, 5, 5));
    await sleep(8);
    await gate.foreground(async () => {
      log.push('action');
    });
    const actionEnd = performance.now();
    const before = log.length;
    await sleep(40);
    expect(log.length).toBe(before); // still parked inside the grace period
    await background;
    expect(performance.now() - actionEnd).toBeGreaterThanOrEqual(75);
  });

  it('an action that arrives as a message while the background awaits only microtasks still gets in (as in the browser Worker)', async () => {
    // In Chrome the click reaches the Worker as a message event (a task). The check's own awaits
    // resolve as microtasks there, so unless a yield point gives the event loop a task turn, the
    // message is not even received until the whole check ends: the action never registers and
    // the check never parks. In Node, WebCrypto resolves through the event loop, which hid this
    // (found by Kiro in Chrome, Dec 3: 1.7 s for a click that lands while the check runs).
    const gate = new ForegroundGate(0);
    const busyWait = (ms: number) => {
      const end = performance.now() + ms;
      while (performance.now() < end) { /* the guest computing a step */ }
    };
    let backgroundDoneAt = 0;
    const background = gate.background(async yieldPoint => {
      for (let i = 0; i < 30; i++) {
        busyWait(10);
        await Promise.resolve(); // microtask only, like a capture whose hashing is already resolved
        await yieldPoint();
      }
      backgroundDoneAt = performance.now();
    });
    const channel = new MessageChannel();
    const actionRanAt = new Promise<number>(resolve => {
      channel.port1.onmessage = () => {
        void gate.foreground(async () => resolve(performance.now()));
      };
    });
    await new Promise(resolve => setTimeout(resolve, 0)); // let the background start
    channel.port2.postMessage('click'); // queued as a task while the background runs
    const ranAt = await actionRanAt;
    await background;
    channel.port1.close();
    expect(ranAt).toBeLessThan(backgroundDoneAt); // the action got in before the check finished
  });

  it('a yield point with no action waiting returns 0 and does not park', async () => {
    const gate = new ForegroundGate(1000);
    const parked = await gate.background(async yieldPoint => (await yieldPoint()) + (await yieldPoint()));
    expect(parked).toBe(0);
  });

  it('runs background work one at a time', async () => {
    const gate = new ForegroundGate(0);
    let busy = 0;
    let maxBusy = 0;
    const job = () => gate.background(async yieldPoint => {
      for (let i = 0; i < 3; i++) {
        busy++;
        maxBusy = Math.max(maxBusy, busy);
        await sleep(5);
        busy--;
        await yieldPoint();
      }
    });
    await Promise.all([job(), job(), job()]);
    expect(maxBusy).toBe(1);
  });

  it('an action that starts before the background has begun runs first', async () => {
    const gate = new ForegroundGate(0);
    const log: string[] = [];
    const background = gate.background(async () => {
      log.push('bg');
    });
    await gate.foreground(async () => {
      log.push('action');
    });
    await background;
    expect(log).toEqual(['action', 'bg']);
  });

  it('a failed background job does not block the next one or later actions', async () => {
    const gate = new ForegroundGate(0);
    await expect(gate.background(async () => {
      throw new Error('boom');
    })).rejects.toThrow('boom');
    await expect(gate.background(async () => 'next')).resolves.toBe('next');
    await expect(gate.foreground(async () => 'action')).resolves.toBe('action');
  });
});
