import { useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { BookOpenIcon, ChevronDownIcon, ChevronRightIcon, PlusIcon, QuoteIcon, RefreshCwIcon, SearchIcon, TriangleAlertIcon } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/components/app/IconButton';
import { Badge } from '@/components/ui/badge';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Button } from '@/components/ui/button';
import { useEditorTabs } from '@/features/editor/editor-context';
import { LANGUAGE_IDS } from '@/features/editor/lib/languages';
import { PanelHeader } from '@/features/projects/components/Explorer';
import { queryKeys } from '@/lib/query-keys';
import { useBibliographyActions, type ActionFailure, type BibliographyActions } from '../use-bibliography-actions';
import { useBibliographyData } from '../use-bibliography-data';
import { CITE_STYLE, citationOptions, type CitationOptions } from '../lib/citation';
import { ISSUE_KIND, filterRecords, type BibIssue, type BibRecord } from '../lib/merge';
import { NewEntryDialog } from './NewEntryDialog';

const PAGE = 100;
const BIB_FILE = /\.bib$/i;

const FAILURE_KEY = {
  'no-tex': 'workspace.bibliography.status.no-tex',
  'read-only': 'workspace.bibliography.status.read-only',
  stale: 'workspace.bibliography.status.stale',
  'open-failed': 'workspace.bibliography.status.open-failed',
} as const satisfies Record<ActionFailure, string>;

const MALFORMED_KEY = {
  'missing-type': 'workspace.bibliography.issue.malformed.missing-type',
  'missing-open': 'workspace.bibliography.issue.malformed.missing-open',
  'missing-key': 'workspace.bibliography.issue.malformed.missing-key',
  'expected-comma': 'workspace.bibliography.issue.malformed.expected-comma',
  'expected-equals': 'workspace.bibliography.issue.malformed.expected-equals',
  'expected-field-name': 'workspace.bibliography.issue.malformed.expected-field-name',
  'expected-value': 'workspace.bibliography.issue.malformed.expected-value',
  'unexpected-eof': 'workspace.bibliography.issue.malformed.unexpected-eof',
} as const;

type Notice = { kind: 'info' | 'error'; text: string };

