import assert from "node:assert/strict";
import { createServer, request as httpRequest, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo, LookupFunction } from "node:net";
import type { ServerResponse } from "node:http";
import test, { type TestContext } from "node:test";

import { fetchJson, type FetchJsonTarget } from "../src/features/signals/fetch-json.ts";

const never = new AbortController().signal;
const target = (values: Partial<FetchJsonTarget> = {}): FetchJsonTarget => ({
  url: "http://device.example/status?full=1",
  headers: {},
  allowPrivateNetwork: true,
  ...values,
});
const at =
  (...addresses: string[]) =>
  () =>
    Promise.resolve(
      addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }) as const),
    );

/**
 * A fake device. This server itself is never allowed, so the reader believes the device is at
 * 192.168.1.50 and only the last step, the connection, is sent to the fake one.
 */
async function device(context: TestContext, answer: (response: ServerResponse) => void) {
  const seen: { url: string | undefined; headers: IncomingHttpHeaders }[] = [];
  const server = createServer((request, response) => {
    seen.push({ url: request.url, headers: request.headers });
    answer(response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const { port } = server.address() as AddressInfo;
  const dialed: string[] = [];
  const request = ((options: { lookup: LookupFunction }, callback: never) =>
    httpRequest(
      {
        ...options,
        port,
        lookup: (hostname, lookupOptions, done) =>
          options.lookup(hostname, lookupOptions, (error, address, family) => {
            dialed.push(typeof address === "string" ? address : address[0]!.address);
            if (lookupOptions.all) done(error, [{ address: "127.0.0.1", family: 4 }]);
            else done(error, "127.0.0.1", family);
          }),
      },
      callback,
    )) as unknown as typeof httpRequest;
  return {
    seen,
    dialed,
    read: (values: Partial<FetchJsonTarget> = {}, timeoutMs = 5_000, stopped = never) =>
      fetchJson(target(values), stopped, { lookup: at("192.168.1.50"), request, timeoutMs }),
  };
}

void test("reads the address with the secret header, at the address that was checked", async (context) => {
  const { read, seen, dialed } = await device(context, (response) => response.end('{"weight":12}'));
  assert.deepEqual(await read({ headers: { "X-API-Key": "fake-key" } }), { text: '{"weight":12}' });
  assert.deepEqual(dialed, ["192.168.1.50"]);
  assert.equal(seen[0]!.url, "/status?full=1");
  assert.match(seen[0]!.headers.host!, /^device\.example:/u);
  assert.equal(seen[0]!.headers["x-api-key"], "fake-key");
});

void test("refuses this server, link-local and metadata addresses, and private ones unless allowed", async () => {
  const connect = (() => assert.fail("must not connect")) as unknown as typeof httpRequest;
  const read = (allowPrivateNetwork: boolean, ...addresses: string[]) =>
    fetchJson(target({ allowPrivateNetwork }), never, {
      lookup: at(...addresses),
      request: connect,
    });
  const refused = { problem: "polling.address_not_allowed" };
  for (const address of [
    "127.0.0.1",
    "0.0.0.0",
    "169.254.169.254",
    "::1",
    "::",
    "fe80::1",
    "::ffff:127.0.0.1",
    "::ffff:169.254.169.254",
    "64:ff9b::7f00:1",
  ])
    assert.deepEqual(await read(true, address), refused, address);
  for (const address of ["192.168.1.50", "10.0.0.5", "100.64.0.1", "fd00::5", "::ffff:10.0.0.5"])
    assert.deepEqual(await read(false, address), refused, address);
  assert.deepEqual(await read(true, "192.168.1.50", "127.0.0.1"), refused, "every address counts");
  assert.deepEqual(await read(true), refused, "a name without an address");
});

void test("an answer that isn't one, or a header that can't be sent, still ends the read", async (context) => {
  const { read, seen } = await device(context, (response) => {
    response.socket!.end(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n",
    );
  });
  assert.deepEqual(
    await Promise.race([read(), new Promise((resolve) => setTimeout(resolve, 2_000, "no end"))]),
    { problem: "polling.cut_off" },
  );
  assert.deepEqual(await read({ headers: { "X-API-Key": "\u201cfake\u201d" } }), {
    problem: "polling.invalid_settings",
  });
  assert.equal(seen.length, 1, "nothing was sent with that header");
});

void test("a name is looked up again for every read, so it can't change to this server", async () => {
  const answers = ["93.184.216.34", "127.0.0.1"];
  const dialed: string[] = [];
  const request = (() => {
    dialed.push("connected");
    throw new Error("far enough");
  }) as unknown as typeof httpRequest;
  const read = () =>
    fetchJson(target({ allowPrivateNetwork: false }), never, {
      lookup: () => at(answers.shift()!)(),
      request,
    });
  await assert.rejects(read(), /far enough/u);
  assert.deepEqual(await read(), { problem: "polling.address_not_allowed" });
  assert.equal(dialed.length, 1);
});

void test("an address written as a number is checked too, without a fake lookup", async () => {
  for (const url of ["http://127.0.0.1:9/", "http://[::1]:9/", "http://2130706433:9/"])
    assert.deepEqual(
      await fetchJson(target({ url }), never),
      { problem: "polling.address_not_allowed" },
      url,
    );
});

void test("a redirect isn't followed, so the header goes nowhere else", async (context) => {
  const { read, seen } = await device(context, (response) => {
    response.writeHead(302, { location: "http://other.example/" });
    response.end('{"weight":1}');
  });
  assert.deepEqual(await read({ headers: { authorization: "fake" } }), {
    problem: "polling.redirect",
  });
  assert.equal(seen.length, 1);
});

void test("an answer other than 2xx, a cut-off answer and a refused connection are problems", async (context) => {
  const missing = await device(context, (response) => {
    response.writeHead(404);
    response.end("{}");
  });
  assert.deepEqual(await missing.read(), { problem: "polling.http_404" });
  const cut = await device(context, (response) => {
    response.writeHead(200, { "content-length": "100" });
    response.write('{"weight":');
    setTimeout(() => response.destroy(), 20);
  });
  assert.deepEqual(await cut.read(), { problem: "polling.cut_off" });
  const gone = await device(context, (response) => response.destroy());
  assert.deepEqual(await gone.read(), { problem: "polling.unreachable" });
});

void test("16 KiB is the most it reads, however long the answer goes on", async (context) => {
  const exact = await device(context, (response) => response.end(" ".repeat(16_384)));
  assert.deepEqual(await exact.read(), { text: " ".repeat(16_384) });
  const endless = await device(context, (response) => {
    const timer = setInterval(() => response.write("x".repeat(4_096)), 1);
    response.on("close", () => clearInterval(timer));
  });
  assert.deepEqual(await endless.read(), { problem: "signal.message_too_large" });
});

void test("the time limit covers the lookup, the wait and a slow answer", async (context) => {
  const slow = { problem: "polling.timeout" };
  assert.deepEqual(
    await fetchJson(target(), never, { lookup: () => new Promise(() => undefined), timeoutMs: 50 }),
    slow,
  );
  const silent = await device(context, () => undefined);
  assert.deepEqual(await silent.read({}, 100), slow);
  const dripping = await device(context, (response) => {
    const timer = setInterval(() => response.write(" "), 10);
    response.on("close", () => clearInterval(timer));
  });
  assert.deepEqual(await dripping.read({}, 200), slow);
});

void test("stopping ends a read that is waiting", async (context) => {
  const silent = await device(context, () => undefined);
  const stop = new AbortController();
  const reading = silent.read({}, 5_000, stop.signal);
  setTimeout(() => stop.abort(), 20);
  assert.ok("problem" in (await reading));
});

void test("a name that can't be found, and settings that can't be used", async () => {
  assert.deepEqual(
    await fetchJson(target(), never, { lookup: () => Promise.reject(new Error("ENOTFOUND")) }),
    { problem: "polling.not_found" },
  );
  for (const values of [
    { url: "ftp://device.example/" },
    { url: "http://user:fake@device.example/" },
    { headers: { host: "other.example" } },
    { headers: { "x-key": "a\r\nb: c" } },
  ])
    assert.deepEqual(await fetchJson(target(values), never), {
      problem: "polling.invalid_settings",
    });
});
