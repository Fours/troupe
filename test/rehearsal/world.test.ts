import { describe, expect, expectTypeOf, it } from 'vitest';
import type { JsonValue } from '../../src/json.js';
import type { Logger } from '../../src/logger.js';
import {
  text,
  type EventEntry,
  type History,
  type HistoryEntry,
  type NoteEntry,
  type StartEntry,
  type WorldNoteEntry,
} from '../../src/rehearsal/history.js';
import { invariants, type Invariant } from '../../src/rehearsal/invariants.js';
import type { WorldFault } from '../../src/rehearsal/plan.js';
import { rehearse, replay } from '../../src/rehearsal/rehearse.js';
import {
  scenario,
  scenarioWith,
  type RunOptions,
  type ScenarioOptions,
  type SetupContext,
  type WorldContext,
} from '../../src/rehearsal/scenario.js';
import type { Scheduler } from '../../src/scheduler.js';
import { chanceOf, stream } from '../../src/rehearsal/streams.js';
import type { ActorRef } from '../../src/types.js';

// Decision 0057: a scenario's world, beside the nodes, for what the system under test acts on and
// must outlive every fault. It's built once per run before any node, steps on simulation time
// from a stream of its own, notes what happens on it, and hears the scenario's own faults that
// land on it. Every incarnation's setup gets it, and is told when its incarnation has ended. And
// a client can host entity types, which recovers places among the nodes that host each one.

/** A world that ticks every `everyMs` on simulation time, telling whoever listens. */
interface Ticker {
  readonly ctx: WorldContext;
  readonly listeners: Set<(n: number) => void>;
  ticks: number;
}

function ticker(ctx: WorldContext, everyMs = 1_000): Ticker {
  const world: Ticker = { ctx, listeners: new Set(), ticks: 0 };
  const tick = (): void => {
    world.ticks++;
    ctx.note('tick', { n: world.ticks, draw: ctx.chance.int(1, 1_000_000) });
    for (const listener of world.listeners) listener(world.ticks);
    ctx.scheduler.setTimer(tick, everyMs);
  };
  ctx.scheduler.setTimer(tick, everyMs);
  ctx.faults.on((fault, phase) => {
    ctx.note('heard', {
      world: fault.world,
      phase,
      active: ctx.faults.active().map((f) => f.world),
    });
  });
  return world;
}

// One host and no shards: each incarnation hears the world's ticks until it ends, on its own
// clock, as a process would: held while it's paused, and never once it has ended.
function solo(
  opts: Partial<ScenarioOptions<Ticker>> & { onSetup?: (ctx: SetupContext<Ticker>) => void } = {},
): ScenarioOptions<Ticker> {
  const { onSetup, ...rest } = opts;
  return {
    nodes: ['solo'],
    durationMs: 20_000,
    quietMs: 5_000,
    world: (ctx) => ticker(ctx),
    setup: (ctx) => {
      const hear = (n: number): void => {
        ctx.scheduler.runSoon(() => {
          ctx.note('heardTick', { n });
        });
      };
      ctx.world.listeners.add(hear);
      ctx.onEnd(() => {
        ctx.world.listeners.delete(hear);
      });
      onSetup?.(ctx);
      return undefined;
    },
    ...rest,
  };
}

const worldNotes = (history: History, name?: string): WorldNoteEntry[] =>
  history.filter(
    (e: HistoryEntry): e is WorldNoteEntry =>
      e.kind === 'worldNote' && (name === undefined || e.name === name),
  );
const notes = (history: History, name: string): NoteEntry[] =>
  history.filter((e): e is NoteEntry => e.kind === 'note' && e.name === name);

