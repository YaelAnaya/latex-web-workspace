import { Outlet } from '@tanstack/react-router';
import { CommandMenu } from '@/features/shell/command/CommandMenu';
import { useGlobalCommandKeys } from '@/features/shell/command/commands';
import { useConnectionMonitor } from '@/lib/use-connection-monitor';

/** Shell shared by every app route: connection monitor, ⌘K command menu and its global keys. */
export function AppLayout() {
  useConnectionMonitor();
  useGlobalCommandKeys();
  return (
    <>
      <Outlet />
      <CommandMenu />
    </>
  );
}