export function BibliographyPanel({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const data = useBibliographyData(projectId);
  const actions = useBibliographyActions(projectId);
  const { tabs, activePath } = useEditorTabs();
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(PAGE);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [warningsOpen, setWarningsOpen] = useState(false);

  const activeTab = tabs.find((tab) => tab.path === activePath);
  const canCite = activeTab?.languageId === LANGUAGE_IDS.LATEX;
  const defaultFile = activeTab && BIB_FILE.test(activeTab.path) ? activeTab.path : null;

  // A saved .bib changes what the server indexes: refetch when a dirty .bib buffer becomes clean.
  const dirtyBib = tabs.filter((tab) => tab.dirty && BIB_FILE.test(tab.path)).map((tab) => tab.path);
  const previousDirty = useRef(dirtyBib);
  const dirtyKey = dirtyBib.join('\n');
  useEffect(() => {
    const current = dirtyKey === '' ? [] : dirtyKey.split('\n');
    if (previousDirty.current.some((path) => !current.includes(path))) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId).bibliography() });
    }
    previousDirty.current = current;
  }, [dirtyKey, projectId, queryClient]);

  const filtered = useMemo(() => filterRecords(data.records, query), [data.records, query]);
  const visible = filtered.slice(0, shown);
  const multipleFiles = data.files.length > 1;

  const report = (result: { ok: boolean; reason?: ActionFailure }, success: string) =>
    setNotice(result.ok ? { kind: 'info', text: success } : { kind: 'error', text: t(FAILURE_KEY[result.reason ?? 'stale']) });

  const cite = (record: BibRecord, command: Parameters<BibliographyActions['insertCitation']>[1]) => {
    const result = actions.insertCitation(record.key, command);
    setNotice(
      result.ok ? { kind: 'info', text: t('workspace.bibliography.status.cited', { text: result.value }) } : { kind: 'error', text: t(FAILURE_KEY[result.reason]) },
    );
  };

  const openRange = async (path: string, span: BibRecord['range']) => {
    const result = await actions.openRange(path, span);
    if (!result.ok) report(result, '');
    else setNotice(null);
  };

  const hasEntries = data.records.length > 0;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PanelHeader title={t('workspace.bibliography.title')}>
        <IconButton label={t('workspace.bibliography.refresh')} onClick={data.refetch}>
          <RefreshCwIcon />
        </IconButton>
        <IconButton label={t('workspace.bibliography.newEntry')} onClick={() => setDialogOpen(true)}>
          <PlusIcon />
        </IconButton>
      </PanelHeader>
      <div className="px-3 pb-2">
        <label className="relative flex items-center">
          <span className="sr-only">{t('workspace.bibliography.search')}</span>
          <SearchIcon aria-hidden className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground" />
          <input
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setShown(PAGE);
            }}
            placeholder={t('workspace.bibliography.search')}
            className="h-7 w-full rounded-sm border border-input bg-background pr-2 pl-7 text-[12px]"
          />
        </label>
        {hasEntries && (
          <p className="mt-1 text-[11px] text-muted-foreground">
            {t('workspace.bibliography.count', { count: filtered.length })}
            {!canCite && <span> · {t('workspace.bibliography.citeUnavailable')}</span>}
          </p>
        )}
      </div>

      {data.issues.length > 0 && (
        <IssuesList issues={data.issues} open={warningsOpen} onToggle={() => setWarningsOpen((v) => !v)} onOpen={(issue) => void openRange(issue.path, issue.range ?? { start: 0, end: 0 })} />
      )}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {data.error && !hasEntries ? (
          <Empty className="p-4">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <TriangleAlertIcon />
              </EmptyMedia>
              <EmptyTitle className="text-[13px]">{t('workspace.bibliography.loadFailed')}</EmptyTitle>
            </EmptyHeader>
            <EmptyContent>
              <Button size="sm" variant="outline" onClick={data.refetch}>
                {t('common.retry')}
              </Button>
            </EmptyContent>
          </Empty>
        ) : data.loading && !hasEntries ? (
          <p className="px-3 py-2 text-[12px] text-muted-foreground">{t('common.loading')}</p>
        ) : !hasEntries ? (
          <Empty className="p-4">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <BookOpenIcon />
              </EmptyMedia>
              <EmptyTitle className="text-[13px]">{t('workspace.bibliography.empty')}</EmptyTitle>
              <EmptyDescription className="text-[12px]">{t('workspace.bibliography.emptyDescription')}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : filtered.length === 0 ? (
          <Empty className="p-4">
            <EmptyHeader>
              <EmptyTitle className="text-[13px]">{t('workspace.bibliography.noMatches')}</EmptyTitle>
              <EmptyDescription className="text-[12px]">{t('workspace.bibliography.noMatchesDescription')}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <>
            <ul aria-label={t('workspace.bibliography.list')} className="m-0 list-none p-0">
              {visible.map((record) => (
                <EntryRow
                  key={`${record.path}:${record.range.start}`}
                  record={record}
                  showPath={multipleFiles}
                  canCite={canCite}
                  citeOptions={actions.citeOptions}
                  onOpen={() => void openRange(record.path, record.range)}
                  onCite={(command) => cite(record, command)}
                />
              ))}
            </ul>
            {filtered.length > visible.length && (
              <div className="p-2">
                <Button variant="ghost" size="sm" className="w-full" onClick={() => setShown((n) => n + PAGE)}>
                  {t('workspace.bibliography.showMore', { count: filtered.length - visible.length })}
                </Button>
              </div>
            )}
          </>
        )}
      </div>

      <p role="status" aria-live="polite" className={`min-h-0 px-3 py-1 text-[11px] ${notice?.kind === 'error' ? 'text-destructive' : 'text-muted-foreground'}`}>
        {notice?.text}
      </p>

      {dialogOpen && (
        <NewEntryDialog
          files={data.files}
          defaultFile={defaultFile}
          existingKeys={data.keys}
          onClose={() => setDialogOpen(false)}
          onSubmit={async (path, text, key) => {
            const result = await actions.appendEntry(path, text);
            if (result.ok) {
              setDialogOpen(false);
              setNotice({ kind: 'info', text: t('workspace.bibliography.status.added', { key, path }) });
            }
            return result;
          }}
        />
      )}
    </div>
  );
}

interface EntryRowProps {
  record: BibRecord;
  showPath: boolean;
  canCite: boolean;
  citeOptions: () => CitationOptions;
  onOpen: () => void;
  onCite: (command: CitationOptions['ordered'][number]) => void;
}

