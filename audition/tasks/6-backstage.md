I'm trying out `@kylewillett/troupe`, an actor library for TypeScript. It's already installed in this folder, along with TypeScript and Vitest.

I'd like to watch a running system in its inspector, Backstage, served from Node. Please write `backstage.ts`, exporting:

```ts
export function start(): Promise<{ url: string; system: ActorSystem; stop(): Promise<void> }>;
```

- `start` creates an actor system with an actor named `shop`, which has two children, `till-1` and `till-2`. The shop restarts a till if it fails. Have the tills do something small, like counting sales, so there's something to see.
- It serves Backstage for that system, from this process, on a free port, so that I can start more than one at a time. It resolves with Backstage's URL, the system, and `stop`.
- `stop` stops serving Backstage and terminates the system.

Also write `main.ts`, which calls `start`, prints the URL so I can open it, and calls `stop` on Ctrl-C. Run it with `node main.ts` to check it works, then stop it.
