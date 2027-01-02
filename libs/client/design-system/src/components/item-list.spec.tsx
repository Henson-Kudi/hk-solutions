import { cleanup, screen, within } from '@testing-library/react';
import { renderIn } from '../testing';
import { Button } from './button';
import { ItemList } from './item-list';

afterEach(cleanup);

describe('ItemList', () => {
  it('is a named list, a row each, with the mark hidden from screen readers', () => {
    renderIn(
      'en',
      <ItemList
        label="Accounts"
        items={[
          {
            id: 'a',
            title: 'City Bank',
            meta: 'Bank account',
            mark: { initials: 'CB', tone: 'navy' },
            aside: 'Set later',
            action: <Button>Edit City Bank</Button>,
          },
          { id: 'b', title: 'Till' },
        ]}
      />,
    );
    const rows = within(
      screen.getByRole('list', { name: 'Accounts' }),
    ).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    const [first, second] = rows;
    if (first === undefined || second === undefined)
      throw new Error('two rows');
    expect(within(first).getByText('CB').getAttribute('aria-hidden')).toBe(
      'true',
    );
    expect(within(first).getByText('Bank account')).toBeTruthy();
    expect(
      within(first).getByRole('button', { name: 'Edit City Bank' }),
    ).toBeTruthy();
    expect(second.textContent).toBe('Till');
  });

  it('shows what it was given in place of an empty list', () => {
    renderIn(
      'en',
      <ItemList label="Accounts" items={[]} empty="Nothing yet." />,
    );
    expect(screen.queryByRole('list')).toBeNull();
    expect(screen.getByText('Nothing yet.')).toBeTruthy();
  });
});
