import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { encodeReview } from '../../electron/agent-audio-encode';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));

function mockEncoder() {
  const child = Object.assign(new EventEmitter(), {
    exitCode: null,
    signalCode: null,
    kill: vi.fn(),
    stderr: new EventEmitter(),
    stdout: new EventEmitter(),
    stdin: Object.assign(new EventEmitter(), { end: vi.fn() }),
  });
  vi.mocked(spawn).mockReturnValueOnce(child as unknown as ReturnType<typeof spawn>);
  return child;
}

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

it('kills FFmpeg when the render request is cancelled', async () => {
  const child = mockEncoder();
  const controller = new AbortController();
  const result = encodeReview(new Uint8Array(), 'mp3', controller.signal);
  controller.abort();
  await expect(result).rejects.toThrow('编码已取消');
  expect(child.kill).toHaveBeenCalledOnce();
});

it('kills FFmpeg if encoding stalls', async () => {
  vi.useFakeTimers();
  const child = mockEncoder();
  const result = expect(encodeReview(new Uint8Array(), 'ogg', new AbortController().signal)).rejects.toThrow('编码超时');
  await vi.advanceTimersByTimeAsync(120_000);
  await result;
  expect(child.kill).toHaveBeenCalledOnce();
});

it('kills FFmpeg if its stdout exceeds the compressed output cap', async () => {
  const child = mockEncoder();
  const result = encodeReview(new Uint8Array(), 'ogg', new AbortController().signal);
  child.stdout.emit('data', Buffer.alloc(32 * 1024 ** 2));
  expect(child.kill).not.toHaveBeenCalled();
  child.stdout.emit('data', Buffer.alloc(1));
  await expect(result).rejects.toThrow('超过 32 MiB');
  expect(child.kill).toHaveBeenCalledOnce();
});

it('retries a missing libvorbis encoder with native stereo Vorbis and the original WAV', async () => {
  const first = mockEncoder(), second = mockEncoder();
  const wav = Uint8Array.of(1, 2, 3);
  const result = encodeReview(wav, 'ogg', new AbortController().signal);
  expect(vi.mocked(spawn).mock.calls[0][1]).toContain('libvorbis');
  first.stderr.emit('data', Buffer.from("Unknown encoder 'libvorbis'"));
  first.emit('close', 8);
  await Promise.resolve();
  expect(vi.mocked(spawn).mock.calls[1][1]).toEqual(expect.arrayContaining(['vorbis', '-strict', 'experimental', '-ac', '2']));
  expect(second.stdin.end).toHaveBeenCalledWith(wav);
  second.stdout.emit('data', Buffer.from('encoded'));
  second.emit('close', 0);
  await expect(result).resolves.toEqual(Buffer.from('encoded'));
});

it('preserves other encoder errors without retrying', async () => {
  const child = mockEncoder();
  const result = encodeReview(new Uint8Array(), 'ogg', new AbortController().signal);
  child.stderr.emit('data', Buffer.from('Invalid data found when processing input'));
  child.emit('close', 1);
  await expect(result).rejects.toThrow('Invalid data');
  expect(spawn).toHaveBeenCalledOnce();
});

it('shares one time budget across both Vorbis encoders', async () => {
  vi.useFakeTimers();
  const first = mockEncoder(), second = mockEncoder();
  const result = expect(encodeReview(new Uint8Array(), 'ogg', new AbortController().signal)).rejects.toThrow('编码超时');
  await vi.advanceTimersByTimeAsync(100_000);
  first.stderr.emit('data', Buffer.from("Unknown encoder 'libvorbis'"));
  first.emit('close', 8);
  await vi.advanceTimersByTimeAsync(20_000);
  await result;
  expect(second.kill).toHaveBeenCalledOnce();
});
