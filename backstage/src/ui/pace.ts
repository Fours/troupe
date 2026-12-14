// Pacing what a panel shows (decision 0058). The store's view changes every animation frame while
// a system is busy, and a table redrawn 60 times a second is no easier to read than one redrawn 4
// times, but it costs 15 times as much. A pacer passes a value on at most once an interval while
// it keeps changing, with a trailing one so the last change always shows, and passes a new key,
// such as a new selection, at once. No React here, so the store's tests can drive it on a
// ManualScheduler.

/** What a pacer reads time from and waits on: real time in a page. */
export interface PaceClock {
  now(): number;
  /** Calls `fn` after `ms`, unless the function it returns is called first. */
  setTimer(fn: () => void, ms: number): () => void;
}

/** Real time, for the page. */
export const realClock: PaceClock = {
  now: () => performance.now(),
  setTimer(fn, ms) {
    const timer = setTimeout(fn, ms);
    return () => {
      clearTimeout(timer);
    };
  },
};

/** How often the selected actor's panels redraw at most while it changes, in ms. */
export const PANEL_MS = 250;

export interface PacerOptions<T> {
  /** At most one value passes on per interval, in ms, while the values keep changing. */
  readonly intervalMs: number;
  readonly clock: PaceClock;
  /** Values with different keys are different things, and the new one passes on at once. */
  readonly key: (value: T) => string;
  /** Whether two values with the same key show the same thing, so the second needn't pass. */
  readonly same: (a: T, b: T) => boolean;
  /** Called with each value that passes on. */
  readonly show: (value: T) => void;
}

export interface Pacer<T> {
  /** The latest value. It passes on now, later, or not at all if it shows nothing new. */
  offer(value: T): void;
  /** Cancels a trailing value, for good. */
  close(): void;
}

/** A pacer that has shown `initial`. */
export function createPacer<T>(initial: T, opts: PacerOptions<T>): Pacer<T> {
  const { intervalMs, clock, key, same, show } = opts;
  let shown = initial;
  let shownAt = clock.now();
  let latest = initial;
  let cancel: (() => void) | undefined;
  let closed = false;

  const pass = (value: T): void => {
    cancel?.();
    cancel = undefined;
    shown = value;
    shownAt = clock.now();
    show(value);
  };

  return {
    offer(value) {
      if (closed) return;
      latest = value;
      if (key(value) !== key(shown)) {
        pass(value);
        return;
      }
      if (same(value, shown)) {
        // Back to what's shown: nothing waits to be shown.
        cancel?.();
        cancel = undefined;
        return;
      }
      const wait = shownAt + intervalMs - clock.now();
      if (wait <= 0) {
        pass(value);
        return;
      }
      cancel ??= clock.setTimer(() => {
        cancel = undefined;
        pass(latest);
      }, wait);
    },
    close() {
      closed = true;
      cancel?.();
      cancel = undefined;
    },
  };
}
