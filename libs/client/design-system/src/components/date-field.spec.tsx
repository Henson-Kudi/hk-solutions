import { cleanup, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { renderIn } from '../testing';
import { DateField } from './date-field';

afterEach(cleanup);

function Day({
  start = '2027-01-02',
  onDay = () => undefined,
  max,
}: {
  start?: string | null;
  onDay?: (value: string | null) => void;
  max?: string;
}) {
  const [value, setValue] = useState<string | null>(start);
  return (
    <DateField
      label="Date"
      value={value}
      {...(max === undefined ? {} : { max })}
      onChange={(next) => {
        setValue(next);
        onDay(next);
      }}
    />
  );
}

const segments = () =>
  screen.getAllByRole('spinbutton').map((one) => one.textContent);

describe('DateField', () => {
  it('shows the day in the locale’s order, and names its parts', () => {
    renderIn('fr', <Day />);
    expect(screen.getByRole('group', { name: 'Date' })).toBeTruthy();
    expect(segments()).toEqual(['02', '01', '2027']);
  });

  it('gives the ISO day as it is typed, never a Date', async () => {
    const onDay = vi.fn();
    renderIn('en', <Day start={null} onDay={onDay} />);
    const [month, day, year] = screen.getAllByRole('spinbutton');
    if (month === undefined || day === undefined || year === undefined)
      throw new Error('three parts');
    await userEvent.click(month);
    await userEvent.keyboard('3');
    await userEvent.click(day);
    await userEvent.keyboard('15');
    await userEvent.click(year);
    await userEvent.keyboard('2026');
    expect(onDay).toHaveBeenLastCalledWith('2026-03-15');
  });

  it('says what is wrong, read with the field, as every field does', () => {
    renderIn(
      'en',
      <DateField
        label="Date"
        value="2027-01-05"
        onChange={() => undefined}
        error="Choose today or a day before."
      />,
    );
    const group = screen.getByRole('group', { name: 'Date' });
    expect(screen.getByText('Choose today or a day before.')).toBeTruthy();
    expect(group.closest('[data-invalid]')).toBeTruthy();
  });
});
