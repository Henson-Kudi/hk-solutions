import type { ReactNode } from 'react';
import { cx } from '../lib/cx';
import { AlertIcon, CheckIcon, InfoIcon, WarningIcon } from './icons';

export type BannerTone = 'info' | 'positive' | 'warning' | 'danger';

export interface BannerProps {
  readonly tone?: BannerTone;
  /** What happened, in a few words. */
  readonly title: string;
  /** What it means and what to do. */
  readonly children?: ReactNode;
  /**
   * Read out as soon as it appears: set it for a banner that shows after the
   * page has loaded (a failed save), not for one that is there from the start.
   */
  readonly announce?: boolean;
}

const TONES: Record<
  BannerTone,
  { box: string; icon: string; Icon: typeof InfoIcon }
> = {
  info: {
    box: 'bg-brand-subtle border-brand/25',
    icon: 'text-brand-ink',
    Icon: InfoIcon,
  },
  positive: {
    box: 'bg-positive-subtle border-positive/30',
    icon: 'text-positive',
    Icon: CheckIcon,
  },
  warning: {
    box: 'bg-warning-subtle border-warning/30',
    icon: 'text-warning',
    Icon: WarningIcon,
  },
  danger: {
    box: 'bg-danger-subtle border-danger/30',
    icon: 'text-danger',
    Icon: AlertIcon,
  },
};

/** A message about the page or the task, with an icon so tone is not colour alone. */
export function Banner({
  tone = 'info',
  title,
  children,
  announce = false,
}: BannerProps) {
  const { box, icon, Icon } = TONES[tone];
  return (
    <div
      role={announce ? (tone === 'danger' ? 'alert' : 'status') : undefined}
      className={cx(
        'flex items-start gap-3 rounded-md border px-4 py-3 text-body text-ink',
        box,
      )}
    >
      <Icon className={cx('mt-0.5 size-[18px] shrink-0', icon)} />
      <div className="min-w-0 flex-1">
        <p className="m-0 font-semibold">{title}</p>
        {children !== undefined && (
          <div className="mt-0.5 text-ink-muted">{children}</div>
        )}
      </div>
    </div>
  );
}
