import { Outlet } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useShellStore } from '@/stores/shell-store';
import { Sidebar } from './Sidebar';
import { VIEW_FILTER_ID } from './ViewHeader';

/** Root views (projects, workspaces, library, archive, trash, settings): sidebar + content. */
export function AppShell() {
  const collapsed = useShellStore((s) => s.sidebarCollapsed);
  const toggle = useShellStore((s) => s.toggleSidebar);
  const [instant, setInstant] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      const key = e.key.toLowerCase();
      if (key === 'b') {
        e.preventDefault();
        setInstant(true);
        toggle();
      } else if (key === 'k') {
        // ⌘K: jump to the current view's search box.
        const input = document.getElementById(VIEW_FILTER_ID);
        if (input) {
          e.preventDefault();
          input.focus();
        }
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
        <Outlet />
      </div>
    </div>
  );
}
