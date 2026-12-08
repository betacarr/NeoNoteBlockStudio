import { useLayoutEffect, useRef, type RefObject } from 'react';
import { createTempoMap } from '../core/time';
import type { AudioClip, Project, Region, Track } from '../core/types';

export interface ClipPlacement {
  project: Project;
  regions?: readonly Region[];
  audioClips?: readonly AudioClip[];
}

/** Paint one outline for the whole operation after the destination lanes have mounted. */
export function ClipPlacementOutline({ pending, project, tracks, trackTop, scale }: {
  pending: RefObject<ClipPlacement | null>; project: Project; tracks: readonly Track[]; trackTop: number; scale: number;
}) {
  const outline = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const placement = pending.current;
    pending.current = null;
    const node = outline.current;
    if (!node || placement?.project !== project || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const rows = new Map(tracks.map((track, i) => [track.id, i]));
    let left = Infinity, right = 0, top = Infinity, bottom = 0;
    function include(trackId: string, start: number, end: number, audio: boolean) {
      const row = rows.get(trackId);
      if (row === undefined) return;
      const x = start * scale, y = trackTop + row * 52 + (audio ? 3 : 4);
      left = Math.min(left, x);
      right = Math.max(right, x + Math.max(audio ? 14 : 12, (end - start) * scale));
      top = Math.min(top, y);
      bottom = Math.max(bottom, y + (audio ? 46 : 44));
    }
    for (const region of placement.regions ?? []) include(region.trackId, region.start, region.start + region.length, false);
    if (placement.audioClips?.length) {
      const timing = createTempoMap(project);
      for (const clip of placement.audioClips) include(clip.trackId, clip.start, timing.tick(timing.seconds(clip.start) + clip.durationSeconds), true);
    }
    if (!Number.isFinite(left)) return;
    Object.assign(node.style, { left: left + 'px', top: top + 'px', width: (right - left) + 'px', height: (bottom - top) + 'px' });
    node.hidden = false;
    const anim = node.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120, easing: 'ease-out' });
    anim.onfinish = () => { node.hidden = true; };
    return () => { anim.cancel(); node.hidden = true; };
  }, [pending, project, scale, tracks, trackTop]);
  return <div ref={outline} className="clip-placement-outline" aria-hidden="true" hidden />;
}
