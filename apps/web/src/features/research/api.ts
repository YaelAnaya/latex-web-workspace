import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { ResearchProvider, ResearchProviderUpdate } from '@/lib/api-contract';
import { queryKeys } from '@/lib/query-keys';

/** GET /research/providers: what is enabled and has a key. The keys themselves never come back. */
export const useResearchProviders = () =>
  useQuery({
    queryKey: queryKeys.researchProviders(),
    queryFn: async ({ signal }): Promise<ResearchProvider[]> => {
      const { data } = await api.typed.GET('/api/v1/research/providers', { signal });
      return data!.items;
    },
  });

/** An omitted key stays as it is; `null` removes it. */
export function useUpdateResearchProvider() {
  const queryClient = useQueryClient();
  return useMutation({
    // The variables hold a key: do not keep them in the mutation cache.
    gcTime: 0,
    mutationFn: async ({ provider, ...body }: ResearchProviderUpdate & Pick<ResearchProvider, 'provider'>): Promise<ResearchProvider> => {
      const { data } = await api.typed.PUT('/api/v1/research/providers/{provider}', { params: { path: { provider } }, body });
      return data!;
    },
    onSuccess: (saved) => queryClient.setQueryData<ResearchProvider[]>(queryKeys.researchProviders(), (list) => list?.map((p) => (p.provider === saved.provider ? saved : p))),
  });
}
