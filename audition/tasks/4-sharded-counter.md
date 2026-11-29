I'm trying out `@kylewillett/troupe`, an actor library for TypeScript. It's already installed in this folder, along with TypeScript and Vitest.

I want to see its cluster sharding working, all in one process: a counter entity, sharded across three nodes of an in-memory cluster, running on virtual time so tests are instant and repeatable. Please write `cluster.ts`, exporting:

```ts
export interface CounterCluster {
  /** Adds `by` to counter `id`, and resolves with its new count. */
  add(id: string, by: number): Promise<number>;
  /** Resolves with counter `id`'s count. */
  count(id: string): Promise<number>;
  /** Shuts node `index` (0, 1 or 2) down, as a deploy would. Its counters carry on elsewhere. */
  stopNode(index: number): Promise<void>;
  /** Moves virtual time forward by `ms`, running everything that's due. */
  advance(ms: number): Promise<void>;
  /** Stops every node. */
  shutdown(): Promise<void>;
}
export function startCluster(): Promise<CounterCluster>;
```

- `startCluster` starts three nodes and resolves once all three are up.
- Counters are addressed by ID from any node that's still up, and each counter lives on one node at a time.
- A counter's count must survive the node it lives on being stopped: the counter carries on, with the same count, on one of the other nodes.
- Since everything runs on virtual time, `add` and `count` may need time to pass before they resolve. The caller moves time on with `advance` while waiting, like this:

  ```ts
  const added = cluster.add('a', 1);
  await cluster.advance(1_000);
  console.log(await added);
  ```

Write a Vitest test in `cluster.test.ts` that adds to several counters, stops a node, and checks every count, run it with `npx vitest run`, and make sure it passes.
