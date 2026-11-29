// Task 4: ten counters on three nodes keep their counts while two of the nodes are stopped, one
// after the other, so every counter that lived on them carried on elsewhere with its count.
import assert from 'node:assert/strict';
import { fn, whileAdvancing, type Check } from './lib.ts';

interface CounterCluster {
  add(id: string, by: number): Promise<number>;
  count(id: string): Promise<number>;
  stopNode(index: number): Promise<void>;
  advance(ms: number): Promise<void>;
  shutdown(): Promise<void>;
}

export const entry = 'cluster.ts';

const IDS = Array.from({ length: 10 }, (_, i) => `c${String(i)}`);

export async function check(solution: Record<string, unknown>): Promise<void> {
  const startCluster = fn(solution, 'startCluster') as () => Promise<CounterCluster>;
  const cluster = await startCluster();
  const step = <T>(promise: Promise<T>, what: string) =>
    whileAdvancing(promise, (ms) => cluster.advance(ms), what);
  const expectCounts = async (expected: (i: number) => number, stage: string) => {
    for (const [i, id] of IDS.entries()) {
      const count = await step(cluster.count(id), `count('${id}') ${stage}`);
      assert.equal(count, expected(i), `counter ${id}'s count ${stage}`);
    }
  };
  try {
    for (const [i, id] of IDS.entries()) {
      assert.equal(
        await step(cluster.add(id, i + 1), `add('${id}')`),
        i + 1,
        `add answers the new count`,
      );
      assert.equal(
        await step(cluster.add(id, 1), `add('${id}')`),
        i + 2,
        `a second add adds to the first`,
      );
    }
    await expectCounts((i) => i + 2, 'before any node stops');

    await step(cluster.stopNode(0), 'stopNode(0)');
    await expectCounts((i) => i + 2, 'after node 0 stopped');
    for (const id of IDS) await step(cluster.add(id, 10), `add('${id}') after node 0 stopped`);

    await step(cluster.stopNode(1), 'stopNode(1)');
    await expectCounts((i) => i + 12, 'after nodes 0 and 1 stopped');
  } finally {
    await step(cluster.shutdown(), 'shutdown()').catch(() => undefined);
  }
}

export default { entry, check } satisfies Check;
