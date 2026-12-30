import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { Collection, Reference, Tag } from '@/lib/api-contract';
import { queryKeys } from '@/lib/query-keys';
import type { ReadingState, TagColor } from './lib/organise';

/** Collections, tags and marks (ADR-0016). None of it is in a `.bib`: no project is refreshed. */

export const useCollections = () =>
  useQuery({
    queryKey: queryKeys.library.collections(),
    queryFn: async ({ signal }): Promise<Collection[]> => (await api.typed.GET('/api/v1/library/collections', { signal })).data!.items,
  });

export const useTags = () =>
  useQuery({
    queryKey: queryKeys.library.tags(),
    queryFn: async ({ signal }): Promise<Tag[]> => (await api.typed.GET('/api/v1/library/tags', { signal })).data!.items,
  });

function useLibraryMutation<V, R>(mutationFn: (variables: V) => Promise<R>) {
  const queryClient = useQueryClient();
  return useMutation({ mutationFn, onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.library.all() }) });
}

export interface OrganiseChanges {
  addCollectionIds?: string[];
  removeCollectionIds?: string[];
  addTagIds?: string[];
  removeTagIds?: string[];
  favorite?: boolean;
  readingState?: ReadingState;
}

export const useOrganise = () =>
  useLibraryMutation(async ({ referenceIds, changes }: { referenceIds: string[]; changes: OrganiseChanges }): Promise<Reference[]> => (await api.typed.POST('/api/v1/library/references/batch/organize', { body: { referenceIds, ...changes } })).data!.items);

export const useCreateCollection = () => useLibraryMutation(async (body: { name: string; parentId?: string }): Promise<Collection> => (await api.typed.POST('/api/v1/library/collections', { body })).data!);
export const useUpdateCollection = () =>
  useLibraryMutation(async ({ collectionId, ...body }: { collectionId: string; name?: string; parentId?: string | null }): Promise<Collection> => (await api.typed.PATCH('/api/v1/library/collections/{collectionId}', { params: { path: { collectionId } }, body })).data!);
export const useDeleteCollection = () => useLibraryMutation(async (collectionId: string): Promise<void> => void (await api.typed.DELETE('/api/v1/library/collections/{collectionId}', { params: { path: { collectionId } } })));

export const useCreateTag = () => useLibraryMutation(async (body: { name: string; color: TagColor }): Promise<Tag> => (await api.typed.POST('/api/v1/library/tags', { body })).data!);
export const useUpdateTag = () => useLibraryMutation(async ({ tagId, ...body }: { tagId: string; name?: string; color?: TagColor }): Promise<Tag> => (await api.typed.PATCH('/api/v1/library/tags/{tagId}', { params: { path: { tagId } }, body })).data!);
export const useDeleteTag = () => useLibraryMutation(async (tagId: string): Promise<void> => void (await api.typed.DELETE('/api/v1/library/tags/{tagId}', { params: { path: { tagId } } })));
