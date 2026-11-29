import { describe, expect, it } from 'vitest';
import { actor } from '../src/actor.js';
import { hooksOf } from '../src/internal.js';
import { createTestKit } from '../src/testkit/kit.js';
import type { ActorRef } from '../src/types.js';
import { deferred, type Deferred } from './helpers/deferred.js';

const recorder = (log: string[], name: string) =>
  actor<string, null>({
    initial: null,
    receive: (s, msg) => {
      log.push(`${name}:${msg}`);
      return s;
    },
  });

describe('mailbox order', () => {
  it('processes 1,000 tells from outside exactly once each, in order', async () => {
    const kit = createTestKit();
    const seen: number[] = [];
    const ref = kit.system.spawn(
      actor<number, null>({
        initial: null,
        receive: (s, n) => {
          seen.push(n);
          return s;
        },
      }),
    );
    for (let i = 0; i < 1000; i++) ref.tell(i);
    await kit.settle();
    expect(seen).toEqual(Array.from({ length: 1000 }, (_, i) => i));
  });

  it('keeps order for messages an actor sends itself while it runs', async () => {
    const kit = createTestKit();
    const seen: string[] = [];
    const ref = kit.system.spawn(
      actor<string, null>({
        initial: null,
        receive: (s, msg, ctx) => {
          seen.push(msg);
          if (msg === 'a') {
            ctx.self.tell('c');
            ctx.self.tell('d');
          }
          return s;
        },
      }),
    );
    ref.tell('a');
    ref.tell('b');
    await kit.settle();
    expect(seen).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('async receive', () => {
  it('holds the mailbox until the promise settles, while other actors run', async () => {
    const kit = createTestKit();
    const log: string[] = [];
    const gates = new Map<string, Deferred<void>>([
      ['slow-1', deferred()],
      ['slow-2', deferred()],
    ]);
    const slow = kit.system.spawn(
      actor<string, null>({
        initial: null,
        receive: async (s, msg) => {
          log.push(`slow:start ${msg}`);
          await gates.get(msg)?.promise;
          log.push(`slow:end ${msg}`);
          return s;
        },
      }),
    );
    const fast = kit.system.spawn(recorder(log, 'fast'));

    // settle() would wait for slow-1's promise, which the test holds open on purpose, so drive the
    // scheduler by hand, with a real tick between runs to let any promise callbacks through.
    const step = async () => {
      kit.scheduler.runReady();
      await new Promise((resolve) => setTimeout(resolve, 0));
      kit.scheduler.runReady();
    };

    slow.tell('slow-1');
    slow.tell('slow-2');
    fast.tell('x');
    await step();
    // slow-1 is pending, so slow-2 waits, and fast runs meanwhile.
    expect(log).toEqual(['slow:start slow-1', 'fast:x']);

    fast.tell('y');
    await step();
    expect(log).toEqual(['slow:start slow-1', 'fast:x', 'fast:y']);

    gates.get('slow-1')?.resolve();
    gates.get('slow-2')?.resolve();
    await kit.settle();
    expect(log).toEqual([
      'slow:start slow-1',
      'fast:x',
      'fast:y',
      'slow:end slow-1',
      'slow:start slow-2',
      'slow:end slow-2',
    ]);
  });

  it('carries the state an async receive resolves with', async () => {
    const kit = createTestKit();
    const probe = kit.probe<number>();
    const ref = kit.system.spawn(
      actor<number | 'get', number>({
        initial: 0,
        receive: async (sum, msg) => {
          if (msg === 'get') {
            probe.ref.tell(sum);
            return sum;
          }
          await Promise.resolve();
          return sum + msg;
        },
      }),
    );
    ref.tell(1);
    ref.tell(2);
    ref.tell('get');
    await kit.settle();
    expect(probe.expectMessage()).toBe(3);
  });
});

describe('fairness and yielding', () => {
  it('interleaves busy actors throughput messages at a time', async () => {
    const kit = createTestKit({ system: { throughput: 2 } });
    const log: string[] = [];
    const a = kit.system.spawn(recorder(log, 'A'));
    const b = kit.system.spawn(recorder(log, 'B'));
    await kit.settle(); // both started
    for (let i = 1; i <= 4; i++) {
      a.tell(String(i));
      b.tell(String(i));
    }
    await kit.settle();
    expect(log).toEqual(['A:1', 'A:2', 'B:1', 'B:2', 'A:3', 'A:4', 'B:3', 'B:4']);
  });

  it('takes one turn a round for an actor told by a spawned listener before it started', async () => {
    // Found by mutation testing (decision 0047). `spawned` is published before the cell starts,
    // so a listener's tell scheduled it, and start() scheduled it again: it sat in the ready
    // queue twice, and took two turns to everyone else's one.
    const kit = createTestKit({ system: { throughput: 1 } });
    const hooks = hooksOf(kit.system);
    const log: string[] = [];
    const y = kit.system.spawn(recorder(log, 'Y'), 'y');
    await kit.settle();
    kit.system.events.subscribe((e) => {
      if (e.type !== 'spawned' || e.path !== '/user/x') return;
      // lookup's refs take no message type; this one is the recorder spawned below.
      (hooks.lookup(e.path) as ActorRef<string> | undefined)?.tell('1');
    });
    const x = kit.system.spawn(recorder(log, 'X'), 'x');
    y.tell('1');
    for (const n of ['2', '3']) {
      x.tell(n);
      y.tell(n);
    }
    await kit.settle();
    // X's first turn starts it. Twice in the queue, it went X:1, Y:1, X:2, X:3, Y:2, Y:3.
    expect(log).toEqual(['Y:1', 'X:1', 'Y:2', 'X:2', 'Y:3', 'X:3']);
  });

  it('yields to timers after yieldAfter messages in a row', async () => {
    const kit = createTestKit({ system: { yieldAfter: 50 } });
    let rallies = 0;
    let timerFiredAt = -1;
    type Ball = { from: ActorRef<Ball> };
    const player = actor<Ball, null>({
      initial: null,
      receive: (s, ball, ctx) => {
        rallies++;
        if (rallies < 1000) ball.from.tell({ from: ctx.self });
        return s;
      },
    });
    const ping = kit.system.spawn(player);
    const pong = kit.system.spawn(player);
    // Queued before the rally starts, at the same instant as the dispatcher's yields, so it runs
    // at the first yield.
    kit.scheduler.setTimer(() => (timerFiredAt = rallies), 0);
    ping.tell({ from: pong });
    await kit.settle();
    expect(rallies).toBe(1000);
    // The first drain runs two initial steps and 48 rallies before its first yield.
    expect(timerFiredAt).toBe(48);
  });
});

// Found by mutation testing (decision 0047): the dispatcher's budget, its yield, and the steps a
// cell counts against them.
describe('the budget, at its edges', () => {
  it("cuts a runnable's turn short at what's left of yieldAfter", async () => {
    const kit = createTestKit({ system: { throughput: 10, yieldAfter: 15 } });
    const log: string[] = [];
    const a = kit.system.spawn(recorder(log, 'A'));
    const b = kit.system.spawn(recorder(log, 'B'));
    await kit.settle();
    let atYield = -1;
    kit.scheduler.setTimer(() => (atYield = log.length), 0);
    for (let i = 1; i <= 20; i++) {
      a.tell(String(i));
      b.tell(String(i));
    }
    await kit.settle();
    // A's ten, then the five steps left: B gets 5, not its throughput of 10.
    expect(atYield).toBe(15);
    expect(log.slice(10, 16)).toEqual(['B:1', 'B:2', 'B:3', 'B:4', 'B:5', 'A:11']);
  });

  it('keeps a tell that comes during a yield waiting for the yield, not draining at once', async () => {
    const kit = createTestKit({ system: { yieldAfter: 50 } });
    let rallies = 0;
    type Ball = { from: ActorRef<Ball> };
    const player = actor<Ball, null>({
      initial: null,
      receive: (s, ball, ctx) => {
        rallies++;
        if (rallies < 1000) ball.from.tell({ from: ctx.self });
        return s;
      },
    });
    const log: string[] = [];
    const ping = kit.system.spawn(player);
    const pong = kit.system.spawn(player);
    const other = kit.system.spawn(recorder(log, 'C'));
    await kit.settle();
    let first = -1;
    let second = -1;
    kit.scheduler.setTimer(() => {
      first = rallies;
      other.tell('x');
      kit.scheduler.setTimer(() => (second = rallies), 0);
    }, 0);
    ping.tell({ from: pong });
    await kit.settle();
    expect(first).toBe(50);
    // One drain of 50 steps between them, one of them C's.
    expect(second - first).toBe(49);
    expect(log).toEqual(['C:x']);
  });

  it('names the sender only while someone wants message events', async () => {
    const kit = createTestKit();
    const hooks = hooksOf(kit.system);
    const senders: (string | undefined)[] = [];
    const ref = kit.system.spawn(
      actor<string, null>({
        initial: null,
        receive: (s) => {
          senders.push(hooks.sender());
          return s;
        },
      }),
      'a',
    );
    ref.tell('unwatched');
    await kit.settle();
    const stop = kit.system.events.subscribe(() => {}, { messages: true });
    ref.tell('watched');
    await kit.settle();
    stop();
    ref.tell('unwatched again');
    await kit.settle();
    expect(senders).toEqual([undefined, '/user/a', undefined]);
  });

  it('takes a state that is an object at once, with no promise hop', () => {
    const kit = createTestKit();
    const seen: number[] = [];
    const ref = kit.system.spawn(
      actor<string, { n: number }>({
        initial: { n: 0 },
        receive: (s) => {
          seen.push(s.n);
          return { n: s.n + 1 };
        },
      }),
    );
    ref.tell('a');
    ref.tell('b');
    ref.tell('c');
    kit.scheduler.runReady();
    expect(seen).toEqual([0, 1, 2]);
  });

  it('counts a system message as a step of the turn', async () => {
    const kit = createTestKit({ system: { throughput: 2 } });
    const log: string[] = [];
    const target = kit.system.spawn(idle(), 't');
    const a = kit.system.spawn(
      actor<string, null>({
        initial: (ctx) => {
          ctx.watch(target);
          return null;
        },
        receive: (s, msg) => {
          log.push(`A:${msg}`);
          return s;
        },
        onSignal: (s, signal) => {
          if (signal.type === 'terminated') log.push('A:terminated');
          return s;
        },
      }),
    );
    const b = kit.system.spawn(recorder(log, 'B'));
    await kit.settle();
    kit.system.stop(target);
    for (const n of ['1', '2', '3', '4']) {
      a.tell(n);
      b.tell(n);
    }
    await kit.settle();
    expect(log).toEqual(['A:terminated', 'A:1', 'B:1', 'B:2', 'A:2', 'A:3', 'B:3', 'B:4', 'A:4']);
  });

  it('takes no step once its actor has terminated', async () => {
    const kit = createTestKit({ system: { yieldAfter: 3 } });
    const log: string[] = [];
    const target = kit.system.spawn(idle(), 't');
    const w = kit.system.spawn(
      actor<never, null>({
        initial: (ctx) => {
          ctx.watch(target);
          return null;
        },
        receive: (s) => s,
      }),
      'w',
    );
    const x = kit.system.spawn(recorder(log, 'X'));
    await kit.settle();
    let atYield = -1;
    kit.scheduler.setTimer(() => (atYield = log.length), 0);
    // t's stop queues a terminated for w behind w's own stop, which w never takes.
    kit.system.stop(target);
    kit.system.stop(w);
    for (let i = 1; i <= 5; i++) x.tell(String(i));
    await kit.settle();
    // t's stop, w's stop, then one step of X's before the yield.
    expect(atYield).toBe(1);
    expect(log).toHaveLength(5);
  });
});

/** An actor that does nothing, fresh for each test. */
function idle() {
  return actor<never, null>({ initial: null, receive: (s) => s });
}

describe('scheduling, at its edges', () => {
  /** Lets every queued promise callback run, with no timer. */
  async function microtasks(): Promise<void> {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  }

  it("puts an actor that tells itself behind what it told others, at a turn's end", async () => {
    const kit = createTestKit({ system: { throughput: 1 } });
    const log: string[] = [];
    const b = kit.system.spawn(recorder(log, 'B'));
    const a = kit.system.spawn(
      actor<string, null>({
        initial: null,
        receive: (s, msg, ctx) => {
          log.push(`A:${msg}`);
          if (msg === 'go') {
            ctx.self.tell('again');
            b.tell('hi');
          }
          return s;
        },
      }),
    );
    await kit.settle();
    a.tell('go');
    await kit.settle();
    expect(log).toEqual(['A:go', 'B:hi', 'A:again']);
  });

  it('gives a stopping watcher no turn for a terminated it would drop', async () => {
    // yieldAfter 1 makes every step a drain of its own, so runReady counts the steps.
    const kit = createTestKit({ system: { yieldAfter: 1 } });
    const gate = deferred();
    const target = kit.system.spawn(idle(), 't');
    const child = actor<never, null>({
      initial: null,
      receive: (s) => s,
      onSignal: async (s, signal) => {
        if (signal.type === 'postStop') await gate.promise;
        return s;
      },
    });
    const w = kit.system.spawn(
      actor<never, null>({
        initial: (ctx) => {
          ctx.watch(target);
          ctx.spawn(child, 'child');
          return null;
        },
        receive: (s) => s,
      }),
      'w',
    );
    await kit.settle();
    kit.system.stop(w);
    kit.scheduler.runReady();
    // w waits for its child. The target's stop is one step, and w gets none.
    kit.system.stop(target);
    expect(kit.scheduler.runReady()).toBe(1);
    gate.resolve();
    await kit.settle();
  });

  it('queues nothing more when it watches a target again that has terminated', async () => {
    const kit = createTestKit({ system: { yieldAfter: 1 } });
    const gate = deferred();
    const log: string[] = [];
    const target = kit.system.spawn(idle(), 't');
    const w = kit.system.spawn(
      actor<'hold', null>({
        initial: (ctx) => {
          ctx.watch(target);
          return null;
        },
        receive: async (s, _msg, ctx) => {
          await gate.promise;
          ctx.watch(target);
          return s;
        },
        onSignal: (s, signal) => {
          if (signal.type === 'terminated') log.push('terminated');
          return s;
        },
      }),
      'w',
    );
    await kit.settle();
    w.tell('hold');
    kit.scheduler.runReady();
    // The target terminates while w awaits, so its terminated waits in w's queue.
    kit.system.stop(target);
    kit.scheduler.runReady();
    gate.resolve();
    await microtasks();
    // One step: the terminated. The second watch found it watched already.
    expect(kit.scheduler.runReady()).toBe(1);
    expect(log).toEqual(['terminated']);
  });
});
