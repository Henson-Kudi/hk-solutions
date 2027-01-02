import type { ReactNode } from 'react';
import { cx } from '../lib/cx';

/**
 * The colour of a mark: what kind of thing it is, the same everywhere.
 * Never the only sign of it: the row's words say it too.
 */
export type MarkTone = 'brand' | 'navy' | 'sand' | 'mint';

// Fixed colours, the same in both themes: ink-inverse would turn dark on
// navy and green in the dark theme. Pale sky on navy is 8.0:1, on green
// 4.7:1; sand is too light for white (2.9:1), so navy letters (5.2:1).
const TONES: Record<MarkTone, string> = {
  brand: 'bg-brand text-on-brand',
  navy: 'bg-navy-700 text-sky-100',
  sand: 'bg-sand-500 text-navy-900',
  mint: 'bg-mint-600 text-sky-100',
};

/** One or two letters on a colour, beside the name they stand for. */
export function Mark({
  initials,
  tone = 'brand',
}: {
  readonly initials: string;
  readonly tone?: MarkTone;
}) {
  return (
    <span
      aria-hidden="true"
      className={cx(
        'inline-grid size-9 shrink-0 place-items-center rounded-sm text-caption font-bold',
        TONES[tone],
      )}
    >
      {initials}
    </span>
  );
}

export interface ListItem {
  readonly id: string;
  readonly title: string;
  /** What tells two alike apart: the kind, the currency. */
  readonly meta?: string;
  readonly mark?: { readonly initials: string; readonly tone?: MarkTone };
  /** A short fact at the end: a balance, a state. */
  readonly aside?: string;
  /** A button at the very end: Edit. */
  readonly action?: ReactNode;
}

export interface ItemListProps {
  /** The list's name for screen readers. */
  readonly label: string;
  readonly items: readonly ListItem[];
  /** Shown in place of the list when it is empty. */
  readonly empty?: ReactNode;
}

/**
 * Things of one kind, one row each, with their own buttons: the tills,
 * banks and wallets of a business; later its branches or its accounts.
 * A row is not a link; its action is.
 */
export function ItemList({ label, items, empty }: ItemListProps) {
  if (items.length === 0 && empty !== undefined)
    return (
      <div className="rounded-md border border-dashed border-border-strong px-4 py-6 text-center text-ink-muted">
        {empty}
      </div>
    );
  return (
    <ul
      aria-label={label}
      className="m-0 flex list-none flex-col overflow-hidden rounded-md border border-border p-0"
    >
      {items.map((item) => (
        <li
          key={item.id}
          className="flex min-w-0 items-center gap-3 border-b border-border bg-surface px-4 py-3 last:border-b-0"
        >
          {item.mark !== undefined && (
            <Mark initials={item.mark.initials} tone={item.mark.tone} />
          )}
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate font-semibold text-ink">
              {item.title}
            </span>
            {item.meta !== undefined && (
              <span className="truncate text-caption text-ink-muted">
                {item.meta}
              </span>
            )}
          </span>
          {item.aside !== undefined && (
            <span className="hidden shrink-0 text-caption text-ink-muted sm:inline">
              {item.aside}
            </span>
          )}
          {item.action !== undefined && (
            <span className="shrink-0">{item.action}</span>
          )}
        </li>
      ))}
    </ul>
  );
}
