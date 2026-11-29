// Task 3: a cart recovers its items in a new system on the same persistence, from a snapshot, and
// ignores changes after checkout. The projection counts each checkout once, across a restart.
import assert from 'node:assert/strict';
import type { ActorDef, ActorRef, SystemEvent } from '@kylewillett/troupe';
import { inMemoryPersistence, type Persistence } from '@kylewillett/troupe/persistence';
import { createTestKit, type TestKit } from '@kylewillett/troupe/testkit';
import { fn, type Check } from './lib.ts';

type CartView = { items: Record<string, number>; checkedOut: boolean };
type CartCmd =
  | { type: 'add'; sku: string; qty: number; replyTo: ActorRef<CartView> }
  | { type: 'remove'; sku: string; replyTo: ActorRef<CartView> }
  | { type: 'checkout'; replyTo: ActorRef<CartView> }
  | { type: 'get'; replyTo: ActorRef<CartView> };
type CartActor = (persistence: Persistence, cartId: string) => ActorDef<CartCmd, unknown>;
type SalesProjection = (
  persistence: Persistence,
  onSale: (sku: string, qty: number) => void,
) => ActorDef<never, unknown>;
type Recovered = Extract<SystemEvent, { type: 'recovered' }>;

export const entry = 'cart.ts';

/** Sends one command and returns the view it answered, after the system settles. */
async function send(
  kit: TestKit,
  cart: ActorRef<CartCmd>,
  build: (replyTo: ActorRef<CartView>) => CartCmd,
  what: string,
): Promise<CartView> {
  const probe = kit.probe<CartView>();
  cart.tell(build(probe.ref));
  await kit.settle();
  const got = probe.messages();
  assert.equal(got.length, 1, `${what}: one reply, got ${String(got.length)}`);
  return got[0] as CartView;
}

export async function check(solution: Record<string, unknown>): Promise<void> {
  const cartActor = fn(solution, 'cartActor') as CartActor;
  const salesProjection = fn(solution, 'salesProjection') as SalesProjection;
  const persistence = inMemoryPersistence();
  const sales: Record<string, number> = {};
  const onSale = (sku: string, qty: number) => {
    sales[sku] = (sales[sku] ?? 0) + qty;
  };
  const kits: TestKit[] = [];
  const newKit = () => {
    const kit = createTestKit({ seed: kits.length + 1 });
    kits.push(kit);
    return kit;
  };
  try {
    // 25 adds and a remove: 26 events, so a snapshot every 10 leaves at most 9 to replay.
    const first = newKit();
    const c1 = first.system.spawn(cartActor(persistence, 'c1'), 'cart-c1');
    for (let i = 0; i < 25; i++) {
      const sku = `sku-${String(i % 3)}`;
      await send(
        first,
        c1,
        (replyTo) => ({ type: 'add', sku, qty: 1, replyTo }),
        `add ${String(i + 1)}`,
      );
    }
    const removed = await send(
      first,
      c1,
      (replyTo) => ({ type: 'remove', sku: 'sku-2', replyTo }),
      'remove',
    );
    const expected = { 'sku-0': 9, 'sku-1': 8 };
    assert.deepEqual(
      removed,
      { items: expected, checkedOut: false },
      'adds, then a remove of a SKU',
    );
    await first.shutdown();

    const second = newKit();
    const again = second.system.spawn(cartActor(persistence, 'c1'), 'cart-c1');
    const recoveredView = await send(second, again, (replyTo) => ({ type: 'get', replyTo }), 'get');
    assert.deepEqual(
      recoveredView,
      { items: expected, checkedOut: false },
      'the cart recovers in a new system',
    );
    const recovered = second.events.find((e): e is Recovered => e.type === 'recovered');
    assert.ok(recovered, 'the cart is a persistent actor, which publishes `recovered`');
    assert.equal(recovered.lastSeq, 26, 'one event for each add and remove');
    assert.ok(
      recovered.snapshotSeq >= 20,
      `recovery starts from a snapshot taken every 10 events, but started at ${String(recovered.snapshotSeq)}`,
    );

    const done = await send(
      second,
      again,
      (replyTo) => ({ type: 'checkout', replyTo }),
      'checkout',
    );
    assert.deepEqual(done, { items: expected, checkedOut: true }, 'checkout closes the cart');
    const ignored = await send(
      second,
      again,
      (replyTo) => ({ type: 'add', sku: 'late', qty: 1, replyTo }),
      'add after checkout',
    );
    assert.deepEqual(ignored, done, 'an add after checkout changes nothing');

    const c2 = second.system.spawn(cartActor(persistence, 'c2'), 'cart-c2');
    await send(second, c2, (replyTo) => ({ type: 'add', sku: 'sku-0', qty: 5, replyTo }), 'c2 add');
    await send(second, c2, (replyTo) => ({ type: 'checkout', replyTo }), 'c2 checkout');
    second.system.spawn(salesProjection(persistence, onSale), 'sales');
    await second.advance(10_000);
    assert.deepEqual(sales, { 'sku-0': 14, 'sku-1': 8 }, 'the projection counts both checkouts');
    await second.shutdown();

    const third = newKit();
    third.system.spawn(salesProjection(persistence, onSale), 'sales');
    await third.advance(10_000);
    assert.deepEqual(
      sales,
      { 'sku-0': 14, 'sku-1': 8 },
      'a restarted projection counts nothing twice',
    );
    const c3 = third.system.spawn(cartActor(persistence, 'c3'), 'cart-c3');
    await send(third, c3, (replyTo) => ({ type: 'add', sku: 'sku-1', qty: 2, replyTo }), 'c3 add');
    await send(third, c3, (replyTo) => ({ type: 'checkout', replyTo }), 'c3 checkout');
    await third.advance(10_000);
    assert.deepEqual(sales, { 'sku-0': 14, 'sku-1': 10 }, 'and carries on with new checkouts');
  } finally {
    for (const kit of kits) await kit.shutdown().catch(() => undefined);
  }
}

export default { entry, check } satisfies Check;
