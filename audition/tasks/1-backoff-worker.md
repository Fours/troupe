I'm trying out `@kylewillett/troupe`, an actor library for TypeScript. It's already installed in this folder, along with TypeScript and Vitest.

I need a worker actor for flaky jobs. Please write `worker.ts`, exporting:

```ts
export type WorkerMsg = { type: 'job'; id: string; fail: boolean; replyTo: ActorRef<string> };
export function spawnWorker(system: ActorSystem): ActorRef<WorkerMsg>;
```

- `spawnWorker` spawns the worker in the given system and returns its ref.
- For a job with `fail: false`, the worker replies to `replyTo` with the job's `id`.
- For a job with `fail: true`, the worker throws, the way a flaky job would.
- When it throws, it should be restarted with exponential backoff: 100 ms after the first failure, then 200 ms, then 400 ms and so on, up to 2 s, with no random jitter, so the timings are exact.
- Jobs that arrive while it's waiting to restart shouldn't be lost. It should do them after it restarts.

Also write `worker.test.ts`, a Vitest test that checks those backoff timings. It should run on virtual time, so it finishes instantly rather than waiting for real.

Run the test with `npx vitest run` when you're done, and make sure it passes.