function EntryRow({ record, showPath, canCite, citeOptions, onOpen, onCite }: EntryRowProps) {
  const { t } = useTranslation();
  const [options, setOptions] = useState(() => citationOptions(CITE_STYLE.NONE));
  const meta = [record.author, record.year].filter(Boolean).join(' · ');
  return (
    <li className="group relative border-b border-border/60">
      <button
        type="button"
        onClick={onOpen}
        title={t('workspace.bibliography.openInEditor')}
        className="flex w-full flex-col gap-0.5 px-3 py-1.5 pr-10 text-left outline-none hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-mono text-[12px] font-medium">{record.key}</span>
          <Badge variant="outline" className="h-4 px-1 text-[10px]">
            {record.type}
          </Badge>
          {record.live && <span className="text-[10px] text-muted-foreground italic">{t('workspace.bibliography.unsaved')}</span>}
        </span>
        <span className="truncate text-[12px]">{record.title ?? t('workspace.bibliography.untitled')}</span>
        {meta && <span className="truncate text-[11px] text-muted-foreground">{meta}</span>}
        {showPath && <span className="truncate font-mono text-[10px] text-muted-foreground">{record.path}</span>}
      </button>
      <div className="absolute top-1 right-1">
        <DropdownMenu onOpenChange={(open) => open && setOptions(citeOptions())}>
          <DropdownMenuTrigger asChild>
            <IconButton label={t('workspace.bibliography.insertCitation', { key: record.key })} disabled={!canCite} side="left">
              <QuoteIcon />
            </IconButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel>{t('workspace.bibliography.citeMenu')}</DropdownMenuLabel>
            {options.ordered.map((command) => (
              <DropdownMenuItem key={command} onSelect={() => onCite(command)}>
                <code className="font-mono">{`\\${command}`}</code>
                {options.suggested.includes(command) && options.style !== CITE_STYLE.NONE && (
                  <span className="ml-auto text-xs text-muted-foreground">{t('workspace.bibliography.suggested')}</span>
                )}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </li>
  );
}

function issueText(issue: BibIssue, t: TFunction): string {
  if (issue.kind === ISSUE_KIND.DUPLICATE) {
    return t('workspace.bibliography.issue.duplicate', {
      key: issue.key ?? '',
      where: issue.reason ?? t('workspace.bibliography.sameFile'),
    });
  }
  if (issue.kind === ISSUE_KIND.UNREADABLE) return t('workspace.bibliography.issue.unreadable', { message: issue.message });
  const known = issue.reason ? MALFORMED_KEY[issue.reason as keyof typeof MALFORMED_KEY] : undefined;
  return known ? t(known) : t('workspace.bibliography.issue.malformed.fallback');
}

function IssuesList({ issues, open, onToggle, onOpen }: { issues: BibIssue[]; open: boolean; onToggle: () => void; onOpen: (issue: BibIssue) => void }) {
  const { t } = useTranslation();
  return (
    <div className="border-y border-border/60 px-3 py-1">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="bibliography-warnings"
        onClick={onToggle}
        className="flex w-full items-center gap-1 text-left text-[12px] text-amber-700 dark:text-amber-400"
      >
        {open ? <ChevronDownIcon aria-hidden className="size-3.5" /> : <ChevronRightIcon aria-hidden className="size-3.5" />}
        <TriangleAlertIcon aria-hidden className="size-3.5" />
        <span className="sr-only">{t('workspace.bibliography.warningsToggle')}: </span>
        {t('workspace.bibliography.warnings', { count: issues.length })}
      </button>
      {open && (
        <ul id="bibliography-warnings" className="m-0 max-h-40 list-none overflow-y-auto p-0 pt-1">
          {issues.map((issue, index) => (
            <li key={`${issue.path}:${issue.kind}:${issue.range?.start ?? index}:${index}`}>
              <button type="button" onClick={() => onOpen(issue)} className="w-full rounded-sm px-1 py-0.5 text-left text-[11px] hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">
                <span className="font-mono text-muted-foreground">
                  {issue.path}
                  {issue.line !== null && ` · ${t('workspace.bibliography.warningLine', { line: issue.line })}`}
                </span>
                <span className="block">{issueText(issue, t)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
