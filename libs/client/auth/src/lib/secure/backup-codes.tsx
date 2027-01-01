import { Button, CopyButton } from '@hk/client/design-system';
import { useIntl } from 'react-intl';

export interface BackupCodesProps {
  /** Shown once: core keeps only their hashes. */
  readonly codes: readonly string[];
}

/** The codes as a file to keep, one per line. */
function download(codes: readonly string[], title: string): void {
  if (typeof URL.createObjectURL !== 'function') return;
  const file = new Blob([`${title}\n\n${codes.join('\n')}\n`], {
    type: 'text/plain',
  });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = 'hk-solutions-backup-codes.txt';
  link.click();
  URL.revokeObjectURL(link.href);
}

/**
 * Backup codes to keep: each signs the person in once when their phone is
 * lost (ADR 0087). In two columns, left to right in every language, with
 * Copy and Download.
 */
export function BackupCodes({ codes }: BackupCodesProps) {
  const intl = useIntl();
  const t = (id: string) => intl.formatMessage({ id });
  return (
    <div className="flex flex-col gap-3">
      <ol
        dir="ltr"
        aria-label={t('auth.secure.codesLabel')}
        className="m-0 grid list-none grid-cols-2 gap-x-6 gap-y-2 rounded-md border border-border bg-surface-sunken p-5 font-mono text-h3 text-ink"
      >
        {codes.map((each) => (
          <li key={each}>{each}</li>
        ))}
      </ol>
      <div className="flex flex-wrap items-center gap-2">
        <CopyButton
          text={codes.join('\n')}
          label={t('auth.secure.copyCodes')}
        />
        <Button
          size="sm"
          onPress={() => download(codes, t('auth.secure.codesFile'))}
        >
          {t('auth.secure.downloadCodes')}
        </Button>
      </div>
    </div>
  );
}
