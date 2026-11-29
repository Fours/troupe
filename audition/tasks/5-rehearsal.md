I'm trying out `@kylewillett/troupe`, an actor library for TypeScript. It's already installed in this folder, along with TypeScript and Vitest.

I have a counter entity for a cluster, and I want to test it under faults with Troupe's Rehearsal, which simulates a cluster and injects failures. Here's the counter:

```ts
import type { ActorDef, ActorRef } from '@kylewillett/troupe';
import { persistentActor, type Persistence } from '@kylewillett/troupe/persistence';

export type CounterMsg =
  | { type: 'add'; by: number; replyTo: ActorRef<{ count: number }> }
  | { type: 'read'; replyTo: ActorRef<{ count: number }> };

export type CounterFactory = (persistence: Persistence) => (id: string) => ActorDef<CounterMsg, unknown>;

export const counter: CounterFactory = (persistence) => (id) =>
  persistentActor<CounterMsg, { by: number }, number>({
    id: `counter-${id}`,
    persistence,
    initial: 0,
    onCommand(count, msg, { persist, reply }) {
      if (msg.type === 'read') return reply(msg.replyTo, { count });
      return persist({ by: msg.by }).thenReply(msg.replyTo, (c) => ({ count: c }));
    },
    onEvent: (count, event) => count + event.by,
  }) as ActorDef<CounterMsg, unknown>;
```

Put it in `counter.ts` as it is, and write `rehearsal.ts`, exporting:

```ts
export const countNeverDrops: Invariant;
export function counterScenario(factory?: CounterFactory): Scenario;
export function replayFirstFailure(scenario: Scenario, seeds: number): Promise<string | undefined>;
```

- `countNeverDrops` is an invariant of my own, named `'countNeverDrops'`. Adds are always positive, so it should report a violation whenever a counter answers a lower count than one it answered before, to an `add` or a `read`.
- `counterScenario` is a Rehearsal scenario: three nodes hosting the counters, and a client that sends random `add`s (by 1 to 10) and `read`s to a handful of counters, with nodes being killed and restarted among the faults. It checks `countNeverDrops`, along with whichever built-in invariants make sense. It uses `factory` for the counter, `counter` by default, so I can try it on a broken counter too.
- `replayFirstFailure` rehearses `scenario` on seeds 1 to `seeds`. If any seed fails, it replays the first failure and resolves with the replay's message. If none fail, it resolves with `undefined`.

Write Vitest tests in `rehearsal.test.ts`: the scenario passes on a few seeds with the real counter, and on a counter that forgets its count when it restarts, `countNeverDrops` finds the bug and the replay reproduces it. Run them with `npx vitest run`, and make sure they pass.
