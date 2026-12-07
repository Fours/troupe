import { checkInt } from '../checks.js';
import { ActorNameError } from '../errors.js';
import type { Logger, LogLevel } from '../logger.js';
import { createSystem } from '../system.js';
import type { ActorSystem, ActorSystemOptions, SystemEvent } from '../types.js';
import { ManualScheduler } from './manual-scheduler.js';
import { TestProbe } from './probe.js';
import { seededRandom } from './random.js';

/** One entry the kit's logger recorded. */
export interface LogEntry {
  /** The level it was logged at. */
  readonly level: LogLevel;
  /** The message. */
  readonly msg: string;
  /** The structured fields, when any were given. An actor's entries include its `path`. */
  readonly fields?: Record<string, unknown>;
}

/** Options for {@link createTestKit}. */
export interface TestKitOptions {
  /** The seed for the system's `random`, through {@link seededRandom}. Default 1. */
  seed?: number;
  /** The virtual time to start at, in ms. Default 0. */
  startTime?: number;
  /** Options for the system under test. The kit supplies the scheduler, random and logger. */
  system?: Omit<ActorSystemOptions, 'scheduler' | 'random' | 'logger'>;
  /**
   * How many real event-loop ticks one `settle` runs before it throws {@link SettleTimeoutError}.
   * Default 1,000. Each async hop, such as an async `receive` or a piped promise arriving, takes
   * a tick, so work of many hundreds of async steps outlasts one settle though nothing is stuck.
   * Raise it for such a test, or call `settle` again until it returns. A stuck actor throws
   * after this many ticks either way, so a higher cap only makes a hang take longer to report.
   */
  settleTicks?: number;
}

/** An actor system on virtual time, with probes and a record of everything it did. */
export interface TestKit {
  /** The system under test. */
  readonly system: ActorSystem;
  /** Its scheduler. Prefer `settle` and `advance` to driving it directly. */
  readonly scheduler: ManualScheduler;
  /**
   * Every event the system published, in order. `SystemEvent` narrows by `type`, so a filter with
   * a type guard needs no casts.
   *
   * @example
   * ```ts
   * import type { SystemEvent } from '@kylewillett/troupe';
   * import { createTestKit } from '@kylewillett/troupe/testkit';
   *
   * const kit = createTestKit();
   * type Restarted = Extract<SystemEvent, { type: 'restarted' }>;
   * const restarts = kit.events.filter((e): e is Restarted => e.type === 'restarted');
   * const delays = restarts.map((e) => [e.at, e.delayMs]); // e.at is virtual time
   * ```
   */
  readonly events: readonly SystemEvent[];
  /** Everything the system and its actors logged, at every level. */
  readonly logs: readonly LogEntry[];
  /**
   * Creates a probe at `/temp/probe-<name>`. A name can be used once per kit, so a kit per test
   * keeps names from clashing. Names are generated when omitted.
   */
  probe<M>(name?: string): TestProbe<M>;
  /**
   * Runs everything that can happen without time passing: queued work, due timers and actors'
   * messages, until nothing is left. It waits for async handlers and piped promises, but not for
   * a pipe with a signal, which only gets one event-loop turn to arrive (`PipeOptions`).
   *
   * It watches only `kit.system`. It runs whatever is queued on `kit.scheduler`, but returns once
   * `kit.system` is idle, whatever other systems on that scheduler, such as a cluster's other
   * nodes, are still doing. Drive several systems with a loop of your own, as
   * `ManualScheduler`'s example does. An `ask` from a test resolves only
   * once settled: `const reply = ref.ask(...)`, then `await kit.settle()`, then `await reply`.
   *
   * It doesn't wait for a promise your test holds. A promise from outside the kit's actors, such
   * as a library's handle, a read of a journal or a call that never answers, neither keeps
   * `settle` busy nor is settled by it: `settle` returns once the actors are idle, and the
   * promise may still be waiting on a timer that only `advance` fires. To wait for one, advance
   * in steps until it has settled, rather than awaiting it straight after `settle`.
   * @example Waiting for a promise from outside the kit's actors
   * ```ts
   * import { createTestKit } from '@kylewillett/troupe/testkit';
   * declare function startSomething(): Promise<string>;
   *
   * const kit = createTestKit();
   * let done = false;
   * const result = startSomething().finally(() => (done = true));
   * for (let i = 0; !done && i < 100; i++) await kit.advance(1_000);
   * await result;
   * ```
   * @throws SettleTimeoutError if actors are still busy, or pipes with a signal are still
   * bringing work, after `settleTicks` real event-loop ticks (default 1,000). The message says
   * whether work was still running when it gave up: a long run, which settling again finishes,
   * or a stuck actor, which it doesn't.
   */
  settle(): Promise<void>;
  /**
   * Moves virtual time forward by `ms`. Timers fire in order of due time, then of creation, with
   * the clock set to each one's due time, and the kit settles after each due time. Timers that
   * are set along the way fire too, if they fall due within `ms`. Ends settled, with the clock
   * `ms` later than it started. Like `settle`, it watches only `kit.system`.
   *
   * Time never moves on its own under the kit: a timer, a backoff, an ask's timeout or a
   * projection's poll happens only inside `advance`. So a test that needs time to pass advances
   * it, and never sleeps or lowers a production setting such as `pollMs`.
   * @throws TypeError if `ms` isn't a non-negative integer.
   * @throws SettleTimeoutError as `settle` does.
   */
  advance(ms: number): Promise<void>;
  /** Terminates the system, then settles until every actor has stopped. */
  shutdown(): Promise<void>;
}

