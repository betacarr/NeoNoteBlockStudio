import path from 'node:path';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

const encodingTimeout = 120_000;
const maxEncodedBytes = 32 * 1024 ** 2;

export function ffmpegExecutable() {
  const system = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'ffmpeg', 'bin', 'ffmpeg.exe');
  const candidates = process.platform === 'darwin' ? ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg']
    : process.platform === 'win32' ? [system] : [];
  return candidates.find(existsSync) ?? 'ffmpeg';
}

export async function encodeReview(wav: Uint8Array, format: 'ogg' | 'mp3', signal: AbortSignal) {
  const exe = ffmpegExecutable();
  const deadline = Date.now() + encodingTimeout;
  try {
    return await encode(exe, wav, format, signal, deadline, format === 'ogg' ? 'libvorbis' : 'libmp3lame');
  } catch (error) {
    // Minimal FFmpeg builds can omit libvorbis. Never retry invalid input, cancellation or timeouts.
    if (format !== 'ogg' || !(error instanceof Error) || !/Unknown encoder ['"]libvorbis['"]/.test(error.message)) throw error;
    return encode(exe, wav, format, signal, deadline, 'vorbis');
  }
}

function encode(exe: string, wav: Uint8Array, format: 'ogg' | 'mp3', signal: AbortSignal, deadline: number, codec: string) {
  if (signal.aborted) throw Error('FFmpeg 编码已取消');
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw Error('FFmpeg 编码超时');
  return new Promise<Buffer>((resolve, reject) => {
    const child = spawn(
      exe,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-nostdin',
        '-f',
        'wav',
        '-i',
        'pipe:0',
        '-map',
        '0:a:0',
        '-c:a',
        codec,
        // Native Vorbis accepts only stereo and requires explicit opt-in.
        ...(codec === 'vorbis' ? ['-strict', 'experimental', '-ac', '2'] : []),
        '-q:a',
        '3',
        '-f',
        format,
        'pipe:1',
      ],
      { windowsHide: true, stdio: 'pipe' },
    );
    const chunks: Buffer[] = [];
    let message = '';
    let size = 0;
    let finished = false;
    function finish(error?: Error) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      if (error) {
        if (child.exitCode === null && child.signalCode === null) child.kill();
        reject(error);
      } else {
        resolve(Buffer.concat(chunks, size));
      }
    }
    const cancel = () => finish(Error('FFmpeg 编码已取消'));
    const timer = setTimeout(() => finish(Error('FFmpeg 编码超时')), remaining);
    signal.addEventListener('abort', cancel, { once: true });
    child.on('error', () => finish(Error('压缩音频需要本机 FFmpeg，可使用 WAV')));
    child.stderr.on('data', (chunk) => {
      message = (message + chunk).slice(-4096);
    });
    child.stdout.on('data', (b: Buffer) => {
      if (finished) return;
      size += b.length;
      if (size > maxEncodedBytes) finish(Error('FFmpeg 编码输出超过 32 MiB，请缩短分段时长'));
      else chunks.push(b);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(wav);
    child.on('close', (code) => finish(code === 0 ? undefined : Error('FFmpeg 编码失败 ' + message)));
  });
}
