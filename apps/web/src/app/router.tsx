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
import { projectQueryOptions, projectsQueryOptions } from '@/features/projects/api';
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

export const projectsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/projects',
  loader: ({ context }) => {
    // Prefetch without blocking: the page renders its own loading/error states.
    void context.queryClient.prefetchQuery(projectsQueryOptions(context.api));
  },
  component: ProjectsPage,
});

export const workspaceRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/projects/$projectId',
  loader: ({ context, params }) => context.queryClient.ensureQueryData(projectQueryOptions(params.projectId, context.api)),
  pendingComponent: RoutePending,
  errorComponent: lazyRouteComponent(() => import('@/routes/workspace-error'), 'WorkspaceError'),
  component: lazyRouteComponent(() => import('@/routes/workspace'), 'WorkspacePage'),
});

export const projectSettingsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/projects/$projectId/settings',
  loader: ({ context, params }) => context.queryClient.ensureQueryData(projectQueryOptions(params.projectId, context.api)),
  pendingComponent: RoutePending,
  component: lazyRouteComponent(() => import('@/routes/project-settings'), 'ProjectSettingsPage'),
});

export const settingsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/settings',
  component: lazyRouteComponent(() => import('@/routes/settings'), 'SettingsPage'),
});

export const routeTree = rootRoute.addChildren([
  indexRoute,
  appRoute.addChildren([projectsRoute, workspaceRoute, projectSettingsRoute, settingsRoute]),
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
