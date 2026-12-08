import { useSyncExternalStore, type ComponentProps } from 'react';
import { PianoRoll } from './PianoRoll';
import type { AgentActivityStore } from './use-agent-activity';

export function AgentPianoRoll({ activity, ...props }: ComponentProps<typeof PianoRoll> & { activity: AgentActivityStore }) {
  const visual = useSyncExternalStore(activity.subscribe, activity.getVisual);
  return <PianoRoll {...props} agentVisual={visual} onCloseAgentGame={activity.closeGame} />;
}