/**
 * Thrown by `settle` when actors stay busy for `settleTicks` event-loop ticks: stuck, for example
 * awaiting a promise that never settles, or still making progress on a long run of async steps,
 * which the message tells apart. Only the kit's actors count: a promise a test awaits outside
 * them never causes it, and never settles through `settle` alone (see `TestKit.settle`).
 */
export class SettleTimeoutError extends Error {
  /** Always `"SettleTimeoutError"`, so the error can be recognized without `instanceof`. */
  override readonly name = 'SettleTimeoutError';
}

const SETTLE_TICKS = 1000;
// Work that ran after the first tick and this recently means the kit is still making progress
// when it gives up. A stuck actor runs nothing after the tick that started it; a long run of async
// steps runs on nearly every tick, since each hop arrives within one event-loop turn.
const RECENT_TICKS = 10;
const PROBE_NAME = /^[A-Za-z0-9][A-Za-z0-9._~-]{0,63}$/;

/**
 * Creates an actor system on a {@link ManualScheduler} and a {@link seededRandom}, with a logger
 * that records into `kit.logs`. Nothing runs until you call `settle`.
 *
 * Make a kit per test, and shut it down after: a kit's probe names are its own, and a kit can't be
 * used once it's shut down. The same seed gives the same run.
 *
 * @example
 * ```ts
 * import { actor, type ActorRef } from '@kylewillett/troupe';
 * import { createTestKit, type TestKit } from '@kylewillett/troupe/testkit';
 * import { afterEach, beforeEach, expect, it } from 'vitest';
 *
 * type Msg = { type: 'inc' } | { type: 'get'; replyTo: ActorRef<number> };
 * const counter = actor<Msg, number>({
 *   initial: 0,
 *   receive(n, msg) {
 *     if (msg.type === 'inc') return n + 1;
 *     msg.replyTo.tell(n);
 *     return n;
 *   },
 * });
 *
 * let kit: TestKit;
 * beforeEach(() => {
 *   kit = createTestKit({ seed: 1 });
 * });
 * afterEach(() => kit.shutdown());
 *
 * it('counts', async () => {
 *   const ref = kit.system.spawn(counter, 'counter');
 *   const probe = kit.probe<number>('count');
 *   ref.tell({ type: 'inc' });
 *   ref.tell({ type: 'get', replyTo: probe.ref });
 *   await kit.settle(); // runs it all, with no time passing
 *   probe.expectMessage(1);
 *
 *   const asked = ref.ask<number>((replyTo) => ({ type: 'get', replyTo }));
 *   await kit.settle(); // before awaiting an ask, or it never arrives
 *   expect(await asked).toBe(1);
 * });
 * ```
 * @throws TypeError if `seed` isn't a safe integer, or `settleTicks` isn't a positive integer.
 */
