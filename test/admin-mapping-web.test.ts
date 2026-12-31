import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { createTapService } from "../src/features/taps/service.ts";
import { MAX_MAPPING_ROWS } from "../src/features/signals/mapping.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import { activityPage } from "./fixtures/hardware-views.ts";
import { tapTab } from "./fixtures/tap-views.ts";

const text = (html: string) =>
  html
    .replace(/<(script|style|datalist|select)[\s\S]*?<\/\1>/gu, " ")
    .replace(/<[^>]*>/gu, " ")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replace(/\s+/gu, " ");

/** Two Taps and one JSON webhook, added on the page as the operator does. */
async function taproom(context: TestContext, keyPlace: "header" | "address" = "header") {
  const database = openDatabase(":memory:");
  const taps = createTapService(database);
  const [one, two] = [1, 2].map((tapNumber) => taps.createTap({ tapNumber }));
  const admin = await adminApp(context, database);
  const added = await admin.submit("/admin/connections/new/json-webhook", {
    name: "Kitchen scale",
    keyPlace,
  });
  assert.equal(added.status, 200);
  const key = /tbk_[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)?/u.exec(added.body)![0];
  const id = /\/api\/v1\/webhooks\/([0-9a-f-]{36})/u.exec(added.body)![1]!;
  const page = `/admin/connections/${id}`;
  return {
    database,
    admin,
    added: added.body,
    id,
    key,
    page,
    tapIds: [one!.id, two!.id] as const,
    send: async (message: unknown) => {
      const { status, body } = await admin.request(
        "POST",
        `/api/v1/webhooks/${id}${keyPlace === "address" ? `/${key}` : ""}`,
        {
          headers: keyPlace === "address" ? {} : { authorization: `Bearer ${key}` },
          body: typeof message === "string" ? message : JSON.stringify(message),
        },
      );
      return { status, body };
    },
    /** What the browser would post for these rows, with the page's own revision. */
    form: async (
      rows: readonly Record<string, string>[],
      extra: Record<string, string> = {},
    ): Promise<Record<string, string>> => ({
      revision: /name="revision" value="([^"]+)"/u.exec(await admin.get(`${page}/mapping`))![1]!,
      timeField: "",
      ...Object.fromEntries(
        rows.flatMap((row, index) =>
          Object.entries({ scale: "", offset: "", belongs: "tap:1", ...row }).map(
            ([name, value]) => [`row_${index}_${name}`, value],
          ),
        ),
      ),
      ...extra,
    }),
  };
}

const WEIGHT = { field: "weight", is: "total_weight:kg" };

void test("a JSON webhook is added, sent to, mapped and read without JavaScript", async (context) => {
  const room = await taproom(context);
  const { admin, page, send } = room;
  assert.match(room.added, /Authorization: Bearer tbk_/u);
  assert.match(await admin.get(page), /No messages yet\./u);

  assert.equal((await send({ weight: 12.4, temp: 4.1, name: "left keg" })).status, 202);
  const unmapped = text(await admin.get(page));
  assert.match(unmapped, /A message arrived\. Choose what its fields mean\./u);
  assert.match(unmapped, /weight Number temp Number name Text/u);
  assert.doesNotMatch(unmapped, /12\.4|left keg/u, "a shape has names and types, never values");

  const editing = await admin.get(`${page}/mapping`);
  assert.match(editing, /name="row_0_field" value="weight"/u);
  assert.match(editing, /name="row_1_field" value="temp"/u);

  const rows = [WEIGHT, { field: "temp", is: "temperature:c" }];
  const preview = await admin.submit(`${page}/mapping/preview`, await room.form(rows));
  assert.match(text(preview.body), /12\.4 → 27\.34 lb → Tap 1 level/u);
  assert.match(text(preview.body), /4\.1 → 39\.4 °F → Tap 1 temperature/u);
  assert.match(await admin.get(page), /Choose what its fields mean/u, "a preview saves nothing");

  assert.equal(
    await admin.post(`${page}/mapping`, await room.form(rows)),
    `${page}?notice=Mapping%20saved.`,
  );
  assert.equal((await send({ weight: 12.4, temp: 4.1 })).status, 200);
  const mapped = text(await admin.get(page));
  assert.match(mapped, /weight 12\.4 .*27\.34 lb Tap 1 level/u);
  assert.match(mapped, /Working/u);
  assert.match(await admin.get("/admin/connections"), /Gives Tap 1 level and temperature and/u);
  assert.match(JSON.stringify(await activityPage(admin)), /Kitchen scale mapping changed/u);
});

