import type { ReactNode } from 'react';
import {
  Cell,
  Column,
  Row,
  Table,
  TableBody,
  TableHeader,
  type Selection,
  type SortDescriptor,
} from 'react-aria-components';
import { cx } from '../lib/cx';
import { ChevronDownIcon, ChevronUpIcon } from './icons';

export interface TableColumn<Item> {
  readonly id: string;
  readonly header: string;
  /** end: amounts and quantities, so their digits line up. */
  readonly align?: 'start' | 'end';
  /** The column that names the row: one per table. */
  readonly isRowHeader?: boolean;
  readonly allowsSorting?: boolean;
  readonly render: (item: Item) => ReactNode;
}

export interface DataTableProps<Item extends { readonly id: string }> {
  /** What the table lists, for screen readers: "Invoices". */
  readonly label: string;
  readonly columns: readonly TableColumn<Item>[];
  readonly rows: readonly Item[];
  /** Sorting is the caller's: it often happens on the server. */
  readonly sort?: SortDescriptor;
  readonly onSortChange?: (sort: SortDescriptor) => void;
  readonly selectionMode?: 'none' | 'single' | 'multiple';
  readonly selectedIds?: Selection;
  readonly onSelectionChange?: (selected: Selection) => void;
  readonly onRowAction?: (id: string) => void;
  /** Shown when there are no rows: say what to do, as "Create an invoice". */
  readonly emptyState: ReactNode;
  /** Under the table: a count, paging. */
  readonly footer?: ReactNode;
}

const ALIGN = { start: 'text-start', end: 'text-end tabular-nums' } as const;

/**
 * Every list of records. Keyboard (arrows, Home, End, Enter), sorting
 * and selection are React Aria's, and so are the screen-reader names.
 */
export function DataTable<Item extends { readonly id: string }>({
  label,
  columns,
  rows,
  sort,
  onSortChange,
  selectionMode = 'none',
  selectedIds,
  onSelectionChange,
  onRowAction,
  emptyState,
  footer,
}: DataTableProps<Item>) {
  return (
    <div className="overflow-hidden rounded-md border border-border bg-surface">
      <div className="overflow-x-auto">
        <Table
          aria-label={label}
          sortDescriptor={sort}
          onSortChange={onSortChange}
          selectionMode={selectionMode}
          selectedKeys={selectedIds}
          onSelectionChange={onSelectionChange}
          onRowAction={
            onRowAction === undefined
              ? undefined
              : (key) => onRowAction(String(key))
          }
          className="w-full border-collapse text-body"
        >
          <TableHeader columns={columns}>
            {(column) => (
              <Column
                id={column.id}
                isRowHeader={column.isRowHeader}
                allowsSorting={column.allowsSorting}
                className={cx(
                  'sticky top-0 border-b border-border-strong bg-surface-sunken px-3 py-2.5 text-label whitespace-nowrap text-ink-muted outline-none data-focus-visible:outline-2 data-focus-visible:-outline-offset-2 data-focus-visible:outline-focus-ring',
                  ALIGN[column.align ?? 'start'],
                  column.allowsSorting &&
                    'cursor-default data-hovered:text-ink',
                )}
              >
                {({ sortDirection }) => (
                  <span
                    className={cx(
                      'inline-flex items-center gap-1',
                      column.align === 'end' && 'flex-row-reverse',
                    )}
                  >
                    {column.header}
                    {sortDirection === 'ascending' && (
                      <ChevronUpIcon className="size-3.5" />
                    )}
                    {sortDirection === 'descending' && (
                      <ChevronDownIcon className="size-3.5" />
                    )}
                  </span>
                )}
              </Column>
            )}
          </TableHeader>
          <TableBody
            items={rows}
            renderEmptyState={() => (
              <div className="px-3 py-10 text-center text-body text-ink-muted">
                {emptyState}
              </div>
            )}
          >
            {(item) => (
              <Row
                id={item.id}
                columns={columns}
                className="group outline-none data-hovered:bg-brand-subtle/45 data-selected:bg-brand-subtle data-focus-visible:outline-2 data-focus-visible:-outline-offset-2 data-focus-visible:outline-focus-ring"
              >
                {(column) => (
                  <Cell
                    className={cx(
                      'border-b border-border px-3 py-2.5 align-middle text-ink outline-none group-last:border-b-0 data-focus-visible:outline-2 data-focus-visible:-outline-offset-2 data-focus-visible:outline-focus-ring',
                      ALIGN[column.align ?? 'start'],
                      column.align === 'end' && 'whitespace-nowrap',
                    )}
                  >
                    {column.render(item)}
                  </Cell>
                )}
              </Row>
            )}
          </TableBody>
        </Table>
      </div>
      {footer !== undefined && (
        <div className="flex items-center justify-between gap-3 border-t border-border px-3 py-2.5 text-caption text-ink-muted">
          {footer}
        </div>
      )}
    </div>
  );
}
