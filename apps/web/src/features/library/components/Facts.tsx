import { ExternalLinkIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { authorList } from '../lib/reference';
import type { LibraryRow } from '../lib/library-row';
import { useEntryType } from '../use-entry-type';

/** Title and authors, as the reader meets the article. */
export function ArticleHeading({ row }: { row: LibraryRow }) {
  const { t, i18n } = useTranslation();
  return (
    <>
      <h3 className={cn('text-[16px] leading-6 font-semibold text-balance break-words', !row.title && 'font-normal text-muted-foreground')}>{row.title ?? t('views.library.untitled')}</h3>
      {row.authors && <p className="mt-1 text-[13px] leading-5 text-pretty break-words text-muted-foreground">{authorList(row.authors, i18n.language)}</p>}
    </>
  );
}

/** Label and value on one shared grid, so every section of the pane lines up. */
export function Facts({ children }: { children: ReactNode }) {
  return <dl className="mt-3 text-[13px] leading-5">{children}</dl>;
}
export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[104px_minmax(0,1fr)] gap-x-3 py-1">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

export function ExternalLink({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={cn('inline-flex max-w-full items-center gap-1 text-primary hover:underline focus-visible:underline', className)}>
      <span className="truncate">{children}</span>
      <ExternalLinkIcon aria-hidden strokeWidth={1.5} className="size-3 shrink-0" />
    </a>
  );
}

/** What the entry says about the article. Missing data is left out: the BibTeX below shows what there is. */
export function ArticleFacts({ row, doi }: { row: LibraryRow; doi: string | null | undefined }) {
  const { t } = useTranslation();
  const typeLabel = useEntryType();
  return (
    <>
      {row.venue && <Fact label={t('views.library.inspector.venue')}>{row.venue}</Fact>}
      {row.year && (
        <Fact label={t('views.library.inspector.year')}>
          <span className="tabular-nums">{row.year}</span>
        </Fact>
      )}
      <Fact label={t('views.library.inspector.type')}>{typeLabel(row.entryType)}</Fact>
      {doi ? (
        <Fact label={t('views.library.inspector.doi')}>
          <ExternalLink href={`https://doi.org/${doi}`} className="font-mono text-[12px]">
            {doi}
          </ExternalLink>
        </Fact>
      ) : (
        row.url && (
          <Fact label={t('views.library.inspector.link')}>
            <ExternalLink href={row.url}>{row.url.replace(/^https?:\/\/(www\.)?/, '')}</ExternalLink>
          </Fact>
        )
      )}
    </>
  );
}
