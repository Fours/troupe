import { describe, expect, it } from 'vitest';
import type { FaultOptions } from '../../src/rehearsal/plan.js';
import { scenario, type ScenarioOptions } from '../../src/rehearsal/scenario.js';
import { HASHED_SEEDS, hashPlans } from '../helpers/plan-hash.js';

// Milestone 6, T3: what a seed draws never changes when the code that draws it is split up. Each
// recorded run, found bug and replay line rests on the plan its seed draws, and a split that
// reordered drawPlan's draws from the plan stream would change them all. The hashes were recorded
// at 1ca0c3e, before the split. A change that means to draw other plans must say so in the
// changelog, since a seed's plan is promised within one version only (decision 0039).

// Every fault kind, a spare so joins are drawn, and two clients, so every branch of drawPlan runs.
const BASE: ScenarioOptions = {
  nodes: ['node-1', 'node-2', 'node-3'],
  spares: ['node-4'],
  clients: ['crowd-1', 'crowd-2'],
  durationMs: 60_000,
  cluster: { leases: { ttlMs: 2_000, renewMs: 500, marginMs: 500 } },
  setup: () => undefined,
};

const ALL = { nodes: true, clocks: true, disks: true } as const;

const CASES: readonly { name: string; faults: FaultOptions; hash: string }[] = [
  {
    name: 'every kind, contract mode',
    faults: { ...ALL, network: 'contract' },
    hash: 'e62ba26c47bc22d455caffe14d4f0429dc9c4b0304afeaa32af924d3733dd90b',
  },
  {
    name: 'every kind, chaos mode',
    faults: { ...ALL, network: 'chaos' },
    hash: 'bc325b4cac6ecf0440eb8e101c5c147a2aed99e225073bc0ce328fcb910d92ed',
  },
  {
    name: 'every kind, chaos mode, 30 a minute, 3 at once',
    faults: { ...ALL, network: 'chaos', perMinute: 30, concurrent: 3 },
    hash: '1f2f342a4974cd077edcd80c059e725788dde73ecafdbfc4d5d8debe90406f92',
  },
  {
    name: 'kills and joins only, contract mode, 30 a minute',
    faults: { only: ['kill', 'join'], perMinute: 30 },
    hash: '5075b8100dfb4e201c027e659bf2eb42f2ff8222b4c1cde552a9560892a9fead',
  },
];

describe('the plans seeds draw', () => {
  it.each(CASES)(
    `are byte for byte those recorded, for seeds 1 to ${String(HASHED_SEEDS)}: $name`,
    ({ faults, hash }) => {
      expect(hashPlans(scenario({ ...BASE, faults }))).toBe(hash);
    },
  );
});
