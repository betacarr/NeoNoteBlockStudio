import { dialog, type BrowserWindow } from 'electron';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, appendFile, readFile, writeFile, unlink, link, rename } from 'node:fs/promises';
import { AgentBridge, outputPath } from './agent-bridge';
import { encodeReview } from './agent-audio-encode';
import { SoundfontLibrary } from './soundfont-library';
import type { Reply, Request } from '../src/agent/protocol';
import type { SessionEvent } from '../src/core/session/session';

interface Host {
  profile: string;
  window: () => BrowserWindow | undefined;
  files: Set<string>;
  handle(channel: string, callback: (...args: any[]) => Promise<unknown>): void;
  save(path: string, bytes: Uint8Array, check: () => void): Promise<void>;
  sidecar(path: string, bytes: Uint8Array): Promise<void>;
  registerSaved(path: string, bytes: Uint8Array): Promise<void>;
}
const maxInlineRenderBytes = 16 * 1024 ** 2;
const maxCachedRenderBytes = 128 * 1024 ** 2;
const maxCachedRenders = 256;

export function registerAgent(host: Host) {
  const { profile, handle } = host,
    prefs = path.join(profile, 'agent-settings.json'),
    library = new SoundfontLibrary(path.join(profile, 'soundfonts'));
  const media = new Map<string, { sessionId: string; data?: Uint8Array; mimeType: string }>();
  let mediaBytes = 0;
  const send = (channel: string, ...args: unknown[]) => {
    const w = host.window();
    if (w && !w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send(channel, ...args);
  };
  const bridge = new AgentBridge(
    profile,
    (ticket, req, context) => {
      if (req.method === 'query' && req.params?.cmd === 'render.read') {
        const uri = (req.params.args as { uri?: unknown })?.uri;
        const item = typeof uri === 'string' ? media.get(uri) : undefined;
        const reply: Reply = { jsonrpc: '2.0', id: req.id };
        if (!item || item.sessionId !== req.params.sessionId) {
          reply.error = { code: -32000, message: '审阅资源已过期', data: { code: 'NOT_FOUND' } };
        } else if (!item.data) {
          reply.error = {
            code: -32000,
            message: '审阅资源超过 16 MiB 内联上限。请使用 mp3 或 ogg、缩短分段时长，或直接读取渲染结果的本地文件（path）。',
            data: { code: 'LIMIT_EXCEEDED' },
          };
        } else {
          const { buffer, byteOffset, byteLength } = item.data;
          reply.result = { mimeType: item.mimeType, data: Buffer.from(buffer, byteOffset, byteLength).toString('base64') };
        }
        if (bridge.reply(ticket, reply))
          bridge.observe(req, context, {
            ...reply,
            result: item?.data && reply.result ? { mimeType: item.mimeType, bytes: item.data.byteLength } : undefined,
          });
        return;
      }
      send('agent:request', ticket, req, context);
    },
    (s) => {
      if (!s.enabled) {
        media.clear();
        mediaBytes = 0;
      }
      send('agent:status', s);
    },
    (event) => send('agent:activity', event),
  );
  // A project file cannot grant itself access. Only remember local grants for
  // files opened or saved by this profile, keyed by both location and identity.
  const grants = new Set<string>();
  let boundSession: string | undefined, boundKey: string | undefined;
  const ready = readFile(prefs, 'utf8')
    .then((s) => {
      const data = JSON.parse(s);
      if (Array.isArray(data.projects))
        for (const key of data.projects) if (typeof key === 'string' && /^[a-f0-9]{64}$/.test(key)) grants.add(key);
      if (typeof data.outputDirectory === 'string' && path.isAbsolute(data.outputDirectory))
        bridge.state.outputDirectory = data.outputDirectory;
      if (Number.isInteger(data.renderSeconds) && data.renderSeconds >= 1 && data.renderSeconds <= 300)
        bridge.state.renderSeconds = data.renderSeconds;
    })
    .catch(() => {});
  const savePrefs = async () => {
    const temp = prefs + '.' + randomUUID();
    try {
      await writeFile(
        temp,
        JSON.stringify({ outputDirectory: bridge.state.outputDirectory, renderSeconds: bridge.state.renderSeconds, projects: [...grants] }),
        { flag: 'wx', mode: 0o600 },
      );
      await rename(temp, prefs);
    } finally {
      await unlink(temp).catch(() => {});
    }
    return { ...bridge.state };
  };
  // Keep project switches, first saves and manual toggles in IPC order.
  let pending: Promise<unknown> = ready;
  let rendererVersion = 0;
  function ordered<T>(operation: (current: () => boolean) => Promise<T>) {
    const version = rendererVersion;
    const current = () => version === rendererVersion;
    const result = pending.then(() => {
      if (!current()) throw Error('编辑器已关闭');
      return operation(current);
    });
    pending = result.catch(() => {});
    return result;
  }
  async function remember(enabled: boolean) {
    const key = boundKey;
    if (!key || grants.has(key) === enabled) return { ...bridge.state };
    if (enabled) grants.add(key);
    else grants.delete(key);
    try {
      return await savePrefs();
    } catch (error) {
      if (enabled) grants.delete(key);
      else grants.add(key);
      throw error;
    }
  }
  handle('agent:status', () => ordered(async () => ({ ...bridge.state })));
  handle('agent:project', (sessionId: string, projectId: string, file?: string) => ordered(async (current) => {
    const switching = boundSession !== sessionId;
    if (switching && boundSession) await bridge.setEnabled(false);
    if (!current()) return { ...bridge.state };
    const previous = boundKey;
    boundSession = sessionId;
    boundKey = undefined;
    if (file) {
      if (!host.files.has(file) || !file.toLowerCase().endsWith('.nbsx')) throw Error('工程位置未经授权');
      const location = path.resolve(file);
      const keyLocation = process.platform === 'win32' ? location.toLowerCase() : location;
      boundKey = createHash('sha256').update(JSON.stringify([keyLocation, projectId])).digest('hex');
    }
    if (switching && boundKey && grants.has(boundKey)) return bridge.setEnabled(true);
    if (!switching && previous !== boundKey) return remember(bridge.state.enabled);
    return { ...bridge.state };
  }));
  handle('agent:enable', (on) => ordered(async (current) => {
    if (typeof on !== 'boolean') throw Error('开关值无效');
    await bridge.setEnabled(on);
    return current() ? remember(on) : { ...bridge.state };
  }));
  handle('agent:revoke', async () => bridge.revoke());
  handle('agent:output-directory', async () => {
    const choice = await dialog.showOpenDialog(host.window()!, { properties: ['openDirectory', 'createDirectory'] });
    if (!choice.canceled) {
      bridge.state.outputDirectory = choice.filePaths[0];
      return ordered(savePrefs);
    }
    return { ...bridge.state };
  });
  handle('agent:render-limit', async (seconds) => {
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 300) throw Error('时长上限应为 1–300 秒');
    bridge.state.renderSeconds = seconds;
    return ordered(savePrefs);
  });
  handle('agent:claim', async (ticket, sessionId) => sessionId === boundSession && !!bridge.active(ticket));
  handle('agent:reply', async (ticket, reply: Reply) => bridge.reply(ticket, reply));
  handle('agent:changed', async (e: SessionEvent) => {
    if (e.kind === 'replace') {
      media.clear();
      mediaBytes = 0;
    }
    bridge.changed(e);
  });
  handle('agent:output', async (ticket: string, current: string | undefined, name: string, bytes: Uint8Array) => {
    const cmd = bridge.authorizeOutput(ticket),
      check = () => {
        bridge.authorizeOutput(ticket);
      };
    if (!(bytes instanceof Uint8Array) || bytes.byteLength > 256 * 1024 ** 2) throw Error('文件太大');
    if (current && (!host.files.has(current) || !current.toLowerCase().endsWith('.nbsx'))) throw Error('工程位置未经授权');
    let dest: string, mimeType: string | undefined;
    if (cmd === 'project.save') {
      if (!current) throw Error('工程尚无路径，请使用 project.saveAs');
      dest = current;
      await host.save(dest, bytes, check);
    } else {
      const format = (bridge.active(ticket)?.params.args as { format?: string } | undefined)?.format ?? 'wav';
      const image = cmd === 'render.pianoRollImage',
        audio = cmd === 'render.audio' || cmd === 'render.stems';
      const ext =
        cmd === 'export.midi'
          ? '.mid'
          : cmd === 'export.nbs'
            ? '.nbs'
            : cmd === 'project.saveAs'
              ? '.nbsx'
              : image
                ? '.png'
                : format === 'ogg'
                  ? '.ogg'
                  : format === 'mp3'
                    ? '.mp3'
                    : '.wav';
      mimeType = image ? 'image/png' : audio ? (format === 'mp3' ? 'audio/mpeg' : 'audio/' + format) : undefined;
      dest = await outputPath(profile, current, bridge.state.outputDirectory, name, ext);
      if (audio && (format === 'ogg' || format === 'mp3')) bytes = await encodeReview(bytes, format, bridge.outputSignal(ticket));
      const temp = path.join(path.dirname(dest), '.neonbs-' + randomUUID());
      try {
        check();
        await writeFile(temp, bytes, { flag: 'wx', mode: 0o600 });
        if (ext === '.nbsx') await host.sidecar(dest, bytes);
        check();
        try {
          await link(temp, dest);
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (!code || !['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'ENOSYS'].includes(code)) throw error;
          check();
          await copyFile(temp, dest, constants.COPYFILE_EXCL);
        }
      } finally {
        await unlink(temp).catch(() => {});
      }
      if (ext === '.nbsx') {
        host.files.add(dest);
        await host.registerSaved(dest, bytes);
      }
    }
    const message = cmd + ' · ' + path.basename(dest);
    await appendFile(
      path.join(profile, 'agent-activity.jsonl'),
      JSON.stringify({ at: new Date().toISOString(), operation: cmd, path: dest }) + '\n',
      { mode: 0o600 },
    );
    bridge.activity(message);
    let uri: string | undefined;
    const request = bridge.active(ticket);
    if (cmd.startsWith('render.') && request) {
      uri = 'neonbs://renders/' + randomUUID();
      const data = bytes.byteLength <= maxInlineRenderBytes ? bytes : undefined;
      media.set(uri, { data, mimeType: mimeType!, sessionId: request.params.sessionId ?? '' });
      mediaBytes += data?.byteLength ?? 0;
      while (mediaBytes > maxCachedRenderBytes || media.size > maxCachedRenders) {
        const [first, item] = media.entries().next().value!;
        mediaBytes -= item.data?.byteLength ?? 0;
        media.delete(first);
      }
    }
    return { path: dest, uri, mimeType };
  });
  handle('soundfont:list', async () => library.list());
  handle('soundfont:read', async (id) => library.read(id));
  handle('soundfont:add', async (source) => {
    if (source === 'default') return library.download();
    if (source === 'system' && process.platform === 'win32')
      return library.add(
        path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'drivers', 'gm.dls'),
        'Microsoft GS Wavetable',
      );
    if (source !== 'file') throw Error('未知音色来源');
    const res = await dialog.showOpenDialog(host.window()!, {
      properties: ['openFile'],
      filters: [{ name: 'SoundFont / DLS', extensions: ['sf2', 'sf3', 'dls'] }],
    });
    return res.canceled ? null : library.add(res.filePaths[0]);
  });
  return {
    setEnabled(enabled: false) {
      rendererVersion++;
      boundSession = undefined;
      boundKey = undefined;
      return bridge.setEnabled(enabled);
    },
  };
}