describe('the world', () => {
  it('is built once per run before any node starts, and every incarnation gets the same one', async () => {
    let built = 0;
    const seen: unknown[] = [];
    const s = scenario({
      ...solo({
        onSetup: (ctx) => {
          seen.push(ctx.world);
        },
      }),
      world: (ctx) => {
        built++;
        ctx.note('built');
        return ticker(ctx);
      },
    });
    const run = await s.run({
      seed: 1,
      plan: [
        { at: 2_000, kill: 'solo', restartAfterMs: 1_000 },
        { at: 6_000, kill: 'solo', restartAfterMs: 1_000 },
      ],
    });
    expect(built).toBe(1);
    expect(run.history.map((e) => e.kind).slice(0, 3)).toEqual(['run', 'worldNote', 'start']);
    expect(seen).toHaveLength(3);
    expect(new Set(seen).size).toBe(1);
    // A second run builds a world of its own.
    await s.run({ seed: 1 });
    expect(built).toBe(2);
    expect(seen[3]).not.toBe(seen[0]);
  });

  it('steps on simulation time through kills, pauses and drift', async () => {
    const s = scenario({ ...solo(), driftPpm: 100_000 });
    const run = await s.run({
      seed: 1,
      plan: [
        { at: 2_500, kill: 'solo', restartAfterMs: 2_000 },
        { at: 6_500, pause: 'solo', ms: 3_000 },
        { at: 10_500, drift: 'solo', ppm: 100_000, ms: 2_000 },
      ],
    });
    expect(worldNotes(run.history, 'tick').map((n) => n.time)).toEqual(
      Array.from({ length: 20 }, (_, i) => (i + 1) * 1_000),
    );
    // The node hears ticks only while it's running and awake: none while it's down, and those
    // of its pause once it wakes, on its own clock.
    const heard = notes(run.history, 'heardTick');
    expect(heard.filter((n) => n.time > 2_500 && n.time < 4_500)).toEqual([]);
    expect(heard.filter((n) => n.time > 6_500 && n.time < 9_500)).toEqual([]);
    expect(heard.filter((n) => n.time === 9_500).map((n) => n.data)).toEqual([
      { n: 7 },
      { n: 8 },
      { n: 9 },
    ]);
  });

  it('gets a frozen scheduler on simulation time, with only what a scheduler has', async () => {
    let scheduler: Scheduler | undefined;
    const s = scenario({
      ...solo(),
      world: (ctx) => {
        scheduler = ctx.scheduler;
        return ticker(ctx);
      },
    });
    await s.run({ seed: 1, untilMs: 1_000 });
    expect(Object.isFrozen(scheduler)).toBe(true);
    expect(Object.keys(scheduler ?? {}).sort()).toEqual(['now', 'runSoon', 'setTimer']);
  });

  it('draws from a stream of its own, which the plan never shifts', async () => {
    const draws = async (opts: RunOptions) =>
      worldNotes((await scenario(solo()).run(opts)).history, 'tick').map(
        (n) => (n.data as { draw: number }).draw,
      );
    const one = await draws({ seed: 1 });
    // The stream called `world`, which no other part of a run draws from (decision 0034).
    const own = chanceOf(stream(1, 'world'));
    expect(one).toEqual(one.map(() => own.int(1, 1_000_000)));
    expect(await draws({ seed: 1 })).toEqual(one);
    expect(await draws({ seed: 2 })).not.toEqual(one);
    expect(
      await draws({ seed: 1, plan: [{ at: 1_000, kill: 'solo', restartAfterMs: 500 }] }),
    ).toEqual(one);
  });

  it('notes at simulation time, tied to no node, copied as they’re passed in', async () => {
    const data = { list: [1, 2] as JsonValue[] };
    const s = scenario({
      ...solo(),
      world: (ctx) => {
        ctx.scheduler.setTimer(() => {
          ctx.note('plain');
          ctx.note('withData', data);
          data.list.push(3);
          expect(() => {
            ctx.note('', 1);
          }).toThrow(/note: name/);
          expect(() => {
            ctx.note('bad', { n: Number.NaN });
          }).toThrow(/note: data must be a JSON value/);
        }, 1_500);
        return ticker(ctx);
      },
    });
    const run = await s.run({ seed: 1 });
    expect(worldNotes(run.history, 'plain')).toEqual([
      { kind: 'worldNote', time: 1_500, name: 'plain' },
    ]);
    expect(worldNotes(run.history, 'withData')).toEqual([
      { kind: 'worldNote', time: 1_500, name: 'withData', data: { list: [1, 2] } },
    ]);
    expect(worldNotes(run.history, 'bad')).toEqual([]);
  });

  it('fails the run when one of its timers throws', async () => {
    const s = scenario({
      ...solo(),
      world: (ctx) => {
        ctx.scheduler.setTimer(() => {
          throw new Error('the plant broke');
        }, 3_000);
        return ticker(ctx);
      },
    });
    await expect(s.run({ seed: 1 })).rejects.toThrow('the plant broke');
  });

  it('is undefined in setup without one, and must be a function', async () => {
    let world: unknown = 'unset';
    await scenario({
      nodes: ['solo'],
      durationMs: 1_000,
      setup: (ctx) => {
        world = ctx.world;
        return undefined;
      },
    }).run({ seed: 1 });
    expect(world).toBeUndefined();
    expect(() => scenario({ ...solo(), world: 3 as unknown as () => Ticker })).toThrow(
      /^scenario: world must be a function, got 3$/,
    );
  });

  it('types setup’s world from what world returns', () => {
    scenario({
      nodes: ['n'],
      durationMs: 1_000,
      world: () => ({ plant: 'railway' as const }),
      setup: (ctx) => {
        expectTypeOf(ctx.world).toEqualTypeOf<{ plant: 'railway' }>();
        return undefined;
      },
    });
    scenario({
      nodes: ['n'],
      durationMs: 1_000,
      setup: (ctx) => {
        expectTypeOf(ctx.world).toEqualTypeOf<undefined>();
        return undefined;
      },
    });
  });
});

