import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { SystemView } from "../src/shared/web/admin-system.ts";
import test, { type TestContext } from "node:test";

import { createApplication } from "../src/application.ts";
import { createAuthService } from "../src/features/auth/index.ts";
import {
  openDatabase,
  type DatabaseConnection,
} from "../src/infrastructure/database/connection.ts";
import {
  clientAddress,
  countedAddress,
} from "../src/infrastructure/http/security/client-address.ts";
import { createLogger } from "../src/infrastructure/logging.ts";

const PIN = "1234";
const WRONG = "9999";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.parse("2026-12-25T12:00:00.000Z");
const ORIGIN = "http://tapboard.test";
const FORM = "application/x-www-form-urlencoded";

async function room(context: TestContext) {
  const database = openDatabase(":memory:");
  context.after(() => database.close());
  const clock = { at: START };
  const auth = createAuthService(database, { now: () => new Date(clock.at) });
  await auth.setPin(PIN);
  const signIn = (pin: string, from: { address?: string; browser?: string }) =>
    auth.authenticate(pin, { address: "192.0.2.1", ...from });
  const wrong = async (times: number, from: { address?: string; browser?: string }) => {
    for (let index = 0; index < times; index += 1) {
      const result = await signIn(WRONG, from);
      assert.deepEqual(result, { authenticated: false, throttled: false }, `wrong PIN ${index}`);
    }
  };
  const recognized = async (address = "192.0.2.1") => {
    const result = await signIn(PIN, { address });
    assert.equal(result.authenticated, true);
    return browserToken(result.browserCookie);
  };
  return { database, clock, auth, signIn, wrong, recognized };
}

function browserToken(cookie: string | undefined): string {
  const token = /^tapboard_admin_browser=([A-Za-z0-9_-]{43});/u.exec(cookie ?? "")?.[1];
  assert.ok(token, "a sign-in recognizes the browser");
  return token;
}

function count(database: DatabaseConnection, table: "known_browsers" | "sign_in_failures") {
  return database
    .prepare<[], { readonly count: number }>(`SELECT count(*) AS count FROM ${table}`)
    .get()!.count;
}

function actions(database: DatabaseConnection): string[] {
  return database
    .prepare<[], { readonly action: string }>("SELECT action FROM activity_log ORDER BY rowid")
    .all()
    .map((row) => row.action);
}

void test("wrong PINs from a stranger block neither the owner's browser nor another address", async (context) => {
  const { signIn, wrong, recognized } = await room(context);
  const owner = await recognized();
  // The stranger shares the owner's address, as everyone at home does behind one router.
  await wrong(5, {});
  assert.deepEqual(await signIn(PIN, {}), { authenticated: false, throttled: true });
  assert.equal((await signIn(PIN, { address: "192.0.2.2" })).authenticated, true);
  assert.equal((await signIn(PIN, { browser: owner })).authenticated, true);
});

void test("an address gets five wrong PINs in 15 minutes and twenty in a day", async (context) => {
  const { clock, signIn, wrong } = await room(context);
  await wrong(5, {});
  // Trying while blocked is not counted, so it can't make the block last longer.
  clock.at = START + 14 * MINUTE;
  assert.equal((await signIn(WRONG, {})).throttled, true);
  for (const quarter of [1, 2, 3]) {
    clock.at = START + quarter * 15 * MINUTE;
    await wrong(5, {});
    assert.equal((await signIn(PIN, {})).throttled, true);
  }
  clock.at = START + 23 * HOUR;
  assert.equal((await signIn(PIN, {})).throttled, true);
  clock.at = START + 24 * HOUR;
  assert.equal((await signIn(PIN, {})).authenticated, true);
});

void test("strangers get fifty wrong PINs a day together, which never blocks a recognized browser", async (context) => {
  const { clock, signIn, wrong, recognized } = await room(context);
  const owner = await recognized("203.0.113.1");
  for (let host = 1; host <= 10; host += 1) await wrong(5, { address: `198.51.100.${host}` });
  clock.at = START + 23 * HOUR;
  assert.deepEqual(await signIn(PIN, { address: "198.51.100.99" }), {
    authenticated: false,
    throttled: true,
  });
  assert.equal((await signIn(PIN, { browser: owner })).authenticated, true);
  // The owner signing in does not hand the strangers another fifty.
  assert.equal((await signIn(PIN, { address: "198.51.100.99" })).throttled, true);
  clock.at = START + 24 * HOUR;
  assert.equal((await signIn(PIN, { address: "198.51.100.99" })).authenticated, true);
});

