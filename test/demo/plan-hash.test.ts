import { describe, expect, it } from 'vitest';
import { festival, MIXES, type Mix } from '../../demo/src/rehearsal/domain/festival.js';
import type { NetworkMode } from '../../src/rehearsal/network.js';
import { HASHED_SEEDS, hashPlans } from '../helpers/plan-hash.js';

// Milestone 6, T3: festival night's plans, every mix in both modes, are byte for byte what they
// were before Rehearsal's functions were split, recorded at 1ca0c3e. These are the plans the
// recorded runs on /rehearsal/, the hunt and the found bugs came from. Nodes and clocks draw
// the same in both modes: neither has a fault that only chaos mode draws.

const RECORDED: Record<NetworkMode, Record<Mix, string>> = {
  contract: {
    all: '93448d0e733cbb2288f561fcec99b1fd5a46fc843b57334f1daeaeded16cf211',
    nodes: '34795e551ed302de58315f97f659e79b13051f74617b7510ae63e6ee413579cd',
    network: '858db29d1da588f3b8a4a5b196a4a8c21677538635f729a5d5f9dcb0749a4ad3',
    clocks: '01ce0c5b6fc70f84df3696bd5b5aa21e44c08c103a8e72e979c73ee94f6ad7a8',
    heavy: '907fcffe0ea87b4f847513244962f2f0fbc35482a39f65843bd6396bc592ba76',
  },
  chaos: {
    all: '8875c8994b3536fbf565450e12bf518ea4fc3bf8e896a233a2aa8049fa9362cf',
    nodes: '34795e551ed302de58315f97f659e79b13051f74617b7510ae63e6ee413579cd',
    network: '7cd52f8dfd3f721d07e235a4b2d9798bffc6eb3d3c4e40a2585436fb2387ff17',
    clocks: '01ce0c5b6fc70f84df3696bd5b5aa21e44c08c103a8e72e979c73ee94f6ad7a8',
    heavy: '1d735976533f6e23d19d016e87859839c1a417fa7bb7202b26aceb1ba00f49aa',
  },
};

const CASES = (['contract', 'chaos'] as const).flatMap((mode) =>
  MIXES.map((mix) => ({ mode, mix, hash: RECORDED[mode][mix] })),
);

describe("festival night's plans", () => {
  it.each(CASES)(
    `are byte for byte those recorded, for seeds 1 to ${String(HASHED_SEEDS)}: $mix, $mode mode`,
    ({ mode, mix, hash }) => {
      expect(hashPlans(festival({ mode, mix }))).toBe(hash);
    },
  );
});
