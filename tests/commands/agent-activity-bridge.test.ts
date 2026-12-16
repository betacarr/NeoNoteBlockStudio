import { once, EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import os from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { expect, it, vi } from 'vitest';
import { AgentBridge, unixSocketPrefix } from '../../electron/agent-bridge';
import type { AgentRequestContext, BridgeActivity, Reply, Request } from '../../src/agent/protocol';
import { BridgeClient } from '../../tools/neonbs-mcp/bridge';

it('associates RPC activity with authenticated sockets and reports bridge rejections', async () => {
  const directory = await mkdtemp(join(os.tmpdir(), 'neonbs-agent-activity-'));
  const signal = new EventEmitter();
  const events: BridgeActivity[] = [];
  const bridge = new AgentBridge(directory, (ticket, request, context) => {
    signal.emit('request', ticket, request, context);
  }, () => {}, (event) => events.push(event));

  try {
    await bridge.setEnabled(true);
    const { address, token } = JSON.parse(await readFile(bridge.endpoint, 'utf8'));
    async function client() {
      const socket = createConnection(address);
      const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
      await once(socket, 'connect');
      const send = (payload: unknown) => socket.write(JSON.stringify(payload) + '\n');
      const read = async () => {
        const line = await lines.next();
        if (line.done) throw Error('Agent closed the connection before replying');
        return JSON.parse(line.value);
      };
      send({ token, id: 0 });
      return { send, read, control: (await read()).result.control };
    }
    const writer = await client(), reader = await client();
    expect(writer.control).toBe(true);
    expect(reader.control).toBe(false);
    const request = (id: number, method: Request['method'], cmd: string) => ({
      jsonrpc: '2.0', id, method, params: { cmd }, clientId: 'pretend-client',
    });
    const first = once(signal, 'request');
    writer.send(request(1, 'query', 'query.notes'));
    const [ticket, forwarded, context] = await first as [string, Request, AgentRequestContext];
    expect(context).toMatchObject({ ticket, clientId: expect.any(String), startedAt: expect.any(Number) });
    expect(context.clientId).not.toBe('pretend-client');
    expect(forwarded).not.toHaveProperty('clientId');
    expect(bridge.reply(ticket, { jsonrpc: '2.0', id: 999, result: { ok: true } })).toBe(true);
    expect(await writer.read()).toMatchObject({ id: 1, result: { ok: true } });

    writer.send(request(2, 'subscribe', ''));
    expect(await writer.read()).toMatchObject({ id: 2, result: { subscribed: true } });
    expect(events[0].context.clientId).toBe(context.clientId);

    reader.send(request(3, 'execute', 'track.create'));
    expect(await reader.read()).toMatchObject({ id: 3, error: { data: { code: 'CONTROL_HELD' } } });
    expect(events[1]).toMatchObject({ request: { id: 3, params: { cmd: 'track.create' } },
      reply: { error: { data: { code: 'CONTROL_HELD' } } } });
    expect(events[1].context.clientId).not.toBe(context.clientId);

    const pending = once(signal, 'request');
    writer.send(request(4, 'execute', 'track.create'));
    const [pendingTicket] = await pending;
    const outputRequest = once(signal, 'request');
    writer.send(request(5, 'execute', 'render.audio'));
    const [outputTicket] = await outputRequest;
    const outputSignal = bridge.outputSignal(outputTicket);
    expect(outputSignal.aborted).toBe(false);
    expect(bridge.revoke()).toMatchObject({reclaimed: true, controlled: false});
    expect(outputSignal.aborted).toBe(true);
    expect(await writer.read()).toMatchObject({ id: 4, error: { data: { code: 'CONTROL_HELD' } } });
    expect(await writer.read()).toMatchObject({ id: 5, error: { data: { code: 'CONTROL_HELD' } } });
    expect(events[2].context.ticket).toBe(pendingTicket);
    expect(bridge.reply(pendingTicket, { jsonrpc: '2.0', id: 4, result: { ok: true } })).toBe(false);
  } finally {
    await bridge.setEnabled(false);
    await rmdir(directory);
  }
});

it('reserves the macOS Unix socket path budget in bytes, including mkdtemp and the socket name', () => {
  const filename = 'agent-01234567.sock';
  const macTemp = '/var/folders/7h/42yg307s557_3c9pxs4qmppw0000gn/T';
  expect(unixSocketPrefix(macTemp, filename)).toBe(join(macTemp, 'neonbs-'));
  const longTemp = `${macTemp}/${'长'.repeat(12)}`;
  expect(unixSocketPrefix(longTemp, filename)).toBe('/tmp/neonbs-');
});

it.skipIf(process.platform === 'win32')('opens and removes a private Unix socket for a long profile and temporary folder', async () => {
  const root = await mkdtemp(join(os.tmpdir(), 'neonbs-agent-socket-'));
  const directory = join(root, 'profile'.repeat(22));
  const longTemp = join(root, 'temp'.repeat(22));
  const tempDir = vi.spyOn(os, 'tmpdir').mockReturnValue(longTemp);
  const bridge = new AgentBridge(directory, () => {}, () => {}, () => {});
  const client = new BridgeClient(directory);
  try {
    await bridge.setEnabled(true);
    const { address } = JSON.parse(await readFile(bridge.endpoint, 'utf8'));
    expect(Buffer.byteLength(address)).toBeLessThanOrEqual(103);
    expect(dirname(dirname(address))).toBe('/tmp');
    expect(basename(address)).toMatch(/^agent-[a-f\d]{8}\.sock$/);
    expect((await stat(dirname(address))).mode & 0o777).toBe(0o700);
    expect((await stat(address)).mode & 0o777).toBe(0o600);
    // The client completes both the authentication and subscribe exchanges before its query.
    await client.request('subscribe', {});
    client.close();
    await bridge.setEnabled(false);
    for (const file of [bridge.endpoint, address, dirname(address)])
      await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    client.close();
    await bridge.setEnabled(false);
    tempDir.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});

it('tries remaining default endpoints after connection refusal and stale authentication', async () => {
  const root = await mkdtemp(join(os.tmpdir(), 'neonbs-agent-fallback-'));
  const tempHome = vi.spyOn(os, 'homedir').mockReturnValue(root);
  vi.stubEnv('APPDATA', root);
  vi.stubEnv('XDG_CONFIG_HOME', root);
  const base = process.platform === 'darwin' ? join(root, 'Library', 'Application Support') : root;
  const first = join(base, 'EX NoteBlock Studio');
  const stale = new AgentBridge(join(base, 'NeoNBS'), () => {}, () => {}, () => {});
  const active = new AgentBridge(join(base, 'neo-noteblock-studio'), (ticket, req) => {
    active.reply(ticket, req.params.cmd === 'test.missing-data'
      ? { jsonrpc: '2.0', id: req.id, error: { code: -32000, message: 'Unavailable' } } as Reply
      : { jsonrpc: '2.0', id: req.id, result: { found: true } });
  }, () => {}, () => {});
  const client = new BridgeClient();
  try {
    await mkdir(first, { recursive: true });
    await writeFile(join(first, 'agent-endpoint.json'), JSON.stringify({
      address: process.platform === 'win32' ? '\\\\.\\pipe\\' + basename(root) : `/tmp/${basename(root)}.sock`, token: 'stale',
    }));
    await stale.setEnabled(true);
    const endpoint = JSON.parse(await readFile(stale.endpoint, 'utf8'));
    await writeFile(stale.endpoint, JSON.stringify({ ...endpoint, token: 'stale' }));
    await active.setEnabled(true);
    await expect(client.request('query', {})).resolves.toEqual({ found: true });
    await expect(client.request('query', { cmd: 'test.missing-data' })).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  } finally {
    client.close();
    await Promise.all([active.setEnabled(false), stale.setEnabled(false)]);
    tempHome.mockRestore();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
}, 15_000);
