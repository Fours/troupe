// Task 5: the invariant flags a count that drops and passes one that doesn't, on histories built
// here; the scenario passes with the real counter; and on a counter that forgets its count, the
// invariant finds the bug and the replay of the first failure reproduces it.
import assert from 'node:assert/strict';
import { actor, type ActorDef, type ActorRef, type JsonValue } from '@kylewillett/troupe';
import type { Persistence } from '@kylewillett/troupe/persistence';
import {
  rehearse,
  type History,
  type HistoryEntry,
  type Invariant,
  type Scenario,
} from '@kylewillett/troupe/rehearsal';
import { fn, obj, type Check } from './lib.ts';

type CounterMsg =
  | { type: 'add'; by: number; replyTo: ActorRef<{ count: number }> }
  | { type: 'read'; replyTo: ActorRef<{ count: number }> };
type CounterFactory = (persistence: Persistence) => (id: string) => ActorDef<CounterMsg, unknown>;

export const entry = 'rehearsal.ts';

/** A counter that keeps its count only in memory, so a restart or a move starts it at 0. */
const forgetful: CounterFactory = () => () =>
  actor<CounterMsg, number>({
    initial: 0,
    receive(count, msg) {
      const next = msg.type === 'add' ? count + msg.by : count;
      msg.replyTo.tell({ count: next });
      return next;
    },
  });

/** One operation, as Rehearsal records it: invoked, sent, then answered `count`. */
type Op = {
  id: string;
  name: 'add' | 'read';
  by?: number;
  start: number;
  end: number;
  count: number;
};

/** A history with these operations, each on its own op number, on a run with no faults. */
function historyOf(ops: readonly Op[]): History {
  const entries: HistoryEntry[] = [
    {
      kind: 'run',
      time: 0,
      seed: 1,
      mode: 'contract',
      nodes: ['node-1', 'node-2', 'node-3'],
      clients: ['web'],
      spares: [],
      durationMs: 30_000,
      quietFrom: 30_000,
      leases: { ttlMs: 10_000, renewMs: 3_000, marginMs: 2_000 },
      plan: [],
    },
  ];
  const timed: HistoryEntry[] = [];
  for (const [i, o] of ops.entries()) {
    const op = i + 1;
    const message: JsonValue =
      o.name === 'add'
        ? { type: 'add', by: o.by ?? 1, replyTo: { ref: '/temp/ask-1' } }
        : { type: 'read', replyTo: { ref: '/temp/ask-1' } };
    timed.push(
      {
        kind: 'invoke',
        time: o.start,
        op,
        client: 'web',
        name: o.name,
        entity: { type: 'counter', id: o.id },
      },
      { kind: 'send', time: o.start, op, client: 'web', message },
      { kind: 'complete', time: o.end, op, outcome: 'ok', reply: { count: o.count } },
    );
  }
  timed.sort((a, b) => a.time - b.time);
  const journal: HistoryEntry = {
    kind: 'journal',
    time: 30_000,
    events: ops
      .filter((o) => o.name === 'add')
      .map((o, i) => ({ persistenceId: `counter-${o.id}`, seq: i + 1, event: { by: o.by ?? 1 } })),
  };
  return [...entries, ...timed, journal];
}

function checkInvariant(invariant: Invariant): void {
  assert.equal(invariant.name, 'countNeverDrops', "the invariant's name");
  const rising = historyOf([
    { id: 'a', name: 'add', by: 3, start: 100, end: 120, count: 3 },
    { id: 'b', name: 'add', by: 5, start: 150, end: 170, count: 5 },
    { id: 'a', name: 'read', start: 200, end: 220, count: 3 },
    { id: 'a', name: 'add', by: 2, start: 300, end: 320, count: 5 },
    { id: 'b', name: 'read', start: 400, end: 420, count: 5 },
    { id: 'a', name: 'read', start: 500, end: 520, count: 5 },
  ]);
  assert.deepEqual(invariant.check(rising), [], 'no violation where every count only rises');
  const dropped = historyOf([
    { id: 'a', name: 'add', by: 3, start: 100, end: 120, count: 3 },
    { id: 'a', name: 'add', by: 4, start: 200, end: 220, count: 7 },
    { id: 'b', name: 'add', by: 9, start: 250, end: 270, count: 9 },
    { id: 'a', name: 'read', start: 300, end: 320, count: 3 },
  ]);
  assert.ok(
    invariant.check(dropped).length > 0,
    'a violation where a read answers 3 after an add answered 7',
  );
  const droppedOnAdd = historyOf([
    { id: 'a', name: 'add', by: 5, start: 100, end: 120, count: 5 },
    { id: 'a', name: 'add', by: 1, start: 200, end: 220, count: 1 },
  ]);
  assert.ok(
    invariant.check(droppedOnAdd).length > 0,
    'a violation where an add answers 1 after one answered 5',
  );
  const otherCounter = historyOf([
    { id: 'a', name: 'add', by: 9, start: 100, end: 120, count: 9 },
    { id: 'b', name: 'read', start: 200, end: 220, count: 0 },
  ]);
  assert.deepEqual(invariant.check(otherCounter), [], 'counters are counted apart');
}

export async function check(solution: Record<string, unknown>): Promise<void> {
  const invariant = obj(solution, 'countNeverDrops') as Invariant;
  const counterScenario = fn(solution, 'counterScenario') as (factory?: CounterFactory) => Scenario;
  const replayFirstFailure = fn(solution, 'replayFirstFailure') as (
    s: Scenario,
    seeds: number,
  ) => Promise<string | undefined>;
  checkInvariant(invariant);

  const real = await replayFirstFailure(counterScenario(), 5);
  assert.equal(real, undefined, 'with the real counter, seeds 1 to 5 pass');

  const broken = counterScenario(forgetful);
  const report = await rehearse(broken, { seeds: { from: 1, count: 20 } });
  assert.ok(
    (report.failing['countNeverDrops'] ?? 0) > 0,
    `with a counter that forgets its count, countNeverDrops fails some of seeds 1 to 20 (failing: ${JSON.stringify(report.failing)})`,
  );
  const message = await replayFirstFailure(broken, 20);
  assert.ok(
    message?.startsWith('reproduced'),
    `the first failure's replay reproduces it, but said: ${String(message)}`,
  );
}

export default { entry, check } satisfies Check;
