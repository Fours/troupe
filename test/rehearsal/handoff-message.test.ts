import { describe, expect, it } from 'vitest';
import { actor } from '../../src/actor.js';
import type { History, NoteEntry, StopEntry } from '../../src/rehearsal/history.js';
import { invariants, type Invariant, type Violation } from '../../src/rehearsal/invariants.js';
import { rehearse } from '../../src/rehearsal/rehearse.js';
import {
  scenario,
  scenarioWith,
  type ScenarioOptions,
  type SetupContext,
} from '../../src/rehearsal/scenario.js';
import type { ActorRef } from '../../src/types.js';

// Decision 0053 under Rehearsal: a graceful leave in a plan drains with the type's handoff
// message, so a job in flight on a leaving node finishes there before its shard moves, and
// Troupe's own invariants hold while it does. Without the message, the same leaves cut jobs off.

type JobMsg =
  | {
      readonly type: 'work';
      readonly job: string;
      readonly ms: number;
      readonly replyTo: ActorRef<string>;
    }
  | { readonly type: 'handoff' }
  | { readonly type: 'done'; readonly job: string; readonly replyTo: ActorRef<string> };

interface JobState {
  readonly inFlight: number;
  readonly leaving: boolean;
}

/**
 * An entity whose `work` runs for `ms` on a timer, outside its mailbox, as a call in flight would,
 * and is noted as it begins and finishes. Told the handoff message, it stops once it's idle.
 */
function job(ctx: SetupContext) {
  return (id: string) =>
    actor<JobMsg, JobState>({
      initial: { inFlight: 0, leaving: false },
      receive(state, msg, actorCtx) {
        switch (msg.type) {
          case 'work':
            ctx.note('begun', { id, job: msg.job });
            actorCtx.timers.startSingle(
              `job-${msg.job}`,
              { type: 'done', job: msg.job, replyTo: msg.replyTo },
              msg.ms,
            );
            return { ...state, inFlight: state.inFlight + 1 };
          case 'done': {
            ctx.note('finished', { id, job: msg.job });
            msg.replyTo.tell(msg.job);
            const inFlight = state.inFlight - 1;
            if (state.leaving && inFlight === 0) actorCtx.stop();
            return { ...state, inFlight };
          }
          case 'handoff':
            if (state.inFlight === 0) actorCtx.stop();
            return { ...state, leaving: true };
        }
      },
    });
}

/**
 * The incarnations that left gracefully: those that exited, but not after hearing they were down,
 * since a downed node stops its shards at once and never waits for its entities.
 */
function leftGracefully(history: History): Set<string> {
  const uids = new Map<string, number>();
  const downed = new Set<string>();
  for (const e of history) {
    if (e.kind === 'start') uids.set(`${e.node} ${String(e.inc)}`, e.uid);
    if (e.kind !== 'event' || e.event.type !== 'memberDown') continue;
    const inc = `${e.node} ${String(e.inc)}`;
    if (e.event.address === e.node && e.event.uid === uids.get(inc)) downed.add(inc);
  }
  return new Set(
    history
      .filter((e): e is StopEntry => e.kind === 'stop' && e.why === 'exited')
      .map((e) => `${e.node} ${String(e.inc)}`)
      .filter((inc) => !downed.has(inc)),
  );
}

/** No job begun on an incarnation that left gracefully was left unfinished by it. */
const leavesFinishWork: Invariant = {
  name: 'leavesFinishWork',
  check(history: History): Violation[] {
    const left = leftGracefully(history);
    const open = new Map<string, NoteEntry>();
    for (const e of history) {
      if (e.kind !== 'note') continue;
      const { id, job: name } = e.data as { id: string; job: string };
      const key = `${e.node} ${String(e.inc)} ${id} ${name}`;
      if (e.name === 'begun') open.set(key, e);
      else if (e.name === 'finished') open.delete(key);
    }
    return [...open.values()]
      .filter((e) => left.has(`${e.node} ${String(e.inc)}`))
      .map((e) => ({
        invariant: 'leavesFinishWork',
        message: `${e.node}#${String(e.inc)} left with ${JSON.stringify(e.data)} unfinished`,
        time: e.time,
        nodes: [e.node],
      }));
  },
};

