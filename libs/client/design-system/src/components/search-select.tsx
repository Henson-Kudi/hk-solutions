import type { Ref } from 'react';
import { useIntl } from 'react-intl';
import {
  Button as AriaButton,
  ComboBox,
  Input,
  ListBox,
  ListBoxItem,
  Popover,
  useFilter,
  type Key,
} from 'react-aria-components';
import { FieldHint, FieldLabel, FieldProblem, INPUT_CLASS } from './field';
import { CheckIcon, ChevronDownIcon } from './icons';

export interface SearchSelectItem {
  readonly id: string;
  /** What the person types to find it, and sees. */
  readonly label: string;
  /** A second line: a code, a phone number, a balance. */
  readonly description?: string;
}

export interface SearchSelectProps<Item extends SearchSelectItem> {
  readonly label: string;
  readonly items: readonly Item[];
  /** The chosen item's id, or null for none. */
  readonly selectedId: string | null;
  readonly onSelect: (id: string | null) => void;
  readonly placeholder?: string;
  readonly description?: string;
  readonly error?: string;
  readonly isRequired?: boolean;
  readonly isDisabled?: boolean;
  /** Said when nothing matches: name what to do, as "Add a customer". */
  readonly emptyMessage?: string;
  /** Called when focus leaves the field. */
  readonly onBlur?: () => void;
  /** The text box itself, for a form that moves focus to a wrong field. */
  readonly inputRef?: Ref<HTMLInputElement>;
}

/**
 * A select to type in: customers, products, accounts, tax codes. Matching
 * ignores case and accents, by the locale's rules ("eloise" finds
 * "Éloïse"), and keyboard, screen readers and right to left come from
 * React Aria's ComboBox.
 */
export function SearchSelect<Item extends SearchSelectItem>({
  label,
  items,
  selectedId,
  onSelect,
  placeholder,
  description,
  error,
  isRequired,
  isDisabled,
  emptyMessage,
  onBlur,
  inputRef,
}: SearchSelectProps<Item>) {
  const intl = useIntl();
  const { contains } = useFilter({ sensitivity: 'base' });
  return (
    <ComboBox
      defaultItems={items}
      selectedKey={selectedId}
      onSelectionChange={(key: Key | null) =>
        onSelect(key === null ? null : String(key))
      }
      defaultFilter={contains}
      allowsEmptyCollection
      isRequired={isRequired}
      isDisabled={isDisabled}
      isInvalid={error !== undefined}
      onBlur={onBlur}
      className="flex min-w-0 flex-col gap-1.5"
    >
      <FieldLabel isRequired={isRequired}>{label}</FieldLabel>
      <div className="relative flex">
        <Input
          ref={inputRef}
          placeholder={placeholder}
          className={`${INPUT_CLASS} pe-9`}
        />
        <AriaButton
          aria-label={intl.formatMessage({ id: 'ds.searchSelect.showOptions' })}
          className="absolute inset-y-0 end-0 flex w-9 items-center justify-center rounded-e-sm text-ink-muted outline-none data-focus-visible:outline-2 data-focus-visible:outline-focus-ring"
        >
          <ChevronDownIcon />
        </AriaButton>
      </div>
      <FieldHint>{description}</FieldHint>
      <FieldProblem>{error}</FieldProblem>
      <Popover className="max-h-72 w-(--trigger-width) overflow-auto rounded-sm border border-border bg-surface-raised shadow-2 data-entering:animate-pop-in">
        <ListBox<Item>
          className="p-1 outline-none"
          renderEmptyState={() => (
            <p className="px-3 py-2 text-body text-ink-subtle">
              {emptyMessage ??
                intl.formatMessage({ id: 'ds.searchSelect.noMatches' })}
            </p>
          )}
        >
          {(item) => (
            <ListBoxItem
              id={item.id}
              textValue={item.label}
              className="group flex cursor-default items-center gap-2 rounded-xs px-3 py-2 text-body text-ink outline-none data-focused:bg-brand-subtle data-selected:font-semibold"
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{item.label}</span>
                {item.description !== undefined && (
                  <span className="truncate text-caption font-normal text-ink-muted">
                    {item.description}
                  </span>
                )}
              </span>
              <CheckIcon className="invisible size-4 shrink-0 text-brand-ink group-data-selected:visible" />
            </ListBoxItem>
          )}
        </ListBox>
      </Popover>
    </ComboBox>
  );
}
