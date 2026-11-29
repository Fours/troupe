// Task 6: two can start at once, each on loopback, and Backstage's event stream opens with a hello
// that lists the shop and its tills. After stop, the system is terminated and nothing listens.
import assert from 'node:assert/strict';
import type { ActorSystem } from '@kylewillett/troupe';
import { fn, type Check } from './lib.ts';

type Started = { url: string; system: ActorSystem; stop(): Promise<void> };

export const entry = 'backstage.ts';

/** The first frames on Backstage's event stream, which start with a hello. */
async function firstFrames(url: string): Promise<{ type: string; actors?: { path: string }[] }[]> {
  const controller = new AbortController();
  const res = await fetch(new URL('/events', url), { signal: controller.signal });
  assert.equal(res.status, 200, `GET /events answers 200`);
  assert.ok(res.body, 'the event stream has a body');
  const reader: ReadableStreamDefaultReader<Uint8Array> = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      // Every whole message in the buffer first, then read more.
      for (let end = buffer.indexOf('\n\n'); end !== -1; end = buffer.indexOf('\n\n')) {
        const data = buffer
          .slice(0, end)
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice('data:'.length).trimStart())
          .join('\n');
        buffer = buffer.slice(end + 2);
        if (data !== '') return JSON.parse(data) as { type: string; actors?: { path: string }[] }[];
      }
      const { done, value } = await reader.read();
      assert.ok(!done, 'the event stream sends a message before it ends');
      buffer += decoder.decode(value, { stream: true });
    }
  } finally {
    controller.abort();
  }
}

export async function check(solution: Record<string, unknown>): Promise<void> {
  const start = fn(solution, 'start') as () => Promise<Started>;
  const started = await Promise.allSettled([start(), start()]);
  const running = started.flatMap((s) => (s.status === 'fulfilled' ? [s.value] : []));
  try {
    assert.equal(running.length, 2, 'two can start at once, each on a port of its own');
    const [one, two] = running as [Started, Started];
    assert.notEqual(one.url, two.url, 'each serves Backstage at its own URL');
    for (const { url } of running) {
      assert.ok(
        /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+\/?$/.test(url),
        `Backstage is on loopback, at ${url}`,
      );
      const [hello] = await firstFrames(url);
      assert.equal(hello?.type, 'hello', 'the event stream starts with a hello');
      const paths = (hello.actors ?? []).map((a) => a.path);
      for (const path of ['/user/shop', '/user/shop/till-1', '/user/shop/till-2']) {
        assert.ok(paths.includes(path), `Backstage shows ${path}, among ${JSON.stringify(paths)}`);
      }
    }
    await one.stop();
    const refused = await fetch(new URL('/events', one.url)).then(
      async (res) => {
        await res.body?.cancel();
        return false;
      },
      () => true,
    );
    assert.ok(refused, 'after stop, nothing serves Backstage at its URL');
    assert.throws(
      () => one.system.spawn({ initial: 0, receive: (n: number) => n }, 'late'),
      'after stop, the system is terminated',
    );
  } finally {
    for (const s of running) await s.stop().catch(() => undefined);
  }
}

export default { entry, check } satisfies Check;