const TROUPE: readonly Invariant[] = [
  invariants.oneLiveInstance(),
  invariants.atMostOnce(),
  invariants.orderPerPair(),
  invariants.failoverWithin(),
  invariants.recovers({ withinMs: 10_000 }),
];

function options(handoff: boolean): ScenarioOptions {
  return {
    nodes: ['node-1', 'node-2', 'node-3'],
    spares: ['node-4'],
    clients: ['crowd'],
    durationMs: 40_000,
    quietMs: 15_000,
    cluster: {
      heartbeatMs: 200,
      unreachableAfterMs: 1_000,
      downAfterMs: 1_000,
      seedTimeoutMs: 500,
      leases: { ttlMs: 2_000, renewMs: 500, marginMs: 500 },
    },
    setup: (ctx) =>
      ctx.cluster.sharding.init<JobMsg, JobState>({
        type: 'job',
        shardCount: 8,
        host: !ctx.client,
        remember: true,
        entity: job(ctx),
        ...(handoff ? { handoff: { message: { type: 'handoff' }, waitMs: 5_000 } } : {}),
      }),
    workload: ({ chance, entity, op, now }) => {
      const id = `job-${String(chance.int(0, 11))}`;
      const name = `${id}.${String(now)}`;
      const ms = chance.int(200, 1_500);
      op('work', entity<JobMsg>('job', id), (ref) =>
        ref.ask<string>((replyTo) => ({ type: 'work', job: name, ms, replyTo }), {
          timeoutMs: 8_000,
        }),
      );
    },
    everyMs: [100, 400],
    faults: { nodes: true, network: true, perMinute: 8 },
    invariants: [leavesFinishWork, ...TROUPE],
  };
}

const LEAVES_ONLY = { nodes: true, only: ['leave', 'join'] as const, perMinute: 8 };

describe('graceful leaves under Rehearsal, with a handoff message', () => {
  it('finish every job in flight on the leaving node, and Troupe’s invariants hold', async () => {
    const s = scenario({ ...options(true), faults: LEAVES_ONLY });
    let leaves = 0;
    let finishedOnLeavers = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const run = await s.run({ seed });
      expect(run.violations, run.replay).toEqual([]);
      leaves += run.plan.filter((f) => 'leave' in f).length;
      const left = leftGracefully(run.history);
      finishedOnLeavers += run.history.filter(
        (e) => e.kind === 'note' && e.name === 'finished' && left.has(`${e.node} ${String(e.inc)}`),
      ).length;
    }
    // The seeds left often, and jobs on leaving nodes did finish there.
    expect(leaves).toBeGreaterThan(10);
    expect(finishedOnLeavers).toBeGreaterThan(0);
  }, 60_000);

  it('hold Troupe’s invariants with kills, pauses, joins and the network beside them', async () => {
    const report = await rehearse(scenario(options(true)), {
      seeds: { from: 1, count: 20 },
      maxFailures: 1,
    });
    expect(report.failures.map((f) => f.replay)).toEqual([]);
  }, 60_000);

  it('are what finishes the work: without the message, the same leaves cut jobs off', async () => {
    const s = scenario({ ...options(false), faults: LEAVES_ONLY });
    const report = await rehearse(s, { seeds: { from: 1, count: 20 }, maxFailures: 1 });
    expect(report.failures[0]?.invariant).toBe('leavesFinishWork');
  }, 60_000);

  it('let oneLiveInstance see the drain: a lease released early overlaps the entity still finishing', async () => {
    const s = scenarioWith(
      { ...options(true), faults: LEAVES_ONLY, invariants: [invariants.oneLiveInstance()] },
      { plant: 'early-release' },
    );
    const report = await rehearse(s, { seeds: { from: 1, count: 20 }, maxFailures: 1 });
    expect(report.failures[0]?.invariant).toBe('oneLiveInstance');
  }, 60_000);
});