void test("the key is shown once, in the place that was chosen", async (context) => {
  const room = await taproom(context, "address");
  const { admin, page, id, key } = room;
  assert.ok(room.added.includes(`/api/v1/webhooks/${id}/${key}`));
  assert.doesNotMatch(room.added, /Authorization/u);
  assert.equal((await room.send({ weight: 1 })).status, 202);
  const pages = [page, `${page}/mapping`, `${page}/mapping.json`, "/admin/connections"];
  for (const path of pages) assert.equal((await admin.get(path)).includes(key), false, path);
  assert.equal(JSON.stringify(await activityPage(admin)).includes(key), false);
  assert.ok((await admin.get(page)).includes(`/api/v1/webhooks/${id}/…`));

  const replaced = await admin.submit(`${page}/rotate`, { keyPlace: "header" });
  assert.match(replaced.body, /Authorization: Bearer tbk_/u);
  assert.equal(replaced.body.includes(key), false);
  assert.equal((await room.send({ weight: 1 })).status, 401, "the old key and place stop working");
  assert.equal((await admin.get(page)).includes("/…"), false);
  assert.match(
    (await admin.post("/admin/connections/new/json-webhook", { name: "x" })) ?? "",
    /error=Choose%20where/u,
  );
});

void test("a mapping with mistakes comes back as typed, with each one named", async (context) => {
  const room = await taproom(context);
  const answer = await room.admin.submit(
    `${room.page}/mapping`,
    await room.form([
      { field: "ignored", is: "" },
      { ...WEIGHT, scale: "0" },
      { field: "other", is: "remaining_volume:l", belongs: "tap:1" },
      { field: "a..b", is: "temperature:c", belongs: "tap:9" },
    ]),
  );
  const shown = text(answer.body);
  assert.match(shown, /Not saved\. Fix what is marked below/u);
  assert.match(shown, /Scale must be a number other than 0/u);
  assert.match(shown, /weight already gives Tap 1 its level/u);
  assert.match(shown, /Write a field like/u);
  assert.match(shown, /There is no Tap 9/u);
  assert.match(answer.body, /name="row_3_field" value="a\.\.b"/u);
  assert.deepEqual(room.database.prepare("SELECT * FROM signal_mappings").all(), []);
});

void test("another connection keeps its job until the operator says so", async (context) => {
  const room = await taproom(context);
  const { admin, page } = room;
  const scale = await admin.submit("/admin/connections/new/scale", { name: "Old scale" });
  const scaleId = /href="\/admin\/connections\/([0-9a-f-]{36})"/u.exec(scale.body)![1]!;
  await admin.post(`/admin/taps/${room.tapIds[0]}/authority`, {
    levelSourceId: scaleId,
    conditionSourceId: "",
    flowSourceId: "",
  });
  const refused = await admin.submit(`${page}/mapping`, await room.form([WEIGHT]));
  assert.match(text(refused.body), /Not saved\. Another connection does this now/u);
  assert.match(text(refused.body), /Tap 1 gets its level from Old scale now/u);
  assert.match(text(refused.body), /Use this one instead/u);
  const job = /name="(taken_1:level:[^"]+)" value="instead"/u.exec(refused.body)![1]!;
  assert.doesNotMatch(refused.body, /type="radio"[^>]* checked/u, "nothing is chosen for you");
  // Agreeing to one takeover agrees to no other: Tap 2's was never named.
  await admin.post(`/admin/taps/${room.tapIds[1]}/authority`, {
    levelSourceId: scaleId,
    conditionSourceId: "",
    flowSourceId: "",
  });
  const more = await admin.submit(
    `${page}/mapping`,
    await room.form([WEIGHT, { ...WEIGHT, belongs: "tap:2" }], { [job]: "instead" }),
  );
  assert.match(text(more.body), /Not saved\. Another connection does this now/u);
  assert.match(text(more.body), /Tap 2 gets its level from Old scale now/u);
  assert.doesNotMatch(more.body, /name="taken_2[^>]* checked/u);
  await admin.post(`${page}/mapping`, await room.form([WEIGHT], { [job]: "instead" }));

  // The Sensors page offers it only for what it is mapped to.
  const options = async (tapId: string) => {
    const { jobs } = (await tapTab(admin, tapId, "sensors")).tap.telemetry;
    return ["levelSourceId", "conditionSourceId", "flowSourceId"].map((name) =>
      jobs
        .find(({ choices }) => choices[0]!.name === name)!
        .options.some(({ id }) => id === room.id),
    );
  };
  assert.deepEqual(await options(room.tapIds[0]), [true, false, false]);
  assert.deepEqual(await options(room.tapIds[1]), [false, false, false]);

  // It can't be removed while a Tap uses it; without rows it can.
  assert.match(text(await admin.get(page)), /Tap 1 uses this, so it can't be removed/u);
  await admin.post(`${page}/mapping`, await room.form([]));
  assert.equal(
    await admin.post(`${page}/remove`, {}),
    "/admin/connections?notice=Connection%20removed.",
  );
  assert.equal((await room.send({ weight: 1 })).status, 401);
  assert.match(await admin.get(page), /Removed\./u);
  await assert.rejects(admin.get(`${page}/mapping`), /404/u);
});

