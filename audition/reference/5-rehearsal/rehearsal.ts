// Task 5's reference solution: the counter rehearsed on three nodes with kills, with an invariant
// that a count never goes below one answered by an operation that finished before this one began.
import type { JsonValue } from '@kylewillett/troupe';
import {
  invariants,
  rehearse,
  replay,
  scenario,
  type Invariant,
  type Scenario,
  type Violation,
} from '@kylewillett/troupe/rehearsal';
import { counter, type CounterFactory, type CounterMsg } from './counter.ts';

const countOf = (reply: JsonValue | undefined) => {
  const count = (reply as { count?: unknown } | null | undefined)?.count;
  return typeof count === 'number' ? count : undefined;
};

export const countNeverDrops: Invariant = {
  name: 'countNeverDrops',
  check(history) {
    const started = new Map<number, { entity: string; time: number }>();
    // Each counter's answers so far, as [when it finished, the count].
    const answered = new Map<string, { time: number; count: number }[]>();
    const found: Violation[] = [];
    for (const e of history) {
      if (e.kind === 'invoke') {
        if (e.entity.type === 'counter') started.set(e.op, { entity: e.entity.id, time: e.time });
      } else if (e.kind === 'complete' && e.outcome === 'ok') {
        const op = started.get(e.op);
        const count = countOf(e.reply);
        if (op === undefined || count === undefined) continue;
        const before = answered.get(op.entity) ?? [];
        const highest = Math.max(0, ...before.filter((a) => a.time < op.time).map((a) => a.count));
        if (count < highest) {
          found.push({
            invariant: 'countNeverDrops',
            message: `counter ${op.entity} answered ${String(count)} after it had answered ${String(highest)}`,
            time: e.time,
            entity: op.entity,
          });
        }
        answered.set(op.entity, [...before, { time: e.time, count }]);
      }
    }
    return found;
  },
};

const COUNTERS = ['a', 'b', 'c', 'd', 'e'];

export function counterScenario(factory: CounterFactory = counter): Scenario {
  return scenario({
    nodes: ['node-1', 'node-2', 'node-3'],
    clients: ['web'],
    durationMs: 30_000,
    setup: ({ cluster, db, client }) =>
      cluster.sharding.init({ type: 'counter', entity: factory(db.persistence()), host: !client }),
    workload: ({ chance, entity, op }) => {
      const to = entity<CounterMsg>('counter', chance.pick(COUNTERS));
      if (chance.next() < 0.6) {
        const by = chance.int(1, 10);
        op('add', to, (ref) =>
          ref.ask<{ count: number }>((replyTo) => ({ type: 'add', by, replyTo }), {
            timeoutMs: 3_000,
          }),
        );
      } else {
        op('read', to, (ref) =>
          ref.ask<{ count: number }>((replyTo) => ({ type: 'read', replyTo }), {
            timeoutMs: 3_000,
          }),
        );
      }
    },
    faults: { nodes: true },
    invariants: [
      invariants.oneLiveInstance(),
      invariants.recovers({ withinMs: 20_000 }),
      countNeverDrops,
    ],
  });
}

export async function replayFirstFailure(s: Scenario, seeds: number): Promise<string | undefined> {
  const report = await rehearse(s, { seeds: { from: 1, count: seeds }, maxFailures: 1 });
  const [failure] = report.failures;
  if (failure === undefined) return undefined;
  return (await replay(s, failure.replay)).message;
}
