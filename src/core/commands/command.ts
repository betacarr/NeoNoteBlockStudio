import { castDraft, current, isDraft } from 'immer';
import type { Project } from '../types';
import { requireEdit, type Origin } from '../session/origin';
import { validateArgs, type Spec, type JsonSchema } from './schema';
export interface CommandResult {
  created?: string[];
  affected?: string[];
  removed?: string[];
  warnings?: string[];
}
export interface Context {
  fresh(): string;
  charge(items: number): void;
  origin: Origin;
}
export interface Command {
  id: string;
  title: string;
  args: JsonSchema;
  run(project: Project, args: unknown, ctx: Context): CommandResult;
}
export function defineCommand<A>(
  id: string,
  title: string,
  args: Spec<A>,
  run: (p: Project, a: A, c: Context) => CommandResult,
): Command {
  return {
    id,
    title,
    args,
    run(p, value, ctx) {
      validateArgs(args, value);
      return run(p, value as A, ctx);
    },
  };
}
// A batch can contain both Immer drafts and objects added by earlier commands.
export function cloneItem<T extends object>(item: T): T {
  return structuredClone(isDraft(item) ? current(castDraft(item)) : item);
}
export function lookup<T extends { id: string }>(items: readonly T[] | undefined, id: string) {
  const found = items?.find((item) => item.id === id);
  requireEdit(found, 'NOT_FOUND', '找不到对象 ' + id);
  return found;
}
export function writableTrack(p: Project, id: string) {
  const t = lookup(p.tracks, id);
  requireEdit(!t.locked, 'LOCKED', '轨道已锁定 ' + t.name);
  return t;
}
export function writablePattern(p: Project, id: string) {
  const pattern = lookup(p.patterns, id);
  const owners = new Set(p.regions.filter((r) => r.patternId === id).map((r) => r.trackId));
  for (const track of p.tracks)
    requireEdit(!owners.has(track.id) || !track.locked, 'LOCKED', '片段源用于锁定轨道 ' + track.name);
  return pattern;
}
export function writableRegion(p: Project, id: string) {
  const r = lookup(p.regions, id);
  writableTrack(p, r.trackId);
  return r;
}
