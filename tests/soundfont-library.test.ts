import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defaultBank, SoundfontLibrary } from '../electron/soundfont-library';

const originalBank = { ...defaultBank };
const bytes = Buffer.from('RIFF0000sfbk', 'ascii');
const sha256 = createHash('sha256').update(bytes).digest('hex');
let directory: string;
let library: SoundfontLibrary;

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'neonbs-sf-test-'));
  library = new SoundfontLibrary(directory);
  Object.assign(defaultBank, { bytes: bytes.length, sha256 });
});

afterEach(async () => {
  Object.assign(defaultBank, originalBank);
  vi.unstubAllGlobals();
  await rm(directory, { recursive: true, force: true });
});

function streamResponse(url = 'https://example.test/bank.sf2') {
  const response = new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes.subarray(0, 4));
      controller.enqueue(bytes.subarray(4));
      controller.close();
    },
  }));
  Object.defineProperty(response, 'url', { value: url });
  return response;
}

it('shares concurrent downloads and registers the verified streamed bank', async () => {
  const response = streamResponse(), fetch = vi.fn(async () => response);
  const readWholeBody = vi.spyOn(response, 'arrayBuffer');
  vi.stubGlobal('fetch', fetch);
  const first = library.download(), second = library.download();
  expect(second).toBe(first);
  const info = await first;
  expect(info).toEqual({ id: sha256, name: defaultBank.name, sha256 });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(readWholeBody).not.toHaveBeenCalled();
  expect(await library.read(info.id)).toEqual(bytes);
  expect(await library.list()).toEqual([info]);
});

it('aborts immediately on an oversized stream and can retry after failure', async () => {
  const response = streamResponse();
  const read = vi.fn().mockResolvedValueOnce({ done: false, value: bytes })
    .mockResolvedValueOnce({ done: false, value: Uint8Array.of(0) });
  vi.spyOn(response.body!, 'getReader').mockReturnValue({ read } as unknown as ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>>);
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(response).mockResolvedValueOnce(streamResponse());
  vi.stubGlobal('fetch', fetch);
  await expect(library.download()).rejects.toThrow('超过预期下载大小');
  expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(read).toHaveBeenCalledTimes(2);
  expect(await readdir(directory)).toEqual([]);
  await expect(library.download()).resolves.toMatchObject({ id: sha256 });
});

it('rejects a redirect ending on HTTP before reading the stream', async () => {
  const response = streamResponse('http://example.test/bank.sf2');
  const getReader = vi.spyOn(response.body!, 'getReader');
  vi.stubGlobal('fetch', vi.fn(async () => response));
  await expect(library.download()).rejects.toThrow('仅允许 HTTPS');
  expect(getReader).not.toHaveBeenCalled();
  expect(await readdir(directory)).toEqual([]);
});

it('treats an invalid JSON manifest as empty and can register a new bank', async () => {
  const file = path.join(directory, 'test-bank.sf2');
  await writeFile(path.join(directory, 'library.json'), '{');
  await writeFile(file, bytes);
  expect(await library.list()).toEqual([]);
  const info = await library.add(file);
  expect(await library.list()).toEqual([info]);
});
