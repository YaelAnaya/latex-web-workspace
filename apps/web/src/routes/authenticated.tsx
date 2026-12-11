import { Outlet } from '@tanstack/react-router';
import { useConnectionMonitor } from '@/lib/use-connection-monitor';

/** Shell for signed-in routes. */
export function AuthenticatedLayout() {
  useConnectionMonitor();
  return <Outlet />;
}