void test("a recognized browser has limits of its own", async (context) => {
  const { database, clock, signIn, wrong, recognized } = await room(context);
  const phone = await recognized();
  const laptop = await recognized();
  await wrong(4, { browser: phone });
  assert.equal((await signIn(PIN, { browser: phone })).authenticated, true);
  // Signing in cleared its count. Nothing it did counts for its address or for other browsers.
  for (const quarter of [0, 1, 2, 3]) {
    clock.at = START + quarter * 15 * MINUTE;
    await wrong(5, { browser: phone });
    assert.equal((await signIn(PIN, { browser: phone })).throttled, true);
  }
  clock.at = START + 2 * HOUR;
  assert.equal((await signIn(PIN, { browser: phone })).throttled, true);
  assert.equal((await signIn(PIN, { browser: laptop })).authenticated, true);
  assert.equal((await signIn(PIN, {})).authenticated, true);
  assert.equal(count(database, "sign_in_failures"), 20);
});

void test("right PINs sent at the same time all sign in, and guesses sent together stay in the limit", async (context) => {
  const { database, signIn } = await room(context);
  const together = await Promise.all([signIn(PIN, {}), signIn(PIN, {})]);
  assert.deepEqual(
    together.map((result) => result.authenticated),
    [true, true],
  );
  assert.equal(count(database, "sign_in_failures"), 0);
  const guesses = await Promise.all(Array.from({ length: 12 }, () => signIn(WRONG, {})));
  assert.equal(guesses.filter((result) => !result.throttled).length, 5);
});

void test("a clock that is set back can't keep anyone blocked", async (context) => {
  const { clock, signIn, wrong } = await room(context);
  clock.at = START + 24 * HOUR;
  await wrong(5, {});
  assert.equal((await signIn(PIN, {})).throttled, true);
  clock.at = START;
  assert.equal((await signIn(PIN, {})).authenticated, true);
});

void test("a new PIN recognizes only the browser that set it, and a reset clears every count", async (context) => {
  const { database, auth, signIn, wrong, recognized } = await room(context);
  const former = await recognized();
  await wrong(5, {});
  const { browserCookie } = await auth.changePin(PIN, "5678");
  const owner = browserToken(browserCookie);
  assert.notEqual(owner, former);
  assert.equal((await signIn("5678", { browser: former })).throttled, true);
  assert.equal((await signIn("5678", { browser: owner })).authenticated, true);

  await auth.resetOperatorPin(PIN);
  assert.equal(count(database, "sign_in_failures"), 0);
  assert.equal(count(database, "known_browsers"), 0);
  assert.equal((await signIn(PIN, {})).authenticated, true);
});

void test("recognizing a browser grants nothing and stores no token or address where it shows", async (context) => {
  const { database, clock, auth, signIn, wrong, recognized } = await room(context);
  const owner = await recognized();
  assert.equal(auth.authenticateSession(owner), undefined);
  assert.equal((await signIn(WRONG, { browser: owner })).authenticated, false);
  // Keeps the same token at the next sign-in, and never takes one it didn't issue.
  const again = await signIn(PIN, { browser: owner });
  assert.equal(browserToken(again.browserCookie), owner);
  const forged = "A".repeat(43);
  const other = await signIn(PIN, { browser: forged });
  assert.notEqual(browserToken(other.browserCookie), forged);
  const stored = database
    .prepare<[], { readonly token_digest: Buffer }>("SELECT token_digest FROM known_browsers")
    .all();
  assert.equal(stored.length, 2);
  assert.ok(stored.every((row) => row.token_digest.toString("base64url") !== owner));

  await wrong(5, { address: "203.0.113.77" });
  assert.deepEqual(actions(database).slice(-2), ["auth_login_failed", "auth_throttled"]);
  assert.doesNotMatch(
    JSON.stringify(database.prepare("SELECT * FROM activity_log").all()),
    /203\.0\.113\.77/u,
  );

  // The newest fifty are kept, and maintenance drops what is too old to matter.
  for (let index = 0; index < 52; index += 1) {
    clock.at += 1_000;
    await signIn(PIN, { address: "192.0.2.9" });
  }
  assert.equal(count(database, "known_browsers"), 50);
  clock.at += 24 * HOUR;
  auth.pruneExpiredSessions();
  assert.equal(count(database, "sign_in_failures"), 0);
  assert.equal(count(database, "known_browsers"), 50);
  clock.at += 366 * 24 * HOUR;
  auth.pruneExpiredSessions();
  assert.equal(count(database, "known_browsers"), 0);
});

