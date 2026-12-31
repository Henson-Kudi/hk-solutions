import { checkCatalogs } from '@hk/client/i18n';
import { cleanup, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { DESIGN_SYSTEM_MESSAGES } from '../messages';
import { renderIn } from '../testing';
import { Amount } from './amount';
import { Badge } from './badge';
import { Banner } from './banner';
import { Button } from './button';
import { SearchSelect, type SearchSelectItem } from './search-select';
import { TextField } from './text-field';

afterEach(cleanup);

/** Intl separates with no-break spaces; compare with plain ones. */
const plain = (text: string | null) =>
  (text ?? '').replace(/[\u00a0\u202f]/g, ' ');

describe('the design system’s words', () => {
  it('are complete in French and ICU throughout', () => {
    expect(checkCatalogs(DESIGN_SYSTEM_MESSAGES)).toEqual([]);
  });
});

describe('Button', () => {
  it('acts when pressed, and not while disabled or pending', async () => {
    const pressed = vi.fn();
    const { rerender } = renderIn(
      'en',
      <Button onPress={pressed}>Save changes</Button>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(pressed).toHaveBeenCalledTimes(1);
    rerender(
      <Button onPress={pressed} isDisabled>
        Save changes
      </Button>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    rerender(
      <Button onPress={pressed} isPending>
        Save changes
      </Button>,
    );
    // Still named while busy, so a screen reader knows what is working.
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(pressed).toHaveBeenCalledTimes(1);
  });
});

describe('TextField', () => {
  it('reads its label and hint with the box', () => {
    renderIn(
      'en',
      <TextField label="Business name" description="As on your RCCM." />,
    );
    const box = screen.getByLabelText('Business name');
    const hint = document.getElementById(
      box.getAttribute('aria-describedby') ?? '',
    );
    expect(hint?.textContent).toBe('As on your RCCM.');
  });

  it('marks itself invalid and says what is wrong', () => {
    renderIn(
      'en',
      <TextField label="Phone number" error="Add the country code, as +237." />,
    );
    expect(
      screen.getByLabelText('Phone number').getAttribute('aria-invalid'),
    ).toBe('true');
    expect(screen.getByText('Add the country code, as +237.')).toBeTruthy();
  });
});

const CUSTOMERS: SearchSelectItem[] = [
  { id: 'c1', label: 'Éloïse Mbarga', description: '+237 6 00 00 00 01' },
  { id: 'c2', label: 'Boutique du Port', description: 'Douala' },
  { id: 'c3', label: 'Ada Example' },
];

function Picker({
  onSelect,
  emptyMessage,
}: {
  onSelect: (id: string | null) => void;
  emptyMessage?: string;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  return (
    <SearchSelect
      label="Customer"
      items={CUSTOMERS}
      selectedId={selected}
      emptyMessage={emptyMessage}
      onSelect={(id) => {
        setSelected(id);
        onSelect(id);
      }}
    />
  );
}

describe('SearchSelect', () => {
  it('finds a name typed without its accents or capitals', async () => {
    renderIn('fr-CM', <Picker onSelect={() => undefined} />);
    await userEvent.type(
      screen.getByRole('combobox', { name: 'Customer' }),
      'eloise',
    );
    const options = screen.getAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual([
      'Éloïse Mbarga+237 6 00 00 00 01',
    ]);
  });

  it('chooses with the keyboard alone', async () => {
    const chosen = vi.fn();
    renderIn('en', <Picker onSelect={chosen} />);
    const box = screen.getByRole('combobox', { name: 'Customer' });
    await userEvent.type(box, 'bou');
    await userEvent.keyboard('{ArrowDown}{Enter}');
    expect(chosen).toHaveBeenLastCalledWith('c2');
    expect((box as HTMLInputElement).value).toBe('Boutique du Port');
  });

  it('says what to do when nothing matches, in the person’s language', async () => {
    renderIn('fr-CM', <Picker onSelect={() => undefined} />);
    await userEvent.type(
      screen.getByRole('combobox', { name: 'Customer' }),
      'zzz',
    );
    expect(
      screen.getByText(
        'Aucun résultat. Vérifiez l’orthographe ou tapez moins de lettres.',
      ),
    ).toBeTruthy();
  });

  it('takes the screen’s own words for an empty list', async () => {
    renderIn(
      'en',
      <Picker
        onSelect={() => undefined}
        emptyMessage="No customer by that name. Add one."
      />,
    );
    await userEvent.type(
      screen.getByRole('combobox', { name: 'Customer' }),
      'zzz',
    );
    expect(screen.getByText('No customer by that name. Add one.')).toBeTruthy();
  });

  it('names its button in the person’s language, with the field it opens', () => {
    renderIn('fr', <Picker onSelect={() => undefined} />);
    expect(
      screen.getByRole('button', { name: 'Afficher les options Customer' }),
    ).toBeTruthy();
  });
});

describe('Banner', () => {
  it('is read out when it appears only if asked, as an alert when it is danger', () => {
    const { rerender } = renderIn(
      'en',
      <Banner tone="danger" title="Not saved" />,
    );
    expect(screen.queryByRole('alert')).toBeNull();
    rerender(<Banner tone="danger" title="Not saved" announce />);
    expect(screen.getByRole('alert').textContent).toContain('Not saved');
    rerender(<Banner tone="positive" title="Saved" announce />);
    expect(screen.getByRole('status').textContent).toContain('Saved');
  });
});

describe('Badge', () => {
  it('says its status in words', () => {
    renderIn('en', <Badge tone="danger">Overdue</Badge>);
    expect(screen.getByText('Overdue')).toBeTruthy();
  });
});

describe('Amount', () => {
  it('writes the amount the locale’s way, currency set apart', () => {
    const { container } = renderIn(
      'fr-CM',
      <Amount amount="15000.0000" currency="XAF" />,
    );
    expect(plain(container.textContent)).toBe('15 000 FCFA');
    expect(container.querySelector('.text-ink-muted')?.textContent).toBe(
      'FCFA',
    );
  });

  it('shows money in with its sign, and a negative in red with its own', () => {
    const { container, rerender } = renderIn(
      'en-AE',
      <Amount amount="250" currency="AED" tone="in" />,
    );
    expect(plain(container.textContent)).toBe('+AED 250.00');
    expect(container.firstElementChild?.className).toContain('text-positive');
    rerender(<Amount amount="-250" currency="AED" tone="auto" />);
    expect(plain(container.textContent)).toBe('-AED 250.00');
    expect(container.firstElementChild?.className).toContain('text-danger');
  });

  it('reads the same way on every row in Arabic: one left-to-right unit, no direction marks', () => {
    const { container, rerender } = renderIn(
      'ar-AE',
      <Amount amount="15000" currency="XAF" />,
    );
    const shown = () => container.firstElementChild as HTMLElement;
    expect(shown().getAttribute('dir')).toBe('ltr');
    expect(plain(shown().textContent)).toBe('15,000 FCFA');
    rerender(<Amount amount="4000" currency="XAF" tone="in" />);
    expect(plain(shown().textContent)).toBe('+4,000 FCFA');
    rerender(<Amount amount="-1250.50" currency="AED" tone="auto" />);
    expect(plain(shown().textContent)).toBe('-1,250.50 د.إ.');
  });

  it('refuses an amount finer than its currency', () => {
    expect(() =>
      renderIn('fr-CM', <Amount amount="1.5" currency="XAF" />),
    ).toThrow('An amount has more decimals than its currency');
  });
});
