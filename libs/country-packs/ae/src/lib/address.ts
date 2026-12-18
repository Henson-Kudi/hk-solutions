import type { AddressFormat } from '@hk/country-packs/kernel';
import { localizedText } from '@hk/platform/universal';
import { AE_EMIRATES } from './business';

/**
 * How an address is written in the UAE (ADR 0114). There are no postal
 * codes: mail goes to a P.O. Box in an emirate, and a place is found by its
 * building, area and emirate. The emirate is required.
 *
 * The emirate here is where the address is. The emirate in the legal
 * details is the one that licensed the business; they are often the same,
 * so a screen starts this one from that one, but they may differ.
 */
export const AE_ADDRESS: AddressFormat = {
  lines: [
    [
      {
        part: 'line1',
        label: localizedText(
          'Building, unit and street',
          'Immeuble, local et rue',
        ),
        required: false,
      },
    ],
    [
      {
        part: 'line2',
        label: localizedText('Address line 2', "Complément d'adresse"),
        required: false,
      },
    ],
    [
      {
        part: 'area',
        label: localizedText('Area', 'Quartier'),
        required: false,
      },
      {
        part: 'city',
        label: localizedText('City', 'Ville'),
        required: false,
      },
    ],
    [
      {
        part: 'poBox',
        label: localizedText('P.O. Box', 'Boîte postale'),
        required: false,
        prefix: localizedText('P.O. Box', 'B.P.'),
      },
    ],
    [
      {
        part: 'region',
        label: localizedText('Emirate', 'Émirat'),
        required: true,
        options: AE_EMIRATES,
      },
    ],
  ],
  // The emirate the business is licensed in starts the one it is in.
  prefill: { region: 'emirate' },
};
