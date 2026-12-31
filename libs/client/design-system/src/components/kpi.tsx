import type { ReactNode } from 'react';
import { cx } from '../lib/cx';
import { ArrowDownIcon, ArrowUpIcon } from './icons';

export interface KpiTrend {
  readonly direction: 'up' | 'down';
  /** The change in words and figures, as "+12% on last month". */
  readonly text: string;
  /**
   * Whether the change is good news. Colour follows this, not the
   * direction: sales up is good, expenses up is not.
   */
  readonly isGood: boolean;
}

export interface KpiTileProps {
  readonly label: string;
  /** The figure: an Amount, a count, a percentage. */
  readonly value: ReactNode;
  /** A quiet line under it, as "12 invoices". */
  readonly meta?: string;
  readonly trend?: KpiTrend;
}

/** One headline figure of a dashboard. */
export function KpiTile({ label, value, meta, trend }: KpiTileProps) {
  const Arrow = trend?.direction === 'down' ? ArrowDownIcon : ArrowUpIcon;
  return (
    <div className="min-w-0 rounded-md border border-border bg-surface p-4">
      <dt className="text-label text-ink-muted">{label}</dt>
      <dd className="m-0 mt-1 truncate text-h1 tabular-nums text-ink">
        {value}
      </dd>
      {(meta !== undefined || trend !== undefined) && (
        <dd className="m-0 mt-0.5 flex flex-wrap items-center gap-1.5 text-caption text-ink-subtle">
          {trend !== undefined && (
            <span
              className={cx(
                'inline-flex items-center gap-0.5 font-semibold tabular-nums',
                trend.isGood ? 'text-positive' : 'text-danger',
              )}
            >
              <Arrow className="size-3.5" />
              {trend.text}
            </span>
          )}
          {meta}
        </dd>
      )}
    </div>
  );
}

/** A row of tiles that wraps on narrow screens. */
export function KpiGrid({ children }: { readonly children: ReactNode }) {
  return (
    <dl className="m-0 grid grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-3">
      {children}
    </dl>
  );
}