void test("a job another connection has can get a second choice, and a third", async (context) => {
  const room = await taproom(context);
  const { admin, page } = room;
  const scale = async (name: string) =>
    /href="\/admin\/connections\/([0-9a-f-]{36})"/u.exec(
      (await admin.submit("/admin/connections/new/scale", { name })).body,
    )![1]!;
  const [one, two, three] = [await scale("One"), await scale("Two"), await scale("Three")];
  const sensors = `/admin/taps/${room.tapIds[0]}/authority`;
  const first = { levelSourceId: one, conditionSourceId: "", flowSourceId: "" };
  await admin.post(sensors, first);

  const asked = await admin.submit(`${page}/mapping`, await room.form([WEIGHT]));
  assert.match(text(asked.body), /Add this as second choice Use this one instead/u);
  const job = /name="(taken_1:level:[^"]+)" value="add"/u.exec(asked.body)![1]!;
  await admin.post(`${page}/mapping`, await room.form([WEIGHT], { [job]: "add" }));
  const levels = async () => {
    const { jobs } = (await tapTab(admin, room.tapIds[0], "sensors")).tap.telemetry;
    const choices = jobs.flatMap((item) => item.choices);
    return ["levelSourceId", "levelSourceId2", "levelSourceId3"].map(
      (name) => choices.find((choice) => choice.name === name)!.value,
    );
  };
  assert.deepEqual(await levels(), [one, room.id, ""]);
  const { telemetry } = (await tapTab(admin, room.tapIds[0], "sensors")).tap;
  assert.match(telemetry.jobs[0]!.note.text, /^Using One, /u);
  assert.match(text(await admin.get(page)), /Tap 1 has this as its second choice, so it can't be/u);
  // Saving again asks nothing, and unmapping leaves the first choice alone.
  await admin.post(`${page}/mapping`, await room.form([WEIGHT]));
  await admin.post(`${page}/mapping`, await room.form([]));
  assert.deepEqual(await levels(), [one, "", ""]);

  // Three choices are the most, so then only "instead" is left; it replaces them all.
  await admin.post(sensors, { ...first, levelSourceId2: two, levelSourceId3: three });
  const full = await admin.submit(`${page}/mapping`, await room.form([WEIGHT]));
  assert.match(text(full.body), /its level from One, then Two, then Three now/u);
  assert.doesNotMatch(full.body, /value="add"/u);
  const all = /name="(taken_1:level:[^"]+)" value="instead"/u.exec(full.body)![1]!;
  await admin.submit(`${page}/mapping`, await room.form([WEIGHT], { [all]: "add" }));
  assert.deepEqual(await levels(), [one, two, three], "a made-up answer changes nothing");
  await admin.post(`${page}/mapping`, await room.form([WEIGHT], { [all]: "instead" }));
  assert.deepEqual(await levels(), [room.id, "", ""]);
});

void test("a save from an outdated page is refused and says so", async (context) => {
  const room = await taproom(context);
  const stale = await room.form([WEIGHT]);
  await room.admin.post(`${room.page}/mapping`, await room.form([{ ...WEIGHT, offset: "1" }]));
  const answer = await room.admin.submit(`${room.page}/mapping`, stale);
  assert.match(text(answer.body), /Not saved\. This mapping changed since you opened the page/u);
});

