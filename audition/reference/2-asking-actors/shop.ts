// Task 2's reference solution: each actor pipes its asks to itself, so neither mailbox is held
// while the other answers.
import { actor, type ActorRef, type ActorSystem, type Result } from '@kylewillett/troupe';

export type PlaceResult = { ok: true } | { ok: false; reason: 'out-of-stock' | 'limit' };
export type OrdersMsg =
  | { type: 'place'; customer: string; item: string; replyTo: ActorRef<PlaceResult> }
  | { type: 'countFor'; customer: string; item: string; replyTo: ActorRef<number> }
  | {
      type: 'reserved';
      customer: string;
      item: string;
      replyTo: ActorRef<PlaceResult>;
      result: Result<PlaceResult>;
    };
type InventoryMsg =
  | { type: 'reserve'; customer: string; item: string; replyTo: ActorRef<PlaceResult> }
  | {
      type: 'counted';
      item: string;
      replyTo: ActorRef<PlaceResult>;
      result: Result<number>;
    };

const key = (customer: string, item: string) => `${customer}\u0000${item}`;

const inventory = (stock: Record<string, number>, limit: number, orders: ActorRef<OrdersMsg>) =>
  actor<InventoryMsg, Record<string, number>>({
    initial: { ...stock },
    receive(left, msg, ctx) {
      switch (msg.type) {
        case 'reserve': {
          const { customer, item, replyTo } = msg;
          ctx.pipeToSelf(
            orders.ask<number>((r) => ({ type: 'countFor', customer, item, replyTo: r })),
            (result) => ({ type: 'counted', item, replyTo, result }),
          );
          return left;
        }
        case 'counted': {
          const have = left[msg.item] ?? 0;
          if (!msg.result.ok || msg.result.value >= limit) {
            msg.replyTo.tell({ ok: false, reason: 'limit' });
            return left;
          }
          if (have <= 0) {
            msg.replyTo.tell({ ok: false, reason: 'out-of-stock' });
            return left;
          }
          msg.replyTo.tell({ ok: true });
          return { ...left, [msg.item]: have - 1 };
        }
      }
    },
  });

const orders = (inventoryRef: () => ActorRef<InventoryMsg>) =>
  actor<OrdersMsg, Record<string, number>>({
    initial: {},
    receive(placed, msg, ctx) {
      switch (msg.type) {
        case 'place': {
          const { customer, item, replyTo } = msg;
          ctx.pipeToSelf(
            inventoryRef().ask<PlaceResult>((r) => ({
              type: 'reserve',
              customer,
              item,
              replyTo: r,
            })),
            (result) => ({ type: 'reserved', customer, item, replyTo, result }),
          );
          return placed;
        }
        case 'countFor':
          msg.replyTo.tell(placed[key(msg.customer, msg.item)] ?? 0);
          return placed;
        case 'reserved': {
          const result: PlaceResult = msg.result.ok
            ? msg.result.value
            : { ok: false, reason: 'out-of-stock' };
          msg.replyTo.tell(result);
          if (!result.ok) return placed;
          const k = key(msg.customer, msg.item);
          return { ...placed, [k]: (placed[k] ?? 0) + 1 };
        }
      }
    },
  });

export function startShop(
  system: ActorSystem,
  stock: Record<string, number>,
  limitPerCustomer: number,
): { orders: ActorRef<OrdersMsg> } {
  // Each needs the other's ref, so orders reads inventory's when it first places an order, by
  // which time both exist.
  const ordersRef: ActorRef<OrdersMsg> = system.spawn(
    orders(() => inventoryRef),
    'orders',
  );
  const inventoryRef: ActorRef<InventoryMsg> = system.spawn(
    inventory(stock, limitPerCustomer, ordersRef),
    'inventory',
  );
  return { orders: ordersRef };
}
