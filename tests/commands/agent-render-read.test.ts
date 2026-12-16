import { once, EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { BrowserWindow } from 'electron';
import { expect, it, vi } from 'vitest';
import { registerAgent } from '../../electron/agent-ipc';
import type { BridgeActivity, Reply } from '../../src/agent/protocol';

vi.mock('electron', () => ({ dialog: {} }));

it('enforces the inline render limit and drains subsequent replies in order after a large response', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'neonbs-render-read-'));
  const events = new EventEmitter();
  const handlers = new Map<string, (...args: any[]) => Promise<unknown>>();
  const agent = registerAgent({
    profile: directory,
    window: () => ({
      isDestroyed: () => false,
      webContents: { isDestroyed: () => false, send: (name: string, ...args: unknown[]) => events.emit(name, ...args) },
    }) as unknown as BrowserWindow,
    files: new Set(),
    handle: (name, handler) => handlers.set(name, handler),
    save: async () => {},
    sidecar: async () => {},
    registerSaved: async () => {},
  });
  const endpoint = join(directory, 'agent-endpoint.json');
  try {
    await handlers.get('agent:project')!('session', 'project');
    await handlers.get('agent:enable')!(true);
    const { address, token } = JSON.parse(await readFile(endpoint, 'utf8'));
    const socket = createConnection(address);
    const input = createInterface({ input: socket });
    const lines = input[Symbol.asyncIterator]();
    const read = async (): Promise<Reply> => {
      const line = await lines.next();
      if (line.done) throw Error('Agent closed the connection before replying');
      return JSON.parse(line.value);
    };
    const send = (...requests: unknown[]) => socket.write(requests.map((request) => JSON.stringify(request) + '\n').join(''));
    await once(socket, 'connect');
    send({ token, id: 0 });
    expect(await read()).toMatchObject({ result: { control: true } });

    async function render(id: number, bytes: Uint8Array) {
      const forwarded = once(events, 'agent:request');
      send({ jsonrpc: '2.0', id, method: 'execute', params: { sessionId: 'session', cmd: 'render.audio', args: { format: 'wav' } } });
      const [ticket] = await forwarded;
      const output = await handlers.get('agent:output')!(ticket, undefined, `test-${id}.wav`, bytes) as { path: string; uri: string };
      await handlers.get('agent:reply')!(ticket, { jsonrpc: '2.0', id, result: output });
      expect(await read()).toMatchObject({ id, result: output });
      return output;
    }

    const limit = 16 * 1024 ** 2;
    const bytes = new Uint8Array(new ArrayBuffer(limit + 2), 1, limit);
    bytes[0] = 0x31;
    bytes[limit - 1] = 0xf1;
    const inline = await render(1, bytes);
    const oversized = await render(2, new Uint8Array(limit + 1));
    expect((await stat(oversized.path)).size).toBe(limit + 1);

    input.pause();
    const activity = new Promise<BridgeActivity>((resolve) => {
      const observed = (event: BridgeActivity) => {
        if (event.request.id !== 4) return;
        events.off('agent:activity', observed);
        resolve(event);
      };
      events.on('agent:activity', observed);
    });
    const request = (id: number, uri: string) => ({ jsonrpc: '2.0', id, method: 'query', params: {
      sessionId: 'session', cmd: 'render.read', args: { uri },
    } });
    send(request(3, inline.uri), request(4, oversized.uri));
    const limitError = await activity;
    expect(limitError.reply).toMatchObject({ error: { data: { code: 'LIMIT_EXCEEDED' } } });
    const message = limitError.reply.error!.message;
    for (const term of ['16 MiB', 'mp3', 'ogg', '缩短', 'path']) expect(message).toContain(term);

    input.resume();
    const largeReply = await read();
    expect(largeReply).toMatchObject({ id: 3, result: { mimeType: 'audio/wav' } });
    const decoded = Buffer.from(largeReply.result!.data as string, 'base64');
    expect(decoded.length).toBe(limit);
    expect([decoded[0], decoded[limit - 1]]).toEqual([0x31, 0xf1]);
    expect(await read()).toMatchObject({ id: 4, error: { data: { code: 'LIMIT_EXCEEDED' } } });
    socket.destroy();
  } finally {
    await agent.setEnabled(false);
    await expect(stat(endpoint)).rejects.toMatchObject({ code: 'ENOENT' });
    await rm(directory, { recursive: true, force: true });
  }
}, 15_000);

it('discards queued renderer enables when the window reloads or closes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'neonbs-agent-reload-'));
  const handlers = new Map<string, (...args: any[]) => Promise<unknown>>();
  const agent = registerAgent({
    profile: directory,
    window: () => undefined,
    files: new Set(),
    handle: (name, handler) => handlers.set(name, handler),
    save: async () => {},
    sidecar: async () => {},
    registerSaved: async () => {},
  });
  try {
    const enabling = handlers.get('agent:enable')!(true);
    await Promise.all([
      expect(enabling).rejects.toThrow('编辑器已关闭'),
      agent.setEnabled(false),
    ]);
    await expect(stat(join(directory, 'agent-endpoint.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(handlers.get('agent:enable')!(true)).resolves.toMatchObject({ enabled: true });
  } finally {
    await agent.setEnabled(false);
    await rm(directory, { recursive: true, force: true });
  }
});
