import { describe, expect, it } from 'vitest';
import { fnv1a } from '../../src/hash.js';
import type { JsonValue } from '../../src/json.js';
import type { Logger } from '../../src/logger.js';
import { persistentActor } from '../../src/persistence/actor.js';
import type { Persistence } from '../../src/persistence/types.js';
import type { History, HistoryEntry, NoteEntry } from '../../src/rehearsal/history.js';
import type { Invariant } from '../../src/rehearsal/invariants.js';
import type { FaultPlan, OwnFault } from '../../src/rehearsal/plan.js';
import { rehearse, replay } from '../../src/rehearsal/rehearse.js';
import {
  scenario,
  scenarioWith,
  type ScenarioOptions,
  type SetupContext,
} from '../../src/rehearsal/scenario.js';
import type { ActorRef } from '../../src/types.js';

// Decision 0049: faults and history entries of a scenario's own. A scenario declares kinds of
// fault, which seeds draw into the plan beside Rehearsal's own, shrinking edits, and replay lines
// carry. Code on a node hears them begin and end on its own clock, and adds notes to the history
// that invariants read. And a node fault can land on a scenario's only host.

type Cmd = { type: 'add'; n: number; replyTo: ActorRef<number> };

function counter(persistence: Persistence, id: string) {
  return persistentActor<Cmd, { n: number }, { total: number }>({
    id,
    persistence,
    initial: { total: 0 },
    onCommand: (_s, cmd, { persist }) =>
      persist({ n: cmd.n }).thenReply(cmd.replyTo, (s) => s.total),
    onEvent: (s, e) => ({ total: s.total + e.n }),
  });
}

// The cluster of plan.test.ts, which a scenario with no kinds of its own must draw the same
// plans for as 1.0.0 did.
const CLUSTER: ScenarioOptions = {
  nodes: ['node-1', 'node-2', 'node-3'],
  spares: ['node-4'],
  clients: ['crowd'],
  durationMs: 30_000,
  cluster: {
    heartbeatMs: 200,
    unreachableAfterMs: 1_000,
    downAfterMs: 1_000,
    seedTimeoutMs: 500,
    leases: { ttlMs: 2_000, renewMs: 500, marginMs: 500 },
  },
  setup: ({ cluster, db, client }) =>
    cluster.sharding.init<Cmd, unknown>({
      type: 'counter',
      shardCount: 8,
      host: !client,
      entity: (id) => counter(db.persistence(), id),
    }),
};

const ALL_FAULTS = { nodes: true, clocks: true, network: true, disks: true } as const;

// A scenario of one node with no shards: every incarnation's setup notes what it hears.
function solo(
  opts: Partial<ScenarioOptions> & { onSetup?: (ctx: SetupContext) => void } = {},
): ScenarioOptions {
  const { onSetup, ...rest } = opts;
  return {
    nodes: ['solo'],
    durationMs: 20_000,
    quietMs: 5_000,
    setup: (ctx) => {
      ctx.note('started', { active: ctx.faults.active().map((f) => f.own) });
      ctx.faults.on((fault, phase) => {
        ctx.note('heard', { own: fault.own, phase, active: ctx.faults.active().map((f) => f.own) });
      });
      onSetup?.(ctx);
      return undefined;
    },
    ...rest,
  };
}

const notes = (history: History, name?: string): NoteEntry[] =>
  history.filter(
    (e: HistoryEntry): e is NoteEntry =>
      e.kind === 'note' && (name === undefined || e.name === name),
  );

const ownFaults = (plan: FaultPlan): OwnFault[] => plan.filter((f): f is OwnFault => 'own' in f);

