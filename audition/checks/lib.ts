// What every check shares. A check is a module with `entry`, the file of the solution it imports,
// and `check(solution)`, which throws an AssertionError when the solution's behaviour is wrong.
// Checks use only node:assert and the package, so a run's folder needs nothing else to run them.
import assert from 'node:assert/strict';

/** A solution: the module a task asked for, as imported. */
export type Solution = Readonly<Record<string, unknown>>;

/** A check: the file it imports from the run's folder, and the test of its behaviour. */
export interface Check {
  readonly entry: string;
  check(solution: Solution): Promise<void>;
}

/** The export `name`, which must be a function. Its caller says what type it should have. */
export function fn(solution: Solution, name: string): unknown {
  const value = solution[name];
  assert.equal(typeof value, 'function', `the solution must export a function \`${name}\``);
  return value;
}

/** The export `name`, which must be an object. Its caller says what type it should have. */
export function obj(solution: Solution, name: string): unknown {
  const value = solution[name];
  assert.ok(
    typeof value === 'object' && value !== null,
    `the solution must export an object \`${name}\``,
  );
  return value;
}

/**
 * Settles `promise` while `advance` moves virtual time forward in steps, for a call that needs time
 * to pass, such as an ask between nodes. Fails if it hasn't settled after `withinMs`.
 */
export async function whileAdvancing<T>(
  promise: Promise<T>,
  advance: (ms: number) => Promise<void>,
  what: string,
  withinMs = 30_000,
  stepMs = 100,
): Promise<T> {
  const state = { settled: false };
  const watched = promise.finally(() => {
    state.settled = true;
  });
  // Rejections are seen through `watched`, below. This keeps an early one from being unhandled.
  watched.catch(() => undefined);
  for (let waited = 0; !state.settled && waited < withinMs; waited += stepMs) await advance(stepMs);
  // A few real turns, for a promise that settles a microtask or two after the last step.
  for (let i = 0; !state.settled && i < 10; i++) await new Promise((r) => setTimeout(r, 0));
  assert.ok(state.settled, `${what} didn't settle within ${String(withinMs)} ms of virtual time`);
  return watched;
}
