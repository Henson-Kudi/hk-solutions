import {
  Button as AriaButton,
  ListBox,
  ListBoxItem,
  Popover,
  Select as AriaSelect,
  SelectValue,
  type Key,
} from 'react-aria-components';
import type { Ref } from 'react';
import { FieldHint, FieldLabel, FieldProblem } from './field';
import { CheckIcon, ChevronDownIcon } from './icons';

export interface SelectOption {
  readonly id: string;
  readonly label: string;
}

export interface SelectProps {
  readonly label: string;
  readonly options: readonly SelectOption[];
  readonly selectedId: string | null;
  readonly onSelect: (id: string | null) => void;
  readonly placeholder?: string;
  readonly description?: string;
  readonly error?: string;
  readonly isRequired?: boolean;
  readonly isDisabled?: boolean;
  /** Called when focus leaves the field. */
  readonly onBlur?: () => void;
  /** The button that opens the list, for a form that moves focus to a wrong field. */
  readonly triggerRef?: Ref<HTMLButtonElement>;
}

/**
 * A choice from a short, known list: a payment method, a country. For a
 * list the person searches (customers, products), use SearchSelect.
 */
export function Select({
  label,
  options,
  selectedId,
  onSelect,
  placeholder,
  description,
  error,
  isRequired,
  isDisabled,
  onBlur,
  triggerRef,
}: SelectProps) {
  return (
    <AriaSelect
      selectedKey={selectedId}
      onSelectionChange={(key: Key | null) =>
        onSelect(key === null ? null : String(key))
      }
      placeholder={placeholder}
      isRequired={isRequired}
      isDisabled={isDisabled}
      isInvalid={error !== undefined}
      onBlur={onBlur}
      className="group flex min-w-0 flex-col gap-1.5"
    >
      <FieldLabel isRequired={isRequired}>{label}</FieldLabel>
      <AriaButton
        ref={triggerRef}
        className="flex h-9 w-full min-w-0 cursor-default items-center justify-between gap-2 rounded-sm border border-border-control bg-surface px-3 text-start text-body text-ink outline-none data-hovered:border-ink-muted data-focus-visible:border-focus-ring data-focus-visible:outline-2 data-focus-visible:outline-focus-ring data-disabled:opacity-45 group-data-invalid:border-danger"
      >
        {/* The chosen option's words only: its own content carries the
            tick, which would wrap here and push the text up. */}
        <SelectValue className="truncate data-placeholder:text-ink-subtle">
          {({ isPlaceholder, selectedText, defaultChildren }) =>
            isPlaceholder ? defaultChildren : selectedText
          }
        </SelectValue>
        <ChevronDownIcon className="shrink-0 text-ink-muted" />
      </AriaButton>
      <FieldHint>{description}</FieldHint>
      <FieldProblem>{error}</FieldProblem>
      <Popover className="max-h-72 w-(--trigger-width) overflow-auto rounded-sm border border-border bg-surface-raised shadow-2 data-entering:animate-pop-in">
        <ListBox items={options} className="p-1 outline-none">
          {(option) => (
            <ListBoxItem
              id={option.id}
              textValue={option.label}
              className="group flex cursor-default items-center gap-2 rounded-xs px-3 py-2 text-body text-ink outline-none data-focused:bg-brand-subtle data-selected:font-semibold"
            >
              <span className="min-w-0 flex-1 truncate">{option.label}</span>
              <CheckIcon className="invisible size-4 shrink-0 text-brand-ink group-data-selected:visible" />
            </ListBoxItem>
          )}
        </ListBox>
      </Popover>
    </AriaSelect>
  );
}
