import { lookup as dnsLookup } from "node:dns/promises";

/**
 * What Tapboard may dial and send when the operator gives it an address: the outbound webhooks and
 * the addresses JSON is read from share these checks.
 */

const MAX_URL_BYTES = 2_048;
const MAX_HEADER_COUNT = 32;
const MAX_HEADER_NAME_BYTES = 128;
const MAX_HEADER_VALUE_BYTES = 2_048;

export interface DnsLookupAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

export type DnsLookupAll = (
  hostname: string,
  options: { readonly all: true },
) => Promise<readonly DnsLookupAddress[]>;

const DENIED_HEADERS = new Set([
  "host",
  "content-length",
  "connection",
  "transfer-encoding",
  "upgrade",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "content-encoding",
  "expect",
  "via",
]);

function isForwardedHeader(name: string): boolean {
  return name === "x-forwarded" || name.startsWith("x-forwarded-");
}

function parseIpv4(value: string): number[] | undefined {
  const parts = value.split(".");
  if (parts.length !== 4) return undefined;
  const result = parts.map((part) => {
    if (!/^\d{1,3}$/u.test(part)) return -1;
    const number = Number(part);
    return number >= 0 && number <= 255 ? number : -1;
  });
  return result.some((part) => part < 0) ? undefined : result;
}

function ipv4Number(parts: readonly number[]): number {
  return ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0;
}

