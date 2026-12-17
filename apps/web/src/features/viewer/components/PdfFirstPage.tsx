import { FileTextIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { FirstPage } from '../use-first-page';

/** Thumbnail of a PDF's first page; a neutral page glyph while loading or when there is no PDF. */
export function PdfFirstPage({ page, className, alt }: { page: FirstPage | null; className?: string; alt: string }) {
  if (!page) {
    return (
      <span aria-hidden className={cn('grid aspect-[1/1.414] place-items-center bg-white text-muted-foreground shadow-[0_0_0_1px_rgb(0_0_0/0.08)]', className)}>
        <FileTextIcon strokeWidth={1.25} className="size-1/3" />
      </span>
    );
  }
  return <img src={page.src} alt={alt} className={cn('aspect-[1/1.414] bg-white object-cover object-top shadow-[0_0_0_1px_rgb(0_0_0/0.08)]', className)} />;
}