describe('an incarnation’s end', () => {
  it('is told once as it’s killed, so setup can unhook what it added to the world', async () => {
    const ended: [string, number, number][] = [];
    let listening = -1;
    const s = scenario({
      ...solo({
        onSetup: (ctx) => {
          ctx.onEnd(() => {
            ended.push([ctx.node, ctx.inc, ctx.scheduler.now()]);
            listening = ctx.world.listeners.size;
          });
        },
      }),
    });
    const run = await s.run({
      seed: 1,
      plan: [{ at: 2_500, kill: 'solo', restartAfterMs: 1_000 }],
    });
    // Once, as it was killed. The other listener had already unhooked the tick.
    expect(ended).toHaveLength(1);
    expect(ended[0]?.slice(0, 2)).toEqual(['solo', 0]);
    expect(listening).toBe(0);
    // The dead incarnation hears no tick after its end, and the next one hears them all.
    const heard = notes(run.history, 'heardTick');
    expect(heard.filter((n) => n.inc === 0).every((n) => n.time <= 2_500)).toBe(true);
    expect(heard.filter((n) => n.inc === 1).map((n) => n.time)[0]).toBe(4_000);
  });

  it('is told as a client exits after it was downed, and never for one running at the end', async () => {
    const ended: string[] = [];
    const s = scenario({
      nodes: ['node-1', 'node-2'],
      clients: ['crowd'],
      durationMs: 30_000,
      quietMs: 10_000,
      cluster: {
        heartbeatMs: 200,
        unreachableAfterMs: 1_000,
        downAfterMs: 1_000,
        seedTimeoutMs: 500,
        leases: { ttlMs: 2_000, renewMs: 500, marginMs: 500 },
      },
      restartAfterMs: 500,
      setup: (ctx) => {
        ctx.onEnd(() => {
          ended.push(`${ctx.node} ${String(ctx.inc)}`);
        });
        return undefined;
      },
    });
    const run = await s.run({
      seed: 1,
      plan: [{ at: 5_000, partition: [['crowd'], ['node-1', 'node-2']], ms: 5_000 }],
    });
    const stops = run.history
      .filter((e) => e.kind === 'stop')
      .map((e) => `${e.node} ${String(e.inc)}`);
    expect(stops.length).toBeGreaterThan(0);
    expect(stops).toContain('crowd 0');
    expect(ended).toEqual(stops);
  });

  it('calls a listener at once if it has ended, stops one told to, and logs one that throws', async () => {
    const errors: string[] = [];
    const calls: string[] = [];
    let dead: SetupContext<Ticker> | undefined;
    const logger = (): Logger => ({
      debug: () => undefined,
      info: () => undefined,
      warn: () => undefined,
      error: (message, fields) => {
        errors.push(`${message} ${String(fields?.error)}`);
      },
    });
    const s = scenarioWith(
      solo({
        onSetup: (ctx) => {
          if (ctx.inc > 0) return;
          dead = ctx;
          ctx.onEnd(() => {
            throw new Error('unhooking failed');
          });
          const stop = ctx.onEnd(() => calls.push('stopped'));
          stop();
          ctx.onEnd(() => calls.push('after the throw'));
          expect(() => ctx.onEnd(3 as unknown as () => void)).toThrow(
            /^onEnd: listener must be a function, got 3$/,
          );
        },
      }),
      { logger },
    );
    await s.run({ seed: 1, plan: [{ at: 2_000, kill: 'solo', restartAfterMs: 1_000 }] });
    expect(calls).toEqual(['after the throw']);
    expect(errors).toEqual(['an onEnd listener threw Error: unhooking failed']);
    dead?.onEnd(() => calls.push('late'));
    expect(calls).toEqual(['after the throw', 'late']);
  });
});

