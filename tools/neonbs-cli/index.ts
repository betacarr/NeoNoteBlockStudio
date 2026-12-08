import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { AudioAssetStore } from '../../electron/audio-asset-store';
import { randomUUID } from 'node:crypto';
import { openNbsx, saveNbsx } from '../../src/core/container';
import { ProjectSession } from '../../src/core/session/session';
import { query } from '../../src/core/query/snapshot';

async function main() {
  const [mode, input, ...flags] = process.argv.slice(2);
  if (mode !== 'open' || !input)
    throw Error('neonbs-cli open input.nbsx [--exec script.json --out output.nbsx] [--dry-run]');
  const option = (name: string) => {
    const i = flags.indexOf(name);
    return i < 0 ? undefined : flags[i + 1];
  };
  const script = option('--exec'),
    out = option('--out');
  const original = await readFile(input),
    session = new ProjectSession(openNbsx(original, warning => console.warn(warning.message)));
  if (!script) {
    console.log(JSON.stringify(query(session, 'query.summary'), null, 2));
    return;
  }
  const payload = JSON.parse(await readFile(script, 'utf8')),
    dryRun = flags.includes('--dry-run') || payload.dryRun === true;
  if (!dryRun && !out) throw Error('请指定 --out 保存结果');
  const result = session.batch(Array.isArray(payload) ? payload : payload.commands, {
    label: payload.label ?? 'CLI',
    origin: 'agent',
    sessionId: session.sessionId,
    baseRevision: payload.baseRevision ?? 0,
    dryRun,
  });
  if (!dryRun && out) {
    const bytes = saveNbsx(session.project),
      temp = out + '.' + randomUUID() + '.tmp';
    openNbsx(bytes);
    if (session.project.assets.some((a) => a.audioFile)) {
      const store = new AudioAssetStore();
      await store.registerProject(1, input, original);
      await store.prepareProjectSave(1, out, bytes);
    }
    try {
      await writeFile(temp, bytes, { flag: 'wx' });
      await rename(temp, out);
    } finally {
      await unlink(temp).catch(() => {});
    }
  }
  console.log(JSON.stringify(result, null, 2));
}
main().catch((e) => {
  console.error(e.code ?? 'VALIDATION_FAILED', e.message);
  process.exitCode = 1;
});
