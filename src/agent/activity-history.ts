import type { ActivityEntry, ActivitySettings } from './activity-types';

export function activitySettings(input?: Partial<ActivitySettings> | null): ActivitySettings {
  return {
    mode: input?.mode === 'follow' || input?.mode === 'silent' ? input.mode : 'standard',
    motion: input?.motion === 'subtle' || input?.motion === 'off' ? input.motion : 'full',
    historyLimit: [100, 500, 1000].includes(input?.historyLimit ?? 0) ? input!.historyLimit! : 1000,
  };
}

// Replace in-flight tickets, only collapsing consecutive equivalent successful reads.
export function addActivity(entries: ActivityEntry[], entry: ActivityEntry, limit: number) {
  const rest = entries.filter(e => e.id !== entry.id);
  const last = rest[0];
  if (entry.category === 'query' && entry.status === 'success' && last?.status === 'success'
    && last.category === 'query' && last.sessionId === entry.sessionId && last.clientId === entry.clientId
    && last.command === entry.command && last.revision === entry.revision && last.summary === entry.summary
    && Math.abs(entry.startedAt - last.startedAt) < 1500 && JSON.stringify(last.args) === JSON.stringify(entry.args)) {
    rest.shift();
    entry = { ...entry, repeat: (last.repeat ?? 1) + 1 };
  }
  return [entry, ...rest].slice(0, limit);
}
