import { describe, expect, it } from 'vitest';
import { actor } from '../../src/actor.js';
import { coalesceFrames, MAX_LEFT_OUT } from '../../src/backstage/coalesce.js';
import { backstage } from '../../src/backstage/source.js';
import type { Frame, OmittedActor, WireEvent } from '../../src/backstage/types.js';
import { createTestKit } from '../../src/testkit/kit.js';

// Hand-built frames, so each batch says exactly what it holds. Ids rise across the system, as the
// cells number them.
let seq = 0;
const ev = (event: Record<string, unknown>): Frame =>
  ({ type: 'event', event: { seq: ++seq, at: 0, ...event } }) as unknown as Frame;
const delivered = (path: string, id: number, depth: number, at = 0) =>
  ev({ type: 'delivered', path, id, message: { n: id }, depth, at });
const processed = (path: string, id: number, depth: number, stateChanged = false, at = 0) =>
  ev({ type: 'processed', path, id, durationMs: 0, depth, stateChanged, at });
const spawned = (path: string) => ev({ type: 'spawned', path });
const deadLetter = (recipient: string, id: number) =>
  ev({ type: 'deadLetter', recipient, message: null, id, reason: 'stopped' });
const hello = (): Frame => ({
  type: 'hello',
  protocol: 2,
  system: 's',
  now: 0,
  actors: [],
  history: [],
  cluster: null,
});

const eventsOf = (frames: readonly Frame[]): WireEvent[] =>
  frames.flatMap((f) => (f.type === 'event' ? [f.event] : []));
const ids = (frames: readonly Frame[], type: 'delivered' | 'processed'): number[] =>
  eventsOf(frames).flatMap((e) => (e.type === type ? [e.id] : []));
const omittedOf = (frames: readonly Frame[]): OmittedActor[] =>
  frames.flatMap((f) => (f.type === 'omitted' ? f.actors : []));

/** A burst of `n` messages to `path` from id `from`, each delivered then processed at once. */
function burst(path: string, from: number, n: number): Frame[] {
  const out: Frame[] = [];
  for (let id = from; id < from + n; id++) out.push(delivered(path, id, 1), processed(path, id, 0));
  return out;
}

