import {
  ADDRESS_ERRORS,
  addressLines,
  addressParts,
  parseAddress,
} from '@hk/country-packs/kernel';
import { CM_ADDRESS, CM_REGIONS } from './address';
import { cmPack } from './pack';

describe('a Cameroonian address', () => {
  it('is the pack’s address format', () => {
    expect(cmPack.address).toBe(CM_ADDRESS);
  });

  it('has a street, a quartier, a P.O. box, a town and a region, and no postal code', () => {
    expect(addressParts(CM_ADDRESS).map((part) => part.part)).toEqual([
      'line1',
      'line2',
      'area',
      'poBox',
      'city',
      'region',
    ]);
  });

  it('requires the town, and nothing else', () => {
    expect(
      addressParts(CM_ADDRESS)
        .filter((part) => part.required)
        .map((part) => part.part),
    ).toEqual(['city']);
    const refused = parseAddress(CM_ADDRESS, { area: 'Quartier Exemple' });
    expect(refused.ok ? null : refused.error.code).toBe(
      ADDRESS_ERRORS.PART_REQUIRED,
    );
  });

  it('takes the region from the ten regions', () => {
    expect(CM_REGIONS.map((region) => region.key)).toEqual([
      'adamawa',
      'centre',
      'east',
      'far_north',
      'littoral',
      'north',
      'north_west',
      'west',
      'south',
      'south_west',
    ]);
    const region = addressParts(CM_ADDRESS).find(
      (part) => part.part === 'region',
    );
    expect(region?.options).toBe(CM_REGIONS);
  });

  it('prints the way it is written: B.P. before the town', () => {
    const address = {
      line1: 'Rue Exemple, près du marché',
      area: 'Quartier Exemple',
      poBox: '1234',
      city: 'Douala',
      region: 'littoral',
    };
    expect(parseAddress(CM_ADDRESS, address)).toEqual({
      ok: true,
      value: address,
    });
    expect(addressLines(CM_ADDRESS, address, 'fr')).toEqual([
      'Rue Exemple, près du marché',
      'Quartier Exemple',
      'B.P. 1234, Douala',
      'Littoral',
    ]);
    expect(addressLines(CM_ADDRESS, address, 'en')).toEqual([
      'Rue Exemple, près du marché',
      'Quartier Exemple',
      'P.O. Box 1234, Douala',
      'Littoral',
    ]);
  });
});
