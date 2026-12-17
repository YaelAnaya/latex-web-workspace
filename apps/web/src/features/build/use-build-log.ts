import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { EVENT_TYPES, useProjectEvents } from '@/features/editor-shell/lib/events';
import { fetchLogChunk } from './api';
import { initialLogState, LogFollower, type LogState } from './lib/log-follow';

/** Polling fallback while the build runs (the `build.log_available` event is the fast path). */
const POLL_MS = 1500;

const IDLE: LogState = initialLogState('');
const noopSubscribe = () => () => {};
const idleSnapshot = () => IDLE;

/**
 * Follows the log of `buildId` incrementally by byte offset. Polls while the
 * build is active, reacts to `build.log_available` events, and makes one last
 * pass when the build ends so the tail is never lost. Works without the
 * events socket (TRD §5: logs never depend on the WS).
 */
export function useBuildLog(projectId: string, buildId: string | null, active: boolean): LogState {
  // Constructing a follower has no side effects; fetching starts in the effect below.
  const follower = useMemo(() => (buildId ? new LogFollower(buildId, fetchLogChunk(projectId)) : null), [projectId, buildId]);

  useEffect(() => {
    if (!follower) return;
    follower.start();
    // Fetch now (mount / build switched / build just ended: catch the tail), then poll while running.
    void follower.poke();
    const timer = active ? window.setInterval(() => void follower.poke(), POLL_MS) : undefined;
    return () => {
      window.clearInterval(timer);
      follower.stop();
    };
  }, [follower, active]);

  useProjectEvents(projectId, [EVENT_TYPES.BUILD_LOG_AVAILABLE], (event) => {
    if (follower && event.data.buildId === buildId) void follower.poke();
  });

  return useSyncExternalStore(follower?.subscribe ?? noopSubscribe, follower?.getSnapshot ?? idleSnapshot, idleSnapshot);
}
