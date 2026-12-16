import type { Note, Region } from '../core/types';

export type ActivityMode = 'silent' | 'standard' | 'follow';
export type MotionLevel = 'off' | 'subtle' | 'full';
export interface ActivitySettings {
  mode: ActivityMode;
  motion: MotionLevel;
  historyLimit: number;
}
export interface NoteChange {
  patternId: string;
  trackId?: string;
  regionId?: string;
  before?: Note;
  after?: Note;
}
export interface GamePoint {
  id: string;
  regionId: string;
  trackId: string;
  patternId: string;
  midi: number;
  absoluteTick: number;
  localTick: number;
  gameTick: number;
  notesAtGameTick: number;
  distinctOnsetsAtGameTick: number;
  errorMs: number;
}
export interface ActivityEntry {
  id: string;
  sessionId: string;
  clientId?: string;
  requestId?: string | number;
  startedAt: number;
  elapsedMs?: number;
  command: string;
  title: string;
  summary: string;
  category: 'query' | 'edit' | 'file' | 'playback' | 'connection';
  status: 'running' | 'success' | 'failed' | 'preview' | 'rollback' | 'unchanged';
  revision: number;
  endRevision?: number;
  repeat?: number;
  trackId?: string;
  regionId?: string;
  patternId?: string;
  range?: { start: number; end: number };
  changes?: NoteChange[];
  regions?: { before?: Region; after?: Region }[];
  counts?: { added: number; removed: number; edited: number };
  details?: { label: string; before?: string; after?: string }[];
  steps?: { command: string; title: string; summary: string; failed?: boolean }[];
  game?: { targetTps: number; points: GamePoint[]; collisionGameTicks: number; sharedGameTicks: number };
  args?: unknown;
  result?: unknown;
  warnings?: string[];
  error?: { code: string; message: string };
}
export interface ActivityVisual {
  entry: ActivityEntry;
  motion: MotionLevel;
  inspectGame?: boolean;
  gamePoint?: GamePoint;
}
