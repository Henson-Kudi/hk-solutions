import { Button } from '@hk/client/design-system';
import type { ReactNode } from 'react';
import { useIntl } from 'react-intl';

/** The parts the money steps share: sections of rows, and their footer. */

/** A part of the form: its title, what it is for, and its rows. */
export function Section({
  title,
  hint,
  children,
}: {
  readonly title: string;
  readonly hint: string;
  readonly children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3">
      <div>
        <h2 className="m-0 text-h2 text-ink">{title}</h2>
        <p className="m-0 mt-1 text-ink-muted">{hint}</p>
      </div>
      {children}
    </section>
  );
}

/** One line of a list: its fields side by side on a wide screen, and Remove. */
export function Row({
  removeLabel,
  removeText,
  onRemove,
  children,
}: {
  /** Names the line for a screen reader: "Remove capital line 2". */
  readonly removeLabel: string;
  readonly removeText: string;
  readonly onRemove: () => void;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex items-start gap-2 rounded-md border border-border p-3">
      <div className="grid min-w-0 flex-1 gap-3 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        {children}
      </div>
      <div className="pt-6">
        <Button variant="ghost" aria-label={removeLabel} onPress={onRemove}>
          {removeText}
        </Button>
      </div>
    </div>
  );
}

/** Back on one side, the way on on the other. */
export function Footer({
  onBack,
  children,
}: {
  readonly onBack: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  const intl = useIntl();
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-5">
      {onBack === undefined ? (
        <span />
      ) : (
        <Button variant="ghost" size="lg" onPress={onBack}>
          {intl.formatMessage({ id: 'onboarding.back' })}
        </Button>
      )}
      {children}
    </div>
  );
}
