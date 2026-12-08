import { describe, expect, it, vi } from 'vitest';
import { activitySettings, addActivity } from '../src/agent/activity-history';
import type { ActivityEntry } from '../src/agent/activity-types';
import { createProject } from '../src/core/project';
import { ProjectSession } from '../src/core/session/session';
import { captureWorkspace } from '../src/ui/agent-workspace-motion';
import { createAgentActivityStore } from '../src/ui/use-agent-activity';

function read(id: string, patch: Partial<ActivityEntry> = {}): ActivityEntry {
  return { id, sessionId: 'a', clientId: '1', command: 'query.notes', title: '查询', summary: '相同结果',
    revision: 2, startedAt: 1234, args: {trackId:'t'}, status:'success', category:'query', ...patch };
}

describe('agent activity history', () => {
  it('replaces an in-flight request once and folds only back-to-back successful identical reads', () => {
    let rows = [read('1')];
    for (let i = 2; i <= 10; i++) {
      rows = addActivity(rows,read(String(i),{status:'running'}),100);
      expect(rows).toHaveLength(2);
      rows = addActivity(rows,read(String(i)),100);
    }
    expect(rows).toEqual([read('10',{repeat:10})]);
  });
  it.each<Partial<ActivityEntry>>([
    {sessionId:'b'}, {clientId:'2'}, {args:{trackId:'b'}}, {command:'query.pattern'},
    {revision:3}, {summary:'另一个结果'}, {status:'failed'}, {startedAt:5000}, {category:'edit'},
  ])('keeps separate results for %o', patch => {
    expect(addActivity([read('1')],read('2',patch),100)).toHaveLength(2);
  });
  it('preserves concurrent tickets and caps history, newest first', () => {
    let rows: ActivityEntry[] = [];
    for (let i=0;i<1100;i++) rows=addActivity(rows,read(String(i),{category:'edit'}),1000);
    expect(rows).toHaveLength(1000);
    expect(rows.at(-1)?.id).toBe('100');
    rows=addActivity(rows,read('1097',{status:'rollback'}),100);
    expect(rows.slice(0,3).map(e=>e.id)).toEqual(['1097','1099','1098']);
    expect(rows).toHaveLength(100);
  });
  it('sanitizes malformed persisted preferences', () => {
    expect(activitySettings(JSON.parse('{"mode":"write","motion":3,"historyLimit":-1}'))).toEqual(activitySettings());
    expect(activitySettings({mode:'silent',motion:'off',historyLimit:500})).toEqual({mode:'silent',motion:'off',historyLimit:500});
  });
});

describe('agent activity subscriptions', () => {
  it('publishes history without changing the piano visual or settings snapshot', () => {
    const session = new ProjectSession(createProject());
    const activity = createAgentActivityStore(session, { current: null }, vi.fn(), vi.fn());
    const listener = vi.fn();
    const unsubscribe = activity.subscribe(listener);
    const initial = activity.getSnapshot();
    const entry = read('query', { sessionId: session.sessionId, revision: session.revision });
    activity.record({ ...entry, status: 'running' });
    activity.record(entry);

    expect(listener).toHaveBeenCalledTimes(2);
    expect(activity.getSnapshot().entries).toEqual([entry]);
    expect(activity.getSettings()).toBe(initial.settings);
    expect(activity.getVisual()).toBe(initial.visual);

    unsubscribe();
    activity.record(read('another query'));
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('skips workspace target queries for large projects', () => {
    const project = createProject();
    const root = { querySelectorAll: vi.fn(() => []) } as unknown as HTMLElement;
    expect(captureWorkspace(root, project)).toEqual(new Map());
    project.tracks = Array.from({ length: 200 }, () => project.tracks[0]);
    expect(captureWorkspace(root, project)).toBeUndefined();
    expect(root.querySelectorAll).toHaveBeenCalledOnce();
  });
});
