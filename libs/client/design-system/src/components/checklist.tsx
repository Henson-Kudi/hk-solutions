import { useIntl } from 'react-intl';
import { cx } from '../lib/cx';

export interface ChecklistItem {
  readonly id: string;
  readonly label: string;
  readonly met: boolean;
}

export interface ChecklistProps {
  /** What the list checks, for screen readers: "Password rules". */
  readonly label: string;
  readonly items: readonly ChecklistItem[];
}

/**
 * Rules that tick as they are met: a password's, as the person types. Two
 * columns, a ring that fills; each rule says "met" or "not yet" to screen
 * readers, and the list is not read out on every key, only when asked.
 */
export function Checklist({ label, items }: ChecklistProps) {
  const intl = useIntl();
  return (
    <ul
      aria-label={label}
      className="m-0 grid list-none grid-cols-2 gap-x-4 gap-y-1 p-0 text-caption"
    >
      {items.map((item) => (
        <li
          key={item.id}
          className={cx(
            'flex items-center gap-1.5',
            item.met ? 'text-positive' : 'text-ink-muted',
          )}
        >
          <span
            aria-hidden="true"
            className={cx(
              'size-3 shrink-0 rounded-full border',
              item.met
                ? 'border-positive bg-positive shadow-[inset_0_0_0_2px_var(--surface)]'
                : 'border-border-control',
            )}
          />
          {item.label}
          <span className="sr-only">
            {', '}
            {intl.formatMessage({
              id: item.met ? 'ds.checklist.met' : 'ds.checklist.unmet',
            })}
          </span>
        </li>
      ))}
    </ul>
  );
}
