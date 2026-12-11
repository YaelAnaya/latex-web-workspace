import { Outlet } from '@tanstack/react-router';
import { useConnectionMonitor } from '@/lib/use-connection-monitor';

/** Shell shared by every app route (connection monitor). */
export function AppLayout() {
  useConnectionMonitor();
  return <Outlet />;
}
