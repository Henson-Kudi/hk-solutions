import { useIntl } from 'react-intl';
import {
  Button as AriaButton,
  Menu,
  MenuItem,
  MenuSection,
  MenuTrigger,
  Popover,
  Separator,
  type Selection,
} from 'react-aria-components';
import { BusinessMark } from './avatar';
import { CheckIcon, ChevronDownIcon, PlusIcon } from './icons';

export interface SwitcherBusiness {
  readonly id: string;
  readonly name: string;
  readonly initials: string;
  /** The branch, or the country: what tells two alike apart. */
  readonly meta?: string;
}

export interface BusinessSwitcherProps {
  readonly businesses: readonly SwitcherBusiness[];
  readonly currentId: string;
  readonly onSwitch: (id: string) => void;
  /** Shows "Add a business" at the end when given. */
  readonly onAdd?: () => void;
}

const ITEM =
  'group flex cursor-default items-center gap-2.5 rounded-xs px-2.5 py-2 text-body text-ink outline-none data-focused:bg-surface-sunken';

/**
 * The business (and branch) the person works in, at the start of the top
 * bar. The current one is the menu's checked item.
 */
export function BusinessSwitcher({
  businesses,
  currentId,
  onSwitch,
  onAdd,
}: BusinessSwitcherProps) {
  const intl = useIntl();
  const current = businesses.find((b) => b.id === currentId) ?? businesses[0];
  if (current === undefined) return null;
  return (
    <MenuTrigger>
      <AriaButton
        aria-label={intl.formatMessage(
          { id: 'ds.switcher.button' },
          { name: current.name },
        )}
        className="inline-flex h-[34px] max-w-full min-w-0 cursor-default items-center gap-2 rounded-sm border border-border bg-surface px-2.5 text-body font-semibold text-ink outline-none data-hovered:bg-surface-sunken data-focus-visible:outline-2 data-focus-visible:outline-focus-ring"
      >
        <BusinessMark initials={current.initials} size="sm" />
        <span className="truncate">{current.name}</span>
        {current.meta !== undefined && (
          <span className="hidden truncate font-normal text-ink-muted sm:inline">
            {current.meta}
          </span>
        )}
        <ChevronDownIcon className="shrink-0 text-ink-muted" />
      </AriaButton>
      <Popover
        placement="bottom start"
        className="max-h-96 min-w-64 overflow-auto rounded-sm border border-border bg-surface-raised p-1 shadow-2 outline-none data-entering:animate-pop-in"
      >
        {/* MenuTrigger names the menu after its button. */}
        <Menu className="outline-none">
          <MenuSection
            selectionMode="single"
            disallowEmptySelection
            selectedKeys={[current.id]}
            onSelectionChange={(keys: Selection) => {
              if (keys === 'all') return;
              const [first] = keys;
              if (first !== undefined && String(first) !== current.id)
                onSwitch(String(first));
            }}
          >
            {businesses.map((business) => (
              <MenuItem
                key={business.id}
                id={business.id}
                textValue={business.name}
                className={ITEM}
              >
                <BusinessMark initials={business.initials} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-semibold">
                    {business.name}
                  </span>
                  {business.meta !== undefined && (
                    <span className="truncate text-caption text-ink-muted">
                      {business.meta}
                    </span>
                  )}
                </span>
                <CheckIcon className="invisible size-4 shrink-0 text-brand-ink group-data-selected:visible" />
              </MenuItem>
            ))}
          </MenuSection>
          {onAdd !== undefined && (
            <>
              <Separator className="my-1 border-t border-border" />
              <MenuSection>
                <MenuItem id="add-business" onAction={onAdd} className={ITEM}>
                  <span className="inline-grid size-7 place-items-center text-ink-muted">
                    <PlusIcon />
                  </span>
                  {intl.formatMessage({ id: 'ds.switcher.add' })}
                </MenuItem>
              </MenuSection>
            </>
          )}
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}
