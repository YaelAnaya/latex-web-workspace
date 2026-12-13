import type { ApiClient } from '@latexws/api-client';
import type { QueryClient } from '@tanstack/react-query';
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  lazyRouteComponent,
  redirect,
  type RouterHistory,
} from '@tanstack/react-router';
import { projectQueryOptions } from '@/features/projects/api';
import { AppShell } from '@/features/shell/AppShell';
import { NotFound, RootErrorBoundary, RootLayout } from '@/routes/root';
import { AppLayout } from '@/routes/app-layout';
import { ProjectsPage } from '@/routes/projects';
import { RoutePending } from '@/routes/pending';

export interface RouterContext {
  queryClient: QueryClient;
  api: ApiClient;
}

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: RootLayout,
  notFoundComponent: NotFound,
  errorComponent: RootErrorBoundary,
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  beforeLoad: () => {
    throw redirect({ to: '/projects' });
  },
});

/** Pathless layout shared by every page (no login: the API only accepts local same-origin access). */
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'app',
  component: AppLayout,
});

/** Root views share the sidebar shell; the editor (below) is full screen. */
const shellRoute = createRoute({
  getParentRoute: () => appRoute,
  id: 'shell',
  component: AppShell,
});

export const projectsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/projects',
  component: ProjectsPage,
});

export const workspaceViewRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/workspaces/$workspaceId',
  component: lazyRouteComponent(() => import('@/routes/workspace-view'), 'WorkspaceViewPage'),
});

export const libraryRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/library',
  component: lazyRouteComponent(() => import('@/routes/library'), 'LibraryPage'),
});

export const archiveRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/archive',
  component: lazyRouteComponent(() => import('@/routes/lifecycle-views'), 'ArchivePage'),
});

export const trashRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/trash',
  component: lazyRouteComponent(() => import('@/routes/lifecycle-views'), 'TrashPage'),
});

export const configRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/config',
  component: lazyRouteComponent(() => import('@/routes/config'), 'ConfigPage'),
});

/** Old address of the settings page. */
const settingsRedirectRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/settings',
  beforeLoad: () => {
    throw redirect({ to: '/config' });
  },
});

export const projectSettingsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/projects/$projectId/settings',
  loader: ({ context, params }) => context.queryClient.ensureQueryData(projectQueryOptions(params.projectId, context.api)),
  pendingComponent: RoutePending,
  component: lazyRouteComponent(() => import('@/routes/project-settings'), 'ProjectSettingsPage'),
});

export const workspaceRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/projects/$projectId',
  loader: ({ context, params }) => context.queryClient.ensureQueryData(projectQueryOptions(params.projectId, context.api)),
  pendingComponent: RoutePending,
  errorComponent: lazyRouteComponent(() => import('@/routes/workspace-error'), 'WorkspaceError'),
  component: lazyRouteComponent(() => import('@/routes/workspace'), 'WorkspacePage'),
});

export const routeTree = rootRoute.addChildren([
  indexRoute,
  appRoute.addChildren([
    shellRoute.addChildren([projectsRoute, workspaceViewRoute, libraryRoute, archiveRoute, trashRoute, configRoute, projectSettingsRoute]),
    workspaceRoute,
    settingsRedirectRoute,
  ]),
]);

export function createAppRouter(context: RouterContext, history?: RouterHistory) {
  return createRouter({
    routeTree,
    context,
    ...(history ? { history } : {}),
    defaultPreload: 'intent',
    // Loader data is owned by TanStack Query; let it decide freshness.
    defaultPreloadStaleTime: 0,
    defaultPendingMs: 300,
    scrollRestoration: true,
  });
}

export type AppRouter = ReturnType<typeof createAppRouter>;

declare module '@tanstack/react-router' {
  interface Register {
    router: AppRouter;
  }
}
