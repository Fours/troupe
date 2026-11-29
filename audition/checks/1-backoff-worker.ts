// Task 1: the worker restarts 100, 200 and 400 ms after successive failures, on virtual time, and
// the jobs that wait meanwhile are done after the restart, in order.
import assert from 'node:assert/strict';
import type { ActorRef, ActorSystem, SystemEvent } from '@kylewillett/troupe';
import { createTestKit } from '@kylewillett/troupe/testkit';
import { fn, type Check } from './lib.ts';

type WorkerMsg = { type: 'job'; id: string; fail: boolean; replyTo: ActorRef<string> };

export const entry = 'worker.ts';

export async function check(solution: Record<string, unknown>): Promise<void> {
  const spawnWorker = fn(solution, 'spawnWorker') as (system: ActorSystem) => ActorRef<WorkerMsg>;
  const kit = createTestKit({ seed: 7 });
  try {
    const probe = kit.probe<string>('replies');
    // messages() drains the probe, so keep everything it has had.
    const replies: string[] = [];
    const seen = () => {
      replies.push(...probe.messages());
      return replies;
    };
    const worker = spawnWorker(kit.system);
    const job = (id: string, fail = false) => {
      worker.tell({ type: 'job', id, fail, replyTo: probe.ref });
    };

    job('a');
    await kit.settle();
    assert.deepEqual(seen(), ['a'], 'a job that succeeds is answered with its id');

    // Three failures in a row, each after a restart, then two jobs that wait through it all.
    job('f1', true);
    job('f2', true);
    job('f3', true);
    job('b');
    job('c');
    await kit.settle();
    // f1 fails now, f2 at 100 ms, after the first restart, and f3 at 300 ms. b and c are done at
    // 700 ms, after the third restart, and not a moment before.
    await kit.advance(699);
    assert.deepEqual(seen(), ['a'], 'the waiting jobs are done no sooner than 700 ms in');
    await kit.advance(1);
    assert.deepEqual(
      seen(),
      ['a', 'b', 'c'],
      'the jobs that waited are done 700 ms in, after restarts of 100, 200 and 400 ms, in order',
    );

    const restarts = kit.events
      .filter((e): e is Extract<SystemEvent, { type: 'restarted' }> => e.type === 'restarted')
      .map((e) => e.delayMs);
    assert.deepEqual(
      restarts,
      [100, 200, 400],
      'three restarts, with delays of 100, 200 and 400 ms',
    );
  } finally {
    await kit.shutdown();
  }
}

export default { entry, check } satisfies Check;
