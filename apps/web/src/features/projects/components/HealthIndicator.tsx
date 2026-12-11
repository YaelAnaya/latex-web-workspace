import { CircleCheckIcon, CircleDashedIcon, CircleXIcon, TriangleAlertIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useHealth } from '../api';

/** Discreet server/toolchain status (UX brief §2 Welcome). Icon + text, not colour alone. */
export function HealthIndicator() {
  const { t } = useTranslation();
  const health = useHealth();
  let icon = <CircleDashedIcon aria-hidden className="size-3.5" />;
  let label = t('health.checking');
  if (health.isError) {
    icon = <CircleXIcon aria-hidden className="size-3.5 text-error" />;
    label = t('health.offline');
  } else if (health.data) {
    const degraded = health.data.status !== 'ok' || !health.data.ready;
    icon = degraded ? (
      <TriangleAlertIcon aria-hidden className="size-3.5 text-warning" />
    ) : (
      <CircleCheckIcon aria-hidden className="size-3.5 text-success" />
    );
    label = t(degraded ? 'health.degraded' : 'health.ok', { version: health.data.version });
  }
  return (
    <p role="status" className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
      {icon}
      {label}
    </p>
  );
}
