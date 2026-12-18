import type { AddressFormat, FieldOption } from '@hk/country-packs/kernel';
import { localizedText } from '@hk/platform/universal';

/** The ten regions. */
export const CM_REGIONS: readonly FieldOption[] = [
  { key: 'adamawa', label: localizedText('Adamawa', 'Adamaoua') },
  { key: 'centre', label: localizedText('Centre', 'Centre') },
  { key: 'east', label: localizedText('East', 'Est') },
  { key: 'far_north', label: localizedText('Far North', 'Extrême-Nord') },
  { key: 'littoral', label: localizedText('Littoral', 'Littoral') },
  { key: 'north', label: localizedText('North', 'Nord') },
  { key: 'north_west', label: localizedText('North-West', 'Nord-Ouest') },
  { key: 'west', label: localizedText('West', 'Ouest') },
  { key: 'south', label: localizedText('South', 'Sud') },
  { key: 'south_west', label: localizedText('South-West', 'Sud-Ouest') },
];

/**
 * How an address is written in Cameroon (ADR 0114). There are no postal
 * codes: mail goes to a "boîte postale" in a town, and a place is found by
 * its quartier, often near a landmark. The town is required; the rest is
 * what the business has.
 */
export const CM_ADDRESS: AddressFormat = {
  lines: [
    [
      {
        part: 'line1',
        label: localizedText(
          'Street, building or landmark',
          'Rue, immeuble ou repère',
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
        label: localizedText('Neighbourhood (quartier)', 'Quartier'),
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
      {
        part: 'city',
        label: localizedText('Town', 'Ville'),
        required: true,
      },
    ],
    [
      {
        part: 'region',
        label: localizedText('Region', 'Région'),
        required: false,
        options: CM_REGIONS,
      },
    ],
  ],
};
