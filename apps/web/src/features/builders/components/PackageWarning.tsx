import { TriangleAlertIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import type { MissingPackage, PreambleInfo } from '../lib/preamble';

interface PackageWarningProps {
  missing: readonly MissingPackage[];
  preamble: PreambleInfo;
  /** Packages the generated code needs (for the "could not check" note). */
  needed: readonly string[];
}

/** Warns about packages the active buffer's preamble does not load; says so when it cannot tell. */
export function PackageWarning({ missing, preamble, needed }: PackageWarningProps) {
  const { t } = useTranslation();
  if (needed.length === 0) return null;
  if (!preamble.known) {
    return (
      <Alert role="status">
        <TriangleAlertIcon aria-hidden />
        <AlertTitle>{t('builders.packages.unknownTitle')}</AlertTitle>
        <AlertDescription>{t('builders.packages.unknown', { packages: needed.join(', ') })}</AlertDescription>
      </Alert>
    );
  }
  if (missing.length === 0) return null;
  return (
    <Alert role="status">
      <TriangleAlertIcon aria-hidden />
      <AlertTitle>{t('builders.packages.missingTitle')}</AlertTitle>
      <AlertDescription>
        {missing.map((item) => (
          <p key={item.package}>
            {t('builders.packages.missing', { package: item.package })} <code className="font-mono">{`\\usepackage{${item.package}}`}</code>
          </p>
        ))}
      </AlertDescription>
    </Alert>
  );
}
