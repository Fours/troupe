// Milestone 6, T4: each Audition check passes on its task's reference solution and fails on a
// broken one. Here the solutions import the package from src/; a run imports it from npm.
import { AssertionError } from 'node:assert';
import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Check } from '../../audition/checks/lib.ts';

const AUDITION = new URL('../../audition/', import.meta.url);
const TASKS = readdirSync(new URL('tasks/', AUDITION))
  .filter((f) => f.endsWith('.md'))
  .map((f) => f.slice(0, -'.md'.length))
  .sort();

// What each broken solution gets wrong, which its check must name when it fails.
const BROKEN: Readonly<Record<string, string>> = {
  '1-backoff-worker': 'no sooner than 700 ms',
  '2-asking-actors': 'a deadlock',
  '3-cart': 'from a snapshot',
  '4-sharded-counter': 'after node 0 stopped',
  '5-rehearsal': 'a violation where a read answers 3',
  '6-backstage': 'Backstage shows /user/shop',
};

const load = async (task: string): Promise<Check> =>
  ((await import(new URL(`checks/${task}.ts`, AUDITION).href)) as { default: Check }).default;
const solution = async (kind: 'reference' | 'broken', task: string, entry: string) =>
  (await import(new URL(`${kind}/${task}/${entry}`, AUDITION).href)) as Record<string, unknown>;

describe('Audition checks', () => {
  it('has six tasks, each with a check, a reference solution and a broken one', () => {
    expect(TASKS).toEqual(Object.keys(BROKEN));
    for (const task of TASKS) {
      expect(readdirSync(new URL('checks/', AUDITION))).toContain(`${task}.ts`);
      expect(readdirSync(new URL(`reference/${task}/`, AUDITION))).not.toEqual([]);
      expect(readdirSync(new URL(`broken/${task}/`, AUDITION))).not.toEqual([]);
    }
  });

  // Task 5's check rehearses 25 seeds and shrinks the failures, which takes about a second, and
  // more than Vitest's default 5 s under coverage on CI's runners.
  describe.each(TASKS)('%s', { timeout: 60_000 }, (task) => {
    it('passes on the reference solution', async () => {
      const check = await load(task);
      await check.check(await solution('reference', task, check.entry));
    });

    it('fails on the broken one', async () => {
      const check = await load(task);
      const failure = await check.check(await solution('broken', task, check.entry)).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(AssertionError);
      expect((failure as AssertionError).message).toContain(BROKEN[task]);
    });
  });
});
