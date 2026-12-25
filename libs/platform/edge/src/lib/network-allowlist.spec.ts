import { createNetworkAllowlist } from './network-allowlist';

/** Documentation addresses only (RFC 5737, RFC 3849). */
describe('the networks a gateway takes requests from', () => {
  it('lets every address in, and one that could not be found, when nothing is listed', () => {
    const open = createNetworkAllowlist([]);
    expect(open.allows('203.0.113.9')).toBe(true);
    expect(open.allows('2001:db8::1')).toBe(true);
    expect(open.allows(undefined)).toBe(true);
  });

  it('lets in an address of a listed network, IPv4 or IPv6, and no other', () => {
    const office = createNetworkAllowlist([
      '203.0.113.0/24',
      ' 2001:db8:10::/48 ',
      '198.51.100.7',
    ]);
    expect(office.allows('203.0.113.1')).toBe(true);
    expect(office.allows('203.0.113.254')).toBe(true);
    expect(office.allows('203.0.114.1')).toBe(false);
    expect(office.allows('198.51.100.7')).toBe(true);
    expect(office.allows('198.51.100.8')).toBe(false);
    expect(office.allows('2001:db8:10:ffff::1')).toBe(true);
    expect(office.allows('2001:db8:11::1')).toBe(false);
  });

  it('reads an IPv4 address written as IPv6 as the IPv4 one', () => {
    const office = createNetworkAllowlist(['203.0.113.0/24']);
    expect(office.allows('::ffff:203.0.113.9')).toBe(true);
    expect(office.allows('::ffff:192.0.2.9')).toBe(false);
  });

  it('keeps IPv4 and IPv6 apart', () => {
    expect(createNetworkAllowlist(['::/0']).allows('203.0.113.9')).toBe(false);
    expect(createNetworkAllowlist(['0.0.0.0/0']).allows('2001:db8::1')).toBe(
      false,
    );
  });

  it('lets in no request whose address could not be found, or is not one, when a list is set', () => {
    const office = createNetworkAllowlist(['203.0.113.0/24']);
    expect(office.allows(undefined)).toBe(false);
    expect(office.allows('')).toBe(false);
    expect(office.allows('not-an-address')).toBe(false);
  });

  it('refuses an entry that is not a network, naming it', () => {
    for (const entry of ['office', '203.0.113.0/33', '203.0.113.300', '']) {
      expect(() => createNetworkAllowlist([entry])).toThrow(
        `"${entry}" is not a network`,
      );
    }
  });
});