describe('coalesceFrames', () => {
  it('passes a batch with no more than the limit for any actor through unchanged', () => {
    const coalesce = coalesceFrames();
    const batch = [
      spawned('/user/a'),
      ...burst('/user/a', 1, 3),
      ...burst('/user/b', 4, 2),
      { type: 'cluster', cluster: { address: 'a', uid: 1, members: [], types: [] } } as Frame,
    ];
    const out = coalesce(batch);
    expect(out).toStrictEqual(batch);
    // The same frame objects, so nothing is copied.
    out.forEach((frame, i) => {
      expect(frame).toBe(batch[i]);
    });
    expect(coalesceFrames({ messagesPerActor: 0 })([spawned('/user/a')])).toHaveLength(1);
  });

  it("keeps each actor's last messages and its deepest, whole, and counts the rest", () => {
    const coalesce = coalesceFrames();
    // a's mailbox fills to 4 on id 4, then drains as more arrive one at a time.
    const batch = [
      delivered('/user/a', 1, 1),
      delivered('/user/a', 2, 2),
      delivered('/user/a', 3, 3),
      delivered('/user/a', 4, 4),
      processed('/user/a', 1, 3),
      processed('/user/a', 2, 2, true),
      processed('/user/a', 3, 1),
      processed('/user/a', 4, 0),
      ...burst('/user/a', 5, 4),
      // b stays within the limit, so all of it goes through.
      ...burst('/user/b', 9, 2),
    ];
    const out = coalesce(batch);
    expect(ids(out, 'delivered')).toEqual([4, 6, 7, 8, 9, 10]);
    expect(ids(out, 'processed')).toEqual([4, 6, 7, 8, 9, 10]);
    expect(omittedOf(out)).toStrictEqual([
      {
        path: '/user/a',
        delivered: 4,
        processed: 4,
        depth: 0,
        at: 0,
        stateChanged: true,
        lastId: 5,
      },
    ]);
    // The omitted frame comes last, and what's kept keeps its order.
    expect(out[out.length - 1]?.type).toBe('omitted');
    const kept = eventsOf(out).map((e) => e.seq);
    expect(kept).toEqual([...kept].sort((x, y) => x - y));
  });

  it("keeps a kept message's end when it comes in a later batch, and leaves out a dropped one's", () => {
    const coalesce = coalesceFrames({ messagesPerActor: 2 });
    // Five messages wait in a's mailbox, ids 1 to 5. The deepest is the last.
    const first = coalesce([1, 2, 3, 4, 5].map((id) => delivered('/user/a', id, id)));
    expect(ids(first, 'delivered')).toEqual([4, 5]);
    expect(omittedOf(first)).toMatchObject([{ path: '/user/a', delivered: 3, processed: 0 }]);
    // They're handled in the next batch, with nothing new: only the kept ones' ends go through.
    const second = coalesce([1, 2, 3, 4, 5].map((id) => processed('/user/a', id, 5 - id)));
    expect(ids(second, 'processed')).toEqual([4, 5]);
    expect(omittedOf(second)).toStrictEqual([
      { path: '/user/a', delivered: 0, processed: 3, depth: 0, at: 0, stateChanged: false },
    ]);
    // Nothing is left out any more, so the next batch passes through.
    const third = [delivered('/user/a', 6, 1), processed('/user/a', 6, 0)];
    expect(coalesce(third)).toStrictEqual(third);
  });

  it('passes the end of a message it never saw', () => {
    // Delivered before the coalescer started: nothing to match it to, so it isn't one left out.
    const coalesce = coalesceFrames();
    const batch = [processed('/user/a', 1, 0), ...burst('/user/a', 2, 4)];
    const out = coalesce(batch);
    expect(ids(out, 'processed')).toEqual([1, 3, 4, 5]);
  });

  it('lets every dead letter through, and forgets a left-out message a dead letter ended', () => {
    const coalesce = coalesceFrames({ messagesPerActor: 1 });
    const first = coalesce([
      delivered('/user/a', 1, 1),
      delivered('/user/a', 2, 2),
      delivered('/user/a', 3, 1),
    ]);
    // 2 is the deepest and 3 the last: 1 is left out.
    expect(ids(first, 'delivered')).toEqual([2, 3]);
    const stop = [deadLetter('/user/a', 1), deadLetter('/user/a', 2)];
    const second = coalesce(stop);
    expect(second).toStrictEqual(stop);
    // 1 ended as a dead letter, so a processed with its id is no longer one left out.
    const late = [processed('/user/a', 1, 0)];
    expect(coalesce(late)).toStrictEqual(late);
  });

  it('keeps the message whose handler threw, so a UI can tell which one it was', () => {
    const coalesce = coalesceFrames({ messagesPerActor: 1 });
    const failed = ev({ type: 'failed', path: '/user/a', error: null, directive: 'resume' });
    // 2 throws in the middle of a burst: it's kept whole, beside the last and the deepest.
    const out = coalesce([
      ...burst('/user/a', 1, 1),
      ...burst('/user/a', 2, 1),
      failed,
      ...burst('/user/a', 3, 3),
    ]);
    expect(ids(out, 'delivered')).toEqual([2, 5]);
    expect(ids(out, 'processed')).toEqual([2, 5]);
    expect(out[2]).toBe(failed);
    expect(omittedOf(out)).toMatchObject([{ delivered: 3, processed: 3 }]);

    // 6 was left out, and throws in the next batch: its end goes through, and isn't counted.
    coalesce([delivered('/user/a', 6, 1), delivered('/user/a', 7, 2), delivered('/user/a', 8, 1)]);
    const next = coalesce([processed('/user/a', 6, 2), failed]);
    expect(ids(next, 'processed')).toEqual([6]);
    expect(omittedOf(next)).toEqual([]);
  });

  it('keeps lifecycle events and other frames in their order among what it keeps', () => {
    const coalesce = coalesceFrames({ messagesPerActor: 1 });
    const unknown = { type: 'somethingNew', n: 1 } as unknown as Frame;
    const batch = [
      spawned('/user/a'),
      delivered('/user/a', 1, 1),
      ev({ type: 'failed', path: '/user/b', error: null, directive: 'restart' }),
      delivered('/user/a', 2, 1),
      unknown,
      ev({ type: 'restarted', path: '/user/b', attempt: 1, delayMs: 0 }),
      delivered('/user/a', 3, 1),
      ev({ type: 'stopped', path: '/user/c' }),
    ];
    const out = coalesce(batch);
    expect(out.map((f) => (f.type === 'event' ? f.event.type : f.type))).toEqual([
      'spawned',
      'failed',
      'somethingNew',
      'restarted',
      'delivered',
      'stopped',
      'omitted',
    ]);
    expect(out[2]).toBe(unknown);
  });

  it('counts exactly what it leaves out, across many batches', () => {
    const coalesce = coalesceFrames();
    let sent = 0;
    let seenDelivered = 0;
    let seenProcessed = 0;
    let counted = { delivered: 0, processed: 0 };
    const open = new Set<number>();
    let id = 1;
    // Three actors, each with a mailbox that fills and drains at its own pace.
    for (let batch = 0; batch < 50; batch++) {
      const frames: Frame[] = [];
      for (const [path, n] of [
        ['/user/a', 7],
        ['/user/b', 2],
        ['/user/c', 12],
      ] as const) {
        for (let i = 0; i < n + (batch % 3); i++) {
          open.add(id);
          frames.push(delivered(path, id++, open.size));
          sent++;
        }
      }
      // Half of what's waiting is handled, oldest first, in this batch.
      for (const done of [...open].slice(0, Math.ceil(open.size / 2))) {
        open.delete(done);
        frames.push(processed(pathOf(done), done, open.size));
      }
      const out = coalesce(frames);
      seenDelivered += ids(out, 'delivered').length;
      seenProcessed += ids(out, 'processed').length;
      for (const gap of omittedOf(out)) {
        counted = {
          delivered: counted.delivered + gap.delivered,
          processed: counted.processed + gap.processed,
        };
      }
    }
    const handled = sent - open.size;
    expect(seenDelivered + counted.delivered).toBe(sent);
    expect(seenProcessed + counted.processed).toBe(handled);
    // And it did leave most out.
    expect(seenDelivered).toBeLessThan(sent / 2);

    // Which actor each id went to, by the order the loop above sends them in.
    function pathOf(target: number): string {
      let n = 1;
      for (let batch = 0; ; batch++) {
        for (const [path, k] of [
          ['/user/a', 7],
          ['/user/b', 2],
          ['/user/c', 12],
        ] as const) {
          const count = k + (batch % 3);
          if (target < n + count) return path;
          n += count;
        }
      }
    }
  });

  it('records how each mailbox was left by its last message event, left out or not', () => {
    const coalesce = coalesceFrames({ messagesPerActor: 1 });
    // a is busy with id 1 while 2, 3 and 4 arrive; the batch ends as 1's processed leaves 3.
    const out = coalesce([
      delivered('/user/a', 1, 1, 10),
      delivered('/user/a', 2, 2, 11),
      delivered('/user/a', 3, 3, 12),
      delivered('/user/a', 4, 4, 13),
      processed('/user/a', 1, 3, false, 14),
    ]);
    // 4 is both the last and the deepest. 1 was left out, so its end is too.
    expect(ids(out, 'delivered')).toEqual([4]);
    expect(omittedOf(out)).toStrictEqual([
      {
        path: '/user/a',
        delivered: 3,
        processed: 1,
        depth: 3,
        at: 14,
        stateChanged: false,
        lastId: 3,
      },
    ]);
  });

  it('starts over at a hello, coalescing either side of it on its own', () => {
    const coalesce = coalesceFrames({ messagesPerActor: 1 });
    const before = [delivered('/user/a', 1, 1), delivered('/user/a', 2, 1)];
    const after = [processed('/user/a', 1, 0), delivered('/user/a', 3, 1)];
    const greeting = hello();
    const out = coalesce([...before, greeting, ...after]);
    expect(out.map((f) => f.type)).toEqual(['event', 'omitted', 'hello', 'event', 'event']);
    // 1 was left out before the hello, but a new connection never saw it left out.
    expect(ids(out, 'processed')).toEqual([1]);
    expect(out[2]).toBe(greeting);
  });

  it('forgets the oldest left-out messages past its bound, and their ends then go through', () => {
    const coalesce = coalesceFrames({ messagesPerActor: 0 });
    const frames: Frame[] = [];
    for (let id = 1; id <= MAX_LEFT_OUT + 2; id++) frames.push(delivered('/user/a', id, 1));
    // The deepest is the last, so all but it are left out: two past the bound.
    const out = coalesce(frames);
    expect(omittedOf(out)[0]?.delivered).toBe(MAX_LEFT_OUT + 1);
    const ends = [processed('/user/a', 1, 0), processed('/user/a', 3, 0)];
    expect(ids(coalesce(ends), 'processed')).toEqual([1]);
  });

  it('checks its options and its argument', () => {
    expect(() => coalesceFrames({ messagesPerActor: -1 })).toThrow(
      'coalesceFrames: messagesPerActor must be a non-negative integer, got -1',
    );
    expect(() => coalesceFrames({ messagesPerActor: 1.5 })).toThrow(TypeError);
    expect(() => coalesceFrames({ limit: 3 } as never)).toThrow(
      'coalesceFrames: unknown option "limit"',
    );
    expect(() => coalesceFrames(null as never)).toThrow(
      'coalesceFrames: options must be an object',
    );
    expect(() => coalesceFrames()('frames' as never)).toThrow(
      'coalesceFrames: frames must be an array, got "frames"',
    );
  });

  it("thins a real source's burst to each actor's last messages, every one ending once", async () => {
    const kit = createTestKit();
    const counter = actor<number, number>({ initial: 0, receive: (n, m) => n + m });
    const refs = ['a', 'b'].map((name) => kit.system.spawn(counter, name));
    await kit.settle();
    const source = backstage(kit.system);
    let batch: Frame[] = [];
    source.connect((frame) => batch.push(frame));
    const coalesce = coalesceFrames();
    batch = [];
    for (let i = 0; i < 40; i++) for (const ref of refs) ref.tell(1);
    await kit.settle();
    const out = coalesce(batch);
    const shown = ids(out, 'delivered');
    // Each actor's last three: its deepest, the 40th in, is among them.
    expect(shown).toHaveLength(6);
    const sorted = (list: number[]) => [...list].sort((x, y) => x - y);
    expect(sorted(ids(out, 'processed'))).toEqual(sorted(shown));
    expect(omittedOf(out).map((g) => [g.path, g.delivered, g.processed, g.depth])).toEqual([
      ['/user/a', 37, 37, 0],
      ['/user/b', 37, 37, 0],
    ]);
    source.close();
  });
});