function from(remoteAddress: string | undefined, forwarded?: string): IncomingMessage {
  return {
    socket: { remoteAddress },
    headers: forwarded === undefined ? {} : { "x-forwarded-for": forwarded },
  } as unknown as IncomingMessage;
}

void test("the address comes from X-Forwarded-For only behind a trusted proxy", () => {
  const proxies = ["10.0.0.2", "2001:db8::2"];
  for (const [connection, forwarded, expected, why] of [
    ["192.0.2.1", undefined, "192.0.2.1", "a direct connection"],
    ["::ffff:192.0.2.1", undefined, "192.0.2.1", "IPv4 on an IPv6 socket"],
    ["192.0.2.1", "203.0.113.9", "192.0.2.1", "a header from someone who is not a proxy"],
    ["10.0.0.2", "203.0.113.9", "203.0.113.9", "a trusted proxy"],
    ["::ffff:10.0.0.2", "203.0.113.9", "203.0.113.9", "a trusted proxy on an IPv6 socket"],
    ["2001:DB8:0::2", "203.0.113.9", "203.0.113.9", "the same IPv6 address written differently"],
    ["10.0.0.2", "6.6.6.6, 203.0.113.9", "203.0.113.9", "a forged entry in front"],
    ["10.0.0.2", "6.6.6.6, 203.0.113.9 , 10.0.0.2", "203.0.113.9", "two trusted proxies"],
    ["10.0.0.2", undefined, "10.0.0.2", "a proxy that sends no header"],
    ["10.0.0.2", "", "10.0.0.2", "an empty header"],
    ["10.0.0.2", "203.0.113.9, unknown", "10.0.0.2", "an entry that is no address"],
    ["10.0.0.2", "203.0.113.9:4711", "10.0.0.2", "an entry with a port"],
    ["10.0.0.2", "10.0.0.2", "10.0.0.2", "only proxies"],
    ["fe80::1%eth0", undefined, "fe80::1", "a link-local address with its interface"],
    [undefined, "203.0.113.9", "unknown", "a connection that is already gone"],
  ] as const)
    assert.equal(clientAddress(from(connection, forwarded), proxies), expected, why);
  assert.equal(clientAddress(from("127.0.0.1", "203.0.113.9"), []), "127.0.0.1");
});

void test("an IPv6 address counts as its whole /64 network", () => {
  assert.equal(countedAddress("203.0.113.9"), "203.0.113.9");
  assert.equal(countedAddress("unknown"), "unknown");
  assert.equal(countedAddress("2001:db8:1:2:3:4:5:6"), countedAddress("2001:db8:1:2::9"));
  assert.notEqual(countedAddress("2001:db8:1:2::9"), countedAddress("2001:db8:1:3::9"));
});

