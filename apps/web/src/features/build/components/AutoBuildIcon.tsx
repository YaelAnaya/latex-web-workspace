import type { SVGProps } from 'react';

/**
 * Automatic build glyph: the Build "play" triangle wrapped in a circular arrow ("runs again by
 * itself"). Drawn on lucide's 24px grid so it sits next to lucide icons at the same weight.
 */
export function AutoBuildIcon({ strokeWidth = 1.5, ...props }: SVGProps<SVGSVGElement> & { strokeWidth?: number }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
      <path d="M21 3v5h-5" />
      <path d="M10 8.8v6.4a.6.6 0 0 0 .92.5l4.8-3.2a.6.6 0 0 0 0-1l-4.8-3.2a.6.6 0 0 0-.92.5z" />
    </svg>
  );
}
