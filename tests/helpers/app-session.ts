import { arrangementTrackVisibility } from '../../src/core/arrangement-track-visibility';
import { ProjectSession } from '../../src/core/session/session';
import { registry } from '../../src/core/commands/registry';
import { applyMixerTrack } from '../../src/core/commands/domains/arrangement';
import type { Project } from '../../src/core/types';
import type { HistoryEntry } from '../../src/core/edit-history';

interface Harness {
  projectRef?: { current: Project };
  history?: { current: HistoryEntry[] };
  future?: { current: HistoryEntry[] };
  setProject?: (project: Project) => void;
  setRevision?: (fn: (n: number) => number) => void;
}
// These source-level fixtures simulate a React render. Reuse their observable
// store/stack boundaries so existing assertions exercise the production session.
export function appCallback(scope: object, code: string) {
  const h = scope as Harness;
  const make = () => {
    const s = new ProjectSession(h.projectRef!.current);
    if (h.history) Object.assign(s, { history: h.history });
    if (h.future) Object.assign(s, { future: h.future });
    s.subscribe(() => {
      h.projectRef!.current = s.project;
      h.setProject?.(s.project);
      h.setRevision?.((v) => v + 1);
    });
    return s;
  };
  let session: ProjectSession | undefined;
  const boundary = new Proxy({} as ProjectSession, {
    get(_target, key) {
      const s = (session ??= make());
      s.project = h.projectRef!.current;
      const v = Reflect.get(s, key);
      return typeof v === 'function' ? v.bind(s) : v;
    },
  });
  // Single-source fixtures have no multi-roll lens. A focus-aware fixture
  // must supply the matching projection and state setter with its scope.
  const bindings = { arrangementTrackVisibility, isolated: false, multi: undefined, resetAudioTools: () => {}, selectedGlobalChord: undefined, ...scope, session: boundary, applyMixerTrack, registry };
  return Function(...Object.keys(bindings), code)(...Object.values(bindings));
}
