import {
  PASSWORD_PROBLEMS,
  PASSWORD_RULES,
  findPasswordProblems,
} from './password-rules';

// Every password here is made up.
describe('the password rule, shared by core and the clients (ADR 0134)', () => {
  it('names each rule a password breaks, in a fixed order', () => {
    expect(findPasswordProblems('abc')).toEqual([
      'too_short',
      'no_uppercase',
      'no_digit',
    ]);
    expect(findPasswordProblems('Harbour73-green')).toEqual([]); // gitleaks:allow (made up for the tests)
  });

  it('refuses the passwords everybody tries first, and one built from the person', () => {
    expect(findPasswordProblems('Password123')).toEqual(['too_common']);
    expect(
      findPasswordProblems('BeaMbarga26', { identity: ['Bea Mbarga'] }),
    ).toEqual(['contains_identity']);
  });

  it('counts characters as a person sees them', () => {
    expect(PASSWORD_RULES.minLength).toBe(8);
    expect(findPasswordProblems('Aa1😀😀😀😀😀')).toEqual([]);
  });

  it('lists every problem it can name', () => {
    expect(PASSWORD_PROBLEMS).toEqual([
      'too_short',
      'too_long',
      'no_uppercase',
      'no_lowercase',
      'no_digit',
      'too_common',
      'contains_identity',
    ]);
  });
});
