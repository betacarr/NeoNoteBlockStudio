import { readFile, writeFile, stat, mkdir, open, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { BankInfo } from '../src/agent/protocol';
export const defaultBank = {
  name: 'GeneralUser GS 2.0.3',
  sha256: '9575028c7a1f589f5770fccc8cff2734566af40cd26ed836944e9a5152688cfe',
  bytes: 32319396,
  url: 'https://raw.githubusercontent.com/mrbumpy409/GeneralUser-GS/684543d5e5efaef08d02be50dcda8d552478fa60/GeneralUser-GS.sf2',
};
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
interface Entry extends BankInfo {
  file: string;
}
export class SoundfontLibrary {
  constructor(private directory: string) {}
  private get manifest() {
    return path.join(this.directory, 'library.json');
  }
  private async entries(): Promise<Entry[]> {
    try {
      return JSON.parse(await readFile(this.manifest, 'utf8'));
    } catch (e) {
      if (e instanceof SyntaxError || (e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw e;
    }
  }
  async list(): Promise<BankInfo[]> {
    return (await this.entries()).map(({ id, name, sha256 }) => ({ id, name, sha256 }));
  }
  async read(id: string) {
    const entry = (await this.entries()).find((b) => b.id === id);
    if (!entry) throw Error('请在设置中登记此音色库');
    const bytes = await this.file(entry.file);
    if (digest(bytes) !== entry.sha256) throw Error('音色库文件已更改，请重新登记');
    return bytes;
  }
  private async file(file: string) {
    const info = await stat(file);
    if (!info.isFile() || info.size > 256 * 1024 ** 2 || !info.size) throw Error('音色库上限为 256 MiB');
    const bytes = await readFile(file);
    if (bytes.toString('ascii', 0, 4) !== 'RIFF' || !['sfbk', 'DLS '].includes(bytes.toString('ascii', 8, 12)))
      throw Error('请选择 SF2、SF3 或 DLS 音色库');
    return bytes;
  }
  private serial: Promise<unknown> = Promise.resolve();
  async add(file: string, name = path.basename(file)) {
    const id = digest(await this.file(file));
    return this.register(file, { id, name, sha256: id });
  }
  private async register(file: string, info: BankInfo) {
    const save = this.serial.then(async () => {
      const entries = await this.entries();
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      const temp = this.manifest + '.' + randomUUID();
      try {
        await writeFile(temp, JSON.stringify([{ ...info, file }, ...entries.filter((b) => b.id !== info.id)]), {
          mode: 0o600,
          flag: 'wx',
        });
        await rename(temp, this.manifest);
      } finally {
        await unlink(temp).catch(() => {});
      }
    });
    this.serial = save.catch(() => {});
    await save;
    return info;
  }
  private downloading?: Promise<BankInfo>;
  download() {
    this.downloading ??= this.downloadDefault().finally(() => { this.downloading = undefined; });
    return this.downloading;
  }
  private async downloadDefault() {
    const abort = new AbortController();
    const file = path.join(this.directory, 'GeneralUser-GS.sf2');
    const temp = file + '.' + randomUUID();
    try {
      const response = await fetch(defaultBank.url, { signal: AbortSignal.any([abort.signal, AbortSignal.timeout(120000)]) });
      if (!response.ok || !response.body) throw Error('默认 GM 音色下载失败 ' + response.status);
      if (new URL(response.url).protocol !== 'https:') throw Error('默认 GM 音色下载仅允许 HTTPS');
      const reader = response.body.getReader(), hash = createHash('sha256');
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      const output = await open(temp, 'wx', 0o600);
      let bytes = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > defaultBank.bytes) {
            abort.abort();
            throw Error('默认 GM 音色超过预期下载大小');
          }
          hash.update(value);
          await output.writeFile(value);
        }
      } finally {
        await output.close();
      }
      if (bytes !== defaultBank.bytes || hash.digest('hex') !== defaultBank.sha256) throw Error('默认 GM 音色校验失败');
      await rename(temp, file);
      return await this.register(file, { id: defaultBank.sha256, name: defaultBank.name, sha256: defaultBank.sha256 });
    } catch (error) {
      abort.abort();
      throw error;
    } finally {
      await unlink(temp).catch(() => {});
    }
  }
}
