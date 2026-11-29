// Task 6's reference solution: a shop with two supervised tills, and Backstage on a free port.
import { actor, createActorSystem, supervise, type ActorSystem } from '@kylewillett/troupe';
import { serveBackstage } from '@kylewillett/troupe/backstage/server';

type TillMsg = { type: 'sale'; amount: number };

const till = actor<TillMsg, { sales: number; total: number }>({
  initial: { sales: 0, total: 0 },
  receive: (state, msg) => ({ sales: state.sales + 1, total: state.total + msg.amount }),
});

const shop = actor<never, null>({
  initial(ctx) {
    for (const name of ['till-1', 'till-2']) {
      ctx.spawn(till, name, { supervision: supervise.restart() });
    }
    return null;
  },
  receive: (state) => state,
});

export async function start(): Promise<{
  url: string;
  system: ActorSystem;
  stop(): Promise<void>;
}> {
  const system = createActorSystem({ name: 'shop' });
  system.spawn(shop, 'shop');
  const backstage = await serveBackstage(system, { port: 0 });
  return {
    url: backstage.url,
    system,
    async stop() {
      await backstage.close();
      await system.terminate();
    },
  };
}
