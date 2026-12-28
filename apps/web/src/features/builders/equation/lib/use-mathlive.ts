import { useQuery } from '@tanstack/react-query';
import { loadMathLive } from './load-mathlive';

/** The lazily loaded MathLive module, shared by the field and the static formulas. */
export const useMathLive = () => useQuery({ queryKey: ['mathlive'], queryFn: loadMathLive, staleTime: Infinity, gcTime: Infinity, retry: false });
