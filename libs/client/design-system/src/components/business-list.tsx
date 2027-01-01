import { useIntl } from 'react-intl';
import { Link } from 'react-aria-components';
import { BusinessMark } from './avatar';
import { Badge, type BadgeTone } from './badge';

export interface ListedBusiness {
  readonly id: string;
  readonly name: string;
  readonly initials: string;
  /** What tells two alike apart: the country, the branches. */
  readonly meta?: string;
  /** The person's role there, or the business's state. */
  readonly badge?: { readonly label: string; readonly tone?: BadgeTone };
  /** Followed through ClientProvider's navigate, so the app's router. */
  readonly href: string;
}

export interface BusinessListProps {
  readonly businesses: readonly ListedBusiness[];
  /** The list's name for screen readers; "Your businesses" when left out. */
  readonly label?: string;
}

/** The businesses a person can open, one row each: "Choose a business". */
export function BusinessList({ businesses, label }: BusinessListProps) {
  const intl = useIntl();
  return (
    <ul
      aria-label={label ?? intl.formatMessage({ id: 'ds.bizlist.label' })}
      className="m-0 flex list-none flex-col overflow-hidden rounded-md border border-border p-0"
    >
      {businesses.map((business) => (
        <li
          key={business.id}
          className="border-b border-border last:border-b-0"
        >
          <Link
            href={business.href}
            className="flex min-w-0 items-center gap-3 bg-surface px-4 py-3 text-ink no-underline outline-none data-focus-visible:outline-2 data-focus-visible:-outline-offset-2 data-focus-visible:outline-focus-ring data-hovered:bg-surface-sunken"
          >
            <BusinessMark initials={business.initials} />
            <span className="flex min-w-0 flex-col">
              <span className="truncate font-semibold">{business.name}</span>
              {business.meta !== undefined && (
                <span className="truncate text-caption text-ink-muted">
                  {business.meta}
                </span>
              )}
            </span>
            {business.badge !== undefined && (
              <span className="ms-auto ps-2">
                <Badge tone={business.badge.tone} dot={false}>
                  {business.badge.label}
                </Badge>
              </span>
            )}
          </Link>
        </li>
      ))}
    </ul>
  );
}
