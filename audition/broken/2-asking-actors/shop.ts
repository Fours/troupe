// Task 2, broken: both actors await their asks inside receive, so each holds its mailbox while it
// waits for the other, and the two deadlock until the asks time out.
import { actor, type ActorRef, type ActorSystem } from '@kylewillett/troupe';

export type PlaceResult = { ok: true } | { ok: false; reason: 'out-of-stock' | 'limit' };
export type OrdersMsg =
  | { type: 'place'; customer: string; item: string; replyTo: ActorRef<PlaceResult> }
  | { type: 'countFor'; customer: string; item: string; replyTo: ActorRef<number> };
type InventoryMsg = {
  type: 'reserve';
  customer: string;
  item: string;
  replyTo: ActorRef<PlaceResult>;
};

const key = (customer: string, item: string) => `${customer}\u0000${item}`;

export function startShop(
  system: ActorSystem,
  stock: Record<string, number>,
  limitPerCustomer: number,
): { orders: ActorRef<OrdersMsg> } {
  const ordersRef: ActorRef<OrdersMsg> = system.spawn(
    actor<OrdersMsg, Record<string, number>>({
      initial: {},
      async receive(placed, msg) {
        if (msg.type === 'countFor') {
          msg.replyTo.tell(placed[key(msg.customer, msg.item)] ?? 0);
          return placed;
        }
        const { customer, item } = msg;
        const result = await inventoryRef.ask<PlaceResult>((r) => ({
          type: 'reserve',
          customer,
          item,
          replyTo: r,
        }));
        msg.replyTo.tell(result);
        if (!result.ok) return placed;
        const k = key(customer, item);
        return { ...placed, [k]: (placed[k] ?? 0) + 1 };
      },
    }),
    'orders',
  );
  const inventoryRef: ActorRef<InventoryMsg> = system.spawn(
    actor<InventoryMsg, Record<string, number>>({
      initial: { ...stock },
      async receive(left, msg) {
        const { customer, item } = msg;
        const count = await ordersRef.ask<number>((r) => ({
          type: 'countFor',
          customer,
          item,
          replyTo: r,
        }));
        const have = left[item] ?? 0;
        if (count >= limitPerCustomer) msg.replyTo.tell({ ok: false, reason: 'limit' });
        else if (have <= 0) msg.replyTo.tell({ ok: false, reason: 'out-of-stock' });
        else {
          msg.replyTo.tell({ ok: true });
          return { ...left, [item]: have - 1 };
        }
        return left;
      },
    }),
    'inventory',
  );
  return { orders: ordersRef };
}
