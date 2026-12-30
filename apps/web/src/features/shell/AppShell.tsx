import { Outlet } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useShellStore } from '@/stores/shell-store';
import { Sidebar } from './Sidebar';
import { ActivityStack } from './status/ActivityStack';
import { AppStatusBar } from './status/AppStatusBar';

/** Root views (projects, spaces, library, research, archive, trash, settings): sidebar + content + status bar. */
export function AppShell() {
  const collapsed = useShellStore((s) => s.sidebarCollapsed);
  const toggle = useShellStore((s) => s.toggleSidebar);
  const [instant, setInstant] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      const key = e.key.toLowerCase();
      // ⌘K (command menu) is app-wide: see features/shell/command.
      if (key === 'b') {
        e.preventDefault();
        setInstant(true);
        toggle();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggle]);

  return (
    <div className="flex h-full bg-background">
      <Sidebar
        collapsed={collapsed}
        instant={instant}
        onToggle={() => {
          setInstant(false);
          toggle();
        }}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="relative flex min-h-0 flex-1 flex-col">
          <Outlet />
          <ActivityStack />
        </div>
        <AppStatusBar />
      </div>
    </div>
  );
}
