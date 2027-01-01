import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import {
  phoneCountries,
  phoneProblem,
  readPhone,
  type CountryCode,
} from '../lib/phone';
import { renderIn } from '../testing';
import { PhoneField } from './phone-field';

afterEach(cleanup);

// Made-up numbers, in ranges the countries use.
describe('phoneProblem, as core checks', () => {
  it.each([
    ['+237671234567', null],
    ['+971501234567', null],
    ['+23767123', 'too_short'],
    ['+2376712345678901', 'too_long'],
    ['+237999999999', 'invalid'],
    ['671234567', 'no_country'],
    ['+237abc', 'invalid'],
  ] as const)('%s is %s', (number, problem) => {
    expect(phoneProblem(number)).toBe(problem);
  });
});

describe('readPhone', () => {
  it('writes a national number the country’s way, and gives E.164', () => {
    expect(readPhone('671234567', 'CM')).toEqual({
      country: 'CM',
      value: '+237671234567',
      display: '6 71 23 45 67',
    });
  });

  it('moves to the country a pasted international number names', () => {
    const read = readPhone('+971 50 123 4567', 'CM');
    expect(read.country).toBe('AE');
    expect(read.value).toBe('+971501234567');
    expect(read.display).toBe('050 123 4567');
  });

  it('drops a trunk 0', () => {
    expect(readPhone('07700 900123', 'GB').value).toBe('+447700900123');
  });

  it('reads Arabic-Indic digits', () => {
    expect(readPhone('٦٧١٢٣٤٥٦٧', 'CM').value).toBe('+237671234567');
  });

  it('keeps bare digits when no country is chosen', () => {
    expect(readPhone('671234567', undefined).value).toBe('671234567');
  });
});

describe('phoneCountries', () => {
  it('names the countries in the person’s language', () => {
    const french = phoneCountries('fr');
    expect(french.find((c) => c.code === 'CM')).toEqual({
      code: 'CM',
      name: 'Cameroun',
      callingCode: '237',
    });
    expect(french.length).toBeGreaterThan(200);
  });
});

function Phone({
  start = '',
  country,
  onValue,
}: {
  readonly start?: string;
  readonly country?: CountryCode;
  readonly onValue?: (value: string) => void;
}) {
  const [value, setValue] = useState(start);
  return (
    <PhoneField
      label="Phone number"
      value={value}
      onChange={(next) => {
        setValue(next);
        onValue?.(next);
      }}
      defaultCountry={country}
      preferredCountries={['CM', 'AE']}
    />
  );
}

describe('PhoneField', () => {
  it('formats while typing and gives the form E.164', async () => {
    const seen = vi.fn();
    renderIn('en', <Phone country="CM" onValue={seen} />);
    const box = screen.getByRole('textbox', { name: 'Phone number' });
    await userEvent.type(box, '671234567');
    expect((box as HTMLInputElement).value).toBe('6 71 23 45 67');
    expect(seen).toHaveBeenLastCalledWith('+237671234567');
    expect(
      screen.getByRole('button', { name: 'Country: Cameroon, +237' }),
    ).toBeTruthy();
  });

  it('shows a stored number in its own country', () => {
    renderIn('en', <Phone start="+971501234567" country="CM" />);
    expect(
      (
        screen.getByRole('textbox', {
          name: 'Phone number',
        }) as HTMLInputElement
      ).value,
    ).toBe('050 123 4567');
    expect(
      screen.getByRole('button', {
        name: 'Country: United Arab Emirates, +971',
      }),
    ).toBeTruthy();
  });

  it('finds a country by its code, and keeps the digits typed', async () => {
    const seen = vi.fn();
    renderIn('en', <Phone onValue={seen} />);
    const box = screen.getByRole('textbox', { name: 'Phone number' });
    await userEvent.type(box, '501234567');
    expect(seen).toHaveBeenLastCalledWith('501234567');

    await userEvent.click(screen.getByRole('button', { name: 'Country' }));
    const dialog = await screen.findByRole('dialog', {
      name: 'Choose a country',
    });
    await userEvent.type(within(dialog).getByRole('searchbox'), '971');
    const options = within(dialog).getAllByRole('option');
    expect(options.length).toBeGreaterThan(0);
    await userEvent.click(options[0] as HTMLElement);

    await waitFor(() => expect(seen).toHaveBeenLastCalledWith('+971501234567'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('puts the app’s countries first', async () => {
    renderIn('en', <Phone country="CM" />);
    await userEvent.click(screen.getByRole('button', { name: /Country/ }));
    const dialog = await screen.findByRole('dialog');
    const options = within(dialog).getAllByRole('option');
    expect(options[0]?.textContent).toContain('Cameroon');
    expect(options[1]?.textContent).toContain('United Arab Emirates');
  });

  it('goes on editing a number shown with its trunk 0', async () => {
    const seen = vi.fn();
    renderIn('en', <Phone country="AE" onValue={seen} />);
    const box = screen.getByRole('textbox', { name: 'Phone number' });
    await userEvent.type(box, '501234567');
    expect((box as HTMLInputElement).value).toBe('050 123 4567');
    await userEvent.type(box, '{Backspace}');
    expect(seen).toHaveBeenLastCalledWith('+97150123456');
    await userEvent.type(box, '8');
    expect(seen).toHaveBeenLastCalledWith('+971501234568');
  });

  it('reads left to right in Arabic', () => {
    const { container } = renderIn('ar-AE', <Phone country="AE" />);
    expect(container.querySelector('[dir="ltr"] input')).toBeTruthy();
  });
});
