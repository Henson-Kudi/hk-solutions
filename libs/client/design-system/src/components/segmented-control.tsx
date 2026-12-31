import {
  ToggleButton,
  ToggleButtonGroup,
  type Key,
} from 'react-aria-components';

export interface SegmentedOption {
  readonly id: string;
  readonly label: string;
}

export interface SegmentedControlProps {
  /** What is being chosen, for screen readers: "Period". */
  readonly label: string;
  readonly options: readonly SegmentedOption[];
  readonly selectedId: string;
  readonly onSelect: (id: string) => void;
}

/**
 * One of two to five short choices, all in view: a period, a view.
 * Always one chosen; for longer lists use Select.
 */
export function SegmentedControl({
  label,
  options,
  selectedId,
  onSelect,
}: SegmentedControlProps) {
  return (
    <ToggleButtonGroup
      aria-label={label}
      selectionMode="single"
      disallowEmptySelection
      selectedKeys={[selectedId]}
      onSelectionChange={(keys: Set<Key>) => {
        const [first] = keys;
        // Only a real change: pressing the chosen option again is none.
        if (first !== undefined && String(first) !== selectedId)
          onSelect(String(first));
      }}
      className="inline-flex gap-0.5 rounded-sm border border-border bg-surface-sunken p-[3px]"
    >
      {options.map((option) => (
        <ToggleButton
          key={option.id}
          id={option.id}
          className="h-7 cursor-default rounded-xs px-3 text-label text-ink-muted outline-none data-hovered:text-ink data-selected:bg-surface data-selected:text-ink data-selected:shadow-1 data-focus-visible:outline-2 data-focus-visible:outline-focus-ring"
        >
          {option.label}
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  );
}
