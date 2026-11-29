import process from 'node:process';
import { defineConfig } from 'vitest/config';
import base from './vitest.config.ts';

// Stryker's Vitest runner wants one flat config, not the main config's projects (decision 0047).
// scripts/mutate.ts picks a target's test files and passes them in TROUPE_MUTATE_TESTS, which
// Stryker's worker processes inherit, so the list of targets lives in one place.
const tests = process.env['TROUPE_MUTATE_TESTS'];
if (tests === undefined) {
  throw new Error('vitest.mutate.config.ts is run by scripts/mutate.ts (npm run mutate).');
}

export default defineConfig({
  ...(base.resolve === undefined ? {} : { resolve: base.resolve }),
  test: { include: tests.split(',') },
});