describe('drawing faults of a scenario’s own', () => {
  it('draws the same plans as 1.0.0 for a scenario with no kinds of its own', () => {
    // fnv1a of seeds 1 to 200's plans, as 1.0.0's drawPlan drew them for this scenario.
    const s = scenario({ ...CLUSTER, faults: ALL_FAULTS });
    const plans = Array.from({ length: 200 }, (_, i) => s.plan(i + 1));
    expect(fnv1a(JSON.stringify(plans))).toBe(PLANS_1_0_0);
    const empty = scenario({ ...CLUSTER, faults: { ...ALL_FAULTS, own: {} } });
    expect(Array.from({ length: 200 }, (_, i) => empty.plan(i + 1))).toEqual(plans);
  });

  it('draws own faults beside the built-in ones, the same from a seed every time', () => {
    const s = scenario({
      ...CLUSTER,
      faults: {
        nodes: true,
        own: {
          rateLimited: {
            nodes: ['node-1', 'crowd'],
            lastingMs: [100, 400],
            draw: (chance) => ({ retryAfterMs: chance.int(100, 2_000) }),
          },
          outage: {},
        },
      },
    });
    const seen = new Set<string>();
    for (let seed = 1; seed <= 100; seed++) {
      const plan = s.plan(seed);
      expect(s.plan(seed)).toEqual(plan);
      for (const f of ownFaults(plan)) {
        seen.add(f.own);
        if (f.own === 'rateLimited') {
          expect(['node-1', 'crowd']).toContain(f.node);
          // From its own range, unless cut short to end at the quiet tail, as every fault is.
          if (f.at + f.ms < 20_000) expect(f.ms).toBeGreaterThanOrEqual(100);
          expect(f.ms).toBeLessThanOrEqual(400);
          const retry = (f.data as { retryAfterMs: number }).retryAfterMs;
          expect(retry).toBeGreaterThanOrEqual(100);
          expect(retry).toBeLessThanOrEqual(2_000);
        } else {
          // By default an own kind lands on the hosts that have joined, with no payload.
          expect(['node-1', 'node-2', 'node-3']).toContain(f.node);
          expect(f).not.toHaveProperty('data');
        }
      }
    }
    expect(seen).toEqual(new Set(['rateLimited', 'outage']));
  });

  it('draws a kind with a higher weight more often', () => {
    const count = (weight: number): number => {
      const s = scenario({ ...CLUSTER, faults: { nodes: true, own: { x: { weight } } } });
      let n = 0;
      for (let seed = 1; seed <= 50; seed++) n += ownFaults(s.plan(seed)).length;
      return n;
    };
    expect(count(10)).toBeGreaterThan(2 * count(1));
  });

  it('draws only its own faults when no group is on, and on a spare only once it has joined', () => {
    const s = scenario({
      ...CLUSTER,
      faults: { only: ['join'], own: { x: { nodes: ['node-4'] } } },
    });
    let drawn = 0;
    for (let seed = 1; seed <= 50; seed++) {
      const plan = s.plan(seed);
      const join = plan.find((f) => 'join' in f);
      for (const f of ownFaults(plan)) {
        drawn++;
        expect(join).toBeDefined();
        expect(f.at).toBeGreaterThanOrEqual(join?.at ?? Infinity);
      }
    }
    expect(drawn).toBeGreaterThan(0);
    const only = scenario({ ...CLUSTER, faults: { own: { x: {} } } });
    for (let seed = 1; seed <= 20; seed++) {
      for (const f of only.plan(seed)) expect(f).toHaveProperty('own', 'x');
    }
  });

  it('throws when a draw gives something that isn’t JSON', () => {
    const s = scenario({
      ...solo(),
      faults: {
        perMinute: 60,
        own: { x: { draw: () => ({ when: new Date(0) }) as unknown as JsonValue } },
      },
    });
    expect(() => s.plan(1)).toThrow(/faults\.own\.x\.draw's result must be a JSON value/);
  });

  it.each([
    ['a list', [], /faults\.own must be an object/],
    ['a built-in kind’s name', { kill: {} }, /kill is a built-in kind/],
    ['the disk key’s name', { disk: {} }, /disk is a built-in kind/],
    ['an empty name', { '': {} }, /a kind's name must be a non-empty string/],
    ['a kind that isn’t an object', { x: 3 }, /faults\.own\.x must be an object/],
    ['an unknown option', { x: { often: 2 } }, /often/],
    ['a node of no scenario', { x: { nodes: ['nowhere'] } }, /nodes\[0\] must be a node/],
    ['no nodes', { x: { nodes: [] } }, /nodes must be a non-empty list/],
    ['a node twice', { x: { nodes: ['solo', 'solo'] } }, /names solo more than once/],
    ['a weight of 0', { x: { weight: 0 } }, /weight must be a positive integer/],
    ['a weight over 100', { x: { weight: 101 } }, /weight must be at most 100/],
    ['a range backwards', { x: { lastingMs: [5, 1] } }, /lastingMs must have min at most max/],
    ['a range from 0', { x: { lastingMs: [0, 5] } }, /lastingMs must start at 1 ms/],
    ['a draw that isn’t a function', { x: { draw: 1 } }, /draw must be a function/],
  ])('throws when the scenario is made, for %s', (_what, own, error) => {
    expect(() =>
      scenario({ ...solo(), faults: { own: own as unknown as Record<string, never> } }),
    ).toThrow(error);
  });
});

describe('a plan with own faults', () => {
  const s = scenario({ ...solo(), faults: { own: { x: {}, y: { nodes: ['solo'] } } } });

  it('runs one given to it, with its keys in one order', async () => {
    const run = await s.run({
      seed: 1,
      plan: [{ ms: 500, data: { b: 1, a: [true] }, node: 'solo', own: 'x', at: 1_000 }],
    });
    expect(JSON.stringify(run.plan)).toBe(
      '[{"at":1000,"own":"x","node":"solo","ms":500,"data":{"b":1,"a":[true]}}]',
    );
  });

  it.each([
    [
      'an undeclared kind',
      { at: 1, own: 'z', node: 'solo', ms: 5 },
      /own must be one of the scenario's own kinds of fault, one of x, y/,
    ],
    ['a kind that isn’t a string', { at: 1, own: 3, node: 'solo', ms: 5 }, /got 3/],
    [
      'a node of no scenario',
      { at: 1, own: 'x', node: 'elsewhere', ms: 5 },
      /node must be a node x can land on, one of solo/,
    ],
    ['no length', { at: 1, own: 'x', node: 'solo' }, /ms must be a positive integer/],
    [
      'data that isn’t JSON',
      { at: 1, own: 'x', node: 'solo', ms: 5, data: { n: Number.NaN } },
      /data must be a JSON value/,
    ],
    ['an unknown key', { at: 1, own: 'x', node: 'solo', ms: 5, peer: 'solo' }, /peer/],
    [
      'a fault into the quiet tail',
      { at: 14_000, own: 'x', node: 'solo', ms: 2_000 },
      /must end by 15000/,
    ],
  ])('refuses %s', async (_what, fault, error) => {
    await expect(s.run({ seed: 1, plan: [fault as unknown as OwnFault] })).rejects.toThrow(error);
  });

  it('refuses one in a scenario with no kinds of its own', async () => {
    const plain = scenario(solo());
    await expect(
      plain.run({ seed: 1, plan: [{ at: 1, own: 'x', node: 'solo', ms: 5 }] }),
    ).rejects.toThrow(/which it has none of/);
  });

  it('keeps a node an own kind can’t land on out of a given plan', async () => {
    const two = scenario({
      ...solo(),
      nodes: ['solo', 'other'],
      faults: { own: { x: { nodes: ['other'] } } },
    });
    await expect(
      two.run({ seed: 1, plan: [{ at: 1, own: 'x', node: 'solo', ms: 5 }] }),
    ).rejects.toThrow(/node must be a node x can land on, one of other; got "solo"/);
  });
});

describe('hearing own faults on a node', () => {
  const kinds = { faults: { own: { x: {}, y: {} } } };

  it('hears each begin and end on its own clock, with what’s active at the time', async () => {
    const s = scenario({ ...solo(), ...kinds });
    const run = await s.run({
      seed: 1,
      plan: [
        { at: 1_000, own: 'x', node: 'solo', ms: 2_000 },
        { at: 1_500, own: 'y', node: 'solo', ms: 500 },
      ],
    });
    expect(notes(run.history, 'heard').map((n) => [n.time, n.data])).toEqual([
      [1_000, { own: 'x', phase: 'begin', active: ['x'] }],
      [1_500, { own: 'y', phase: 'begin', active: ['x', 'y'] }],
      [2_000, { own: 'y', phase: 'end', active: ['x'] }],
      [3_000, { own: 'x', phase: 'end', active: [] }],
    ]);
  });

  it('hears a fault that began during a pause once the node wakes', async () => {
    const s = scenario({ ...solo(), ...kinds });
    const run = await s.run({
      seed: 1,
      plan: [
        { at: 1_000, pause: 'solo', ms: 1_000 },
        { at: 1_200, own: 'x', node: 'solo', ms: 3_000 },
      ],
    });
    const heard = notes(run.history, 'heard');
    expect(heard[0]?.data).toMatchObject({ own: 'x', phase: 'begin' });
    expect(heard[0]?.time).toBe(2_000);
  });

  it('keeps a fault under way across a kill, and tells only the incarnation running', async () => {
    let first: SetupContext | undefined;
    const s = scenario({
      ...solo({
        onSetup: (ctx) => {
          if (ctx.inc === 0) first = ctx;
          // The first incarnation's note is dropped once it has ended.
          else first?.note('fromTheDead');
        },
      }),
      ...kinds,
    });
    const run = await s.run({
      seed: 1,
      plan: [
        { at: 1_000, own: 'x', node: 'solo', ms: 5_000 },
        { at: 2_000, kill: 'solo', restartAfterMs: 1_000 },
      ],
    });
    expect(notes(run.history, 'started').map((n) => [n.inc, n.time, n.data])).toEqual([
      [0, 0, { active: [] }],
      [1, 3_000, { active: ['x'] }],
    ]);
    expect(notes(run.history, 'heard').map((n) => [n.inc, n.time, n.data])).toEqual([
      [0, 1_000, { own: 'x', phase: 'begin', active: ['x'] }],
      [1, 6_000, { own: 'x', phase: 'end', active: [] }],
    ]);
    expect(notes(run.history, 'fromTheDead')).toEqual([]);
  });

  it('stops calling a listener once it’s told to, and logs one that throws', async () => {
    const errors: string[] = [];
    const logger: Logger = {
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: (msg, fields) => {
        errors.push(`${msg} ${JSON.stringify(fields)}`);
      },
    };
    const s = scenarioWith(
      {
        ...solo({
          onSetup: (ctx) => {
            ctx.faults.on(() => {
              throw new Error('boom');
            });
            const stop = ctx.faults.on((fault, phase) => {
              ctx.note('once', { own: fault.own, phase });
              stop();
            });
          },
        }),
        ...kinds,
      },
      { logger: () => logger },
    );
    const run = await s.run({ seed: 1, plan: [{ at: 1_000, own: 'x', node: 'solo', ms: 500 }] });
    expect(notes(run.history, 'once').map((n) => n.data)).toEqual([{ own: 'x', phase: 'begin' }]);
    // The listener after the one that threw still heard both.
    expect(notes(run.history, 'heard')).toHaveLength(2);
    expect(errors).toHaveLength(2);
    expect(errors[0]).toMatch(/threw .*"own":"x".*"phase":"begin".*Error: boom/);
  });

  it('throws for a listener that isn’t a function', async () => {
    const s = scenario({
      ...solo({
        onSetup: (ctx) => {
          ctx.faults.on(3 as unknown as () => void);
        },
      }),
    });
    await expect(s.run({ seed: 1 })).rejects.toThrow(/faults\.on: listener must be a function/);
  });
});

describe('notes', () => {
  it('are history entries at simulation time, copied as they’re passed in', async () => {
    const data = { calls: [1] };
    const s = scenario({
      ...solo({
        onSetup: (ctx) => {
          ctx.note('copied', data);
          data.calls.push(2);
          ctx.note('bare');
        },
      }),
    });
    const run = await s.run({ seed: 1 });
    expect(notes(run.history, 'copied')).toEqual([
      { kind: 'note', time: 0, node: 'solo', inc: 0, name: 'copied', data: { calls: [1] } },
    ]);
    expect(notes(run.history, 'bare')[0]).not.toHaveProperty('data');
  });

  it.each([
    ['an empty name', '', undefined, /note: name must be a non-empty string/],
    ['data that isn’t JSON', 'x', { at: new Date(0) }, /note: data must be a JSON value/],
  ])('throw for %s', async (_what, name, data, error) => {
    const s = scenario({
      ...solo({
        onSetup: (ctx) => {
          ctx.note(name, data as unknown as JsonValue);
        },
      }),
    });
    await expect(s.run({ seed: 1 })).rejects.toThrow(error);
  });
});

// Fails whenever the node heard a `bad` fault begin, which only a note says.
const noBadFaults: Invariant = {
  name: 'noBadFaults',
  check: (history) =>
    notes(history, 'heard')
      .filter((n) => {
        const d = n.data as { own: string; phase: string };
        return d.own === 'bad' && d.phase === 'begin';
      })
      .map((n) => ({ invariant: 'noBadFaults', message: 'a bad fault began', time: n.time })),
};

describe('shrinking and replaying own faults', () => {
  const s = scenario({
    ...solo(),
    durationMs: 60_000,
    quietMs: 10_000,
    faults: {
      nodes: true,
      disks: true,
      perMinute: 30,
      own: { bad: {}, harmless: { weight: 3 } },
    },
    invariants: [noBadFaults],
  });

  it('shrinks a failure to the one own fault that caused it, and replays it from its line', async () => {
    const report = await rehearse(s, { seeds: { from: 1, count: 10 }, maxFailures: 1 });
    const failure = report.failures[0];
    expect(failure?.invariant).toBe('noBadFaults');
    // The seed's plan had more than the one fault that matters.
    expect(failure?.plan.length).toBeGreaterThan(1);
    expect(failure?.shrunk.plan).toHaveLength(1);
    const [fault] = failure?.shrunk.plan ?? [];
    expect(fault).toMatchObject({ own: 'bad', node: 'solo', ms: 1 });
    const replayed = await replay(s, failure?.replay ?? '');
    expect(replayed.reproduced).toBe(true);
  });

  it('gives the same history byte for byte from a seed, and from its replay line', async () => {
    for (let seed = 1; seed <= 5; seed++) {
      const a = await s.run({ seed });
      const b = await s.run({ seed });
      const c = await s.run({ replay: a.replay });
      expect(JSON.stringify(b.history)).toBe(JSON.stringify(a.history));
      expect(JSON.stringify(c.history)).toBe(JSON.stringify(a.history));
      expect(notes(a.history).length).toBeGreaterThan(0);
    }
  });
});

describe('a scenario of one node with no shards', () => {
  type Tick = { type: 'tick' };

  const s = scenario({
    nodes: ['solo'],
    durationMs: 60_000,
    quietMs: 10_000,
    faults: { nodes: true, clocks: true, disks: true, perMinute: 20 },
    setup: ({ system, db }) => {
      const ticker = system.spawn(
        persistentActor<Tick, { tick: true }, { ticks: number }>({
          id: 'ticker',
          persistence: db.persistence(),
          initial: { ticks: 0 },
          onCommand: (_s, _cmd, { persist }) => persist({ tick: true }),
          onEvent: (st) => ({ ticks: st.ticks + 1 }),
        }),
        'ticker',
      );
      ticker.tell({ type: 'tick' });
      return undefined;
    },
  });

  it('draws node faults on its only host', () => {
    const kinds = new Set<string>();
    for (let seed = 1; seed <= 30; seed++) {
      for (const f of s.plan(seed)) {
        for (const k of ['kill', 'pause', 'leave', 'drift', 'cut']) if (k in f) kinds.add(k);
      }
    }
    expect(kinds).toEqual(new Set(['kill', 'pause', 'leave', 'drift', 'cut']));
  });

  it('runs through kills and leaves, and starts the node again after each', async () => {
    for (let seed = 1; seed <= 10; seed++) {
      const run = await s.run({ seed });
      const starts = run.history.filter((e) => e.kind === 'start');
      const stops = run.history.filter((e) => e.kind === 'stop');
      const downs = run.plan.filter((f) => 'kill' in f || 'leave' in f).length;
      expect(stops.length).toBeGreaterThanOrEqual(downs);
      // Every incarnation that stopped was followed by another, and the last is still up.
      expect(starts.length).toBe(stops.length + 1);
      const journal = run.history.at(-1);
      expect(journal?.kind).toBe('journal');
      // Each incarnation's tick was journaled, as the run recovered from it.
      if (journal?.kind === 'journal') {
        expect(journal.events.length).toBeGreaterThanOrEqual(1);
      }
    }
  }, 30_000);
});

const PLANS_1_0_0 = 3_345_287_815;
