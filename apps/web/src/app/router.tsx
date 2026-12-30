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
import { isConfigSection, type ConfigSectionId } from '@/features/config/lib/sections';
import { projectQueryOptions } from '@/features/projects/api';
import { AppShell } from '@/features/shell/AppShell';
import { NotFound, RootErrorBoundary, RootLayout } from '@/routes/root';
import { AppLayout } from '@/routes/app-layout';
import { ProjectsPage } from '@/routes/projects';
import { RoutePending } from '@/routes/pending';
import { validateResearchSearch } from '@/features/research/lib/findings';
import { validateLibrarySearch } from '@/features/library/lib/library-search';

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

export const spaceViewRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/spaces/$spaceId',
  component: lazyRouteComponent(() => import('@/routes/space-view'), 'SpaceViewPage'),
});

export const libraryRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/library',
  validateSearch: validateLibrarySearch,
  component: lazyRouteComponent(() => import('@/routes/library'), 'LibraryPage'),
});

/** The PDF of a reference with its notes, full screen (ADR-0017). */
export const readerRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/library/$referenceId/read',
  component: lazyRouteComponent(() => import('@/routes/reader'), 'ReaderPage'),
});

export const researchRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/research',
  component: lazyRouteComponent(() => import('@/routes/research'), 'ResearchPage'),
});

export const projectResearchRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/projects/$projectId/research',
  validateSearch: validateResearchSearch,
  loader: ({ context, params }) => context.queryClient.ensureQueryData(projectQueryOptions(params.projectId, context.api)),
  pendingComponent: RoutePending,
  component: lazyRouteComponent(() => import('@/routes/project-research'), 'ProjectResearchPage'),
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
  /** `?s=` is the open section; anything unknown falls back to the first one. */
  validateSearch: (search: Record<string, unknown>): { s?: ConfigSectionId } => (isConfigSection(search.s) ? { s: search.s } : {}),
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

export const editorRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/projects/$projectId',
  loader: ({ context, params }) => context.queryClient.ensureQueryData(projectQueryOptions(params.projectId, context.api)),
  pendingComponent: RoutePending,
  errorComponent: lazyRouteComponent(() => import('@/routes/editor-error'), 'EditorError'),
  component: lazyRouteComponent(() => import('@/routes/editor'), 'EditorPage'),
});

export const routeTree = rootRoute.addChildren([
  indexRoute,
  appRoute.addChildren([
    shellRoute.addChildren([projectsRoute, spaceViewRoute, libraryRoute, researchRoute, archiveRoute, trashRoute, configRoute, projectSettingsRoute, projectResearchRoute]),
    editorRoute,
    readerRoute,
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
