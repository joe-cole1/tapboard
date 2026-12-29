import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  connectToBroker,
  type MqttOptions,
  type MqttSignIn,
} from "../src/features/outbound/transports/mqtt-connection.ts";
import { parseBrokerUrl } from "../src/infrastructure/network-address.ts";
import { startFakeBroker, toFakeBroker, type FakeBrokerOptions } from "./fixtures/fake-broker.ts";

const NEVER = new AbortController().signal;
const HOME: MqttSignIn = {
  url: "mqtt://broker.test:1883",
  username: null,
  allowPrivateNetwork: true,
};

const signIn = async (
  broker: Partial<MqttSignIn>,
  options: MqttOptions,
  stopped = NEVER,
): Promise<string> => {
  const result = await connectToBroker({ ...HOME, ...broker }, stopped, {}, options);
  if ("problem" in result) return result.problem;
  result.client.end(true);
  return "ok";
};

async function withBroker(
  options: FakeBrokerOptions,
  test: (broker: Awaited<ReturnType<typeof startFakeBroker>>) => Promise<void>,
): Promise<void> {
  const broker = await startFakeBroker(options);
  try {
    await test(broker);
  } finally {
    await broker.close();
  }
}

void describe("the address of a broker", () => {
  void it("has one spelling, always with its port", () => {
    assert.equal(parseBrokerUrl("mqtt://Broker.Test").url, "mqtt://broker.test:1883");
    assert.equal(parseBrokerUrl("MQTTS://broker.test/").url, "mqtts://broker.test:8883");
    // These are the ports http and https leave out.
    assert.equal(parseBrokerUrl("mqtt://broker.test:80").url, "mqtt://broker.test:80");
    assert.equal(parseBrokerUrl("mqtts://broker.test:443").url, "mqtts://broker.test:443");
    assert.equal(parseBrokerUrl("mqtt://0x7f.1").url, "mqtt://127.0.0.1:1883");
    assert.equal(parseBrokerUrl("mqtt://[FD00::1]:1884").hostname, "fd00::1");
  });

  void it("is a host and nothing else", () => {
    for (const address of [
      "http://broker.test",
      "ws://broker.test",
      "mqtt://user:secret@broker.test",
      "mqtt://broker.test/path",
      "mqtt://broker.test?topic=a",
      "mqtt://broker.test#a",
      "mqtt://broker.test:0",
      "mqtt://",
      "broker.test:1883",
    ])
      assert.throws(() => parseBrokerUrl(address), TypeError, address);
  });
});

void describe("signing in to a broker", () => {
  void it("sends the user name and password, and says when they are refused", async () => {
    await withBroker({ login: { username: "tapboard", password: "right" } }, async (broker) => {
      const to = toFakeBroker(broker);
      assert.equal(await signIn({ username: "tapboard", password: "right" }, to), "ok");
      assert.equal(
        await signIn({ username: "tapboard", password: "wrong" }, to),
        "mqtt_auth_refused",
      );
      assert.equal(await signIn({}, to), "mqtt_auth_refused");
      assert.deepEqual(
        broker.logins.map(({ username, password }) => [username, password]),
        [
          ["tapboard", "right"],
          ["tapboard", "wrong"],
          [null, null],
        ],
      );
      broker.behaviour.refuseWith = 3;
      assert.equal(
        await signIn({ username: "tapboard", password: "right" }, to),
        "mqtt_refused",
        "a broker that is busy says nothing about the password",
      );
    });
  });

  void it("gives up on a broker that says nothing, and on one that isn't there", async () => {
    const broker = await startFakeBroker();
    broker.behaviour.silent = true;
    const to = toFakeBroker(broker);
    assert.equal(await signIn({}, { ...to, timeoutMs: 50 }), "mqtt_timeout");
    await broker.close();
    assert.equal(await signIn({}, to), "mqtt_unreachable");
    assert.equal(
      await signIn({}, { ...to, lookup: () => Promise.reject(new Error("ENOTFOUND")) }),
      "mqtt_not_found",
    );
    const never = { ...to, lookup: () => new Promise<never>(() => undefined) };
    assert.equal(await signIn({}, { ...never, timeoutMs: 50 }), "mqtt_timeout");
    const stopped = new AbortController();
    const waiting = signIn({}, never, stopped.signal);
    stopped.abort();
    assert.equal(await waiting, "mqtt_closed_here");
  });

  void it("dials private addresses only when allowed, and this server never", async () => {
    await withBroker({}, async (broker) => {
      const home = toFakeBroker(broker, "192.168.1.20");
      assert.equal(await signIn({ allowPrivateNetwork: false }, home), "mqtt_address_not_allowed");
      assert.equal(await signIn({ allowPrivateNetwork: true }, home), "ok");
      assert.deepEqual(home.dialled, ["192.168.1.20:1883"]);
      assert.equal(
        await signIn({ allowPrivateNetwork: false }, toFakeBroker(broker, "93.184.216.34")),
        "ok",
      );
      for (const address of ["127.0.0.1", "169.254.169.254", "0.0.0.0", "::1", "fe80::1"]) {
        const to = toFakeBroker(broker, address);
        assert.equal(await signIn({}, to), "mqtt_address_not_allowed", address);
        assert.deepEqual(to.dialled, []);
      }
      const both = {
        ...home,
        lookup: () =>
          Promise.resolve([
            { address: "192.168.1.20", family: 4 as const },
            { address: "127.0.0.1", family: 4 as const },
          ]),
      };
      assert.equal(await signIn({}, both), "mqtt_address_not_allowed", "one bad address is enough");
      assert.equal(broker.logins.length, 2);
    });
  });
});
