import { accessTokenOf } from './bearer';

describe('the access token of a request', () => {
  it('is what follows "Bearer", in any case', () => {
    expect(accessTokenOf({ authorization: 'Bearer abc.def' })).toBe('abc.def');
    expect(accessTokenOf({ authorization: 'bearer abc' })).toBe('abc');
  });

  it('is a 401 when missing, of another scheme, too long or unprintable', () => {
    for (const authorization of [
      undefined,
      '',
      'Basic abc',
      'Bearer ',
      'Bearer a b',
      `Bearer ${'a'.repeat(513)}`,
      'Bearer abc\u00e9',
      ['Bearer a', 'Bearer b'],
    ]) {
      expect(() => accessTokenOf({ authorization })).toThrow(
        expect.objectContaining({ status: 401 }),
      );
    }
  });
});
