import { addressKey, clientAddressOf } from './client-address';

// Addresses from the ranges set aside for examples.
const from = (
  connected: string | undefined,
  forwarded?: string | string[],
) => ({
  socket: { remoteAddress: connected },
  headers: forwarded === undefined ? {} : { 'x-forwarded-for': forwarded },
});

describe('the address a request came from', () => {
  describe('with no proxy of ours in front', () => {
    it('is the address that connected, whatever the header says', () => {
      expect(clientAddressOf(from('203.0.113.9', '198.51.100.1'), 0)).toBe(
        '203.0.113.9',
      );
      expect(clientAddressOf(from('203.0.113.9'), 0)).toBe('203.0.113.9');
    });

    it('reads an IPv4 address written as IPv6 as the IPv4 one', () => {
      expect(clientAddressOf(from('::ffff:203.0.113.9'), 0)).toBe(
        '203.0.113.9',
      );
    });

    it('is unknown when the connection has none', () => {
      expect(clientAddressOf(from(undefined), 0)).toBeUndefined();
    });
  });

  describe('with one proxy of ours in front', () => {
    it('is the last entry of the header: what our proxy saw', () => {
      expect(clientAddressOf(from('10.0.0.5', '203.0.113.9'), 1)).toBe(
        '203.0.113.9',
      );
    });

    it('is not what a client wrote in front of it', () => {
      // The client sent "X-Forwarded-For: 198.51.100.1". Our proxy added
      // the address it was really called from.
      expect(
        clientAddressOf(from('10.0.0.5', '198.51.100.1, 203.0.113.9'), 1),
      ).toBe('203.0.113.9');
      expect(
        clientAddressOf(from('10.0.0.5', ['198.51.100.1', '203.0.113.9']), 1),
      ).toBe('203.0.113.9');
    });

    it('is the address that connected when the request did not come through the proxy', () => {
      expect(clientAddressOf(from('203.0.113.9'), 1)).toBe('203.0.113.9');
      expect(clientAddressOf(from('203.0.113.9', ''), 1)).toBe('203.0.113.9');
    });

    it('is the address that connected when the entry is no address', () => {
      expect(clientAddressOf(from('10.0.0.5', 'unknown'), 1)).toBe('10.0.0.5');
      expect(clientAddressOf(from('10.0.0.5', '203.0.113.9:4711'), 1)).toBe(
        '10.0.0.5',
      );
    });
  });

  describe('with two proxies of ours in front', () => {
    it('is the entry before the last', () => {
      expect(
        clientAddressOf(
          from('10.0.0.5', '198.51.100.1, 203.0.113.9, 10.0.0.9'),
          2,
        ),
      ).toBe('203.0.113.9');
    });

    it('is the address that connected when there are fewer entries than proxies', () => {
      expect(clientAddressOf(from('10.0.0.5', '203.0.113.9'), 2)).toBe(
        '10.0.0.5',
      );
    });
  });
});

describe('what an address is counted under', () => {
  it('is itself for IPv4', () => {
    expect(addressKey('203.0.113.9')).toBe('203.0.113.9');
    expect(addressKey('::ffff:203.0.113.9')).toBe('203.0.113.9');
  });

  it('is its first 64 bits for IPv6: one subscriber has them all', () => {
    expect(addressKey('2001:db8:12:3400:aaaa:bbbb:cccc:dddd')).toBe(
      '2001:db8:12:3400::/64',
    );
    expect(addressKey('2001:db8:12:3400::1')).toBe(
      addressKey('2001:db8:12:3400:ffff:ffff:ffff:ffff'),
    );
    expect(addressKey('2001:db8:12:3401::1')).not.toBe(
      addressKey('2001:db8:12:3400::1'),
    );
  });
});
