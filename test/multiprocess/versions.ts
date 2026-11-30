// The versions a multi-process test can run a process on (decision 0051): the current build,
// dist/, which examples/cluster/ resolves as the repo's own package, and 1.0.0 from npm, the
// oldest version of this major, installed as the dev dependency troupe-1.0.0.
//
// A process on 1.0.0 runs today's examples/cluster/ from a folder of its own outside the repo,
// with its own package.json, so `@kylewillett/troupe` can't resolve to the repo itself, and
// node_modules linking 1.0.0 and pg. The example must keep to 1.0.0's API, which AGENTS.md says.
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '../..');

/** The current build, or 1.0.0 from npm. */
export type Version = 'current' | '1.0.0';

/** Where a process on each version runs examples/cluster/ from. */
export interface Versions {
  readonly dir: (version: Version) => string;
  /** The version string each one's `up` line reports. */
  readonly reports: (version: Version) => string;
  /** Removes the folder for 1.0.0. */
  readonly remove: () => void;
}

/**
 * Builds the folder for 1.0.0, and checks that each version resolves the package it should.
 * Fails if the dev dependency isn't 1.0.0, so a wrong install can't pass as a mixed cluster.
 */
export function prepareVersions(): Versions {
  const installed = join(ROOT, 'node_modules/troupe-1.0.0');
  const old = packageVersion(installed);
  if (old !== '1.0.0') {
    throw new Error(`node_modules/troupe-1.0.0 is ${old}, not 1.0.0: run npm ci`);
  }
  const current = packageVersion(ROOT);

  const base = mkdtempSync(join(tmpdir(), 'troupe-versions-'));
  const dir = join(base, 'v1.0.0');
  mkdirSync(join(dir, 'node_modules/@kylewillett'), { recursive: true });
  writeJson(join(dir, 'package.json'), { name: 'festival-night-1.0.0', type: 'module' });
  symlinkSync(installed, join(dir, 'node_modules/@kylewillett/troupe'), 'dir');
  symlinkSync(join(ROOT, 'node_modules/pg'), join(dir, 'node_modules/pg'), 'dir');
  cpSync(join(ROOT, 'examples/cluster'), join(dir, 'examples/cluster'), { recursive: true });

  return {
    dir: (version) =>
      version === 'current' ? join(ROOT, 'examples/cluster') : join(dir, 'examples/cluster'),
    reports: (version) => (version === 'current' ? current : '1.0.0'),
    remove: () => {
      rmSync(base, { recursive: true, force: true });
    },
  };
}

function packageVersion(dir: string): string {
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { version: string };
  return pkg.version;
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}
