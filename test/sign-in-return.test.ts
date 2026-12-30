import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { signInLocation, safeReturnPath } from "../src/features/web/admin/context.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { publicBootstrap } from "./fixtures/public-bootstrap.ts";
import { adminApp } from "./fixtures/admin-app.ts";

const FORM = {
  origin: "http://127.0.0.1:3000",
  "content-type": "application/x-www-form-urlencoded",
};
const app = (context: TestContext) => adminApp(context, openDatabase(":memory:"));

void test("only a page of this Tapboard is a place to return to", () => {
  for (const path of [
    "/admin",
    "/admin/?tab=home",
    "/admin?view=all&view=two&search=a%20b",
    "/admin/overview?q=old",
    "/admin/keg-room",
    "/admin/taps/1?tab=sensors",
    "/k/3",
    "/t/12",
    "/admin/logs?page=2&q=a%20b",
  ])
    assert.equal(safeReturnPath(path), path);
  // A header can only hold plain characters.
  assert.equal(safeReturnPath("/admin/taps?q=日本#x"), "/admin/taps?q=%E6%97%A5%E6%9C%AC");
  for (const hostile of [
    undefined,
    "",
    "/",
    "https://evil.test/admin/overview",
    "//evil.test/admin/overview",
    "///evil.test/admin/",
    "/\\evil.test/admin/",
    "\\\\evil.test/admin/",
    "/admin/\\..\\..\\evil",
    "/admin/..//evil.test",
    "/admin/../..//evil.test/k/3",
    "/admin/%2e%2e//evil.test",
    "/k/../../evil",
    "javascript:alert(1)",
    "/admin/overview\r\nset-cookie: a=b",
    "/admin/\tevil",
    " /admin/overview",
    "admin/overview",
    "/administrator",
    "/admin/login",
    "/admin/login?next=/admin/login",
    "/admin/%6cogin",
    "/admin/logout",
    "/api/admin/kegs",
    "/kegs/3",
    `/admin/${"a".repeat(512)}`,
  ])
    assert.equal(safeReturnPath(hostile), undefined, JSON.stringify(hostile));
});

void test("an old message is not repeated after signing in", () => {
  assert.equal(
    signInLocation("/admin/taps/1?tab=sensors&error=Not+saved&notice=x"),
    `/admin/login?next=${encodeURIComponent("/admin/taps/1?tab=sensors")}`,
  );
  assert.equal(signInLocation("/admin"), "/admin/login");
  const bookmark = "/admin/overview?view=all&view=two&q=a%20b";
  assert.equal(signInLocation(bookmark), `/admin/login?next=${encodeURIComponent(bookmark)}`);
});

void test("signing in returns to the page that asked for it, also after a wrong PIN", async (context) => {
  const admin = await app(context);
  const request: typeof admin.request = (...args) => admin.request(...args);
  const wanted = "/admin/keg-room/kegs?status=active&page=1";
  const asked = await request("GET", wanted);
  assert.equal(asked.status, 303);
  assert.equal(asked.location, `/admin/login?next=${encodeURIComponent(wanted)}`);

  const page = await request("GET", asked.location ?? "");
  const login = publicBootstrap(page.body).data;
  assert.equal(login.page, "login");
  if (login.page === "login") assert.equal(login.next, wanted);

  const signIn = (pin: string, next: string) =>
    request("POST", "/admin/login", {
      headers: FORM,
      body: new URLSearchParams({ pin, next }).toString(),
    });
  const wrong = await signIn("0000", wanted);
  const location = new URL(wrong.location!, "http://127.0.0.1:3000");
  assert.equal(location.pathname, "/admin/login");
  assert.equal(location.searchParams.get("next"), wanted);
  assert.equal(location.searchParams.get("error"), "Sign-in failed.");
  assert.equal((await signIn("1234", wanted)).location, wanted);
  assert.equal((await signIn("1234", "//evil.test/admin/")).location, "/admin");
});

void test("someone who is already signed in goes straight to the page", async (context) => {
  const admin = await app(context);
  const redirect = (path: string) => admin.redirect(path);
  assert.equal(await redirect("/admin/login?next=%2Fadmin%2Ftaps"), "/admin/taps");
  assert.equal(await redirect("/admin/login?next=https%3A%2F%2Fevil.test"), "/admin");
});
