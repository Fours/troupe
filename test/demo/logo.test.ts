import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LOGO_HEIGHT, LOGO_WIDTH, WORDMARK_PATH } from '../../demo/src/site/logo-paths.ts';

const root = new URL('../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');

// The logo lives in brand/, and two pages carry copies: the site bar draws the wordmark inline,
// and Backstage's standalone page inlines the favicon so the package ships no image file.
describe('the logo', () => {
  it('draws the site bar’s wordmark as brand/ does', () => {
    for (const file of ['brand/troupe-logo.svg', 'brand/troupe-logo-dark.svg']) {
      const svg = read(file);
      expect(svg).toContain(`d="${WORDMARK_PATH}"`);
      expect(svg).toContain(`viewBox="0 0 ${String(LOGO_WIDTH)} ${String(LOGO_HEIGHT)}"`);
    }
  });

  it('inlines brand/favicon.svg in Backstage’s page', () => {
    const html = read('backstage/index.html');
    const href = /href="data:image\/svg\+xml,([^"]+)"/.exec(html)?.[1];
    expect(href).toBeDefined();
    expect(decodeURIComponent(href ?? '').replaceAll("'", '"')).toBe(
      read('brand/favicon.svg').trim(),
    );
  });

  it('links every page of the site to the favicon', () => {
    for (const page of ['', 'cluster/', 'rehearsal/', 'how-it-works/']) {
      expect(read(`demo/${page}index.html`)).toContain(
        '<link rel="icon" href="/favicon.svg" type="image/svg+xml" />',
      );
    }
  });
});
