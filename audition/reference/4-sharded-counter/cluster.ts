// Task 4's reference solution: three nodes on one ManualScheduler, an in-memory network, shard
// store and journal, and a persistent counter, so a counter's count follows it to another node.
import {
  createActorSystem,
  silentLogger,
  type ActorRef,
  type ActorSystem,
} from '@kylewillett/troupe';
import {
  inMemoryNetwork,
  inMemoryShardStore,
  joinCluster,
  type EntityType,
} from '@kylewillett/troupe/cluster';
import {
  inMemoryPersistence,
  persistentActor,
  type Persistence,
} from '@kylewillett/troupe/persistence';
import { ManualScheduler, seededRandom } from '@kylewillett/troupe/testkit';

type CounterMsg =
  | { type: 'add'; by: number; replyTo: ActorRef<number> }
  | { type: 'count'; replyTo: ActorRef<number> };

export interface CounterCluster {
  add(id: string, by: number): Promise<number>;
  count(id: string): Promise<number>;
  stopNode(index: number): Promise<void>;
  advance(ms: number): Promise<void>;
  shutdown(): Promise<void>;
}

const counter = (persistence: Persistence) => (id: string) =>
  persistentActor<CounterMsg, { by: number }, number>({
    id: `counter-${id}`,
    persistence,
    initial: 0,
    onCommand(count, msg, { persist, reply }) {
      if (msg.type === 'count') return reply(msg.replyTo, count);
      return persist({ by: msg.by }).thenReply(msg.replyTo, (c) => c);
    },
    onEvent: (count, event) => count + event.by,
  });

const ADDRESSES = ['node-0', 'node-1', 'node-2'];

export async function startCluster(): Promise<CounterCluster> {
  const scheduler = new ManualScheduler();
  const now = () => scheduler.now();
  const network = inMemoryNetwork({ scheduler });
  const shards = inMemoryShardStore({ clock: now });
  const persistence = inMemoryPersistence({ clock: now });

  // Runs what's ready, and lets promises (the journal's, async receives) settle in between.
  const drain = async () => {
    for (let idle = 0; idle < 3;) {
      idle = scheduler.runReady() === 0 ? idle + 1 : 0;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };
  const advance = async (ms: number) => {
    const target = scheduler.now() + ms;
    await drain();
    for (
      let next = scheduler.nextTimerAt();
      next !== undefined && next <= target;
      next = scheduler.nextTimerAt()
    ) {
      scheduler.advanceTo(next);
      await drain();
    }
    scheduler.advanceTo(target);
    await drain();
  };
  const until = async <T>(promise: Promise<T>): Promise<T> => {
    const watch = { done: false };
    const finish = () => {
      watch.done = true;
    };
    promise.then(finish, finish);
    while (!watch.done) await advance(100);
    return promise;
  };

  const nodes = ADDRESSES.map((address, i) => {
    const system: ActorSystem = createActorSystem({
      name: address,
      scheduler,
      random: seededRandom(i + 1),
      logger: silentLogger,
    });
    const cluster = joinCluster(system, {
      name: 'counters',
      transport: network.transport(address),
      seeds: ADDRESSES,
      shards,
    });
    const counters: EntityType<CounterMsg> = cluster.sharding.init({
      type: 'counter',
      entity: counter(persistence),
      shardCount: 12,
    });
    return { system, cluster, counters, up: true };
  });
  await until(Promise.all(nodes.map((n) => n.cluster.whenUp)));

  const anyUp = () => {
    const node = nodes.find((n) => n.up);
    if (node === undefined) throw new Error('every node is stopped');
    return node;
  };
  return {
    add: (id, by) =>
      anyUp()
        .counters.ref(id)
        .ask<number>((replyTo) => ({ type: 'add', by, replyTo }), { timeoutMs: 10_000 }),
    count: (id) =>
      anyUp()
        .counters.ref(id)
        .ask<number>((replyTo) => ({ type: 'count', replyTo }), { timeoutMs: 10_000 }),
    async stopNode(index) {
      const node = nodes[index];
      if (node === undefined || !node.up) throw new Error(`no node ${String(index)} to stop`);
      node.up = false;
      await until(node.system.terminate());
    },
    advance,
    async shutdown() {
      for (const node of nodes) {
        if (!node.up) continue;
        node.up = false;
        await until(node.system.terminate());
      }
    },
  };
}
