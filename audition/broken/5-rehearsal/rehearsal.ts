// Task 5, broken: an invariant that looks at nothing, so it never finds a dropped count.
import {
  rehearse,
  replay,
  scenario,
  type Invariant,
  type Scenario,
} from '@kylewillett/troupe/rehearsal';
import { counter, type CounterFactory, type CounterMsg } from './counter.ts';

export const countNeverDrops: Invariant = { name: 'countNeverDrops', check: () => [] };

export function counterScenario(factory: CounterFactory = counter): Scenario {
  return scenario({
    nodes: ['node-1', 'node-2', 'node-3'],
    clients: ['web'],
    durationMs: 30_000,
    setup: ({ cluster, db, client }) =>
      cluster.sharding.init({ type: 'counter', entity: factory(db.persistence()), host: !client }),
    workload: ({ chance, entity, op }) => {
      const to = entity<CounterMsg>('counter', chance.pick(['a', 'b', 'c']));
      op('read', to, (ref) =>
        ref.ask<{ count: number }>((replyTo) => ({ type: 'read', replyTo }), { timeoutMs: 3_000 }),
      );
    },
    faults: { nodes: true },
    invariants: [countNeverDrops],
  });
}

export async function replayFirstFailure(s: Scenario, seeds: number): Promise<string | undefined> {
  const report = await rehearse(s, { seeds: { from: 1, count: seeds }, maxFailures: 1 });
  const [failure] = report.failures;
  return failure === undefined ? undefined : (await replay(s, failure.replay)).message;
}
