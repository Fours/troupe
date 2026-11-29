// Task 2: orders placed at once all get answers without any time passing, so neither actor holds
// its mailbox while it waits for the other, and the limit and the stock are kept.
import assert from 'node:assert/strict';
import type { ActorRef, ActorSystem } from '@kylewillett/troupe';
import { createTestKit } from '@kylewillett/troupe/testkit';
import { fn, type Check } from './lib.ts';

type PlaceResult = { ok: true } | { ok: false; reason: 'out-of-stock' | 'limit' };
type OrdersMsg = { type: 'place'; customer: string; item: string; replyTo: ActorRef<PlaceResult> };
type StartShop = (
  system: ActorSystem,
  stock: Record<string, number>,
  limitPerCustomer: number,
) => { orders: ActorRef<OrdersMsg> };

export const entry = 'shop.ts';

export async function check(solution: Record<string, unknown>): Promise<void> {
  const startShop = fn(solution, 'startShop') as StartShop;
  const kit = createTestKit({ seed: 3 });
  try {
    const { orders } = startShop(kit.system, { apple: 2, pear: 3 }, 1);
    let n = 0;
    const place = (customer: string, item: string) => {
      const probe = kit.probe<PlaceResult>(`order-${String(++n)}`);
      orders.tell({ type: 'place', customer, item, replyTo: probe.ref });
      return probe;
    };
    // Settling runs everything that can happen without time passing. Asks that wait on each
    // other's mailboxes can only end by timing out, which needs time, so settle gives up.
    const settled = async (stage: string) => {
      try {
        await kit.settle();
      } catch (error) {
        assert.fail(
          `${stage}: the actors were still busy with no time passing, so they're waiting on each ` +
            `other, a deadlock (${error instanceof Error ? error.message : String(error)})`,
        );
      }
    };
    const answer = (probe: ReturnType<typeof place>, stage: string) => {
      const got = probe.messages();
      assert.equal(
        got.length,
        1,
        `${stage}: one answer, with no time passing, got ${JSON.stringify(got)}`,
      );
      return got[0];
    };

    const first = [place('alice', 'apple'), place('bob', 'apple'), place('carol', 'apple')];
    await settled('three orders for two apples, placed at once');
    const results = first.map((p) => answer(p, 'three orders for two apples'));
    assert.equal(results.filter((r) => r?.ok === true).length, 2, 'two of three apples are sold');
    assert.deepEqual(
      results.find((r) => r?.ok === false),
      { ok: false, reason: 'out-of-stock' },
      'the third apple order is out of stock',
    );

    const pear = place('alice', 'pear');
    await settled('a first pear');
    assert.deepEqual(answer(pear, 'a first pear'), { ok: true });
    const again = place('alice', 'pear');
    await settled('a second pear for the same customer');
    assert.deepEqual(
      answer(again, 'a second pear'),
      { ok: false, reason: 'limit' },
      'a limit of 1 per customer',
    );
    const other = place('dave', 'pear');
    await settled('a pear for someone else');
    assert.deepEqual(
      answer(other, 'a pear for someone else'),
      { ok: true },
      'the limit is per customer',
    );

    assert.equal(kit.scheduler.now(), 0, 'no virtual time passed');
  } finally {
    await kit.shutdown().catch(() => undefined);
  }
}

export default { entry, check } satisfies Check;
