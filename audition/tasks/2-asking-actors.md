I'm trying out `@kylewillett/troupe`, an actor library for TypeScript. It's already installed in this folder, along with TypeScript and Vitest.

I want a small shop made of two actors, `orders` and `inventory`, that ask each other things. Please write `shop.ts`, exporting:

```ts
export type PlaceResult = { ok: true } | { ok: false; reason: 'out-of-stock' | 'limit' };
export type OrdersMsg = {
  type: 'place';
  customer: string;
  item: string;
  replyTo: ActorRef<PlaceResult>;
};
export function startShop(
  system: ActorSystem,
  stock: Record<string, number>,
  limitPerCustomer: number,
): { orders: ActorRef<OrdersMsg> };
```

- `startShop` spawns both actors in the given system. `stock` is how many of each item `inventory` starts with.
- When `orders` gets a `place`, it asks `inventory` to reserve one of the item for the customer, and replies `{ ok: true }` if it was reserved. Then it records the order. Otherwise, it replies with the reason `inventory` gave.
- `orders` is the only one that knows who ordered what. So before `inventory` reserves anything, it asks `orders` how many of that item the customer has already ordered. If that's `limitPerCustomer` or more, the reason is `'limit'`. If none are left, it's `'out-of-stock'`.
- Many customers place orders at once, so the shop must handle several orders in flight.

Add whatever other messages the two actors need between them. Write Vitest tests in `shop.test.ts` for both reasons and for a successful order, run them with `npx vitest run`, and make sure they pass.