function ipv4FromNumber(value: number): number[] {
  return [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
}

function ipv4InRange(value: number, base: number, maskBits: number): boolean {
  const mask = maskBits === 0 ? 0 : (0xffffffff << (32 - maskBits)) >>> 0;
  return (value & mask) === (base & mask);
}

function isPublicIpv4(value: string): boolean {
  const parts = parseIpv4(value);
  if (parts === undefined) return false;
  const number = ipv4Number(parts);
  const blocked: readonly [string, number, number][] = [
    ["0.0.0.0", 0, 8],
    ["10.0.0.0", 10 << 24, 8],
    ["100.64.0.0", (100 << 24) | (64 << 16), 10],
    ["127.0.0.0", 127 << 24, 8],
    ["169.254.0.0", (169 << 24) | (254 << 16), 16],
    ["172.16.0.0", (172 << 24) | (16 << 16), 12],
    ["192.0.0.0", (192 << 24) | (0 << 16), 24],
    ["192.0.2.0", (192 << 24) | (0 << 16) | (2 << 8), 24],
    ["192.88.99.0", (192 << 24) | (88 << 16) | (99 << 8), 24],
    ["192.168.0.0", (192 << 24) | (168 << 16), 16],
    ["198.18.0.0", (198 << 24) | (18 << 16), 15],
    ["198.51.100.0", (198 << 24) | (51 << 16) | (100 << 8), 24],
    ["203.0.113.0", (203 << 24) | (0 << 16) | (113 << 8), 24],
    ["224.0.0.0", 224 << 24, 4],
    ["240.0.0.0", 240 << 24, 4],
  ];
  return !blocked.some(([, base, bits]) => ipv4InRange(number, base >>> 0, bits));
}

function parseIpv6(value: string): bigint[] | undefined {
  if (value.includes("%")) return undefined;
  const halves = value.split("::");
  if (halves.length > 2) return undefined;
  const parsePart = (part: string): number[] | undefined => {
    if (part.length === 0) return [];
    const pieces = part.split(":");
    const numbers: number[] = [];
    for (let index = 0; index < pieces.length; index += 1) {
      const piece = pieces[index]!;
      if (piece.includes(".")) {
        if (index !== pieces.length - 1) return undefined;
        const ipv4 = parseIpv4(piece);
        if (ipv4 === undefined) return undefined;
        numbers.push((ipv4[0]! << 8) | ipv4[1]!, (ipv4[2]! << 8) | ipv4[3]!);
      } else if (/^[0-9a-f]{1,4}$/iu.test(piece)) {
        numbers.push(Number.parseInt(piece, 16));
      } else {
        return undefined;
      }
    }
    return numbers;
  };

  const left = parsePart(halves[0] ?? "");
  const right = parsePart(halves.length === 2 ? (halves[1] ?? "") : "");
  if (left === undefined || right === undefined) return undefined;
  if (halves.length === 1 && left.length !== 8) return undefined;
  if (halves.length === 2 && left.length + right.length >= 8) return undefined;
  const values =
    halves.length === 2
      ? [...left, ...new Array<number>(8 - left.length - right.length).fill(0), ...right]
      : left;
  return values.map((part) => BigInt(part));
}

function ipv6Number(parts: readonly bigint[]): bigint {
  return parts.reduce((value, part) => (value << 16n) | part, 0n);
}

function ipv6InRange(value: bigint, base: bigint, prefixBits: number): boolean {
  const shift = 128 - prefixBits;
  return value >> BigInt(shift) === base >> BigInt(shift);
}

function isPublicIpv6(value: string): boolean {
  const parts = parseIpv6(value);
  if (parts === undefined) return false;
  const number = ipv6Number(parts);
  const mapped = ipv6InRange(number, 0xffffn << 32n, 96);
  if (mapped) {
    const lower = Number((number & 0xffffffffn).toString());
    return isPublicIpv4(ipv4FromNumber(lower).join("."));
  }
  // Public webhook targets are limited to the currently allocated global
  // unicast block. Other syntactically valid IPv6 space is reserved or local.
  if (!ipv6InRange(number, 0x2000n << 112n, 3)) return false;
  const blocked: readonly [bigint, number][] = [
    [0n, 128], // unspecified
    [1n, 128], // loopback
    [0n, 96], // deprecated IPv4-compatible space
    [0xfc00n << 112n, 7], // unique local
    [0xfe80n << 112n, 10], // link local
    [0xfec0n << 112n, 10], // deprecated site-local
    [0xffn << 120n, 8], // multicast
    [0x100n << 112n, 64], // discard-only
    [0x20010db8n << 96n, 32], // documentation
    [0x20010000n << 96n, 32], // Teredo
    [0x200100020000n << 80n, 48], // benchmarking
    [0x20010010n << 96n, 28], // ORCHID
    [0x20010020n << 96n, 28], // ORCHIDv2
    [0x20020000n << 96n, 16], // 6to4 (conservative reserved handling)
    [0x3ffen << 112n, 16], // 6bone
  ];
  return !blocked.some(([base, prefix]) => ipv6InRange(number, base, prefix));
}

/** True only for addresses that are safe candidates for public webhook dials. */
export function isPublicNetworkAddress(value: string): boolean {
  if (typeof value !== "string" || value.length === 0) return false;
  const normalized = value.startsWith("[") && value.endsWith("]") ? value.slice(1, -1) : value;
  const ipv4 = parseIpv4(normalized);
  if (ipv4 !== undefined) return isPublicIpv4(normalized);
  return isPublicIpv6(normalized);
}

function isPrivateIpv4(value: string): boolean {
  const parts = parseIpv4(value);
  if (parts === undefined) return false;
  const number = ipv4Number(parts);
  const allowed: readonly [number, number][] = [
    [10 << 24, 8], // RFC 1918
    [(172 << 24) | (16 << 16), 12], // RFC 1918
    [(192 << 24) | (168 << 16), 16], // RFC 1918
    [(100 << 24) | (64 << 16), 10], // shared address space (CGNAT, Tailscale)
  ];
  return allowed.some(([base, bits]) => ipv4InRange(number, base >>> 0, bits));
}

/**
 * True for RFC 1918, `100.64.0.0/10`, and unique-local `fc00::/7` addresses,
 * which an opted-in webhook may dial. Loopback, link-local (including cloud
 * metadata), multicast, and unspecified addresses are never private-network
 * targets.
 */
export function isPrivateNetworkAddress(value: string): boolean {
  if (typeof value !== "string" || value.length === 0) return false;
  const normalized = value.startsWith("[") && value.endsWith("]") ? value.slice(1, -1) : value;
  if (parseIpv4(normalized) !== undefined) return isPrivateIpv4(normalized);
  const parts = parseIpv6(normalized);
  if (parts === undefined) return false;
  const number = ipv6Number(parts);
  if (ipv6InRange(number, 0xffffn << 32n, 96)) {
    return isPrivateIpv4(ipv4FromNumber(Number(number & 0xffffffffn)).join("."));
  }
  return ipv6InRange(number, 0xfc00n << 112n, 7);
}

function networkFamily(value: string): 4 | 6 | undefined {
  const normalized = value.startsWith("[") && value.endsWith("]") ? value.slice(1, -1) : value;
  if (parseIpv4(normalized) !== undefined) return 4;
  return parseIpv6(normalized) === undefined ? undefined : 6;
}

export function isSafeDnsAddress(
  value: unknown,
  allowPrivateNetwork: boolean,
): value is DnsLookupAddress {
  if (typeof value !== "object" || value === null) return false;
  const address = (value as { readonly address?: unknown }).address;
  const family = (value as { readonly family?: unknown }).family;
  return (
    typeof address === "string" &&
    (family === 4 || family === 6) &&
    networkFamily(address) === family &&
    (isPublicNetworkAddress(address) || (allowPrivateNetwork && isPrivateNetworkAddress(address)))
  );
}

/** An http or https address without user info or a fragment; throws for anything else. */
export function parseNetworkUrl(input: string): URL {
  if (
    typeof input !== "string" ||
    input.length === 0 ||
    Buffer.byteLength(input, "utf8") > MAX_URL_BYTES ||
    /[\u0000-\u001f\u007f]/u.test(input)
  ) {
    throw new TypeError("The address is invalid");
  }
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new TypeError("The address is invalid");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new TypeError("The address must use http or https");
  }
  const authority = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/iu.exec(input)?.[1];
  if (
    url.username.length > 0 ||
    url.password.length > 0 ||
    url.host.includes("@") ||
    authority?.includes("@") === true
  ) {
    throw new TypeError("The address must not contain userinfo");
  }
  if (url.hash.length > 0 || url.hostname.length === 0) {
    throw new TypeError("The address is invalid");
  }
  return url;
}

