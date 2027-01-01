import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { useSample } from '../../.storybook/sample';
import { readPhone, type CountryCode } from '../lib/phone';
import { PhoneField } from './phone-field';

const meta = { title: 'Components/PhoneField' } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

// Made-up numbers, in ranges the countries use.
const FIRST = '+237671234567';
const SECOND = '+971501234567';

/**
 * The countries of the sample numbers, read as the field reads them. An app
 * passes its own, from its country packs: no country is named here.
 */
const PREFERRED = [FIRST, SECOND]
  .map((number) => readPhone(number, undefined).country)
  .filter((code): code is CountryCode => code !== undefined);

function Fields() {
  const t = useSample();
  const [empty, setEmpty] = useState('');
  const [first, setFirst] = useState(FIRST);
  const [second, setSecond] = useState(SECOND);
  const [short, setShort] = useState('+2376712');
  const [none, setNone] = useState('');
  const label = t({
    en: 'Phone number',
    fr: 'Numéro de téléphone',
    ar: 'رقم الهاتف',
  });
  const preferred = PREFERRED;
  return (
    <div className="grid max-w-md gap-5">
      <PhoneField
        label={label}
        value={empty}
        onChange={setEmpty}
        defaultCountry={PREFERRED[0]}
        preferredCountries={preferred}
        isRequired
      />
      <PhoneField
        label={label}
        value={first}
        onChange={setFirst}
        preferredCountries={preferred}
        description={t({
          en: 'We send your codes here.',
          fr: 'Nous vous envoyons vos codes ici.',
          ar: 'نرسل رموزك إلى هنا.',
        })}
      />
      <PhoneField
        label={label}
        value={second}
        onChange={setSecond}
        preferredCountries={preferred}
      />
      <PhoneField
        label={label}
        value={short}
        onChange={setShort}
        preferredCountries={preferred}
        error={t({
          en: 'This number is too short for Cameroon.',
          fr: 'Ce numéro est trop court pour le Cameroun.',
          ar: 'هذا الرقم قصير جدًا بالنسبة للكاميرون.',
        })}
      />
      <PhoneField
        label={label}
        value={none}
        onChange={setNone}
        preferredCountries={preferred}
      />
    </div>
  );
}

export const AllFields: Story = { render: () => <Fields /> };

/** The picker open, with the app's countries first. */
export const CountryPicker: Story = {
  tags: ['interactive'],
  render: () => <Fields />,
  play: async ({ canvasElement }) => {
    const button =
      canvasElement.querySelector<HTMLButtonElement>('button[aria-label]');
    button?.click();
  },
};
