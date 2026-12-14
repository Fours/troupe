import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { RECORDS, recordUrl } from '../../demo/src/writeup/records.ts';

// Milestone 3, T8: every claim in the write-up links to a decision record. Record ids are a
// type, so a link to a missing record fails typecheck. These check the list against
// docs/decisions/, and the page's source for citations. e2e/writeup.spec.ts checks the rendered
// page's links.

const root = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url));
const read = (path: string) => readFileSync(root(path), 'utf8');

const RECORD_FILES = readdirSync(root('docs/decisions/'))
  .filter((f) => /^\d{4}-.+\.md$/.test(f))
  .map((f) => f.replace(/\.md$/, ''))
  .sort();

const WRITEUP = read('demo/src/writeup/WriteUp.tsx');
const cited = (source: string) => [...source.matchAll(/<Record id="(\d{4})"/g)].map((m) => m[1]);

describe("the write-up's record links", () => {
  it('list exactly the records in docs/decisions/', () => {
    expect(Object.values(RECORDS).sort()).toEqual(RECORD_FILES);
  });

  it('key each record by its number', () => {
    for (const [id, slug] of Object.entries(RECORDS)) expect(slug.startsWith(`${id}-`)).toBe(true);
  });

  it('point at the record on GitHub', () => {
    expect(recordUrl('0007')).toBe(
      'https://github.com/Fours/troupe/blob/main/docs/decisions/0007-microtask-wake-macrotask-yield.md',
    );
  });

  it('cite every record somewhere in the page', () => {
    expect([...new Set(cited(WRITEUP))].sort()).toEqual(Object.keys(RECORDS).sort());
  });

  it('cite at least one record in every section', () => {
    const sections = WRITEUP.split('<section id="').slice(1);
    const listed = [...WRITEUP.matchAll(/^ {2}\['([a-z-]+)', '/gm)].map((m) => m[1]);
    expect(sections.map((s) => s.slice(0, s.indexOf('"')))).toEqual(listed);
    expect(listed).toHaveLength(11);
    for (const section of sections) {
      const body = section.slice(0, section.indexOf('</section>'));
      expect(cited(body), `section ${body.slice(0, body.indexOf('"'))}`).not.toEqual([]);
    }
  });

  // Milestone 5, T8: the Rehearsal section cites the records Rehearsal made, 0033 on, and every
  // record the hunt added. 0039 comes with 1.0, in T9. 0045, Backstage for a page to embed, made
  // alongside milestone 5 for Steadfast, is told where Backstage is, in the browser section.
  // Milestone 6's hardening comes after 1.0, in What's next, and so does the test of a cluster on
  // two versions, its stretch goal. 0052, a leaving region's farewell, and 0053, the handoff
  // message, are told with leaving, in the cluster section, and 0054, a cluster naming its
  // system, with sharding there. 0056, settle's cap, is told with piped work, in the ask section.
  // 0058, a cheaper Backstage under a busy system, is still proposed, so it's in What's next.
  const ELSEWHERE: Readonly<Record<string, string>> = {
    '0045': 'browser',
    '0046': 'next',
    '0047': 'next',
    '0048': 'next',
    '0051': 'next',
    '0052': 'cluster',
    '0053': 'cluster',
    '0054': 'cluster',
    '0056': 'ask',
    '0058': 'next',
  };
  it('cite every record from 0033 on in the Rehearsal section', () => {
    const section = (id: string) => {
      const start = WRITEUP.indexOf(`<section id="${id}"`);
      return WRITEUP.slice(start, WRITEUP.indexOf('</section>', start));
    };
    const body = section('rehearsal');
    for (const [record, id] of Object.entries(ELSEWHERE)) {
      expect(cited(section(id)), record).toContain(record);
    }
    const later = Object.keys(RECORDS).filter((id) => Number(id) >= 33 && !(id in ELSEWHERE));
    expect(later).toContain('0043');
    expect([...new Set(cited(body))].filter((id) => Number(id) >= 33).sort()).toEqual(later);
  });
});

describe('links to the site', () => {
  const SITE = 'https://troupe.kylewillett.com/';
  const WRITEUP = `${SITE}how-it-works/`;

  it('the README links to the demo and the write-up', () => {
    const readme = read('README.md');
    expect(readme).toContain(`](${SITE})`);
    expect(readme).toContain(`](${WRITEUP})`);
  });

  it("docs/decisions/README.md says it's the public write-up, and links to it", () => {
    const readme = read('docs/decisions/README.md');
    expect(readme).toContain('public write-up');
    expect(readme).toContain(`](${WRITEUP})`);
  });

  it("package.json's homepage is the site, so the npm page links to it", () => {
    const pkg = JSON.parse(read('package.json')) as { homepage?: unknown };
    expect(pkg.homepage).toBe(SITE);
  });
});
