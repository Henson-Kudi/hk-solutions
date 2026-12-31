import { useId, type ReactNode } from 'react';
import { useIntl } from 'react-intl';
import { Link } from 'react-aria-components';
import { cx } from '../lib/cx';
import { BusinessMark } from './avatar';
import { LockIcon } from './icons';

export interface NavItem {
  readonly id: string;
  readonly label: string;
  /** Followed through ClientProvider's navigate, so the app's router. */
  readonly href: string;
  readonly icon?: ReactNode;
  readonly isCurrent?: boolean;
  /** Not in the business's plan: shown quieter, with a lock, still a link. */
  readonly isLocked?: boolean;
  /** At the end of the row: a count. */
  readonly end?: ReactNode;
}

export interface NavGroup {
  readonly id: string;
  /** Leave out for the first group (Home, Sell). */
  readonly label?: string;
  readonly items: readonly NavItem[];
}

export interface SideNavProps {
  readonly business: { readonly name: string; readonly initials: string };
  readonly groups: readonly NavGroup[];
}

/** The app's main navigation, in the sidebar and in the phone menu. */
export function SideNav({ business, groups }: SideNavProps) {
  const intl = useIntl();
  const notInPlanId = useId();
  return (
    <nav
      aria-label={intl.formatMessage({ id: 'ds.shell.navigation' })}
      className="flex min-w-0 flex-col px-2.5 py-3"
    >
      <div className="flex min-w-0 items-center gap-2.5 px-2 pt-1 pb-3 font-semibold text-ink">
        <BusinessMark initials={business.initials} />
        <span className="truncate">{business.name}</span>
      </div>
      {groups.map((group) => (
        <Group key={group.id} group={group} notInPlanId={notInPlanId} />
      ))}
      {/* A locked item's description: its name stays its visible label. */}
      <span id={notInPlanId} hidden>
        {intl.formatMessage({ id: 'ds.nav.notInPlan' })}
      </span>
    </nav>
  );
}

function Group({
  group,
  notInPlanId,
}: {
  readonly group: NavGroup;
  readonly notInPlanId: string;
}) {
  const labelId = useId();
  return (
    <>
      {group.label !== undefined && (
        <div
          id={labelId}
          className="px-2.5 pt-3.5 pb-1.5 text-caption font-medium text-ink-subtle"
        >
          {group.label}
        </div>
      )}
      <ul
        aria-labelledby={group.label === undefined ? undefined : labelId}
        className="m-0 flex list-none flex-col gap-0.5 p-0"
      >
        {group.items.map((item) => (
          <li key={item.id}>
            <Link
              href={item.href}
              aria-current={item.isCurrent ? 'page' : undefined}
              aria-describedby={item.isLocked ? notInPlanId : undefined}
              className={cx(
                'flex h-[34px] min-w-0 items-center gap-2.5 rounded-sm px-2.5 text-body font-medium whitespace-nowrap no-underline outline-none [&_svg]:size-[18px] [&_svg]:shrink-0',
                'data-hovered:bg-surface-sunken data-hovered:text-ink data-focus-visible:outline-2 data-focus-visible:outline-focus-ring',
                item.isCurrent
                  ? 'bg-brand-subtle font-semibold text-brand-ink'
                  : item.isLocked
                    ? 'text-ink-subtle'
                    : 'text-ink-muted',
              )}
            >
              {item.icon}
              <span className="truncate">{item.label}</span>
              {(item.isLocked || item.end !== undefined) && (
                <span className="ms-auto flex items-center gap-1.5">
                  {item.end}
                  {item.isLocked && <LockIcon className="size-3.5" />}
                </span>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
