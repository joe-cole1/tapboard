import { request as httpRequest, validateHeaderValue } from "node:http";
import { request as httpsRequest } from "node:https";
import { TextDecoder } from "node:util";

import {
  isSafeDnsAddress,
  lookupAll,
  networkHostname,
  parseNetworkUrl,
  validateHeaders,
  type DnsLookupAddress,
  type DnsLookupAll,
} from "../../infrastructure/network-address.ts";

/** Looking up, connecting and reading the whole answer together. */
const TIMEOUT_MS = 10_000;
/** The same limit as a posted message. */
const MAX_ANSWER_BYTES = 16 * 1024;

export interface FetchJsonTarget {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly allowPrivateNetwork: boolean;
}

export interface FetchJsonOptions {
  readonly lookup?: DnsLookupAll;
  readonly request?: typeof httpRequest;
  readonly timeoutMs?: number;
}

/** The answer's text, or a code that says why there is none. The code never holds the address. */
export type FetchJsonResult = { readonly text: string } | { readonly problem: string };

export type FetchJson = (target: FetchJsonTarget, stopped: AbortSignal) => Promise<FetchJsonResult>;

const aborted = (signal: AbortSignal): Promise<never> =>
  new Promise((_resolve, reject) => {
    const stop = (): void => reject(new Error("aborted"));
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });

/** The headers to send; throws for any that Tapboard or Node refuses to send. */
export function checkHeaders(input: Readonly<Record<string, string>>): Record<string, string> {
  const headers = validateHeaders(input);
  for (const [name, value] of Object.entries(headers)) validateHeaderValue(name, value);
  return headers;
}

const CERTIFICATE_PROBLEM = /CERT|SIGNATURE|ERR_TLS|UNABLE_TO_/u;

/**
 * One GET to an address the operator gave. The name is looked up for this request only, every
 * address it has must be allowed, and the connection goes to the one that was checked. Redirects
 * are never followed, so the secret header reaches only the host it was entered for.
 */
export async function fetchJson(
  target: FetchJsonTarget,
  stopped: AbortSignal,
  options: FetchJsonOptions = {},
): Promise<FetchJsonResult> {
  let url: URL;
  let headers: Record<string, string>;
  try {
    url = parseNetworkUrl(target.url);
    headers = checkHeaders(target.headers);
  } catch {
    return { problem: "polling.invalid_settings" };
  }
  const timeout = AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS);
  const signal = AbortSignal.any([timeout, stopped]);
  const failed = (problem: string): FetchJsonResult => ({
    problem: timeout.aborted ? "polling.timeout" : problem,
  });

  let addresses: readonly DnsLookupAddress[];
  try {
    addresses = await Promise.race([
      (options.lookup ?? lookupAll)(networkHostname(url), { all: true }),
      aborted(signal),
    ]);
  } catch {
    return failed("polling.not_found");
  }
  const [approved] = addresses;
  if (
    approved === undefined ||
    addresses.some((address) => !isSafeDnsAddress(address, target.allowPrivateNetwork))
  )
    return { problem: "polling.address_not_allowed" };

  return new Promise((resolve) => {
    let answered = false;
    const send = options.request ?? (url.protocol === "https:" ? httpsRequest : httpRequest);
    const request = send(
      {
        protocol: url.protocol,
        hostname: networkHostname(url),
        ...(url.port === "" ? {} : { port: Number(url.port) }),
        path: `${url.pathname}${url.search}`,
        method: "GET",
        // A new socket every time, and only to the address checked above.
        agent: false,
        family: approved.family,
        lookup: (_hostname, lookupOptions, callback) => {
          if (lookupOptions.all)
            callback(null, [{ address: approved.address, family: approved.family }]);
          else callback(null, approved.address, approved.family);
        },
        headers: {
          accept: "application/json",
          "user-agent": "Tapboard/2",
          ...headers,
          "accept-encoding": "identity",
        },
        signal,
      },
      (response) => {
        answered = true;
        const finish = (result: FetchJsonResult): void => {
          resolve(result);
          response.destroy();
        };
        const status = response.statusCode ?? 0;
        if (status >= 300 && status < 400) return finish({ problem: "polling.redirect" });
        if (status < 200 || status >= 300) return finish({ problem: `polling.http_${status}` });
        const chunks: Buffer[] = [];
        let bytes = 0;
        response.on("data", (chunk: Buffer) => {
          bytes += chunk.byteLength;
          if (bytes > MAX_ANSWER_BYTES) finish({ problem: "signal.message_too_large" });
          else chunks.push(chunk);
        });
        response.on("end", () => finish({ text: new TextDecoder().decode(Buffer.concat(chunks)) }));
        response.on("error", () => finish(failed("polling.cut_off")));
      },
    );
    request.on("error", (error: NodeJS.ErrnoException) =>
      resolve(
        failed(
          CERTIFICATE_PROBLEM.test(error.code ?? "")
            ? "polling.certificate"
            : "polling.unreachable",
        ),
      ),
    );
    // After "101 Switching Protocols" there is neither an answer nor an error.
    request.on("close", () => {
      if (!answered) resolve(failed("polling.cut_off"));
    });
    request.end();
  });
}
