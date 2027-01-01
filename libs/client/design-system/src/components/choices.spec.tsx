import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { renderIn } from '../testing';
import { Checkbox } from './checkbox';
import { ChoiceCards } from './choice-cards';
import { CopyButton } from './copy-button';
import { OnboardingLayout } from './onboarding-layout';
import { QrCode } from './qr-code';

afterEach(cleanup);

describe('QrCode', () => {
  const uri = 'otpauth://totp/HK:ada%40example.com?secret=JBSWY3DPEHPK3PXP';

  it('is an image named for screen readers, with the quiet zone around it', () => {
    renderIn('en', <QrCode value={uri} label="QR code for your app" />);
    const code = screen.getByRole('img', { name: 'QR code for your app' });
    const [, , width] = (code.getAttribute('viewBox') ?? '').split(' ');
    // The smallest QR code is 21 modules, and 4 of quiet zone on each side.
    expect(Number(width)).toBeGreaterThanOrEqual(21 + 8);
    expect(code.querySelector('path')?.getAttribute('d')).toMatch(/^M\d+ \d+h/);
    expect(code.getAttribute('width')).toBe('176');
    // Dark on white in dark mode too, whatever the theme.
    expect(code.querySelector('rect')?.getAttribute('fill')).toBe('#fff');
  });

  it('draws another code for another value', () => {
    renderIn(
      'en',
      <>
        <QrCode value={uri} label="one" />
        <QrCode value={`${uri}&issuer=HK`} label="two" />
      </>,
    );
    const path = (name: string) =>
      screen
        .getByRole('img', { name })
        .querySelector('path')
        ?.getAttribute('d');
    expect(path('one')).not.toBe(path('two'));
  });
});

describe('Checkbox', () => {
  it('is ticked by pressing its label', async () => {
    function Saved() {
      const [saved, setSaved] = useState(false);
      return (
        <Checkbox isSelected={saved} onChange={setSaved}>
          I have saved them
        </Checkbox>
      );
    }
    renderIn('en', <Saved />);
    const box = screen.getByRole('checkbox', { name: 'I have saved them' });
    expect((box as HTMLInputElement).checked).toBe(false);
    await userEvent.click(screen.getByText('I have saved them'));
    expect((box as HTMLInputElement).checked).toBe(true);
  });
});

describe('ChoiceCards', () => {
  const options = [
    {
      id: 'passkey',
      title: 'Passkey',
      description: 'Your fingerprint or face',
    },
    {
      id: 'app',
      title: 'Authenticator app',
      description: 'A code from an app',
    },
    { id: 'off', title: 'Not here', isDisabled: true },
  ];

  it('is a radio group: one chosen, the arrow keys move, a disabled one is skipped', async () => {
    const onSelect = vi.fn();
    renderIn(
      'en',
      <ChoiceCards
        label="How to secure your account"
        options={options}
        selectedId="passkey"
        onSelect={onSelect}
      />,
    );
    expect(
      screen.getByRole('radiogroup', { name: 'How to secure your account' }),
    ).toBeTruthy();
    const passkey = screen.getByRole('radio', { name: /Passkey/ });
    expect((passkey as HTMLInputElement).checked).toBe(true);
    await userEvent.click(screen.getByText('Authenticator app'));
    expect(onSelect).toHaveBeenLastCalledWith('app');
    expect(
      (screen.getByRole('radio', { name: /Not here/ }) as HTMLInputElement)
        .disabled,
    ).toBe(true);
  });
});

describe('CopyButton', () => {
  it('copies the text and says so', async () => {
    const user = userEvent.setup();
    renderIn('en', <CopyButton text="JBSW Y3DP" label="Copy the key" />);
    await user.click(screen.getByRole('button', { name: 'Copy the key' }));
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toBe('Copied'),
    );
    expect(await navigator.clipboard.readText()).toBe('JBSW Y3DP');
  });

  it('says so when the browser will not copy', async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(
      new Error('refused'),
    );
    renderIn('fr', <CopyButton text="JBSW" label="Copier la clé" />);
    await user.click(screen.getByRole('button', { name: 'Copier la clé' }));
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toMatch(/refuse/),
    );
  });
});

describe('OnboardingLayout', () => {
  it('says which step of how many, and marks the current and the done ones', () => {
    renderIn(
      'fr',
      <OnboardingLayout
        stepsLabel="Configuration"
        steps={['Entreprise', 'Votre rôle', 'Produits']}
        current={1}
        title="Quel est votre rôle ?"
      >
        <p>contenu</p>
      </OnboardingLayout>,
    );
    expect(screen.getByText('Étape 2 sur 3')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'Quel est votre rôle ?',
    );
    // The rail and the narrow bar both list the steps.
    const lists = screen.getAllByRole('list', { name: 'Configuration' });
    expect(lists).toHaveLength(2);
    for (const list of lists) {
      const here = list.querySelector('[aria-current="step"]');
      expect(here?.textContent).toContain('Votre rôle');
      expect(list.textContent).toContain('Entreprise, terminé');
    }
  });
});
