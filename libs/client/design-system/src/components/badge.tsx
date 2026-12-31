import type { ReactNode } from 'react';
import { cx } from '../lib/cx';

export type BadgeTone = 'neutral' | 'brand' | 'positive' | 'warning' | 'danger';

export interface BadgeProps {
  readonly tone?: BadgeTone;
  /** The status in words ("Paid", "Overdue"): the colour only repeats it. */
  readonly children: ReactNode;
  /** The small dot before the words; off for counts and labels. */
  readonly dot?: boolean;
}

const TONES: Record<BadgeTone, string> = {
  // A hairline edge, so it shows on a sunken ground and in the dark theme.
  neutral: 'bg-surface-sunken text-ink-muted ring-1 ring-border ring-inset',
  brand: 'bg-brand-subtle text-brand-ink',
  positive: 'bg-positive-subtle text-positive',
  warning: 'bg-warning-subtle text-warning',
  danger: 'bg-danger-subtle text-danger',
};

/** A status pill: an invoice's state, a member's role, a sync state. */
export function Badge({ tone = 'neutral', children, dot = true }: BadgeProps) {
  return (
    <span
      className={cx(
        'inline-flex h-5.5 items-center gap-1.5 rounded-full px-2 text-caption font-medium whitespace-nowrap',
        TONES[tone],
      )}
    >
      {dot && (
        <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      )}
      {children}
    </span>
  );
}
