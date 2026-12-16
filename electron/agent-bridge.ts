import net, { type Socket } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { mkdir, mkdtemp, rmdir, chmod, writeFile, rename, unlink, realpath, lstat } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { activityPayload } from '../src/agent/activity-payload';
import type { AgentRequestContext, AgentState, BridgeActivity, Reply, Request } from '../src/agent/protocol';
import type { SessionEvent } from '../src/core/session/session';
import type { ErrorCode } from '../src/core/session/origin';

const exec = promisify(execFile);
const maxSocketBuffer = 48 * 1024 ** 2;
const maxBridgeBuffer = 96 * 1024 ** 2;
const maxUnixSocketPath = 103;

export function unixSocketPrefix(tempDirectory: string, filename: string) {
  const prefix = path.join(tempDirectory, 'neonbs-');
  // mkdtemp adds six bytes. macOS reserves one byte in sun_path for the terminator.
  return Buffer.byteLength(path.join(prefix + 'XXXXXX', filename)) <= maxUnixSocketPath ? prefix : '/tmp/neonbs-';
}
const fail = (id: string | number, code: ErrorCode, message: string): Reply => ({
  jsonrpc: '2.0',
  id,
  error: { code: -32000, message, data: { code } },
});
type Pending = { socket: Socket; req: Request; context: AgentRequestContext; timeout: ReturnType<typeof setTimeout>; output?: AbortController };
type Outbox = { queue: { line: string; bytes: number }[]; bytes: number };
export class AgentBridge {
  readonly state: AgentState = { enabled: false, clients: 0, controlled: false, renderSeconds: 60 };
  private server?: net.Server;
  private sockets = new Map<Socket, Outbox>();
  private clients = new Map<Socket, string>();
  private subscriptions = new Set<Socket>();
  private control?: Socket;
  private reclaimed = false;
  private pending = new Map<string, Pending>();
  private serial: Promise<unknown> = Promise.resolve();
  private token = '';
  private address = '';
  private socketDirectory?: string;
  private disableVersion = 0;
  readonly endpoint: string;
  constructor(
    private directory: string,
    private forward: (ticket: string, req: Request, context: AgentRequestContext) => void,
    private updated: (s: AgentState) => void,
    private observed: (event: BridgeActivity) => void,
  ) {
    this.endpoint = path.join(directory, 'agent-endpoint.json');
  }
  private notify() {
    this.state.clients = this.clients.size;
    this.state.controlled = !!this.control;
    this.state.reclaimed = this.state.enabled && this.reclaimed;
    this.updated({ ...this.state });
  }
  activity(message: string) {
    this.state.lastActivity = message;
    this.notify();
  }
  observe(req: Request, context: AgentRequestContext, reply: Reply) {
    const params = req.params;
    const id = typeof req.id === 'number' ? req.id : typeof req.id === 'string' ? req.id.slice(0, 160) : 0;
    const event: BridgeActivity = {
      context,
      finishedAt: Date.now(),
      request: {
        jsonrpc: '2.0',
        id,
        method: typeof req.method === 'string' ? req.method.slice(0, 100) as Request['method'] : 'execute',
        params: {
          cmd: typeof params?.cmd === 'string' ? params.cmd.slice(0, 160) : undefined,
          label: typeof params?.label === 'string' ? params.label.slice(0, 200) : undefined,
          dryRun: params?.dryRun === true,
          args: activityPayload(params?.args, 40, 8),
          commands: Array.isArray(params?.commands)
            ? params.commands.slice(0, 64).map((call) => ({
                cmd: typeof call?.cmd === 'string' ? call.cmd.slice(0, 160) : '',
                args: undefined,
              }))
            : undefined,
        },
      },
      reply: { ...reply, id },
    };
    try {
      this.observed(event);
    } catch (error) {
      console.warn('Could not report Agent bridge activity', error);
    }
  }
  setEnabled(value: boolean) {
    if (!value) {
      this.disableVersion++;
      this.state.enabled = false;
      this.revoke();
    }
    const version = this.disableVersion;
    const job = this.serial.then(async () => {
      if (!value) {
        await this.close();
        return { ...this.state };
      }
      if (version !== this.disableVersion) return { ...this.state };
      if (this.server && this.state.enabled) return { ...this.state };
      this.token = randomBytes(32).toString('hex');
      this.reclaimed = false;
      const nonce = randomUUID().slice(0, 8);
      const temp = this.endpoint + '.' + nonce;
      try {
        await mkdir(this.directory, { recursive: true, mode: 0o700 });
        if (process.platform === 'win32') {
          const key = createHash('sha256').update(this.directory).digest('hex').slice(0, 12);
          this.address = '\\\\.\\pipe\\neonbs-agent-' + key + '-' + nonce;
        } else {
          const filename = `agent-${nonce}.sock`;
          this.socketDirectory = await mkdtemp(unixSocketPrefix(os.tmpdir(), filename));
          this.address = path.join(this.socketDirectory, filename);
        }
        const server = net.createServer((s) => this.accept(s));
        this.server = server;
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject);
          server.listen(this.address, () => {
            server.off('error', reject);
            resolve();
          });
        });
        server.on('error', () => {
          void this.setEnabled(false);
        });
        if (process.platform !== 'win32') await chmod(this.address, 0o600);
        await writeFile(temp, '', { flag: 'wx', mode: 0o600 });
        if (process.platform === 'win32') {
          const system32 = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
          const options = { windowsHide: true, timeout: 2000 };
          const who = await exec(path.join(system32, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], options);
          const sid = /S-1-[\d-]+/.exec(who.stdout)?.[0];
          if (!sid) throw Error('无法识别当前 Windows 用户');
          await exec(path.join(system32, 'icacls.exe'), [temp, '/inheritance:r', '/grant:r', '*' + sid + ':F'], options);
        }
        if (version === this.disableVersion) {
          await writeFile(temp, JSON.stringify({ address: this.address, token: this.token, version: 1 }));
          await rename(temp, this.endpoint);
        } else {
          await unlink(temp);
        }
        if (version === this.disableVersion) {
          this.state.enabled = true;
          this.notify();
        }
        return { ...this.state };
      } catch (e) {
        await unlink(temp).catch(() => {});
        await this.close();
        throw e;
      }
    });
    this.serial = job.catch(() => {});
    return job;
  }
  revoke() {
    this.reclaimed = true;
    this.control = undefined;
    for (const p of this.pending.values())
      if (p.req.method !== 'query') this.cancel(p, 'CONTROL_HELD', '控制权已收回');
    this.notify();
    return { ...this.state };
  }
  private async close() {
    this.state.enabled = false;
    this.control = undefined;
    this.token = '';
    for (const p of this.pending.values()) this.cancel(p, 'AGENT_DISABLED', 'Agent 接口已关闭');
    for (const s of this.sockets.keys()) s.destroy();
    this.clients.clear();
    this.subscriptions.clear();
    const server = this.server;
    this.server = undefined;
    if (server?.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    await unlink(this.endpoint).catch(() => {});
    if (this.socketDirectory) {
      await unlink(this.address).catch(() => {});
      await rmdir(this.socketDirectory).catch(() => {});
      this.socketDirectory = undefined;
    }
    this.notify();
  }
  private drop(ticket: string) {
    const p = this.pending.get(ticket);
    if (p) {
      clearTimeout(p.timeout);
      p.output?.abort();
    }
    this.pending.delete(ticket);
  }
  private cancel(p: Pending, code: ErrorCode, message: string) {
    const reply = fail(p.req.id, code, message);
    this.drop(p.context.ticket);
    this.send(p.socket, reply);
    this.observe(p.req, p.context, reply);
  }
  private send(socket: Socket, value: unknown) {
    const outbox = this.sockets.get(socket);
    if (!outbox || socket.destroyed) return;
    const line = JSON.stringify(value) + '\n';
    const bytes = Buffer.byteLength(line);
    let buffered = bytes;
    for (const [peer, box] of this.sockets) buffered += peer.writableLength + box.bytes;
    if (socket.writableLength + outbox.bytes + bytes > maxSocketBuffer || buffered > maxBridgeBuffer) {
      socket.destroy();
      return;
    }
    if (socket.writableNeedDrain) {
      outbox.queue.push({ line, bytes });
      outbox.bytes += bytes;
    } else {
      socket.write(line);
    }
  }
  private accept(socket: Socket) {
    if (!this.state.enabled || this.sockets.size >= 16) {
      socket.destroy();
      return;
    }
    const outbox: Outbox = { queue: [], bytes: 0 };
    this.sockets.set(socket, outbox);
    socket.on('drain', () => {
      for (let next = outbox.queue.shift(); next; next = outbox.queue.shift()) {
        outbox.bytes -= next.bytes;
        if (!socket.write(next.line)) break;
      }
    });
    socket.setEncoding('utf8');
    socket.setTimeout(5000, () => socket.destroy());
    let buffer = '',
      count = 0,
      reportedLimit = false,
      since = Date.now();
    socket.on('error', () => socket.destroy());
    socket.on('close', () => {
      this.sockets.delete(socket);
      this.clients.delete(socket);
      this.subscriptions.delete(socket);
      if (this.control === socket) this.control = undefined;
      for (const p of this.pending.values()) if (p.socket === socket) this.cancel(p, 'UNAVAILABLE', '客户端已断开');
      this.notify();
    });
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      if (Buffer.byteLength(buffer) > 1024 * 1024) {
        socket.destroy();
        return;
      }
      for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        let req: Request & { token?: unknown };
        try {
          req = JSON.parse(line);
        } catch {
          socket.destroy();
          return;
        }
        if (!req || typeof req !== 'object') {
          socket.destroy();
          return;
        }
        const clientId = this.clients.get(socket);
        if (!clientId) {
          if (!this.state.enabled || req.token !== this.token) {
            socket.destroy();
            return;
          }
          this.clients.set(socket, randomUUID());
          socket.setTimeout(0);
          if (!this.control && !this.reclaimed) this.control = socket;
          this.notify();
          this.send(socket, { jsonrpc: '2.0', id: req.id, result: { control: this.control === socket } });
          continue;
        }
        if (Date.now() - since >= 1000) {
          since = Date.now();
          count = 0;
          reportedLimit = false;
        }
        const context = { ticket: randomUUID(), clientId, startedAt: Date.now() };
        const id = typeof req.id === 'string' || typeof req.id === 'number' ? req.id : 0;
        const reject = (code: ErrorCode, message: string, report = true) => {
          const reply = fail(id, code, message);
          this.send(socket, reply);
          if (report) this.observe(req, context, reply);
        };
        if (++count > 40 || this.pending.size >= 32) {
          reject('LIMIT_EXCEEDED', '请求过于频繁', !reportedLimit);
          reportedLimit = true;
          continue;
        }
        if (
          req.jsonrpc !== '2.0' ||
          !['string', 'number'].includes(typeof req.id) ||
          !['execute', 'transact', 'query', 'subscribe'].includes(req.method)
        ) {
          reject('VALIDATION_FAILED', '无效的请求');
          continue;
        }
        if (req.method === 'subscribe') {
          this.subscriptions.add(socket);
          const reply = { jsonrpc: '2.0' as const, id, result: { subscribed: true } };
          this.send(socket, reply);
          this.observe(req, context, reply);
          continue;
        }
        if (req.method !== 'query' && socket !== this.control) {
          reject('CONTROL_HELD', '当前客户端只读');
          continue;
        }
        const timeout = setTimeout(() => {
          const p = this.pending.get(context.ticket);
          if (p) this.cancel(p, 'UNAVAILABLE', '编辑器请求超时');
        }, 180000);
        const request = { jsonrpc: req.jsonrpc, id, method: req.method, params: req.params };
        this.pending.set(context.ticket, { req: request, socket, timeout, context });
        this.forward(context.ticket, request, context);
      }
    });
  }
  active(ticket: string): Request | undefined {
    const p = this.pending.get(ticket);
    return this.state.enabled && p && (p.req.method === 'query' || p.socket === this.control) ? p.req : undefined;
  }
  authorizeOutput(ticket: string) {
    const p = this.pending.get(ticket);
    if (!this.state.enabled || !p || p.socket !== this.control || p.req.method !== 'execute') throw Error('写入授权已失效');
    const name = p.req.params.cmd;
    if (
      !name ||
      ![
        'project.save',
        'project.saveAs',
        'export.nbs',
        'export.midi',
        'render.audio',
        'render.stems',
        'render.pianoRollImage',
      ].includes(name)
    )
      throw Error('没有文件写入权限');
    return name;
  }
  outputSignal(ticket: string) {
    this.authorizeOutput(ticket);
    const pending = this.pending.get(ticket)!;
    return (pending.output ??= new AbortController()).signal;
  }
  reply(ticket: string, reply: Reply) {
    const p = this.pending.get(ticket);
    if (!p) return false;
    this.drop(ticket);
    this.send(p.socket, { ...reply, id: p.req.id });
    const cmd = typeof p.req.params?.cmd === 'string' ? p.req.params.cmd : undefined;
    if (reply.result && p.req.method !== 'query' && !/^(render\.|export\.|project\.save)/.test(cmd ?? ''))
      this.activity(typeof p.req.params?.label === 'string' ? p.req.params.label.slice(0, 200) : cmd ?? '批量编辑');
    return true;
  }
  changed(e: SessionEvent) {
    for (const p of this.pending.values()) {
      const args = p.req.params ?? {},
        changedSession = args.sessionId && args.sessionId !== e.sessionId;
      const staleFile =
        p.req.method === 'execute' &&
        args.baseRevision !== e.revision &&
        typeof args.cmd === 'string' && /^(render\.|export\.|project\.save)/.test(args.cmd);
      if (changedSession || staleFile)
        this.cancel(p, changedSession ? 'SESSION_CHANGED' : 'REVISION_CONFLICT', '工程已变更，请重新读取');
    }
    for (const s of this.subscriptions) this.send(s, { jsonrpc: '2.0', method: 'session.changed', params: e });
  }
}
export async function outputPath(
  profile: string,
  current: string | undefined,
  custom: string | undefined,
  name: string,
  ext: string,
) {
  if (
    typeof name !== 'string' ||
    !name.length ||
    name.length > 150 ||
    !name.toLowerCase().endsWith(ext) ||
    /[<>:"/\\|?*\x00-\x1f]/.test(name) ||
    name.endsWith('.') ||
    name.endsWith(' ') ||
    /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name) ||
    name.startsWith('.')
  )
    throw Error('输出名称须为有效的单个文件名');
  const folder =
    custom ??
    (current ? path.join(path.dirname(current), path.parse(current).name + '.agent-out') : path.join(profile, 'agent-out'));
  const parent = await realpath(path.dirname(folder));
  if ((await lstat(folder).catch(() => undefined))?.isSymbolicLink()) throw Error('输出目录不能是符号链接');
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const canonical = await realpath(folder);
  if (path.relative(path.join(parent, path.basename(folder)), canonical) !== '') throw Error('输出目录已改变');
  return path.join(canonical, name);
}
