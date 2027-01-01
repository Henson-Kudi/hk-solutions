import { cx } from '../lib/cx';
import { PersonIcon } from './icons';

export interface AvatarProps {
  /** One or two letters; a person's outline when left out. */
  readonly initials?: string;
  /** The person's name, for screen readers; leave out beside a visible name. */
  readonly label?: string;
}

/** A person: their initials in a circle, or an outline until they are known. */
export function Avatar({ initials, label }: AvatarProps) {
  return (
    <span
      role={label === undefined ? undefined : 'img'}
      aria-label={label}
      aria-hidden={label === undefined ? true : undefined}
      className="inline-grid size-8 shrink-0 place-items-center rounded-full bg-brand-subtle text-caption font-semibold text-brand-ink"
    >
      {initials ?? <PersonIcon />}
    </span>
  );
}

/** A business: its initials on the brand colour, always beside its name. */
export function BusinessMark({
  initials,
  size = 'md',
}: {
  readonly initials: string;
  readonly size?: 'sm' | 'md';
}) {
  return (
    <span
      aria-hidden="true"
      className={cx(
        'inline-grid shrink-0 place-items-center rounded-sm bg-brand font-bold text-on-brand',
        size === 'md' ? 'size-7 text-caption' : 'size-5 text-[10px]',
      )}
    >
      {initials}
    </span>
  );
}
