// Task 3's reference solution: a persistent cart that snapshots every 10 events, and a projection
// of its checkouts by tag.
import type { ActorDef, ActorRef } from '@kylewillett/troupe';
import { persistentActor, projection, type Persistence } from '@kylewillett/troupe/persistence';

export type CartView = { items: Record<string, number>; checkedOut: boolean };
export type CartCmd =
  | { type: 'add'; sku: string; qty: number; replyTo: ActorRef<CartView> }
  | { type: 'remove'; sku: string; replyTo: ActorRef<CartView> }
  | { type: 'checkout'; replyTo: ActorRef<CartView> }
  | { type: 'get'; replyTo: ActorRef<CartView> };
type CartEvent =
  | { type: 'added'; sku: string; qty: number }
  | { type: 'removed'; sku: string }
  | { type: 'checkedOut'; items: Record<string, number> };

const CHECKOUT_TAG = 'checkout';

function apply(cart: CartView, event: CartEvent): CartView {
  switch (event.type) {
    case 'added':
      return {
        ...cart,
        items: { ...cart.items, [event.sku]: (cart.items[event.sku] ?? 0) + event.qty },
      };
    case 'removed':
      return {
        ...cart,
        items: Object.fromEntries(Object.entries(cart.items).filter(([sku]) => sku !== event.sku)),
      };
    case 'checkedOut':
      return { ...cart, checkedOut: true };
  }
}

export function cartActor(persistence: Persistence, cartId: string): ActorDef<CartCmd, unknown> {
  return persistentActor<CartCmd, CartEvent, CartView>({
    id: `cart-${cartId}`,
    persistence,
    initial: { items: {}, checkedOut: false },
    snapshots: { every: 10 },
    tags: (event) => (event.type === 'checkedOut' ? [CHECKOUT_TAG] : []),
    onCommand(cart, cmd, { persist, reply }) {
      if (cmd.type === 'get' || cart.checkedOut) return reply(cmd.replyTo, cart);
      switch (cmd.type) {
        case 'add':
          return persist({ type: 'added', sku: cmd.sku, qty: cmd.qty }).thenReply(
            cmd.replyTo,
            (s) => s,
          );
        case 'remove':
          return persist({ type: 'removed', sku: cmd.sku }).thenReply(cmd.replyTo, (s) => s);
        case 'checkout':
          return persist({ type: 'checkedOut', items: cart.items }).thenReply(
            cmd.replyTo,
            (s) => s,
          );
      }
    },
    onEvent: apply,
  });
}

export function salesProjection(
  persistence: Persistence,
  onSale: (sku: string, qty: number) => void,
): ActorDef<never, unknown> {
  return projection({
    name: 'sales',
    persistence,
    tag: CHECKOUT_TAG,
    handle(stored) {
      const event = stored.event as CartEvent;
      if (event.type !== 'checkedOut') return;
      for (const [sku, qty] of Object.entries(event.items)) onSale(sku, qty);
    },
  });
}
