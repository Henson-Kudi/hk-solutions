import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { renderIn } from '../testing';
import { AuthLayout } from './auth-layout';
import { CodeField, codeDigits } from './code-field';
import { Checklist } from './checklist';
import { Divider } from './divider';
import { Steps } from './steps';
import { TextField } from './text-field';
import { Destination, TextLink } from './text-link';

afterEach(cleanup);

function Code({
  onComplete,
  error,
}: {
  readonly onComplete?: (code: string) => void;
  readonly error?: string;
}) {
  const [code, setCode] = useState('');
  return (
    <CodeField
      label="Code"
      value={code}
      onChange={setCode}
      onComplete={onComplete}
      error={error}
      description="It works for 10 minutes."
    />
  );
}

describe('codeDigits', () => {
  it.each([
    ['123456', '123456'],
    ['123 456', '123456'],
    ['123-456', '123456'],
    ['١٢٣٤٥٦', '123456'],
    ['۱۲۳۴۵۶', '123456'],
    ['12a3', '123'],
    ['12345678', '123456'],
  ])('reads %s as %s', (typed, digits) => {
    expect(codeDigits(typed, 6)).toBe(digits);
  });
});

describe('CodeField', () => {
  it('is one field, read with its label and hint, filled from the SMS', () => {
    renderIn('en', <Code />);
    const field = screen.getByRole('textbox', { name: 'Code' });
    expect(field.getAttribute('autocomplete')).toBe('one-time-code');
    expect(field.getAttribute('inputmode')).toBe('numeric');
    expect(field.getAttribute('aria-describedby')).toBeTruthy();
    expect(screen.getByText('It works for 10 minutes.')).toBeTruthy();
  });

  it('keeps the digits of a paste, and says when the code is complete', async () => {
    const complete = vi.fn();
    renderIn('en', <Code onComplete={complete} />);
    const field = screen.getByRole('textbox', { name: 'Code' });
    await userEvent.click(field);
    await userEvent.paste('246 810');
    expect((field as HTMLInputElement).value).toBe('246810');
    expect(complete).toHaveBeenCalledWith('246810');
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it('takes no letters, and no more digits than it has boxes', async () => {
    renderIn('en', <Code />);
    const field = screen.getByRole('textbox', { name: 'Code' });
    await userEvent.type(field, '1a2b3456789');
    expect((field as HTMLInputElement).value).toBe('123456');
  });

  it('shows what is wrong, and marks itself invalid', () => {
    renderIn('en', <Code error="That code isn’t right." />);
    const field = screen.getByRole('textbox', { name: 'Code' });
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('That code isn’t right.')).toBeTruthy();
  });

  it('runs left to right in Arabic', () => {
    const { container } = renderIn('ar-AE', <Code />);
    expect(container.querySelector('[dir="ltr"]')).toBeTruthy();
  });
});

describe('TextField', () => {
  it('keeps a phone number left to right in Arabic', () => {
    renderIn(
      'ar-AE',
      <TextField label="الهاتف" defaultValue="+237600000001" dir="ltr" />,
    );
    expect(screen.getByRole('textbox').getAttribute('dir')).toBe('ltr');
  });
});

describe('the auth pieces', () => {
  it('lay out the page with one heading, and the brand', () => {
    renderIn(
      'en',
      <AuthLayout
        panelTitle="Welcome back."
        title="Sign in"
        description="With a passkey, a password or a code."
      >
        <Divider>or</Divider>
      </AuthLayout>,
    );
    expect(
      screen.getByRole('heading', { level: 1, name: 'Sign in' }),
    ).toBeTruthy();
    expect(screen.getAllByText('HK Solutions').length).toBeGreaterThan(0);
    expect(screen.getByRole('main')).toBeTruthy();
    expect(screen.getByText('or')).toBeTruthy();
  });

  it('give a link that acts when pressed', async () => {
    const pressed = vi.fn();
    renderIn('en', <TextLink onPress={pressed}>Forgot it?</TextLink>);
    await userEvent.click(screen.getByRole('link', { name: 'Forgot it?' }));
    expect(pressed).toHaveBeenCalledTimes(1);
  });

  it('show where a code went, left to right', () => {
    const { container } = renderIn(
      'ar-AE',
      <p>
        <Destination>+237•••••001</Destination>
      </p>,
    );
    const bdi = container.querySelector('bdi');
    expect(bdi?.getAttribute('dir')).toBe('ltr');
    expect(bdi?.textContent).toBe('+237•••••001');
  });
});

describe('Steps', () => {
  it('marks the current step and says which are done', () => {
    renderIn(
      'en',
      <Steps
        label="Signing up"
        current={1}
        steps={['Your details', 'Verify', 'Secure']}
      />,
    );
    const list = screen.getByRole('list', { name: 'Signing up' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[0].textContent).toBe('Your details, done');
    expect(items[1].getAttribute('aria-current')).toBe('step');
    expect(items[1].textContent).toBe('Verify');
    expect(items[2].getAttribute('aria-current')).toBeNull();
  });
});

describe('Checklist', () => {
  it('says of each rule whether it is met', () => {
    renderIn(
      'en',
      <Checklist
        label="Password rules"
        items={[
          { id: 'length', label: '8 characters or more', met: true },
          { id: 'digit', label: 'A number', met: false },
        ]}
      />,
    );
    const items = within(
      screen.getByRole('list', { name: 'Password rules' }),
    ).getAllByRole('listitem');
    expect(items[0].textContent).toBe('8 characters or more, met');
    expect(items[1].textContent).toBe('A number, not yet');
  });
});

it('says it in French too', () => {
  renderIn(
    'fr',
    <Checklist
      label="Règles"
      items={[{ id: 'digit', label: 'Un chiffre', met: false }]}
    />,
  );
  expect(screen.getByRole('listitem').textContent).toBe(
    'Un chiffre, pas encore',
  );
});
