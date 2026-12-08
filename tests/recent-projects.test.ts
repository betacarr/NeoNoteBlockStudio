import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { RecentProjects } from '../electron/recent-projects';

let root: string;
afterEach(async () => { if (root) await rm(root, { recursive: true, force: true }); });

it('persists the latest 20 paths in order across concurrent opens and restarts', async () => {
  root = await mkdtemp(path.join(tmpdir(), 'neonbs-recents-'));
  const db = path.join(root, 'recent.json'), recents = new RecentProjects(db);
  const files = Array.from({ length: 23 }, (_, i) => path.join(root, String(i), 'song.nbsx'));
  await Promise.all(files.map(file => recents.update(file, true)));
  expect((await recents.list()).map(entry => entry.path)).toEqual(files.slice(-20).reverse());
  await recents.update(files[8], true);
  await recents.update(files[22], false);
  const entries = await new RecentProjects(db).list();
  expect(entries[0].path).toBe(files[8]);
  expect(entries.filter(entry => entry.path === files[8])).toHaveLength(1);
  expect(entries.some(entry => entry.path === files[22])).toBe(false);
  expect(entries).toHaveLength(19);
});