export function validateHeaders(
  input: Readonly<Record<string, string>> | undefined,
): Record<string, string> {
  if (input === undefined) return {};
  const entries = Object.entries(input);
  if (entries.length > MAX_HEADER_COUNT) throw new TypeError("The headers are too numerous");
  const result: Record<string, string> = {};
  const names = new Set<string>();
  for (const [name, value] of entries) {
    const lower = name.toLowerCase();
    if (
      !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u.test(name) ||
      Buffer.byteLength(name, "utf8") > MAX_HEADER_NAME_BYTES ||
      lower === "content-type" ||
      DENIED_HEADERS.has(lower) ||
      isForwardedHeader(lower)
    ) {
      throw new TypeError("The header is not allowed");
    }
    if (names.has(lower)) throw new TypeError("The header is repeated");
    names.add(lower);
    if (
      typeof value !== "string" ||
      Buffer.byteLength(value, "utf8") > MAX_HEADER_VALUE_BYTES ||
      /[\u0000-\u001f\u007f]/u.test(value)
    ) {
      throw new TypeError("The header value is invalid");
    }
    result[lower] = value;
  }
  return result;
}

export function networkHostname(url: URL): string {
  return url.hostname.startsWith("[") && url.hostname.endsWith("]")
    ? url.hostname.slice(1, -1)
    : url.hostname;
}

export function lookupAll(
  hostname: string,
  options: { readonly all: true },
): Promise<readonly DnsLookupAddress[]> {
  return dnsLookup(hostname, options) as Promise<readonly DnsLookupAddress[]>;
}

export interface BrokerAddress {
  /** The one spelling of the address, always with its port. */
  readonly url: string;
  readonly secure: boolean;
  /** Without the brackets of an IPv6 address. */
  readonly hostname: string;
  readonly port: number;
}

/** An `mqtt` or `mqtts` address of a host and nothing else; throws for anything else. */
export function parseBrokerUrl(input: string): BrokerAddress {
  const scheme = /^(mqtts?):\/\//iu.exec(input)?.[1]?.toLowerCase();
  if (scheme === undefined) throw new TypeError("The address must use mqtt or mqtts");
  // Only for http does URL bring a host to its one spelling, but it drops the ports http uses.
  const rest = input.slice(scheme.length);
  const url = parseNetworkUrl(`http${rest}`);
  if (url.pathname !== "/" || url.search !== "")
    throw new TypeError("The address must not contain a path");
  const secure = scheme === "mqtts";
  const written = new URL(`mqtt${rest}`).port;
  const port = written === "" ? (secure ? 8883 : 1883) : Number(written);
  if (port === 0) throw new TypeError("The address is invalid");
  return {
    url: `${scheme}://${url.hostname}:${port}`,
    secure,
    hostname: networkHostname(url),
    port,
  };
}
