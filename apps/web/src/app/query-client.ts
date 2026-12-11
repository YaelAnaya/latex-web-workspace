import { isApiError } from '@latexws/api-client';
import { QueryClient } from '@tanstack/react-query';

export function createAppQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 10_000,
        refetchOnWindowFocus: false,
        // Only retry what the server marks retryable (RFC 9457 `retryable`), never 4xx.
        retry: (failureCount, error) => isApiError(error) && error.retryable && failureCount < 2,
      },
      mutations: {
        // HTTP mutations are retried only if idempotent/keyed (TRD §9): never by default.
        retry: false,
      },
    },
  });
}
