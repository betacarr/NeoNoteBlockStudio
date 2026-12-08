import type { InstrumentBackend, VoiceRequest } from '../instrument';
export class MinecraftBackend implements InstrumentBackend {
  readonly id = 'minecraft';
  constructor(readonly schedule: (voice: VoiceRequest) => void) {}
  async prepare() {} // Sample overrides and local game resources are loaded by AudioEngine.
}
