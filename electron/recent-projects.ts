import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { RecentProject } from '../src/core/types';

const projectFile = (value: unknown): value is string => typeof value === 'string' && path.isAbsolute(value) && /\.(nbsx|mid|midi|nbs|flp)$/i.test(value);
const key = (value: string) => process.platform === 'win32' ? path.normalize(value).toLowerCase() : path.normalize(value);

export class RecentProjects {
  private pending: Promise<unknown> = Promise.resolve();
  constructor(private readonly file: string) {}

  private async read(): Promise<RecentProject[]> {
    try {
      const data: unknown = JSON.parse(await readFile(this.file, 'utf8'));
      return Array.isArray(data) ? data.filter(entry => projectFile(entry?.path) && Number.isFinite(entry.openedAt)).slice(0, 20) : [];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) return [];
      throw error;
    }
  }

  async list() { await this.pending; return this.read(); }

  update(filename: string, remember: boolean) {
    if (!projectFile(filename)) return Promise.reject(new Error('无效的工程文件。'));
    const task = this.pending.then(async () => {
      const rest = (await this.read()).filter(entry => key(entry.path) !== key(filename));
      const entries = remember ? [{ path: filename, openedAt: Date.now() }, ...rest].slice(0, 20) : rest;
      await writeFile(this.file + '.tmp', JSON.stringify(entries), 'utf8');
      await rename(this.file + '.tmp', this.file);
      return entries;
    });
    this.pending = task.catch(() => {});
    return task;
  }
}
