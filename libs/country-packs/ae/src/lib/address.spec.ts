import {
  ADDRESS_ERRORS,
  addressLines,
  addressParts,
  parseAddress,
} from '@hk/country-packs/kernel';
import { AE_ADDRESS } from './address';
import { AE_EMIRATES } from './business';
import { aePack } from './pack';

describe('a UAE address', () => {
  it('is the pack’s address format', () => {
    expect(aePack.address).toBe(AE_ADDRESS);
  });

  it('has a building and street, an area, a city, a P.O. Box and an emirate, and no postal code', () => {
    expect(addressParts(AE_ADDRESS).map((part) => part.part)).toEqual([
      'line1',
      'line2',
      'area',
      'city',
      'poBox',
      'region',
    ]);
  });

  it('requires the emirate, from the same seven as the legal details', () => {
    const emirate = addressParts(AE_ADDRESS).find(
      (part) => part.part === 'region',
    );
    expect(emirate?.required).toBe(true);
    expect(emirate?.options).toBe(AE_EMIRATES);
    const refused = parseAddress(AE_ADDRESS, { area: 'Sample Area' });
    expect(refused.ok ? null : refused.error.code).toBe(
      ADDRESS_ERRORS.PART_REQUIRED,
    );
  });

  it('prints the emirate by its name', () => {
    const address = {
      line1: 'Office 101, Sample Tower',
      area: 'Sample Area',
      poBox: '12345',
      region: 'dubai',
    };
    expect(parseAddress(AE_ADDRESS, address)).toEqual({
      ok: true,
      value: address,
    });
    expect(addressLines(AE_ADDRESS, address, 'en')).toEqual([
      'Office 101, Sample Tower',
      'Sample Area',
      'P.O. Box 12345',
      'Dubai',
    ]);
    expect(addressLines(AE_ADDRESS, address, 'fr')).toEqual([
      'Office 101, Sample Tower',
      'Sample Area',
      'B.P. 12345',
      'Dubaï',
    ]);
  });
});
