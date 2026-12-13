import { BookMarkedIcon, CalendarIcon, FolderClosedIcon, KeyRoundIcon, LibraryBigIcon, TagIcon, TypeIcon, UsersIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DataTable } from '@/components/app/DataTable';
import { FilterInput, ViewHeader } from '@/features/shell/ViewHeader';
import { EmptyRows } from './projects';

interface LibraryRow {
  key: string;
}

/** /library: the shared reference bank. Phase 2 fills it (import, edit, use in projects). */
export function LibraryPage() {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const c = (k: 'key' | 'type' | 'authors' | 'year' | 'title' | 'projects') => t(`views.library.columns.${k}`);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <ViewHeader
        icon={LibraryBigIcon}
        title={t('views.library.title')}
        toolbar={
          <>
            <FilterInput value={query} onChange={setQuery} />
            <span className="ml-auto truncate px-2.5 text-[12px] text-muted-foreground">{t('views.library.description')}</span>
          </>
        }
      />
      <main id="main" tabIndex={-1} className="min-h-0 flex-1 overflow-auto">
        <DataTable<LibraryRow>
          ariaLabel={t('views.library.title')}
          rows={[]}
          getRowId={(r) => r.key}
          getRowLabel={(r) => r.key}
          columns={[
            { id: 'key', header: c('key'), icon: KeyRoundIcon, className: 'w-44', cell: (r) => r.key },
            { id: 'type', header: c('type'), icon: TagIcon, className: 'w-28', cell: () => null },
            { id: 'authors', header: c('authors'), icon: UsersIcon, className: 'w-[22%]', cell: () => null },
            { id: 'year', header: c('year'), icon: CalendarIcon, className: 'w-20', cell: () => null },
            { id: 'title', header: c('title'), icon: TypeIcon, cell: () => null },
            { id: 'projects', header: c('projects'), icon: FolderClosedIcon, className: 'w-40', cell: () => null },
          ]}
          empty={
            <div className="flex flex-col items-center gap-2">
              <BookMarkedIcon aria-hidden strokeWidth={1.5} className="size-5 text-muted-foreground" />
              <EmptyRows title={t('views.library.empty')} description={t('views.library.emptyDescription')} />
            </div>
          }
        />
      </main>
    </div>
  );
}
