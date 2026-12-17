import { useCallback, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useHealth } from '@/features/projects/api';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { CONNECTION, useConnectionStore } from '@/stores/connection-store';

export const SERVER_STATES = { OK: 'ok', DEGRADED: 'degraded', OFFLINE: 'offline', CHECKING: 'checking' } as const;
export type ServerState = (typeof SERVER_STATES)[keyof typeof SERVER_STATES];

/** Local server status from /health and the connection store (status bar + activity stack). */
export function useServerStatus() {
  const health = useHealth();
  const connection = useConnectionStore((s) => s.status);
  let state: ServerState = SERVER_STATES.CHECKING;
  if (connection === CONNECTION.OFFLINE || health.isError) state = SERVER_STATES.OFFLINE;
  else if (health.data) state = health.data.status === 'ok' && health.data.ready ? SERVER_STATES.OK : SERVER_STATES.DEGRADED;
  return { state, version: health.data?.version ?? null };
}

/** Round trip to /health, measured on demand (opening the server card, "Check again"). */
export function useServerLatency() {
  const queryClient = useQueryClient();
  const [latency, setLatency] = useState<number | null>(null);
  const measure = useCallback(async () => {
    const start = performance.now();
    try {
      await api.typed.GET('/api/v1/health');
      setLatency(Math.round(performance.now() - start));
    } catch {
      setLatency(null);
    }
    void queryClient.invalidateQueries({ queryKey: queryKeys.health() });
  }, [queryClient]);
  return { latency, measure };
}

/** Where the API listens (same origin in production, proxied by Vite in development). */
export const serverHost = () => window.location.host;
