import { build } from 'esbuild';
import path from 'node:path';
import { readFile, readdir, writeFile } from 'node:fs/promises';

async function bundle(name) {
  const directory = 'tools/neonbs-' + name + '/dist';
  const result = await build({
    entryPoints: ['tools/neonbs-' + name + '/index.ts'],
    outfile: directory + '/index.mjs',
    bundle: true,
    metafile: true,
    platform: 'node',
    target: 'node24',
    format: 'esm',
    banner: {
      js: '#!/usr/bin/env node\nimport { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
    },
  });
  const packages = new Set();
  for (const input of Object.keys(result.metafile.inputs)) {
    const directory = input.match(/^(.*\bnode_modules\/(?:@[^/]+\/)?[^/]+)/)?.[1];
    if (directory) packages.add(directory);
  }
  const notices = [];
  for (const directory of [...packages].sort()) {
    const metadata = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8'));
    const licenses = (await readdir(directory)).filter((f) => /^(licen[cs]e|copying|notice)(\..+)?$/i.test(f));
    if (!licenses.length) throw new Error('Missing dependency license for ' + metadata.name);
    const texts = await Promise.all(licenses.map((file) => readFile(path.join(directory, file), 'utf8')));
    notices.push(metadata.name + ' ' + metadata.version + '\n' + texts.join('\n'));
  }
  await writeFile(path.join(directory, 'THIRD_PARTY_LICENSES.txt'), notices.join('\n\n'));
}
await Promise.all(['cli', 'mcp'].map(bundle));
