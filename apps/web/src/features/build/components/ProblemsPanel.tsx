import { CircleAlertIcon, CircleCheckIcon, ClockAlertIcon, InfoIcon, TriangleAlertIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Toggle } from '@/components/ui/toggle';
import { revealLocation } from '@/features/editor/editor-context';
import type { DiagnosticSeverity } from '@/lib/api-contract';
import { useErrorMessage } from '@/lib/use-error-message';
import { cn } from '@/lib/utils';
import { countProblems, DEFAULT_FILTER, filterProblems, SOURCE_FILTERS, type Problem, type ProblemFilter, type SourceFilter } from '../lib/problems';
import type { ProblemsState } from '../use-problems';

const SEVERITY_GROUPS: { key: 'errors' | 'warnings' | 'info'; severities: DiagnosticSeverity[] }[] = [
  { key: 'errors', severities: ['error'] },
  { key: 'warnings', severities: ['warning'] },
  { key: 'info', severities: ['info', 'hint'] },
];

function SeverityIcon({ severity }: { severity: DiagnosticSeverity }) {
  if (severity === 'error') return <CircleAlertIcon aria-hidden className="size-4 shrink-0 text-error" />;
  if (severity === 'warning') return <TriangleAlertIcon aria-hidden className="size-4 shrink-0 text-warning" />;
  return <InfoIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />;
}

export interface ProblemsPanelProps {
  state: ProblemsState;
  activePath: string | null;
  notify: (message: string) => void;
}

/** Problems tab (FR-09): merged build + LSP list, filters, stale badges, click to reveal. */
export function ProblemsPanel({ state, activePath, notify }: ProblemsPanelProps) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const [filter, setFilter] = useState<ProblemFilter>(DEFAULT_FILTER);
  const visible = filterProblems(state.problems, filter, activePath);
  const counts = countProblems(state.problems);

  const toggleSeverities = (severities: DiagnosticSeverity[], on: boolean) =>
    setFilter((f) => {
      const next = new Set(f.severities);
      for (const s of severities) {
        if (on) next.add(s);
        else next.delete(s);
      }
      return { ...f, severities: next };
    });

  const reveal = async (problem: Problem) => {
    if (!problem.path || !problem.range) return;
    const ok = await revealLocation({ path: problem.path, range: problem.range });
    if (!ok) notify(t('build.problems.revealFailed', { path: problem.path }));
  };

  const staleText = (p: Problem) =>
    p.source === 'lsp' ? t('build.problems.staleLsp') : p.staleReason === 'dirty' ? t('build.problems.staleDirty') : t('build.problems.staleChanged');

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div role="toolbar" aria-label={t('build.problems.filters')} className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border px-2 py-1 text-[12px]">
        <div role="radiogroup" aria-label={t('build.problems.source')} className="flex rounded-md border border-border p-0.5">
          {(
            [
              [SOURCE_FILTERS.ALL, t('build.problems.sourceAll')],
              [SOURCE_FILTERS.BUILD, t('build.problems.sourceBuild')],
              [SOURCE_FILTERS.LSP, t('build.problems.sourceLsp')],
            ] as [SourceFilter, string][]
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={filter.source === value}
              onClick={() => setFilter((f) => ({ ...f, source: value }))}
              className={cn(
                'h-6 rounded-sm px-2 text-[12px] focus-visible:outline-2 focus-visible:outline-ring',
                filter.source === value ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <span aria-hidden className="mx-1 h-4 w-px bg-border" />
        <div role="group" aria-label={t('build.problems.severityFilter')} className="flex items-center gap-0.5">
          {SEVERITY_GROUPS.map((group) => (
            <Toggle
              key={group.key}
              size="sm"
              pressed={group.severities.every((s) => filter.severities.has(s))}
              onPressedChange={(on) => toggleSeverities(group.severities, on)}
              className="h-6 text-[12px]"
            >
              <SeverityIcon severity={group.severities[0]!} />
              {t(`build.problems.${group.key}`)}
              <span className="tabular-nums text-muted-foreground">{counts[group.key === 'errors' ? 'error' : group.key === 'warnings' ? 'warning' : 'info']}</span>
            </Toggle>
          ))}
        </div>
        <span aria-hidden className="mx-1 h-4 w-px bg-border" />
        <Toggle size="sm" pressed={filter.currentFileOnly} onPressedChange={(on) => setFilter((f) => ({ ...f, currentFileOnly: on }))} className="h-6 text-[12px]">
          {t('build.problems.currentFile')}
        </Toggle>
        {state.buildStale && (
          <span className="ml-auto flex items-center gap-1 text-warning">
            <ClockAlertIcon aria-hidden className="size-3.5" />
            {t('build.problems.buildStale')}
          </span>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        {state.buildError ? (
          <p role="alert" className="px-3 py-2 text-[13px] text-error">
            {errorMessage(state.buildError)}
          </p>
        ) : null}
        {state.problems.length === 0 ? (
          <p className="flex items-center gap-2 px-3 py-2 text-[13px] text-muted-foreground">
            <CircleCheckIcon aria-hidden className="size-4 text-success" />
            {t('workspace.panel.noProblems')}
          </p>
        ) : visible.length === 0 ? (
          <p className="px-3 py-2 text-[13px] text-muted-foreground">{t('build.problems.filteredOut')}</p>
        ) : (
          <ul aria-label={t('build.problems.list')} className="py-0.5 text-[13px]">
            {visible.map((p) => {
              const located = p.path !== null && p.range !== null;
              const location = p.path ? (p.range ? `${p.path}:${p.range.start.line + 1}` : p.path) : t('build.problems.noLocation');
              const content = (
                <>
                  <SeverityIcon severity={p.severity} />
                  <span className="sr-only">{t(`build.problems.severity.${p.severity}`)}:</span>
                  <span className={cn('min-w-0 flex-1 truncate select-text', p.stale && 'text-muted-foreground')} title={p.message}>
                    {p.message}
                  </span>
                  {p.stale && (
                    <Badge variant="outline" className="h-4 border-warning px-1 text-[11px] text-warning" title={staleText(p)}>
                      {t('build.problems.stale')}
                      <span className="sr-only">: {staleText(p)}</span>
                    </Badge>
                  )}
                  <span className="shrink-0 font-mono text-[12px] text-muted-foreground">{location}</span>
                  <span className="w-12 shrink-0 text-right text-[11px] text-muted-foreground">{p.source === 'lsp' ? 'TexLab' : (p.tool ?? 'TeX')}</span>
                </>
              );
              return (
                <li key={p.id}>
                  {located ? (
                    <button
                      type="button"
                      onClick={() => void reveal(p)}
                      className="flex w-full items-center gap-2 px-3 py-1 text-left select-text hover:bg-muted focus-visible:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                    >
                      {content}
                    </button>
                  ) : (
                    <div className="flex w-full items-center gap-2 px-3 py-1">{content}</div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
