import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { renderIn } from '../testing';
import { ActionMenu } from './action-menu';
import { AppShell } from './app-shell';
import { BusinessSwitcher, type SwitcherBusiness } from './business-switcher';
import { Button } from './button';
import { Dialog } from './dialog';
import { SideNav } from './side-nav';
import { SyncStatus } from './sync-status';

afterEach(cleanup);

const nav = (
  <SideNav
    business={{ name: 'Boutique du Port', initials: 'BP' }}
    groups={[
      { id: 'top', items: [{ id: 'home', label: 'Home', href: '/home' }] },
      {
        id: 'money',
        label: 'Money',
        items: [
          { id: 'sales', label: 'Sales', href: '/sales', isCurrent: true },
          { id: 'banking', label: 'Banking', href: '/banking', isLocked: true },
        ],
      },
    ]}
  />
);

describe('AppShell and SideNav', () => {
  it('marks the current page and says which items the plan lacks', () => {
    renderIn('en', <AppShell navigation={nav}>page</AppShell>);
    const main = screen.getByRole('navigation', { name: 'Main' });
    expect(
      within(main)
        .getByRole('link', { name: 'Sales' })
        .getAttribute('aria-current'),
    ).toBe('page');
    expect(
      within(main).getByRole('link', {
        name: 'Banking',
        description: 'Not in your plan',
      }),
    ).toBeTruthy();
    expect(within(main).getByRole('list', { name: 'Money' })).toBeTruthy();
  });

  it('offers a skip link first, to the page', async () => {
    renderIn('fr-CM', <AppShell navigation={nav}>page</AppShell>);
    await userEvent.tab();
    const skip = screen.getByRole('link', { name: 'Aller au contenu' });
    expect(document.activeElement).toBe(skip);
    expect(skip.getAttribute('href')).toBe('#main-content');
    expect(screen.getByRole('main').id).toBe('main-content');
  });

  it('opens the menu as a sheet, and Escape closes it', async () => {
    renderIn('en', <AppShell navigation={nav}>page</AppShell>);
    await userEvent.click(
      screen.getByRole('button', { name: 'Open the menu' }),
    );
    const sheet = screen.getByRole('dialog', { name: 'Main' });
    expect(within(sheet).getByRole('link', { name: 'Sales' })).toBeTruthy();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('follows links through the app’s router when given one', async () => {
    const navigate = vi.fn();
    renderIn(
      'en',
      <SideNav
        business={{ name: 'B', initials: 'B' }}
        groups={[
          { id: 'g', items: [{ id: 'h', label: 'Home', href: '/home' }] },
        ]}
      />,
      { navigate },
    );
    await userEvent.click(screen.getByRole('link', { name: 'Home' }));
    expect(navigate).toHaveBeenCalledWith('/home', undefined);
  });
});

describe('SyncStatus', () => {
  it('says where changes stand, in words, as a live status', () => {
    const { rerender } = renderIn(
      'fr-CM',
      <SyncStatus state={{ kind: 'pending', count: 3 }} />,
    );
    expect(screen.getByRole('status').textContent).toBe(
      '3 modifications à envoyer',
    );
    rerender(<SyncStatus state={{ kind: 'offline' }} />);
    expect(screen.getByRole('status').textContent).toBe(
      'Hors ligne, enregistré sur cet appareil',
    );
  });
});

const BUSINESSES: SwitcherBusiness[] = [
  { id: 'b1', name: 'Boutique du Port', initials: 'BP', meta: 'Douala' },
  { id: 'b2', name: 'Atelier Example', initials: 'AX', meta: 'Yaoundé' },
];

describe('BusinessSwitcher', () => {
  it('checks the current business and switches to another', async () => {
    const switched = vi.fn();
    const added = vi.fn();
    renderIn(
      'en',
      <BusinessSwitcher
        businesses={BUSINESSES}
        currentId="b1"
        onSwitch={switched}
        onAdd={added}
      />,
    );
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Boutique du Port: switch business or branch',
      }),
    );
    const menu = screen.getByRole('menu', {
      name: 'Boutique du Port: switch business or branch',
    });
    expect(
      within(menu)
        .getByRole('menuitemradio', { name: /Boutique du Port/ })
        .getAttribute('aria-checked'),
    ).toBe('true');
    await userEvent.click(
      within(menu).getByRole('menuitemradio', { name: /Atelier Example/ }),
    );
    expect(switched).toHaveBeenCalledWith('b2');
    expect(added).not.toHaveBeenCalled();
  });

  it('adds a business from the same menu', async () => {
    const added = vi.fn();
    renderIn(
      'en',
      <BusinessSwitcher
        businesses={BUSINESSES}
        currentId="b1"
        onSwitch={() => undefined}
        onAdd={added}
      />,
    );
    await userEvent.click(
      screen.getByRole('button', { name: /switch business/ }),
    );
    await userEvent.click(
      screen.getByRole('menuitem', { name: 'Add a business' }),
    );
    expect(added).toHaveBeenCalledTimes(1);
  });
});

describe('ActionMenu', () => {
  it('runs the chosen action and skips a disabled one', async () => {
    const act = vi.fn();
    renderIn(
      'en',
      <ActionMenu
        items={[
          { id: 'void', label: 'Void', isDanger: true },
          { id: 'copy', label: 'Duplicate', isDisabled: true },
        ]}
        onAction={act}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'More actions' }));
    expect(
      screen
        .getByRole('menuitem', { name: 'Duplicate' })
        .getAttribute('aria-disabled'),
    ).toBe('true');
    await userEvent.click(screen.getByRole('menuitem', { name: 'Void' }));
    expect(act).toHaveBeenCalledWith('void');
  });
});

describe('Dialog', () => {
  function Confirm({ role }: { role?: 'dialog' | 'alertdialog' }) {
    const [open, setOpen] = useState(false);
    return (
      <>
        <Button onPress={() => setOpen(true)}>Void invoice</Button>
        <Dialog
          title="Void this invoice?"
          role={role}
          isOpen={open}
          onOpenChange={setOpen}
          actions={<Button slot="close">Keep it</Button>}
        >
          A credit note will reverse it.
        </Dialog>
      </>
    );
  }

  it('closes on Escape and gives focus back to its button', async () => {
    renderIn('en', <Confirm />);
    const opener = screen.getByRole('button', { name: 'Void invoice' });
    await userEvent.tab();
    expect(document.activeElement).toBe(opener);
    await userEvent.keyboard('{Enter}');
    expect(
      screen.getByRole('dialog', { name: 'Void this invoice?' }),
    ).toBeTruthy();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    // React Aria gives focus back one frame after closing.
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it('as an alert, ignores Escape and closes only by its buttons', async () => {
    renderIn('en', <Confirm role="alertdialog" />);
    await userEvent.click(screen.getByRole('button', { name: 'Void invoice' }));
    await userEvent.keyboard('{Escape}');
    expect(
      screen.getByRole('alertdialog', { name: 'Void this invoice?' }),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});
