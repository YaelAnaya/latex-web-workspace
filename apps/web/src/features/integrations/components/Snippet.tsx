import { CheckIcon, CopyIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';

/** A command or configuration to copy. */
export function Snippet({ title, description, text, copyLabel, testId }: { title: string; description: string; text: string; copyLabel: string; testId: string }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-1.5">
      <h3 id={headingId} className="text-sm font-medium">
        {title}
      </h3>
      <p className="text-[12px] text-muted-foreground">{description}</p>
      <pre tabIndex={0} className="overflow-auto rounded-md border border-border bg-muted px-3 py-2 font-mono text-[12px]" data-testid={testId}>
        <code>{text}</code>
      </pre>
      <div>
        <CopyButton text={text} label={copyLabel} />
      </div>
    </section>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };
  const Icon = copied ? CheckIcon : CopyIcon;
  return (
    <>
      <Button type="button" variant="outline" size="sm" onClick={() => void copy()}>
        <Icon data-icon="inline-start" />
        {label}
      </Button>
      <span role="status" className="sr-only">
        {copied ? t('integrations.agents.copied') : ''}
      </span>
    </>
  );
}
