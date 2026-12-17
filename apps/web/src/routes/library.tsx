import { LibraryBigIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DataTable } from '@/components/app/DataTable';
import { FilterInput, ViewHeader, ViewTabs } from '@/features/shell/ViewHeader';

interface LibraryRow {
  key: string;
}

/** /library: the shared reference bank. Phase 2 fills it (import, edit, inspector, use in projects). */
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
            <ViewTabs tabs={[{ id: 'all', label: t('views.tabs.allReferences'), count: 0 }]} value="all" onChange={() => undefined} />
            <FilterInput value={query} onChange={setQuery} />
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
            { id: 'key', header: c('key'), className: 'w-44', cell: (r) => r.key },
            { id: 'title', header: c('title'), cell: () => null },
            { id: 'authors', header: c('authors'), className: 'w-[22%]', cell: () => null },
            { id: 'year', header: c('year'), className: 'w-16', align: 'right', cell: () => null },
            { id: 'type', header: c('type'), className: 'w-24', cell: () => null },
            { id: 'projects', header: c('projects'), className: 'w-28', align: 'right', cell: () => null },
          ]}
          empty={{ illustration: 'library', title: t('views.library.empty'), description: t('views.library.emptyDescription') }}
        />
      </main>
    </div>
  );
}
