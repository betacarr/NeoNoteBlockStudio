import { spawnSync } from 'node:child_process';
for (const script of [
  'smoke-arrangement-safe-delete.mjs',
  'smoke-folder-region-drag.mjs',
  'smoke-track-reorder-scroll.mjs',
  'smoke-track-folder-summary.mjs',
  'smoke-multi-roll.mjs',
  'smoke-arrangement-marquee.mjs',
]) {
  console.log('== ' + script + ' ==');
  const result=spawnSync(process.execPath,['scripts/'+script],{stdio:'inherit'});
  if(result.error)throw result.error;
  if(result.status!==0)process.exit(result.status??1);
}
