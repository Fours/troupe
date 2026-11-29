import { createHash } from 'node:crypto';
import type { Scenario } from '../../src/rehearsal/scenario.js';

/** The seeds whose plans are hashed: 1 to 10,000. */
export const HASHED_SEEDS = 10_000;

/**
 * A SHA-256 of the plans `s` draws for seeds 1 to {@link HASHED_SEEDS}, each as its JSON on a
 * line of its own, so any change to any seed's plan, down to one byte, changes it.
 */
export function hashPlans(s: Scenario): string {
  const hash = createHash('sha256');
  for (let seed = 1; seed <= HASHED_SEEDS; seed++) {
    hash.update(`${JSON.stringify(s.plan(seed))}\n`);
  }
  return hash.digest('hex');
}