export function createTestKit(opts: TestKitOptions = {}): TestKit {
  const settleTicks = opts.settleTicks ?? SETTLE_TICKS;
  checkInt(settleTicks, 'createTestKit: settleTicks');
  const random = seededRandom(opts.seed ?? 1);
  const scheduler = new ManualScheduler(
    opts.startTime === undefined ? {} : { startTime: opts.startTime },
  );
  const logs: LogEntry[] = [];
  const record =
    (level: LogLevel) =>
    (msg: string, fields?: Record<string, unknown>): void => {
      logs.push(fields === undefined ? { level, msg } : { level, msg, fields });
    };
  const logger: Logger = {
    debug: record('debug'),
    info: record('info'),
    warn: record('warn'),
    error: record('error'),
  };
  const handle = createSystem({ ...opts.system, scheduler, random, logger });
  const events: SystemEvent[] = [];
  handle.system.events.subscribe((event) => events.push(event));

  const probeNames = new Set<string>();
  let generated = 0;

  const settle = async (): Promise<void> => {
    let yielded = false;
    let lastRan = -1;
    for (let ticks = 0; ; ticks++) {
      const ran = scheduler.runReady();
      if (ran > 0) lastRan = ticks;
      // A pipe with a signal ends when its signal aborts, so settle doesn't wait for it. It gets
      // one event-loop turn, so a promise that has already settled still arrives (decision 0038).
      if (handle.busy() === 0 && (handle.boundedPipes() === 0 || (yielded && ran === 0))) return;
      if (ticks >= settleTicks) throw timedOut(lastRan > 0 && ticks - lastRan < RECENT_TICKS);
      // Async receive runs on real promises, so let one real event-loop turn pass. This is the
      // one place the testkit uses real time (decision 0003).
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      yielded = true;
    }
  };

  // Says what was still running, and whether it was making progress, since a long run and a hang
  // both reach the cap and need different fixes (decision 0056).
  const timedOut = (progressing: boolean): SettleTimeoutError => {
    const pipes = handle.boundedPipes();
    const running =
      `${String(handle.busy())} actor(s) busy` +
      (pipes > 0 ? ` and ${String(pipes)} pipe(s) with a signal pending` : '');
    if (progressing) {
      return new SettleTimeoutError(
        `settle: still running after ${String(settleTicks)} ticks (${running}), and work ran ` +
          `in the last ${String(RECENT_TICKS)}, so nothing looks stuck: a long run of async ` +
          `steps outlasts one settle. Call settle again until it returns, or raise ` +
          `createTestKit's settleTicks`,
      );
    }
    // An ask only time can complete is the likeliest culprit when one is pending.
    const hint =
      handle.pendingAsks() > 0
        ? 'is one awaiting an ask that only times out as time passes? Pipe it with pipeToSelf'
        : 'is one awaiting a promise that never settles?';
    return new SettleTimeoutError(
      `settle: ${running} after ${String(settleTicks)} ticks, and nothing ran in the last ` +
        `${String(RECENT_TICKS)}; ${hint}`,
    );
  };

  return {
    system: handle.system,
    scheduler,
    events,
    logs,
    probe<M>(name?: string): TestProbe<M> {
      const chosen = name ?? String(++generated);
      if (!PROBE_NAME.test(chosen)) throw new ActorNameError(`probe name "${chosen}" is invalid`);
      const full = `probe-${chosen}`;
      if (probeNames.has(full)) throw new ActorNameError(`probe name "${chosen}" is already taken`);
      probeNames.add(full);
      return new TestProbe<M>(`/temp/${full}`, full, handle);
    },
    settle,
    async advance(ms: number): Promise<void> {
      checkInt(ms, 'advance: ms', { min: 0 });
      const target = scheduler.now() + ms;
      await settle();
      for (;;) {
        const next = scheduler.nextTimerAt();
        if (next === undefined || next > target) break;
        // Settling ran everything already due, so `next` is in the future. This runs every timer
        // due then, and what they queue, with the clock at `next`. The settle after it lets async
        // work they started finish before time moves on.
        scheduler.advanceTo(next);
        await settle();
      }
      scheduler.advanceTo(target);
    },
    async shutdown(): Promise<void> {
      const terminated = handle.system.terminate();
      await settle();
      await terminated;
    },
  };
}
