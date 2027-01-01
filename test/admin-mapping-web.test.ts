import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { createTapService } from "../src/features/taps/service.ts";
import { MAX_MAPPING_ROWS } from "../src/features/signals/mapping.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import type { LoadedMapping, MappingView } from "../src/shared/web/admin-connections.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import {
  act,
  addKey,
  connectionList,
  connectionPage,
  connectionViewPath,
  mappingPage,
  previewMapping,
} from "./fixtures/connection-views.ts";
import { activityPage } from "./fixtures/hardware-views.ts";
import { tapTab } from "./fixtures/tap-views.ts";

/** Two Taps and one JSON webhook, added on the page as the operator does. */
async function taproom(context: TestContext, keyPlace: "header" | "address" = "header") {
  const database = openDatabase(":memory:");
  const taps = createTapService(database);
  const [one, two] = [1, 2].map((tapNumber) => taps.createTap({ tapNumber }));
  const admin = await adminApp(context, database);
  const added = await addKey(admin, "json-webhook", { name: "Kitchen scale", keyPlace });
  const { id, key, href: page } = added;
  return {
    database,
    admin,
    added,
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
    /** What the page would send for these rows, with the revision it was read at. */
    form: async (
      rows: readonly Record<string, string>[],
      extra: Record<string, string> = {},
    ): Promise<Record<string, string>> => ({
      updatedAt: (await mappingPage(admin, page)).revision,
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
    save: (form: Record<string, string>) => act(admin, `${page}/mapping`, form),
    preview: (form: Record<string, string>) => previewMapping(admin, page, form),
  };
}

const WEIGHT = { field: "weight", is: "total_weight:kg" };
const fieldsOf = (view: MappingView) => view.received!.fields;

void test("a JSON webhook is added, sent to, mapped and read", async (context) => {
  const room = await taproom(context);
  const { admin, page, send } = room;
  assert.equal(room.added.isInAddress, false);
  const fresh = await connectionPage(admin, page);
  assert.deepEqual([fresh.latest?.isMapped, fresh.latest?.shape], [false, null]);
  assert.equal(fresh.latest?.nothingYet, "No messages yet.");

  assert.equal((await send({ weight: 12.4, temp: 4.1, name: "left keg" })).status, 202);
  const unmapped = await connectionPage(admin, page);
  assert.equal(unmapped.statusNote, "A message arrived. Choose what its fields mean.");
  assert.deepEqual(unmapped.latest?.shape, [
    { field: "weight", type: "Number" },
    { field: "temp", type: "Number" },
    { field: "name", type: "Text" },
  ]);
  assert.doesNotMatch(
    JSON.stringify(unmapped),
    /12\.4|left keg/u,
    "a shape has names and types, never values",
  );

  // The inspector shows numbers, and only that there was a text.
  const editing = await mappingPage(admin, page);
  assert.deepEqual(
    fieldsOf(editing).map(({ field, type, value, use }) => [field, type, value, use]),
    [
      ["weight", "Number", "12.4", "value"],
      ["temp", "Number", "4.1", "value"],
      ["name", "Text", "", null],
    ],
  );
  assert.doesNotMatch(JSON.stringify(editing), /left keg/u);

  const rows = [WEIGHT, { field: "temp", is: "temperature:c" }];
  const preview = await room.preview(await room.form(rows));
  assert.deepEqual(
    preview.rows.map((row) => row.preview),
    ["12.4 → 27.34 lb → Tap 1 level", "4.1 → 39.4 °F → Tap 1 temperature"],
  );
  assert.equal(
    (await connectionPage(admin, page)).latest?.isMapped,
    false,
    "a preview saves nothing",
  );

  const saved = await room.save(await room.form(rows));
  assert.deepEqual([saved.status, saved.path, saved.said], [200, page, "Mapping saved."]);
  assert.equal((await send({ weight: 12.4, temp: 4.1 })).status, 200);
  const mapped = await connectionPage(admin, page);
  const [weight] = mapped.latest!.rows;
  assert.deepEqual(
    [weight?.field, weight?.received, weight?.becomes, weight?.goesTo],
    ["weight", "12.4", "27.34 lb", "Tap 1 level"],
  );
  assert.equal(mapped.badge.label, "Working");
  assert.match(
    (await connectionList(admin)).connections[0]!.about,
    /Gives Tap 1 level and temperature and/u,
  );
  assert.match(JSON.stringify(await activityPage(admin)), /Kitchen scale mapping changed/u);
});

void test("the key is shown once, in the place that was chosen", async (context) => {
  const room = await taproom(context, "address");
  const { admin, page, id, key } = room;
  assert.equal(room.added.isInAddress, true);
  assert.ok(room.added.endpointUrl.endsWith(`/api/v1/webhooks/${id}/${key}`));
  assert.equal((await room.send({ weight: 1 })).status, 202);
  const pages = [page, `${page}/mapping`, "/admin/connections"].map((path) =>
    connectionViewPath(path)!,
  );
  for (const path of [...pages, page, `${page}/mapping`, `${page}/mapping.json`])
    assert.equal((await admin.get(path)).includes(key), false, path);
  assert.equal(JSON.stringify(await activityPage(admin)).includes(key), false);
  const address = async () => (await connectionPage(admin, page)).access!.endpointUrl;
  assert.ok((await address()).endsWith(`/api/v1/webhooks/${id}/…`));

  const replaced = await act(admin, `${page}/rotate`, { keyPlace: "header" });
  assert.equal(replaced.key?.isInAddress, false);
  assert.match(replaced.key.key, /^tbk_/u);
  assert.equal(replaced.raw.includes(key), false);
  assert.equal((await room.send({ weight: 1 })).status, 401, "the old key and place stop working");
  assert.equal((await address()).includes("/…"), false);
  const unplaced = await act(admin, "/admin/connections/new/json-webhook", { name: "x" });
  assert.match(unplaced.fields!.keyPlace!, /Choose where/u);
});

void test("a mapping with mistakes is not saved, and each one is named on its row", async (context) => {
  const room = await taproom(context);
  const form = await room.form([
    { field: "ignored", is: "" },
    { ...WEIGHT, scale: "0" },
    { field: "other", is: "remaining_volume:l", belongs: "tap:1" },
    { field: "a..b", is: "temperature:c", belongs: "tap:9" },
  ]);
  const refused = await room.save(form);
  assert.equal(refused.status, 400);
  assert.match(refused.said, /Not saved\. Fix what is marked/u);
  const { rows, json } = await room.preview(form);
  const problems = rows.map((row) => row.problems.join(" "));
  assert.equal(problems[0], "", "an unused row has no mistake");
  assert.match(problems[1]!, /Scale must be a number other than 0/u);
  assert.match(problems[2]!, /weight already gives Tap 1 its level/u);
  assert.match(problems[3]!, /Write a field like/u);
  assert.match(problems[3]!, /There is no Tap 9/u);
  assert.equal(json, "");
  assert.deepEqual(room.database.prepare("SELECT * FROM signal_mappings").all(), []);
});

void test("another connection keeps its job until the operator says so", async (context) => {
  const room = await taproom(context);
  const { admin, page } = room;
  const { id: scaleId } = await addKey(admin, "scale", { name: "Old scale" });
  await admin.post(`/admin/taps/${room.tapIds[0]}/authority`, {
    levelSourceId: scaleId,
    conditionSourceId: "",
    flowSourceId: "",
  });
  const refused = await room.save(await room.form([WEIGHT]));
  assert.equal(refused.status, 409);
  assert.match(refused.said, /Another connection does this now/u);
  const [job] = (await room.preview(await room.form([WEIGHT]))).taken;
  assert.equal(job?.text, "Tap 1 gets its level from Old scale now.");
  assert.ok(job.answers.some(({ label }) => label === "Use this one instead"));
  assert.match(job.name, /^taken_1:level:/u);
  // Agreeing to one takeover agrees to no other: Tap 2's was never named.
  await admin.post(`/admin/taps/${room.tapIds[1]}/authority`, {
    levelSourceId: scaleId,
    conditionSourceId: "",
    flowSourceId: "",
  });
  const both = await room.form([WEIGHT, { ...WEIGHT, belongs: "tap:2" }], {
    [job.name]: "instead",
  });
  const more = await room.save(both);
  assert.equal(more.status, 409);
  assert.match(more.said, /Another connection does this now/u);
  assert.ok(
    (await room.preview(both)).taken.some(
      ({ text }) => text === "Tap 2 gets its level from Old scale now.",
    ),
  );
  const saved = await room.save(await room.form([WEIGHT], { [job.name]: "instead" }));
  assert.equal(saved.status, 200, saved.said);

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
  assert.match(
    (await connectionPage(admin, page)).remove!.blockers[0]!.text,
    /Tap 1 uses this, so it can't be removed/u,
  );
  assert.equal((await act(admin, `${page}/remove`)).status, 409);
  await room.save(await room.form([]));
  const removed = await act(admin, `${page}/remove`);
  assert.deepEqual([removed.path, removed.said], ["/admin/connections", "Connection removed."]);
  assert.equal((await room.send({ weight: 1 })).status, 401);
  const gone = await connectionPage(admin, page);
  assert.deepEqual([gone.isRemoved, gone.statusNote, gone.remove], [true, "Removed.", null]);
  await assert.rejects(admin.get(`${page}/mapping`), /404/u);
  await assert.rejects(admin.get(connectionViewPath(`${page}/mapping`)!), /404/u);
});

void test("a job another connection has can get a second choice, and a third", async (context) => {
  const room = await taproom(context);
  const { admin, page } = room;
  const scale = async (name: string) => (await addKey(admin, "scale", { name })).id;
  const [one, two, three] = [await scale("One"), await scale("Two"), await scale("Three")];
  const sensors = `/admin/taps/${room.tapIds[0]}/authority`;
  const first = { levelSourceId: one, conditionSourceId: "", flowSourceId: "" };
  await admin.post(sensors, first);

  const [job] = (await room.preview(await room.form([WEIGHT]))).taken;
  assert.deepEqual(job?.answers, [
    { value: "add", label: "Add this as second choice" },
    { value: "instead", label: "Use this one instead" },
  ]);
  await room.save(await room.form([WEIGHT], { [job.name]: "add" }));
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
  assert.match(
    (await connectionPage(admin, page)).remove!.blockers[0]!.text,
    /Tap 1 has this as its second choice, so it can't be/u,
  );
  // Saving again asks nothing, and unmapping leaves the first choice alone.
  assert.equal((await room.save(await room.form([WEIGHT]))).status, 200);
  await room.save(await room.form([]));
  assert.deepEqual(await levels(), [one, "", ""]);

  // Three choices are the most, so then only "instead" is left; it replaces them all.
  await admin.post(sensors, { ...first, levelSourceId2: two, levelSourceId3: three });
  const [full] = (await room.preview(await room.form([WEIGHT]))).taken;
  assert.match(full!.text, /its level from One, then Two, then Three now/u);
  assert.deepEqual(
    full!.answers.map(({ value }) => value),
    ["instead"],
  );
  await room.save(await room.form([WEIGHT], { [full!.name]: "add" }));
  assert.deepEqual(await levels(), [one, two, three], "a made-up answer changes nothing");
  await room.save(await room.form([WEIGHT], { [full!.name]: "instead" }));
  assert.deepEqual(await levels(), [room.id, "", ""]);
});

void test("a save from an outdated page is refused with what is saved now", async (context) => {
  const room = await taproom(context);
  const stale = await room.form([WEIGHT]);
  await room.save(await room.form([{ ...WEIGHT, offset: "1" }]));
  const answer = await room.save(stale);
  assert.equal(answer.status, 409);
  assert.match(answer.said, /changed on another device/u);
  const { error } = JSON.parse(answer.raw) as {
    error: { current: { rows: { offset: string }[] }; revision: string };
  };
  assert.equal(error.current.rows[0]?.offset, "1");
  assert.equal(error.revision, (await mappingPage(room.admin, room.page)).revision);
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
  const load = (mapping: string) => act(admin, `${page}/mapping/load`, { mapping });
  const loaded = JSON.parse((await load(JSON.stringify(file))).raw) as LoadedMapping;
  assert.deepEqual(loaded, {
    timeField: "ts",
    rows: [{ field: "weight", is: "total_weight:kg", scale: "2", offset: "-1", belongs: "tap:2" }],
  });
  const form = await room.form([{ ...loaded.rows[0]! }], { timeField: loaded.timeField });
  assert.equal((await room.preview(form)).rows[0]?.preview, "12.4 → 52.47 lb → Tap 2 level");
  assert.match(await admin.get(`${page}/mapping.json`), /"rows": \[\]/u, "not saved");

  for (const [mapping, message] of [
    ["{", /This isn't valid JSON/u],
    [JSON.stringify({ ...file, script: "x" }), /doesn't know: "script"/u],
    [JSON.stringify({ ...file, time_field: room.key }), /contains a Tapboard key/u],
  ] as const) {
    const refused = await load(mapping);
    assert.equal(refused.status, 400);
    assert.match(refused.said, message);
  }
  assert.equal((await room.save(form)).status, 200);
  assert.deepEqual(JSON.parse(await admin.get(`${page}/mapping.json`)), file);
});

void test("odd field names stay names, and the largest mapping still posts", async (context) => {
  const room = await taproom(context);
  const { admin, page } = room;
  const hostile = '<img src=x onerror="alert(1)">';
  await room.send({ [hostile]: 1, __proto__x: 2, 'row"_0': 3 });
  // The page itself has none of them: it writes them as text (json-webhook.spec.ts).
  for (const path of [page, `${page}/mapping`])
    assert.equal((await admin.get(path)).includes("<img src=x"), false, path);
  assert.deepEqual(
    fieldsOf(await mappingPage(admin, page)).map(({ field }) => field),
    [JSON.stringify([hostile]), "__proto__x", JSON.stringify(['row"_0'])],
  );
  const rows = Array.from({ length: MAX_MAPPING_ROWS }, (_, index) => ({
    field: `${"ü".repeat(120)}${index}`,
    is: index === 0 ? "total_weight:kg" : "",
  }));
  assert.equal((await room.preview(await room.form(rows))).rows.length, MAX_MAPPING_ROWS);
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
  assert.deepEqual(
    (await mappingPage(admin, page)).belongs.find(({ label }) => label === "Equipment")?.options,
    [{ value: "equipment:CO₂ tank", label: "CO₂ tank" }],
  );

  const row = { ...WEIGHT, offset: "-4.6", belongs: "equipment:CO₂ tank" };
  const preview = await room.preview(await room.form([row]));
  assert.equal(preview.rows[0]?.preview, "12.6 → 17.64 lb → CO₂ tank weight");
  await room.save(await room.form([row]));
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
  assert.ok(
    (await connectionPage(admin, page)).remove!.blockers.some(({ text }) =>
      /CO₂ tank gets its readings from this/u.test(text),
    ),
  );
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
  const loaded = JSON.parse(
    (
      await act(admin, `${page}/mapping/load`, {
        mapping: JSON.stringify({
          tapboard_mapping: 1,
          rows: [{ field: "weight", metric: "total_weight", unit: "kg", equipment: "Argon" }],
        }),
      })
    ).raw,
  ) as LoadedMapping;
  const { rows } = await room.preview(await room.form([{ ...loaded.rows[0]! }]));
  assert.match(rows[0]!.problems.join(" "), /There is no Equipment called Argon\./u);
});

void test("a preview that a page asks for by itself never extends the session", async (context) => {
  const room = await taproom(context);
  await room.send({ weight: 12.4 });
  const form = await room.form([WEIGHT]);
  const sessions = () => room.database.prepare("SELECT * FROM admin_sessions").all();
  const before = sessions();
  assert.equal(before.length, 1);
  context.mock.timers.enable({ apis: ["Date"], now: Date.now() + 10 * 60_000 });
  assert.equal((await room.preview(form)).rows[0]!.preview, "12.4 → 27.34 lb → Tap 1 level");
  assert.deepEqual(sessions(), before);
  // A save does, so the check above can tell.
  assert.equal((await room.save(form)).status, 200);
  assert.notDeepEqual(sessions(), before);
});
