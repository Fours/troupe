import { describe, expect, it } from 'vitest';
import { actor } from '../../src/actor.js';
import type { History, HistoryEntry, NoteEntry } from '../../src/rehearsal/history.js';
import type { Invariant } from '../../src/rehearsal/invariants.js';
import { rehearse, replay } from '../../src/rehearsal/rehearse.js';
import { scenario, type ScenarioOptions, type SetupContext } from '../../src/rehearsal/scenario.js';

// Decision 0050: setup is given its incarnation's clock, and an invariant can say a violation is
// expected. Steadfast's agents read time and pace their models on the node they run on, and an
// agent run that gives up as its budget says is a stated limit, not a bug.

function solo(onSetup: (ctx: SetupContext) => void, rest: Partial<ScenarioOptions> = {}) {
  return scenario({
    nodes: ['solo'],
    durationMs: 20_000,
    quietMs: 5_000,
    setup: (ctx) => {
      onSetup(ctx);
      return undefined;
    },
    ...rest,
  });
}

const notes = (history: History, name: string): NoteEntry[] =>
  history.filter((e: HistoryEntry): e is NoteEntry => e.kind === 'note' && e.name === name);

describe("setup's scheduler", () => {
  it('reads the same clock as the incarnation’s actors, drift and all', async () => {
    const s = solo(({ system, scheduler, note }) => {
      system.spawn(
        actor<'tick', null>({
          initial: (ctx) => {
            ctx.timers.startSingle('t', 'tick', 3_000);
            return null;
          },
          receive: (state, _msg, ctx) => {
            note('read', { actor: ctx.now(), scheduler: scheduler.now() });
            return state;
          },
        }),
      );
    });
    const run = await s.run({ seed: 1, plan: [{ at: 0, drift: 'solo', ppm: 50_000, ms: 10_000 }] });
    const [read] = notes(run.history, 'read');
    const data = read?.data as { actor: number; scheduler: number };
    expect(data.scheduler).toBe(data.actor);
    // Five percent fast: the node's three seconds pass before the simulation's do.
    expect(read?.time).toBeLessThan(3_000);
  });

  it('runs a timer on the node’s clock, held while it’s paused', async () => {
    const s = solo(({ scheduler, note }) => {
      const set = scheduler.now();
      scheduler.setTimer(() => {
        note('fired', { waited: scheduler.now() - set });
      }, 2_000);
      scheduler.runSoon(() => {
        note('soon');
      });
    });
    const plain = await s.run({ seed: 1, plan: [] });
    expect(notes(plain.history, 'soon')).toHaveLength(1);
    const [fired] = notes(plain.history, 'fired');
    expect((fired?.data as { waited: number }).waited).toBeGreaterThanOrEqual(2_000);

    const paused = await s.run({ seed: 1, plan: [{ at: 1_000, pause: 'solo', ms: 4_000 }] });
    const [late] = notes(paused.history, 'fired');
    // It fell due at 2 s, while the node was paused, and ran once it woke at 5 s.
    expect(late?.time).toBeGreaterThanOrEqual(5_000);
  });

  it('never fires a killed incarnation’s timers', async () => {
    const fired: number[] = [];
    const s = solo(({ scheduler, inc }) => {
      scheduler.setTimer(() => {
        fired.push(inc);
      }, 3_000);
    });
    await s.run({ seed: 1, plan: [{ at: 1_000, kill: 'solo', restartAfterMs: 1_000 }] });
    // The first incarnation died at 1 s. The second started at 2 s, and fired at 5 s.
    expect(fired).toEqual([1]);
  });

  it('reads and sets timers, and nothing else', async () => {
    let keys: string[] = [];
    let frozen = false;
    const s = solo(({ scheduler }) => {
      keys = Object.keys(scheduler).sort();
      frozen = Object.isFrozen(scheduler);
    });
    await s.run({ seed: 1, plan: [] });
    expect(keys).toEqual(['now', 'runSoon', 'setTimer']);
    expect(frozen).toBe(true);
  });
});

describe('expected violations', () => {
  // Finds one violation the invariant calls expected, and with `real`, one it doesn't.
  const limit = (real: boolean): Invariant => ({
    name: 'givesUp',
    check: () => [
      { invariant: 'givesUp', message: 'it gave up', time: 10, expected: 'the budget says so' },
      ...(real ? [{ invariant: 'givesUp', message: 'it broke', time: 20 }] : []),
    ],
  });

  it('are kept apart from violations, and never fail a run or a seed', async () => {
    const s = solo(() => undefined, { invariants: [limit(false)] });
    const run = await s.run({ seed: 1, plan: [] });
    expect(run.violations).toEqual([]);
    expect(run.expected).toEqual([
      { invariant: 'givesUp', message: 'it gave up', time: 10, expected: 'the budget says so' },
    ]);
    // The line records no violation, so it replays as a pass.
    const replayed = await replay(s, run.replay);
    expect(replayed.reproduced).toBe(true);
    expect(replayed.recorded).toBeUndefined();

    const seen: number[] = [];
    const report = await rehearse(s, {
      seeds: { from: 1, count: 3 },
      onSeed: (r) => seen.push(r.expected),
    });
    expect(report.failures).toEqual([]);
    expect(report.failing).toEqual({});
    expect(report.expected).toBe(3);
    expect(seen).toEqual([1, 1, 1]);
  });

  it('leave the rest of the invariant’s violations to fail the run', async () => {
    const s = solo(() => undefined, { invariants: [limit(true)] });
    const run = await s.run({ seed: 1, plan: [] });
    expect(run.violations.map((v) => v.message)).toEqual(['it broke']);
    expect(run.expected.map((v) => v.message)).toEqual(['it gave up']);
    const report = await rehearse(s, { seeds: { from: 1, count: 1 }, maxShrinkRuns: 0 });
    expect(report.failures.map((f) => f.invariant)).toEqual(['givesUp']);
    expect(report.expected).toBe(1);
  });
});
