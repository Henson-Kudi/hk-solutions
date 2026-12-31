import type { ReactNode } from 'react';
import { useIntl } from 'react-intl';
import {
  Button as AriaButton,
  Menu,
  MenuItem,
  MenuTrigger,
  Popover,
} from 'react-aria-components';
import { cx } from '../lib/cx';
import { Button } from './button';
import { MoreIcon } from './icons';

export interface ActionMenuItem {
  readonly id: string;
  readonly label: string;
  /** Deleting, cancelling: in red, and best followed by a Dialog. */
  readonly isDanger?: boolean;
  readonly isDisabled?: boolean;
}

export interface ActionMenuProps {
  readonly items: readonly ActionMenuItem[];
  readonly onAction: (id: string) => void;
  /** The button's name; "More actions" when left out. */
  readonly label?: string;
  /** What the button shows instead of the three dots, as an Avatar. */
  readonly trigger?: ReactNode;
}

const POPOVER =
  'min-w-48 overflow-auto rounded-sm border border-border bg-surface-raised p-1 shadow-2 outline-none data-entering:animate-pop-in';

/** A row's or a page's less common actions, and the account menu. */
export function ActionMenu({
  items,
  onAction,
  label,
  trigger,
}: ActionMenuProps) {
  const intl = useIntl();
  const name = label ?? intl.formatMessage({ id: 'ds.menu.more' });
  return (
    <MenuTrigger>
      {trigger === undefined ? (
        <Button variant="ghost" iconOnly aria-label={name}>
          <MoreIcon />
        </Button>
      ) : (
        <AriaButton
          aria-label={name}
          className="rounded-full outline-none data-focus-visible:outline-2 data-focus-visible:outline-offset-2 data-focus-visible:outline-focus-ring"
        >
          {trigger}
        </AriaButton>
      )}
      <Popover placement="bottom end" className={POPOVER}>
        <Menu
          items={items}
          onAction={(key) => onAction(String(key))}
          className="outline-none"
        >
          {(item) => (
            <MenuItem
              id={item.id}
              isDisabled={item.isDisabled}
              className={cx(
                'cursor-default rounded-xs px-3 py-2 text-body outline-none data-disabled:opacity-45 data-focused:bg-surface-sunken',
                item.isDanger ? 'text-danger' : 'text-ink',
              )}
            >
              {item.label}
            </MenuItem>
          )}
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}
