import { LoadingState } from '@/components/app/QueryState';

export function RoutePending() {
  return <LoadingState className="h-full" />;
}
