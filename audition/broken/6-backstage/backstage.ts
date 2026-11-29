// Task 6, broken: Backstage serves a system of its own, not the one with the shop in it.
import { actor, createActorSystem, type ActorSystem } from '@kylewillett/troupe';
import { serveBackstage } from '@kylewillett/troupe/backstage/server';

const till = actor<{ type: 'sale' }, number>({ initial: 0, receive: (n) => n + 1 });
const shop = actor<never, null>({
  initial(ctx) {
    ctx.spawn(till, 'till-1');
    ctx.spawn(till, 'till-2');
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
  const watched = createActorSystem({ name: 'other' });
  const backstage = await serveBackstage(watched, { port: 0 });
  return {
    url: backstage.url,
    system,
    async stop() {
      await backstage.close();
      await watched.terminate();
      await system.terminate();
    },
  };
}
