I'm trying out `@kylewillett/troupe`, an actor library for TypeScript. It's already installed in this folder, along with TypeScript and Vitest.

I want an event-sourced shopping cart. Please write `cart.ts`, exporting:

```ts
export type CartView = { items: Record<string, number>; checkedOut: boolean };
export type CartCmd =
  | { type: 'add'; sku: string; qty: number; replyTo: ActorRef<CartView> }
  | { type: 'remove'; sku: string; replyTo: ActorRef<CartView> }
  | { type: 'checkout'; replyTo: ActorRef<CartView> }
  | { type: 'get'; replyTo: ActorRef<CartView> };

export function cartActor(persistence: Persistence, cartId: string): ActorDef<CartCmd, unknown>;
export function salesProjection(
  persistence: Persistence,
  onSale: (sku: string, qty: number) => void,
): ActorDef<never, unknown>;
```

- `cartActor` is a persistent cart for one cart ID. `add` adds `qty` of a SKU, `remove` removes the SKU entirely, and `checkout` closes the cart, after which it ignores `add` and `remove`. Every command replies with the cart as it is afterwards.
- The cart's state must survive a restart, or the process starting again on the same persistence. Carts can get long, so take a snapshot every 10 events, so that recovery doesn't replay every event.
- `salesProjection` reads every cart's checkouts from the journal and calls `onSale` once for each SKU in each checked-out cart, with its quantity. If the projection restarts, it carries on where it left off, without calling `onSale` again for checkouts it already handled.

Write Vitest tests in `cart.test.ts` that show recovery and the projection working, run them with `npx vitest run`, and make sure they pass.
