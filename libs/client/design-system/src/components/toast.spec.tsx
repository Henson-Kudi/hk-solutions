import { act, cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderIn } from '../testing';
import { Button } from './button';
import { TOAST_TIMEOUT_MS, useToast, type ToastMessage } from './toast';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function Shows({ message }: { message: ToastMessage }) {
  const toasts = useToast();
  return <Button onPress={() => toasts.show(message)}>Show</Button>;
}

describe('toasts', () => {
  it('appear in a named region, read as their title and description, and close', async () => {
    renderIn(
      'fr-CM',
      <Shows
        message={{
          title: 'Facture INV-0043 émise',
          description: 'Envoyée au client.',
          tone: 'positive',
        }}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Show' }));
    const region = screen.getByRole('region');
    const toast = within(region).getByRole('alertdialog', {
      name: 'Facture INV-0043 émise',
    });
    expect(toast.textContent).toContain('Envoyée au client.');
    await userEvent.click(
      within(toast).getByRole('button', { name: 'Fermer' }),
    );
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('let a positive one go by itself, and keep a warning until closed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderIn(
      'en',
      <>
        <Shows message={{ title: 'Saved', tone: 'positive' }} />
        <Shows message={{ title: 'Stock is low', tone: 'warning' }} />
      </>,
    );
    const buttons = screen.getAllByRole('button', { name: 'Show' });
    for (const button of buttons) await user.click(button);
    expect(screen.getAllByRole('alertdialog')).toHaveLength(2);
    act(() => vi.advanceTimersByTime(TOAST_TIMEOUT_MS + 100));
    expect(
      screen.getAllByRole('alertdialog').map((t) => t.textContent),
    ).toEqual([expect.stringContaining('Stock is low')]);
  });

  it('show at most three at once', async () => {
    renderIn('en', <Shows message={{ title: 'Problem', tone: 'danger' }} />);
    const show = screen.getByRole('button', { name: 'Show' });
    for (let i = 0; i < 4; i++) await userEvent.click(show);
    expect(screen.getAllByRole('alertdialog')).toHaveLength(3);
  });
});
