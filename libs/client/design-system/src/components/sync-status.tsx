import { useIntl } from 'react-intl';
import { cx } from '../lib/cx';

/** Where this device's changes stand with the server. */
export type SyncState =
  | { readonly kind: 'synced' }
  | { readonly kind: 'pending'; readonly count: number }
  | { readonly kind: 'offline' }
  | { readonly kind: 'error' };

const LOOK: Record<SyncState['kind'], { chip: string; dot: string }> = {
  synced: {
    chip: 'border-border bg-surface text-ink-muted',
    dot: 'bg-positive',
  },
  pending: {
    chip: 'border-border bg-surface text-ink-muted',
    dot: 'bg-warning',
  },
  offline: {
    chip: 'border-warning bg-warning-subtle text-warning',
    dot: 'bg-warning',
  },
  error: {
    chip: 'border-danger bg-danger-subtle text-danger',
    dot: 'bg-danger',
  },
};

/**
 * The sync chip of the top bar. Always words with the colour, and a live
 * status, so a screen reader hears it go offline and come back.
 */
export function SyncStatus({ state }: { readonly state: SyncState }) {
  const intl = useIntl();
  const text =
    state.kind === 'pending'
      ? intl.formatMessage({ id: 'ds.sync.pending' }, { count: state.count })
      : intl.formatMessage({ id: `ds.sync.${state.kind}` });
  const look = LOOK[state.kind];
  return (
    <span
      role="status"
      className={cx(
        'inline-flex h-[26px] items-center gap-1.5 rounded-full border px-2.5 text-caption font-medium whitespace-nowrap',
        look.chip,
      )}
    >
      <span
        aria-hidden="true"
        className={cx('size-2 rounded-full', look.dot)}
      />
      {text}
    </span>
  );
}
