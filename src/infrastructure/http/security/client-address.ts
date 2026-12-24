import type { IncomingMessage } from "node:http";
import { isIP } from "node:net";

/** The eight groups of an IPv6 address, however it was written. */
function groupsOf(address: string): readonly string[] {
  const written = new URL(`http://[${address}]`).hostname.slice(1, -1);
  const [head = "", tail] = written.split("::");
  const before = head === "" ? [] : head.split(":");
  const after = tail === undefined || tail === "" ? [] : tail.split(":");
  return [...before, ...Array<string>(8 - before.length - after.length).fill("0"), ...after];
}

/** One spelling for each address, or undefined for anything that isn't one. */
function canonicalAddress(value: string): string | undefined {
  // A link-local address can name its network interface: "fe80::1%eth0".
  const address = value.trim().split("%", 1)[0]!;
  const version = isIP(address);
  if (version !== 6) return version === 4 ? address : undefined;
  const groups = groupsOf(address);
  // "::ffff:192.0.2.1" is how an IPv6 socket names an IPv4 address.
  if (groups.slice(0, 5).every((group) => group === "0") && groups[5] === "ffff") {
    return groups
      .slice(6)
      .map((group) => parseInt(group, 16))
      .flatMap((group) => [group >> 8, group & 255])
      .join(".");
  }
  return new URL(`http://[${address}]`).hostname.slice(1, -1);
}

/**
 * Who sent a request. `X-Forwarded-For` counts only when the connection comes from a trusted
 * proxy, and is read from the right: each proxy appends the address it saw, and anything further
 * left could have been typed by the visitor.
 */
export function clientAddress(
  request: IncomingMessage,
  trustedProxies: readonly string[] = [],
): string {
  const connection = canonicalAddress(request.socket.remoteAddress ?? "");
  if (connection === undefined) return "unknown";
  const trusted = new Set(trustedProxies.map(canonicalAddress));
  if (!trusted.has(connection)) return connection;
  const forwarded = [request.headers["x-forwarded-for"] ?? []].flat().join(",").split(",");
  for (const entry of forwarded.reverse()) {
    const address = canonicalAddress(entry);
    if (address === undefined) break;
    if (!trusted.has(address)) return address;
  }
  return connection;
}

/** What wrong PINs are counted for. One household or phone usually has a whole IPv6 /64. */
export function countedAddress(address: string): string {
  return isIP(address) === 6 ? `${groupsOf(address).slice(0, 4).join(":")}::/64` : address;
}
