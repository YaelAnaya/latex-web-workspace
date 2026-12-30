import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { Annotation, AnnotationColor } from '@/lib/api-contract';
import { queryKeys } from '@/lib/query-keys';

/** Notes and highlights on the PDF of a reference (ADR-0017). They outlive the temporary PDF. */

export type NewAnnotation = Pick<Annotation, 'page' | 'quote' | 'prefix' | 'suffix' | 'comment' | 'color'>;

export const annotationsQueryOptions = (referenceId: string) =>
  queryOptions({
    queryKey: queryKeys.library.annotations(referenceId),
    queryFn: async ({ signal }): Promise<Annotation[]> => (await api.typed.GET('/api/v1/library/references/{referenceId}/annotations', { params: { path: { referenceId } }, signal })).data!.items,
  });
export const useAnnotations = (referenceId: string) => useQuery(annotationsQueryOptions(referenceId));

function useAnnotationMutation<V, R>(referenceId: string, mutationFn: (variables: V) => Promise<R>) {
  const queryClient = useQueryClient();
  return useMutation({ mutationFn, onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.library.annotations(referenceId) }) });
}

export const useCreateAnnotation = (referenceId: string) =>
  useAnnotationMutation(referenceId, async (body: NewAnnotation): Promise<Annotation> => (await api.typed.POST('/api/v1/library/references/{referenceId}/annotations', { params: { path: { referenceId } }, body })).data!);

export const useUpdateAnnotation = (referenceId: string) =>
  useAnnotationMutation(
    referenceId,
    async ({ annotationId, ...body }: { annotationId: string; page?: number; comment?: string; color?: AnnotationColor }): Promise<Annotation> =>
      (await api.typed.PATCH('/api/v1/library/annotations/{annotationId}', { params: { path: { annotationId } }, body })).data!,
  );

export const useDeleteAnnotation = (referenceId: string) =>
  useAnnotationMutation(referenceId, async (annotationId: string): Promise<void> => void (await api.typed.DELETE('/api/v1/library/annotations/{annotationId}', { params: { path: { annotationId } } })));
