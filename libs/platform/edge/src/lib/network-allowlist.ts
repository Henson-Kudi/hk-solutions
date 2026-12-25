import ipaddr from 'ipaddr.js';

/**
 * The networks a gateway takes requests from (ADR 0121), such as an office
 * or a VPN. Empty, every address is let in.
 */
export interface NetworkAllowlist {
  /** True when nothing is listed, or the address is in a listed network. */
  allows(address: string | undefined): boolean;
}

/**
 * From CIDR blocks: "203.0.113.0/24", "2001:db8::/32". A bare address is a
 * network of one. Throws, naming the entry, when one is not a network.
 *
 * An IPv4 address written as IPv6 ("::ffff:203.0.113.9") is the IPv4 one,
 * as `clientAddressOf` gives it; an IPv4 address is never in an IPv6
 * network, nor the other way round. With a list, a request whose address
 * could not be found is not let in.
 */
export const createNetworkAllowlist = (
  networks: readonly string[],
): NetworkAllowlist => {
  const parsed = networks.map((entry) => {
    const text = entry.trim();
    try {
      if (text.includes('/')) return ipaddr.parseCIDR(text);
      const one = ipaddr.process(text);
      return [one, one.kind() === 'ipv4' ? 32 : 128] as [
        ipaddr.IPv4 | ipaddr.IPv6,
        number,
      ];
    } catch {
      throw new Error(
        `"${text}" is not a network: write it as 203.0.113.0/24.`,
      );
    }
  });
  return {
    allows: (address) => {
      if (parsed.length === 0) return true;
      if (address === undefined || !ipaddr.isValid(address)) return false;
      const ip = ipaddr.process(address);
      return parsed.some(
        ([network, bits]) =>
          network.kind() === ip.kind() &&
          (ip as ipaddr.IPv4).match([network as ipaddr.IPv4, bits]),
      );
    },
  };
};
