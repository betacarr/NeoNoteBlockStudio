import { commitProjectEdit, stepEditHistory } from '../../src/core/edit-history';
import { trackDeleteScope } from '../../src/core/track-management';
import { projectUsesExternalAudio } from '../../src/core/audio-assist';
import { renderNoteEvents } from '../../src/core/project';
import { pianoPasteBounds } from '../../src/ui/piano-edit-feedback';

/** Inert host/UI boundaries for the legacy note-only App callback harnesses.
 * Audio selection begins empty, text has no mounted pending editor, and no
 * cycle is enabled. Actual numeric flush, state and core operations supplied
 * by each fixture override these defaults. Audio/cycle behavior is exercised
 * separately by their dedicated core and UI integration tests.
 */
export function noteOnlyAppHarnessBoundaries() {
  const selectedAudioClipsRef = { current: new Set<string>() };
  return {
    clipPlacement: { current: null }, reportPianoEdit: () => {}, pianoPasteBounds,
    showHub: false, hubVisible: { current: false }, setShowHub: () => {}, setHasWorkspace: () => {}, setHubError: () => {}, rememberProject: () => {},
    commitProjectEdit, stepEditHistory, trackDeleteScope, projectUsesExternalAudio, renderNoteEvents,
    selectedGlobalChord: undefined,
    selectedAudioClipsRef, selectedAudioClips: selectedAudioClipsRef.current,
    primaryAudioClip: '', audioSelectionIssue: '', audioCopyIssue: '',
    audioClipboard: { current: undefined },
    setSelectedAudioClips: (ids: Set<string>) => { selectedAudioClipsRef.current = ids; },
    setPrimaryAudioClip: (_id: string) => {},
    clearAudioSelection: () => { selectedAudioClipsRef.current = new Set(); },
    flushActiveTextInput: () => true,
    lastSaveError: { current: '' },
    seekGeneration: { current: 0 },
    recording: false, cycleEnabled: false, cycleRange: undefined,
    setLoop: (_enabled: boolean) => {},
    finishHeld: { current: () => {} },
    stop: () => {},
  };
}
