import { cn } from '@/lib/utils';
import './states.css';

export type IllustrationKind = 'projects' | 'library' | 'pdf' | 'citations' | 'files' | 'outline' | 'history' | 'proposals' | 'archive' | 'trash' | 'workspace' | 'references';

/**
 * Square line art for empty states: 1.5 stroke, currentColor, one accent stroke in the primary
 * colour; strokes draw once on first render (reduced motion: drawn already).
 */
export function Illustration({ kind, className }: { kind: IllustrationKind; className?: string }) {
  const accent = 'text-primary';
  return (
    <svg viewBox="0 0 160 120" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square" aria-hidden className={cn('state-draw h-24 w-auto text-foreground/60', className)}>
      {kind === 'projects' && (
        <>
          <rect x="34" y="22" width="76" height="84" />
          <rect x="44" y="14" width="76" height="84" className="text-foreground/40" stroke="currentColor" />
          <rect x="54" y="6" width="76" height="84" fill="var(--background)" />
          <line x1="64" y1="22" x2="110" y2="22" />
          <line x1="64" y1="32" x2="120" y2="32" />
          <line x1="64" y1="40" x2="116" y2="40" />
          <line x1="64" y1="48" x2="100" y2="48" />
          <polyline points="64,66 74,76 92,58" className={accent} stroke="currentColor" />
        </>
      )}
      {kind === 'workspace' && (
        <>
          <path d="M30 40 L80 20 L130 40 L80 60 Z" />
          <path d="M30 60 L80 80 L130 60" className="text-foreground/40" stroke="currentColor" />
          <path d="M30 80 L80 100 L130 80" className={accent} stroke="currentColor" />
        </>
      )}
      {kind === 'pdf' && (
        <>
          <rect x="44" y="8" width="72" height="96" />
          <line x1="56" y1="24" x2="92" y2="24" />
          <line x1="56" y1="36" x2="104" y2="36" />
          <line x1="56" y1="44" x2="104" y2="44" />
          <line x1="56" y1="52" x2="88" y2="52" />
          <path d="M70 70 h22 l-12 12 l12 12 h-22" className={accent} stroke="currentColor" />
        </>
      )}
      {(kind === 'citations' || kind === 'library') && (
        <>
          <path d="M24 30 h48 v70 h-48 z" />
          <path d="M88 30 h48 v70 h-48 z" />
          <path d="M72 30 q8 -8 16 0" />
          <path d="M38 52 q0 -10 10 -10 M38 52 h10 v10 h-10 z" className={accent} stroke="currentColor" />
          <line x1="96" y1="48" x2="128" y2="48" />
          <line x1="96" y1="58" x2="124" y2="58" />
          <line x1="96" y1="68" x2="128" y2="68" />
        </>
      )}
      {kind === 'files' && (
        <>
          <path d="M28 34 h36 l8 10 h60 v60 h-104 z" />
          <line x1="44" y1="64" x2="116" y2="64" className="text-foreground/40" stroke="currentColor" />
          <line x1="44" y1="76" x2="104" y2="76" className="text-foreground/40" stroke="currentColor" />
          <line x1="44" y1="88" x2="92" y2="88" className={accent} stroke="currentColor" />
        </>
      )}
      {kind === 'outline' && (
        <>
          <line x1="40" y1="24" x2="120" y2="24" />
          <line x1="54" y1="44" x2="120" y2="44" />
          <line x1="54" y1="60" x2="110" y2="60" />
          <line x1="68" y1="76" x2="116" y2="76" className="text-foreground/40" stroke="currentColor" />
          <line x1="54" y1="96" x2="104" y2="96" className={accent} stroke="currentColor" />
          <polyline points="40,24 40,96 54,96" className="text-foreground/40" stroke="currentColor" />
        </>
      )}
      {kind === 'history' && (
        <>
          <circle cx="56" cy="26" r="7" />
          <circle cx="56" cy="94" r="7" />
          <circle cx="104" cy="60" r="7" className={accent} stroke="currentColor" />
          <line x1="56" y1="33" x2="56" y2="87" />
          <path d="M56 46 q0 14 41 14" />
        </>
      )}
      {kind === 'proposals' && (
        <>
          <rect x="30" y="20" width="70" height="48" />
          <path d="M44 68 l-6 14 l18 -14" />
          <rect x="62" y="52" width="70" height="48" fill="var(--background)" className={accent} stroke="currentColor" />
          <line x1="74" y1="68" x2="120" y2="68" />
          <line x1="74" y1="80" x2="110" y2="80" />
        </>
      )}
      {kind === 'archive' && (
        <>
          <rect x="28" y="24" width="104" height="20" />
          <path d="M36 44 v56 h88 v-56" />
          <line x1="66" y1="62" x2="94" y2="62" className={accent} stroke="currentColor" />
        </>
      )}
      {kind === 'trash' && (
        <>
          <line x1="36" y1="30" x2="124" y2="30" />
          <path d="M66 30 v-10 h28 v10" />
          <path d="M44 30 l6 74 h60 l6 -74" />
          <line x1="70" y1="48" x2="70" y2="88" className="text-foreground/40" stroke="currentColor" />
          <line x1="90" y1="48" x2="90" y2="88" className={accent} stroke="currentColor" />
        </>
      )}
      {kind === 'references' && (
        <>
          <circle cx="62" cy="54" r="26" />
          <line x1="81" y1="73" x2="110" y2="102" className={accent} stroke="currentColor" />
          <line x1="50" y1="48" x2="74" y2="48" />
          <line x1="50" y1="60" x2="68" y2="60" />
        </>
      )}
    </svg>
  );
}