describe('faults of the scenario’s own on its world', () => {
  const kinds = { faults: { own: { fade: { world: true }, stuck: { world: true } } } };

  it.each([
    [
      'a world kind with no world',
      {
        nodes: ['solo'],
        durationMs: 1_000,
        setup: () => undefined,
        faults: { own: { x: { world: true } } },
      },
      /^scenario: faults.own.x lands on the world, and the scenario has no world$/,
    ],
    [
      'a world kind with nodes too',
      { ...solo(), faults: { own: { x: { world: true, nodes: ['solo'] } } } },
      /^scenario: faults.own.x lands on the world, so it can't have nodes as well$/,
    ],
    [
      'world that isn’t a boolean',
      { ...solo(), faults: { own: { x: { world: 'yes' } } } },
      /^scenario: faults.own.x.world must be a boolean, got "yes"$/,
    ],
  ])('refuses %s', (_what, opts, error) => {
    expect(() => scenario(opts as ScenarioOptions)).toThrow(error);
  });

  it('draws them with no node, beside node faults, the same from a seed every time', () => {
    const s = scenario({
      ...solo(),
      durationMs: 60_000,
      faults: {
        nodes: true,
        perMinute: 20,
        own: {
          fade: {
            world: true,
            lastingMs: [100, 400],
            draw: (chance) => ({ db: chance.int(1, 9) }),
          },
          onNode: {},
        },
      },
    });
    const seen = new Set<string>();
    for (let seed = 1; seed <= 50; seed++) {
      const plan = s.plan(seed);
      expect(s.plan(seed)).toEqual(plan);
      for (const f of plan) {
        if ('world' in f) {
          seen.add('world');
          expect(Object.keys(f)).toEqual(['at', 'world', 'ms', 'data']);
          expect(f.world).toBe('fade');
          expect(f.ms).toBeLessThanOrEqual(400);
          expect((f.data as { db: number }).db).toBeGreaterThanOrEqual(1);
        } else if ('own' in f) {
          seen.add('own');
          expect(f.node).toBe('solo');
        }
      }
    }
    expect(seen).toEqual(new Set(['world', 'own']));
  });

  it('runs a plan given to it, with its keys in one order, and refuses what doesn’t fit', async () => {
    const s = scenario({ ...solo(), faults: { own: { fade: { world: true }, x: {} } } });
    const run = await s.run({ seed: 1, plan: [{ data: [1], ms: 500, world: 'fade', at: 1_000 }] });
    expect(JSON.stringify(run.plan)).toBe('[{"at":1000,"world":"fade","ms":500,"data":[1]}]');
    const refuse = (fault: unknown) => s.run({ seed: 1, plan: [fault as WorldFault] });
    await expect(refuse({ at: 1, world: 'x', ms: 5 })).rejects.toThrow(
      /^plan\[0\]\.world must be one of the scenario's own kinds of fault that land on its world, one of fade; got "x"$/,
    );
    await expect(refuse({ at: 1, own: 'fade', node: 'solo', ms: 5 })).rejects.toThrow(
      /^plan\[0\]: fade lands on the scenario's world, so it's written \{ at, world: 'fade', ms \}$/,
    );
    await expect(refuse({ at: 1, world: 'fade', node: 'solo', ms: 5 })).rejects.toThrow(/node/);
    await expect(refuse({ at: 1, world: 'fade' })).rejects.toThrow(/ms must be a positive integer/);
    await expect(
      scenario(solo()).run({ seed: 1, plan: [{ at: 1, world: 'fade', ms: 5 }] }),
    ).rejects.toThrow(/which it has none of/);
  });

  it('are heard on simulation time as each begins and ends, through a kill and a pause', async () => {
    const s = scenario({ ...solo(), ...kinds });
    const run = await s.run({
      seed: 1,
      plan: [
        { at: 1_000, pause: 'solo', ms: 3_000 },
        { at: 1_200, world: 'fade', ms: 2_000 },
        { at: 1_500, world: 'stuck', ms: 500 },
        { at: 5_000, kill: 'solo', restartAfterMs: 2_000 },
        { at: 5_500, world: 'fade', ms: 500 },
      ],
    });
    expect(worldNotes(run.history, 'heard').map((n) => [n.time, n.data])).toEqual([
      [1_200, { world: 'fade', phase: 'begin', active: ['fade'] }],
      [1_500, { world: 'stuck', phase: 'begin', active: ['fade', 'stuck'] }],
      [2_000, { world: 'stuck', phase: 'end', active: ['fade'] }],
      [3_200, { world: 'fade', phase: 'end', active: [] }],
      [5_500, { world: 'fade', phase: 'begin', active: ['fade'] }],
      [6_000, { world: 'fade', phase: 'end', active: [] }],
    ]);
  });

  it('stops calling a listener told to, and fails the run on one that throws', async () => {
    const heard: string[] = [];
    const s = scenario({
      ...solo(),
      ...kinds,
      world: (ctx) => {
        const stop = ctx.faults.on(() => heard.push('stopped'));
        stop();
        ctx.faults.on((f, phase) => heard.push(`${f.world} ${phase}`));
        expect(() => ctx.faults.on(3 as unknown as () => void)).toThrow(
          /^world faults.on: listener must be a function, got 3$/,
        );
        return ticker(ctx);
      },
    });
    await s.run({ seed: 1, plan: [{ at: 1_000, world: 'fade', ms: 100 }] });
    expect(heard).toEqual(['fade begin', 'fade end']);
    const throwing = scenario({
      ...solo(),
      ...kinds,
      world: (ctx) => {
        ctx.faults.on(() => {
          throw new Error('the radio broke');
        });
        return ticker(ctx);
      },
    });
    await expect(
      throwing.run({ seed: 1, plan: [{ at: 1_000, world: 'fade', ms: 100 }] }),
    ).rejects.toThrow('the radio broke');
  });
});

