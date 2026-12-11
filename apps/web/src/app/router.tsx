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
import { AUTH_CHECK, checkAuth } from '@/lib/auth';
import { safeRedirect } from '@/lib/safe-redirect';
import { LoginPage } from '@/routes/login';
import { NotFound, RootErrorBoundary, RootLayout } from '@/routes/root';
import { AuthenticatedLayout } from '@/routes/authenticated';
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

interface LoginSearch {
  redirect?: string;
}

export const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  validateSearch: (search: Record<string, unknown>): LoginSearch =>
    typeof search.redirect === 'string' ? { redirect: safeRedirect(search.redirect) } : {},
  beforeLoad: async ({ context, search }) => {
    // Already signed in → skip the form. Network errors fall through to the form.
    const state = await checkAuth(context.api, context.queryClient).catch(() => AUTH_CHECK.UNAUTHENTICATED);
    if (state === AUTH_CHECK.AUTHENTICATED) throw redirect({ href: safeRedirect(search.redirect) });
  },
  component: LoginPage,
});

/** Pathless layout: every child requires a browser session (401 → /login). */
const authenticatedRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'authenticated',
  beforeLoad: async ({ context, location }) => {
    const state = await checkAuth(context.api, context.queryClient);
    if (state === AUTH_CHECK.UNAUTHENTICATED) {
      throw redirect({ to: '/login', search: { redirect: location.href } });
    }
  },
  component: AuthenticatedLayout,
});

export const projectsRoute = createRoute({
  getParentRoute: () => authenticatedRoute,
  path: '/projects',
  loader: ({ context }) => {
    // Prefetch without blocking: the page renders its own loading/error states.
    void context.queryClient.prefetchQuery(projectsQueryOptions(context.api));
  },
  component: ProjectsPage,
});

export const workspaceRoute = createRoute({
  getParentRoute: () => authenticatedRoute,
  path: '/projects/$projectId',
  loader: ({ context, params }) => context.queryClient.ensureQueryData(projectQueryOptions(params.projectId, context.api)),
  pendingComponent: RoutePending,
  errorComponent: lazyRouteComponent(() => import('@/routes/workspace-error'), 'WorkspaceError'),
  component: lazyRouteComponent(() => import('@/routes/workspace'), 'WorkspacePage'),
});

export const projectSettingsRoute = createRoute({
  getParentRoute: () => authenticatedRoute,
  path: '/projects/$projectId/settings',
  loader: ({ context, params }) => context.queryClient.ensureQueryData(projectQueryOptions(params.projectId, context.api)),
  pendingComponent: RoutePending,
  component: lazyRouteComponent(() => import('@/routes/project-settings'), 'ProjectSettingsPage'),
});

export const settingsRoute = createRoute({
  getParentRoute: () => authenticatedRoute,
  path: '/settings',
  component: lazyRouteComponent(() => import('@/routes/settings'), 'SettingsPage'),
});

export const routeTree = rootRoute.addChildren([
  indexRoute,
  loginRoute,
  authenticatedRoute.addChildren([projectsRoute, workspaceRoute, projectSettingsRoute, settingsRoute]),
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