void test("a mapping loads from JSON into the form, and exports as it was saved", async (context) => {
  const room = await taproom(context);
  const { admin, page } = room;
  await room.send({ weight: 12.4, spare: 3 });
  const file = {
    tapboard_mapping: 1,
    time_field: "ts",
    rows: [{ field: "weight", metric: "total_weight", unit: "kg", scale: 2, offset: -1, tap: 2 }],
  };
  const loaded = await admin.submit(`${page}/mapping/load`, { mapping: JSON.stringify(file) });
  assert.match(loaded.body, /name="row_0_field" value="weight"/u);
  assert.match(loaded.body, /name="row_1_field" value="spare"/u, "unused fields stay on offer");
  assert.match(text(loaded.body), /12\.4 → 52\.47 lb → Tap 2 level/u);
  assert.match(await admin.get(`${page}/mapping.json`), /"rows": \[\]/u, "not saved");

  for (const [mapping, message] of [
    ["{", /Not loaded\. This isn't valid JSON/u],
    [JSON.stringify({ ...file, script: "x" }), /doesn't know: "script"/u],
    [JSON.stringify({ ...file, time_field: room.key }), /contains a Tapboard key/u],
  ] as const) {
    const refused = await admin.submit(`${page}/mapping/load`, { mapping });
    assert.match(text(refused.body), message);
  }
  await admin.post(
    `${page}/mapping`,
    await room.form(
      [{ field: "weight", is: "total_weight:kg", scale: "2", offset: "-1", belongs: "tap:2" }],
      {
        timeField: "ts",
      },
    ),
  );
  assert.deepEqual(JSON.parse(await admin.get(`${page}/mapping.json`)), file);
});

void test("hostile field names are shown as text, and the largest mapping still posts", async (context) => {
  const room = await taproom(context);
  const { admin, page } = room;
  const hostile = '<img src=x onerror="alert(1)">';
  await room.send({ [hostile]: 1, __proto__x: 2, 'row"_0': 3 });
  for (const path of [page, `${page}/mapping`]) {
    const html = await admin.get(path);
    assert.equal(html.includes("<img src=x"), false, path);
    assert.ok(html.includes("&lt;img src=x"), path);
  }
  const rows = Array.from({ length: MAX_MAPPING_ROWS }, (_, index) => ({
    field: `${"ü".repeat(120)}${index}`,
    is: index === 0 ? "total_weight:kg" : "",
  }));
  const answer = await admin.submit(`${page}/mapping/preview`, await room.form(rows));
  assert.equal(answer.status, 200);
  assert.equal(answer.body.match(/name="row_\d+_field"/gu)?.length, MAX_MAPPING_ROWS);
});

void test("a field can belong to Equipment, in the form and in a file from before it", async (context) => {
  const room = await taproom(context);
  const { admin, page } = room;
  const created = await admin.post("/admin/equipment/create", {
    name: "CO₂ tank",
    kind: "co2_tank",
  });
  assert.match(created, /^\/admin\/equipment\/[0-9a-f-]{36}\?notice=/u);
  await room.send({ weight: 12.6 });
  const mapping = await admin.get(`${page}/mapping`);
  assert.match(mapping, /<optgroup label="Equipment">\s*<option value="equipment:CO₂ tank"/u);

  const row = { ...WEIGHT, offset: "-4.6", belongs: "equipment:CO₂ tank" };
  const preview = await admin.submit(`${page}/mapping/preview`, await room.form([row]));
  assert.match(text(preview.body), /12\.6 → 17\.64 lb → CO₂ tank weight/u);
  await admin.post(`${page}/mapping`, await room.form([row]));
  const answer = await room.send({ weight: 12.6 });
  assert.equal(answer.status, 200);
  assert.deepEqual(JSON.parse(answer.body), {
    status: "read",
    taps: [],
    equipment: [
      {
        name: "CO₂ tank",
        outcome: "accepted",
        code: "telemetry.accepted",
        metrics: ["total_weight"],
      },
    ],
    skipped: [],
  });
  assert.match(text(await admin.get(page)), /CO₂ tank gets its readings from this/u);
  const file = JSON.parse(await admin.get(`${page}/mapping.json`)) as { rows: object[] };
  assert.deepEqual(file.rows, [
    {
      field: "weight",
      metric: "total_weight",
      unit: "kg",
      scale: 1,
      offset: -4.6,
      equipment: "CO₂ tank",
    },
  ]);

  // A name nobody has is named on its row, and nothing is saved.
  const load = await admin.submit(`${page}/mapping/load`, {
    mapping: JSON.stringify({
      tapboard_mapping: 1,
      rows: [{ field: "weight", metric: "total_weight", unit: "kg", equipment: "Argon" }],
    }),
  });
  assert.match(text(load.body), /There is no Equipment called Argon\./u);
});