async function site(context: TestContext, trustedProxies: readonly string[]) {
  const directory = mkdtempSync("/tmp/tapboard-sign-in-");
  const databasePath = join(directory, "tapboard.sqlite3");
  const database = openDatabase(databasePath);
  await createAuthService(database, { canonicalOrigin: ORIGIN }).setPin(PIN);
  const application = createApplication({
    config: {
      host: "127.0.0.1",
      port: 0,
      databasePath,
      shutdownGraceMs: 100,
      canonicalExternalOrigin: ORIGIN,
      trustedProxies,
    },
    logger: createLogger({ sink: () => undefined }),
  });
  context.after(async () => {
    try {
      await application.stop();
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
  const base = `http://127.0.0.1:${(await application.start()).port}`;
  const signIn = async (pin: string, address: string, cookie = "") => {
    const response = await fetch(`${base}/admin/login`, {
      method: "POST",
      redirect: "manual",
      headers: {
        origin: ORIGIN,
        "content-type": FORM,
        "x-forwarded-for": address,
        ...(cookie === "" ? {} : { cookie }),
      },
      body: new URLSearchParams({ pin }),
    });
    const to = new URL(response.headers.get("location")!, base);
    return {
      says: to.searchParams.get("error") ?? to.pathname,
      cookies: response.headers.getSetCookie(),
    };
  };
  const changePin = (currentPin: string, newPin: string, cookie: string) =>
    fetch(`${base}/api/admin/system/actions/pin`, {
      method: "POST",
      headers: {
        origin: ORIGIN,
        cookie,
        "content-type": "application/json",
        "x-csrf-token": /tapboard_admin_csrf=([^;]+)/u.exec(cookie)![1]!,
        "x-tapboard-workspace": "live",
        "x-forwarded-for": "203.0.113.40",
      },
      body: JSON.stringify({ currentPin, newPin, confirmPin: newPin }),
    });
  return { base, database, signIn, changePin };
}

const pair = (cookies: readonly string[], name: string) =>
  cookies.find((cookie) => cookie.startsWith(`${name}=`))?.split(";", 1)[0] ?? "";
const BLOCKED = "Too many wrong PINs. Try again later.";

/** Keeps cookies as a browser does, and sends each only under its own path. */
function cookieJar() {
  const kept = new Map<string, { name: string; path: string; value: string }>();
  return {
    keep(cookies: readonly string[]) {
      for (const cookie of cookies) {
        const [pairOf = "", ...attributes] = cookie.split("; ");
        const [name = "", value = ""] = pairOf.split("=");
        const path = attributes.find((text) => text.startsWith("Path="))!.slice("Path=".length);
        if (attributes.includes("Max-Age=0")) kept.delete(name + path);
        else kept.set(name + path, { name, path, value });
      }
    },
    forget(name: string) {
      for (const [key, cookie] of kept) if (cookie.name === name) kept.delete(key);
    },
    header: (address: string) =>
      Array.from(kept.values())
        .filter(({ path }) => path === "/" || address === path || address.startsWith(`${path}/`))
        .map(({ name, value }) => `${name}=${value}`)
        .join("; "),
  };
}

void test("a forged X-Forwarded-For does not get more tries", async (context) => {
  const { signIn } = await site(context, []);
  for (let host = 1; host <= 5; host += 1)
    assert.equal((await signIn(WRONG, `203.0.113.${host}`)).says, "Sign-in failed.");
  // The right PIN and a wrong one get the same answer.
  assert.equal((await signIn(PIN, "203.0.113.6")).says, BLOCKED);
  assert.equal((await signIn(WRONG, "203.0.113.7")).says, BLOCKED);
});

void test("behind a trusted proxy each visitor counts alone, and the owner keeps a way in", async (context) => {
  const { base, database, signIn, changePin } = await site(context, ["127.0.0.1"]);
  const owner = await signIn(PIN, "203.0.113.1");
  assert.equal(owner.says, "/admin");
  const recognized = owner.cookies.find((cookie) => cookie.startsWith("tapboard_admin_browser="))!;
  for (const attribute of ["HttpOnly", "SameSite=Strict", "Path=/", "Max-Age=31536000"])
    assert.ok(recognized.split("; ").includes(attribute), attribute);

  for (let attempt = 0; attempt < 5; attempt += 1) await signIn(WRONG, "203.0.113.1");
  assert.equal((await signIn(PIN, "203.0.113.1")).says, BLOCKED);
  assert.equal((await signIn(PIN, "203.0.113.2")).says, "/admin");
  const browser = pair(owner.cookies, "tapboard_admin_browser");
  assert.equal((await signIn(PIN, "203.0.113.1", browser)).says, "/admin");

  const session = [
    pair(owner.cookies, "tapboard_admin_session"),
    pair(owner.cookies, "tapboard_admin_csrf"),
  ].join("; ");
  const system = await fetch(`${base}/api/admin/system/view`, {
    headers: { cookie: session, "x-forwarded-for": "203.0.113.1" },
  });
  assert.equal(((await system.json()) as SystemView).browserAddress, "203.0.113.1");

  // The browser that changes the PIN stays recognized while a stranger blocks its address.
  const changed = await changePin(PIN, "5678", session);
  assert.equal(changed.status, 200);
  const renewed = pair(changed.headers.getSetCookie(), "tapboard_admin_browser");
  assert.equal((await signIn("5678", "203.0.113.1", browser)).says, BLOCKED);
  assert.equal((await signIn("5678", "203.0.113.1", renewed)).says, "/admin");
  assert.equal(count(database, "known_browsers"), 1);
});

void test("wrong PINs in the PIN change count like wrong sign-ins", async (context) => {
  const { database, signIn, changePin } = await site(context, ["127.0.0.1"]);
  const { cookies } = await signIn(PIN, "203.0.113.40");
  const session = ["tapboard_admin_session", "tapboard_admin_csrf"]
    .map((name) => pair(cookies, name))
    .join("; ");
  const refusal = async (currentPin: string) => {
    const response = await changePin(currentPin, "5678", session);
    return [
      response.status,
      ((await response.json()) as { error: { message: string } }).error.message,
    ];
  };
  for (let attempt = 0; attempt < 5; attempt += 1)
    assert.deepEqual(await refusal(WRONG), [400, "The current PIN is wrong."]);
  // The right PIN gets the same answer, so an open page can't be used to find it.
  assert.deepEqual(await refusal(PIN), [429, BLOCKED]);
  assert.equal((await signIn(PIN, "203.0.113.40")).says, BLOCKED);
  assert.equal(count(database, "known_browsers"), 1);
  assert.equal((await signIn(PIN, "203.0.113.41")).says, "/admin");
});

void test("a PIN change needs the session that started it", async (context) => {
  const { auth, signIn } = await room(context);
  const { session } = await signIn(PIN, {});
  const change = auth.changePin(PIN, "5678", {}, { session: session! });
  auth.revokeAll();
  await assert.rejects(change);
  assert.equal((await signIn(PIN, {})).authenticated, true);
});

for (const isFromBefore of [false, true])
  void test(`a known browser unlocks and changes its PIN while a stranger blocks its address${isFromBefore ? ", with the cookie of an older version" : ""}`, async (context) => {
    const { base, database, signIn } = await site(context, ["127.0.0.1"]);
    const jar = cookieJar();
    const ADDRESS = "203.0.113.40";
    const post = async (path: string, body: object) => {
      const cookie = jar.header(path);
      const response = await fetch(base + path, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "content-type": "application/json",
          "x-csrf-token": /tapboard_admin_csrf=([^;]+)/u.exec(cookie)?.[1] ?? "",
          "x-tapboard-workspace": "live",
          "x-forwarded-for": ADDRESS,
          ...(cookie === "" ? {} : { cookie }),
        },
        body: JSON.stringify(body),
      });
      jar.keep(response.headers.getSetCookie());
      return response.status;
    };
    const first = await signIn(PIN, ADDRESS);
    jar.keep(
      isFromBefore
        ? first.cookies
            .filter((cookie) => !cookie.includes("Max-Age=0"))
            .map((cookie) =>
              cookie.startsWith("tapboard_admin_browser=")
                ? cookie.replace("Path=/;", "Path=/admin/login;")
                : cookie,
            )
        : first.cookies,
    );
    if (isFromBefore) {
      // The old cookie is known at its own address, and the sign-in there replaces it.
      const again = await signIn(PIN, ADDRESS, jar.header("/admin/login"));
      assert.equal(again.says, "/admin");
      jar.keep(again.cookies);
      assert.equal(count(database, "known_browsers"), 1);
    }
    // Two cookies with one name would make every cookie unreadable.
    assert.equal(jar.header("/admin/login").split("tapboard_admin_browser=").length, 2);

    for (let attempt = 0; attempt < 5; attempt += 1) await signIn(WRONG, ADDRESS);
    assert.equal((await signIn(PIN, ADDRESS)).says, BLOCKED);
    jar.forget("tapboard_admin_session");
    assert.equal(await post("/api/admin/unlock", { pin: PIN }), 200);
    const pins = { currentPin: PIN, newPin: "5678", confirmPin: "5678" };
    assert.equal(await post("/api/admin/system/actions/pin", pins), 200);
    jar.forget("tapboard_admin_session");
    assert.equal(await post("/api/admin/unlock", { pin: "5678" }), 200);
    assert.equal(count(database, "known_browsers"), 1);
  });
