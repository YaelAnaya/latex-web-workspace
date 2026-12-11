import { useEffect } from 'react';
import { CONNECTION, useConnectionStore } from '@/stores/connection-store';

/** Browser online/offline → connection store. The events WebSocket will refine this. */
export function useConnectionMonitor(): void {
  useEffect(() => {
    const setStatus = useConnectionStore.getState().setStatus;
    const online = () => setStatus(CONNECTION.ONLINE);
    const offline = () => setStatus(CONNECTION.OFFLINE);
    window.addEventListener('online', online);
    window.addEventListener('offline', offline);
    return () => {
      window.removeEventListener('online', online);
      window.removeEventListener('offline', offline);
    };
  }, []);
}
