import { backstage } from '@kylewillett/troupe/backstage';
import { describe, expect, it } from 'vitest';
import { createPacer, PANEL_MS, type Pacer } from '../../backstage/src/ui/pace.ts';
import { createStore, type ActorView } from '../../backstage/src/store/store.ts';
import { ManualScheduler } from '../../src/testkit/manual-scheduler.js';
import { actor } from '../../src/actor.js';
import { createTestKit } from '../../src/testkit/kit.js';

// The selected actor's panels redraw at most four times a second while it changes (decision 0058),
// on a ManualScheduler standing in for the page's clock.

interface Shown {
  readonly path: string;
  readonly phase: string;
  readonly n: number;
}

function paced(clock: ManualScheduler, first: Shown = { path: 'a', phase: 'running', n: 0 }) {
  const shown: Shown[] = [];
  const pacer: Pacer<Shown> = createPacer(first, {
    intervalMs: PANEL_MS,
    clock,
    key: (v) => `${v.path} ${v.phase}`,
    same: (a, b) => a.n === b.n,
    show: (v) => shown.push(v),
  });
  return { pacer, shown, ns: () => shown.map((v) => v.n) };
}

describe('the pacer', () => {
  it('passes a changing value on at most once an interval, with the last one trailing', () => {
    const clock = new ManualScheduler();
    const { pacer, ns } = paced(clock);
    clock.advanceTo(PANEL_MS);
    // One change after a quiet interval passes at once.
    pacer.offer({ path: 'a', phase: 'running', n: 1 });
    expect(ns()).toEqual([1]);
    // Every frame for a second: four more pass, each the latest.
    for (let t = PANEL_MS + 16; t <= PANEL_MS + 1_000; t += 16) {
      clock.advanceTo(t);
      pacer.offer({ path: 'a', phase: 'running', n: t });
    }
    expect(ns()).toHaveLength(4);
    // The system pauses: what was offered last still shows, once the interval is up.
    clock.advanceTo(PANEL_MS * 10);
    expect(ns()).toHaveLength(5);
    expect(ns().at(-1)).toBe(1_242);
    expect(clock.pendingTimers()).toBe(0);
  });

  it('passes a new key at once, in the middle of an interval', () => {
    const clock = new ManualScheduler();
    const { pacer, shown } = paced(clock);
    clock.advanceTo(10);
    pacer.offer({ path: 'a', phase: 'running', n: 1 });
    pacer.offer({ path: 'b', phase: 'running', n: 1 });
    pacer.offer({ path: 'b', phase: 'stopped', n: 1 });
    expect(shown.map((v) => `${v.path} ${v.phase}`)).toEqual(['b running', 'b stopped']);
    // The change to a waited behind them, and was dropped when b showed.
    clock.advanceTo(1_000);
    expect(shown).toHaveLength(2);
  });

  it('passes nothing for a value that shows nothing new, and cancels what waited', () => {
    const clock = new ManualScheduler();
    const { pacer, ns } = paced(clock);
    pacer.offer({ path: 'a', phase: 'running', n: 0 });
    pacer.offer({ path: 'a', phase: 'running', n: 1 });
    expect(clock.pendingTimers()).toBe(1);
    pacer.offer({ path: 'a', phase: 'running', n: 0 });
    expect(clock.pendingTimers()).toBe(0);
    clock.advanceTo(1_000);
    expect(ns()).toEqual([]);
  });

  it('shows nothing once closed', () => {
    const clock = new ManualScheduler();
    const { pacer, ns } = paced(clock);
    pacer.offer({ path: 'a', phase: 'running', n: 1 });
    pacer.close();
    pacer.offer({ path: 'b', phase: 'running', n: 2 });
    clock.advanceTo(1_000);
    expect(ns()).toEqual([]);
  });

  it("paces a busy actor's view from the store, and shows its last view once the system pauses", async () => {
    const kit = createTestKit();
    const counter = actor<number, number>({ initial: 0, receive: (n, m) => n + m });
    const ref = kit.system.spawn(counter, 'counter');
    await kit.settle();
    const store = createStore();
    const source = backstage(kit.system);
    source.connect((frame) => {
      store.apply(frame);
    });
    const view = (): ActorView | undefined =>
      store.view().actors.find((a) => a.path === '/user/counter');
    // The page's clock: an animation frame every 16 ms, each offering the store's view.
    const page = new ManualScheduler();
    const shown: (ActorView | undefined)[] = [];
    const pacer = createPacer(view(), {
      intervalMs: PANEL_MS,
      clock: page,
      key: (a) => `${a?.path ?? ''} ${a?.phase ?? ''}`,
      same: (a, b) => a === b,
      show: (a) => shown.push(a),
    });
    let offered = 0;
    for (let frame = 0; frame < 125; frame++) {
      for (let i = 0; i < 5; i++) ref.tell(1);
      await kit.settle();
      page.advanceTo(page.now() + 16);
      const latest = view();
      if (latest !== shown.at(-1)) offered++;
      pacer.offer(latest);
    }
    // Two seconds of frames that each changed it: eight redraws, not 125.
    expect(offered).toBe(125);
    expect(shown).toHaveLength(8);
    // The system pauses, and its last view shows once the interval is up.
    page.advanceTo(page.now() + PANEL_MS);
    expect(shown).toHaveLength(9);
    expect(shown.at(-1)).toBe(view());
    // Its last message, handled.
    expect(shown.at(-1)?.messages.at(-1)).toMatchObject({ message: 1, outcome: 'processed' });
    pacer.close();
    source.close();
    await kit.shutdown();
  });
});