describe('shrinking and replaying with a world', () => {
  // Fails a run whose world heard a `bad` fault begin.
  const noBadFaults: Invariant = {
    name: 'noBadFaults',
    check: (history) =>
      worldNotes(history, 'heard')
        .filter((n) => (n.data as { world: string; phase: string }).world === 'bad')
        .filter((n) => (n.data as { phase: string }).phase === 'begin')
        .slice(0, 1)
        .map((n) => ({ invariant: 'noBadFaults', message: 'the world went bad', time: n.time })),
  };
  const s = scenario({
    ...solo(),
    durationMs: 60_000,
    quietMs: 10_000,
    faults: {
      nodes: true,
      disks: true,
      perMinute: 30,
      own: { bad: { world: true }, harmless: { world: true, weight: 3 }, onNode: {} },
    },
    invariants: [noBadFaults],
  });

  it('shrinks a failure to the one world fault that caused it, and replays it from its line', async () => {
    const report = await rehearse(s, { seeds: { from: 1, count: 10 }, maxFailures: 1 });
    const failure = report.failures[0];
    expect(failure?.invariant).toBe('noBadFaults');
    expect(failure?.plan.length).toBeGreaterThan(1);
    expect(failure?.shrunk.plan).toHaveLength(1);
    expect(failure?.shrunk.plan[0]).toMatchObject({ world: 'bad', ms: 1 });
    const replayed = await replay(s, failure?.replay ?? '');
    expect(replayed.reproduced).toBe(true);
  });

  it('gives the same history byte for byte, world notes included, from a seed and its line', async () => {
    for (let seed = 1; seed <= 5; seed++) {
      const a = await s.run({ seed });
      const b = await s.run({ seed });
      const c = await s.run({ replay: a.replay });
      expect(JSON.stringify(b.history)).toBe(JSON.stringify(a.history));
      expect(JSON.stringify(c.history)).toBe(JSON.stringify(a.history));
      expect(worldNotes(a.history, 'tick').length).toBeGreaterThan(0);
    }
  });
});

