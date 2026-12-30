import type { AnnotationColor } from '@/lib/api-contract';

export const ANNOTATION_COLORS = ['yellow', 'green', 'blue', 'red'] as const satisfies readonly AnnotationColor[];
export const ANNOTATION_BG: Record<AnnotationColor, string> = { yellow: 'bg-yellow-400', green: 'bg-green-500', blue: 'bg-blue-500', red: 'bg-red-500' };
