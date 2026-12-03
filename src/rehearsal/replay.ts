// The replay line (milestone 5, T6): one printable string that replays a run exactly, since a run
// is a pure function of its seed and plan (decision 0034). It's base64url JSON, written here with
// no runtime global, so it reads the same in every runtime (0004): the seed, the network mode,
// the plan, where the run was cut short, the bug planted if there was one, the violation the
// run found, so a replay can say whether it reproduced, the scenario's version if it gave one
// (decision 0055), and the package's version, since a seed's plan and history are promised only
// within one (decision 0039).

import { describe } from '../checks.js';
import type { Plant } from '../internal.js';
import { VERSION } from '../version.js';
import type { NetworkMode } from './network.js';
import type { FaultPlan } from './plan.js';

/** What a replay line holds. */
export interface ReplayLine {
  readonly seed: number;
  readonly mode: NetworkMode;
  readonly plan: FaultPlan;
  /** Where the run was cut short, if it was. */
  readonly untilMs?: number;
  /** The bug planted on the run's nodes, for the package's own tests and script. */
  readonly plant?: Plant;
  /** The violation the run found, which a replay must find again. None for a run that passed. */
  readonly violation?: { readonly invariant: string; readonly message: string };
  /**
   * The version of the code under test, as its scenario's `version` gave it, so a line from
   * another version of a library built on Troupe says so (decision 0055). None when the scenario
   * gave none.
   */
  readonly scenarioVersion?: string;
  /**
   * The package version that recorded it. Lines from before 1.0 have none. Encoding always
   * writes this version's.
   */
  readonly version?: string;
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const KEYS = new Set([
  'seed',
  'mode',
  'plan',
  'untilMs',
  'plant',
  'violation',
  'scenarioVersion',
  'version',
]);

/** `line` as a replay line: seed first, as it prints, and this package's version last. */
export function encodeReplay(line: ReplayLine): string {
  const ordered: Record<string, unknown> = { seed: line.seed, mode: line.mode, plan: line.plan };
  if (line.untilMs !== undefined) ordered.untilMs = line.untilMs;
  if (line.plant !== undefined) ordered.plant = line.plant;
  if (line.violation !== undefined) {
    ordered.violation = { invariant: line.violation.invariant, message: line.violation.message };
  }
  if (line.scenarioVersion !== undefined) ordered.scenarioVersion = line.scenarioVersion;
  ordered.version = VERSION;
  // Escaped to ASCII, so each character is one byte and the encoding needs no UTF-8 step.
  const json = JSON.stringify(ordered).replace(
    /[\u007f-￿]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
  return toBase64Url(json);
}

/**
 * The replay line `text` holds. Its plan is checked when it's run, against the scenario.
 * @throws TypeError for anything that isn't a replay line.
 */
export function decodeReplay(text: unknown): ReplayLine {
  // Checked in the order a line holds its keys, so a line with two bad ones names the first.
  const r = parseLine(text);
  return { ...checkRequired(r), ...checkOptional(r) };
}

// The object a line decodes to, with no key a line can't have.
function parseLine(text: unknown): Record<string, unknown> {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]+$/.test(text)) {
    throw new TypeError(`replay: not a replay line, got ${describe(text)}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(fromBase64Url(text));
  } catch {
    throw new TypeError('replay: not a replay line: it does not decode to JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new TypeError('replay: not a replay line: it does not decode to an object');
  }
  const r = raw as Record<string, unknown>;
  for (const key of Object.keys(r)) {
    if (!KEYS.has(key)) throw new TypeError(`replay: unknown key ${key} in the line`);
  }
  return r;
}

function checkRequired(r: Record<string, unknown>): Pick<ReplayLine, 'seed' | 'mode' | 'plan'> {
  if (typeof r.seed !== 'number' || !Number.isSafeInteger(r.seed)) {
    throw new TypeError(`replay: the line's seed must be a safe integer, got ${describe(r.seed)}`);
  }
  if (r.mode !== 'contract' && r.mode !== 'chaos') {
    throw new TypeError(
      `replay: the line's mode must be contract or chaos, got ${describe(r.mode)}`,
    );
  }
  if (!Array.isArray(r.plan)) {
    throw new TypeError(`replay: the line's plan must be a list, got ${describe(r.plan)}`);
  }
  return { seed: r.seed, mode: r.mode, plan: r.plan as FaultPlan };
}

function checkOptional(
  r: Record<string, unknown>,
): Pick<ReplayLine, 'untilMs' | 'plant' | 'violation' | 'scenarioVersion' | 'version'> {
  const { untilMs, plant, scenarioVersion, version } = r;
  if (untilMs !== undefined && (typeof untilMs !== 'number' || !Number.isSafeInteger(untilMs))) {
    throw new TypeError(`replay: the line's untilMs must be an integer, got ${describe(untilMs)}`);
  }
  if (plant !== undefined && typeof plant !== 'string') {
    throw new TypeError(`replay: the line's plant must be a name, got ${describe(plant)}`);
  }
  const violation = checkViolation(r.violation);
  if (scenarioVersion !== undefined && typeof scenarioVersion !== 'string') {
    throw new TypeError(
      `replay: the line's scenarioVersion must be a string, got ${describe(scenarioVersion)}`,
    );
  }
  if (version !== undefined && typeof version !== 'string') {
    throw new TypeError(`replay: the line's version must be a string, got ${describe(version)}`);
  }
  return {
    ...(untilMs === undefined ? {} : { untilMs }),
    ...(plant === undefined ? {} : { plant: plant as Plant }),
    ...(violation === undefined ? {} : { violation }),
    ...(scenarioVersion === undefined ? {} : { scenarioVersion }),
    ...(version === undefined ? {} : { version }),
  };
}

function checkViolation(v: unknown): ReplayLine['violation'] {
  if (v === undefined) return undefined;
  if (
    typeof v !== 'object' ||
    v === null ||
    !('invariant' in v && typeof v.invariant === 'string') ||
    !('message' in v && typeof v.message === 'string')
  ) {
    throw new TypeError("replay: the line's violation must have an invariant and a message");
  }
  return { invariant: v.invariant, message: v.message };
}

// Base64url with no padding, over a string whose characters are all below 256.
function toBase64Url(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i += 3) {
    const a = text.charCodeAt(i);
    const b = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
    const c = i + 2 < text.length ? text.charCodeAt(i + 2) : 0;
    const n = (a << 16) | (b << 8) | c;
    out += ALPHABET.charAt((n >> 18) & 63) + ALPHABET.charAt((n >> 12) & 63);
    if (i + 1 < text.length) out += ALPHABET.charAt((n >> 6) & 63);
    if (i + 2 < text.length) out += ALPHABET.charAt(n & 63);
  }
  return out;
}

function fromBase64Url(text: string): string {
  if (text.length % 4 === 1) throw new TypeError('not base64url');
  let out = '';
  for (let i = 0; i < text.length; i += 4) {
    const chunk = text.slice(i, i + 4);
    let n = 0;
    for (let j = 0; j < 4; j++) {
      const k = j < chunk.length ? ALPHABET.indexOf(chunk.charAt(j)) : 0;
      n = (n << 6) | k;
    }
    out += String.fromCharCode((n >> 16) & 255);
    if (chunk.length > 2) out += String.fromCharCode((n >> 8) & 255);
    if (chunk.length > 3) out += String.fromCharCode(n & 255);
  }
  return out;
}
