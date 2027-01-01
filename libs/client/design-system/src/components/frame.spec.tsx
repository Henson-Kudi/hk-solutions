import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { renderIn } from '../testing';
import { ActionMenu } from './action-menu';
import { AppShell } from './app-shell';
import { BusinessList } from './business-list';
import {
  BranchSwitcher,
  BusinessSwitcher,
  type SwitcherBusiness,
} from './business-switcher';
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
        name: 'Boutique du Port: switch business',
      }),
    );
    const menu = screen.getByRole('menu', {
      name: 'Boutique du Port: switch business',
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

const BRANCHES = [
  { id: 'r1', name: 'Douala' },
  { id: 'r2', name: 'Yaoundé' },
];

describe('BranchSwitcher', () => {
  it('offers all branches first, and names the one chosen', async () => {
    const switched = vi.fn();
    renderIn(
      'en',
      <BranchSwitcher
        branches={BRANCHES}
        currentId={null}
        allowAll
        onSwitch={switched}
      />,
    );
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Branch: All branches. Switch branch',
      }),
    );
    const items = screen.getAllByRole('menuitemradio');
    expect(items.map((item) => item.textContent)).toEqual([
      'All branches',
      'Douala',
      'Yaoundé',
    ]);
    expect(items[0]?.getAttribute('aria-checked')).toBe('true');
    await userEvent.click(items[2] as HTMLElement);
    expect(switched).toHaveBeenCalledWith('r2');
  });

  it('goes back to all branches', async () => {
    const switched = vi.fn();
    renderIn(
      'en',
      <BranchSwitcher
        branches={BRANCHES}
        currentId="r1"
        allowAll
        onSwitch={switched}
      />,
    );
    await userEvent.click(
      screen.getByRole('button', { name: 'Branch: Douala. Switch branch' }),
    );
    await userEvent.click(
      screen.getByRole('menuitemradio', { name: 'All branches' }),
    );
    expect(switched).toHaveBeenCalledWith(null);
  });

  it('is not there when there is nothing to choose', () => {
    const { container } = renderIn(
      'fr',
      <BranchSwitcher
        branches={[{ id: 'r1', name: 'Douala' }]}
        currentId="r1"
        onSwitch={() => undefined}
      />,
    );
    expect(container.textContent).toBe('');
  });
});

describe('BusinessList', () => {
  it('lists each business as a link, with its role', () => {
    renderIn(
      'fr',
      <BusinessList
        businesses={[
          {
            id: 'b1',
            name: 'Boutique du Port',
            initials: 'BP',
            meta: 'Cameroun',
            badge: { label: 'Propriétaire', tone: 'brand' },
            href: '/b/b1',
          },
          { id: 'b2', name: 'Atelier Example', initials: 'AX', href: '/b/b2' },
        ]}
      />,
    );
    const list = screen.getByRole('list', { name: 'Vos entreprises' });
    const links = within(list).getAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/b/b1',
      '/b/b2',
    ]);
    expect(links[0]?.textContent).toBe(
      'BPBoutique du PortCamerounPropriétaire',
    );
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
