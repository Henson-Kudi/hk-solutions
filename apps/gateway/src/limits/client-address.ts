import ipaddr from 'ipaddr.js';

/** What of a request says where it came from. */
export interface AddressSource {
  headers: Readonly<Record<string, string | string[] | undefined>>;
  socket: { remoteAddress?: string | undefined };
}

const parsed = (text: string | undefined): string | undefined => {
  if (text === undefined || !ipaddr.isValid(text.trim())) {
    return undefined;
  }
  // An IPv4 address written as IPv6 ("::ffff:203.0.113.9") is the IPv4 one.
  return ipaddr.process(text.trim()).toString();
};

/**
 * The address a request came from, as far as the gateway can know it
 * (ADR 0071).
 *
 * Each proxy on the way adds the address it was called from to the end of
 * X-Forwarded-For. A client can write whatever it likes at the start of
 * that header, so only what our own proxies added is believed: with
 * `hops` proxies of ours in front, the address is the one `hops` places
 * from the end, counting the connection itself as the last.
 *
 *   hops 0   the connection's own address. The header is not read.
 *   hops 1   the last entry of the header: what our load balancer saw.
 *
 * A request that carries fewer entries than `hops` did not come through
 * our proxies. It is counted by the address it connected from.
 */
export const clientAddressOf = (
  source: AddressSource,
  hops: number,
): string | undefined => {
  const connected = parsed(source.socket.remoteAddress);
  // With no proxy of ours in front, `written[written.length - 0]` is past
  // the end: nothing is claimed, and the header counts for nothing.
  const header = source.headers['x-forwarded-for'];
  const written = (Array.isArray(header) ? header.join(',') : (header ?? ''))
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
  const claimed = written[written.length - hops];
  return parsed(claimed) ?? connected;
};

/**
 * What requests from an address are counted under. An IPv4 address is
 * counted as itself. An IPv6 address is counted by its first 64 bits: one
 * subscriber is handed that whole range, and could otherwise use a new
 * address for every request.
 */
export const addressKey = (address: string): string => {
  const ip = ipaddr.process(address);
  if (ip.kind() === 'ipv4') {
    return ip.toString();
  }
  const network = (ip as ipaddr.IPv6).parts
    .slice(0, 4)
    .map((part) => part.toString(16))
    .join(':');
  return `${network}::/64`;
};