describe('a client that hosts', () => {
  type Ping = { type: 'ping'; replyTo: ActorRef<string> };
  const pong = {
    initial: null,
    receive: (_s: null, m: Ping) => {
      m.replyTo.tell('pong');
      return null;
    },
  };

  // `field` is hosted only by the plant, a client that runs no workload, and `area` by the nodes.
  // The crowd routes to both.
  const railway: ScenarioOptions = {
    nodes: ['node-1', 'node-2', 'node-3'],
    clients: ['crowd', 'plant'],
    durationMs: 40_000,
    quietMs: 15_000,
    cluster: {
      heartbeatMs: 200,
      unreachableAfterMs: 1_000,
      downAfterMs: 1_000,
      seedTimeoutMs: 500,
      leases: { ttlMs: 2_000, renewMs: 500, marginMs: 500 },
    },
    restartAfterMs: 500,
    setup: ({ cluster, node, client }) => [
      cluster.sharding.init<Ping, null>({
        type: 'field',
        shardCount: 4,
        host: node === 'plant',
        entity: () => pong,
      }),
      cluster.sharding.init<Ping, null>({
        type: 'area',
        shardCount: 4,
        host: !client,
        entity: () => pong,
      }),
    ],
    workload: ({ client, chance, entity, op }) => {
      if (client !== 'crowd') return;
      const type = chance.pick(['field', 'area']);
      op('ping', entity<Ping>(type, `e${String(chance.int(1, 8))}`), (ref) =>
        ref.ask<string>((replyTo) => ({ type: 'ping', replyTo }), { timeoutMs: 2_000 }),
      );
    },
    invariants: [invariants.recovers({ withinMs: 10_000 })],
  };

  it('records what each incarnation hosts, and recovers places its shards on it', async () => {
    const run = await scenario(railway).run({
      seed: 1,
      plan: [
        { at: 3_000, partition: [['plant'], ['node-1', 'node-2', 'node-3', 'crowd']], ms: 4_000 },
        { at: 9_000, kill: 'node-2', restartAfterMs: 2_000 },
      ],
    });
    const starts = run.history.filter((e): e is StartEntry => e.kind === 'start');
    const hosts = new Map(starts.map((e) => [e.node, e.hosts]));
    expect(hosts.get('plant')).toEqual(['field']);
    expect(hosts.get('crowd')).toEqual([]);
    expect(hosts.get('node-1')).toEqual(['area']);
    // The partition downed the plant, which came back as a new incarnation.
    expect(starts.filter((e) => e.node === 'plant').length).toBeGreaterThan(1);
    // Every field shard ended up on the plant.
    const fieldHolders = new Set(
      run.history
        .filter((e): e is EventEntry => e.kind === 'event')
        .filter((e) => e.event.type === 'shardAcquired' && e.event.entityType === 'field')
        .map((e) => text(e.event.node).split('#')[0]),
    );
    expect(fieldHolders).toEqual(new Set(['plant']));
    expect(run.violations).toEqual([]);
  });
});
