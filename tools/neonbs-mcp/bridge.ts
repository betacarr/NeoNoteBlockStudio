import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import type { Request, Reply, Params } from '../../src/agent/protocol';
import type { SessionEvent } from '../../src/core/session/session';
import { EditError } from '../../src/core/session/origin';

const handshakeTimeout = 5000;

export class BridgeClient {
  private socket?: net.Socket;
  private connecting?: Promise<void>;
  private nextId = 0;
  private pending = new Map<
    number,
    { socket: net.Socket; resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >();
  constructor(
    private profile?: string,
    private changed?: (e: SessionEvent) => void,
  ) {}
  private async *endpoints() {
    const base =
      process.platform === 'win32'
        ? process.env.APPDATA
        : process.platform === 'darwin'
          ? path.join(os.homedir(), 'Library/Application Support')
          : (process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config'));
    const folders = this.profile
      ? [this.profile]
      : ['EX NoteBlock Studio', 'NeoNBS', 'neo-noteblock-studio'].map((n) => path.join(base ?? os.homedir(), n));
    for (const dir of folders) {
      try {
        const data: { address?: unknown; token?: unknown } | null = JSON.parse(await readFile(path.join(dir, 'agent-endpoint.json'), 'utf8'));
        if (typeof data?.address === 'string' && data.address && typeof data.token === 'string' && data.token)
          yield { address: data.address, token: data.token };
      } catch {}
    }
  }
  private async connect() {
    let lastError: unknown;
    for await (const endpoint of this.endpoints()) {
      try {
        await this.connectEndpoint(endpoint);
        return;
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError ?? new EditError('AGENT_DISABLED', '请在 NeoNBS 设置中开启「允许 Agent 控制」');
  }
  private async connectEndpoint(endpoint: { address: string; token: string }) {
    const socket = net.connect(endpoint.address);
    this.socket = socket;
    socket.setEncoding('utf8');
    const lines = createInterface({ input: socket, crlfDelay: Infinity });
    socket.on('error', () => socket.destroy());
    lines.on('error', () => socket.destroy());
    socket.on('close', () => {
      lines.close();
      if (this.socket === socket) this.socket = undefined;
      for (const [id, p] of this.pending) {
        if (p.socket !== socket) continue;
        clearTimeout(p.timer);
        this.pending.delete(id);
        p.reject(new EditError('AGENT_DISABLED', 'NeoNBS 已断开'));
      }
    });
    lines.on('line', (line) => {
      let r: Reply & { method?: string; params?: SessionEvent };
      try {
        r = JSON.parse(line);
      } catch {
        socket.destroy();
        return;
      }
      if (!r || typeof r !== 'object') {
        socket.destroy();
        return;
      }
      if (r.method === 'session.changed' && r.params) {
        this.changed?.(r.params);
        return;
      }
      const p = this.pending.get(Number(r.id));
      if (!p || p.socket !== socket) return;
      clearTimeout(p.timer);
      this.pending.delete(Number(r.id));
      if (r.error) p.reject(Object.assign(new EditError(r.error.data?.code ?? 'UNAVAILABLE', r.error.message), { details: r.error.data }));
      else p.resolve(r.result ?? {});
    });
    try {
      const hello = await this.send({ token: endpoint.token }, handshakeTimeout);
      const subscription = await this.send({ method: 'subscribe', params: {} }, handshakeTimeout);
      if (typeof hello.control !== 'boolean' || subscription.subscribed !== true)
        throw new EditError('UNAVAILABLE', 'NeoNBS 端点握手无效');
    } catch (e) {
      socket.destroy();
      throw e;
    }
  }
  private send(data: object, timeout = 185000): Promise<Record<string, unknown>> {
    const socket = this.socket;
    if (!socket || socket.destroyed) return Promise.reject(new EditError('UNAVAILABLE', 'NeoNBS 连接不可用'));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new EditError('UNAVAILABLE', 'NeoNBS 没有及时响应'));
      }, timeout);
      this.pending.set(id, { socket, resolve, reject, timer });
      socket.write(JSON.stringify({ jsonrpc: '2.0', id, ...data }) + '\n');
    });
  }
  async request(method: Request['method'], params: Params) {
    if ((!this.socket || this.socket.destroyed) && !this.connecting)
      this.connecting = this.connect().finally(() => {
        this.connecting = undefined;
      });
    if (this.connecting) await this.connecting;
    return this.send({ method, params });
  }
  close() {
    this.socket?.destroy();
  }
}
