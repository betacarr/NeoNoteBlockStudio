// Remove this compatibility patch when node-gyp supports tar 8 natively.
// node-gyp 12 ends pipeline() with a tar 7 Writable. tar 8 instead consumes
// the async iterable supplied to a pipeline destination function.
import { createHash } from 'node:crypto';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';

const root = await realpath('node_modules');
const target = path.join(root, 'node-gyp/lib/install.js');
const local = createRequire(target);
const digest = text => createHash('sha256').update(text).digest('hex');
const original = 'f0a0017fec48692a8eb8922b6eaff8d12f4a4eb1af4e42f23efa3e8797dff2c3';
const patched = 'b6d56587646ce257a0d10bd02c2d5c79f1264af536218b16eb6eba5442fc8efa';
if (await realpath(target) !== target || local('../package.json').version !== '12.4.0'
    || local('tar/package.json').version !== '8.1.5') {
  throw Error('Review the node-gyp/tar compatibility patch after changing build dependencies.');
}
const source = await readFile(target, 'utf8');
if (digest(source) !== patched) {
  const updated = source.replace('tar.extract({\n                strip:', 'async input => tar.extract({ input,\n                strip:');
  if (digest(source) !== original || digest(updated) !== patched) {
    throw Error('Unexpected node-gyp installer content. No changes made.');
  }
  await writeFile(target, updated);
  console.log('Adapted node-gyp 12.4.0 header downloads to tar 8.1.5.');
}
