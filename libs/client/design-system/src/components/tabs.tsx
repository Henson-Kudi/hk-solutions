import type { ReactNode } from 'react';
import {
  Tab as AriaTab,
  TabList as AriaTabList,
  TabPanel as AriaTabPanel,
  Tabs as AriaTabs,
  type Key,
} from 'react-aria-components';

export interface TabsProps {
  readonly selectedId?: string;
  readonly defaultSelectedId?: string;
  readonly onSelect?: (id: string) => void;
  readonly children: ReactNode;
}

/**
 * Views of one thing, as an invoice's details, payments and history.
 * Arrow keys move between tabs, mirrored in right to left.
 */
export function Tabs({
  selectedId,
  defaultSelectedId,
  onSelect,
  children,
}: TabsProps) {
  return (
    <AriaTabs
      selectedKey={selectedId}
      defaultSelectedKey={defaultSelectedId}
      onSelectionChange={(key: Key) => onSelect?.(String(key))}
      className="flex flex-col gap-4"
    >
      {children}
    </AriaTabs>
  );
}

export function TabList({
  label,
  children,
}: {
  /** What the tabs are views of, for screen readers. */
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <AriaTabList
      aria-label={label}
      className="flex gap-1 overflow-x-auto border-b border-border"
    >
      {children}
    </AriaTabList>
  );
}

export function Tab({
  id,
  children,
}: {
  readonly id: string;
  readonly children: ReactNode;
}) {
  return (
    <AriaTab
      id={id}
      className="-mb-px flex h-10 cursor-default items-center border-b-2 border-transparent px-3 text-label whitespace-nowrap text-ink-muted outline-none data-hovered:text-ink data-selected:border-brand data-selected:text-brand-ink data-focus-visible:rounded-xs data-focus-visible:outline-2 data-focus-visible:outline-focus-ring"
    >
      {children}
    </AriaTab>
  );
}

export function TabPanel({
  id,
  children,
}: {
  readonly id: string;
  readonly children: ReactNode;
}) {
  return (
    <AriaTabPanel
      id={id}
      className="outline-none data-focus-visible:outline-2 data-focus-visible:outline-focus-ring"
    >
      {children}
    </AriaTabPanel>
  );
}
