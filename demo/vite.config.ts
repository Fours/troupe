import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { REHEARSAL_FILES, loadRehearsalData } from './build/rehearsal-data.ts';
import { DATA_DIR, SOURCE_FILES, loadWriteupData } from './build/writeup-data.ts';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// The demo imports the package by name, pointed at this checkout's src/, so the site always runs
// the code beside it, never a published copy. The more specific entry points come first, since an
// alias matches by prefix.
const entry = (name: string, path: string) => ({ find: name, replacement: here(`../src/${path}`) });

// The write-up's charts are read from docs/decisions/data/ when the site builds (milestone 3, T8),
// so they can't drift from the records, and so are the /rehearsal/ page's recorded runs, drawn
// here so the page never ships the bugs that made them (milestone 5, T8). A missing source throws,
// which fails the build.
function recordedData(name: string, files: readonly string[], load: () => unknown): Plugin {
  const id = `virtual:${name}`;
  return {
    name,
    resolveId: (source) => (source === id ? `\0${id}` : undefined),
    load(resolved) {
      if (resolved !== `\0${id}`) return undefined;
      for (const file of files) this.addWatchFile(join(DATA_DIR, file));
      return `export default ${JSON.stringify(load())};`;
    },
  };
}

// The guide for agents, from the repo's root, where the package ships it too, served at the site's
// root as llms.txt's convention has it (milestone 6, T5): in the build, and on the dev server.
function llmsTxt(): Plugin {
  const source = here('../llms.txt');
  return {
    name: 'llms-txt',
    configureServer(server) {
      server.middlewares.use('/llms.txt', (_req, res) => {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end(readFileSync(source, 'utf8'));
      });
    },
    generateBundle() {
      this.addWatchFile(source);
      this.emitFile({ type: 'asset', fileName: 'llms.txt', source: readFileSync(source, 'utf8') });
    },
  };
}

// Four pages: the demo, the write-up at how-it-works/, which loads none of the demo, festival
// night at cluster/, which loads none of opening night's page, and Rehearsal at rehearsal/, whose
// runs happen in a worker of their own.
export default defineConfig({
  root: here('.'),
  // The logo, favicon and touch icon, served as they are at the site's root, where the README's
  // logo also points.
  publicDir: here('../brand'),
  plugins: [
    react(),
    recordedData('writeup-data', SOURCE_FILES, loadWriteupData),
    recordedData('rehearsal-data', REHEARSAL_FILES, loadRehearsalData),
    llmsTxt(),
  ],
  resolve: {
    alias: [
      entry('@kylewillett/troupe/testkit', 'testkit/index.ts'),
      entry('@kylewillett/troupe/persistence', 'persistence/index.ts'),
      // Backstage's UI is built from backstage/src/, not src/ (decision 0045).
      { find: '@kylewillett/troupe/backstage/ui', replacement: here('../backstage/src/mount.tsx') },
      entry('@kylewillett/troupe/backstage', 'backstage/index.ts'),
      entry('@kylewillett/troupe/cluster', 'cluster/index.ts'),
      entry('@kylewillett/troupe/rehearsal', 'rehearsal/index.ts'),
      entry('@kylewillett/troupe', 'index.ts'),
    ],
  },
  // The /rehearsal/ page's worker imports the package, so it's split into chunks as the pages are,
  // which takes ES modules.
  worker: { format: 'es' },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rolldownOptions: {
      input: {
        demo: here('index.html'),
        howItWorks: here('how-it-works/index.html'),
        cluster: here('cluster/index.html'),
        rehearsal: here('rehearsal/index.html'),
      },
      // Named chunks, so the build says what each one is: posthog-js on its own, loaded only when
      // the page is idle (demo/src/site/browser-analytics.ts), what every page shares, and what
      // the two live pages share: the package's core, Backstage and the parts of opening night's
      // domain festival night reuses, which the write-up never loads. The cluster's code stays in
      // festival night's own chunk. Grouping puts rolldown's runtime in a chunk of its own, a few
      // hundred bytes, preloaded.
      output: {
        codeSplitting: {
          groups: [
            { name: 'posthog', test: /node_modules[\\/]posthog-js[\\/]/ },
            {
              name: 'site',
              test: /node_modules[\\/](react|react-dom|scheduler)[\\/]|src[\\/]site[\\/]|modulepreload-polyfill/,
            },
            {
              name: 'stage',
              test: /troupe[\\/]src[\\/](?!cluster[\\/])|backstage[\\/]src[\\/]|demo[\\/]src[\\/](domain[\\/](clock|crowd|shows|sales-board)\.ts|yield\.ts|Backstage\.tsx)/,
            },
          ],
        },
      },
    },
  },
  server: {
    // src/ is outside the demo's root.
    fs: { allow: [here('..')] },
  },
});
